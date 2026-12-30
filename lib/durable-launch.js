/** SSH is a disposable, authenticated pipe to a remote-owned ACP session. */
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {deflateRawSync} from 'node:zlib';
import {buildRemoteAcpLaunchSpec} from './acp-transport.js';
import {ACP_AGENTS} from './acp-agents.js';

const quote=value=>"'"+String(value).replace(/'/g,"'\\''")+"'";

// Serialized into the remote login shell. Configuration, credentials and the
// worker artifact arrive on stdin, never in argv, shell interpolation or logs.
export function durableRemoteHelper() {
  const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const net=require('node:net'),crypto=require('node:crypto'),zlib=require('node:zlib'),{spawn}=require('node:child_process');
  const {isDeepStrictEqual}=require('node:util'),{performance}=require('node:perf_hooks');
  const fail=(code,message,details)=>Object.assign(new Error(message),{code,...(details?{details}:{})});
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
  const present=file=>{try{fs.lstatSync(file);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}};
  const sameBinding=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const readRecord=(file,code)=>{
    privateFile(file);
    const raw=fs.readFileSync(file,'utf8');
    let record;try{record=JSON.parse(raw);}catch(error){if(!(error instanceof SyntaxError))throw error;throw fail(code,'Invalid JSON in remote execution record');}
    if(!record||typeof record!=='object'||Array.isArray(record))throw fail(code,'Invalid remote execution record');
    return record;
  };
  const readLaunch=(dir,identity,epoch)=>{
    privateDir(dir);
    const record=readRecord(path.join(dir,'launch.json'),'remote_binding_mismatch');
    if(record.id!==identity.id||record.protocol!=='dsh-acp-broker/1'||typeof record.epoch!=='string'||!record.epoch||epoch&&record.epoch!==epoch||!sameBinding(record.binding,identity.binding)||typeof record.tokenHash!=='string'||!/^[a-f0-9]{64}$/.test(record.tokenHash)||!crypto.timingSafeEqual(Buffer.from(hash(identity.token),'hex'),Buffer.from(record.tokenHash,'hex')))throw fail('remote_binding_mismatch','Remote execution identity does not match this binding');
    return record;
  };
  const readOwner=(dir,metadata)=>{
    const record=readRecord(path.join(dir,'broker-owner.json'),'remote_binding_mismatch');
    if(record.v!==1||record.id!==metadata.id||record.epoch!==metadata.epoch||!sameBinding(record.binding,metadata.binding)||!validPid(record.pid))throw fail('remote_binding_mismatch','Remote process record does not match the launcher identity');
    return record;
  };
  const validPid=pid=>Number.isSafeInteger(pid)&&pid>0&&pid<=0x7fffffff;
  const validStart=start=>Number.isSafeInteger(start)&&start>0?start:null;
  const matchSleepOwner=(sleep,owner)=>{
    if(sleep.epoch!==owner.epoch||sleep.pid!==owner.pid||validStart(sleep.pidStart)!==validStart(owner.pidStart))throw fail('remote_sleep_corrupt','Sleep record does not match the recorded owner process');
  };
  // Every current helper uses one per-id lock; old per-action locks are only
  // blockers. An older helper does not understand this lock: mixed writers
  // must not run concurrently. A lock left by SIGKILL is never auto-stolen.
  const legacyLocks=['wake','recreate','recovery'];
  const transitionPath=dir=>dir+'.transition-lock';
  const inProgress=mode=>fail(mode==='attach'?'remote_owner_starting':mode==='create'||mode==='close'?'remote_transition_in_progress':'remote_'+mode+'_in_progress','An owner transition is in progress; retry in a moment');
  const checkTransition=(dir,mode,includeCurrent=true)=>{
    if((includeCurrent&&present(transitionPath(dir)))||legacyLocks.some(action=>present(dir+'.'+action+'-lock')))throw inProgress(mode);
  };
  const withTransition=async(dir,mode,run)=>{
    const lock=transitionPath(dir);
    try{fs.mkdirSync(lock,{mode:0o700});}catch(error){if(error.code==='EEXIST')throw inProgress(mode);throw error;}
    try{
      checkTransition(dir,mode,false);
      write(path.join(lock,'owner.json'),{pid:process.pid,hostname:os.hostname(),createdAt:Date.now(),mode});
      return await run();
    }finally{try{fs.rmSync(lock,{recursive:true,force:true});}catch{}}
  };
  const archiveTo=(dir,target)=>{
    if(present(target))throw fail('remote_recovery_backup_conflict','Owner archive already exists');
    fs.renameSync(dir,target);
  };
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
    let sleep;
    try{sleep=readRecord(path.join(directory,'sleep.json'),'remote_sleep_corrupt');}
    catch(error){if(error.code==='ENOENT')throw fail('remote_broker_lost','The original remote owner is unavailable; its outcome is unknown and no prompt was resent');throw error;}
    if(sleep.v!==1||sleep.id!==identity.id||typeof sleep.epoch!=='string'||!sleep.epoch||!sameBinding(sleep.binding,identity.binding)||!validPid(sleep.pid)||!Number.isSafeInteger(sleep.headSeq)||sleep.headSeq<0||sleep.generation!==identity.binding.generation||typeof sleep.sessionId!=='string'||!sleep.sessionId||sleep.state?.status!=='detached'||sleep.persistenceFailure)throw fail('remote_sleep_corrupt','Sleep record identity or state is invalid');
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
    const expected=validStart(start);
    const began=startTime(pid);
    if(began!==null&&expected!==null&&began!==expected)return false;
    try{process.kill(pid,0);return true;}catch(error){return error.code!=='ESRCH';}
  };
  const exited=async(pid,waitMs,start)=>{
    // No wait asked for: one probe, as before a wait existed.
    if(!(waitMs>0))return !ownerAlive(pid,start);
    const alive=()=>ownerAlive(pid,start);
    const deadline=Date.now()+waitMs;
    while(!stopped&&alive()&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));
    return !alive();
  };
  const MAX_BOOTSTRAP=4*1024*1024;
  const noTransition=input=>[input.create,input.recover,input.recreate].every(value=>value===undefined||value===false);
  const validTarget=(nextEpoch,epoch)=>typeof nextEpoch==='string'&&nextEpoch.length===36&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(nextEpoch)&&nextEpoch.toLowerCase()!==epoch.toLowerCase();
  let first=Buffer.alloc(0),socket,stopped=false,continuationChild;
  function finish(error){
    if(stopped)return;stopped=true;
    if(error)process.stdout.write(JSON.stringify({v:1,type:'fatal',error:{code:error.code||'remote_broker_unavailable',message:String(error.message||error).slice(0,2000),...(error.details?{details:error.details}:{})}})+'\n');
    // This is the connected helper, never the detached worker it may have started.
    if(continuationChild){continuationChild.stdin.destroy();continuationChild.kill();}
    socket?.destroy();process.stdin.destroy();process.exitCode=error?2:0;
  }
  // Serves a finished owner's directory to the Host: a durably closed one through `terminal.json`, and — when
  // that is missing — a hibernated one through `sleep.json`. Only an authenticated, explicitly committed wake is
  // allowed to hand off to a new launch in the interactive remote shell.
  async function serveTerminal(directory,metadata,identity,rest,exitWaitMs,initial,kind='terminal'){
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
    const checkCurrent=()=>{
      let current;
      try{current=readLaunch(directory,identity,metadata.epoch);}catch(error){if(error.code==='ENOENT')checkTransition(directory,'attach');throw error;}
      if(current.socketPath!==metadata.socketPath)throw fail('remote_binding_mismatch','Remote execution changed since this attach');
      return current;
    };
    const readTerminal=()=>{
      const opened=openPrivate(terminalPath);
      let value;
      try{
        if(opened.size>MAX_FRAME)throw fail('remote_terminal_corrupt','Terminal snapshot exceeds limit');
        try{value=JSON.parse(fs.readFileSync(opened.fd,'utf8'));}
        catch(error){if(!(error instanceof SyntaxError))throw error;throw fail('remote_terminal_corrupt','Terminal snapshot is not valid JSON');}
      }finally{fs.closeSync(opened.fd);}
      if(!value||typeof value!=='object'||value.v!==1||value.id!==identity.id||value.epoch!==metadata.epoch||!sameBinding(value.binding,identity.binding)||value.state?.status!=='closed'||value.persistenceFailure||!Number.isSafeInteger(value.headSeq)||value.headSeq<0||value.generation!==identity.binding.generation)throw fail('remote_terminal_corrupt','Terminal snapshot identity or closed state is invalid');
      return value;
    };
    checkTransition(directory,'attach');
    checkCurrent();
    let terminal,ownerAlive=false;
    if(kind==='terminal'){
      try{terminal=readTerminal();}catch(error){if(error.code==='ENOENT')return serveTerminal(directory,metadata,identity,rest,exitWaitMs,initial,'sleeping');throw error;}
    }else{
      try{terminal=readSleep(directory,identity);}catch(error){
        // The active directory can move between the launch and receipt reads.
        if(error.code==='remote_broker_lost'){checkTransition(directory,'attach');checkCurrent();}
        throw error;
      }
      matchSleepOwner(terminal,readOwner(directory,metadata));
      // The record is durable; whether the process that wrote it has gone is reported to the Host, never assumed.
      ownerAlive=!(await exited(terminal.pid,exitWaitMs,terminal.pidStart));
      checkTransition(directory,'attach');
      checkCurrent();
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
    let attached=false,control=false,fence=1,lastAck=0;
    let offer,offerTimer;
    const expiredOffer=()=>fail('remote_wake_offer_expired','Remote wake offer expired without a timely commit');
    const invalidCommit=()=>fail('remote_wake_commit_invalid','Invalid remote wake commit');
    const canOffer=kind==='sleeping'&&!ownerAlive&&initial.wakeContinuation===1&&noTransition(initial)&&
      (initial.wake===undefined||initial.wake===false)&&initial.bootstrapSpec?.action==='start';
    const sessionFixed=options=>{
      const {eventSeq,resumeSessionId,replayedIds,requests,title,titleStatus,...fixed}=options;
      return fixed;
    };
    async function commit(frame){
      if(performance.now()>=offer.deadline)throw expiredOffer();
      const {bootstrap:next}=frame,wake=next?.wake,options=next?.sessionOptions;
      if(frame.type!=='wake_commit'||frame.nonce!==offer.nonce||Object.keys(frame).length!==4||
        next?.v!==1||next.type!=='bootstrap'||!noTransition(next)||next.wakeContinuation!==undefined||
        !wake||wake.epoch!==terminal.epoch||wake.headSeq!==terminal.headSeq||!validTarget(wake.nextEpoch,wake.epoch)||
        next.identity?.id!==identity.id||!crypto.timingSafeEqual(Buffer.from(hash(typeof next.identity.token==='string'?next.identity.token:''),'hex'),Buffer.from(metadata.tokenHash,'hex'))||
        !sameBinding(next.identity.binding,identity.binding)||next.identity.epoch!==undefined&&next.identity.epoch!==terminal.epoch||
        next.runtimeDir!==initial.runtimeDir||!isDeepStrictEqual(next.bootstrapSpec,initial.bootstrapSpec)||next.adapterBootstrapSource!==initial.adapterBootstrapSource||
        !options||!initial.sessionOptions||options.eventSeq!==terminal.headSeq||options.resumeSessionId!==terminal.sessionId||
        !isDeepStrictEqual(sessionFixed(options),sessionFixed(initial.sessionOptions))||
        typeof next.workerSource!=='string'||hash(next.workerSource)!==next.workerHash)throw invalidCommit();
      const body=JSON.stringify(next)+'\n';
      if(Buffer.byteLength(body)-1>MAX_BOOTSTRAP)throw invalidCommit();
      // Give an already observed EOF/SIGTERM a turn before dispatch. Once dispatched, a
      // lost connection is ambiguous and must be resolved using the reserved target epoch.
      await new Promise(resolve=>setImmediate(resolve));
      if(performance.now()>=offer.deadline)throw expiredOffer();
      if(stopped||process.stdin.destroyed||process.stdin.readableEnded)return;
      const attach={v:1,type:'attach',id:identity.id,token:identity.token,consumerId:offer.consumerId,afterSeq:terminal.headSeq,mode:'control'};
      // Preserve protocol stdout on fd 3 during bash startup. The sole argument is the same helper
      // source as an ordinary start; all session data still enters over stdin.
      const script='exec 1>&3 3>&-; command -v node >/dev/null 2>&1 || exit 127; exec node -e "$1"';
      const child=continuationChild=spawn('/bin/bash',['-ic',script,'dsh-wake','('+durableRemoteHelper.toString()+')()'],{stdio:['pipe',2,2,'pipe']});
      child.stdin.on('error',()=>{});
      child.once('error',()=>finish(fail('remote_wake_child_failed','Could not start the remote wake helper')));
      child.stdio[3].on('error',()=>finish(fail('remote_wake_child_failed','Remote wake helper output failed')));
      child.stdio[3].pipe(process.stdout,{end:false});
      child.once('close',code=>{continuationChild=undefined;if(!stopped){finish();process.exitCode=code??2;}});
      child.stdin.write(body+JSON.stringify(attach)+'\n');
    }
    // What every answer carries: a closed record says so, a sleeping one says so and whether its process is gone.
    const kind_={...(kind==='terminal'?{terminal:true}:{sleeping:true,terminal:false,ownerAlive,...(terminal.sleptAt?{sleptAt:terminal.sleptAt}:{})})};
    const snapshot={...kind_,state:terminal.state,requests:terminal.requests||[],headSeq:terminal.headSeq,generation:terminal.generation,forkReservation:terminal.forkReservation||null};
    async function handle(frame){
      if(!frame||typeof frame!=='object'||Array.isArray(frame)||frame.v!==1)throw fail('remote_protocol_error','Invalid terminal protocol frame');
      if(offer)return commit(frame);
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
        if(!stopped&&canOffer&&frame.mode==='control'&&(frame.reconnect===undefined||frame.reconnect===false)){
          checkTransition(directory,'attach');checkCurrent();
          if(present(terminalPath))throw fail('remote_session_closed','A closed owner cannot be woken');
          const nonce=crypto.randomUUID();
          offer={nonce,deadline:performance.now()+60000,consumerId:frame.consumerId};
          offerTimer=setTimeout(()=>finish(expiredOffer()),60000);
          await send({type:'wake_offer',id:terminal.id,epoch:terminal.epoch,binding:terminal.binding,generation:terminal.generation,headSeq:terminal.headSeq,nonce});return;
        }
        attached=true;control=frame.mode==='control';lastAck=frame.afterSeq;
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
      if(frame.fence!==fence||kind==='sleeping'&&frame.method==='close'&&!control)throw fail('writer_fenced','Terminal writer mode or fence differs');
      const callDigest=digest(frame);
      const checkedPrior=async()=>{
        const [prior]=await lookup([frame.opId]);
        if(prior.status!=='not_found'&&prior.digest!==callDigest)throw fail('operation_conflict','Operation id belongs to different arguments');
        return prior;
      };
      if(frame.method==='close'&&kind==='sleeping'){
        if(frame.recover||Object.keys(frame.args).length)throw fail('bad_call','Only explicit close is accepted for a sleeping owner');
        const result=await withTransition(directory,'close',async()=>{
          const current=checkCurrent(),sleep=readSleep(directory,identity);
          if(sleep.headSeq!==terminal.headSeq||sleep.sessionId!==terminal.sessionId)throw fail('remote_sleep_mismatch','Sleep receipt changed since this attach');
          matchSleepOwner(sleep,readOwner(directory,current));
          const prior=await checkedPrior();
          if(prior.result)return prior.result;
          let alreadyClosed=present(terminalPath);
          if(!alreadyClosed){
            if(!(await exited(sleep.pid,exitWaitMs,sleep.pidStart)))throw fail('remote_owner_alive','The sleeping owner is still exiting; retry close');
            if(stopped)throw fail('remote_detached','The caller detached before closing the sleeping owner');
            // A live broker can close during the wait. Preserve its receipt.
            alreadyClosed=present(terminalPath);
          }
          if(alreadyClosed)readTerminal();
          else{
            const value={...sleep,state:{...sleep.state,status:'closed',lifecycle:'closed',detached:false},closedAt:Date.now()};
            const temporary=path.join(directory,'.terminal-'+crypto.randomUUID()),fd=fs.openSync(temporary,'wx',0o600);
            try{
              try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
              fs.renameSync(temporary,terminalPath);
            }finally{try{fs.unlinkSync(temporary);}catch{}}
          }
          const directoryFd=fs.openSync(directory,'r');try{fs.fsyncSync(directoryFd);}finally{fs.closeSync(directoryFd);}
          return {type:'result',opId:frame.opId,digest:callDigest,ok:true,value:{closed:true,sleeping:true,...(alreadyClosed?{alreadyClosed:true}:{})}};
        });
        await send(result);return;
      }
      const prior=await checkedPrior();
      if(prior.result){await send(prior.result);return;}
      if(prior.status!=='not_found')throw fail('remote_outcome_unknown','Prior operation has no durable result; it was not resent');
      if(frame.method==='close'){await send({type:'result',opId:frame.opId,digest:callDigest,ok:true,value:{closed:true,alreadyClosed:true}});return;}
      throw fail(kind==='sleeping'?'owner_hibernated':'remote_session_closed',kind==='sleeping'?'The remote owner is hibernating; wake it or close it explicitly':'Remote session is already closed; no operation was executed');
    }
    // A bounded streaming input loop naturally backpressures callers while disk
    // replay runs. After the one-shot commit, the new helper owns the stream.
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
        if(continuationChild){clearTimeout(offerTimer);await forward(input);input=Buffer.alloc(0);return;}
      }
      if(input.length>MAX_FRAME)throw fail('remote_frame_too_large','Terminal input exceeds frame limit');
    }
    async function forward(chunk){
      const child=continuationChild;
      if(chunk.length&&!stopped&&child&&!child.stdin.destroyed)await new Promise(resolve=>child.stdin.write(chunk,()=>resolve()));
    }
    try{
      await consume();
      for await(const chunk of process.stdin){
        if(stopped)break;
        if(continuationChild)await forward(chunk);
        else{input=Buffer.concat([input,chunk]);await consume();}
      }
      finish();
    }finally{clearTimeout(offerTimer);}
  }
  async function bootstrap(input,rest){
    if(Number(process.versions.node.split('.')[0])<22)throw fail('remote_node_unsupported','Remote persistent sessions require Node.js >=22');
    const {identity,sessionOptions,create,workerSource,workerHash,runtimeDir,bootstrapSpec,adapterBootstrapSource,eventBlockBytes,eventMaxSealBytes,detachedIdleMs}=input;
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
    const ownerFile=path.join(directory,'broker-owner.json'),terminalFile=path.join(directory,'terminal.json');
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
    // Wake is judged before anything is set aside: it cannot be combined with the other replacements.
    const wake=input.wake||null;
    const traceWake=!!wake&&input.traceWake===true;
    const wakeStage=(phase,ms)=>{
      if(!traceWake||!Number.isSafeInteger(ms)||ms<0||ms>600000)return;
      try{process.stderr.write('[dsh-acp-wake-stage] '+phase+' '+ms+'\n');}catch{}
    };
    wakeStage('wake-helper-enter',0);
    if(wake&&(recovery||create||input.recreate===true||typeof wake!=='object'||typeof wake.epoch!=='string'||!wake.epoch||!Number.isSafeInteger(wake.headSeq)||wake.headSeq<0))throw fail('remote_wake_invalid','Wake cannot be combined with terminal recovery, recreate or a first start');
    const nextEpoch=wake?.nextEpoch;
    if(nextEpoch!==undefined&&!validTarget(nextEpoch,wake.epoch))throw fail('remote_wake_invalid','Wake target must be a distinct UUID v4');
    const recreate=input.recreate===true;
    if(recreate&&(recovery||create))throw fail('remote_recreate_invalid','Recreate cannot be combined with terminal recovery or a first start');
    const terminalRecoveryCode=code=>code==='agent_error'||(Number.isInteger(code)&&code!==-32600);
    if(recovery&&(create||typeof identity.epoch!=='string'||!identity.epoch||!Number.isSafeInteger(recovery.seq)||recovery.seq<1||typeof recovery.turnId!=='string'||!recovery.turnId||typeof recovery.requestId!=='string'||!recovery.requestId||!terminalRecoveryCode(recovery.code)||typeof recovery.closeOpId!=='string'||!recovery.closeOpId))throw fail('remote_recovery_invalid','Invalid terminal recovery evidence');
    const requireAttachedCaller=()=>{if(stopped)throw fail('remote_detached','The caller detached before starting a replacement owner');};
    const replaceLostOrSleeping=async()=>{
      const metadata=readLaunch(directory,identity,identity.epoch);
      if(wake&&metadata.epoch!==wake.epoch)throw fail('remote_sleep_mismatch','The sleeping owner differs from the record the Host keeps');
      const previous=readOwner(directory,metadata);
      const rejectTerminal=()=>{if(present(terminalFile))throw fail('remote_session_closed','A closed owner cannot be woken or recreated');};
      rejectTerminal();
      if(wake){
        const sleep=readSleep(directory,identity);
        if(sleep.epoch!==wake.epoch||sleep.headSeq!==wake.headSeq)throw fail('remote_sleep_mismatch','The sleeping owner differs from the record the Host keeps');
        matchSleepOwner(sleep,previous);
      }else if(present(path.join(directory,'sleep.json')))throw fail('owner_hibernated','A sleeping owner must be woken, not recreated');
      if(!(await exited(previous.pid,exitWaitMs,previous.pidStart)))throw fail('remote_owner_alive','The previous owner is still running; retry once it exits');
      requireAttachedCaller();
      // The worker may have published a terminal/sleep receipt while exiting.
      rejectTerminal();
      if(recreate&&present(path.join(directory,'sleep.json')))throw fail('owner_hibernated','A sleeping owner must be woken, not recreated');
      preflight();
      archiveTo(directory,directory+(wake?'.slept-':'.recreated-')+Date.now());
    };
    const recoverTerminal=async()=>{
      const terminalFrom=dir=>{
        try{
          privateDir(dir);
          const terminal=readRecord(path.join(dir,'terminal.json'),'remote_terminal_corrupt'),state=terminal.state;
          return terminal.v===1&&terminal.id===identity.id&&terminal.epoch===identity.epoch&&sameBinding(terminal.binding,identity.binding)&&terminal.headSeq===recovery.seq&&terminal.generation===identity.binding.generation&&!terminal.persistenceFailure&&state?.status==='closed'&&!state.busy&&!state.pendingTurns&&!state.activeTurn&&!state.cancelling&&!state.steeringUncertain&&!state.pendingPermissions?.length&&!state.pendingElicitations?.length?terminal:null;
        }catch{return null;}
      };
      if(present(directory))privateDir(directory);
      if(present(metadataFile))readLaunch(directory,identity,identity.epoch);
      let source=directory,terminal=terminalFrom(directory),deadline=Date.now()+10000;
      while(!stopped&&!terminal&&present(ownerFile)&&Date.now()<deadline){await new Promise(resolve=>setTimeout(resolve,50));terminal=terminalFrom(directory);}
      requireAttachedCaller();
      if(!terminal){
        // launch.json is published before spawn: even if no broker record has
        // appeared yet, an attempt bearing launch metadata may still start.
        if(present(ownerFile)||present(metadataFile))throw fail('remote_recovery_not_terminal','The owner has no durable terminal receipt');
        const candidates=fs.readdirSync(runs).filter(name=>name.startsWith(identity.id+'.recovery-')).map(name=>path.join(runs,name)).filter(candidate=>{
          if(!terminalFrom(candidate))return false;
          try{readLaunch(candidate,identity,identity.epoch);return true;}catch{return false;}
        }).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs);
        if(!candidates.length)throw fail('remote_broker_lost','The archived terminal owner is unavailable');
        source=candidates[0];
      }
      const metadata=readLaunch(source,identity,identity.epoch),previousPath=path.join(source,'broker-owner.json');
      if(source===directory&&!present(previousPath))throw fail('remote_recovery_not_terminal','The current terminal owner has no process record');
      if(present(previousPath)){
        const previous=readOwner(source,metadata);
        if(!(await exited(previous.pid,exitWaitMs,previous.pidStart)))throw fail('remote_owner_alive','The previous owner is still exiting; retry terminal recovery');
        requireAttachedCaller();
      }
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
      const operations=readTail(path.join(source,'broker-operations.ndjson')),close=operations.filter(operation=>operation.method==='close').at(-1);
      if(close?.opId!==recovery.closeOpId||close.status!=='completed'||close.durable!==true||close.result?.ok!==true||close.result?.durable!==true)throw fail('remote_recovery_not_terminal','The terminal receipt belongs to a different close operation');
      const events=readEventTail(path.join(source,'broker-events.ndjson')),stop=events.at(-1),error=events.at(-2);
      if(stop?.type!=='stop'||stop.eventVersion!==1||stop.generation!==identity.binding.generation||stop.seq!==recovery.seq||stop.turnId!==recovery.turnId||stop.requestId!==recovery.requestId||stop.stopReason!=='error'||stop.busy!==false||stop.pendingTurns!==0||stop.submitted!==true)throw fail('remote_recovery_not_terminal','The final journal event is not a terminal failed Turn');
      if(error?.type!=='error'||error.eventVersion!==1||error.generation!==identity.binding.generation||error.seq!==stop.seq-1||error.turnId!==stop.turnId||error.requestId!==stop.requestId||error.code!==recovery.code||error.fatal!==false)throw fail('remote_recovery_not_terminal','The failed Turn lacks its matching Agent error response');
      preflight();
      // Leave an authenticated archive where it was until all evidence is
      // checked. In particular, never restore a foreign archive into the live path.
      if(source!==directory&&present(directory))archiveTo(directory,directory+'.interrupted-'+crypto.randomUUID());
      archiveTo(source,directory+'.recovery-'+crypto.randomUUID());
    };
    const startFresh=()=>{
      fs.mkdirSync(directory,{mode:0o700});privateDir(directory);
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
      const epoch=recovery?identity.epoch:(nextEpoch??crypto.randomUUID()),metadata={protocol:'dsh-acp-broker/1',id:identity.id,epoch,binding:identity.binding,tokenHash:hash(identity.token),socketPath,workerHash,createdAt:Date.now()};
      write(metadataFile,metadata);
      const log=fs.openSync(path.join(directory,'worker.log'),'wx',0o600);
      try{
        const child=spawn(process.execPath,[artifact],{cwd:root,env:{...process.env,DSH_ACP_DEBUG:''},detached:true,stdio:['pipe',log,log]});
        child.on('error',()=>{});child.stdin.on('error',()=>{});
        child.stdin.end(JSON.stringify({directory,socketPath,identity:{...identity,epoch},sessionOptions,bootstrapSpec,adapterBootstrapSource,detachedIdleMs,...(traceWake?{traceWake:true}:{}),...(input.resumeFallback===true?{resumeFallback:true}:{}),...(eventBlockBytes?{eventBlockBytes}:{}),...(eventMaxSealBytes?{eventMaxSealBytes}:{})})+'\n');
        child.unref();
        wakeStage('wake-worker-spawned',0);
      }finally{fs.closeSync(log);}
    };
    const transition=wake?'wake':recreate?'recreate':recovery?'recovery':create?'create':null;
    if(transition)await withTransition(directory,transition,async()=>{
      if(wake||recreate)await replaceLostOrSleeping();
      else if(recovery)await recoverTerminal();
      else{if(present(directory))return;preflight();}
      requireAttachedCaller();
      startFresh();
    });
    else checkTransition(directory,'attach');
    try{privateDir(directory);}catch(error){
      if(error.code!=='ENOENT')throw error;
      checkTransition(directory,'attach');
      // If a transition just released its lock, its new directory is already visible.
      if(!present(directory))throw fail('remote_broker_lost','Remote execution is missing; refusing to recreate it');
      privateDir(directory);
    }
    // An existing directory is a start-once tombstone. A missing socket/owner
    // never authorizes starting a replacement adapter or resending its prompt.
    const deadline=Date.now()+readyWaitMs;
    // Once the transition lock is released, a targeted wake must not follow a successor.
    const expectedEpoch=nextEpoch??(wake||recreate?null:identity.epoch);
    let metadata;
    while(Date.now()<deadline){
      try{metadata=readLaunch(directory,identity,expectedEpoch);break;}catch(error){if(error.code!=='ENOENT')throw error;checkTransition(directory,'attach');}
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    if(!metadata)throw fail('remote_broker_unavailable','Remote startup was interrupted; refusing to start another owner');
    const readyFile=path.join(directory,'ready.json');
    while(!fs.existsSync(readyFile)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));
    if(!fs.existsSync(readyFile)){
      // The owner writes this once its Agent has started, or failed to. An owner
      // that is listening but has not written it is alive and still starting:
      // nothing was lost, and a later attach finds it.
      if(!checkSocket(metadata.socketPath))throw fail('remote_broker_lost','The original remote owner is unavailable; its outcome is unknown and no prompt was resent',{socketGone:true});
      const listening=await new Promise(resolve=>{const probe=net.createConnection(metadata.socketPath);probe.once('connect',()=>{probe.destroy();resolve(true);});probe.once('error',()=>resolve(false));});
      if(listening)throw fail('remote_owner_starting','The remote owner is still starting its Agent; nothing was resent. Retry in a moment to attach to it');
      throw fail('remote_broker_unavailable','Remote startup was interrupted; refusing to start another owner');
    }
    function checkSocket(socketPath){
      if(typeof socketPath!=='string'||!path.isAbsolute(socketPath)||path.basename(socketPath)!=='broker.sock')throw fail('remote_private_socket','Invalid private socket path');
      try{privateDir(path.dirname(socketPath));return true;}
      catch(error){if(error.code==='ENOENT')return false;throw error;}
    }
    privateFile(readyFile);
    if(!checkSocket(metadata.socketPath)){
      // A reboot clears /tmp, so the old socket directory is gone. The durable
      // directory may still hold a closed or sleeping receipt to serve; if it
      // holds neither, serveTerminal reports the owner as lost rather than a
      // raw filesystem error.
      void serveTerminal(directory,metadata,identity,rest,exitWaitMs,input).catch(error=>{
        if(error?.code==='remote_broker_lost')error.details={...(error.details||{}),socketGone:true};
        finish(error);
      });
      return;
    }
    if(traceWake){
      let timingFd;
      try{
        timingFd=fs.openSync(readyFile,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
        const stat=fs.fstatSync(timingFd);
        if(stat.isFile()&&stat.uid===process.getuid()&&stat.nlink===1&&!(stat.mode&0o077)&&stat.size<=4096){
          const buffer=Buffer.alloc(4097),size=fs.readSync(timingFd,buffer,0,buffer.length,0);
          if(size>4096)throw new Error('Oversized wake timing receipt');
          const record=JSON.parse(buffer.toString('utf8',0,size));
          if(record.ok===true&&record.epoch===metadata.epoch&&record.wakeTiming){
            wakeStage('wake-worker-setup',record.wakeTiming.setupMs);
            wakeStage('wake-agent-start',record.wakeTiming.agentMs);
          }
        }
      }catch{}finally{if(timingFd!==undefined)try{fs.closeSync(timingFd);}catch{}}
      wakeStage('wake-helper-ready',0);
    }
    socket=net.createConnection(metadata.socketPath);
    let terminalFallback=false,everConnected=false;
    socket.once('error',()=>{
      if(everConnected)return finish();
      terminalFallback=true;socket.destroy();
      void serveTerminal(directory,metadata,identity,rest,exitWaitMs,input).catch(finish);
    });
    socket.once('connect',()=>{
      everConnected=true;
      if(stopped)return socket.destroy();
      if(rest.length)socket.write(rest);
      process.stdin.pipe(socket);socket.pipe(process.stdout);
      process.stdin.resume();
    });
    socket.once('close',()=>{if(!terminalFallback)finish();});
  }
  const onFirst=chunk=>{
    first=Buffer.concat([first,chunk]);
    const end=first.indexOf(10);
    if((end<0?first.length:end)>MAX_BOOTSTRAP){process.stdin.removeListener('data',onFirst);finish(fail('remote_frame_too_large','Bootstrap frame exceeds limit'));return;}
    if(end<0)return;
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
// Only the bundled helper is packed. Session data and credentials still arrive on stdin.
const helperBody='('+durableRemoteHelper.toString()+')()';
const packed=deflateRawSync(helperBody).toString('base64');
const helperCommand=`require("node:vm").compileFunction(require("node:zlib").inflateRawSync(Buffer.from("${packed}","base64"),{maxOutputLength:${Buffer.byteLength(helperBody)}}).toString("utf8"),["require"])(require)`;
// Only a plain absolute path may be run in place of the shell's own lookup.
const directNode=value=>typeof value==='string'&&value.startsWith('/')&&!/[\0\r\n]/.test(value)?value:null;

export function buildDurableLaunchSpec(opts={}) {
  const base=buildRemoteAcpLaunchSpec(opts);
  // An Agent may declare how long its start takes. The launcher then waits that long for the owner to be ready —
  // a first start of Hermes can take minutes — and a caller may still ask for less, never for more.
  const declaredStart=Number.isSafeInteger(ACP_AGENTS[base.payload.agent]?.startTimeoutMs)?ACP_AGENTS[base.payload.agent].startTimeoutMs:0;
  const readyWaitMs=declaredStart?Math.min(Number.isSafeInteger(opts.readyWaitMs)&&opts.readyWaitMs>0?opts.readyWaitMs:declaredStart,declaredStart):opts.readyWaitMs;
  const missingNode=JSON.stringify({v:1,type:'fatal',error:{code:'remote_node_missing',message:'Remote Node.js is missing; activate Node.js >=22 in the remote login shell, then explicitly prepare ACP'}});
  const script='exec 1>&3 3>&-; command -v node >/dev/null 2>&1 || { printf \'%s\\n\' '+quote(missingNode)+'; exit 127; }; printf '+quote(LAUNCHER_MARKER+'%s\\n')+' "$(command -v node)" >&2; exec node -e '+quote(helperCommand);
  const shellCommand='exec /bin/bash -ic '+quote(script)+' 3>&1 1>&2';
  const args=[...base.args.slice(0,-1)];
  // The shell is what puts the owner's Node.js on the user's PATH, so a launch
  // that starts an owner keeps it: the Agent then begins under the user's own
  // environment. A later attach starts nothing and only pipes to the owner, so
  // it runs the node the shell last named, directly. The shell command stays
  // beside it as the way back when that node is gone or too old.
  const startsWorker=opts.create===true||opts.recreate===true||opts.recover||opts.wake;
  const node=startsWorker?null:directNode(opts.nodePath);
  const remoteCommand=node?'exec '+quote(node)+' -e '+quote(helperCommand):shellCommand;
  const workerSource=startsWorker?(opts.workerSource??readFileSync(new URL('./durable-worker-bundle.js',import.meta.url),'utf8')):null;
  return {...base,args:[...args,remoteCommand],remoteCommand,...(node?{fallbackArgs:[...args,shellCommand]}:{}),
    bootstrap:{v:1,type:'bootstrap',identity:opts.identity,create:opts.create===true,
      ...(opts.recover?{recover:opts.recover}:{}),...(opts.recreate===true?{recreate:true}:{}),
      ...(opts.recreate===true&&opts.resumeFallback===true?{resumeFallback:true}:{}),
      ...(opts.wake?{wake:{epoch:String(opts.wake.epoch),headSeq:opts.wake.headSeq,...(opts.wake.nextEpoch===undefined?{}:{nextEpoch:opts.wake.nextEpoch})}}:{}),
      ...(opts.wake&&opts.traceWake===true?{traceWake:true}:{}),
      runtimeDir:base.payload.runtimeDir,sessionOptions:opts.sessionOptions,
      ...(readyWaitMs?{readyWaitMs}:{}),...(declaredStart?{agentStartTimeoutMs:declaredStart}:{}),...(opts.eventBlockBytes?{eventBlockBytes:opts.eventBlockBytes}:{}),...(opts.eventMaxSealBytes?{eventMaxSealBytes:opts.eventMaxSealBytes}:{}),
      ...(Number.isSafeInteger(opts.exitWaitMs)&&opts.exitWaitMs>=0?{exitWaitMs:Math.min(opts.exitWaitMs,10000)}:{}),
      ...(Number.isSafeInteger(opts.detachedIdleMs)&&opts.detachedIdleMs>0&&opts.detachedIdleMs<=86_400_000?{detachedIdleMs:opts.detachedIdleMs}:{}),
       bootstrapSpec:base.payload,adapterBootstrapSource:base.bootstrapSource,
      ...(startsWorker?{workerSource,workerHash:createHash('sha256').update(workerSource).digest('hex')}:{})}};
}
