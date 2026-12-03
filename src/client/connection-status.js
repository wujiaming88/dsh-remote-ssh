import React from 'react';
import {h,ui,useT,NativeIcon} from './shared.js';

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
  React.useEffect(()=>{
    // Collapse a stale expanded diagnostic when the connection state changes.
    if(previousKind.current!==kind){previousKind.current=kind;if(detailsRef.current)detailsRef.current.open=false;}
  },[kind]);
  // Recovery makes the bar render null (it does not unmount). This is the one
  // render that still sees the pre-removal truth in the flag: hand focus to the
  // editor now. Render time is earlier and more deterministic than any effect.
  if(!presentation){
    if(holdsFocus.current){holdsFocus.current=false;returnFocusRef.current?.();}
    return null;
  }
  const closed=presentation.kind==='closed';
  const detail=String(presentation.detail||'').trim();
  // Only registered native icons; an unknown name throws at render time.
  const icon=manual?'warning':closed?'shield':'refresh';
  // Every raw diagnostic, including the browser-stream error, lives here
  // collapsed. It is never rendered as a loose alert elsewhere.
  const showDetails=!!detail&&!closed;
  // Only the short title/detail/action go inside the atomic live region, so an
  // announcement stays one short sentence. The collapsible diagnostic is a
  // SIBLING outside both regions: expanding it must not re-announce the region,
  // especially the alert region (the SSH stderr can be kilobytes long).
  // The detail line is opt-in per state, not a mandatory second row. Automatic
  // recovery is self-explanatory from its title plus the rotating glyph, so it
  // carries no detail at all. Only states that tell the user what to DO keep one.
  const headline=h('div',{className:'rssh-connection-body'},
      h('p',{className:'rssh-connection-title'},t(presentation.titleKey)),
      presentation.detailKey?h('p',{className:'rssh-connection-detail'},t(presentation.detailKey)):null);
  const disclosure=showDetails?h('details',{className:'rssh-connection-more',ref:detailsRef},
      h('summary',null,t('flow.viewDetails')),
      h('pre',{className:'rssh-connection-raw'},detail)):null;
  // Clicking Retry moves focus while the button still exists, so the retry
  // feels immediate rather than waiting for the bar to clear. The flag is
  // cleared first so the recovery render does not hand off a second time.
  const action=manual&&onRetry?h(ui.Button,{variant:'primary',size:'sm',disabled:!!busy,
      onClick:()=>{holdsFocus.current=false;returnFocusRef.current?.();onRetry();}},t(busy?'status.retrying':'acp.retry')):null;
  // `NativeIcon` forwards extra props onto its <svg>, so the spin class lands
  // on the svg itself and `transform-origin: center` cannot drift. Only the
  // in-progress glyph animates; warning/shield are settled states.
  const spinning=!manual&&!closed;
  const iconNode=h('span',{className:'rssh-connection-icon','aria-hidden':'true'},
      h(NativeIcon,{name:icon,size:16,className:spinning?'rssh-connection-icon-spin':undefined}));
  // Two persistent, fixed-role live regions. Only one holds content at a time;
  // the other stays mounted and empty. Content insertion into the alert region
  // is what announces a failure — never a `role` mutation on a reused element.
  return h('div',{className:'rssh-connection-bar','data-tone':presentation.tone,'data-kind':presentation.kind,
      onFocus:()=>{holdsFocus.current=true;},onBlur:()=>{holdsFocus.current=false;}},
    h('div',{role:'alert','aria-live':'assertive','aria-atomic':'true',className:'rssh-connection-live'},manual?iconNode:null,manual?headline:null,manual?action:null),
    h('div',{role:'status','aria-live':'polite','aria-atomic':'true',className:'rssh-connection-live'},manual?null:iconNode,manual?null:headline),
    disclosure);
}

export const messages={
  zh:{
    'flow.reconnectingTitle':'连接已断开，正在重连',
    'flow.resumingTitle':'正在恢复远端会话',
    'flow.syncingTitle':'正在同步最新消息',
    'flow.failedTitle':'无法连接到远端',
    'flow.failedDetail':'远端任务可能仍在运行。请检查网络或 SSH 配置后重试。',
    'flow.agentFailedTitle':'远端 Agent 已停止',
    'flow.agentFailedDetail':'连接正常，但远端 Agent 遇到错误。重试将重新接管该会话。',
    'flow.viewDetails':'查看详情',
    'flow.composerOffline':'连接恢复后即可发送',
  },
  en:{
    'flow.reconnectingTitle':'Connection lost, reconnecting',
    'flow.resumingTitle':'Restoring the remote session',
    'flow.syncingTitle':'Syncing latest messages',
    'flow.failedTitle':'Could not reach the remote host',
    'flow.failedDetail':'The remote task may still be running. Check the network or SSH configuration, then retry.',
    'flow.agentFailedTitle':'The remote agent stopped',
    'flow.agentFailedDetail':'The connection is fine, but the remote agent hit an error. Retrying reattaches to the session.',
    'flow.viewDetails':'View details',
    'flow.composerOffline':'Sending resumes when the connection is restored',
  },
};
