import {guarded} from './guard.js';
import React from 'react';
import {h,NAMESPACE} from './shared.js';
import {agentMask,agentMark,AGENT_ICON_NAMES} from './agent-icon.js';

function rowTitle(row) { return row?.querySelector('[class*="_title_"]') || row?.children?.[1] || null; }
function paintAgentIcon(title,agent,preferred=null) {
  let icon=preferred|| (title.firstChild?.className==='rssh-agent-title-icon'?title.firstChild:null);
  if(!icon){icon=document.createElement('span');icon.className='rssh-agent-title-icon';icon.setAttribute('aria-hidden','true');}
  if(title.firstChild!==icon)title.insertBefore(icon,title.firstChild);
  // An agent without a mark shows none, never a blank block in its place. One whose mark is a picture has it drawn by
  // the stylesheet in its own colours, with no mask over it; one whose mark is a mask has that mask and nothing else.
  const mark=agentMark(agent),mask=mark==='mask'?agentMask(agent):'';
  icon.style.display=mark?'':'none';
  if(mark==='image')icon.dataset.rsshMark='image';else delete icon.dataset.rsshMark;
  icon.style.maskImage=mask;icon.style.webkitMaskImage=mask;title.dataset.rsshAgent=agent;
  return icon;
}
function sessionRow(root,sessionId) { return root.querySelector(`[data-row-key=${JSON.stringify(`session:${sessionId}`)}]`); }
function clearOwned(owner) { owner.icon.remove();if(owner.title.dataset.rsshAgent===owner.agent)delete owner.title.dataset.rsshAgent; }

/** Native 0.2.2 mounts row slots only for nonblank rows; reconcile blank rows from public metadata. */
export function reconcileBlankSessionAgentMarks({root,sessions,entries,owned}) {
  for(const [sessionId,owner] of owned) {
    if(sessions[sessionId]?.blank===false){owned.delete(sessionId);continue;} // The native trailing slot adopts the shared icon.
    const agent=entries[sessionId]?.agent,row=sessionRow(root,sessionId),title=rowTitle(row);
    const healthy=sessions[sessionId]?.blank===true&&AGENT_ICON_NAMES[agent]&&title===owner.title
      &&owner.agent===agent&&title.dataset.rsshAgent===agent&&owner.icon===title.firstChild&&owner.icon.parentNode===title;
    if(healthy)continue;
    clearOwned(owner);owned.delete(sessionId);
  }
  for(const [sessionId,entry] of Object.entries(entries)) {
    const agent=entry.agent;
    if(owned.has(sessionId)||sessions[sessionId]?.blank!==true||!AGENT_ICON_NAMES[agent])continue;
    const title=rowTitle(sessionRow(root,sessionId));if(!title)continue;
    owned.set(sessionId,{title,icon:paintAgentIcon(title,agent),agent});
  }
}
function sessionRowsChanged(mutations) {
  const selector='[data-row-key^="session:"]';
  return mutations.some(change=>change.target?.closest?.(selector)||[...change.addedNodes].some(node=>node.nodeType===1&&(node.matches?.(selector)||node.querySelector?.(selector))));
}
export function installBlankSessionAgentMarks(ctx,store) {
  return ctx.effect(()=>{
    const root=globalThis.document,Observer=globalThis.MutationObserver;if(!root?.body||typeof Observer!=='function')return;
    const owned=new Map();let disposed=false,queued=false;
    const reconcile=()=>{queued=false;if(!disposed)reconcileBlankSessionAgentMarks({root,sessions:ctx.sessions.list.getSnapshot().byId,entries:store.getSnapshot().byId,owned});};
    const schedule=()=>{if(disposed||queued)return;queued=true;queueMicrotask(reconcile);};
    const observer=new Observer(changes=>{if(sessionRowsChanged(changes))schedule();});observer.observe(root.body,{childList:true,subtree:true});
    const offStore=store.subscribe(schedule),offSessions=ctx.sessions.list.subscribe(schedule);reconcile();
    return()=>{disposed=true;observer.disconnect();offStore();offSessions();for(const owner of owned.values())clearOwned(owner);owned.clear();};
  });
}

/** Hidden trailing marker; CSS paints the agent mark before the native title. */
export function RemoteSessionAgentMark({sessionId, useRemoteSessionStatuses}) {
  const agent = useRemoteSessionStatuses(snapshot => snapshot.byId[sessionId]?.agent);
  const marker = React.useRef(null);
  React.useEffect(() => {
    const row = marker.current?.closest('[role="treeitem"]');
    if (!row || !agent || !AGENT_ICON_NAMES[agent]) return;
    let icon = null, owner = null;
    const ensure = () => {
      const title = rowTitle(row);
      if (!title) return;
      if (icon && owner === title && title.firstChild === icon && title.dataset.rsshAgent === agent) return;
      if (owner && owner !== title) delete owner.dataset.rsshAgent;
      icon = paintAgentIcon(title, agent, icon); owner = title;
    };
    // Native title mounting and automatic title updates can replace the node
    // after this trailing marker's effect ran. Reconcile only actual mutations;
    // do not poll, occupy the leading slot, or duplicate the icon.
    ensure();
    const Observer = globalThis.MutationObserver;
    const observer = typeof Observer === 'function' ? new Observer(ensure) : null;
    observer?.observe(row, { childList: true, subtree: true });
    return () => {
      observer?.disconnect();
      icon?.remove();
      if (owner) delete owner.dataset.rsshAgent;
    };
  }, [agent, sessionId]);
  return h('span', { ref: marker, hidden: true, 'aria-hidden': 'true', 'data-rssh-agent-marker': agent || '' });
}

/** Trailing owns the marker without taking the leading status cell. */
export function installSessionAgentMark(ctx, store) {
  return ctx.slots.inject('sidebar.session.row.trailing', () => ctx.slots.register({
    name: 'sidebar.session.row.trailing',
    id: 'remote-ssh.agent',
    order: -100,
    locale: NAMESPACE,
    inject: () => ({ hooks: { remoteSessionStatuses: store } }),
  }, guarded(RemoteSessionAgentMark)));
}
