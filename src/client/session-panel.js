// The remote conversation's Session panel: the sub-agents and background work
// its Agent reported, in the app's panel shape. It reads the same conversation
// snapshot the header reads; nothing is shown for what was not reported.
import React from 'react';
import { h, ui, useT, NativeIcon } from './shared.js';
import { usePooledClient, useSessionSnapshot } from './conversation-header.js';
import { sessionPanelRows } from './session-panel-model.js';

const PANEL_ID = 'rssh-session-panel';
const SECTION_FOLD_AT = 5;

/** The details a panel row shows on hover: its full name, its state, what it was asked, and where its output is. */
function subagentDetails(row, t) {
  return [row.title, row.background ? row.status + ' · ' + t('acp.subagentBackground') : row.status,
    row.description && row.description !== row.title ? row.description : null,
    row.outputFile ? t('acp.subagentOutput') + ': ' + row.outputFile : null].filter(Boolean).join('\n');
}

/** The details of a background entry: its full name and what kind of work it is, with its state. */
function backgroundDetails(row, t) {
  const lines = [];
  if (row.detail && row.title && !row.detail.startsWith(row.title)) lines.push(row.title);
  lines.push(row.detail || row.title);
  lines.push(row.typeLabel + ' · ' + row.status);
  if (row.cwd) lines.push(t('acp.backgroundWorkingDirectory') + ': ' + row.cwd);
  return lines.filter(Boolean).join('\n');
}

/** Tell the conversation's transcript to bring one sub-agent's card into view. */
function revealSubagent(identity) {
  if (typeof document === 'undefined' || typeof CustomEvent !== 'function') return;
  document.dispatchEvent(new CustomEvent('rssh:reveal-subagent', { detail: { identity } }));
}

/** Ask the conversation actions to open one sub-agent's read-only native transcript. */
function openSubagentTranscript(sessionId, row) {
  if (!row.transcriptId || typeof document === 'undefined' || typeof CustomEvent !== 'function') return;
  document.dispatchEvent(new CustomEvent('rssh:open-subagent-transcript', { detail: { sessionId, title: row.title, subagentSessionId: row.transcriptId } }));
}

/**
 * The Session panel of one remote conversation. Its header toggle belongs to
 * ConversationHeader; this component draws the panel body, either section only
 * while its rows are reported, and an empty sentence while neither is.
 * @param sessionId the Session whose panel is open
 * @param backend the remote backend the conversation is reading
 * @param clients the pool that holds its reading client
 * @param onClose closes the panel, from Escape
 */
