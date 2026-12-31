import React from 'react';
import {h,ui,NativeIcon} from './shared.js';
import {Guard} from './guard.js';
import {acpBuildChildMap,acpItemId,acpRootReply} from './presentation.js';
import {transcriptEntries,transcriptScope,transcriptPolicy,processGroupPresentation,responseHidden,completedResponseFinals} from './transcript-model.js';
import {ownedDisclosure as Disclosure,FlowIcon,requestReadingIntent,RunningText} from './disclosure.js';
import {settledTurnSummaries,settledTurnPresentation,processFocusProtection,processRunOpen,turnEndBadge} from './turn-summary-model.js';
import {NativeTurnSummary} from './turn-summary-view.js';
import {AcpQuestionAnswerBubble} from './question-answer.js';
import {AcpToolCard,AcpSubagentCard,AcpPlanCard,AcpPlanStack,AcpStateCard,AcpSessionMessageCard,AcpTerminalEventCard,AcpNativeEventCard,AcpCompactionCard,AcpNoticeCard,AcpSourceFallback,AcpInteractionReceipt} from './cards.js';
import {syncPlanPreviews} from './plan-preview.js';
import {AcpThought} from './thought.js';
import {thoughtIsStreaming} from './thought-model.js';
import {historyAnchorAttributes} from './history-anchor.js';
import {SentAttachments} from './sent-attachments.js';
import {NativeUserMessage,NativeAssistantMessage,NativeMessageActions,NativeMessageCopy,NativeMessageUsage,NativeMessageTime} from './native-message-view.js';
import {SentReferences} from './session-reference.js';
import {turnMessageMeta,formatTurnTime} from './message-meta-model.js';
import {runningTailPresentation,formatTurnElapsed,subscribeRunningClock} from './running-tail-model.js';
import {MarkdownBody} from './native-body.js';
import {reportedToolPaths} from './path-mentions.js';
import {activeRootScope,responseCopyParts,processTreeSummary,processCategoryPresentation,processActivityCounts,processItemActivity,connectionPresentation} from './stream-view-model.js';
import {AcpTransportError} from './transport-error-view.js';
import {transportFailureKind} from './transport-error.js';
const PROCESS_ACTIVITY_ICONS={thinking:'thought',read:'read',readImage:'read',search:'search',write:'edit',edit:'edit',
  commands:'terminal',code:'code',webSearch:'search',webFetch:'read',subagents:'agent',plan:'plan',questions:'tool',tools:'tool',context:'native'};

