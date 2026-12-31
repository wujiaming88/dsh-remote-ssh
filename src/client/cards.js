import React from "react";
import {ui, h, NativeIcon} from "./shared.js";
import {acpNativeName, acpContentText, acpNormalizeExit, acpNativeState, acpSubagentFromTool, acpItemId, acpChildrenFor, acpQuestionField, acpQuestionAnswersValid, acpMcpToolArguments} from "./presentation.js";
import {questionFlowModel} from "./question-model.js";
import {NativeQuestionCard} from "./question-card.js";
import {ownedDisclosure as Disclosure,FlowIcon} from './disclosure.js';
import {toolFlowModel,toolRowStatus,toolBodyParts,toolDetailTitles,rawDetailEntries,fullPayloadText,processRowSummary} from './tool-model.js';
import {AcpThought} from './thought.js';
import {thoughtIsStreaming} from './thought-model.js';
import {toolHeaderPresentation, toolInputPath, locationLine} from './tool-header-model.js';
import {terminalStatusText} from './native-text-controls.js';
import {backgroundTaskRows} from './conversation-header-model.js';
import {openPlanPreview} from './plan-preview.js';
const UiButton=ui.Button, UiInput=ui.Input;
function AcpMarkdown(props) { return h(ui.MarkdownText, {text:props.text,labels:props.labels}); }
function payloadItem(props,type,payload) {
  return props.item || {type,key:props.itemKey||props._key,[type==='tool'?'tool':'subagent']:payload,sessionId:props.sessionId};
}
function nested(props,item) {
  var id=acpItemId(item);
  const children=acpChildrenFor(item,props.childMap,props.ancestors),ancestors=(props.ancestors||[]).concat(id);
  if(!children.length)return null;
  return props.renderNested?props.renderNested(children,ancestors):h(AcpNestedChildren,{...props,items:children,ancestors});
}