export function SessionPanel({ sessionId, backend, clients, onClose }) {
  const t = useT();
  const client = usePooledClient(clients, backend);
  const snapshot = useSessionSnapshot(client);
  const [, look] = React.useState(0);
  const [collapsed, setCollapsed] = React.useState({});
  const [expanded, setExpanded] = React.useState({});
  const idBase = React.useId();
  React.useEffect(() => {
    const timer = setInterval(() => look(value => value + 1), 15000);
    return () => clearInterval(timer);
  }, []);
  React.useEffect(() => {
    if (typeof document === 'undefined') return;
    const onKeyDown = event => { if (event.key === 'Escape') { event.preventDefault(); if (onClose) onClose(); } };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);
  const rows = sessionPanelRows(snapshot?.items, sessionId, t, Date.now());
  const ready = !!snapshot && snapshot.loading !== true;
  const toggleSection = id => setCollapsed(previous => ({ ...previous, [id]: !previous[id] }));
  const toggleFold = id => setExpanded(previous => ({ ...previous, [id]: !previous[id] }));
  const bodyId = id => idBase + '-' + id;
  function renderSubagentRow(row) {
    const canOpen = !!row.transcriptId;
    const open = canOpen ? () => openSubagentTranscript(sessionId, row)
      : (row.source === 'tool' ? undefined : () => revealSubagent(row.key));
    const details = [subagentDetails(row, t), canOpen ? t('sessionPanel.openTranscript') : null].filter(Boolean).join('\n');
    const label = [row.title, row.status, canOpen ? t('sessionPanel.openTranscript') : null].filter(Boolean).join(' · ');
    return h('div', { className: 'rssh-session-panel-rowWrap' },
      h('button', { type: 'button', className: 'rssh-session-panel-row rssh-session-panel-rowButton', 'data-rssh-panel-row': 'subagents', 'data-key': row.key,
        ...(row.source === 'tool' ? { 'data-source': 'tool' } : {}), title: details, 'aria-label': label, onClick: open },
        h('span', { className: 'rssh-session-panel-status', 'aria-hidden': true }, h(ui.StateDot, { state: row.statusDot })),
        h('span', { className: 'rssh-session-panel-text' }, row.title),
        h('span', { className: 'rssh-session-panel-trailing' }, row.time || row.status)),
      row.source !== 'tool' && canOpen ? h('button', { type: 'button', className: 'rssh-session-panel-rowAction',
        'data-rssh-panel-reveal': row.key, title: t('sessionPanel.showInConversation'),
        'aria-label': t('sessionPanel.showInConversation') + ': ' + row.title, onClick: () => revealSubagent(row.key) },
        h(NativeIcon, { name: 'chevron-right', size: 12 })) : null);
  }
  function renderSection(id, title, items, kind) {
    const open = !collapsed[id];
    const foldable = items.length > SECTION_FOLD_AT + 1;
    const shown = foldable && !expanded[id] ? items.slice(0, SECTION_FOLD_AT) : items;
    return h('section', { key: id, className: 'rssh-session-panel-section', 'data-rssh-panel-section': id },
      h('button', { type: 'button', className: 'rssh-session-panel-head', 'aria-expanded': open, 'aria-controls': bodyId(id), onClick: () => toggleSection(id) },
        h('span', { className: 'rssh-session-panel-chevron', 'aria-hidden': true }, h(NativeIcon, { name: open ? 'chevron-down' : 'chevron-right', size: 12 })),
        h('span', { className: 'rssh-session-panel-sectionTitle' }, title),
        h('span', { className: 'rssh-session-panel-count' }, String(items.length))),
      h('div', { id: bodyId(id), className: 'rssh-session-panel-body', hidden: !open },
        h('ul', { className: 'rssh-session-panel-list' }, shown.map(row => h('li', { key: row.key, className: 'rssh-session-panel-item' },
          kind === 'subagents' ? renderSubagentRow(row)
            : h('div', { className: 'rssh-session-panel-row', 'data-rssh-panel-row': 'background', 'data-key': row.key, title: backgroundDetails(row, t) },
              h('span', { className: 'rssh-session-panel-status', 'aria-hidden': true }, h(ui.StateDot, { state: row.dot })),
              h('span', { className: 'rssh-session-panel-text' }, row.title),
              h('span', { className: 'rssh-session-panel-trailing' }, row.status))))),
        foldable ? h('button', { type: 'button', className: 'rssh-session-panel-more', 'aria-expanded': !!expanded[id], onClick: () => toggleFold(id) },
          t(expanded[id] ? 'sessionPanel.showLess' : 'sessionPanel.showMore', { count: items.length - SECTION_FOLD_AT })) : null));
  }
  const subagents = rows.subagents, background = rows.background;
  return h('aside', { id: PANEL_ID, className: 'rssh-session-panel', 'data-rssh-session-panel': '', 'aria-label': t('sessionPanel.title') },
    subagents.length ? renderSection('subagents', t('sessionPanel.subagents'), subagents, 'subagents') : null,
    background.length ? renderSection('background', t('sessionPanel.background'), background, 'background') : null,
    !subagents.length && !background.length && ready ? h('p', { className: 'rssh-session-panel-empty' }, t('sessionPanel.empty')) : null);
}
