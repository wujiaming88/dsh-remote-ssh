import React from 'react';
import {h} from './shared.js';
import {agentMark,agentMask} from './agent-icon.js';

/**
 * An agent's own mark where a control of the page names an agent: the trigger of the Agent choice of a new remote
 * conversation, and the start of each row of its open menu. It is the mark the session list shows — a one-colour mask
 * in the colour of the text about it, or the official picture in its own colours — and it fills the box the app gives
 * an icon there. An agent without a mark draws none; nothing is drawn in its place. The mark says nothing to what
 * reads the page: the name beside it does.
 */
export function AgentMark({agent}) {
  const kind=agentMark(agent);
  if(kind==='image')return h('span',{className:'rssh-agent-mark','data-rssh-mark':'image','data-rssh-agent':agent,'aria-hidden':'true'});
  if(kind!=='mask')return null;
  const mask=agentMask(agent);
  return h('span',{className:'rssh-agent-mark','data-rssh-mark':'mask','aria-hidden':'true',style:{maskImage:mask,WebkitMaskImage:mask}});
}