export const messages={
  zh:{'flow.you':'你的消息','flow.agent':'Agent 回复','flow.copy':'复制','flow.copied':'已复制','flow.copyFailed':'复制失败，请选中文字手动复制。',
    'flow.copyCommand':'复制命令','flow.copyPart':'复制这段回复','flow.copyTurn':'复制本轮回复','flow.process':'执行过程','flow.processCount':'项记录','flow.stopped':'已停止','flow.interrupted':'已中断',
    'flow.processDone.thinking':'已完成分析','flow.processDone.read':'已读取文件','flow.processDone.readImage':'已读取图片','flow.processDone.write':'已写入文件','flow.processDone.search':'已搜索代码','flow.processDone.edit':'修改了文件','flow.processDone.commands':'执行了命令',
    'flow.processDone.code':'运行了代码','flow.processDone.webSearch':'已搜索网页','flow.processDone.webFetch':'已访问网页','flow.processDone.subagents':'已协调子智能体','flow.processDone.plan':'更新了计划','flow.processDone.questions':'向用户提出了问题','flow.processDone.tools':'已调用工具',
    'flow.stepProcess.thinking':'正在分析请求','flow.stepProcess.thinkingNext':'{title}，正在思考下一步',
    'flow.stepProcess.read':'正在读取文件','flow.stepProcess.readImage':'正在读取图片','flow.stepProcess.write':'正在写入文件','flow.stepProcess.search':'正在搜索代码','flow.stepProcess.edit':'正在编辑文件','flow.stepProcess.commands':'正在运行命令','flow.stepProcess.code':'正在运行代码','flow.stepProcess.webSearch':'正在搜索网页','flow.stepProcess.webFetch':'正在访问网页','flow.stepProcess.subagents':'正在协调子智能体','flow.stepProcess.plan':'正在更新计划','flow.stepProcess.questions':'等待你的操作','flow.stepProcess.tools':'正在调用工具',
    'flow.processJoinTwo':'{first}并{second}','flow.processComma':'，','flow.processSharedPrefix':'已','flow.processMore':'{title}等',
    'flow.toolRead':'读取','flow.toolReadImage':'读取图片','flow.toolEdit':'编辑','flow.toolWrite':'写入','flow.toolSearch':'搜索','flow.toolExecute':'运行命令','flow.toolFetch':'网页获取','flow.toolWebSearch':'网页搜索','flow.toolAskQuestion':'提问','flow.toolTodo':'更新任务清单','flow.toolSubagent':'创建子智能体','flow.toolSwitchMode':'切换模式','flow.toolDelete':'删除','flow.toolMove':'移动','flow.toolThink':'思考','flow.toolOther':'工具调用','flow.toolInput':'输入','flow.toolOutput':'输出',
    'flow.closedReadOnly':'远端会话已结束，历史记录为只读。',
    'flow.turnCompleted':'已完成','flow.turnTook':'已完成，用时 ','flow.turnFailed':'已失败','flow.durationGap':'','flow.turnProcessToggle':'展开或收起本轮执行过程',
    'flow.usage':'用量','flow.usageHint':'本轮 stop 时协议报告的 token 明细；缺失字段保持为空，不做估算。','flow.completedAt':'完成于',
    'flow.turnUsage':'本轮用量','flow.usageModel':'提供方 / 模型','flow.cacheHit':'缓存命中','flow.uncachedInput':'未缓存输入','flow.cacheRead':'缓存读取','flow.cacheWrite':'缓存写入','flow.outputTokens':'输出',
    'flow.ended':'已结束','flow.hadFailures':'含失败记录','flow.thinking':'思考中',
    'flow.connectionLostTitle':'与远端主机的连接已断开','flow.connectionLostDetail':'远端 Agent 已退出，当前会话记录已保留。请检查网络、VPN 或 Kerberos 连接后重试。',
    'flow.adapterFailedTitle':'远端 Agent 已退出','flow.adapterFailedDetail':'远端 Agent 进程已停止，当前会话记录已保留。重试将尝试重新连接。',
    'flow.viewDetails':'查看详情',
    'flow.agentTurn':'Agent 自行开始本轮','flow.agentTurnHint':'Agent 在没有人发送消息的情况下开始工作；唤醒它的原因没有上报。',
    'flow.turnEndedUnreported':'已结束，Agent 未报告结束原因','flow.turnSuperseded':'已结束，由新的消息接替',
    'flow.permissionRecorded':'权限确认已处理','flow.permissionAllowed':'已允许此操作','flow.permissionDenied':'已拒绝此操作','flow.questionRecorded':'提问已处理','flow.questionDeclined':'已跳过此问题','flow.permissionCancelled':'权限确认已取消','flow.questionCancelled':'提问已取消',
    'flow.runStatus':'运行状态','flow.turnElapsed':'本轮用时','flow.elapsedHint':'从本轮开始时计算，包含等待审批和等待回答的时间，不代表模型推理耗时。','flow.hour':'小时','flow.minute':'分','flow.second':'秒',
    'flow.latest':'回到最新消息','flow.replying':'正在生成回复',
    // The running line. DSH's own words for a waiting person (approval card, question row), for a running tool (`message.stepProcess.*`), for a compaction and a retried model request, and its sentence for an open Turn (`chat.deepDivingFor`).
    'flow.waitingApproval':'等待审批','flow.waitingAnswer':'等待回答','flow.deepDiving':'深度求索中','flow.deepDivingJoin':'，','flow.durationWord':'用时','flow.turnJoin':'，','flow.runningDots':' ···','flow.toolCount':'等 {count} 项',
    'flow.runningTool.execute':'正在运行命令','flow.runningTool.read':'正在读取文件','flow.runningTool.search':'正在搜索代码','flow.runningTool.edit':'正在编辑文件','flow.runningTool.fetch':'正在访问网页','flow.runningTool.other':'正在调用工具',
    'flow.compacting':'正在压缩…','flow.retrying':'正在重试模型请求',
    'flow.working':'等待 Agent 进展','flow.connecting':'正在连接','flow.connection':'正在恢复连接','flow.remoteConnecting':'正在建立会话连接','flow.remoteResuming':'正在恢复远端会话','flow.remoteReconnecting':'正在恢复会话连接','flow.syncConnecting':'正在连接会话消息流','flow.syncResuming':'正在续接会话消息流','flow.syncReconnecting':'正在恢复会话消息同步','flow.source':'来源未关联'},
  en:{'flow.you':'Your message','flow.agent':'Agent response','flow.copy':'Copy','flow.copied':'Copied','flow.copyFailed':'Copy failed. Select the text and copy manually.',
    'flow.copyCommand':'Copy command','flow.copyPart':'Copy this response','flow.copyTurn':'Copy turn responses','flow.process':'Activity','flow.processCount':'records','flow.stopped':'Stopped','flow.interrupted':'Interrupted',
    'flow.processDone.thinking':'Analysis completed','flow.processDone.read':'Read files','flow.processDone.readImage':'Read images','flow.processDone.write':'Wrote files','flow.processDone.search':'Searched code','flow.processDone.edit':'Edited files','flow.processDone.commands':'Ran commands',
    'flow.processDone.code':'Ran code','flow.processDone.webSearch':'Searched the web','flow.processDone.webFetch':'Visited web pages','flow.processDone.subagents':'Coordinated subagents','flow.processDone.plan':'Updated the plan','flow.processDone.questions':'Asked questions','flow.processDone.tools':'Called tools',
    'flow.stepProcess.thinking':'Analyzing the request','flow.stepProcess.thinkingNext':'{title}, thinking about the next step',
    'flow.stepProcess.read':'Reading files','flow.stepProcess.readImage':'Reading images','flow.stepProcess.write':'Writing files','flow.stepProcess.search':'Searching code','flow.stepProcess.edit':'Editing files','flow.stepProcess.commands':'Running commands','flow.stepProcess.code':'Running code','flow.stepProcess.webSearch':'Searching the web','flow.stepProcess.webFetch':'Visiting web pages','flow.stepProcess.subagents':'Coordinating subagents','flow.stepProcess.plan':'Updating the plan','flow.stepProcess.questions':'Waiting for your action','flow.stepProcess.tools':'Calling tools',
    'flow.processJoinTwo':'{first} and {second}','flow.processComma':', ','flow.processSharedPrefix':'','flow.processMore':'{title}, etc.',
    'flow.toolRead':'Read','flow.toolReadImage':'Read image','flow.toolEdit':'Edit','flow.toolWrite':'Write','flow.toolSearch':'Search','flow.toolExecute':'Run command','flow.toolFetch':'Fetch','flow.toolWebSearch':'Search','flow.toolAskQuestion':'Ask question','flow.toolTodo':'Update to-do list','flow.toolSubagent':'Create subagent','flow.toolSwitchMode':'Switch mode','flow.toolDelete':'Delete','flow.toolMove':'Move','flow.toolThink':'Reasoning','flow.toolOther':'Tool call','flow.toolInput':'Input','flow.toolOutput':'Output',
    'flow.closedReadOnly':'This remote session has ended. Its history is read-only.',
    'flow.turnCompleted':'Completed','flow.turnTook':'Completed in ','flow.turnFailed':'Failed','flow.durationGap':' ','flow.turnProcessToggle':'Expand or collapse this turn’s activity',
    'flow.usage':'Usage','flow.usageHint':'Token details reported by the protocol when this turn stopped; missing fields stay empty rather than being estimated.','flow.completedAt':'Completed at',
    'flow.turnUsage':'Turn usage','flow.usageModel':'Provider / model','flow.cacheHit':'Cache hit','flow.uncachedInput':'Uncached input','flow.cacheRead':'Cache read','flow.cacheWrite':'Cache write','flow.outputTokens':'Output',
    'flow.ended':'Ended','flow.hadFailures':'Includes failed steps','flow.thinking':'Thinking',
    'flow.connectionLostTitle':'Connection to the remote host was lost','flow.connectionLostDetail':'The remote Agent exited, and this conversation is preserved. Check your network, VPN, or Kerberos connection, then retry.',
    'flow.adapterFailedTitle':'The remote Agent exited','flow.adapterFailedDetail':'The remote Agent process stopped, and this conversation is preserved. Retry to reconnect.',
    'flow.viewDetails':'View details',
    'flow.agentTurn':'The Agent began this turn on its own','flow.agentTurnHint':'The Agent started working with no message sent. What woke it was not reported.',
    'flow.turnEndedUnreported':'Ended; the Agent reported no reason','flow.turnSuperseded':'Ended; a new message took over',
    'flow.permissionRecorded':'Permission request handled','flow.permissionAllowed':'Operation allowed','flow.permissionDenied':'Operation denied','flow.questionRecorded':'Question handled','flow.questionDeclined':'Question skipped','flow.permissionCancelled':'Permission request cancelled','flow.questionCancelled':'Question cancelled',
    'flow.runStatus':'Run status','flow.turnElapsed':'turn elapsed','flow.elapsedHint':'Time since this turn started, including time spent waiting for approval or an answer; not model reasoning time.','flow.hour':'h','flow.minute':'m','flow.second':'s',
    'flow.latest':'Jump to latest','flow.replying':'Generating a response',
    'flow.waitingApproval':'Waiting for approval','flow.waitingAnswer':'Waiting for an answer','flow.deepDiving':'Deep diving','flow.deepDivingJoin':' ','flow.durationWord':'for','flow.turnJoin':', ','flow.runningDots':' ···','flow.toolCount':', {count} in progress',
    'flow.runningTool.execute':'Running commands','flow.runningTool.read':'Reading files','flow.runningTool.search':'Searching code','flow.runningTool.edit':'Editing files','flow.runningTool.fetch':'Visiting web pages','flow.runningTool.other':'Calling tools',
    'flow.compacting':'Compacting context…','flow.retrying':'Retrying model request',
    'flow.working':'Waiting for Agent progress','flow.connecting':'Connecting','flow.connection':'Reconnecting','flow.remoteConnecting':'Opening session connection','flow.remoteResuming':'Restoring remote session','flow.remoteReconnecting':'Restoring session connection','flow.syncConnecting':'Connecting to session message stream','flow.syncResuming':'Reattaching session message stream','flow.syncReconnecting':'Restoring session message sync','flow.source':'Unlinked source'},
};

