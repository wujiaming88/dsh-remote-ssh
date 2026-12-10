import React from 'react';
import {h,ui,NativeIcon} from './shared.js';
import {Guard} from './guard.js';
import {acpBuildChildMap,acpItemId,acpRootReply} from './presentation.js';
import {transcriptEntries,transcriptScope,transcriptPolicy,processGroupPresentation,responseHidden,completedResponseFinals} from './transcript-model.js';
import {ownedDisclosure as Disclosure,FlowIcon,requestReadingIntent} from './disclosure.js';
import {settledTurnSummaries,settledTurnPresentation,processFocusProtection,processRunOpen} from './turn-summary-model.js';
import {NativeTurnSummary} from './turn-summary-view.js';
import {AcpToolCard,AcpSubagentCard,AcpPlanCard,AcpStateCard,AcpSessionMessageCard,AcpTerminalEventCard,AcpNativeEventCard,AcpCompactionCard,AcpNoticeCard,AcpSourceFallback,AcpInteractionReceipt} from './cards.js';
import {AcpThought} from './thought.js';
import {thoughtIsStreaming} from './thought-model.js';
import {historyAnchorAttributes} from './history-anchor.js';
import {SentAttachments} from './sent-attachments.js';
import {NativeUserMessage,NativeAssistantMessage,NativeMessageActions,NativeMessageCopy,NativeMessageUsage,NativeMessageTime} from './native-message-view.js';
import {turnMessageMeta} from './message-meta-model.js';
import {runningTailPresentation,formatTurnElapsed,subscribeRunningClock} from './running-tail-model.js';
import {OutputImage} from './output-image.js';
import {reportedToolPaths,reportedPath,PathMention} from './path-mentions.js';
import {markdownImageAlt} from './output-image-model.js';
import {activeRootScope,actionLabel,conversationActivity,responseCopyParts,processTreeSummary,processCategoryPresentation,processItemActivity,connectionPresentation} from './stream-view-model.js';
const PROCESS_ACTIVITY_ICONS={thinking:'thought',read:'read',readImage:'read',search:'search',write:'edit',edit:'edit',
  commands:'terminal',code:'code',webSearch:'search',webFetch:'link',subagents:'agent',plan:'plan',questions:'tool',tools:'tool',context:'native'};

