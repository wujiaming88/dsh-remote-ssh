/** Remote-only entry point, bundled with build:remote and never run by the Host. */
import {writeFileSync,openSync,closeSync,fsyncSync,renameSync,lstatSync,realpathSync,rmSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {AcpSession} from './acp.js';
import {connectAcp} from './acp-transport.js';
import {createDurableBroker} from './durable-broker.js';

export async function runDurableWorker(config) {
  const setupStartedAt = config?.traceWake === true ? process.hrtime.bigint() : undefined;
  const {directory,socketPath,identity,bootstrapSpec,adapterBootstrapSource}=config;
  const input=config.sessionOptions||{},sessionOptions={};
  // `replayedIds` carries the message and tool-call ids the Host's journal already holds, so
  // history an Agent replays after `session/resume` is not written again.
  for(const key of ['id','agent','cwd','remotePath','configuredRemotePath','remoteRuntimeDir','agentPath','permission','modeId','model','workspaceId','dshSessionId','generation','eventSeq','resumeSessionId','forkSessionId','forkConfig','forkOrigin','forkOperation','createdAt','title','titleStatus','requests','replayedIds']){
    if(Object.hasOwn(input,key))sessionOptions[key]=input[key];
  }
  for(const key of ['agent','cwd','remotePath','remoteRuntimeDir','agentPath','workspaceId','dshSessionId','generation']){
    if(Object.hasOwn(identity.binding,key)&&identity.binding[key]!==sessionOptions[key])throw new Error('Worker options differ from the immutable execution binding');
  }
  // Only the Linux worker rollout has a process-identity and group-exit contract.
  // Other remote platforms keep their explicit legacy lifecycle; no autonomous receipt is enabled there.
  const managedAdapter = process.platform === 'linux';
  const detachedIdleMs = managedAdapter && Number.isSafeInteger(config.detachedIdleMs) && config.detachedIdleMs > 0 && config.detachedIdleMs <= 86_400_000 ? config.detachedIdleMs : undefined;
  const broker=await createDurableBroker({directory,identity,
    detachedIdleMs,
    fallbackOnResumeFailure:config.resumeFallback===true,
    ...(managedAdapter ? { waitForAdapterExit: session => session.controller?.waitForManagedAdapterExit() } : {}),
    ...(config.eventBlockBytes?{eventBlockBytes:config.eventBlockBytes}:{}),...(config.eventMaxSealBytes?{eventMaxSealBytes:config.eventMaxSealBytes}:{}),
    createSession:hooks=>new AcpSession({...sessionOptions,...hooks,
      // AcpSession validates an SSH profile while constructing its generic launch
      // description. This sentinel is never passed to ssh: connectImpl below owns
      // the only launch and runs the prepared adapter on this remote machine.
      profile:{id:'remote-owner',host:'localhost',user:'remote-owner',authMethod:'key'},
      connectImpl:args=>connectAcp({...args,agent:sessionOptions.agent,connectImpl:undefined,spawn,env:process.env,managedAdapter,
        launchSpec:{command:process.execPath,args:['-e',adapterBootstrapSource,Buffer.from(JSON.stringify(bootstrapSpec)).toString('base64')]}}),
    })});
  await broker.listen(socketPath);
  const agentStartedAt = setupStartedAt === undefined ? undefined : process.hrtime.bigint();
  try{
    await broker.start();
    const agentFinishedAt = agentStartedAt === undefined ? undefined : process.hrtime.bigint();
    const ready = {ok:true,epoch:identity.epoch};
    if (agentStartedAt !== undefined) {
      ready.wakeTiming = {
        setupMs: Number((agentStartedAt - setupStartedAt) / 1_000_000n),
        agentMs: Number((agentFinishedAt - agentStartedAt) / 1_000_000n),
      };
    }
    writeFileSync(join(directory,'ready.json'),JSON.stringify(ready),{flag:'wx',mode:0o600});
  }catch(error){
    // Keep the authenticated status/close endpoint accessible on startup failure.
    writeFileSync(join(directory,'ready.json'),JSON.stringify({ok:false,epoch:identity.epoch,error:{code:error.code||'remote_start_failed',message:String(error.message||error).slice(0,2000)}}),{flag:'wx',mode:0o600});
  }
  let reclaiming=false;
  const reclaim=setInterval(()=>{
    if(reclaiming)return;
    const terminal=broker.terminalSnapshot;
    if(!terminal)return;
    reclaiming=true;clearInterval(reclaim);
    void(async()=>{
      // The getter is available only after the explicit close receipt and final
      // state are durable. Never retire an idle/disconnected/completed session.
      const stat=lstatSync(directory);
      if(!stat.isDirectory()||stat.isSymbolicLink()||realpathSync(directory)!==directory||stat.uid!==process.getuid()||(stat.mode&0o077))throw new Error('Unsafe terminal directory');
      const temporary=join(directory,'.terminal-'+randomUUID()),target=join(directory,'terminal.json');
      const fd=openSync(temporary,'wx',0o600);
      try{writeFileSync(fd,JSON.stringify({v:1,...terminal}));fsyncSync(fd);}finally{closeSync(fd);}
      // Fixed names in the verified private owner directory; replace no journal.
      renameSync(temporary,target);
      const directoryFd=openSync(directory,'r');try{fsyncSync(directoryFd);}finally{closeSync(directoryFd);}
      await broker.close();
    })().catch(error=>{
      // Keep the owner reachable if terminal publication failed. A failed disk
      // write must not masquerade as a successfully recoverable closed receipt.
      process.stderr.write(JSON.stringify({code:'remote_terminal_failed',message:String(error.message||error).slice(0,1000)})+'\n');
    });
  },100);
  reclaim.unref();
  // Hibernation: once the broker's hibernate receipt is durable, `sleep.json` is
  // written the same durable way as `terminal.json`. It is the helper's proof
  // on every later attach. The owner then stops accepting attaches, lets its
  // last client receive the receipt (bounded grace) and exits; the Agent's
  // process group was already released by the dispose inside hibernation.
  let sleeping = false;
  const sleep = setInterval(() => {
    if (sleeping) return;
    const snapshot = broker.sleepingSnapshot;
    if (!snapshot) return;
    sleeping = true; clearInterval(sleep);
    void (async () => {
      const stat = lstatSync(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(directory) !== directory || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw new Error('Unsafe sleeping directory');
      const temporary = join(directory, '.sleep-' + randomUUID()), target = join(directory, 'sleep.json');
      try {
        const fd = openSync(temporary, 'wx', 0o600);
        try { writeFileSync(fd, JSON.stringify({ ...snapshot, agent: sessionOptions.agent, resumeSessionId: snapshot.sessionId })); fsyncSync(fd); } finally { closeSync(fd); }
        // Fixed names in the verified private owner directory; replace no journal.
        renameSync(temporary, target);
      } catch (error) { try { rmSync(temporary, { force: true }); } catch {} throw error; }
      const directoryFd = openSync(directory, 'r'); try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
      broker.stopListening();
      const deadline = Date.now() + 2000;
      while (broker.clients > 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
      await broker.dispose();
      process.exit(0);
    })().catch(error => {
      // Keep the owner reachable if the sleep record could not be published: a
      // failed disk write must not masquerade as a recoverable sleeping owner. It stays hibernating —
      // every call refused but an explicit close — until the person closes it, and says what went wrong.
      process.stderr.write(JSON.stringify({ code: 'remote_sleep_failed', message: String(error.message || error).slice(0, 1000) }) + '\n');
    });
  }, 100);
  sleep.unref();
  // An epoch samples its policy at launch. Its timer is independent of Host uptime.
  if (detachedIdleMs !== undefined) {
    const poll = setInterval(() => {
      void broker.pollDetachedSleep().then(asleep => {
        if (asleep) clearInterval(poll);
      }, error => {
        clearInterval(poll);
        process.stderr.write(JSON.stringify({code:'remote_autonomous_sleep_failed',reason:error.code||'unknown'})+'\n');
      });
    }, Math.min(30_000, Math.max(100, Math.floor(detachedIdleMs / 4))));
    poll.unref();
  }
  return broker;
}

// The generated artifact is an executable, not a local client dependency.
if(process.argv[1]&&/\/(?:[a-f0-9]{64}\.mjs|durable-worker(?:-bundle)?\.js)$/.test(process.argv[1])){
  let data='';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data',chunk=>{data+=chunk;if(Buffer.byteLength(data)>4*1024*1024){process.stderr.write('Remote worker startup exceeds limit\n');process.exit(2);}});
  process.stdin.once('end',()=>{
    let config;try{config=JSON.parse(data);}catch{process.stderr.write('Invalid remote worker startup\n');process.exitCode=2;return;}
    void runDurableWorker(config).catch(error=>{
      process.stderr.write(JSON.stringify({code:error.code||'remote_worker_failed',message:String(error.message||error).slice(0,2000)})+'\n');process.exitCode=2;
    });
  });
}
