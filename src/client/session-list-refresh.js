// Public Client Session catalog reconciliation for Host-created remote Sessions.
// Copy creation bypasses the native create/fork facade, and remote ACP turns do
// not pass through the native sender that normally clears a blank sidebar row.
export function refreshRemoteSessionList(ctx) {
  try{return Promise.resolve(ctx.sessions.refresh()).then(()=>true,()=>false);}
  catch{return Promise.resolve(false);}
}
const listed=(ctx,sessionId)=>!!ctx.sessions.list.getSnapshot().byId[sessionId];
async function boundedRefresh(ctx,timeoutMs) {
  let timer;
  try{return await Promise.race([
    refreshRemoteSessionList(ctx),
    new Promise(resolve=>{timer=setTimeout(()=>resolve(false),timeoutMs);}),
  ]);}finally{clearTimeout(timer);}
}
export async function ensureRemoteSessionListed(ctx,sessionId,{attempts=2,timeoutMs=3000}={}) {
  for(let attempt=0;attempt<attempts&&!listed(ctx,sessionId);attempt++){
    // refresh() is single-flight. A successful pre-copy request can omit the
    // child, so exactly one sequential follow-up is required before giving up.
    const completed=await boundedRefresh(ctx,timeoutMs);
    if(listed(ctx,sessionId))return true;
    if(!completed)return false;
  }
  return listed(ctx,sessionId);
}
export function refreshRemoteSessionListForTurn(ctx,sessionId) {
  const row=ctx.sessions.list.getSnapshot().byId[sessionId];
  // A missing row needs catalog admission; a blank row needs the durable
  // turn/start projection. Nonblank rows already have both and need no RPC.
  if(row&&!row.blank)return;
  void refreshRemoteSessionList(ctx);
}