// COPY/ADAPT: DSH 0.2.2-rc.5 ui-chat TurnTriggerNodeView.tsx — the row that says what began a Turn nobody
// asked for, drawn above the Turn's summary. There the row is a control that opens onto the notification that
// woke the Turn, and an unknown source is titled as a request to execute; here the Agent reported nothing about
// what woke it, so the row is no control and says only what the Host recorded: that the Agent began the Turn by
// itself, in the app's own words for a row without a body. The time is the Turn's own start as the Host stamped
// it; none is drawn without it.
function AgentTurnStart({turn,t}) {
  const time=formatTurnTime(turn.startedAt);
  return h('div',{className:'rssh-agent-turn-start','data-flow-kind':'agent-turn',role:'note','aria-label':t('flow.agentTurn'),title:t('flow.agentTurnHint')},
    h(NativeIcon,{name:'source',size:14,className:'rssh-agent-turn-icon','aria-hidden':true}),
    h('span',{className:'rssh-agent-turn-title'},t('flow.agentTurn')),
    time?h('time',{className:'rssh-agent-turn-time',dateTime:new Date(turn.startedAt).toISOString()},time):null);
}
function useTranscriptEntries(items,turns,finalResponses) {
  const previous=React.useRef([]);
  const entries=React.useMemo(()=>transcriptEntries(items,{turns,previousEntries:previous.current,finalResponses}),[items,turns,finalResponses]);
  // Commit retained run identities only after a successful render. An aborted
  // concurrent render must not become the identity source for the next page.
  React.useLayoutEffect(()=>{previous.current=entries;},[entries]);
  return entries;
}