// One secondary raw disclosure per event. Full existing objects are retained;
// unlike the former event-name preview, unknown native fields are never dropped.
export function AcpNativeDetails(props) {
  var [open,setOpen]=React.useState(false);
  var payload=props.payload||{native:props.native,nativeMeta:props.nativeMeta};
  var entries=rawDetailEntries(payload);
  // ACP has additional top-level evidence not in the shared raw model's fields.
  // Preserve original titles, complete errors and exit metadata in this view.
  for(const key of ['title','name','command','errorMessage','error','exitStatus','exitCode']) {
    if(payload[key]!==undefined&&payload[key]!==null&&payload[key]!=='')entries.push({key,value:payload[key]});
  }
  if(!entries.length)return null;
  return h('details',{className:'rssh-flow-raw',open,onToggle:event=>setOpen(event.currentTarget.open)},
    h('summary',null,props.t('acp.rawDetails')),
    open?h('div',{className:'rssh-flow-raw-body'},entries.map(entry=>h('section',{key:entry.key},
      h('div',{className:'rssh-flow-raw-label'},entry.key),
      h('pre',{className:'rssh-flow-raw-text'},fullPayloadText(entry.value))))):null);
}
export function AcpSourceFallback({item,fallback,t}) {
  if(!fallback)return null;
  return h('details',{className:'rssh-flow-raw'},h('summary',null,t?t('acp.sourceFallback'):'Unlinked source'),
    h('div',{className:'rssh-flow-source'},[fallback.reason, fallback.sessionId&&'session: '+fallback.sessionId,
      fallback.parentToolCallId&&'parent: '+fallback.parentToolCallId,
      fallback.rootSessionId&&'root: '+fallback.rootSessionId].filter(Boolean).join(' · ')));
}
export function AcpSubagentMeta(props) {
  var sub=props.subagent||{},t=props.t;
  // What the sub-agent's own state reported running in the background: listed as small secondary lines, never a second card.
  var tasks=backgroundTaskRows(sub.state&&typeof sub.state==='object'?sub.state.background:null,t);
  return h('div',{className:'rssh-flow-agent-meta'},
    sub.description?h('div',null,String(sub.description)):null,
    sub.background||tasks.length?h('div',{className:'rssh-flow-source'},t('acp.subagentBackground')+(tasks.length?' · '+tasks.length:'')):null,
    tasks.length?h('ul',{className:'rssh-flow-background-tasks'},tasks.map(task=>h('li',{key:task.key,className:'rssh-flow-background-task'},
      h(ui.StateDot,{state:task.dot}),h('span',{className:'rssh-flow-background-task-title',title:task.title},task.title),
      h('span',{className:'rssh-flow-background-task-status'},task.status)))):null,
    sub.outputFile?h('div',null,h('code',null,String(sub.outputFile)),props.onOpenOutput?h(UiButton,{variant:'ghost',size:'sm',onClick:()=>props.onOpenOutput(String(sub.outputFile),String(sub.title||''))},t('acp.subagentOpenOutput')):null):null);
}
export function AcpSubagentCard(props) {
  var sub=props.subagent||{},t=props.t,item=payloadItem(props,'subagent',sub);
  var state=acpNativeState(sub.state??sub.status),summary=acpContentText(sub.summary||sub.content||sub.message||'');
  var failed=state.key==='acp.toolFailed';
  var identity=String(item.identity||sub.taskId||sub.toolUseId||sub.agentId||sub.sessionId||item._key||'');
  return h(React.Fragment,null,h(Disclosure,{className:'rssh-subagent-flow',attributes:identity?{'data-rssh-subagent':identity}:undefined,icon:h(FlowIcon,{kind:'agent'}),
    title:String(sub.title||t('acp.subagent')),summary:processRowSummary(sub.description||summary,props.showProcessSummary,failed,acpContentText(sub.errorMessage||sub.error||(failed?summary:''))),
    running:state.dot==='ongoing',failed,status:state.dot==='done'?undefined:t(state.key),children:()=>h(React.Fragment,null,
      h(AcpSubagentMeta,props),summary?h(AcpMarkdown,{text:summary,labels:props.labels.markdown}):null,
      h(AcpNativeDetails,{t,payload:sub}),nested(props,item))}),h(AcpSourceFallback,{item,t,fallback:props.sourceFallback}));
}
export function AcpStateCard(props) {
  var item=props.item||{},t=props.t,state=acpNativeState(item.state),error=acpContentText(item.errorMessage||item.error);
  return h(React.Fragment,null,h(Disclosure,{secondary:true,icon:h(FlowIcon,{kind:'state'}),title:t('acp.state'),
    summary:error||item.stopReason||t(state.key),failed:state.key==='acp.toolFailed'||!!error,running:state.dot==='ongoing',status:t(state.key),
    children:()=>h(React.Fragment,null,error?h('div',{className:'ra-acp-error',role:'alert'},error):null,
      item.stopReason?h('div',null,t('acp.stopReason')+': '+String(item.stopReason)):null,
      h(AcpNativeDetails,{t,payload:item}),nested(props,item))}),h(AcpSourceFallback,{item,t,fallback:props.sourceFallback}));
}
export function AcpSessionMessageCard(props) {
  var item=props.item||{},t=props.t,content=item.text||acpContentText(item.content);
  return h(React.Fragment,null,h(Disclosure,{icon:h(FlowIcon,{kind:'message'}),title:t('acp.sessionMessage'),
    summary:[item.sender,item.recipient].filter(Boolean).join(' → '),children:()=>h(React.Fragment,null,
      content?h(AcpMarkdown,{text:String(content),labels:props.labels.markdown}):null,
      h(AcpNativeDetails,{t,payload:item}),nested(props,item))}),h(AcpSourceFallback,{item,t,fallback:props.sourceFallback}));
}
export function AcpTerminalEventCard(props) {
  var item=props.item||{},t=props.t,exit=acpNormalizeExit(item.exitStatus);
  var failed=exit.exitCode!==undefined&&exit.exitCode!==0||!!exit.signal;
  return h(React.Fragment,null,h(Disclosure,{icon:h(FlowIcon,{kind:'terminal'}),title:t('acp.terminalEvent'),summary:String(item.command||item.cwd||item.terminalId||''),
    running:exit.running,failed,status:failed?t('acp.failed'):exit.running?t('acp.running'):undefined,children:()=>h(React.Fragment,null,
      h(ui.TerminalBlock,{command:String(item.command||''),cwd:String(item.cwd||''),output:String(item.output??''),...exit,labels:props.labels.terminal,maxLines:20}),
      h(AcpNativeDetails,{t,payload:item}),nested(props,item))}),h(AcpSourceFallback,{item,t,fallback:props.sourceFallback}));
}
export function AcpNativeEventCard(props) {
  var item=props.item||{},t=props.t;
  return h(React.Fragment,null,h(Disclosure,{secondary:true,icon:h(FlowIcon,{kind:'native'}),title:t('acp.nativeEventFallback'),
    summary:acpNativeName(item.native)||String(item.label||item.event?.type||''),children:()=>h(React.Fragment,null,
      h(AcpNativeDetails,{t,payload:item}),nested(props,item))}),h(AcpSourceFallback,{item,t,fallback:props.sourceFallback}));
}
function compactionSummaryText(summary) {
  if (!Array.isArray(summary)) return '';
  return summary.filter(function (b) { return b && b.type === 'text' && b.text; }).map(function (b) { return b.text; }).join('');
}
export function AcpCompactionCard(props) {
  var item=props.item||{},t=props.t;
  var body=String(item.summaryText||compactionSummaryText(item.summary)||'');
  var error=String(item.error||'').trim();
  var status=String(item.status||'').toLowerCase();
  var failed=!!error||/failed|error/.test(status);
  var running=!failed&&/running|in_progress|started|pending/.test(status);
  var stopped=!failed&&!running&&/cancel|interrupt|abort/.test(status);
  var completed=!failed&&!running&&!stopped&&(/completed|complete|done|ended|finished|success/.test(status)||(status===''&&!!body));
  var summary=failed?(error||t('acp.toolFailed')):running?t('flow.compacting'):stopped?t('acp.compactionStopped'):completed?t('acp.compactionLanded'):'';
  var statusLabel=failed?t('acp.toolFailed'):running?t('acp.running'):'';
  return h(React.Fragment,null,h(Disclosure,{secondary:true,icon:h(FlowIcon,{kind:'terminal'}),title:t(completed?'acp.compactionDone':'acp.compaction'),
    summary:summary,running,failed,status:statusLabel,
    children:()=>h(React.Fragment,null,body?h(AcpMarkdown,{text:body,labels:props.labels.markdown}):null,
      h(AcpNativeDetails,{t,payload:item}),nested(props,item))}),h(AcpSourceFallback,{item,t,fallback:props.sourceFallback}));
}
export function AcpNoticeCard(props) {
  var item=props.item||{},t=props.t;
  var title=String(item.title||''),desc=String(item.description||'');
  var tone=item.severity==='error'?'error':item.severity==='warning'?'warning':'info';
  return h('div',{className:'rssh-flow-notice','data-tone':tone,role:item.severity==='error'?'alert':'status'},
    h(FlowIcon,{kind:'message'}),h('span',{className:'rssh-flow-notice-body'},
      title?h('strong',null,title+': '):null,h('span',null,desc)),
    h(AcpSourceFallback,{item,t,fallback:props.sourceFallback}));
}
export function AcpNestedChildren(props) {
  var items=props.items||[];
  if(!items.length)return null;
  return h('div',{className:'rssh-flow-children'},items.filter(Boolean).map(item=>h(AcpNestedItem,{...props,key:item.key||acpItemId(item),item})));
}
export function AcpNestedItem(props) {
  var item=props.item;
  if(!item)return null;
  var common={...props,sourceFallback:props.fallbacks?.[acpItemId(item)]};
  switch(item.type) {
    case 'tool':return h(AcpToolCard,{...common,tool:item.tool});
    case 'subagent':return h(AcpSubagentCard,{...common,subagent:item.subagent});
    case 'state':return h(AcpStateCard,common);
    case 'plan':return h(AcpPlanCard,{...common,...item});
    case 'session_message':return h(AcpSessionMessageCard,common);
    case 'terminal_event':return h(AcpTerminalEventCard,common);
    case 'native_event':return h(AcpNativeEventCard,common);
    case 'compaction':return h(AcpCompactionCard,common);
    case 'notice':return h(AcpNoticeCard,common);
    case 'interaction_receipt':return h(AcpInteractionReceipt,common);
    case 'thought':return h(React.Fragment,null,h(AcpThought,{...common,running:thoughtIsStreaming(item,props.transcriptItems||[item],props.running)}),h(AcpNativeDetails,{t:props.t,payload:item}),nested(props,item));
    case 'assistant': case 'user':return h('div',{className:'rssh-flow-text'},h(AcpMarkdown,{text:String(item.text||acpContentText(item.content)),labels:props.labels.markdown}),
      h(AcpNativeDetails,{t:props.t,payload:item}),nested(props,item));
    default:return h('div',{className:'rssh-flow-text',role:item.type==='error'?'alert':undefined},
      item.text||item.message||item.content?h(AcpMarkdown,{text:String(item.text||item.message||acpContentText(item.content)),labels:props.labels.markdown}):null,
      h(AcpNativeDetails,{t:props.t,payload:{event:item}}),nested(props,item));
  }
}
function AcpResultText({text,labels}) {
  // Full Markdown stays syntactically intact; the native body surface bounds
  // scrolling rather than truncating a fenced block/table at an arbitrary line.
  return h('div',{className:'rssh-flow-result'},h(AcpMarkdown,{text,labels:labels.markdown}));
}
function AcpToolBody({model,labels,t,rawInput}) {
  // The app's conversation page caps a read at 8 lines and a diff at 9 (read-card-model.ts CHAT_READ_MAX_LINES, diff-card-model.ts
  // CHAT_DIFF_MAX_LINES): the head and the tail stay, and the control between them shows the rest.
  const counts={},parts=toolBodyParts(model),generic=model.body==='generic';
  const input=generic&&rawInput!=null?fullPayloadText(acpMcpToolArguments(rawInput)||rawInput):null;
  const outputs=parts.filter(part=>part.kind==='text');
  return h(React.Fragment,null,parts.filter(part=>part.kind!=='text').map(part=>{
    const key=part.kind+':'+(counts[part.kind]=(counts[part.kind]||0)+1);
    switch(part.kind) {
      case 'diff':return h(ui.DiffBlock,{key,className:'rssh-native-tool-diff-body',diffs:part.diffs.map(d=>({path:String(d.path||''),oldText:d.oldText==null?null:String(d.oldText),newText:String(d.newText||'')})),labels:labels.diff,maxLines:9});
      case 'terminal':return h(ui.TerminalBlock,{key,...part,className:'rssh-native-tool-terminal-body',labels:labels.terminal,maxLines:Number.MAX_SAFE_INTEGER});
      case 'read':return h(ui.ReadBlock,{key,className:'rssh-native-tool-read-body',label:part.label,lines:part.text.split('\n').map((text,i)=>({number:i+1,text})),totalLines:part.text.split('\n').length,labels:labels.read,maxLines:8});
      default:return null;
    }
  }),input!==null||outputs.length?h('div',{className:'rssh-native-tool-io-card'},
    input!==null?h('div',{className:'rssh-native-tool-io-section',tabIndex:0},h('span',{className:'rssh-native-tool-io-label'},t('flow.toolInput')),h('span',{className:'rssh-native-tool-io-text'},input)):null,
    outputs.map((part,index)=>h(React.Fragment,{key:index},
      input!==null||index>0?h('span',{className:'rssh-native-tool-io-divider','aria-hidden':true}):null,
      h('div',{className:'rssh-native-tool-io-section',tabIndex:0},h('span',{className:'rssh-native-tool-io-label'},t('flow.toolOutput')),
        h('div',{className:'rssh-native-tool-io-text','data-error':model.failed||undefined},h(AcpResultText,{text:part.text,labels})))))):null);
}
export function AcpToolCard(props) {
  var tool=props.tool||{},t=props.t,model=toolFlowModel(tool),item=payloadItem(props,'tool',tool);
  // Which path could not be opened, if any: said here, beside the row, instead
  // of in the banner at the top of the pane where the click happened far away.
  const [unopened,setUnopened]=React.useState(null),[openFailure,setOpenFailure]=React.useState(null);
  // Whether the details are open, once a notice about an output has taken them over; before that they are the
  // disclosure's own. They stay taken over afterwards, so that closing them closes them.
  const [opened,setOpened]=React.useState(undefined);
  var sub=tool.subagent&&typeof tool.subagent==='object'?acpSubagentFromTool(tool):null;
  var statusKey=toolRowStatus(model,tool),status=statusKey?t(statusKey):undefined;
  var header=toolHeaderPresentation({...model,rawInput:tool.rawInput},{subagent:!!sub});
  var compact=props.showProcessSummary===false;
  var title=(compact?model.title:header.labelKey?t(header.labelKey):header.title)||model.title||t('acp.tool');
  // How the command ended, when the Agent reported an exit that failed (terminal-card-model.ts terminalExitLabel): the row then keeps
  // its description and ends with the badge; a failure no reported exit explains shows the error's first line as its summary.
  var exitLabel=model.failed?terminalStatusText(model.failureExit,props.labels.terminal)||null:null;
  var summary=processRowSummary(header.summary,props.showProcessSummary,model.failed,model.error,exitLabel);
  // What the row already says — its title and its summary — is not said again in the body (bash-sample.tsx draws a description once).
  var originalTitles=toolDetailTitles(tool,model,{title,summary});
  var fullError=acpContentText(tool.errorMessage||tool.error||'');
  // Both of this row's links carry the proof, so the opener can tell an image
  // the agent read (which may sit outside the workspace) from any other path.
  // The native row takes a plain (path, line) => void, hence the bound wrapper.
  // A line the location names goes with the path: the file opens at it.
  // Asked for by a click: an output that could not be opened is said so here, with why — whether opening it threw
  // or answered with a failure.
  const sayOpenFailure=error=>{setOpenFailure(String(error?.message||error));setOpened(true);};
  const openOutput=(path,line)=>{
    setUnopened(null); setOpenFailure(null);
    let opening;
    try{opening=props.onOpenOutput?.(path,props.toolProof,line);}catch(error){sayOpenFailure(error);return;}
    Promise.resolve(opening).then(outcome=>{
      if(outcome==='outside'){setUnopened(String(path));setOpened(true);}
    },sayOpenFailure);
  };
  // The path is rendered as code, apart from the sentence around it, so it can
  // be read character by character and break on its own.
  const unopenedNotice=unopened?h('div',{className:'rssh-tool-unopened',role:'status'},
    h(NativeIcon,{name:'warning',size:14}),
    h('span',null,t('acp.pathOutsideWorkspace'),
      h('code',null,unopened),
      t('acp.pathOutsideWorkspaceWhy'))):null;
  const openFailureNotice=openFailure?h('div',{className:'rssh-tool-unopened',role:'alert'},
    h(NativeIcon,{name:'warning',size:14}),
    h('span',null,t('acp.openOutputFailed'),
      h('code',null,openFailure))):null;
  return h(React.Fragment,null,h(Disclosure,{className:'rssh-tool-flow',icon:h(FlowIcon,{kind:header.icon}),title,
    summary,running:model.running,failed:model.failed,status,nativeTool:{path:header.path,pathLabel:header.pathLabel,line:header.line,onOpenOutput:props.onOpenOutput&&openOutput,compact,exitLabel},
    // A notice about opening an output is said inside the tool's details: they are opened for it, and closing them puts the notice away.
    open:opened,onOpenChange:value=>{setOpened(value);if(!value){setUnopened(null);setOpenFailure(null);}},children:()=>h(React.Fragment,null,
      sub?h(AcpSubagentMeta,{...props,subagent:sub}):null,
      unopenedNotice,
      openFailureNotice,
      originalTitles.map((value,index)=>/[\r\n]/.test(value)
        ?h(ui.TextBlock,{key:index,lang:'text',rows:value.split(/\r\n|\r|\n/).map(text=>({text})),copyText:value,labels:props.labels.read,maxLines:Number.MAX_SAFE_INTEGER})
        :h('div',{key:index,className:'rssh-flow-text'},value)),
      fullError?h('div',{className:'rssh-native-tool-error-detail',role:model.failed?'alert':undefined},fullError):null,
      model.command&&!model.terminals.length&&model.body!=='terminal'&&model.kind!=='execute'?h('div',null,
        h('pre',{className:'rssh-flow-command'},h('code',null,model.command)),
        h(ui.CopyButton,{text:model.command,labels:{copy:t('flow.copyCommand'),copied:t('flow.copied'),copyFailed:t('flow.copyFailed')}})):null,
      model.locations.length?h('div',{className:'rssh-flow-locations'},model.locations.map((loc,i)=>h(UiButton,{key:JSON.stringify([loc.path,loc.line,i]),variant:'ghost',size:'sm',
        onClick:()=>openOutput(String(loc.path||''),locationLine(loc))},String(loc.path||'')+(loc.line==null?'':':'+loc.line)))):null,
      h(AcpToolBody,{model,labels:props.labels,t,rawInput:tool.rawInput}),h(AcpNativeDetails,{t,payload:tool}),nested(props,item))}),
      h(AcpSourceFallback,{item,t,fallback:props.sourceFallback}));
}
function planEntriesOf(item) {
  return Array.isArray(item?.entries) ? item.entries : [];
}
function planHeading(content) {
  const heading = /^#{1,6}[ \t]+(.+)$/m.exec(String(content || ''));
  return heading ? heading[1].trim() : '';
}
function planTurnRunning(item, turns, running) {
  if (!running) return false;
  const turn = turns?.[JSON.stringify([item?.sessionId || '', item?.turnId || ''])];
  return !turn || turn.status === 'running';
}
function planProgress(item, t, turnRunning) {
  const entries = planEntriesOf(item);
  if (!entries.length) return String(item?.content || '');
  const done = entries.filter(entry => entry.status === 'completed').length;
  const active = entries.filter(entry => entry.status === 'in_progress');
  const cancelled = entries.filter(entry => entry.status === 'cancelled').length;
  const total = entries.length;
  let summary = `${done}/${total}`;
  if (done === total) summary += ` ${t('plan.completed')}`;
  if (cancelled) summary += ` · ${t('plan.cancelled', {count: cancelled})}`;
  if (active.length) {
    summary += ` · ${turnRunning ? t('plan.running', {step: String(active[0].content || '')}) : t('plan.ended')}`;
  }
  return summary;
}
export function AcpPlanCard(props) {
  var item=props.item||props,t=props.t;
  var entries=planEntriesOf(item),content=String(item.content||'');
  if(!entries.length&&!content.trim())return null;
  var turnRunning=planTurnRunning(item,props.turns,props.running);
  if(item.planType==='markdown'||(!entries.length&&content)) {
    var title=planHeading(content)||t('plan.title');
    return h(React.Fragment,null,h('section',{className:'rssh-plan-card rssh-plan-markdown','data-plan-id':item.planId||undefined},
      h('button',{type:'button',className:'rssh-plan-markdown-open',onClick:()=>openPlanPreview(item),'aria-label':title+' · '+t('plan.view')},
        h('span',{className:'rssh-plan-markdown-icon','aria-hidden':true},h(FlowIcon,{kind:'file'})),
        h('span',{className:'rssh-plan-markdown-copy'},h('span',{className:'rssh-plan-title'},title),h('span',{className:'rssh-plan-subtitle'},t('plan.markdown'))),
        h('span',{className:'rssh-plan-view'},t('plan.view')))),
      h(AcpSourceFallback,{item,t,fallback:props.sourceFallback}));
  }
  var active=entries.filter(entry=>entry.status==='in_progress');
  return h(React.Fragment,null,h(Disclosure,{secondary:true,className:'rssh-plan-card rssh-plan-items',icon:h(FlowIcon,{kind:'plan'}),title:t('plan.title'),
    summary:planProgress(item,t,turnRunning),running:turnRunning&&active.length>0,status:turnRunning&&active.length>0?t('acp.running'):undefined,
    children:()=>h(React.Fragment,null,h('div',{className:'rssh-plan-list'},entries.map((entry,i)=>h('div',{key:entry.id||i,className:'rssh-plan-entry','data-status':entry.status},
      h(ui.StateDot,{state:entry.status==='completed'?'done':entry.status==='in_progress'&&turnRunning?'ongoing':'idle'}),
      h('span',{className:'rssh-plan-entry-content'},String(entry.content||'')),
      entry.priority==='high'?h('span',{className:'rssh-plan-priority'},t('plan.highPriority')):null))),
      h(AcpNativeDetails,{t,payload:item}),nested(props,item))}),h(AcpSourceFallback,{item,t,fallback:props.sourceFallback}));
}
export function AcpPlanStack(props) {
  var plans=Array.isArray(props.plans)?props.plans:[];
  if(!plans.length)return null;
  return h('div',{className:'rssh-plan-stack'},plans.map(plan=>h(AcpPlanCard,{key:plan.planId||plan.key,item:plan,t:props.t,labels:props.labels,turns:props.turns,running:props.running,
    childMap:props.childMap,fallbacks:props.fallbacks,sourceFallback:props.fallbacks&&props.fallbacks[acpItemId(plan)],renderNested:props.renderNested})));
}

