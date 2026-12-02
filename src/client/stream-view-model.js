import {transcriptScope,processGroupSummary,completedResponseCopyKeys} from './transcript-model.js';
export {completedResponseCopyKeys};
import {toolFlowModel} from './tool-model.js';
import {acpNativeState,acpItemId,acpItemParent} from './presentation.js';

const payload=item=>item?.type==='tool'?item.tool:item?.type==='subagent'?item.subagent:item;
const sequence=item=>Number(item?.lastSeq??payload(item)?.seq??item?.seq??0);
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
  if(name==='read_image')return 'readImage';
  if(['read','read_file'].includes(name))return 'read';
  if(['write','write_file'].includes(name))return 'write';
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
    // Pi can report web_search under the broader ACP fetch kind. An exact
    // structured name may refine that one broad category, never arbitrary kinds.
    if(kind==='fetch'&&named==='webSearch')return 'webSearch';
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
// Connection state is not evidence of model progress. Never infer authorization
// or task completion from assistant prose, a clicked URL, or an old turn's tail.
export function remoteConnectionPresentation(state) {
  const closed=state.binding?.status==='closed';
  const transport=state.binding?.transportState;
  const resuming=state.resuming===true;
  const offline=!closed&&!resuming&&!!state.binding?.remoteExecution&&!!transport&&transport!=='connected';
  return {closed,...(resuming?{resuming:true}:{}),offline,retryable:offline&&['error','disconnected','detached'].includes(transport)};
}
// Browser subscription health and SSH transport health are independent. A normal
// HTTP EOF must not tell the user that the remote SSH connection was lost.
export function connectionLabelKey(state) {
  const remote=remoteConnectionPresentation(state);
  if(remote.closed)return null;
  if(remote.resuming)return 'flow.remoteResuming';
  if(state.connecting)return state.everConnected?'flow.syncResuming':'flow.syncConnecting';
  if(remote.offline)return remote.retryable?null:state.binding.transportState==='connecting'?'flow.remoteConnecting':'flow.remoteReconnecting';
  if(state.connected)return null;
  if(!state.everConnected)return 'flow.syncConnecting';
  return state.subscriptionDiagnostic?.reason==='eof'?'flow.syncResuming':'flow.syncReconnecting';
}
export function conversationActivity(state) {
  const remote=remoteConnectionPresentation(state);
  if(remote.closed)return {kind:'idle'};
  if(remote.resuming)return {kind:'reconnecting'};
  if(state.connecting)return {kind:state.everConnected?'reconnecting':'connecting'};
  if(remote.offline)return {kind:remote.retryable?'idle':'reconnecting'};
  if(!state.connected)return {kind:state.everConnected?'reconnecting':'connecting'};
  if(state.permissions?.length)return {kind:'permission'};
  if(state.elicitations?.length)return {kind:'question'};
  if(!state.running)return {kind:'idle'};
  const scope=activeRootScope(state.turns,state.binding?.sessionId);
  if(!scope)return {kind:'working'};
  const items=(state.items||[]).filter(item=>transcriptScope(item)===scope).sort((a,b)=>sequence(a)-sequence(b));
  const active=items.filter(item=>item.type==='tool'?toolFlowModel(item.tool).running:
    item.type==='subagent'?acpNativeState(item.subagent?.state??item.subagent?.status).dot==='ongoing':false);
  if(active.length)return {kind:'activity',item:active.at(-1),count:active.length,scope};
  const latest=items.at(-1);
  return {kind:latest?.type==='assistant'?'replying':latest?.type==='thought'&&latest.streaming!==false?'thinking':'working',scope,item:latest};
}
export function responseCopyParts(item,entry={}) {
  const part=String(item?.text||'');
  const turn=entry.responseTail&&entry.responseText&&entry.responseText!==part?entry.responseText:null;
  return {part,turn};
}