function NestedTranscriptEntries({children,turns,ancestors,renderEntry,finalResponses}) {
  const entries=useTranscriptEntries(children,turns,finalResponses);
  return h('div',{className:'rssh-flow-children'},entries.map(entry=>renderEntry(entry,ancestors)));
}

// Native useSearchableHidden adaptation: preserve a stable subtree for browser
// find, and never hide the element that currently owns keyboard focus.
function SearchableHidden({hidden,onReveal,...props}) {
  const ref=React.useRef(null),revealRef=React.useRef(onReveal);revealRef.current=onReveal;
  const reveal=React.useCallback(()=>revealRef.current(),[]);
  React.useLayoutEffect(()=>{
    const element=ref.current;if(!element)return;
    if(hidden&&element.contains(element.ownerDocument.activeElement)){reveal();return;}
    if(hidden)element.setAttribute('hidden','until-found');else element.removeAttribute('hidden');
  },[hidden,reveal]);
  React.useEffect(()=>{
    const element=ref.current;if(!element)return;
    element.addEventListener('beforematch',reveal);
    return ()=>element.removeEventListener('beforematch',reveal);
  },[reveal]);
  return h('div',{...props,ref});
}

function TranscriptView({items,running,turns={},preferences,t,labels,openFile,guardItems=false,renderFactorySlot,rootSessionId,attachmentContext}) {
  const [manual,setManual]=React.useState({});
  const [turnOpen,setTurnOpen]=React.useState({});
  const focusedProcess=React.useRef(null),turnRegionPrefix=React.useId();
  const policy=transcriptPolicy(preferences,'standard');
  const built=React.useMemo(()=>acpBuildChildMap(items),[items]);
  const top=React.useMemo(()=>items.filter(item=>!built.parents[acpItemId(item)]||acpRootReply(item)),[items,built]);
  const finalResponses=React.useMemo(()=>completedResponseFinals(items,turns),[items,turns]);
  const copyableResponses=React.useMemo(()=>new Set([...finalResponses.values()].map(item=>item.key)),[finalResponses]);
  // The paths the conversation reported — each a path a tool named in a structured location — are the only spans of code in the text
  // of a reply that are ways to a file (src/client/path-mentions.js): never a path that merely ends like one, nor one in a guessed folder.
  const reported=React.useMemo(()=>reportedToolPaths(items),[items]);
  const entries=useTranscriptEntries(top,turns,finalResponses);
  React.useEffect(()=>{syncPlanPreviews(items);},[items]);
  const latestUser=entries.findLast(entry=>entry.item?.type==='user')?.item;
  // The reply that closes the last Turn, when the transcript ends with it: under it the row of actions is always in reach, as the app's is
  // (TurnTailNodeView.tsx:36-42,62 `endsWithResponse`); under every earlier reply the row waits for hover or focus.
  const lastEntry=entries.at(-1);
  const latestReply=lastEntry?.kind==='item'&&lastEntry.item?.type==='assistant'&&copyableResponses.has(lastEntry.item.key)?lastEntry.item.key:null;
  const turnSummaries=settledTurnSummaries(entries,turns,rootSessionId);
  const focused=focusedProcess.current;
  const focusProtection=processFocusProtection(entries,policy,manual,focused);
  const readingManual=focusProtection?{...manual,[focusProtection.key]:{open:true,readingFlat:true}}:manual;
  const turnPresentations=new Map([...turnSummaries].map(([scope,summary])=>[scope,
    settledTurnPresentation(summary,entries,policy,readingManual,turnOpen[scope],focused?.scope===scope)]));
  const foldedScopes=new Set([...turnPresentations].filter(([,value])=>value.collapsible&&!value.open).map(([scope])=>scope));
  // The Session panel asks for one sub-agent's card; open the turn and process group that hold it, reveal its own
  // body, and bring it into view. A card that is not in the loaded transcript (history not paged in, or nested under a
  // closed card) is left alone: nothing is invented to stand for it.
  React.useEffect(() => {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    const revealIdentity = item => String(item?.identity || item?.subagent?.taskId || item?.subagent?.toolUseId || item?.subagent?.agentId || item?.subagent?.sessionId || item?._key || '');
    const onReveal = event => {
      const identity = String(event?.detail?.identity || '');
      if (!identity) return;
      const target = items.find(item => item?.type === 'subagent' && revealIdentity(item) === identity);
      if (!target) return;
      const holder = entries.find(entry => (entry.kind === 'process' && entry.items.includes(target)) || entry.item === target);
      if (holder?.kind === 'process') setManual(previous => ({ ...previous, [holder.key]: { open: true, readingFlat: true } }));
      if (holder?.scope) setTurnOpen(previous => ({ ...previous, [holder.scope]: true }));
      const reveal = () => {
        const card = [...document.querySelectorAll('[data-rssh-subagent]')].find(node => node.getAttribute('data-rssh-subagent') === identity);
        if (!card) return;
        const toggle = card.querySelector('.rssh-flow-toggle');
        if (toggle && toggle.getAttribute('aria-expanded') === 'false') toggle.click();
        if (typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'center' });
        requestReadingIntent(toggle || card);
      };
      setTimeout(reveal, 0);
    };
    document.addEventListener('rssh:reveal-subagent', onReveal);
    return () => document.removeEventListener('rssh:reveal-subagent', onReveal);
  }, [items, entries]);
  // Completion must not hide a focused or explicitly-read process. Freeze that
  // protection before paint; merely leaving focus later is not a collapse action.
  React.useLayoutEffect(()=>{
    if(focusProtection){
      setManual(previous=>previous[focusProtection.key]?.open&&previous[focusProtection.key]?.readingFlat?previous:
        {...previous,[focusProtection.key]:{open:true,readingFlat:true}});
      if(focusedProcess.current===focused)focusedProcess.current={...focused,wasFlat:false};
    }
    const pins=[...turnPresentations].filter(([,value])=>value.pin).map(([scope])=>scope);
    if(pins.length)setTurnOpen(previous=>{
      const missing=pins.filter(scope=>typeof previous[scope]!=='boolean');
      return missing.length?{...previous,...Object.fromEntries(missing.map(scope=>[scope,true]))}:previous;
    });
  },[turnPresentations,focusProtection,focused]);
  const revealTurn=React.useCallback(scope=>setTurnOpen(previous=>({...previous,[scope]:true})),[]);
  const processRegionId=key=>`${turnRegionPrefix}-${encodeURIComponent(key)}`;
  function renderTurnSummary(entry) {
    const summary=turnSummaries.get(entry.scope);
    if(!summary||summary.ownerKey!==entry.key)return null;
    const presentation=turnPresentations.get(entry.scope);
    // The row says how the Turn ended and how long it took, as the app's does (TurnProcessNodeView.tsx); what the Turn did is the
    // step group's own heading to say and a failed step is its own red row to show, so neither an activity title nor a count of
    // failed steps is repeated here.
    return h(NativeTurnSummary,{key:`turn-summary:${entry.scope}`,summary,t,...presentation,
      controls:summary.processKeys.map(processRegionId).join(' '),
      onToggle:event=>{
        // Explicit focus also covers browsers that do not focus on pointer click.
        event.currentTarget.focus({preventScroll:true});
        requestReadingIntent(event.currentTarget);
        setTurnOpen(previous=>({...previous,[entry.scope]:!presentation.open}));
      }});
  }
  const activeScope=running?activeRootScope(turns,rootSessionId):null;
  // A reply, a new input or another process run ends a group before its Turn ends; only the tail
  // process run of the active Turn is still live, as the app's group data is closed at those boundaries.
  const liveGroupKey=(()=>{if(!activeScope)return null;const last=entries.at(-1);return last?.kind==='process'&&last.scope===activeScope&&!last.settled?last.key:null;})();
  const copyLabels={copy:t('flow.copy'),copied:t('flow.copied'),copyFailed:t('flow.copyFailed')};
  // Child conversations reuse the same filtering, message roles and copy rules.
  // The parent already supplies a disclosure; do not add another process shell.
  function renderNested(children,ancestors) {
    return h(NestedTranscriptEntries,{children:children.filter(item=>!acpRootReply(item)),turns,ancestors,finalResponses,renderEntry(entry,ancestors){
      if(entry.kind==='plans')return h(AcpPlanStack,{key:entry.key,plans:entry.items,t,labels,turns,running,childMap:built.map,fallbacks:built.fallbacks,renderNested});
      return entry.kind==='process'?h('div',{key:entry.key,className:'rssh-process-rows'},entry.items.map(item=>render(item,entry.responses.get(item.key),ancestors))):render(entry.item,entry,ancestors);
    }});
  }
  // In the conversation page, one item that cannot be drawn is left out and the conversation around it stays. The
  // side chat keeps its own: a view that fails is said in place of the conversation there, and can be tried again.
  function render(item,entry={},ancestors=[]) {
    const element=drawItem(item,entry,ancestors);
    return guardItems&&element&&element.key!==undefined&&element.key!==null?h(Guard,{key:element.key},element):element;
  }
  function drawItem(item,entry={},ancestors=[]) {
    const id=acpItemId(item),fallback=built.fallbacks[id];
    const common={key:item.key||id,item,t,labels,childMap:built.map,fallbacks:built.fallbacks,sourceFallback:fallback,
      onOpenOutput:openFile,ancestors,running,turns,showProcessSummary:policy.showProcessSummary,transcriptItems:items,renderFactorySlot,renderNested};
    switch(item.type){
      case 'user': return h(NativeUserMessage,{key:item.key||id,label:t('flow.you'),
        text:String(item.text||'').trim()?item.text:'',latest:item===latestUser,pending:item.delivery==='queued',
        references:h(SentReferences,{value:item.references,t}),
        attachments:Array.isArray(item.attachments)&&item.attachments.length?h(SentAttachments,{item,t,
          context:!ancestors.length&&(!item.rootSessionId||item.rootSessionId===item.sessionId)?attachmentContext:null,
          phase:JSON.stringify([item.delivery,turns[transcriptScope(item)]?.startSeq,turns[transcriptScope(item)]?.endSeq,turns[transcriptScope(item)]?.status])}):null,
        delivery:['queued','cancelled'].includes(item.delivery)?t(item.delivery==='queued'?'acp.steerQueued':'acp.inputCancelled'):null,
        // The line under a queued message says what became of it; that the adapter cannot inject is the line's hover text.
        deliveryHint:item.delivery==='queued'?t('acp.steerQueuedHint'):undefined,
        actions:String(item.text||'').trim()?h(NativeMessageActions,{clock:'start'},h(NativeMessageCopy,{text:item.text,labels:copyLabels})):null,
        source:fallback?h(AcpSourceFallback,{item,fallback,t}):null});
      case 'assistant': {
        const turn=entry.turn||turns[transcriptScope(item)];
        const streaming=running&&transcriptScope(item)===activeScope&&entry.responseTail===true&&(!turn||turn.status==='running');
        const copy=responseCopyParts(item,entry);
        const meta=turnMessageMeta(turn||{});
        const imageRequest=!ancestors.length&&item.sessionId===rootSessionId&&attachmentContext?{
          id:attachmentContext.id,dshSessionId:attachmentContext.dshSessionId,
          turnId:item.turnId,generation:item.generation,fromSeq:item.seq,throughSeq:item.lastSeq||item.seq,
          sourceSessionId:item.sessionId}:null;
        return h(NativeAssistantMessage,{key:item.key||id,label:t('flow.agent'),streaming,latest:item.key===latestReply,
          source:fallback?h(AcpSourceFallback,{item,fallback,t}):null,
          // The text of the reply and its code blocks: the app's own Markdown where the running DSH gives it, the plugin's own
          // renderer otherwise (native-body.js). While the reply streams it is drawn as streaming, and the paths the conversation
          // reported are the only spans of code that are ways to a file.
          body:h(MarkdownBody,{text:item.text,labels:labels.markdown,streaming,imageRequest,reported,openFile,t}),
          actions:copyableResponses.has(item.key)?h(NativeMessageActions,{clock:'end'},
            h(NativeMessageCopy,{text:copy.part,labels:{...copyLabels,copy:t('flow.copyPart')}}),
            h(NativeMessageUsage,{tokens:meta.tokens,usage:meta.usage,label:t('flow.usage'),title:t('flow.turnUsage'),hint:t('flow.usageHint'),
              labels:{model:t('flow.usageModel'),cacheHit:t('flow.cacheHit'),input:t('flow.uncachedInput'),cacheRead:t('flow.cacheRead'),cacheWrite:t('flow.cacheWrite'),output:t('flow.outputTokens')}}),
            h(NativeMessageTime,{time:meta.time,dateTime:meta.dateTime,label:t('flow.completedAt')})):null,
          interrupted:entry.responseTail&&(turn?.status==='cancelled'||turn?.status==='interrupted')?turnEndBadge(turn,t):null});
      }
      case 'thought': return h(React.Fragment,{key:item.key},fallback?h(AcpSourceFallback,{item,fallback,t}):null,
        h(AcpThought,{...common,showPreview:policy.showSettledReasoning,running:thoughtIsStreaming(item,items,running)}));
      // The proof an image-open request needs: the session-level identity plus
      // the position of the tool_call that OPENED this call (not the last
      // update's, which is what `tool.seq` holds) in its own generation. Root
      // Session only, as for output images — a nested agent's reads stay
      // closed. Only a read can prove anything, and no opening is no proof.
      case 'tool': return h(AcpToolCard,{...common,tool:item.tool,toolProof:
        attachmentContext&&item.tool?.kind==='read'&&!ancestors.length&&(!item.rootSessionId||item.rootSessionId===item.sessionId)&&item.callSeq&&item.callGeneration?{
          id:attachmentContext.id,dshSessionId:attachmentContext.dshSessionId,
          generation:item.callGeneration,seq:item.callSeq,toolCallId:item.tool.toolCallId,sourceSessionId:item.tool.sessionId}:null});
      case 'subagent': return h(AcpSubagentCard,{...common,subagent:item.subagent,_key:item._key});
      case 'plan': return h(AcpPlanCard,{...common,...item});
      case 'state': return h(AcpStateCard,common);
      case 'session_message': return h(AcpSessionMessageCard,common);
      case 'terminal_event': return h(AcpTerminalEventCard,common);
      case 'native_event': return h(AcpNativeEventCard,common);
      case 'compaction': return h(AcpCompactionCard,common);
      case 'notice': return h(AcpNoticeCard,common);
      case 'interaction_receipt': return h(AcpInteractionReceipt,common);
      // A question answered while the conversation is on screen: the answer, in the user's own bubble, where the receipt of it stands (question-answer.js).
      case 'question_answer': return h(AcpQuestionAnswerBubble,{key:item.key||id,item,t});
      default: return item.type==='error'&&transportFailureKind(item.text) ? h(AcpTransportError,{key:item.key||id,item,t}) : h('div',{key:item.key,className:item.type==='error'?'ra-acp-error':'ra-acp-system',role:item.type==='error'?'alert':undefined},
        fallback?h(AcpSourceFallback,{item,fallback,t}):null,
        item.type==='system'&&item.stopReason==='cancelled'?t('flow.stopped'):item.text);
    }
  }
  // The row that says the Agent began a Turn stands first in that Turn, above its summary, and is drawn once: before
  // the Turn's first entry. It shares the slot above the Turn's content, so a Turn the person began is laid out
  // exactly as before.
  const agentTurnLeads=new Set(),seenScopes=new Set();
  for(const entry of entries){
    if(seenScopes.has(entry.scope))continue;
    seenScopes.add(entry.scope);
    if(turns[entry.scope]?.initiator==='agent')agentTurnLeads.add(entry.key);
  }
  return entries.map(entry=>{
    if(entry.kind==='plans')return h('div',{key:entry.key,className:'rssh-transcript-item rssh-plan-item','data-transcript-anchor':entry.key,...historyAnchorAttributes(entry),'data-flow-kind':'plans'},
      h(AcpPlanStack,{plans:entry.items,t,labels,turns,running,childMap:built.map,fallbacks:built.fallbacks,renderNested}));
    const turnSummary=renderTurnSummary(entry),turnData=turnSummaries.get(entry.scope);
    const agentTurnStart=agentTurnLeads.has(entry.key)?h(AgentTurnStart,{key:'agent-turn-start',turn:turns[entry.scope],t}):null;
    const lead=summary=>agentTurnStart?h(React.Fragment,null,agentTurnStart,summary):summary;
    if(entry.kind!=='process'){
      const hidden=responseHidden(entry,policy,foldedScopes),onReveal=()=>revealTurn(entry.scope);
      const content=turnSummary?h(SearchableHidden,{key:'response-content',className:'rssh-folded-response',hidden,onReveal},render(entry.item,entry)):render(entry.item,entry);
      return h(SearchableHidden,{key:entry.key,className:'rssh-transcript-item','data-transcript-anchor':entry.key,...historyAnchorAttributes(entry),'data-flow-kind':entry.item.type,
        hidden:hidden&&!turnSummary,onReveal},
        lead(turnData?.afterOwner?null:turnSummary),content,turnData?.afterOwner?turnSummary:null);
    }
    const facts=processTreeSummary(entry,built.map);
    const current=facts.runningItem;
    const groupLive=entry.key===liveGroupKey;
    const live=!!(groupLive&&current&&(current.type!=='thought'||thoughtIsStreaming(current,items,running)));
    const activity=processCategoryPresentation(entry,t,built.map);
    // While the group's Turn runs, its heading follows the app's live wording: an active tool names
    // its activity, otherwise the completed work is followed by the app's thinking-next phrase.
    const activeKind=groupLive&&current&&current.type!=='thought'&&current.type!=='compaction'?processItemActivity(current)||'tools':null;
    const activityCounts=processActivityCounts(entry,built.map);
    const nextTitle=activityCounts.length&&activityCounts[0].kind!=='context'?t('flow.stepProcess.thinkingNext',{title:activity.title}):t('flow.stepProcess.thinking');
    const title=policy.showProcessSummary?(groupLive?(activeKind?t(`flow.stepProcess.${activeKind}`):nextTitle):activity.title):t('flow.process');
    const summary=!live&&facts.failedCount?`${t('flow.hadFailures')} ${facts.failedCount}`:'';
    const iconActivity=live?(current?.type==='thought'?'thinking':processItemActivity(current)||activity.activity):activity.activity;
    // As in the app, a group neither opens nor folds by itself while its Turn runs: the heading above follows the
    // live step, and only the person's own choice (readingManual) opens or closes the body. Detailed and verbose
    // keep their flat policy.
    const presentation=processGroupPresentation(entry,policy,readingManual[entry.key]);
    // Keep this same parent type throughout streaming and completion. Explicit
    // reading pins the group open, so finishing never removes the focused child.
    const turnPresentation=turnData?turnPresentations.get(entry.scope):null;
    const coordinated=turnPresentation?.collapsible===true;
    const turnHidden=!!turnPresentation&&!turnPresentation.open;
    return h('div',{key:entry.key,className:'rssh-process-group',hidden:turnHidden&&!turnSummary,'data-transcript-anchor':entry.key,...historyAnchorAttributes(entry),'data-flow-kind':'process'},
      lead(turnSummary),
      h('div',{key:'process-part',id:processRegionId(entry.key),className:'rssh-turn-process-part',hidden:turnHidden,
        onFocusCapture:()=>{focusedProcess.current={scope:entry.scope,key:entry.key,wasFlat:presentation.flat};},
        onBlurCapture:event=>{if(!event.currentTarget.contains(event.relatedTarget)&&focusedProcess.current?.key===entry.key)focusedProcess.current=null;}},
      h(Disclosure,{className:'rssh-process-disclosure',title,summary,
        icon:h(FlowIcon,{kind:policy.showProcessSummary?PROCESS_ACTIVITY_ICONS[iconActivity]||'tool':'process'}),...presentation,
        // An uninterrupted Turn that completed has one summary control. A Turn with
        // interleaved steering, or one that did not complete, keeps an independent
        // disclosure for each of its process runs.
        hideTrigger:coordinated,open:coordinated?turnPresentation.open:processRunOpen(turnData,turnOpen[entry.scope],readingManual[entry.key],presentation.open),
        onOpenChange:open=>setManual(previous=>({...previous,[entry.key]:{open}})),
        onRead:()=>setManual(previous=>{
          const saved=previous[entry.key],readingFlat=!!(saved?.readingFlat||presentation.flat);
          return saved?.open&&saved.readingFlat===readingFlat?previous:{...previous,[entry.key]:{open:true,readingFlat}};
        }),
        scrollRunning:groupLive,
        running:groupLive,status:entry.settled&&entry.interrupted?t('flow.interrupted'):undefined,
        // While the group's Turn runs, its live heading keeps shimmering, as the app's does; no state word is added.
        shimmer:groupLive,
        children:()=>entry.items.map(item=>render(item,entry.responses.get(item.key)))})));
  });
}