export function AcpInteractionReceipt({item,t}) {
  const key=item.interaction==='permission'?(item.outcome==='cancelled'?'flow.permissionCancelled':item.decision==='allowed'?'flow.permissionAllowed':item.decision==='denied'?'flow.permissionDenied':'flow.permissionRecorded'):
    item.outcome==='cancelled'?'flow.questionCancelled':item.decision==='declined'?'flow.questionDeclined':'flow.questionRecorded';
  return h('div',{className:'rssh-flow-notice'},h(FlowIcon,{kind:'state'}),h('span',{className:'rssh-flow-notice-body'},t(key)));
}

// The generic form: any ACP elicitation the native question flow cannot express (numbers, booleans, arrays without
// choices, plain text fields, mixed or unsupported fields, an ambiguous shape). Kept as it was: every field the Host
// supports is drawn, what is required holds the submit button, and an unsupported field is said so and cannot be sent.
export function AcpElicitationForm(props) {
  var t = props.t;
  var request = props.request || {};
  var schema = request.requestedSchema || request.schema || {};
  var fields = {};
  Object.keys(schema.properties || {}).forEach(function (key) { fields[key] = acpQuestionField(schema.properties[key]); });
  var required = Array.isArray(schema.required) ? schema.required : [];
  var [answers, setAnswers] = React.useState(function () {
    var initial = {};
    Object.keys(fields).forEach(function (key) {
      if (fields[key].default !== undefined) initial[key] = fields[key].default;
      else if (fields[key].type === "boolean") initial[key] = false;
      else if (fields[key].type === "array") initial[key] = [];
    });
    return initial;
  });
  function setValue(key, value) { setAnswers(function (old) { return Object.assign({}, old, { [key]: value }); }); }
  var unsupported = Object.keys(fields).some(function (key) {
    var field = fields[key];
    return ["string", "number", "integer", "boolean", "array"].indexOf(field.type) < 0 ||
      (field.type === "array" && !(field.items && Array.isArray(field.items.enum)));
  });
  var missing = !acpQuestionAnswersValid(schema, answers);
  return h("section", { className: "ra-acp-perm", role: "group", "aria-label": request.message || t("acp.question") },
    h("div", { className: "ra-acp-perm-head" }, request.message || t("acp.question")),
    unsupported ? h("p", { role: "alert" }, t("acp.unsupportedQuestion")) : Object.keys(fields).map(function (key) {
      var field = fields[key];
      var title = String(field.title || key) + (required.indexOf(key) >= 0 ? " *" : "");
      var value = answers[key];
      var input;
      if (field.type === "boolean") {
        input = h(ui.Checkbox, { label: title, checked: value === true, disabled: props.busy,
          onChange: function (checked) { setValue(key, checked); } });
      } else if (Array.isArray(field.enum)) {
        input = h(ui.SelectField, { value: value == null ? "" : String(value), disabled: props.busy,
          onChange: function (e) { setValue(key, field.enum.find(function (v) { return String(v) === e.target.value; })); } },
          h("option", { value: "", disabled: true }, t("acp.chooseAnswer")),
          field.enum.map(function (v, index) { return h("option", { key: String(v), value: String(v), title: field.enumDescriptions && field.enumDescriptions[index] || "" }, field.enumNames && field.enumNames[index] || String(v)); }));
      } else if (field.type === "array") {
        input = h("span", { className: "ra-acp-question-options" }, field.items.enum.map(function (choice, index) {
          return h(ui.Checkbox, { key: String(choice), disabled: props.busy,
            checked: Array.isArray(value) && value.indexOf(choice) >= 0,
            onChange: function (checked) { var list = Array.isArray(value) ? value.filter(function (v) { return v !== choice; }) : [];
              if (checked) list.push(choice); setValue(key, list); },
            label: h(React.Fragment, null, h("span", null, field.items.enumNames && field.items.enumNames[index] || String(choice)),
              field.items.enumDescriptions && field.items.enumDescriptions[index] ? h("small", null, field.items.enumDescriptions[index]) : null)
          });
        }));
      } else {
        input = h(UiInput, { value: value == null ? "" : String(value), disabled: props.busy,
          type: field.type === "number" || field.type === "integer" ? "number" : field.format === "password" ? "password" : "text",
          onChange: function (e) { var raw = e.target.value;
            setValue(key, field.type === "number" || field.type === "integer" ? (raw === "" ? undefined : Number(raw)) : raw); }
        });
      }
      return h(field.type === 'boolean' || field.type === 'array' ? 'div' : 'label',
        { key: key, className: "ra-acp-question-field", role: field.type === 'array' ? 'group' : undefined,
          'aria-label': field.type === 'array' ? title : undefined }, field.type === 'boolean' ? null : h("span", null, title),
        field.description ? h("span", { className: "ra-acp-role" }, String(field.description)) : null, input);
    }),
    h("div", { className: "ra-acp-perm-opts" },
      h(UiButton, { variant: "primary", size: "sm", disabled: props.busy || missing || unsupported,
        onClick: function () { props.onAnswer(request, { action: "accept", content: answers }); } }, t("acp.answerQuestion")),
      h(UiButton, { variant: "outline", size: "sm", disabled: props.busy,
        onClick: function () { props.onAnswer(request, { action: "decline" }); } }, t("acp.declineQuestion")))
  );
}

