/**
 * The block drawn in the middle of a conversation that has no message yet, as the app's new-session page has its
 * hero: the mark and the name of the Agent the conversation runs, and under them one row of what else was settled
 * when it was started — the directory it works in and the permission it runs with.
 *
 * COPY: DSH 0.3.0-rc.1 dsh-client-ui-conversation/src/client/skeleton/EmptyHero.tsx:134-168 (`HeroShell`: the
 * headline as the mark's hit box and the title side by side, centred) and
 * dsh-client-ui-conversation/src/client/skeleton/ConversationContent.tsx:135-160 (`heroWorkspaceRow`: the chips in
 * a row under the headline). The rules are in empty-hero.css, with the sources' SHA-256.
 *
 * What is not the app's is left out: the app's headline is its own slogan with a preview badge and the brand's
 * fish, which say nothing about this conversation; its chips are controls — the workspace can be switched and the
 * Agent preset chosen until the first turn — while a remote conversation's workspace and Agent are fixed once it is
 * started, so the chips here state and do not act. The app's hero travels with its composer into the middle of the
 * page; the plugin's composer keeps its place, and this block stands in the transcript's area alone.
 *
 * Everything here is what was settled or reported (src/client/empty-hero-model.js); nothing is drawn for what was
 * not, and nothing is drawn at all when none of it is known.
 */
import React from 'react';
import { h, useT, NativeIcon } from './shared.js';
import { AgentMark } from './agent-mark.js';
import { heroFacts } from './empty-hero-model.js';

/** One fact as the app draws its hero chips: a 16px glyph and a label that gives way with an ellipsis. The group is named for what cannot see the glyph. */
function Chip({ kind, icon, label, name }) {
  return h('span', { className: 'rssh-hero-chip', 'data-hero': kind, role: 'group', 'aria-label': `${name}: ${label}`, title: label },
    icon, h('span', { className: 'rssh-hero-chipLabel' }, label));
}

/**
 * The hero of a conversation without a message yet.
 * @param backend  the Session as the app's router hands it to the page
 * @param state    what the Host and the Agent reported, as the conversation shows it
 */
export function EmptyHero({ backend, state }) {
  const t = useT();
  const facts = heroFacts({ backend, state }, t);
  if (!facts.agentLabel && !facts.remotePath && !facts.permissionLabel) return null;
  return h('div', { className: 'rssh-hero', 'data-empty-hero': '' },
    facts.agentLabel ? h('div', { className: 'rssh-hero-headline' },
      facts.mark ? h('span', { className: 'rssh-hero-mark' }, h(AgentMark, { agent: facts.agent })) : null,
      h('span', { className: 'rssh-hero-title' }, facts.agentLabel)) : null,
    facts.remotePath || facts.permissionLabel ? h('div', { className: 'rssh-hero-row' },
      facts.remotePath ? h(Chip, { key: 'workspace', kind: 'workspace', icon: h(NativeIcon, { name: 'folder-open', size: 16 }), label: facts.remotePath, name: t('session.setup.workspace') }) : null,
      facts.permissionLabel ? h(Chip, { key: 'permission', kind: 'permission', icon: h(NativeIcon, { name: 'permission', size: 16 }), label: facts.permissionLabel, name: t('rssh.flow.permission') }) : null) : null);
}