function sameTranscript(previous,next) {
  return previous.items===next.items&&previous.running===next.running&&previous.turns===next.turns&&
    previous.preferences===next.preferences&&previous.t===next.t&&previous.labels===next.labels&&
    previous.openFile===next.openFile&&previous.renderFactorySlot===next.renderFactorySlot&&
    previous.rootSessionId===next.rootSessionId&&previous.attachmentContext?.id===next.attachmentContext?.id&&
    previous.attachmentContext?.dshSessionId===next.attachmentContext?.dshSessionId;
}
// Scroll/status updates live in the chat shell; they must not repaint every
// already-projected Markdown/tool row. History or live event changes still pass
// a new items array and render normally.
export const Transcript=React.memo(TranscriptView,sameTranscript);

// COPY: DSH 0.3.0-rc.1 dsh-client-ui-chat/src/client/chat/RunningWhaleTail.tsx. The tail at rest is what is drawn wherever its animation
// cannot run (src/client/styles.css): reduced motion, forced colours, no mask support, or a Session out of reach.
// Its drawing is the app's own, kept in the icon table (native-icons.js, running-tail).
function RunningWhaleTail() {
  return h('span',{className:'rssh-running-icon','aria-hidden':true},
    h('span',{className:'rssh-running-whale-animated'}),
    h(NativeIcon,{name:'running-tail',size:14,className:'rssh-running-whale-still'}));
}
const RUNNING_WORDS={approval:'flow.waitingApproval',answer:'flow.waitingAnswer',compaction:'flow.compacting',retry:'flow.retrying',diving:'flow.deepDiving'};