// An ACP elicitation whose every field is a choice (oneOf/enum, or an array of string choices) or the paired custom
// text field goes to the native question card (question-model.js says which shapes qualify). Everything else keeps
// the generic form above.
export function AcpElicitationCard(props) {
  const flow = React.useMemo(() => questionFlowModel(props.request), [props.request]);
  return flow ? h(NativeQuestionCard, {...props, flow}) : h(AcpElicitationForm, props);
}

// COPY: DSH 0.3.0-rc.1 dsh-client-ui-approval/src/client/ApprovalCard.tsx:44-106 (MIT): the strip that says the request waits, the
// body — one group, a headline and a detail — the remember box when a decision can persist, the action row with the refusal before
// the grant, and Enter / Escape for allow / refuse while the focus is inside the card. The sheet is approval-card.css
// (ApprovalPanel.module.css).
// ADAPT: an ACP request carries the options the Agent itself offered, not the app's fixed once / always pair. Its allow and reject
// options are shown under the app's own words (拒绝 / 允许 / 允许一次) and its remember box appears only when it offers a persistent
// option. A click on the only available grant or refusal sends that option; a key alone uses a once option and never persists.
const ALLOW_ONCE = "allow_once", REJECT_ONCE = "reject_once";
// The command the Agent's call names, read as the tool row reads it — unless it is what the headline already says (an adapter often
// makes the command the title too).
function approvalCommand(tool, headline) {
  const raw = tool.rawInput;
  const input = acpMcpToolArguments(raw) || raw;
  const command = input && typeof input === "object" && !Array.isArray(input) && !input.truncated && typeof input.command === "string" ? input.command : "";
  return command && command !== headline ? command : "";
}
export function AcpPermissionCard(props) {
  const t = props.t;
  const permission = props.permission || {};
  const tool = permission.tool || {};
  const options = Array.isArray(permission.options) ? permission.options : [];
  const busy = !!props.busy;
  // The answer is on its way: the strip's dot turns (ApprovalCard.tsx:66, `answered`) and nothing can be answered twice.
  const answered = !!props.pending;
  const [remembered, setRemembered] = React.useState(false);
  React.useEffect(() => { setRemembered(false); }, [permission.requestId]);
  const title = String(tool.title || ""), toolName = String(tool.name || "");
  // ApprovalPanel.tsx:14: the headline is the reason the requester gave, or the app's own sentence naming the tool.
  const headline = permission.hostTool
    ? t("acp.hostToolApproval", { toolName: title || toolName || ("dsh: " + permission.hostTool) })
    : title || t("acp.permissionEscalation", { toolName: toolName || t("acp.tool") });
  const command = approvalCommand(tool, headline);
  const locations = Array.isArray(tool.locations) ? tool.locations : [];
  // A request that names no location but whose call's input names a path
  // shows that path, read the same way the tool row above reads it.
  const inputPath = locations.length ? "" : toolInputPath(tool);
  const paths = locations.map((loc, i) => h("span", { key: JSON.stringify([loc.path, loc.line, i]), className: "ra-acp-loc" },
    String(loc.path || "") + (loc.line == null ? "" : ":" + loc.line)));
  if (inputPath) paths.push(h("span", { key: "input-path", className: "ra-acp-loc" }, inputPath));
  // ApprovalCard.tsx:55: Enter allows, Escape refuses; the remember box is the deliberate way to make the decision persist.
  const allowOnce = options.find(option => option.kind === ALLOW_ONCE);
  const allowAlways = options.find(option => option.kind === "allow_always");
  const rejectOnce = options.find(option => option.kind === REJECT_ONCE);
  const rejectAlways = options.find(option => option.kind === "reject_always");
  const known = [allowOnce, allowAlways, rejectOnce, rejectAlways].filter(Boolean);
  const others = options.filter(option => !known.includes(option));
  const remember = !!(allowAlways || rejectAlways);
  const allowOption = remembered ? (allowAlways || allowOnce) : (allowOnce || allowAlways);
  const rejectOption = remembered ? (rejectAlways || rejectOnce) : (rejectOnce || rejectAlways);
  // A key alone never makes a decision that would persist (ApprovalCard.tsx:55): unlike a click, Enter and Escape only use the
  // once option unless the remember box is checked.
  const allowKeyOption = remembered ? (allowAlways || allowOnce) : allowOnce;
  const rejectKeyOption = remembered ? (rejectAlways || rejectOnce) : rejectOnce;
  const answer = optionId => { if (!busy) props.onAnswer(permission, String(optionId || "")); };
  const dismiss = () => { if (!busy) props.onDismiss(permission); };
  const allow = () => { if (allowOption) answer(allowOption.optionId); };
  const reject = () => { if (rejectOption) answer(rejectOption.optionId); else dismiss(); };
  const allowKey = () => { if (allowKeyOption) answer(allowKeyOption.optionId); };
  const rejectKey = () => { if (rejectKeyOption) answer(rejectKeyOption.optionId); else dismiss(); };
  const composing = React.useRef(false);
  const compositionEnded = React.useRef(false);
  const keydown = event => {
    const element = event.target;
    const within = selector => element && typeof element.closest === "function" ? element.closest(selector) !== null : false;
    if (event.defaultPrevented || !event.currentTarget.contains(document.activeElement) || within('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) return;
    // A button is pressed by its own Enter.
    if (event.key === "Enter" && within('button, a[href], [role="button"]')) return;
    if (event.key !== "Enter" && event.key !== "Escape") return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    // A key repeated, or one an input method is still composing with, is not an answer; 229 covers engines without isComposing.
    if (event.repeat || composing.current || compositionEnded.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") allowKey();
    else rejectKey();
  };
  return h("div", { className: "rssh-approval", "data-approval-key": permission.requestId || undefined, "aria-busy": answered,
    onKeyDown: keydown,
    onKeyUpCapture: () => { compositionEnded.current = false; },
    onCompositionStartCapture: () => { composing.current = true; },
    onCompositionEndCapture: () => { composing.current = false; compositionEnded.current = true; } },
    h("div", { className: "rssh-approval-card" },
      h("div", { className: "rssh-approval-strip" }, h(ui.StateDot, { state: answered ? "ongoing" : "warning" }), t("acp.approvalWaiting")),
      h("div", { className: "rssh-approval-body", "data-approval-scroll": "", tabIndex: 0, role: "group", "aria-label": t("acp.approvalDetail") },
        h("div", { className: "rssh-approval-headline" }, headline),
        paths.length || command ? h("div", { className: "rssh-approval-detail" },
          paths.length ? h("div", { className: "ra-acp-locations" }, paths) : null,
          command ? h("div", { className: "rssh-approval-command" }, command) : null) : null),
      h("div", { className: "rssh-approval-actionRow" },
        remember ? h(ui.Checkbox, { className: "rssh-approval-remember", checked: remembered, disabled: busy || answered,
          label: t("acp.rememberChoice"), onChange: setRemembered }) : null,
        h("div", { className: "rssh-approval-actions" },
          others.map(option => h(UiButton, { key: option.optionId, "data-option-kind": option.kind || undefined,
            variant: option.kind === ALLOW_ONCE ? "primary" : "outline", disabled: busy,
            onClick: () => answer(option.optionId) }, String(option.name || option.optionId || ""))),
          known.length ? h(UiButton, { variant: "outline", className: "rssh-approval-reject", disabled: busy, onClick: reject }, t("acp.reject")) : null,
          known.length && allowOption ? h(UiButton, { variant: "primary", disabled: busy, onClick: allow }, remember ? t("acp.allow") : t("acp.allowOnce")) : null,
          !known.length && !others.length ? h(UiButton, { variant: "outline", className: "rssh-approval-reject", disabled: busy, onClick: dismiss }, t("acp.reject")) : null))));
}
