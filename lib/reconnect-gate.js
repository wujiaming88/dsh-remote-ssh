/** Per-host single-flight for durable reconnects, with full jitter on the retry back-off. */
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
  const rand=typeof opts.rand==='function'?opts.rand:Math.random,defaults=opts.retryDelays;
  const hosts=new Map();let waiting=0,inflight=0,maxWaitMs=0;
  const reason=signal=>signal.reason??Object.assign(new Error('Reconnect wait aborted'),{code:'aborted'});
  const sleep=(ms,signal)=>new Promise((resolve,reject)=>{
    const stop=()=>{clearTimeout(timer);reject(reason(signal));};
    const timer=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},ms);
    signal?.addEventListener('abort',stop,{once:true});
  });
  function prune(host){if(!host.held&&!host.queue.length)hosts.delete(host.key);}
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
  function metrics(){return {waiting,inflight,maxWaitMs,hosts:Object.fromEntries([...hosts].map(([key,host])=>[key,{waiting:host.queue.length,inflight:host.held?1:0}]))};}
  return {waitForTurn,metrics};
}
