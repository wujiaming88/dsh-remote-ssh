import React from 'react';
import {h,ui,useT,NativeIcon} from './shared.js';
import {connectionGraceRemaining} from './stream-view-model.js';
import {transportErrorDetails} from './transport-error.js';

// A silent grace window must not stay silent for good. State does not change
// on its own when the window lapses, so the page is drawn once more at that
// moment, and the notice it owes appears. One clock for every surface that
// shows a connection notice, reading the same rule the notice does.
export function useConnectionGrace(state) {
  const [,setClock]=React.useState(0);
  const remaining=state?connectionGraceRemaining(state):null;
  React.useEffect(()=>{
    if(remaining===null||remaining<=0)return;
    const timer=setTimeout(()=>setClock(value=>value+1),remaining);
    return()=>clearTimeout(timer);
  },[remaining]);
}

// One compact notice for every connection state. It is the only place the UI
// explains connection health, so two contradictory messages can never appear.
// `manual` states offer Retry; automatic recovery shows no action at all.
export function ConnectionStatusBar({presentation,onRetry,busy,onReturnFocus,t}) {
  // Native <details> owns its own open state. We only force it closed when the
  // connection state changes, so an expanded raw error never leaks into a new
  // state. Controlling `open` on every toggle would fight the native element.
  const detailsRef=React.useRef(null),kind=presentation?.kind,previousKind=React.useRef(kind);
  const manual=!!presentation?.manual;
  const returnFocusRef=React.useRef(onReturnFocus);returnFocusRef.current=onReturnFocus;
  // Focus is lost the instant this bar's host div is removed: browsers do not
  // fire `blur` on a removed element, and React deletes the child before any
  // effect of this still-mounted component runs. So "focus is inside" cannot be
  // queried afterwards — it has to be recorded while it is still true.
  // The bar's focusable elements (Retry, <summary>) never coexist, so there is
  // no inner hand-off to disambiguate: onBlur simply clears the flag.
  const holdsFocus=React.useRef(false);
  // Recreate discards remote state that cannot be verified. It is a deliberate
  // act, so the first click only arms it and the second confirms — same
  // interaction model as the rest of the bar, no new dialog surface. Arming is
  // cleared by the same effect that collapses the diagnostic when the state
  // changes, so a stale armed action can never fire against a different state.
  // Declared before the early return: hooks must not depend on presentation.
  const [armed,setArmed]=React.useState(false);
  React.useEffect(()=>{
    // Collapse a stale expanded diagnostic when the connection state changes.
    if(previousKind.current!==kind){previousKind.current=kind;if(detailsRef.current)detailsRef.current.open=false;setArmed(false);}
  },[kind]);
  // Recovery makes the bar render null (it does not unmount). This is the one
  // render that still sees the pre-removal truth in the flag: hand focus to the
  // editor now. Render time is earlier and more deterministic than any effect.
  if(!presentation){
    if(holdsFocus.current){holdsFocus.current=false;returnFocusRef.current?.();}
    return null;
  }
  const closed=presentation.kind==='closed';
  const persistence=presentation.kind==='persistence';
  const detail=String(presentation.detail||'').trim();
  // Only registered native icons; an unknown name throws at render time.
  // A sleeping owner is at rest: its glyph is the pause mark, and it stays still.
  const sleeping=presentation.kind==='sleeping';
  const icon=manual?'warning':closed?'shield':sleeping?'pause':'refresh';
  // Every raw diagnostic, including the browser-stream error, lives here
  // collapsed. It is never rendered as a loose alert elsewhere.
  // A drop must always be explainable. The raw transport message is one source;
  // a translated stream reason (which EOF never writes into transportError on
  // purpose) is the other. Either one is enough to offer "View details", so an
  // automatic reconnect is no longer a silent causeless spinner.
  const streamCause=typeof presentation.causeKey==='string'?presentation.causeKey:null;
  const streamAttempt=Number.isSafeInteger(presentation.attempt)&&presentation.attempt>0?presentation.attempt:null;
  const streamCode=typeof presentation.causeCode==='string'&&presentation.causeCode?presentation.causeCode:null;
  const causeLine=streamCause
    ?t(streamCause,streamCode?{code:streamCode}:undefined)+(streamAttempt?t('flow.streamAttempt',{count:streamAttempt}):'')
    :null;
  const showDetails=(!!detail||!!causeLine)&&!closed;
  // Only the short title/detail/action go inside the atomic live region, so an
  // announcement stays one short sentence. The collapsible diagnostic is a
  // SIBLING outside both regions: expanding it must not re-announce the region,
  // especially the alert region (the SSH stderr can be kilobytes long).
  // The detail line is opt-in per state, not a mandatory second row. Automatic
  // recovery is self-explanatory from its title plus the rotating glyph, so it
  // carries no detail at all. Only states that tell the user what to DO keep one.
  // A persistence failure names its concrete cause (storage limit, full disk…)
  // as a third line, so the reader never has to guess from a generic message.
  const cause=persistence&&Array.isArray(presentation.detailKeys)
    ?h('p',{className:'rssh-connection-cause'},presentation.detailKeys.map(key=>t(key,presentation.causeCode&&key==='flow.persistenceUnknownCode'?{code:presentation.causeCode}:undefined)).join(' · '))
    :null;
  const headline=h('div',{className:'rssh-connection-body'},
      h('p',{className:'rssh-connection-title'},t(presentation.titleKey)),
      presentation.detailKey?h('p',{className:'rssh-connection-detail'},t(presentation.detailKey)):null,
      cause);
  // Collapsed diagnostic: the human reason line first, then the raw message
  // when there is one, so the reader sees "why" before the wire text.
  const disclosure=showDetails?h('details',{className:'rssh-connection-more',ref:detailsRef},
      h('summary',null,t('flow.viewDetails')),
      causeLine?h('p',{className:'rssh-connection-cause'},causeLine):null,
      detail?h('pre',{className:'rssh-connection-raw'},transportErrorDetails(detail)):null):null;
  // Clicking Retry moves focus while the button still exists, so the retry
  // feels immediate rather than waiting for the bar to clear. The flag is
  // cleared first so the recovery render does not hand off a second time.
  // A persistence failure cannot be retried into health: the old owner is gone
  // and resume refuses to recreate it. The action is the explicit recreate, so
  // the bar exposes it as a distinct action and the caller dispatches on it.
  const actionLabel=persistence?(armed?'flow.recreateOwnerConfirm':'flow.recreateOwner'):busy?'status.retrying':'acp.retry';
  const action=manual&&onRetry?h(ui.Button,{variant:'primary',size:'sm',disabled:!!busy,
      onClick:()=>{
        holdsFocus.current=false;
        if(persistence&&!armed){setArmed(true);return;}
        returnFocusRef.current?.();onRetry(persistence?'recreate':'retry');
      }},t(actionLabel)):null;
  // `NativeIcon` forwards extra props onto its <svg>, so the spin class lands
  // on the svg itself and `transform-origin: center` cannot drift. Only the
  // in-progress glyph animates — a wake included; warning/shield/pause are settled states.
  const spinning=!manual&&!closed&&!sleeping;
  const iconNode=h('span',{className:'rssh-connection-icon','aria-hidden':'true'},
      h(NativeIcon,{name:icon,size:16,className:spinning?'rssh-connection-icon-spin':undefined}));
  // Two persistent, fixed-role live regions. Only one holds content at a time;
  // the other stays mounted and empty. Content insertion into the alert region
  // is what announces a failure — never a `role` mutation on a reused element.
  return h('div',{className:'rssh-connection-bar','data-tone':presentation.tone,'data-kind':presentation.kind,
      onFocus:()=>{holdsFocus.current=true;},onBlur:()=>{holdsFocus.current=false;}},
    // Nothing assertive for an automatic state — a wake included: it is not a fault, and the polite line says it.
    h('div',{role:'alert','aria-live':'assertive','aria-atomic':'true',className:'rssh-connection-live'},...(manual?[iconNode,headline,action]:[])),
    h('div',{role:'status','aria-live':'polite','aria-atomic':'true',className:'rssh-connection-live'},manual?null:iconNode,manual?null:headline),
    disclosure);
}

