/** Per-host single-flight for durable reconnects, with full jitter on the retry back-off.
 * Given a `scheduler`, the host's turn is a permit of its reconnect lane — one per host, queued and bounded there —
 * and nothing is queued here as well; without one, the turns are taken in this gate alone. */
const DEFAULT_RETRY_DELAYS=[500,1000,2000,4000];
// Full jitter: a retry waits a uniformly random time in (0, base]. Links dropped by one
// Host stall or network event then return spread out instead of together.
export function reconnectDelay(attempt,retryDelays,rand=Math.random){
  const list=Array.isArray(retryDelays)&&retryDelays.length?retryDelays:DEFAULT_RETRY_DELAYS;
  const base=Math.max(0,Number(list[Math.min(Math.max(attempt|0,0),list.length-1)])||0);
  const unit=Math.min(1,Math.max(0,Number(rand())||0));
  return base*(1-unit);
}
export function createReconnectGate(opts={}){
  const rand=typeof opts.rand==='function'?opts.rand:Math.random,defaults=opts.retryDelays,scheduler=opts.scheduler;
  const hosts=new Map(),dozing=new Map();let waiting=0,inflight=0,maxWaitMs=0;
  const reason=signal=>signal.reason??Object.assign(new Error('Reconnect wait aborted'),{code:'aborted'});
  const sleep=(ms,signal)=>new Promise((resolve,reject)=>{
    const stop=()=>{clearTimeout(timer);reject(reason(signal));};
    const timer=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},ms);
    signal?.addEventListener('abort',stop,{once:true});
  });
  function prune(host){if(!host.held&&!host.queue.length)hosts.delete(host.key);}
  // The jitter first, then the lane's permit. A permit that was not granted in time — the queue ran out, or the
  // host's circuit is open — is waited for again with the same jitter, for as long as the link is there to wait.
  async function scheduled(hostKey,attempt,options){
    const signal=options.signal;
    for(;;){
      const delay=reconnectDelay(attempt,options.retryDelays||defaults,rand);
      if(delay>0){
        dozing.set(hostKey,(dozing.get(hostKey)||0)+1);
        try{await sleep(delay,signal);}
        finally{const left=(dozing.get(hostKey)||1)-1;if(left)dozing.set(hostKey,left);else dozing.delete(hostKey);}
      }
      if(signal?.aborted)throw reason(signal);
      try{
        const permit=await scheduler.acquire(hostKey,'reconnect',{priority:options.priority,signal,waitOnBreaker:true,maxHoldMs:options.maxHoldMs});
        let released=false;
        // The turn ends when the caller releases it, or the lane gives it up after its longest hold.
        return ()=>{if(released)return;released=true;permit.release();};
      }catch(error){
        if(error.code!=='ssh_queue_timeout'&&error.code!=='remote_host_circuit_open')throw signal?.aborted&&error.code==='ssh_cancelled'?reason(signal):error;
      }
    }
  }
  function scheduledMetrics(){
    const usage=scheduler.laneUsage('reconnect'),hostsOut={};
    for(const [key,{inflight,queued}] of Object.entries(usage.hosts)){const waiting=queued+(dozing.get(key)||0);if(inflight||waiting)hostsOut[key]={inflight,waiting};}
    for(const [key,count] of dozing)if(!hostsOut[key])hostsOut[key]={inflight:0,waiting:count};
    let sleeping=0;for(const count of dozing.values())sleeping+=count;
    return {waiting:usage.queued+sleeping,inflight:usage.inflight,maxWaitMs:scheduler.metrics().lanes.reconnect.queueMs.max,hosts:hostsOut};
  }
  function admit(host){
    if(host.held||!host.queue.length)return;
    const next=host.queue.shift();host.held=true;inflight++;waiting--;
    next.signal?.removeEventListener('abort',next.stop);next.state.admitted=true;
    maxWaitMs=Math.max(maxWaitMs,performance.now()-next.called);
    let released=false;
    // The turn ends when the caller releases it: the attempt produced output or ended.
    next.resolve(()=>{if(released)return;released=true;inflight--;host.held=false;admit(host);prune(host);});
  }
  // Waits the jittered back-off, then the host's turn. Resolves release(); rejects when signal aborts.
  async function waitForTurn(hostKey,attempt=0,options={}){
    const signal=options.signal;if(signal?.aborted)throw reason(signal);
    if(scheduler)return scheduled(hostKey,attempt,options);
    const called=performance.now(),state={admitted:false};waiting++;
    try{
      const delay=reconnectDelay(attempt,options.retryDelays||defaults,rand);
      if(delay>0)await sleep(delay,signal);
      if(signal?.aborted)throw reason(signal);
      return await new Promise((resolve,reject)=>{
        let host=hosts.get(hostKey);if(!host){host={key:hostKey,queue:[],held:false};hosts.set(hostKey,host);}
        const waiter={called,state,resolve,signal,stop(){const index=host.queue.indexOf(waiter);if(index<0)return;host.queue.splice(index,1);reject(reason(signal));prune(host);}};
        signal?.addEventListener('abort',waiter.stop,{once:true});
        host.queue.push(waiter);admit(host);
      });
    }finally{if(!state.admitted)waiting--;}
  }
  function metrics(){return scheduler?scheduledMetrics():{waiting,inflight,maxWaitMs,hosts:Object.fromEntries([...hosts].map(([key,host])=>[key,{waiting:host.queue.length,inflight:host.held?1:0}]))};}
  return {waitForTurn,metrics};
}