// The last line of the conversation while a Turn runs or waits: DSH 0.3.0-rc.1's RunningStatus (ui-chat) — one row,
// the whale tail, the Turn's own clock and one sentence, under a hairline that shows when the row above is not a
// person's message (styles.css, .rssh-running-divider) — with the sentence saying what was reported (running-tail-model.js).
export function RunningTail({state,t}) {
  // `clock` is the clock's last reading from while the Session could be observed. While the Session can be observed
  // the time is read from the wall clock at every rendering (running-tail-model.js), so a Turn that begins after
  // that reading is timed from its first rendering; only while it cannot be observed does the line stand at the
  // reading. A page opened with the Session already out of reach takes the instant the client recorded for the
  // loss; without one no reading is known, and none is shown.
  const [clock,setClock]=React.useState(()=>{
    const lost=Number.isFinite(state.disconnectedAt)?state.disconnectedAt:state.connectingAt;
    return runningTailPresentation(state)?.unobservable?(Number.isFinite(lost)?lost:null):Date.now();
  });
  const presentation=runningTailPresentation(state,Date.now(),clock);
  React.useEffect(()=>presentation?.ticking?subscribeRunningClock(()=>setClock(Date.now())):undefined,[presentation?.ticking,presentation?.scope,presentation?.startedAt]);
  if(!presentation)return null;
  const waiting=presentation.waiting;
  const count=presentation.tools?.count>1?presentation.tools.count:0;
  // The state's words, without the time: what is announced, once for each change of them.
  const announced=t(presentation.state==='tools'?`flow.runningTool.${presentation.tools.kind}`:RUNNING_WORDS[presentation.state])+(count?t('flow.toolCount',{count}):'');
  const elapsed=formatTurnElapsed(presentation.seconds,t);
  // The state's words, the clock's name and the time itself are pieces that never break inside; a narrow window
  // breaks only between them, so a number is never split.
  const timed=elapsed!==null,diving=presentation.state==='diving';
  const parts=[announced+(timed?t(diving?'flow.deepDivingJoin':'flow.turnJoin'):'')];
  if(timed)parts.push(t(diving?'flow.durationWord':'flow.turnElapsed')+' ');
  const pieces=parts.map((text,index)=>h('span',{key:index,className:'rssh-running-piece'},text));
  if(timed)pieces.push(h('span',{key:'time',className:'rssh-running-piece'},
    h('time',{dateTime:`PT${presentation.seconds}S`,role:'timer','aria-live':'off',title:t('flow.elapsedHint')},elapsed),
    waiting?'':t('flow.runningDots')));
  // A person's wait is still; the Agent's work moves, unless the Session is out of reach.
  const shimmer=!waiting&&!presentation.unobservable&&!presentation.holding;
  return h('div',{className:'rssh-running-tail',role:'group','aria-label':t('flow.runStatus'),'data-state':presentation.state,
      'data-waiting':waiting?'':undefined,'data-still':presentation.unobservable?'':undefined,'data-holding':presentation.holding?'':undefined,
      'aria-hidden':presentation.holding||undefined},
    presentation.holding?null:h('span',{className:'rssh-flow-sr',role:'status','aria-live':'polite','aria-atomic':true},announced),
    // RunningStatus.tsx: the hairline above the row, shown by the sheet when the row above the line is not a person's message.
    h('span',{className:'rssh-running-divider','aria-hidden':true}),
    h('span',{className:'rssh-running-row'},
      waiting?h(ui.StateDot,{state:'warning',className:'rssh-running-waiting'}):h(RunningWhaleTail),
      h(RunningText,{shimmer,pieces})));
}