export const messages={
  zh:{
    'flow.reconnectingTitle':'会话连接已断开，正在重连',
    'flow.connectingTitle':'正在连接远端会话',
    'flow.resumingTitle':'正在恢复远端会话',
    'flow.syncingTitle':'正在同步最新消息',
    'flow.sleepingTitle':'远端会话已休眠 · 发送消息时会自动唤醒（通常需要几秒）',
    'flow.wakingTitle':'正在唤醒远端…',
    'flow.failedTitle':'无法连接到远端会话',
    'flow.failedDetail':'远端任务可能仍在运行。请检查网络或 SSH 配置后重试。',
    'flow.agentFailedTitle':'远端 Agent 已停止',
    'flow.agentFailedDetail':'连接正常，但远端 Agent 遇到错误。重试将重新接管该会话。',
    'flow.connectionLostTitle':'与远端主机的连接已断开',
    'flow.connectionLostDetail':'远端 Agent 已退出，当前会话记录已保留。请检查网络、VPN 或 Kerberos 连接后重试。',
    'flow.adapterFailedTitle':'远端 Agent 已退出',
    'flow.adapterFailedDetail':'远端 Agent 进程已停止，当前会话记录已保留。重试将尝试重新连接。',
    'flow.persistenceTitle':'远端会话已停止：历史无法继续保存',
    'flow.persistenceDetail':'远端写入会话历史失败，系统已主动停止以避免丢失记录。对话历史仍然完整，可以重建远端执行后继续。',
    'flow.persistenceJournalLimit':'历史日志已达到存储上限',
    'flow.persistenceDiskFull':'远端磁盘已满',
    'flow.persistencePermission':'远端历史目录没有写入权限',
    'flow.persistenceReadOnly':'远端历史目录位于只读文件系统',
    'flow.persistenceIo':'远端磁盘写入失败',
    'flow.persistenceUnknownCode':'远端历史无法写入（{code}）',
    'flow.persistenceOutcomeUnknown':'最后一个任务的结果未知',
    'flow.recreateOwner':'重建远端执行并继续',
    'flow.recreateOwnerConfirm':'确认放弃旧的远端状态并重建',
    'flow.streamReasonEof':'订阅流被服务端正常关闭，正在续接',
    'flow.streamReasonHeartbeat':'心跳超时：服务端在 45 秒内没有响应',
    'flow.streamReasonAttach':'连接打开超时',
    'flow.streamReasonError':'订阅流出错（{code}）',
    'flow.streamAttempt':' · 第 {count} 次尝试',
    'flow.transportReasonConnecting':'正在建立会话连接',
    'flow.transportReasonReconnecting':'正在重新建立会话连接',
    'flow.transportReasonDisconnected':'会话连接已断开',
    'flow.transportReasonDetached':'远端会话已分离，正在重新接管',
    'flow.transportReasonError':'会话连接出错',
    'flow.viewDetails':'查看详情',
    
    
  },
  en:{
    'flow.reconnectingTitle':'Session connection lost, reconnecting',
    'flow.connectingTitle':'Connecting to the remote session',
    'flow.resumingTitle':'Restoring the remote session',
    'flow.syncingTitle':'Syncing latest messages',
    'flow.sleepingTitle':'The remote session is asleep · Sending a message wakes it automatically (usually a few seconds)',
    'flow.wakingTitle':'Waking the remote session…',
    'flow.failedTitle':'Could not reach the remote session',
    'flow.failedDetail':'The remote task may still be running. Check the network or SSH configuration, then retry.',
    'flow.agentFailedTitle':'The remote agent stopped',
    'flow.agentFailedDetail':'The connection is fine, but the remote agent hit an error. Retrying reattaches to the session.',
    'flow.connectionLostTitle':'Connection to the remote host was lost',
    'flow.connectionLostDetail':'The remote Agent exited, and this conversation is preserved. Check your network, VPN, or Kerberos connection, then retry.',
    'flow.adapterFailedTitle':'The remote Agent exited',
    'flow.adapterFailedDetail':'The remote Agent process stopped, and this conversation is preserved. Retry to reconnect.',
    'flow.persistenceTitle':'The remote session stopped: history can no longer be saved',
    'flow.persistenceDetail':'Writing the session history failed, so the session was stopped to protect the record. The conversation is intact and continues once the remote execution is recreated.',
    'flow.persistenceJournalLimit':'The history journal reached its storage limit',
    'flow.persistenceDiskFull':'The remote disk is full',
    'flow.persistencePermission':'The remote history directory is not writable',
    'flow.persistenceReadOnly':'The remote history directory is on a read-only filesystem',
    'flow.persistenceIo':'The remote disk write failed',
    'flow.persistenceUnknownCode':'The remote history could not be written ({code})',
    'flow.persistenceOutcomeUnknown':'the last task\'s outcome is unknown',
    'flow.recreateOwner':'Recreate the remote execution and continue',
    'flow.recreateOwnerConfirm':'Confirm: discard the lost remote state and recreate',
    'flow.streamReasonEof':'The stream was closed by the server; resuming',
    'flow.streamReasonHeartbeat':'Heartbeat timed out: no response from the server within 45 seconds',
    'flow.streamReasonAttach':'Opening the connection timed out',
    'flow.streamReasonError':'The stream failed ({code})',
    'flow.streamAttempt':' · attempt {count}',
    'flow.transportReasonConnecting':'Opening the session connection',
    'flow.transportReasonReconnecting':'Reopening the session connection',
    'flow.transportReasonDisconnected':'The session connection is down',
    'flow.transportReasonDetached':'The remote session detached; taking it over again',
    'flow.transportReasonError':'The session connection failed',
    'flow.viewDetails':'View details',
    
    
  },
};
