/** Reconnectable Host-side broker link. No ACP client or task lives in this pipe. */
import {spawn as nodeSpawn} from 'node:child_process';
import {randomUUID,createHmac} from 'node:crypto';

const failure=(code,message,details)=>Object.assign(new Error(message),{code,...(details&&typeof details==='object'&&!Array.isArray(details)?{details}:{})});
const gate=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});promise.catch(()=>{});return {promise,resolve,reject};};
const MAX_FRAME=16*1024*1024,MAX_PENDING=64*1024*1024;
// How often a group that outlived its child is asked whether it is empty.
const EXIT_PROBE_MS=25;
// The interactive shell names the node it resolved (durable-launch.js) on this line of stderr.
const LAUNCHER_LINE=/\[dsh-acp-launcher\] (\/[^\n\r]*)\r?\n/;
const WAKE_STAGE_LINE=/^\[dsh-acp-wake-stage\] (wake-helper-enter|wake-worker-spawned|wake-worker-setup|wake-agent-start|wake-helper-ready) ([0-9]{1,6})\r?$/gm;
// Same canonicalization as the remote owner; digests are keyed, never bare hashes
// of potentially low-entropy form answers. Only the private link sees them.
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
export function createDurableLink(opts) {
  const identity={...opts.identity},consumerId=randomUUID(),ready=gate(),lifetime=new AbortController();
  // Staleness is judged on a monotonic clock only: wall-clock changes never look like a stall.
  const clock=opts.now||(()=>performance.now());
  const calls=new Map(),queries=[];
  const digestKey=createHmac('sha256',identity.token).update('dsh-acp-broker/1 operation digest').digest();
  let pendingBytes=0;
  const drop=pending=>{if(calls.delete(pending.opId))pendingBytes-=pending.bytes;};
  function verifyDigest(pending,digest){
    if(pending.method==='status')return true;
    if(digest===pending.digest)return true;
    drop(pending);pending.reject(failure('operation_conflict','Remote operation id belongs to different arguments; nothing was resent'));return false;
  }
  let child=null,closed=false,terminal=false,connected=false,started=false,shell=false,attachedBefore=false;
  let wakeSent=false,continuationWake=null,offerWait=null;
  function cancelOffer(){offerWait?.abort();offerWait=null;}
  let initialObserver;
  function observe(process,phase,remoteMs){if(process===child&&!closed&&!terminal){try{if(remoteMs===undefined)initialObserver?.(phase);else initialObserver?.(phase,remoteMs);}catch{}}}
  let fence=null,attempt=0,retries=0,timer=null,heartbeat=null,deadline=null,attachTimer=null;
  // Raw bytes from the socket and completed frame processing age separately; a probe checks
  // the owner when bytes still arrive but frames stopped completing. turn is the per-host
  // reconnect permit held from spawn until this attempt produces output or ends.
  let cursor=Number(opts.afterSeq)||0,lastSocketActivity=clock(),lastFrameProcessed=clock(),probe=null,turn=null,chain=Promise.resolve(),queuedBytes=0;
  // Events are handed to the Host journal as they arrive, so a batching store can merge a burst;
  // `cursor` — what the owner is acknowledged for — moves only once each write is on disk.
  let handedSeq=cursor,writes=Promise.resolve();
  // Re-authorized SSH is the dominant cost. Retry promptly so a transient
  // network drop does not add tens of seconds before the first attempt.
  const delays=opts.retryDelays||[500,1000,2000,4000];
  const reconnectGate=opts.reconnectGate,reconnectKey=opts.reconnectKey;
  // The process-signal primitive; a test substitutes it so that no real group is ever signalled.
  const killProcess=opts.kill||((pid,name)=>globalThis.process.kill(pid,name));
  // After TERM a process group has this long to exit before it is killed, and after KILL the link
  // waits the same again at most. ssh leaves within milliseconds of TERM, so two seconds — the
  // TERM-to-KILL interval this link has always kept — is already far more than an orderly exit
  // needs; SIGKILL cannot be ignored, so a group still there after it is one the kernel is still
  // reaping, or one whose stdio is held from outside the group, and neither is worth keeping a
  // closing Host any longer.
  const closeGraceMs=opts.closeGraceMs||2000;
  function status(state,error){try{opts.onConnection?.({state,...(error?{code:error.code,message:error.message,...(error.details?{details:error.details}:{})}:{})});}catch{}}
  // Ends an SSH process and settles only once it is really gone: the child has emitted `close` — it exited and
  // let go of its stdio — and no member of its process group is left, which `kill(-pgid, 0)` reports as ESRCH.
  // Where the group cannot be asked, the wait falls back to what can be known: Windows and a child that is no
  // group leader (a spawn that did not detach it) wait for the child's `close` alone and signal the child itself;
  // a group that refuses to be inspected (EPERM) counts as still alive. The wait is bounded by twice the grace —
  // TERM, then KILL, then no longer — so a closing Host never hangs on a process that will not die.
  function terminate(process){
    if(!process)return Promise.resolve();
    const pid=Number.isInteger(process.pid)&&process.pid>0&&globalThis.process.platform!=='win32'?process.pid:0;
    let closed=!!process.exited,timer=null,probe=null;
    const done=gate();
    const send=name=>{
      if(!pid){try{process.kill(name);}catch{}return;}
      try{killProcess(-pid,name);return;}catch(error){if(error.code!=='ESRCH')return;}
      try{process.kill(name);}catch{} // no such group: the child leads none, so it is signalled itself
    };
    const groupAlive=()=>{if(!pid)return false;try{killProcess(-pid,0);return true;}catch(error){return error.code!=='ESRCH';}};
    const finish=()=>{clearTimeout(timer);clearInterval(probe);process.off('close',onClose);done.resolve();};
    const gone=()=>closed&&!groupAlive();
    const onClose=()=>{closed=true;if(gone())finish();};
    if(gone()){done.resolve();return done.promise;}
    process.once('close',onClose);send('SIGTERM');
    // A member may leave on its own once the child has closed; the probe sees that at once
    // instead of waiting for the grace to end. Neither timer keeps a Host alive for a dying process.
    probe=setInterval(()=>{if(gone())finish();},EXIT_PROBE_MS);probe.unref?.();
    timer=setTimeout(()=>{send('SIGKILL');timer=setTimeout(finish,closeGraceMs);timer.unref?.();},closeGraceMs);timer.unref?.();
    return done.promise;
  }
  // Every process this link started is remembered until its group is gone, so close() can
  // wait for an earlier attempt's group as well as the current one.
  const dying=new Set();
  // The wait every close() shares: shutdown and dispose both ask for it, and each finds the same one.
  let closing=null;
  function kill(process){const settled=terminate(process);dying.add(settled);settled.then(()=>dying.delete(settled));}
  function settle(frame){
    const pending=calls.get(frame.opId);if(!pending)return;
    if((frame.ok||frame.digest!==undefined)&&!verifyDigest(pending,frame.digest))return;
    drop(pending);
    if(frame.ok)pending.resolve(frame.value);else pending.reject(failure(frame.error?.code||'remote_operation_failed',frame.error?.message||'Remote operation failed',frame.error?.details));
  }
  function rejectQueries(error){while(queries.length)queries.shift().reject(error);}
  // The launch ran a node the Host remembered, and it could not serve: the
  // remote shell could not run it, or it is older than this requires. Nothing
  // was attached, so the same link goes on at once through the interactive
  // shell, which is how every attach used to start.
  function throughShell(process){
    if(shell||attachedBefore||wakeSent||!opts.launchSpec.fallbackArgs)return false;
    shell=true;child=null;connected=false;clearTimeout(attachTimer);clearProbe();kill(process);void connect().catch(fail);return true;
  }
  function fail(error){
    if(closed||terminal)return;
    cancelOffer();
    initialObserver=undefined;
    terminal=true;connected=false;lifetime.abort();clearTimeout(timer);clearTimeout(deadline);clearTimeout(attachTimer);clearInterval(heartbeat);clearProbe();releaseTurn();
    status('error',error);ready.reject(error);rejectQueries(error);
    for(const pending of calls.values())pending.reject(error);calls.clear();pendingBytes=0;
    const previous=child;child=null;kill(previous);
  }
  // When the link dropped, so that the reconnect can be timed for the Host's latency report (lib/latency-metrics.js).
  let droppedAt=null;
  function disconnected(process,error){
    if(child!==process||closed||terminal)return;
    const wasOffered=!!offerWait;cancelOffer();
    // Once a wake may have arrived, reconnecting with the same mutation is not safe.
    if(wakeSent&&!attachedBefore){fail(failure('remote_wake_unconfirmed','The connection ended before the replacement owner was confirmed; wake was not resent'));return;}
    if(wasOffered){fail(failure('remote_disconnected','The continuation closed before wake was submitted'));return;}
    child=null;connected=false;clearTimeout(attachTimer);clearProbe();releaseTurn();kill(process);
    rejectQueries(failure('remote_disconnected','SSH disconnected; the remote task was not cancelled'));
    status('reconnecting',error);
    droppedAt=Date.now();
    const retry=retries++;
    if(!reconnectGate){timer=setTimeout(()=>{void connect().catch(fail);},delays[Math.min(retry,delays.length-1)]);timer.unref?.();return;}
    void reconnect(retry);
  }
  // With a gate, a retry waits its jittered back-off and the host's turn. The remote task is
  // untouched either way: this only schedules when the next attach may start.
  async function reconnect(retry){
    let release;
    try{release=await reconnectGate.waitForTurn(reconnectKey,retry,{retryDelays:delays,signal:lifetime.signal});}
    catch(error){if(!closed&&!terminal)fail(error);return;}
    if(closed||terminal){release();return;}
    turn=release;void connect().catch(fail);
  }
  function releaseTurn(){const release=turn;if(release){turn=null;release();}}
  const live=process=>child===process&&connected&&!closed&&!terminal;
  function clearProbe(){if(!probe)return;clearTimeout(probe.timer);probe=null;}
  function probeFailed(process){
    probe=null;
    // Backpressure this link applied may be holding the unread answer: judge again once the Host catches up.
    if(!live(process)||process.stdout.isPaused?.())return;
    disconnected(process,failure('remote_heartbeat_timeout','Remote connection stopped responding'));
  }
  // Timers run before poll: after a Host stall the socket may already hold bytes that were not
  // delivered yet. Let the loop read them before judging the socket silent.
  async function confirmSilence(process){
    await new Promise(resolve=>setImmediate(resolve));
    if(!live(process)||process.stdout.isPaused?.())return;
    if(clock()-lastSocketActivity>(opts.heartbeatTimeoutMs||45000))disconnected(process,failure('remote_heartbeat_timeout','Remote connection stopped responding'));
  }
  function tick(){
    if(!connected||!child)return;
    const process=child,timeout=opts.heartbeatTimeoutMs||45000;
    // A stream this link paused is silent by design: Host lag, not a dead connection.
    if(process.stdout.isPaused?.()||probe)return;
    if(clock()-lastSocketActivity>timeout){void confirmSilence(process);return;}
    if(clock()-lastFrameProcessed>timeout){
      probe={timer:setTimeout(()=>probeFailed(process),opts.probeTimeoutMs||10000)};probe.timer.unref?.();
    }
    void query([]).catch(()=>{}); // Keepalive, and the probe while suspected.
  }
  function send(frame){
    if(!child||!connected)throw failure('remote_disconnected','Remote task is currently disconnected');
    const line=JSON.stringify({v:1,...frame})+'\n';
    if(Buffer.byteLength(line)>MAX_FRAME)throw failure('remote_frame_too_large','Remote operation exceeds the 16 MiB frame limit');
    const process=child;
    process.stdin.write(line,error=>{if(error)disconnected(process,error);});
  }
  function query(opIds){
    if(!Array.isArray(opIds)||opIds.length>256||opIds.some(id=>typeof id!=='string'||id.length>256))return Promise.reject(failure('bad_query','Query at most 256 operation ids'));
    // Individually valid results must not overflow one aggregate reply frame.
    if(opIds.length>1)return Promise.all(opIds.map(opId=>query([opId]))).then(results=>results.flat());
    const pending=gate();queries.push(pending);
    try{send({type:'query',epoch:identity.epoch,opIds});}catch(error){queries.splice(queries.indexOf(pending),1);pending.reject(error);}
    return pending.promise;
  }
  function submit(pending){
    try{send({type:'call',epoch:identity.epoch,fence,opId:pending.opId,method:pending.method,args:pending.args,...(pending.recover?{recover:pending.recover}:{})});pending.attempt=attempt;}
    catch(error){if(error.code!=='remote_disconnected'){drop(pending);pending.reject(error);}}
  }
  async function reconcile(){
    const currentAttempt=attempt,unknown=[...calls.values()].filter(value=>value.attempt!==attempt);
    for(let offset=0;offset<unknown.length;offset+=256){
      let results;try{results=await query(unknown.slice(offset,offset+256).map(value=>value.opId));}catch{return;}
      if(!connected||attempt!==currentAttempt)return;
      for(const operation of results){
        const pending=calls.get(operation.opId);if(!pending||pending.attempt===attempt)continue;
        if(operation.status!=='not_found'&&!verifyDigest(pending,operation.digest))continue;
        if(operation.result)settle(operation.result);
        else if(operation.status==='not_found')submit(pending); // Same owner explicitly proves non-admission.
        else if(operation.status==='unknown'){drop(pending);pending.reject(failure('remote_outcome_unknown','Remote outcome is unknown; the operation was not resent'));}
        else pending.attempt=attempt; // The owner still holds its original promise.
      }
    }
  }
  async function frame(message,process){
    try{await handle(message,process);}finally{lastFrameProcessed=clock();}
  }
  async function handle(message,process){
    if(process!==child||closed||terminal)return;
    // Every other frame — the attach snapshot, a state frame, a result — is read against the
    // journal as it stands once the events handed over before it are on disk.
    if(message.type!=='event'){await writes;if(process!==child||closed||terminal)return;}
    if(message.type==='event'){
      const event=message.event;
      if(!event||event.generation!==identity.binding.generation||!Number.isSafeInteger(event.seq)||event.seq<1)throw failure('remote_event_invalid','Remote event identity is invalid');
      cursor=Math.max(cursor,Number(opts.getCursor?.()?.seq??opts.getCursor?.())||0);
      const accepted=Math.max(cursor,handedSeq);
      if(event.seq<=accepted)return;
      if(event.seq!==accepted+1)throw failure('remote_event_gap','Remote event sequence has a gap; no events were acknowledged past it');
      handedSeq=event.seq;
      writes=writes.then(()=>opts.onEvent?.(event)).then(()=>{
        cursor=event.seq;
        // During initial replay the broker rejects other frames until attached.
        if(connected&&process===child)send({type:'ack',epoch:identity.epoch,throughSeq:cursor});
      },error=>{fail(error);});
      // Backpressure of the link's own: a Host journal that falls behind stops the read, as a slow
      // subscriber always did, so handed-over events never pile up without bound.
      if(handedSeq-cursor>=64)await writes;
      // A long replay is a promise/microtask chain even when onEvent is sync.
      // Yield to timers and unrelated Host work without dropping event order.
      if(event.seq%64===0)await new Promise(resolve=>setImmediate(resolve));
    }else if(message.type==='wake_offer'){
      if(!opts.prepareWakeOffer||opts.launchSpec.bootstrap?.wakeContinuation!==1||attachedBefore||offerWait||wakeSent||message.v!==1||message.id!==identity.id||
          !identity.epoch||message.epoch!==identity.epoch||message.generation!==identity.binding.generation||
          JSON.stringify(message.binding)!==JSON.stringify(identity.binding)||message.headSeq!==cursor||
          typeof message.nonce!=='string'||!/^[a-zA-Z0-9_-]{16,128}$/.test(message.nonce))throw failure('remote_wake_invalid','Invalid or unexpected wake offer');
      const pending=new AbortController();offerWait=pending;
      observe(process,'wake-offer');
      const chosen=await opts.prepareWakeOffer(message,{signal:pending.signal,observe:phase=>observe(process,phase)});
      if(pending.signal.aborted||process!==child||closed||terminal)return;
      const wake=chosen?.bootstrap?.wake;
      if(wake?.epoch!==identity.epoch||wake.headSeq!==cursor||!wake.nextEpoch||wake.nextEpoch===wake.epoch)throw failure('remote_wake_invalid','Invalid wake confirmation');
      const line=JSON.stringify({v:1,type:'wake_commit',nonce:message.nonce,bootstrap:chosen.bootstrap})+'\n';
      if(Buffer.byteLength(line)>4*1024*1024)throw failure('remote_frame_too_large','Wake confirmation exceeds frame limit');
      commitWake(chosen.beforeCommit,chosen.persist);continuationWake=wake;
      process.stdin.write(line,error=>{if(error)disconnected(process,error);});
      observe(process,'wake-commit');
    }else if(message.type==='attached'){
      const wake=wakeSent&&!attachedBefore?(continuationWake||opts.launchSpec.bootstrap.wake):null;
      const expectedEpoch=continuationWake?.nextEpoch||identity.epoch;
      if(message.id!==identity.id||typeof message.epoch!=='string'||expectedEpoch&&message.epoch!==expectedEpoch||JSON.stringify(message.binding)!==JSON.stringify(identity.binding))throw failure('remote_binding_mismatch','Attached owner differs from the persisted execution identity');
      if(wake&&(!message.epoch||message.epoch===wake.epoch||wake.nextEpoch&&message.epoch!==wake.nextEpoch))throw failure('remote_binding_mismatch','The wake did not attach the expected replacement epoch');
      if(message.headSeq!==cursor)throw failure('remote_event_gap','Attach did not deliver all events through its snapshot');
      identity.epoch=message.epoch;fence=message.fence;
      await opts.onIdentity?.({...identity});
      if(process!==child||closed||terminal)return;
      await opts.onState?.(message);
      if(process!==child||closed||terminal)return;
      attachedBefore=true;connected=true;retries=0;clearTimeout(deadline);clearTimeout(attachTimer);status('connected');
      offerWait=null;
      observe(process,'attached');initialObserver=undefined;
      // Back after a drop: how long the person was without the link. A report that throws is not the link's problem.
      if(attempt>1&&droppedAt!==null){const took=Date.now()-droppedAt;droppedAt=null;try{opts.onReconnected?.(took);}catch{}}
      send({type:'ack',epoch:identity.epoch,throughSeq:cursor});
      ready.resolve(message);void reconcile();
    }else if(message.type==='state')await opts.onState?.(message);
    else if(message.type==='operations'){
      const pending=queries.shift();pending?.resolve(message.operations||[]);
    }else if(message.type==='result')settle(message);
    else if(message.type==='accepted'){const pending=calls.get(message.opId);if(pending&&verifyDigest(pending,message.digest))pending.accepted=true;}
    else if(message.type==='fatal'||message.type==='error'){
      const error=failure(message.error?.code||'remote_broker_error',message.error?.message||'Remote owner error',message.error?.details);
      if(message.opId){settle({opId:message.opId,ok:false,error});if(error.code==='writer_fenced')fail(error);}
      else if(error.code==='remote_node_unsupported'&&throughShell(process))return;
      else fail(error);
    }
  }
  function commitWake(before,persist){
    before?.();
    const rollback=persist?.();
    try{before?.();}catch(error){
      // The synchronous guard ran before passing any bytes to the pipe.
      try{rollback?.();}catch{}
      throw error;
    }
    wakeSent=true;
  }
  async function connect(){
    if(closed||terminal)return;
    connected=false;attempt++;const currentAttempt=attempt;status(attempt===1?'connecting':'reconnecting');
    if(opts.profile?.authMethod==='kerberos'&&opts.beforeSsh){
      try{await opts.beforeSsh(opts.profile,lifetime.signal);}
      catch(error){if(closed||terminal||currentAttempt!==attempt)return;if(error.code==='ssh_cancelled'){fail(error);return;}}
    }
    if(closed||terminal||currentAttempt!==attempt||lifetime.signal.aborted)return;
    const sendsWake=!!opts.launchSpec.bootstrap?.wake&&!attachedBefore;
    if(sendsWake)opts.beforeWakeCommit?.();
    let process;
    try{const {command,args,fallbackArgs}=opts.launchSpec;process=(opts.spawn||nodeSpawn)(command,shell&&fallbackArgs||args,{env:opts.env,stdio:['pipe','pipe','pipe'],windowsHide:true,detached:globalThis.process.platform!=='win32'});}
    catch(error){fail(error);return;}
    child=process;lastSocketActivity=lastFrameProcessed=clock();let input='',stderr='',launcher=false;
    const observedStages=new Set();
    if(initialObserver)process.once('spawn',()=>observe(process,'ssh-spawn'));
    clearTimeout(attachTimer);
    // An established owner should attach quickly; a cold owner still gets the
    // full start budget because its remote worker may need to boot.
    const attachBudget=attempt>1?(opts.reconnectTimeoutMs||opts.startTimeoutMs||25000):(opts.firstAttachTimeoutMs||opts.startTimeoutMs||75000);
    attachTimer=setTimeout(()=>disconnected(process,failure('remote_attach_timeout','Remote attach stopped responding; original task was not resubmitted')),attachBudget);attachTimer.unref?.();
    process.stdout.setEncoding('utf8');process.stderr.setEncoding('utf8');
    process.stdout.on('error',error=>disconnected(process,error));
    process.stderr.on('error',error=>disconnected(process,error));
    process.stderr.on('data',chunk=>{
      lastSocketActivity=clock();
      stderr=(stderr+chunk).slice(-2048);
      if(wakeSent&&initialObserver){
        // Only complete, fixed diagnostics are used. No raw stderr reaches the trace.
        const complete=stderr.slice(0,stderr.lastIndexOf('\n')+1);
        for(const [,phase,value] of complete.matchAll(WAKE_STAGE_LINE)){
          const ms=Number(value);
          if(ms>600000||observedStages.has(phase))continue;
          observedStages.add(phase);
          observe(process,phase,ms);
        }
      }
      if(launcher)return;
      const named=LAUNCHER_LINE.exec(stderr);
      if(!named)return;
      observe(process,'launcher');
      launcher=true;try{opts.onLauncher?.(named[1]);}catch{}
    });
    process.stdout.on('data',chunk=>{
      lastSocketActivity=clock();process.sawOutput=true;if(process===child)releaseTurn();input+=chunk;let end;
      while((end=input.indexOf('\n'))>=0){
        const line=input.slice(0,end);input=input.slice(end+1);
        if(Buffer.byteLength(line)>MAX_FRAME){fail(failure('remote_frame_too_large','Remote frame exceeds limit'));return;}
        if(!line.trim())continue;
        let message;try{message=JSON.parse(line);}catch{fail(failure('remote_protocol_error','Remote sent invalid broker JSON'));return;}
        // The owner's answer to a probe counts as soon as it arrives, ahead of any Host backlog.
        if(probe&&message?.type==='operations')clearProbe();
        const bytes=Buffer.byteLength(line);queuedBytes+=bytes;
        if(queuedBytes>=512*1024)process.stdout.pause();
        chain=chain.then(()=>frame(message,process)).catch(error=>fail(error)).finally(()=>{
          queuedBytes-=bytes;
          if(process===child&&!closed&&!terminal&&queuedBytes<128*1024)process.stdout.resume();
        });
      }
      if(Buffer.byteLength(input)>MAX_FRAME)fail(failure('remote_frame_too_large','Remote frame exceeds limit'));
    });
    process.stdin.on('error',error=>disconnected(process,error));
    process.on('error',error=>disconnected(process,error));
    // 126/127 is what the remote shell answers when it could not run the command it was given.
    process.on('close',(code,signal)=>{process.exited=true;if(!process.sawOutput&&(code===126||code===127)&&throughShell(process))return;disconnected(process,failure('remote_disconnected',`SSH connection closed (${code??signal??'unknown'})${stderr?' · '+stderr:''}`));});
    const afterSeq=Number(opts.getCursor?.()?.seq??opts.getCursor?.())||cursor;
    cursor=afterSeq;
    const bootstrap={...opts.launchSpec.bootstrap,identity:{...identity}};
    if(attachedBefore)delete bootstrap.wakeContinuation;
    if(attachedBefore&&bootstrap.wake){
      // This link already authenticated the new epoch. Later connects only attach to it.
      delete bootstrap.wake;delete bootstrap.workerSource;delete bootstrap.workerHash;delete bootstrap.detachedIdleMs;
    }
    const attach={v:1,type:'attach',id:identity.id,epoch:identity.epoch,token:identity.token,consumerId,afterSeq,mode:'control',reconnect:attempt>1,...(fence!==null?{expectedFence:fence}:{})};
    const body=JSON.stringify(bootstrap)+'\n'+JSON.stringify(attach)+'\n';
    if(sendsWake)commitWake(opts.beforeWakeCommit,opts.persistWakeCommit);
    process.stdin.write(body,error=>{if(error)disconnected(process,error);});
  }
  const api={
    start(onPhase){
      if(!started){
        started=true;
        initialObserver=onPhase;
        // A first attach may be given its own wait, for an Agent whose start is declared to take longer; a later one is quick.
      deadline=setTimeout(()=>fail(failure('remote_attach_timeout','Remote attach timed out; any admitted task remains remote')),opts.firstAttachTimeoutMs||opts.startTimeoutMs||75000);deadline.unref?.();
        heartbeat=setInterval(tick,opts.heartbeatMs||15000);heartbeat.unref?.();
        void connect().catch(fail);
      }
      return ready.promise;
    },
    call(method,args={},options={}){
      if(closed||terminal)return Promise.reject(failure('remote_detached','Remote link is detached; no operation was submitted'));
      const opId=options.opId||randomUUID();
      let digest,bytes;
      try{
        args=JSON.parse(JSON.stringify(args));
        const value=canonical({method,args});bytes=Buffer.byteLength(value);
        digest=createHmac('sha256',digestKey).update(value).digest('hex');
      }catch{return Promise.reject(failure('bad_request','Remote operation requires serializable JSON arguments'));}
      const existing=calls.get(opId);
      if(existing){if(existing.digest!==digest)return Promise.reject(failure('operation_conflict','Operation id reused with different arguments'));return existing.promise;}
      if(bytes>MAX_FRAME-2048||pendingBytes+bytes>MAX_PENDING||calls.size>=1024)return Promise.reject(failure('remote_outbox_full','Remote operation/outbox limit reached; no operation was submitted'));
      const pending={...gate(),opId,method,args,digest,bytes,attempt:0,...(options.recover?{recover:options.recover}:{})};
      calls.set(opId,pending);pendingBytes+=bytes;
      if(connected)submit(pending);
      else if(!started)void api.start();
      return pending.promise;
    },
    query,
    // Detaches locally, and is finished only once every SSH process group this link started is gone or was
    // killed. The link's callers are told so as the last act of that: whoever awaits close() — a Session
    // disposing, the Host stopping — goes on with no process of the link left and no operation still unsettled,
    // and a second close() shares the first one's wait instead of returning before it.
    close(){
      if(closing)return closing;
      initialObserver=undefined;
      if(connected)try{send({type:'detach'});}catch{}
      closed=true;connected=false;cancelOffer();lifetime.abort();clearTimeout(timer);clearTimeout(deadline);clearTimeout(attachTimer);clearInterval(heartbeat);clearProbe();releaseTurn();
      const previous=child;child=null;kill(previous);status('detached');
      return closing=(async()=>{
        await Promise.all([...dying]);
        const error=failure('remote_detached','Local connection detached; remote tasks were not cancelled');
        ready.reject(error);rejectQueries(error);for(const pending of calls.values())pending.reject(error);calls.clear();pendingBytes=0;
      })();
    },
  };
  return api;
}