export const messages={
  zh:{'flow.you':'你的消息','flow.agent':'Agent 回复','flow.copy':'复制','flow.copied':'已复制','flow.copyFailed':'复制失败，请选中文字手动复制。',
    'flow.copyCommand':'复制命令','flow.copyPart':'复制这段回复','flow.copyTurn':'复制本轮回复','flow.process':'执行过程','flow.processCount':'项记录','flow.stopped':'已停止','flow.interrupted':'已中断',
    'flow.processDone.thinking':'已完成分析','flow.processDone.read':'已读取文件','flow.processDone.readImage':'已读取图片','flow.processDone.write':'已写入文件','flow.processDone.search':'已搜索代码','flow.processDone.edit':'修改了文件','flow.processDone.commands':'执行了命令',
    'flow.processDone.code':'运行了代码','flow.processDone.webSearch':'已搜索网页','flow.processDone.webFetch':'已访问网页','flow.processDone.subagents':'已协调子智能体','flow.processDone.plan':'更新了计划','flow.processDone.questions':'向用户提出了问题','flow.processDone.tools':'已调用工具',
    'flow.processJoinTwo':'{first}并{second}','flow.processComma':'，','flow.processSharedPrefix':'已','flow.processMore':'{title}等',
    'flow.toolRead':'读取','flow.toolEdit':'编辑','flow.toolSearch':'搜索','flow.toolExecute':'运行命令','flow.toolFetch':'获取内容','flow.toolDelete':'删除','flow.toolMove':'移动','flow.toolThink':'思考','flow.toolOther':'工具','flow.toolInput':'输入','flow.toolOutput':'输出',
    'flow.closedReadOnly':'远端会话已结束，历史记录为只读。',
    'flow.turnCompleted':'已完成','flow.turnTook':'已完成，用时 ','flow.turnFailed':'已失败','flow.durationGap':'','flow.turnProcessToggle':'展开或收起本轮执行过程',
    'flow.usage':'用量','flow.usageHint':'本轮 stop 时协议报告的 token 明细；缺失字段保持为空，不做估算。','flow.completedAt':'完成于',
    'flow.turnUsage':'本轮用量','flow.usageModel':'提供方 / 模型','flow.cacheHit':'缓存命中','flow.uncachedInput':'未缓存输入','flow.cacheRead':'缓存读取','flow.cacheWrite':'缓存写入','flow.outputTokens':'输出',
    'flow.ended':'已结束','flow.hadFailures':'含失败记录','flow.thinking':'思考中','flow.runningCount':'项进行中',
    'flow.permissionRecorded':'权限确认已处理','flow.permissionAllowed':'已允许此操作','flow.permissionDenied':'已拒绝此操作','flow.questionRecorded':'提问已处理','flow.questionDeclined':'已跳过此问题','flow.permissionCancelled':'权限确认已取消','flow.questionCancelled':'提问已取消',
    'flow.runStatus':'运行状态','flow.turnRunning':'本轮进行中','flow.turnWaiting':'等待你的操作','flow.turnElapsed':'本轮用时','flow.elapsedHint':'从本轮实际开始执行时计算，包含等待和连接中断时间，不代表模型推理耗时。','flow.hour':'小时','flow.minute':'分','flow.second':'秒',
    'flow.latest':'回到最新消息','flow.replying':'正在生成回复','flow.waitingPermission':'等待权限确认','flow.waitingQuestion':'等待你的回答',
    'flow.working':'等待 Agent 进展','flow.connecting':'正在连接','flow.connection':'正在恢复连接','flow.remoteConnecting':'正在建立远端 SSH 连接','flow.remoteResuming':'正在恢复远端会话','flow.remoteReconnecting':'正在恢复远端 SSH 连接','flow.syncConnecting':'正在连接会话消息流','flow.syncResuming':'正在续接会话消息流','flow.syncReconnecting':'正在恢复会话消息同步','flow.source':'来源未关联'},
  en:{'flow.you':'Your message','flow.agent':'Agent response','flow.copy':'Copy','flow.copied':'Copied','flow.copyFailed':'Copy failed. Select the text and copy manually.',
    'flow.copyCommand':'Copy command','flow.copyPart':'Copy this response','flow.copyTurn':'Copy turn responses','flow.process':'Activity','flow.processCount':'records','flow.stopped':'Stopped','flow.interrupted':'Interrupted',
    'flow.processDone.thinking':'Analysis completed','flow.processDone.read':'Read files','flow.processDone.readImage':'Read images','flow.processDone.write':'Wrote files','flow.processDone.search':'Searched code','flow.processDone.edit':'Edited files','flow.processDone.commands':'Ran commands',
    'flow.processDone.code':'Ran code','flow.processDone.webSearch':'Searched the web','flow.processDone.webFetch':'Visited web pages','flow.processDone.subagents':'Coordinated subagents','flow.processDone.plan':'Updated the plan','flow.processDone.questions':'Asked questions','flow.processDone.tools':'Called tools',
    'flow.processJoinTwo':'{first} and {second}','flow.processComma':', ','flow.processSharedPrefix':'','flow.processMore':'{title}, etc.',
    'flow.toolRead':'Read','flow.toolEdit':'Edit','flow.toolSearch':'Search','flow.toolExecute':'Run command','flow.toolFetch':'Fetch','flow.toolDelete':'Delete','flow.toolMove':'Move','flow.toolThink':'Reasoning','flow.toolOther':'Tool','flow.toolInput':'Input','flow.toolOutput':'Output',
    'flow.closedReadOnly':'This remote session has ended. Its history is read-only.',
    'flow.turnCompleted':'Completed','flow.turnTook':'Completed in ','flow.turnFailed':'Failed','flow.durationGap':' ','flow.turnProcessToggle':'Expand or collapse this turn’s activity',
    'flow.usage':'Usage','flow.usageHint':'Token details reported by the protocol when this turn stopped; missing fields stay empty rather than being estimated.','flow.completedAt':'Completed at',
    'flow.turnUsage':'Turn usage','flow.usageModel':'Provider / model','flow.cacheHit':'Cache hit','flow.uncachedInput':'Uncached input','flow.cacheRead':'Cache read','flow.cacheWrite':'Cache write','flow.outputTokens':'Output',
    'flow.ended':'Ended','flow.hadFailures':'Includes failed steps','flow.thinking':'Thinking','flow.runningCount':'active',
    'flow.permissionRecorded':'Permission request handled','flow.permissionAllowed':'Operation allowed','flow.permissionDenied':'Operation denied','flow.questionRecorded':'Question handled','flow.questionDeclined':'Question skipped','flow.permissionCancelled':'Permission request cancelled','flow.questionCancelled':'Question cancelled',
    'flow.runStatus':'Run status','flow.turnRunning':'Turn in progress','flow.turnWaiting':'Awaiting your action','flow.turnElapsed':'Turn elapsed','flow.elapsedHint':'Time since this turn actually started, including waits and connection interruptions; not model reasoning time.','flow.hour':'h','flow.minute':'m','flow.second':'s',
    'flow.latest':'Jump to latest','flow.replying':'Generating a response','flow.waitingPermission':'Awaiting permission','flow.waitingQuestion':'Awaiting your answer',
    'flow.working':'Waiting for Agent progress','flow.connecting':'Connecting','flow.connection':'Reconnecting','flow.remoteConnecting':'Connecting to remote SSH','flow.remoteResuming':'Restoring remote session','flow.remoteReconnecting':'Restoring remote SSH connection','flow.syncConnecting':'Connecting to session message stream','flow.syncResuming':'Reattaching session message stream','flow.syncReconnecting':'Restoring session message sync','flow.source':'Unlinked source'},
};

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
  const latestUser=entries.findLast(entry=>entry.item?.type==='user')?.item;
  const turnSummaries=settledTurnSummaries(entries,turns,rootSessionId);
  const focused=focusedProcess.current;
  const focusProtection=processFocusProtection(entries,policy,manual,focused);
  const readingManual=focusProtection?{...manual,[focusProtection.key]:{open:true,readingFlat:true}}:manual;
  const turnPresentations=new Map([...turnSummaries].map(([scope,summary])=>[scope,
    settledTurnPresentation(summary,entries,policy,readingManual,turnOpen[scope],focused?.scope===scope)]));
  const foldedScopes=new Set([...turnPresentations].filter(([,value])=>value.collapsible&&!value.open).map(([scope])=>scope));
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
    const processKeys=new Set(summary.processKeys),processItems=entries.filter(value=>processKeys.has(value.key)).flatMap(value=>value.items);
    const facts=processTreeSummary({settled:true,items:processItems},built.map);
    const activityTitle=policy.showProcessSummary&&!summary.interleaved&&processKeys.size?processCategoryPresentation({items:processItems},t,built.map).title:'';
    return h(NativeTurnSummary,{key:`turn-summary:${entry.scope}`,summary,t,...presentation,activityTitle,
      failedCount:facts.failedCount,controls:summary.processKeys.map(processRegionId).join(' '),
      onToggle:event=>{
        // Explicit focus also covers browsers that do not focus on pointer click.
        event.currentTarget.focus({preventScroll:true});
        requestReadingIntent(event.currentTarget);
        setTurnOpen(previous=>({...previous,[entry.scope]:!presentation.open}));
      }});
  }
  const activeScope=running?activeRootScope(turns,rootSessionId):null;
  const copyLabels={copy:t('flow.copy'),copied:t('flow.copied'),copyFailed:t('flow.copyFailed')};
  // Child conversations reuse the same filtering, message roles and copy rules.
  // The parent already supplies a disclosure; do not add another process shell.
  function renderNested(children,ancestors) {
    return h(NestedTranscriptEntries,{children:children.filter(item=>!acpRootReply(item)),turns,ancestors,finalResponses,renderEntry(entry,ancestors){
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
        attachments:Array.isArray(item.attachments)&&item.attachments.length?h(SentAttachments,{item,t,
          context:!ancestors.length&&(!item.rootSessionId||item.rootSessionId===item.sessionId)?attachmentContext:null,
          phase:JSON.stringify([item.delivery,turns[transcriptScope(item)]?.startSeq,turns[transcriptScope(item)]?.endSeq,turns[transcriptScope(item)]?.status])}):null,
        delivery:['queued','cancelled'].includes(item.delivery)?t(item.delivery==='queued'?'acp.steerQueued':'acp.inputCancelled'):null,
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
        return h(NativeAssistantMessage,{key:item.key||id,label:t('flow.agent'),streaming,
          source:fallback?h(AcpSourceFallback,{item,fallback,t}):null,
          body:h(ui.MarkdownText,{text:item.text,labels:labels.markdown,renderImage:(token,index)=>h(OutputImage,{
            key:`${index}:${token.href}`,href:token.href,alt:markdownImageAlt(token),title:token.title,request:imageRequest,t}),
            ...reported.size?{renderCode:(token,index)=>{const path=reportedPath(token.text,reported);
              return path===undefined?undefined:h(PathMention,{key:index,path,openFile,t});}}:{}}),
          actions:copyableResponses.has(item.key)?h(NativeMessageActions,{clock:'end'},
            h(NativeMessageCopy,{text:copy.part,labels:{...copyLabels,copy:t('flow.copyPart')}}),
            h(NativeMessageUsage,{tokens:meta.tokens,usage:meta.usage,label:t('flow.usage'),title:t('flow.turnUsage'),hint:t('flow.usageHint'),
              labels:{model:t('flow.usageModel'),cacheHit:t('flow.cacheHit'),input:t('flow.uncachedInput'),cacheRead:t('flow.cacheRead'),cacheWrite:t('flow.cacheWrite'),output:t('flow.outputTokens')}}),
            h(NativeMessageTime,{time:meta.time,dateTime:meta.dateTime,label:t('flow.completedAt')})):null,
          interrupted:entry.responseTail&&(turn?.status==='cancelled'||turn?.status==='interrupted')?t(turn.status==='cancelled'?'flow.stopped':'flow.interrupted'):null});
      }
      case 'thought': return h(React.Fragment,{key:item.key},fallback?h(AcpSourceFallback,{item,fallback,t}):null,
        h(AcpThought,{...common,showPreview:policy.showSettledReasoning,running:thoughtIsStreaming(item,items,running)}));
      // The proof an image-open request needs: the session-level identity plus
      // this tool call's own position. Root Session only, as for output images —
      // a nested agent's reads stay closed. Only a read can prove anything.
      case 'tool': return h(AcpToolCard,{...common,tool:item.tool,toolProof:
        attachmentContext&&item.tool?.kind==='read'&&!ancestors.length&&(!item.rootSessionId||item.rootSessionId===item.sessionId)?{
          id:attachmentContext.id,dshSessionId:attachmentContext.dshSessionId,
          generation:item.tool.generation,seq:item.tool.seq,toolCallId:item.tool.toolCallId,sourceSessionId:item.tool.sessionId}:null});
      case 'subagent': return h(AcpSubagentCard,{...common,subagent:item.subagent,_key:item._key});
      case 'plan': return h(AcpPlanCard,{...common,...item});
      case 'state': return h(AcpStateCard,common);
      case 'session_message': return h(AcpSessionMessageCard,common);
      case 'terminal_event': return h(AcpTerminalEventCard,common);
      case 'native_event': return h(AcpNativeEventCard,common);
      case 'compaction': return h(AcpCompactionCard,common);
      case 'notice': return h(AcpNoticeCard,common);
      case 'interaction_receipt': return h(AcpInteractionReceipt,common);
      default: return h('div',{key:item.key,className:item.type==='error'?'ra-acp-error':'ra-acp-system',role:item.type==='error'?'alert':undefined},
        fallback?h(AcpSourceFallback,{item,fallback,t}):null,
        item.type==='system'&&item.stopReason==='cancelled'?t('flow.stopped'):item.text);
    }
  }
  return entries.map(entry=>{
    const turnSummary=renderTurnSummary(entry),turnData=turnSummaries.get(entry.scope);
    if(entry.kind!=='process'){
      const hidden=responseHidden(entry,policy,foldedScopes),onReveal=()=>revealTurn(entry.scope);
      const content=turnSummary?h(SearchableHidden,{key:'response-content',className:'rssh-folded-response',hidden,onReveal},render(entry.item,entry)):render(entry.item,entry);
      return h(SearchableHidden,{key:entry.key,className:'rssh-transcript-item','data-transcript-anchor':entry.key,...historyAnchorAttributes(entry),'data-flow-kind':entry.item.type,
        hidden:hidden&&!turnSummary,onReveal},
        turnData?.afterOwner?null:turnSummary,content,turnData?.afterOwner?turnSummary:null);
    }
    const facts=processTreeSummary(entry,built.map);
    const current=facts.runningItem;
    const live=!!(running&&entry.scope===activeScope&&!entry.settled&&current&&
      (current.type!=='thought'||thoughtIsStreaming(current,items,running)));
    const activity=processCategoryPresentation(entry,t,built.map);
    const title=policy.showProcessSummary?(live?actionLabel(current,t):activity.title):t('flow.process');
    const summary=facts.failedCount?`${t('flow.hadFailures')} ${facts.failedCount}`:'';
    const iconActivity=live?(current?.type==='thought'?'thinking':processItemActivity(current)||activity.activity):activity.activity;
    const basePresentation=processGroupPresentation(entry,policy,readingManual[entry.key]);
    const liveProcess=live;
    // Native standard grouping keeps ProcessGroupHeader visible while live;
    // detailed/verbose retain their explicitly flat presentation policy.
    const presentation=liveProcess&&readingManual[entry.key]===undefined?{...basePresentation,open:true}:basePresentation;
    // Keep this same parent type throughout streaming and completion. Explicit
    // reading pins the group open, so finishing never removes the focused child.
    const turnPresentation=turnData?turnPresentations.get(entry.scope):null;
    const coordinated=turnPresentation?.collapsible===true;
    const turnHidden=!!turnPresentation&&!turnPresentation.open;
    return h('div',{key:entry.key,className:'rssh-process-group',hidden:turnHidden&&!turnSummary,'data-transcript-anchor':entry.key,...historyAnchorAttributes(entry),'data-flow-kind':'process'},
      turnSummary,
      h('div',{key:'process-part',id:processRegionId(entry.key),className:'rssh-turn-process-part',hidden:turnHidden,
        onFocusCapture:()=>{focusedProcess.current={scope:entry.scope,key:entry.key,wasFlat:presentation.flat};},
        onBlurCapture:event=>{if(!event.currentTarget.contains(event.relatedTarget)&&focusedProcess.current?.key===entry.key)focusedProcess.current=null;}},
      h(Disclosure,{className:'rssh-process-disclosure',title,summary,
        icon:h(FlowIcon,{kind:policy.showProcessSummary?PROCESS_ACTIVITY_ICONS[iconActivity]||'tool':'process'}),...presentation,
        // An uninterrupted settled Turn has one summary control. Interleaved
        // steering keeps independent disclosures for its separate process runs.
        hideTrigger:coordinated,open:coordinated?turnPresentation.open:processRunOpen(turnData,turnOpen[entry.scope],readingManual[entry.key],presentation.open),
        onOpenChange:open=>setManual(previous=>({...previous,[entry.key]:{open}})),
        onRead:()=>setManual(previous=>{
          const saved=previous[entry.key],readingFlat=!!(saved?.readingFlat||presentation.flat);
          return saved?.open&&saved.readingFlat===readingFlat?previous:{...previous,[entry.key]:{open:true,readingFlat}};
        }),
        scrollRunning:!!(running&&entry.scope===activeScope&&!entry.settled),
        running:live,status:entry.settled?(entry.interrupted?t('flow.interrupted'):undefined):live?t('acp.running'):undefined,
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

function RunningDots() { return h('span',{className:'rssh-running-dots','aria-hidden':true},...[0,1,2].map(key=>h('span',{key},'·'))); }
function RunningGlyph({kind}) {
  if(['connecting','reconnecting'].includes(kind))return h(ui.StateDot,{state:'ongoing',size:16,className:'rssh-running-glyph'});
  const name=kind==='mark'?'running':['permission','question'].includes(kind)?'pause':kind==='activity'?'tool':kind==='replying'?'message':kind==='thinking'?'thought':'clock';
  return h(NativeIcon,{name,size:16,className:'rssh-running-glyph'});
}

export function RunningTail({state,t}) {
  const activity=conversationActivity(state);
  const presentation=runningTailPresentation(state,activity);
  const [,tick]=React.useState(0);
  React.useEffect(()=>presentation?.clock?subscribeRunningClock(()=>tick(value=>value+1)):undefined,[presentation?.clock,presentation?.scope,presentation?.startedAt]);
  // Connection health is rendered once by the status bar. Rendering it here
  // too produced two contradictory notices at the same time. During the silent
  // re-attach grace window neither renders: the transcript is on screen and
  // nothing is wrong, so no indicator is owed.
  if(!presentation||connectionPresentation(state,{now:Date.now}))return null;
  if(activity.kind==='reconnecting'||activity.kind==='connecting')return null;
  const keys={permission:'flow.waitingPermission',question:'flow.waitingQuestion',replying:'flow.replying',thinking:'flow.thinking',working:'flow.working'};
  const label=activity.kind==='activity'?[actionLabel(activity.item,t),activity.count>1?`${activity.count} ${t('flow.runningCount')}`:null].filter(Boolean).join(' · '):t(keys[activity.kind]);
  const elapsed=formatTurnElapsed(presentation.seconds,t);
  return h('div',{className:'rssh-running-tail',role:'group','aria-label':t('flow.runStatus'),'data-phase':presentation.phase},
    presentation.showActivity?h('div',{className:'rssh-running-activity',role:'status','aria-live':'polite','aria-atomic':true},
      h(RunningGlyph,{kind:activity.kind}),h('span',{className:'rssh-running-activity-text',title:label},label)):null,
    presentation.footer?h('div',{className:'rssh-running-footer','aria-live':'off'},
      h(RunningGlyph,{kind:presentation.phase==='waiting'?activity.kind:'mark'}),
      h('div',{className:'rssh-running-caption'},
        h('span',{role:'status','aria-live':'polite','aria-atomic':true},
          t(presentation.phase==='waiting'?'flow.turnWaiting':'flow.turnRunning'),
          presentation.activeCount!==null?` · ${presentation.activeCount} ${t('flow.runningCount')}`:null),
        elapsed!==null?h('span',{className:'rssh-running-elapsed',role:'timer','aria-live':'off',title:t('flow.elapsedHint')},
          ' · ',t('flow.turnElapsed'),' ',h('time',{dateTime:`PT${presentation.seconds}S`},elapsed)):null,
        presentation.animate?h(RunningDots):null)):null);
}
