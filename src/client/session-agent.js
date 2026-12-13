import {guarded} from './guard.js';
import React from 'react';
import {h,NAMESPACE} from './shared.js';
import {agentMask,agentMark,AGENT_ICON_NAMES} from './agent-icon.js';

// The plugin's own mark of a row. It stands in the row directly before the app's title — and a row's title is looked up by
// the letters `_title_` in a class, which the mark's own name carries, or, where the app's names do not have them, as the
// row's second part, which is where the mark stands. Taken for the title (3.0.0-rc.138 put it there), the mark was moved
// before itself on every change in its row, and each move was a change in the row: the row's observer was called again
// without end, and the page's main thread was taken from the start of the application.
const OWN_MARK = 'rssh-agent-title-icon';
// The app's title of a Session's row — the element whose class the app names with `_title_`, or, where the app's names do not
// carry those letters (the installed release names it `…_title`), the row's second part — and never the plugin's own mark.
function rowTitle(row) {
  if (!row) return null;
  const titled = row.querySelector(`[class*="_title_"]:not(.${OWN_MARK})`);
  if (titled) return titled;
  // Without the app's naming to go by: the title is the row's second part, after its leading cell and past the plugin's mark.
  const parts = [...(row.children || [])].filter(part => !String(part.className || '').split(/\s+/).includes(OWN_MARK));
  return parts[1] || null;
}
// The mark is painted in the row, directly before its title — never inside the title. The app's title is a marquee: on
// hover its text slides left inside a box that hides what leaves it and fades what comes to its edges. A mark inside that
// box is slid over by the moving text, and faded at its edge with it. Beside the title, in the row, the mark is outside
// that box and stays whole, and the moving text is cut off at the title's edge, as the app cuts off the text beside the
// leading content of its own rows. The room the mark takes is the room it took before (styles.css).
function paintAgentIcon(title,agent,preferred=null) {
  let icon=preferred|| (title.previousSibling?.className==='rssh-agent-title-icon'?title.previousSibling:null);
  if(!icon){icon=document.createElement('span');icon.className='rssh-agent-title-icon';icon.setAttribute('aria-hidden','true');}
  if(title.previousSibling!==icon)title.parentNode.insertBefore(icon,title);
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
      &&owner.agent===agent&&title.dataset.rsshAgent===agent&&owner.icon===title.previousSibling;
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

/** Hidden trailing marker; the agent mark is painted in the row, before the native title. */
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
      if (icon && owner === title && title.previousSibling === icon && title.dataset.rsshAgent === agent) return;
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
