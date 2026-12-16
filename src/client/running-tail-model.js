import {activeRootScope,connectionPresentation,remoteConnectionPresentation,remoteSleeping} from './stream-view-model.js';
import {transcriptScope} from './transcript-model.js';
import {toolFlowModel} from './tool-model.js';
import {acpNativeState} from './presentation.js';

// COPY/ADAPT: DSH 0.2.2-rc.5 ui-chat RunningStatus.tsx (one sentence; the Turn's own clock, frozen while the
// Client cannot observe the Session) and ChatFlow.tsx (`holding`). Copyright (c) 2026 DeepSeek. MIT: THIRD_PARTY_NOTICES.md.
// The classification is the plugin's own: DSH reads a Turn's steps from its conversation snapshot, which a
// remote Agent's events do not write.
//
// What the line says, the first that holds:
//   approval / answer   a permission request or a question is waiting for a person — it outranks the Agent's work;
//   tools               calls of this Turn the Agent reported pending or in progress;
//   compaction / retry  work only some Agents report (Claude's and Codex's `compaction`, Codex's `retryable` error);
//   diving              an open Turn and nothing more — DSH's own sentence.
// Nothing here says the model is writing a reply or thinking: no Agent reports that, and the reply's and the
// thought's own text growing in the conversation is the sign of it.

const payload=item=>item?.type==='tool'?item.tool:item?.type==='subagent'?item.subagent:item;
const sequence=item=>Number(item?.lastSeq??payload(item)?.seq??item?.seq??0);
// A call the Agent reported pending or in progress and not failed (src/client/tool-model.js). A subagent the
// Agent reports as ongoing is one of the Turn's running calls too.
function runningCall(item) {
  return item.type==='tool'?toolFlowModel(item.tool).running:
    item.type==='subagent'?acpNativeState(item.subagent?.state??item.subagent?.status).dot==='ongoing':false;
}
// The ACP kind of a running call, in DSH's words (`message.stepProcess.*`). A kind DSH has no sentence for, or
// none reported, is a tool being called. The call's own title stays on its row.
const TOOL_KINDS=new Set(['execute','read','search','edit','fetch']);
function runningKind(item) {
  const kind=item.type==='tool'?toolFlowModel(item.tool).kind:'';
  return TOOL_KINDS.has(kind)?kind:'other';
}
// The Agent's latest report about the Turn's work is an error it said it would retry. A later reply, thought or
// tool call means the model answered again; other records prove nothing either way. Only Codex reports
// `retryable`: an Agent that retries silently is never said to be retrying.
const WORK_REPORTS=new Set(['assistant','thought','tool','error']);
function retryReported(items) {
  const latest=items.findLast(item=>WORK_REPORTS.has(item.type));
  return latest?.type==='error'&&latest.retryable===true;
}

// `now` is the wall clock, for the status bar's grace window and, while the Session can be observed, for the time
// itself: every rendering reads it afresh. `saved` is the clock's last reading from while the Session could be
// observed: only while the status bar is showing why it cannot be does the line stand at it.
export function runningTailPresentation(state, now=Date.now(), saved=now) {
  if(remoteConnectionPresentation(state).closed)return null;
  // An owner that sleeps has nothing running: the line is not to be watched, and stays still.
  if(remoteSleeping(state))return {scope:null,startedAt:null,unobservable:true,holding:false,waiting:false,seconds:null,ticking:false};
  const unobservable=connectionPresentation(state,{now:()=>now})!==null;
  const root=state.binding?.sessionId,open=root?activeRootScope(state.turns,root):null;
  // A turn's Host event timestamp, never Session age or component mount time.
  const start=state.running&&open?state.turns[open]?.startedAt:null;
  const startedAt=typeof start==='number'&&Number.isFinite(start)&&start>0?start:null;
  // Never a reading kept from an earlier rendering: one taken before a Turn began says nothing of that Turn.
  const clock=unobservable?saved:now;
  const elapsed=startedAt!==null&&Number.isFinite(clock)&&clock>=startedAt?Math.floor((clock-startedAt)/1000):null;
  const base={scope:open,startedAt,unobservable,holding:false,waiting:false,
    // As DSH counts it: at least one second, and none when no start or no reading is known.
    seconds:elapsed===null?null:Math.max(1,elapsed)};
  // The clock is read from the moment the Turn's start is known — also while that start is still ahead of this
  // clock and no time can be shown yet — so that reaching it is reported by the clock itself, not by whatever
  // happens to repaint the row next.
  const settle=value=>value&&{...value,ticking:value.startedAt!==null&&!value.unobservable&&!value.holding};
  if(state.permissions?.length)return settle({...base,state:'approval',waiting:true});
  if(state.elicitations?.length)return settle({...base,state:'answer',waiting:true});
  // The Host says the Session is not running. A Turn still open keeps the row's slot, unseen, until its
  // summary takes it, so the tail neither shrinks nor jumps.
  if(!state.running)return settle(open?{...base,state:'diving',holding:true}:null);
  // Without a known open root Turn (a history that no longer holds its start) only the Host's word that the
  // Session runs is known: DSH's sentence, with no time and no kind.
  if(!open)return settle({...base,state:'diving'});
  const items=(state.items||[]).filter(item=>transcriptScope(item)===open).sort((a,b)=>sequence(a)-sequence(b));
  const running=items.filter(runningCall);
  if(running.length)return settle({...base,state:'tools',tools:{kind:runningKind(running.at(-1)),count:running.length}});
  if(items.some(item=>item.type==='compaction'&&item.status==='in_progress'))return settle({...base,state:'compaction'});
  if(retryReported(items))return settle({...base,state:'retry'});
  return settle({...base,state:'diving'});
}

export function formatTurnElapsed(seconds,t) {
  if(!Number.isSafeInteger(seconds)||seconds<0)return null;
  const hours=Math.floor(seconds/3600),minutes=Math.floor(seconds%3600/60),rest=seconds%60;
  return [hours?`${hours} ${t('flow.hour')}`:null,minutes||hours?`${minutes} ${t('flow.minute')}`:null,`${rest} ${t('flow.second')}`].filter(Boolean).join(' ');
}

function subscribeVisibility(listener) {
  const doc=globalThis.document;
  doc?.addEventListener('visibilitychange',listener);
  return()=>doc?.removeEventListener('visibilitychange',listener);
}
// One clock for the displayed tail; hidden tabs stop ticking and catch up from
// the original timestamp on return. Late callbacks after cleanup do nothing.
export function subscribeRunningClock(tick,{
  visible=()=>globalThis.document?.visibilityState!=='hidden',subscribe=subscribeVisibility,
  schedule=(fn,ms)=>globalThis.setInterval(fn,ms),clear=id=>globalThis.clearInterval(id),
}={}) {
  let timer=null,disposed=false;
  const stop=()=>{if(timer!==null){clear(timer);timer=null;}};
  const refresh=()=>{
    if(disposed)return;
    stop();if(!visible())return;
    tick();timer=schedule(()=>{if(!disposed&&visible())tick();},1000);
  };
  const unsubscribe=subscribe(refresh);refresh();
  return()=>{disposed=true;stop();unsubscribe();};
}
