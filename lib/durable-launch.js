/** SSH is a disposable, authenticated pipe to a remote-owned ACP session. */
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {buildRemoteAcpLaunchSpec} from './acp-transport.js';
import {ACP_AGENTS} from './acp-agents.js';

const quote=value=>"'"+String(value).replace(/'/g,"'\\''")+"'";

// Serialized into the remote login shell. Configuration, credentials and the
// worker artifact arrive on stdin, never in argv, shell interpolation or logs.
export function durableRemoteHelper() {
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const net=require('node:net'),crypto=require('node:crypto'),zlib=require('node:zlib'),{spawn}=require('node:child_process');
  const fail=(code,message)=>Object.assign(new Error(message),{code});
  const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
  const privateDir=dir=>{
    const stat=fs.lstatSync(dir);
    if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid()||(stat.mode&0o077))throw fail('remote_private_directory','Remote execution directory must be owned by this user with mode 0700');
    return dir;
  };
  const privateFile=file=>{
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid()||(stat.mode&0o077))throw fail('remote_private_file','Remote execution file must be private to this user');
    return file;
  };
  const write=(file,value)=>fs.writeFileSync(file,JSON.stringify(value),{flag:'wx',mode:0o600});
  const expand=value=>value==='~'?os.homedir():value.startsWith('~/')?path.join(os.homedir(),value.slice(2)):value;
  const rollingSegments=file=>{
    const directory=file+'.segments',manifestPath=path.join(directory,'index.json');
    let manifest=null;
    try{privateDir(directory);const raw=fs.readFileSync(privateFile(manifestPath),'utf8');if(Buffer.byteLength(raw)>16*1024*1024)throw fail('remote_terminal_corrupt','Terminal journal index exceeds limit');manifest=JSON.parse(raw);}catch(error){if(error.code==='ENOENT')return fs.existsSync(file)?[{file,compressed:false,rawBytes:fs.statSync(privateFile(file)).size}]:[];throw error;}
    if(!manifest||manifest.version!==1||!Array.isArray(manifest.blocks)||!Array.isArray(manifest.baseBlocks)||typeof manifest.legacyMode!=='boolean'||typeof manifest.sealedBase!=='boolean'||typeof manifest.sealedHot!=='boolean')throw fail('remote_terminal_corrupt','Invalid terminal journal index');
    const entry=value=>{
      if(!value||typeof value.file!=='string'||!/^[\w.-]+\.ndjson\.gz$/.test(value.file)||!Number.isSafeInteger(value.rawBytes)||value.rawBytes<0||!Number.isSafeInteger(value.gzipBytes)||value.gzipBytes<1)throw fail('remote_terminal_corrupt','Invalid terminal journal block');
      return {file:path.join(directory,value.file),compressed:true,rawBytes:value.rawBytes,gzipBytes:value.gzipBytes};
    };
    const baseBlocks=manifest.baseBlocks.map(entry),blocks=manifest.blocks.map(entry),baseSize=fs.existsSync(file)?fs.statSync(privateFile(file)).size:0;
    const hotPath=path.join(directory,'hot.ndjson'),hotSize=fs.existsSync(hotPath)?fs.statSync(privateFile(hotPath)).size:0,segments=[];
    if(manifest.legacyMode){
      if(baseSize>0&&!manifest.sealedBase)segments.push({file,compressed:false,rawBytes:baseSize});else segments.push(...baseBlocks);
      segments.push(...blocks);if(hotSize>0&&!manifest.sealedHot)segments.push({file:hotPath,compressed:false,rawBytes:hotSize});
    }else{
      if(baseSize===0||manifest.sealedBase)segments.push(...baseBlocks);
      segments.push(...blocks);if(baseSize>0&&!manifest.sealedBase)segments.push({file,compressed:false,rawBytes:baseSize});
    }
    return segments;
  };
  // The sleeping owner's durable record (lib/durable-worker.js), checked against the identity this attach names.
  const readSleep=(directory,identity)=>{
    let raw;
    try{raw=fs.readFileSync(privateFile(path.join(directory,'sleep.json')),'utf8');}
    catch(error){if(error.code==='ENOENT')throw fail('remote_broker_lost','The original remote owner is unavailable; its outcome is unknown and no prompt was resent');throw error;}
    let sleep;
    try{sleep=JSON.parse(raw);}catch(error){if(!(error instanceof SyntaxError))throw error;throw fail('remote_sleep_corrupt','Sleep record is not valid JSON');}
    if(!sleep||typeof sleep!=='object'||sleep.v!==1||sleep.id!==identity.id||typeof sleep.epoch!=='string'||!sleep.epoch||JSON.stringify(sleep.binding)!==JSON.stringify(identity.binding)||!Number.isInteger(sleep.pid)||sleep.pid<=0||!Number.isSafeInteger(sleep.headSeq)||sleep.headSeq<0||sleep.generation!==identity.binding.generation||typeof sleep.sessionId!=='string'||!sleep.sessionId||sleep.state?.status!=='detached'||sleep.persistenceFailure)throw fail('remote_sleep_corrupt','Sleep record identity or state is invalid');
    return sleep;
  };
  // When the process `pid` started, from its stat line's 22nd field (clock ticks since boot; the comm field may hold spaces and
  // parentheses, so the fields are counted from its closing one); null where there is no proc filesystem or the process is gone.
  const startTime=pid=>{
    try{const stat=fs.readFileSync('/proc/'+pid+'/stat','utf8'),start=Number(stat.slice(stat.lastIndexOf(')')+2).split(' ')[19]);return Number.isSafeInteger(start)&&start>0?start:null;}catch{return null;}
  };
  // Whether the process is gone, waited for at most `waitMs`. Signal 0 probes liveness without touching the process;
  // a process this user may not signal (EPERM) counts as alive. A pid may have been given to another process since the owner
  // left: when the owner recorded when it started (`start`, the `pidStart` of its record) and the process now under that pid
  // started at another time, it is not the owner, which counts as gone. A record without a start time, or a host without a
  // proc filesystem, keeps the probe as it was.
  const ownerAlive=(pid,start)=>{
    const expected=Number.isSafeInteger(start)&&start>0?start:null;
    const began=startTime(pid);
    if(began!==null&&expected!==null&&began!==expected)return false;
    try{process.kill(pid,0);return true;}catch(error){return error.code==='EPERM';}
  };
  const exited=async(pid,waitMs,start)=>{
    // No wait asked for: one probe, as before a wait existed.
    if(!(waitMs>0))return !ownerAlive(pid,start);
    const alive=()=>ownerAlive(pid,start);
    const deadline=Date.now()+waitMs;
    while(alive()&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));
    return !alive();
  };
  let first=Buffer.alloc(0),socket,stopped=false,recoveryLock=null;
  function releaseRecoveryLock(){
    if(!recoveryLock)return;const lock=recoveryLock;recoveryLock=null;
    try{if(lock.endsWith('.recovery-lock'))fs.rmSync(lock,{recursive:true,force:true});}catch{}
  }
  function finish(error){
    if(stopped)return;stopped=true;releaseRecoveryLock();
    if(error)process.stdout.write(JSON.stringify({v:1,type:'fatal',error:{code:error.code||'remote_broker_unavailable',message:String(error.message||error).slice(0,2000),...(error.details?{details:error.details}:{})}})+'\n');
    socket?.destroy();process.stdin.destroy();process.exitCode=error?2:0;
  }
  // Serves a finished owner's directory to the Host: a durably closed one through `terminal.json`, and — when
  // that is missing — a hibernated one through `sleep.json`. Nothing here reconnects ACP or opens a replacement
  // execution owner; a sleeping owner answers queries and an explicit close, and refuses everything else.
  async function serveTerminal(directory,metadata,identity,rest,exitWaitMs,kind='terminal'){
    const MAX_FRAME=16*1024*1024,MAX_JOURNAL=300*1024*1024;
    const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
    const digestKey=crypto.createHmac('sha256',identity.token).update('dsh-acp-broker/1 operation digest').digest();
    const digest=frame=>crypto.createHmac('sha256',digestKey).update(canonical({method:frame.method,args:frame.args})).digest('hex');
    const openPrivate=file=>{
      privateFile(file);
      const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)),stat=fs.fstatSync(fd);
      if(!stat.isFile()||stat.nlink!==1||stat.uid!==process.getuid()||(stat.mode&0o077)){fs.closeSync(fd);throw fail('remote_private_file','Unsafe terminal journal');}
      return {fd,size:stat.size};
    };
    const terminalPath=path.join(directory,'terminal.json');
    let terminal,ownerAlive=false;
    if(kind==='terminal'){
      let opened;
      try{opened=openPrivate(terminalPath);}catch(error){if(error.code==='ENOENT')return serveTerminal(directory,metadata,identity,rest,exitWaitMs,'sleeping');throw error;}
      try{
        if(opened.size>MAX_FRAME)throw fail('remote_terminal_corrupt','Terminal snapshot exceeds limit');
        // A snapshot that cannot be read as JSON is an unreadable recovery state,
        // reported as such; only an I/O failure keeps its own error.
        try{terminal=JSON.parse(fs.readFileSync(opened.fd,'utf8'));}
        catch(error){if(!(error instanceof SyntaxError))throw error;throw fail('remote_terminal_corrupt','Terminal snapshot is not valid JSON');}
      }finally{fs.closeSync(opened.fd);}
      if(!terminal||typeof terminal!=='object'||terminal.v!==1||terminal.id!==identity.id||terminal.epoch!==metadata.epoch||JSON.stringify(terminal.binding)!==JSON.stringify(identity.binding)||terminal.state?.status!=='closed'||terminal.persistenceFailure||!Number.isSafeInteger(terminal.headSeq)||terminal.headSeq<0||terminal.generation!==identity.binding.generation)throw fail('remote_terminal_corrupt','Terminal snapshot identity or closed state is invalid');
    }else{
      terminal=readSleep(directory,identity);
      if(terminal.epoch!==metadata.epoch)throw fail('remote_sleep_corrupt','Sleep record epoch differs from the owner record');
      // The record is durable; whether the process that wrote it has gone is reported to the Host, never assumed.
      ownerAlive=!(await exited(terminal.pid,exitWaitMs,terminal.pidStart));
    }
    const eventPath=path.join(directory,'broker-events.ndjson'),operationPath=path.join(directory,'broker-operations.ndjson');
    async function* records(file,compressed=false,expectedRawBytes=null){
      const opened=openPrivate(file);
      if(opened.size>MAX_JOURNAL){fs.closeSync(opened.fd);throw fail('remote_journal_limit','Terminal journal exceeds read budget');}
      const source=fs.createReadStream(file,{fd:opened.fd,autoClose:true,highWaterMark:65536}),stream=compressed?source.pipe(zlib.createGunzip()):source;
      let buffered=Buffer.alloc(0),total=0;
      try{
        for await(const chunk of stream){
          total+=chunk.length;if(total>MAX_JOURNAL||expectedRawBytes!==null&&total>expectedRawBytes)throw fail('remote_journal_limit','Terminal journal exceeds read budget');
          buffered=Buffer.concat([buffered,chunk]);let end;
          while((end=buffered.indexOf(10))>=0){
            if(end>MAX_FRAME)throw fail('remote_frame_too_large','Terminal record exceeds frame limit');
            const line=buffered.subarray(0,end);buffered=buffered.subarray(end+1);
            if(!line.length)continue;
            let value;try{value=JSON.parse(line.toString('utf8'));}catch{throw fail('remote_terminal_corrupt','Invalid terminal journal record');}
            yield value;
          }
          if(buffered.length>MAX_FRAME)throw fail('remote_frame_too_large','Terminal record exceeds frame limit');
        }
        if(buffered.length)throw fail('remote_terminal_corrupt','Terminal journal has an incomplete tail');
        if(expectedRawBytes!==null&&total!==expectedRawBytes)throw fail('remote_terminal_corrupt','Terminal journal block size differs from its index');
      }finally{stream.destroy();if(compressed)source.destroy();}
    }
    async function* eventRecords(){
      const segments=rollingSegments(eventPath),storedBytes=segments.reduce((sum,segment)=>sum+(segment.compressed?segment.gzipBytes:segment.rawBytes),0);
      // Replay is streaming: physical retention is budgeted, while each block
      // and record is bounded during decompression. A valid compressed history
      // may legitimately exceed 300 MiB after inflation.
      if(storedBytes>MAX_JOURNAL)throw fail('remote_journal_limit','Terminal journal exceeds aggregate read budget');
      for(const segment of segments){
        try{for await(const value of records(segment.file,segment.compressed,segment.rawBytes))yield value;}
        catch(error){if(segment.compressed&&error.code!=='remote_journal_limit'&&error.code!=='remote_frame_too_large'&&error.code!=='remote_terminal_corrupt')throw fail('remote_terminal_corrupt','Invalid compressed terminal journal block');throw error;}
      }
    }
    async function send(message){
      if(stopped)return;
      const line=JSON.stringify({v:1,...message})+'\n';
      if(Buffer.byteLength(line)>MAX_FRAME)throw fail('remote_frame_too_large','Terminal response exceeds frame limit');
      if(process.stdout.write(line))return;
      await new Promise(resolve=>{const done=()=>{process.stdout.off('drain',done);process.stdout.off('close',done);resolve();};process.stdout.once('drain',done);process.stdout.once('close',done);});
    }
    async function lookup(ids){
      const wanted=new Set(ids),found=new Map();let bytes=0;
      for await(const operation of records(operationPath)){
        if(!operation||typeof operation.opId!=='string'||typeof operation.method!=='string'||typeof operation.digest!=='string')throw fail('remote_terminal_corrupt','Invalid terminal operation identity');
        if(!wanted.has(operation.opId))continue;
        const previous=found.get(operation.opId);if(previous)bytes-=Buffer.byteLength(JSON.stringify(previous));
        const value={opId:operation.opId,method:operation.method,digest:operation.digest,status:operation.status==='completed'&&operation.result?'completed':'unknown',...(operation.status==='completed'&&operation.result?{result:operation.result}:{})};
        bytes+=Buffer.byteLength(JSON.stringify(value));if(bytes>MAX_FRAME-4096)throw fail('remote_frame_too_large','Query fewer terminal operations');
        found.set(operation.opId,value);
      }
      return ids.map(opId=>found.get(opId)||{opId,status:'not_found'});
    }
    let attached=false,fence=1,lastAck=0;
    // What every answer carries: a closed record says so, a sleeping one says so and whether its process is gone.
    const kind_={...(kind==='terminal'?{terminal:true}:{sleeping:true,terminal:false,ownerAlive,...(terminal.sleptAt?{sleptAt:terminal.sleptAt}:{})})};
    const snapshot={...kind_,state:terminal.state,requests:terminal.requests||[],headSeq:terminal.headSeq,generation:terminal.generation,forkReservation:terminal.forkReservation||null};
    async function handle(frame){
      if(!frame||typeof frame!=='object'||Array.isArray(frame)||frame.v!==1)throw fail('remote_protocol_error','Invalid terminal protocol frame');
      if(!attached){
        const supplied=Buffer.from(hash(typeof frame.token==='string'?frame.token:''),'hex'),expected=Buffer.from(metadata.tokenHash,'hex');
        if(frame.type!=='attach'||frame.id!==identity.id||supplied.length!==expected.length||!crypto.timingSafeEqual(supplied,expected)||frame.epoch!=null&&frame.epoch!==terminal.epoch)throw fail('authentication_failed','Terminal attach authentication failed');
        if(!['observe','control'].includes(frame.mode)||typeof frame.consumerId!=='string'||!frame.consumerId||!Number.isSafeInteger(frame.afterSeq)||frame.afterSeq<0||frame.afterSeq>terminal.headSeq)throw fail('bad_attach','Invalid terminal cursor or mode');
        if(frame.expectedFence!=null&&(!Number.isSafeInteger(frame.expectedFence)||frame.expectedFence<1))throw fail('writer_fenced','Invalid terminal writer fence');
        fence=frame.expectedFence||1;
        let previous=null,firstSeq=null;
        for await(const event of eventRecords()){
          if(event.eventVersion!==1||event.generation!==terminal.generation||!Number.isSafeInteger(event.seq)||event.seq<1||previous!=null&&event.seq!==previous+1||event.seq>terminal.headSeq)throw fail('remote_terminal_corrupt','Terminal event sequence is invalid');
          if(firstSeq===null){firstSeq=event.seq;if(frame.afterSeq<firstSeq-1)throw fail('cursor_gap','Terminal cursor precedes the inherited event prefix');}
          previous=event.seq;
          if(event.seq>frame.afterSeq)await send({type:'event',event});
        }
        if((previous??frame.afterSeq)!==terminal.headSeq)throw fail('remote_terminal_corrupt','Terminal journal does not reach the closed snapshot');
        attached=true;lastAck=frame.afterSeq;
        await send({type:'attached',id:terminal.id,epoch:terminal.epoch,binding:terminal.binding,fence,retainedFromSeq:firstSeq,...snapshot});return;
      }
      if(frame.epoch!=null&&frame.epoch!==terminal.epoch)throw fail('epoch_mismatch','Terminal owner epoch differs');
      if(frame.type==='detach'){finish();return;}
      if(frame.type==='ack'){
        if(frame.epoch!==terminal.epoch||!Number.isSafeInteger(frame.throughSeq)||frame.throughSeq<lastAck||frame.throughSeq>terminal.headSeq)throw fail('bad_ack','Invalid terminal acknowledgement');
        lastAck=frame.throughSeq;return;
      }
      if(frame.type==='query'){
        if(!Array.isArray(frame.opIds)||frame.opIds.length>256||frame.opIds.some(id=>typeof id!=='string'||id.length>256))throw fail('bad_query','Invalid terminal operation query');
        await send({type:'operations',operations:await lookup(frame.opIds)});return;
      }
      if(frame.type!=='call'||frame.epoch!==terminal.epoch||typeof frame.opId!=='string'||!frame.opId||frame.opId.length>256||!frame.args||typeof frame.args!=='object'||Array.isArray(frame.args))throw fail('bad_call','Invalid terminal call');
      if(frame.method==='status'){await send({type:'result',opId:frame.opId,ok:true,value:snapshot});return;}
      if(frame.fence!==fence)throw fail('writer_fenced','Terminal fence differs');
      const callDigest=digest(frame),[prior]=await lookup([frame.opId]);
      if(prior.status!=='not_found'&&prior.digest!==callDigest)throw fail('operation_conflict','Operation id belongs to different arguments');
      if(prior.result){await send(prior.result);return;}
      if(frame.method==='close'&&kind==='sleeping'){
        // The owner is gone: the person's explicit close ends the record here, whatever became of a close admitted earlier.
        let alreadyClosed=false;
        try{write(terminalPath,{...terminal,state:{...terminal.state,status:'closed',lifecycle:'closed',detached:false},closedAt:Date.now()});}
        catch(error){if(error.code!=='EEXIST')throw error;alreadyClosed=true;}
        await send({type:'result',opId:frame.opId,digest:callDigest,ok:true,value:{closed:true,sleeping:true,...(alreadyClosed?{alreadyClosed:true}:{})}});return;
      }
      if(prior.status!=='not_found')throw fail('remote_outcome_unknown','Prior operation has no durable result; it was not resent');
      if(frame.method==='close'){await send({type:'result',opId:frame.opId,digest:callDigest,ok:true,value:{closed:true,alreadyClosed:true}});return;}
      throw fail(kind==='sleeping'?'owner_hibernated':'remote_session_closed',kind==='sleeping'?'The remote owner is hibernating; wake it or close it explicitly':'Remote session is already closed; no operation was executed');
    }
    // A bounded streaming input loop naturally backpressures callers while disk
    // replay runs. It never reconnects ACP or opens a replacement execution owner.
    let input=rest;
    async function consume(){
      let end;
      while(!stopped&&(end=input.indexOf(10))>=0){
        if(end>MAX_FRAME)throw fail('remote_frame_too_large','Terminal input exceeds frame limit');
        const line=input.subarray(0,end);input=input.subarray(end+1);if(!line.length)continue;
        let frame;try{frame=JSON.parse(line.toString('utf8'));}catch{throw fail('remote_protocol_error','Invalid terminal JSON');}
        try{await handle(frame);}catch(error){
          if(!attached)throw error;
          await send({type:'error',...(typeof frame.opId==='string'?{opId:frame.opId}:{}),error:{code:error.code||'remote_terminal_error',message:String(error.message||error).slice(0,1000)}});
        }
      }
      if(input.length>MAX_FRAME)throw fail('remote_frame_too_large','Terminal input exceeds frame limit');
    }
    await consume();
    for await(const chunk of process.stdin){if(stopped)break;input=Buffer.concat([input,chunk]);await consume();}
    finish();
  }
  async function bootstrap(input,rest){
    if(Number(process.versions.node.split('.')[0])<22)throw fail('remote_node_unsupported','Remote persistent sessions require Node.js >=22');
    const {identity,sessionOptions,create,workerSource,workerHash,runtimeDir,bootstrapSpec,adapterBootstrapSource,eventBlockBytes,eventMaxSealBytes}=input;
    // How long to wait for the owner to have started its Agent. The same for a
    // first start and a rebuild; a caller may wait for less, never for more —
    // than 65 s, or than the start an Agent declares, when its first start can
    // take minutes.
    const cap=Number.isSafeInteger(input.agentStartTimeoutMs)&&input.agentStartTimeoutMs>0?Math.min(input.agentStartTimeoutMs,600000):65000;
    const readyWaitMs=Number.isSafeInteger(input.readyWaitMs)&&input.readyWaitMs>0?Math.min(input.readyWaitMs,cap):cap;
    // How long a wake or a sleeping attach waits for the hibernated owner's process to be gone.
    const exitWaitMs=Number.isSafeInteger(input.exitWaitMs)&&input.exitWaitMs>=0?Math.min(input.exitWaitMs,10000):3000;
    if(input.type!=='bootstrap'||input.v!==1||!identity||! /^[a-zA-Z0-9_-]{16,80}$/.test(identity.id)||! /^[a-f0-9]{64}$/.test(identity.token)||!identity.binding||typeof identity.binding!=='object')throw fail('remote_bad_bootstrap','Invalid remote execution identity');
    if(typeof runtimeDir!=='string'||/\0|\r|\n/.test(runtimeDir)||!(runtimeDir.startsWith('/')||runtimeDir==='~'||runtimeDir.startsWith('~/')))throw fail('remote_bad_bootstrap','Invalid remote runtime path');
    let root;try{root=fs.realpathSync(expand(runtimeDir));}catch(error){if(error.code==='ENOENT')throw fail('remote_prepare_required','Explicitly prepare the remote runtime first');throw error;}
    // The configured host and its dependency runtime are trusted, including
    // shared/admin-managed roots and ancestors. Secrets and execution state
    // still require the private directories/files checked below.
    const runtimeStat=fs.statSync(root);
    if(!runtimeStat.isDirectory()){
      const runtimeSafety={path:root,uid:runtimeStat.uid,gid:runtimeStat.gid,mode:(runtimeStat.mode&0o7777).toString(8).padStart(4,'0'),reason:'not_directory',currentUid:process.getuid(),runtimeRoot:root,trustable:false};
      throw Object.assign(fail('remote_unsafe_runtime',`Unsafe remote runtime path ${JSON.stringify(root)}: uid=${runtimeSafety.uid} gid=${runtimeSafety.gid} mode=${runtimeSafety.mode} reason=${runtimeSafety.reason}`),{details:{runtimeSafety}});
    }
    const runs=path.join(root,'durable-runs');
    if(create){try{fs.mkdirSync(runs,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}}
    try{privateDir(runs);}catch(error){if(error.code==='ENOENT')throw fail('remote_broker_lost','Remote execution registry is missing; the original prompt will not be resent');throw error;}
    const directory=path.join(runs,identity.id),metadataFile=path.join(directory,'launch.json');
    const recovery=input.recover||null;
    // Explicit recreate: the reader gave up on an owner that stopped on a
    // persistence failure. Unlike terminal recovery there is no clean-close
    // receipt to verify — that is exactly the situation — so the only safe
    // proof is that the old owner process is gone. Never archive a live owner.
    // A failed preflight must not consume this start-once identity — nor, for a wake, the sleeping owner it would set aside.
    const preflight=()=>{
      if(typeof workerSource!=='string'||typeof workerHash!=='string'||hash(workerSource)!==workerHash)throw fail('remote_worker_invalid','Remote worker artifact failed integrity validation');
      for(const name of bootstrapSpec.server?[]:['@agentclientprotocol/sdk',bootstrapSpec.adapterPackage]){
        let version;try{version=JSON.parse(fs.readFileSync(path.join(root,'node_modules',name,'package.json'),'utf8')).version;}catch{}
        if(version!==bootstrapSpec.packages[name])throw fail('remote_prepare_required','Explicitly prepare the pinned remote ACP runtime before starting');
      }
    };
    let recreated=false;
    // Wake is judged before anything is set aside: it cannot be combined with the other replacements.
    const wake=input.wake||null;
    if(wake&&(recovery||create||input.recreate===true||typeof wake!=='object'||typeof wake.epoch!=='string'||!wake.epoch||!Number.isSafeInteger(wake.headSeq)||wake.headSeq<0))throw fail('remote_wake_invalid','Wake cannot be combined with terminal recovery, recreate or a first start');
    if(input.recreate===true){
      if(recovery||create)throw fail('remote_recreate_invalid','Recreate cannot be combined with terminal recovery or a first start');
      const lock=directory+'.recreate-lock';
      try{fs.mkdirSync(lock,{mode:0o700});}catch(error){throw fail(error.code==='EEXIST'?'remote_recreate_in_progress':error.code||'remote_recreate_lock_failed','Another recreate is in progress');}
      recoveryLock=lock;write(path.join(lock,'owner.json'),{pid:process.pid,hostname:os.hostname(),createdAt:Date.now()});
      try{
        // The owner file is the evidence that this id really had an owner. Without
        // it recreate would be "mint an owner for any id", which is exactly what
        // the start-once tombstone model forbids. (A directory an operator already
        // set aside needs no recreate: the Host clears the epoch and an ordinary
        // first start takes over.)
        const previous=JSON.parse(fs.readFileSync(privateFile(path.join(directory,'broker-owner.json')),'utf8'));
        if(previous.id!==identity.id)throw fail('remote_binding_mismatch','The existing owner directory belongs to a different owner');
        if(previous.pid&&Number.isInteger(previous.pid)){
          // Signal 0 probes liveness without touching the process. An owner that is leaving after it was lost
          // is given up to `exitWaitMs` to be gone; one that is alive after that still owns this directory and must
          // be closed through the normal path. Its start time, when it recorded one, tells a reused pid from it.
          if(!(await exited(previous.pid,exitWaitMs,previous.pidStart)))throw fail('remote_owner_alive','The previous owner is still running; close it before recreating');
        }
        const archive=directory+'.recreated-'+Date.now();
        if(fs.existsSync(directory))fs.renameSync(directory,archive);
        recreated=true;
      }finally{recoveryLock=null;try{fs.rmSync(lock,{recursive:true,force:true});}catch{}}
    }
    // Wake: the owner put itself to sleep (lib/durable-broker.js hibernate) and the
    // Host holds its durable receipt. The proof is `sleep.json` matching that
    // receipt and a process that is gone; a live owner is never archived.
    let woken=false;
    if(wake){
      const lock=directory+'.wake-lock';
      try{fs.mkdirSync(lock,{mode:0o700});}catch(error){throw fail(error.code==='EEXIST'?'remote_wake_in_progress':error.code||'remote_wake_lock_failed','Another wake is in progress');}
      recoveryLock=lock;write(path.join(lock,'owner.json'),{pid:process.pid,hostname:os.hostname(),createdAt:Date.now()});
      try{
        const sleep=readSleep(directory,identity);
        if(sleep.epoch!==wake.epoch||sleep.headSeq!==wake.headSeq)throw fail('remote_sleep_mismatch','The sleeping owner differs from the record the Host keeps');
        if(!(await exited(sleep.pid,exitWaitMs,sleep.pidStart)))throw fail('remote_owner_alive','The previous owner is still running; close it before waking');
        preflight();
        const previous=JSON.parse(fs.readFileSync(privateFile(path.join(directory,'broker-owner.json')),'utf8'));
        if(previous.id!==identity.id)throw fail('remote_binding_mismatch','The existing owner directory belongs to a different owner');
        const archive=directory+'.slept-'+Date.now();
        if(fs.existsSync(directory))fs.renameSync(directory,archive);
        woken=true;
      }finally{recoveryLock=null;try{fs.rmSync(lock,{recursive:true,force:true});}catch{}}
    }
    if(recovery){
      if(create||typeof identity.epoch!=='string'||!identity.epoch||!Number.isSafeInteger(recovery.seq)||recovery.seq<1||typeof recovery.turnId!=='string'||!recovery.turnId||typeof recovery.requestId!=='string'||!recovery.requestId||!Number.isInteger(recovery.code)||recovery.code===-32600||typeof recovery.closeOpId!=='string'||!recovery.closeOpId)throw fail('remote_recovery_invalid','Invalid terminal recovery evidence');
      const lock=directory+'.recovery-lock';
      try{fs.mkdirSync(lock,{mode:0o700});}catch(error){throw fail(error.code==='EEXIST'?'remote_recovery_in_progress':error.code||'remote_recovery_lock_failed','Another terminal recovery is in progress');}
      recoveryLock=lock;write(path.join(lock,'owner.json'),{pid:process.pid,hostname:os.hostname(),createdAt:Date.now()});
      const terminalFrom=dir=>{
        try{
          const terminal=JSON.parse(fs.readFileSync(privateFile(path.join(dir,'terminal.json')),'utf8')),state=terminal.state;
          return terminal.v===1&&terminal.id===identity.id&&terminal.epoch===identity.epoch&&JSON.stringify(terminal.binding)===JSON.stringify(identity.binding)&&terminal.headSeq===recovery.seq&&terminal.generation===identity.binding.generation&&!terminal.persistenceFailure&&state?.status==='closed'&&!state.busy&&!state.pendingTurns&&!state.activeTurn&&!state.cancelling&&!state.steeringUncertain&&!state.pendingPermissions?.length&&!state.pendingElicitations?.length?terminal:null;
        }catch{return null;}
      };
      let terminal=terminalFrom(directory),deadline=Date.now()+10000;
      while(!terminal&&fs.existsSync(path.join(directory,'broker-owner.json'))&&Date.now()<deadline){await new Promise(resolve=>setTimeout(resolve,50));terminal=terminalFrom(directory);}
      if(!terminal){
        // Only a replacement that never initialized a broker may be set aside.
        // An existing live/unknown owner is never killed or replaced here.
        if(fs.existsSync(path.join(directory,'broker-owner.json')))throw fail('remote_recovery_not_terminal','The owner has no durable terminal receipt');
        const candidates=fs.readdirSync(runs).filter(name=>name.startsWith(identity.id+'.recovery-')&&!name.endsWith('.recovery-lock')).map(name=>path.join(runs,name)).filter(candidate=>terminalFrom(candidate)).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs);
        if(!candidates.length)throw fail('remote_broker_lost','The archived terminal owner is unavailable');
        if(fs.existsSync(directory))fs.renameSync(directory,directory+'.interrupted-'+crypto.randomUUID());
        fs.renameSync(candidates[0],directory);terminal=terminalFrom(directory);
      }
      privateDir(directory);
      const metadata=JSON.parse(fs.readFileSync(privateFile(metadataFile),'utf8'));
      const tokenHash=Buffer.from(hash(identity.token),'hex'),expectedHash=Buffer.from(String(metadata.tokenHash||''),'hex');
      if(metadata.id!==identity.id||metadata.protocol!=='dsh-acp-broker/1'||metadata.epoch!==identity.epoch||expectedHash.length!==tokenHash.length||!crypto.timingSafeEqual(tokenHash,expectedHash)||JSON.stringify(metadata.binding)!==JSON.stringify(identity.binding))throw fail('remote_binding_mismatch','Remote execution identity does not match this binding');
      const readTail=file=>{
        const size=fs.statSync(privateFile(file)).size,start=Math.max(0,size-(32*1024*1024+65536)),buffer=Buffer.alloc(size-start),fd=fs.openSync(file,'r');
        let text='';try{if(buffer.length)fs.readSync(fd,buffer,0,buffer.length,start);text=buffer.toString('utf8');}finally{fs.closeSync(fd);}
        if(start)text=text.slice(text.indexOf('\n')+1);
        return text.split('\n').filter(Boolean).map(line=>JSON.parse(line));
      };
      const readEventTail=file=>{
        const values=[];
        for(const segment of rollingSegments(file).reverse()){
          let parsed;
          if(segment.compressed){
            const compressed=fs.readFileSync(privateFile(segment.file));
            if(compressed.length!==segment.gzipBytes)throw fail('remote_terminal_corrupt','Terminal journal block is truncated');
            const raw=zlib.gunzipSync(compressed,{maxOutputLength:segment.rawBytes+1});
            if(raw.length!==segment.rawBytes)throw fail('remote_terminal_corrupt','Terminal journal block size differs from its index');
            parsed=raw.toString('utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
          }else parsed=readTail(segment.file);
          values.unshift(...parsed);if(values.length>=2)break;
        }
        return values.slice(-2);
      };
      const operations=readTail(path.join(directory,'broker-operations.ndjson')),close=operations.filter(operation=>operation.method==='close').at(-1);
      if(close?.opId!==recovery.closeOpId||close.status!=='completed'||close.durable!==true||close.result?.ok!==true||close.result?.durable!==true)throw fail('remote_recovery_not_terminal','The terminal receipt belongs to a different close operation');
      const events=readEventTail(path.join(directory,'broker-events.ndjson')),stop=events.at(-1),error=events.at(-2);
      if(stop?.type!=='stop'||stop.seq!==recovery.seq||stop.turnId!==recovery.turnId||stop.requestId!==recovery.requestId||stop.stopReason!=='error'||stop.busy!==false||stop.pendingTurns!==0||stop.submitted!==true)throw fail('remote_recovery_not_terminal','The final journal event is not a terminal failed Turn');
      if(error?.type!=='error'||error.seq!==stop.seq-1||error.turnId!==stop.turnId||error.requestId!==stop.requestId||error.code!==recovery.code||error.fatal!==false)throw fail('remote_recovery_not_terminal','The failed Turn lacks its matching Agent error response');
      const backup=directory+'.recovery-'+crypto.randomUUID();
      if(fs.existsSync(backup))throw fail('remote_recovery_backup_conflict','Recovery backup already exists');
      fs.renameSync(directory,backup);fs.mkdirSync(directory,{mode:0o700});
    }
    if(create&&!fs.existsSync(directory)||recovery||woken)preflight();
    let fresh=!!recovery||recreated||woken;
    if(create||recreated||woken){try{fs.mkdirSync(directory,{mode:0o700});fresh=true;}catch(error){if(error.code!=='EEXIST')throw error;}}
    try{privateDir(directory);}catch(error){if(error.code==='ENOENT')throw fail('remote_broker_lost','Remote execution is missing; refusing to recreate it');throw error;}
    if(fresh){
      if(typeof workerSource!=='string'||typeof workerHash!=='string'||hash(workerSource)!==workerHash)throw fail('remote_worker_invalid','Remote worker artifact failed integrity validation');
      const artifacts=path.join(root,'durable-workers');try{fs.mkdirSync(artifacts,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}privateDir(artifacts);
      const artifact=path.join(artifacts,workerHash+'.mjs');
      if(!fs.existsSync(artifact)){
        const temporary=path.join(artifacts,'.worker-'+crypto.randomUUID());
        const fd=fs.openSync(temporary,'wx',0o600);
        try{fs.writeFileSync(fd,workerSource);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
        try{
          // Hard-link publication is atomic and exclusive: concurrent startups
          // either publish a complete artifact or verify the winner's full bytes.
          try{fs.linkSync(temporary,artifact);}catch(error){if(error.code!=='EEXIST')throw error;}
        }finally{
          if(path.dirname(path.resolve(temporary))!==artifacts||!path.basename(temporary).startsWith('.worker-'))throw fail('remote_worker_path','Unexpected worker temporary path');
          fs.unlinkSync(temporary);
        }
        const directoryFd=fs.openSync(artifacts,'r');try{fs.fsyncSync(directoryFd);}finally{fs.closeSync(directoryFd);}
      }
      privateFile(artifact);if(hash(fs.readFileSync(artifact))!==workerHash)throw fail('remote_worker_invalid','Existing worker artifact does not match its digest');
      const temp=fs.realpathSync('/tmp'),socketDirectory=fs.mkdtempSync(path.join(temp,'dsh-acp-'));
      fs.chmodSync(socketDirectory,0o700);privateDir(socketDirectory);
      const socketPath=path.join(socketDirectory,'broker.sock');
      if(Buffer.byteLength(socketPath)>100)throw fail('remote_socket_path','Private socket path is too long');
      const epoch=recovery?identity.epoch:crypto.randomUUID(),metadata={protocol:'dsh-acp-broker/1',id:identity.id,epoch,binding:identity.binding,tokenHash:hash(identity.token),socketPath,workerHash,createdAt:Date.now()};
      write(metadataFile,metadata);
      const log=fs.openSync(path.join(directory,'worker.log'),'wx',0o600);
      try{
        const child=spawn(process.execPath,[artifact],{cwd:root,env:{...process.env,DSH_ACP_DEBUG:''},detached:true,stdio:['pipe',log,log]});
        child.on('error',()=>{});child.stdin.on('error',()=>{});
        child.stdin.end(JSON.stringify({directory,socketPath,identity:{...identity,epoch},sessionOptions,bootstrapSpec,adapterBootstrapSource,...(eventBlockBytes?{eventBlockBytes}:{}),...(eventMaxSealBytes?{eventMaxSealBytes}:{})})+'\n');
        child.unref();
      }finally{fs.closeSync(log);}
    }
    // An existing directory is a start-once tombstone. A missing socket/owner
    // never authorizes starting a replacement adapter or resending its prompt.
    const deadline=Date.now()+readyWaitMs;
    let metadata;
    while(Date.now()<deadline){
      try{privateFile(metadataFile);metadata=JSON.parse(fs.readFileSync(metadataFile,'utf8'));break;}catch(error){if(error.code!=='ENOENT')throw error;}
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    if(!metadata)throw fail('remote_broker_unavailable','Remote startup was interrupted; refusing to start another owner');
    const tokenHash=Buffer.from(hash(identity.token),'hex'),expectedHash=Buffer.from(String(metadata.tokenHash||''),'hex');
    if(metadata.id!==identity.id||metadata.protocol!=='dsh-acp-broker/1'||expectedHash.length!==tokenHash.length||!crypto.timingSafeEqual(tokenHash,expectedHash)||JSON.stringify(metadata.binding)!==JSON.stringify(identity.binding)||identity.epoch&&identity.epoch!==metadata.epoch)throw fail('remote_binding_mismatch','Remote execution identity does not match this binding');
    const readyFile=path.join(directory,'ready.json');
    while(!fs.existsSync(readyFile)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));
    if(!fs.existsSync(readyFile)){
      // The owner writes this once its Agent has started, or failed to. An owner
      // that is listening but has not written it is alive and still starting:
      // nothing was lost, and a later attach finds it.
      const listening=await new Promise(resolve=>{const probe=net.createConnection(metadata.socketPath);probe.once('connect',()=>{probe.destroy();resolve(true);});probe.once('error',()=>resolve(false));});
      if(listening)throw fail('remote_owner_starting','The remote owner is still starting its Agent; nothing was resent. Retry in a moment to attach to it');
      throw fail('remote_broker_unavailable','Remote startup was interrupted; refusing to start another owner');
    }
    privateFile(readyFile);privateDir(path.dirname(metadata.socketPath));
    if(path.basename(metadata.socketPath)!=='broker.sock')throw fail('remote_private_socket','Invalid private socket name');
    socket=net.createConnection(metadata.socketPath);
    let terminalFallback=false,everConnected=false;
    socket.once('error',()=>{
      if(everConnected)return finish();
      terminalFallback=true;socket.destroy();
      void serveTerminal(directory,metadata,identity,rest,exitWaitMs).catch(finish);
    });
    socket.once('connect',()=>{
      everConnected=true;
      if(stopped)return socket.destroy();
      if(rest.length)socket.write(rest);
      process.stdin.pipe(socket);socket.pipe(process.stdout);
      process.stdin.resume();
    });
    socket.once('close',()=>{if(!terminalFallback)finish();});
    releaseRecoveryLock();
  }
  const onFirst=chunk=>{
    first=Buffer.concat([first,chunk]);
    if(first.length>4*1024*1024){process.stdin.removeListener('data',onFirst);finish(fail('remote_frame_too_large','Bootstrap frame exceeds limit'));return;}
    const end=first.indexOf(10);if(end<0)return;
    process.stdin.pause();process.stdin.removeListener('data',onFirst);
    let input;try{input=JSON.parse(first.subarray(0,end).toString('utf8'));}catch{finish(fail('remote_bad_bootstrap','Invalid bootstrap JSON'));return;}
    void bootstrap(input,first.subarray(end+1)).catch(finish);
  };
  process.stdin.on('data',onFirst);
  process.stdin.on('error',()=>finish());process.stdout.on('error',()=>finish());
  process.on('SIGTERM',()=>finish());
}

// What the interactive shell prints on stderr, naming the node it put on PATH,
// just before it is replaced by that node.
const LAUNCHER_MARKER='[dsh-acp-launcher] ';
// Only a plain absolute path may be run in place of the shell's own lookup.
const directNode=value=>typeof value==='string'&&value.startsWith('/')&&!/[\0\r\n]/.test(value)?value:null;

export function buildDurableLaunchSpec(opts={}) {
  const base=buildRemoteAcpLaunchSpec(opts);
  // An Agent may declare how long its start takes. The launcher then waits that long for the owner to be ready —
  // a first start of Hermes can take minutes — and a caller may still ask for less, never for more.
  const declaredStart=Number.isSafeInteger(ACP_AGENTS[base.payload.agent]?.startTimeoutMs)?ACP_AGENTS[base.payload.agent].startTimeoutMs:0;
  const readyWaitMs=declaredStart?Math.min(Number.isSafeInteger(opts.readyWaitMs)&&opts.readyWaitMs>0?opts.readyWaitMs:declaredStart,declaredStart):opts.readyWaitMs;
  const source='('+durableRemoteHelper.toString()+')()';
  const missingNode=JSON.stringify({v:1,type:'fatal',error:{code:'remote_node_missing',message:'Remote Node.js is missing; activate Node.js >=22 in the remote login shell, then explicitly prepare ACP'}});
  const script='exec 1>&3 3>&-; command -v node >/dev/null 2>&1 || { printf \'%s\\n\' '+quote(missingNode)+'; exit 127; }; printf '+quote(LAUNCHER_MARKER+'%s\\n')+' "$(command -v node)" >&2; exec node -e '+quote(source);
  const shellCommand='exec /bin/bash -ic '+quote(script)+' 3>&1 1>&2';
  const args=[...base.args.slice(0,-1)];
  // The shell is what puts the owner's Node.js on the user's PATH, so a launch
  // that starts an owner keeps it: the Agent then begins under the user's own
  // environment. A later attach starts nothing and only pipes to the owner, so
  // it runs the node the shell last named, directly. The shell command stays
  // beside it as the way back when that node is gone or too old.
  const node=opts.create===true||opts.recreate===true||opts.recover||opts.wake?null:directNode(opts.nodePath);
  const remoteCommand=node?'exec '+quote(node)+' -e '+quote(source):shellCommand;
  const workerSource=opts.workerSource??readFileSync(new URL('./durable-worker-bundle.js',import.meta.url),'utf8');
  return {...base,args:[...args,remoteCommand],remoteCommand,...(node?{fallbackArgs:[...args,shellCommand]}:{}),
    bootstrap:{v:1,type:'bootstrap',identity:opts.identity,create:opts.create===true,
      ...(opts.recover?{recover:opts.recover}:{}),...(opts.recreate===true?{recreate:true}:{}),
      ...(opts.wake?{wake:{epoch:String(opts.wake.epoch),headSeq:opts.wake.headSeq}}:{}),
      runtimeDir:base.payload.runtimeDir,sessionOptions:opts.sessionOptions,
      ...(readyWaitMs?{readyWaitMs}:{}),...(declaredStart?{agentStartTimeoutMs:declaredStart}:{}),...(opts.eventBlockBytes?{eventBlockBytes:opts.eventBlockBytes}:{}),...(opts.eventMaxSealBytes?{eventMaxSealBytes:opts.eventMaxSealBytes}:{}),
      ...(Number.isSafeInteger(opts.exitWaitMs)&&opts.exitWaitMs>=0?{exitWaitMs:Math.min(opts.exitWaitMs,10000)}:{}),
      bootstrapSpec:base.payload,adapterBootstrapSource:base.bootstrapSource,
      ...(opts.create||opts.recover||opts.recreate||opts.wake?{workerSource,workerHash:createHash('sha256').update(workerSource).digest('hex')}:{})}};
}
