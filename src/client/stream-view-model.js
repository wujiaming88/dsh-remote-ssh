import {processGroupSummary,completedResponseCopyKeys} from './transcript-model.js';
export {completedResponseCopyKeys};
import {toolFlowModel} from './tool-model.js';
import {acpItemId,acpItemParent} from './presentation.js';
import {transportFailureKind} from './transport-error.js';

const payload=item=>item?.type==='tool'?item.tool:item?.type==='subagent'?item.subagent:item;
export function activeRootScope(turns={},rootSessionId) {
  return Object.entries(turns).filter(([scope,turn])=>turn.status==='running'&&(!rootSessionId||JSON.parse(scope)[0]===rootSessionId))
    .sort((a,b)=>(b[1].startSeq||0)-(a[1].startSeq||0))[0]?.[0]||null;
}
export function actionLabel(item,t,active=true) {
  const value=payload(item)||{};
  if(item?.type==='tool')return toolFlowModel(value).title||t('acp.tool');
  if(item?.type==='subagent')return String(value.title||value.description||t('acp.subagent'));
  if(item?.type==='plan')return active&&value.entries?.find(entry=>entry.status==='in_progress')?.content||t('acp.plan');
  if(item?.type==='terminal_event')return String(value.command||t('acp.terminalEvent'));
  if(item?.type==='assistant')return t(active?'flow.replying':'flow.agent');
  return t(item?.type==='thought'?(active?'flow.thinking':'acp.thought'):(active?'flow.working':'flow.process'));
}
// Native-style activity categories use protocol data only. ACP kind wins; an
// absent/other kind may fall back to an exact structured tool name, never a
// free-form title, command, path or output string.
const ACP_ACTIVITIES={
  read:'read',read_image:'readImage',search:'search',write:'write',edit:'edit',delete:'edit',move:'edit',
  execute:'commands',code:'code',run_code:'code',fetch:'webFetch',web_fetch:'webFetch',web_search:'webSearch',
  think:'thinking',plan:'plan',subagent:'subagents',questions:'questions',
};
function namedActivity(value) {
  const name=String(value||'').trim().toLowerCase();if(!name)return null;
  if(['read_image','view_image','viewimage','readimage'].includes(name))return 'readImage';
  if(['read','read_file'].includes(name))return 'read';
  if(['write','write_file','writefile'].includes(name))return 'write';
  if(['edit','multiedit','notebookedit','edit_file','apply_patch'].includes(name))return 'edit';
  if(['grep','glob','find','search','search_code'].includes(name)||name.endsWith('_inspect'))return 'search';
  if(['bash','pwsh','shell','exec_command','write_stdin'].includes(name)||name.startsWith('terminal_'))return 'commands';
  if(name==='run_code')return 'code';
  if(['websearch','web_search'].includes(name))return 'webSearch';
  if(['webfetch','web_fetch'].includes(name))return 'webFetch';
  if(['task','agent','spawn_agent','subagent'].includes(name)||name.startsWith('subagent_')||/^agent[:\-]/.test(name))return 'subagents';
  if(['todowrite','todo_write','update_plan','create_goal','update_goal','get_goal'].includes(name))return 'plan';
  if(['askuserquestion','ask_user_question','request_user_input'].includes(name))return 'questions';
  return null;
}
export function processItemActivity(item) {
  if(item?.type==='tool'){
    const tool=item.tool||{},kind=String(tool.kind||'').toLowerCase();
    const named=namedActivity(tool.name)||namedActivity(tool.nativeMeta?.claudeCode?.toolName);
    // Agents report a narrower exact structured name under a broader ACP kind:
    // Pi's web_search is fetch, Claude's Write and Codex's view_image are edit/read.
    // A structured name refines only these compatible kinds, never an arbitrary
    // ACP category or free-form title.
    if(kind==='fetch'&&named==='webSearch')return 'webSearch';
    if(kind==='read'&&named==='readImage')return 'readImage';
    if(kind==='edit'&&named==='write')return 'write';
    // Claude Code reports its Agent/Task subagent tool as ACP think.
    if(kind==='think'&&named==='subagents')return 'subagents';
    if(kind&&kind!=='other')return Object.hasOwn(ACP_ACTIVITIES,kind)?ACP_ACTIVITIES[kind]:'tools';
    return named||'tools';
  }
  return {plan:'plan',subagent:'subagents',terminal_event:'commands'}[item?.type]||null;
}
function processTreeItems(entry,childMap) {
  const seen=new Set(),items=[],stack=[...(entry.items||[])].reverse();
  while(stack.length){
    const item=stack.pop();if(!item)continue;
    const identity=acpItemId(item)||item;if(seen.has(identity))continue;
    seen.add(identity);items.push(item);
    const children=childMap[acpItemId(item)]||[];
    for(let index=children.length-1;index>=0;index--)stack.push(children[index]);
  }
  return items;
}
function subagentActivityKeys(item) {
  const keys=new Set([acpItemId(item)||item]),parent=acpItemParent(item);if(parent)keys.add(parent);
  const data=item.type==='tool'?item.tool?.subagent:item.subagent;
  const taskId=data?.taskId||data?.toolUseId||data?.agentId||item.identity;
  if(taskId){
    const session=item.rootSessionId||item.parentSessionId||item.tool?.rootSessionId||item.subagent?.rootSessionId||item.sessionId||item.tool?.sessionId||item.subagent?.parentSessionId||'';
    keys.add(JSON.stringify(['subagent',String(session),String(taskId)]));
  }
  return keys;
}
// Match native DSH: rank distinct calls by count, breaking ties by first appearance.
export function processActivityCounts(entry,childMap={}) {
  const counts=new Map(),agentKeys=new Set();
  for(const item of processTreeItems(entry,childMap)){
    const kind=processItemActivity(item);if(!kind)continue;
    if(kind==='subagents'){
      const keys=subagentActivityKeys(item);let duplicate=false;
      for(const key of keys)if(agentKeys.has(key)){duplicate=true;break;}
      if(duplicate)continue;
      for(const key of keys)agentKeys.add(key);
    }
    counts.set(kind,(counts.get(kind)||0)+1);
  }
  return [...counts].map(([kind,count])=>({kind,count})).sort((a,b)=>b.count-a.count);
}
export function processCategoryPresentation(entry,t,childMap={}) {
  const counts=processActivityCounts(entry,childMap),labels=counts.slice(0,3).map(({kind})=>t(`flow.processDone.${kind}`));
  const first=labels[0],activity=counts[0]?.kind||'thinking';
  if(first===undefined)return {title:t('flow.processDone.thinking'),activity};
  const continuation=label=>label.charAt(0).toLowerCase()+label.slice(1),second=labels[1];
  if(second===undefined)return {title:first,activity};
  if(labels.length===2){
    const prefix=t('flow.processSharedPrefix'),shared=prefix!==''&&first.startsWith(prefix)&&second.startsWith(prefix);
    return {title:t('flow.processJoinTwo',{first,second:continuation(shared?second.slice(prefix.length):second)}),activity};
  }
  const joined=[first,...labels.slice(1).map(continuation)].join(t('flow.processComma'));
  return {title:counts.length>3?t('flow.processMore',{title:joined}):joined,activity};
}
export function processCategorySummary(entry,t,childMap={}) {
  return processCategoryPresentation(entry,t,childMap).title;
}
export function processTreeSummary(entry,childMap={}) {
  const items=processTreeItems(entry,childMap),own=processGroupSummary(entry),all=processGroupSummary({...entry,items});
  return {...own,failedCount:all.failedCount};
}
// acpResume is an idempotent owner acquisition, not evidence that the remote
// Agent is broken. Only an ACP lifecycle failure (or a released non-durable
// controller) justifies the stronger "restoring remote session" presentation.
export function remoteRecoveryRequired(binding) {
  if(!binding?.id||binding.status==='closed')return false;
  if(binding.remoteExecution)return binding.status==='error'||binding.remoteExecution.taskStatus==='error';
  return binding.status==='error'||binding.status==='detached'||['error','disconnected','detached'].includes(binding.transportState);
}
// The Host says the remote owner is asleep (lib/durable-session.js hibernate): it put itself away while idle, and the
// binding's `remoteExecution` says so with `sleeping: true`. Nothing else is read as sleep — a binding without that
// field is not asleep, whatever its status or transport state look like.
export function remoteSleeping(state) {
  return state?.binding?.remoteExecution?.sleeping===true;
}
// Connection state is not evidence of model progress. Never infer authorization
// or task completion from assistant prose, a clicked URL, or an old turn's tail.
export function remoteConnectionPresentation(state) {
  const closed=state.binding?.status==='closed';
  const transport=state.binding?.transportState;
  const resuming=state.resuming===true;
  // A sleeping owner's record says `detached` both while the Host holds it on its helper and while it is only in the
  // Host's store: that is how a sleeping owner rests, not an outage, so it is not offline and offers no Retry. Every
  // other transport state of a sleeping owner is read as for an awake one.
  const resting=remoteSleeping(state)&&transport==='detached';
  const offline=!closed&&!resuming&&!!state.binding?.remoteExecution&&!!transport&&transport!=='connected'&&!resting;
  return {closed,...(resuming?{resuming:true}:{}),offline,retryable:offline&&['error','disconnected','detached'].includes(transport)};
}
// Why is the SSH transport not connected? `transportState` is already a
// machine code with meaning, and the Host keeps the last transport error in
// `binding.lastTransportError`. Neither was shown while the transport was
// reconnecting, so the bar said "reconnecting" with nothing to expand. Mirror
// the browser-stream treatment: a cause label plus the raw message when there
// is one, so the reader can tell a dropped SSH link from a dropped subscription.
const TRANSPORT_CAUSES={
  connecting:'flow.transportReasonConnecting',
  reconnecting:'flow.transportReasonReconnecting',
  disconnected:'flow.transportReasonDisconnected',
  detached:'flow.transportReasonDetached',
  error:'flow.transportReasonError',
};
export function transportDiagnostic(state) {
  const transport=state.binding?.transportState;
  if(!transport||typeof transport!=='string'||transport==='connected')return null;
  const raw=state.binding?.lastTransportError;
  return {state:transport,causeKey:TRANSPORT_CAUSES[transport]||null,raw:typeof raw==='string'&&raw?raw:null};
}
// The owner reports `persistenceError` as a machine code. Each code maps to a
// locale key so the cause reads naturally in either language; an unknown code
// still names itself so the reader is never left with a causeless "unavailable".
const PERSISTENCE_CAUSES={
  journal_limit:'flow.persistenceJournalLimit',
  ENOSPC:'flow.persistenceDiskFull',
  EACCES:'flow.persistencePermission',
  EROFS:'flow.persistenceReadOnly',
  EIO:'flow.persistenceIo',
};
// Returns {code, causeKey, unknown} when the last owner stopped on a
// persistence failure, else null. Presentation owns the wording.
export function persistenceFailure(state) {
  const remote=state.binding?.remoteExecution;
  const code=remote?.persistenceError;
  if(!code||typeof code!=='string')return null;
  return {code,causeKey:PERSISTENCE_CAUSES[code]||null,unknown:remote.outcome==='unknown'};
}
// Why did the subscription stream last drop? `transportError` carries the raw
// message for timeouts and errors, but a plain HTTP EOF is deliberately not
// written there (it is a normal Host-side close, not an SSH failure), so the
// reader had no way to see that it was the reason. Surface the diagnostic on
// its own terms: a locale key per reason plus the attempt number, so "View
// details" answers "why" for every drop, not just the loud ones.
const STREAM_REASONS={
  eof:'flow.streamReasonEof',
  heartbeat_timeout:'flow.streamReasonHeartbeat',
  attach_timeout:'flow.streamReasonAttach',
  error:'flow.streamReasonError',
};
export function streamDiagnostic(state) {
  const diagnostic=state.subscriptionDiagnostic;
  const reason=diagnostic?.reason;
  if(!reason||typeof reason!=='string')return null;
  return {reason,causeKey:STREAM_REASONS[reason]||null,code:typeof diagnostic.code==='string'?diagnostic.code:null,
    attempt:Number.isSafeInteger(diagnostic.retryAttempt)?diagnostic.retryAttempt:null};
}
// Browser subscription health and SSH transport health are independent. A normal
// HTTP EOF must not tell the user that the remote SSH connection was lost.
// Kept for non-UI callers; the UI renders `connectionPresentation` instead.
export function connectionLabelKey(state) {
  return connectionPresentation(state)?.labelKey??null;
}
// The single source of truth for every connection notice. Exactly one state is
// returned at a time, ordered by what the user must perceive first: a failure
// that needs them, then recovery already in progress, then stream resync.
// `manual` means only the user can resume; otherwise recovery is automatic.
// How long a re-attach may stay silent before it counts as a stall. Long
// enough to cover a normal Session switch (an attach round trip plus replay),
// short enough that a real stall is still reported promptly.
export const SYNC_GRACE_MS = 1500;
// How much longer a connection may stay silent, or null when it owes a notice
// now. Two waits are silent inside the grace window. One is a subscription
// that was up before and is being opened again — for a reader taken back from
// the pool, from its return, not from the moment it left (session.js). The
// other is the first connection of a page that has never been connected: while
// the Host's link to the owner is already up, which makes that connection a
// local round trip; and, since 3.0.0-rc.166, while the Host holds a record of
// the conversation, whose link is attached again while the page of history is
// read beside it. Until then such an opening was named "Connecting" from its
// first moment, and on devbox it takes 0.8 s and on devbox_sg 2.4 s (measured
// 2026-12-17), so most openings of a conversation not used for a while showed
// it. A conversation the Host has no record of has nothing on its page yet:
// its first connection is shown from its first moment. The silence ends at the
// subscription in any case: nothing is drawn or enabled before a part has
// reported it.
export function connectionGraceRemaining(state,{now=Date.now}={}) {
  const first=!state.everConnected&&(state.binding?.transportState==='connected'||!!state.binding?.id);
  const since=state.connecting?(first?state.connectingAt:undefined):state.everConnected?state.disconnectedAt:first?state.connectingAt:undefined;
  return typeof since==='number'?Math.max(0,SYNC_GRACE_MS-(now()-since)):null;
}
export function connectionPresentation(state, { now = Date.now } = {}) {
  const remote=remoteConnectionPresentation(state);
  const sleeping=remoteSleeping(state);
  // The browser-subscription diagnostic belongs inside the single bar, behind
  // "View details". Rendering it as a loose alert beside the bar reproduced the
  // two-notice problem this model exists to prevent.
  // Raw transport message first; otherwise the translated stream diagnostic, so
  // a plain EOF (which never populates transportError on purpose) is still
  // explained. Either way the bar can offer "View details" for every drop.
  const streamDiagnosticInfo=streamDiagnostic(state);
  const streamDetail=state.transportError||'';
  const streamCause=streamDiagnosticInfo?.causeKey||null,streamAttempt=streamDiagnosticInfo?.attempt??null,streamCode=streamDiagnosticInfo?.code||null;
  // A persistence failure is neither a user close nor an Agent error: the owner
  // stopped because it could no longer write history, and the task outcome is
  // unknown. Name the cause instead of a generic "unavailable", and do not let
  // an older owner that still reports `closed` (pre-fix broker) hide behind the
  // read-only wording.
  const persistence=persistenceFailure(state);
  if(persistence)return {kind:'persistence',labelKey:null,titleKey:'flow.persistenceTitle',detailKey:'flow.persistenceDetail',detailKeys:[...(persistence.causeKey?[persistence.causeKey]:['flow.persistenceUnknownCode']),...(persistence.unknown?['flow.persistenceOutcomeUnknown']:[])],causeCode:persistence.code,tone:'error',manual:true};
  if(remote.closed)return {kind:'closed',labelKey:null,titleKey:'flow.closedReadOnly',tone:'neutral',manual:false};
  // A sleeping owner is being woken — by a message sent from this page, or by opening the Session, whose resume wakes
  // it (session.js `waking`) — and the Host's last word is still that it sleeps. Nothing failed and nothing is asked
  // of the reader: the wake is simply slow (about three seconds on a real host), and is said so from its first moment
  // rather than after the grace window, which is for waits that are usually short.
  if(sleeping&&state.waking===true)return {kind:'waking',labelKey:null,titleKey:'flow.wakingTitle',tone:'neutral',manual:false};
  if(remote.resuming)return {kind:'resuming',labelKey:'flow.remoteResuming',titleKey:'flow.resumingTitle',detail:streamDetail,tone:'neutral',manual:false};
  // `connecting` means recovery is already in flight (automatic or a retry the
  // user just clicked). Never offer Retry on top of an in-progress attempt.
  // A first-ever connection has never been up, so "Connection lost" would be a
  // false claim: it gets its own honest title. While the Host's link is up it
  // is also a local round trip, and is silent inside the grace window.
  if(state.connecting){
    if(connectionGraceRemaining(state,{now})>0)return null;
    return {kind:'reconnecting',labelKey:state.everConnected?'flow.syncResuming':'flow.syncConnecting',titleKey:state.everConnected?'flow.reconnectingTitle':'flow.connectingTitle',detail:streamDetail,causeKey:streamCause,attempt:streamAttempt,causeCode:streamCode,tone:'neutral',manual:false};
  }
  if(remote.offline){
    // The SSH side is the thing that is down, so its cause leads: transportState
    // names the state and lastTransportError carries the Host's own message.
    // No causeCode here: the state name is already the label, and passing it as
    // a `{code}` would leak an internal word if a future string used one.
    const transport=transportDiagnostic(state);
    if(remote.retryable)return {kind:'failed',labelKey:null,titleKey:'flow.failedTitle',detailKey:'flow.failedDetail',detail:state.binding.lastTransportError||streamDetail,causeKey:transport?.causeKey||null,tone:'error',manual:true};
    return state.binding.transportState==='connecting'
      ?{kind:'reconnecting',labelKey:'flow.remoteConnecting',titleKey:'flow.reconnectingTitle',detail:transport?.raw||streamDetail,causeKey:transport?.causeKey||null,tone:'neutral',manual:false}
      :{kind:'reconnecting',labelKey:'flow.remoteReconnecting',titleKey:'flow.reconnectingTitle',detail:transport?.raw||streamDetail,causeKey:transport?.causeKey||null,tone:'neutral',manual:false};
  }
  // The owner is asleep and this page holds its standby (lib/stream-liveness.js): the stream is up, or it ended the
  // way a standby ends once something else woke the owner — a clean EOF — and the page is attaching again. That end
  // is not a fault to explain, so the bar keeps saying the owner sleeps and offers nothing to expand; the next attach
  // brings the awake owner's snapshot and the bar goes. Any other drop of the stream is told as before.
  if(sleeping&&(state.connected||state.subscriptionDiagnostic?.reason==='eof'))
    return {kind:'sleeping',labelKey:null,titleKey:'flow.sleepingTitle',tone:'neutral',manual:false};
  // Re-attaching a Session whose transcript is already on screen is not an
  // outage: the owner is reachable, the history is rendered, and a prompt opens
  // its own stream. Showing a bar and locking the composer for the few hundred
  // milliseconds it takes made every Session switch look like a disconnect.
  // Stay silent for a grace window; only a re-attach that outlasts it is a stall
  // worth telling the reader about. A first-ever connection over a link that is
  // not up yet has nothing on screen yet, so it is never silenced.
  if(!state.connected){
    if(connectionGraceRemaining(state,{now})>0)return null;
    return {kind:'syncing',labelKey:state.everConnected?(state.subscriptionDiagnostic?.reason==='eof'?'flow.syncResuming':'flow.syncReconnecting'):'flow.syncConnecting',titleKey:'flow.syncingTitle',detail:streamDetail,causeKey:streamCause,attempt:streamAttempt,causeCode:streamCode,tone:'neutral',manual:false};
  }
  // A fatal Agent error can arrive over a healthy link (the remote emits a
  // fatal error event while SSH stays connected). Recovery is manual, so this
  // must stay a Retry affordance; its wording must not blame the network.
  if(state.binding?.status==='error'){
    const failure=transportFailureKind(state.error||state.binding.lastTransportError||'');
    if(failure==='connection')return {kind:'failed',labelKey:null,titleKey:'flow.connectionLostTitle',detailKey:'flow.connectionLostDetail',detail:state.error||'',tone:'error',manual:true};
    if(failure==='adapter')return {kind:'failed',labelKey:null,titleKey:'flow.adapterFailedTitle',detailKey:'flow.adapterFailedDetail',detail:state.error||'',tone:'error',manual:true};
    return {kind:'failed',labelKey:null,titleKey:'flow.agentFailedTitle',detailKey:'flow.agentFailedDetail',detail:state.error||'',tone:'error',manual:true};
  }
  return null;
}
export function responseCopyParts(item,entry={}) {
  const part=String(item?.text||'');
  const turn=entry.responseTail&&entry.responseText&&entry.responseText!==part?entry.responseText:null;
  return {part,turn};
}
