/**
 * The header of a conversation: what it is, what it is doing, and what can be
 * done with it.
 *
 * The title at the left, in the app's own title style, as wide as it is and no
 * wider than a long title needs. One small gap after it, what the Session, its
 * Agent and its host report, in three groups parted by one thin rule: the
 * Session's state as the app's own mark for it when it has one — a Session at
 * rest has none, as in the app's own header — with what it has running; the
 * use of its host and its round-trip latency, one item for each part that was read; and how long ago it
 * was last active. Then what can be done, as the app's own header does it:
 * icon controls of one size and one kind, in one order — a terminal, the files,
 * a new conversation in the same place, and last the menu the app gives a Session.
 * Each thing reported is drawn from what was reported, and nothing is drawn for
 * what was not (src/client/conversation-header-model.js).
 */
import React from 'react';
import { h, api, ui, useT, NativeIcon } from './shared.js';
import { headerStatus, runningSubagents, subagentName, backgroundTasks, metricsItems, timeAgo, moment, readingExpiresAt, createMetricsPoller, createReadingsMemory } from './conversation-header-model.js';
export { headerMessages as messages } from './conversation-header-model.js';

const NO_CLIENT = { subscribe: () => () => {}, getSnapshot: () => null };

/** What a Session's Agent has reported, as the conversation shows it; null while no conversation is reading it. */
export function useSessionSnapshot(client) {
  const source = client || NO_CLIENT;
  return React.useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);
}

/** The flat-list glyph of the app's Session panel toggle (DSH 0.4.0-rc.2 primitives, IconFlatListOutlineRegular). */
export function PanelToggleIcon() {
  return h('svg', { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeWidth: 1.2, 'aria-hidden': true },
    h('path', { d: 'M6 3.5h7.5M6 8h7.5M6 12.5h7.5' }),
    h('path', { d: 'M2.6 3.5h.01M2.6 8h.01M2.6 12.5h.01' }));
}

/** What each Session's host last said while its conversation was looked at; shown again at once while it is fresh. */
const readings = createReadingsMemory();

/**
 * What the host of a Session is using, read while the Session is looked at and
 * the page is on screen — and only then. What the host last said is all that is
 * shown, for as long as it is fresh: a reading that fails takes nothing off the
 * screen, and leaves when it is too old to speak for now. The host is asked no
 * more often than the interval; one that cannot be reached is asked later and
 * later, and the conversation shows what its host said last as soon as it is
 * looked at again.
 * @param active  whether the Session is looked at now
 * @param timing  how long to wait before the next reading, and how a reading's age is told; a test moves faster
 */
export function useHostMetrics({ sessionId, active, timing = {} }) {
  const [reading, setReading] = React.useState(() => (active && sessionId ? readings.recall(sessionId) : null));
  React.useEffect(() => {
    if (!sessionId || !active) return;
    const poller = createMetricsPoller({ ...timing, memory: readings, report: setReading, ask: signal => api('hostMetrics', { sessionId }, signal) });
    // A page kept in the background asks nothing; looked at again, the host is read at once if its reading would have been replaced by now.
    const onVisible = () => poller.resume();
    document.addEventListener('visibilitychange', onVisible);
    poller.start(sessionId);
    return () => { document.removeEventListener('visibilitychange', onVisible); poller.stop(); };
  }, [sessionId, active]);
  return active ? reading : null;
}

/** What the conversation reads of a Session, looked at without holding it: the pool tells when it comes to be or is retired. */
export function usePooledClient(clients, backend) {
  const peek = React.useCallback(() => backend?.sessionId ? clients?.peek(backend) || null : null, [clients, backend]);
  const subscribe = React.useCallback(notify => (clients?.subscribe ? clients.subscribe(notify) : () => {}), [clients]);
  return React.useSyncExternalStore(subscribe, peek, peek);
}

/**
 * The header of one Session's conversation, with what the Session reports
 * gathered for it. `active` is whether the conversation is on screen: the host
 * is read only then.
 */
export function ConversationBar({ title, sessionId, active, backend, clients, useRemoteSessionStatuses, useSessions, onTerminal, onFiles, newSession, timing, renderFactorySlot, openMenu, panelOpen, onTogglePanel }) {
  const client = usePooledClient(clients, backend);
  const snapshot = useSessionSnapshot(client);
  const statusEntry = useRemoteSessionStatuses(snapshot => snapshot.byId[sessionId]) || null;
  const updatedAt = useSessions(value => value.byId[sessionId]?.updatedAt) || 0;
  const metrics = useHostMetrics({ sessionId, active: !!(active && backend), timing });
  const hostRuntime = backend?.hostRuntime === true;
  const mode = backend ? (hostRuntime ? 'host-runtime' : 'remote') : undefined;
  return h(ConversationHeader, { title, sessionId, statusEntry, snapshot, updatedAt, metrics, mode, onTerminal: hostRuntime ? undefined : onTerminal, onFiles: hostRuntime ? undefined : onFiles, newSession, timing, renderFactorySlot, openMenu, panelOpen, onTogglePanel });
}

/** One thing reported about the Session: its icon, its value, the details on hover, and its name for what cannot see the icon. */
function Fact({ icon, item, title, label, children }) {
  return h('span', { className: 'rssh-header-fact', 'data-item': item || undefined, title: title || undefined, 'aria-label': label || undefined },
    icon ? h(NativeIcon, { name: icon, size: 14 }) : null, children);
}

/**
 * The header's background fact when the Agent reported what is running in the
 * background: the same compact fact, as a button that opens the app's anchored
 * dialog (ui.Menu, role="dialog") with one row per task — the app's StateDot for
 * its status, its title, and its status in secondary text. The dialog closes on
 * Escape, on a click outside, and on a second press of the button, as ui.Menu
 * provides. Without details the header keeps the read-only count (Fact).
 */
export function BackgroundTasksFact({ rows, label, title, t }) {
  const [open, setOpen] = React.useState(false);
  const onKeyDown = event => { if (open && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); } };
  const trigger = h('button', { type: 'button', className: 'rssh-header-fact rssh-header-background-trigger', 'data-item': 'background', title, 'aria-label': label, onKeyDown,
    onClick: () => setOpen(value => !value) }, h(NativeIcon, { name: 'queue-outline', size: 14 }), label);
  const list = h('ul', { className: 'rssh-header-background-list' },
    rows.map(row => h('li', { key: row.key, className: 'rssh-header-background-row', 'data-type': row.type || undefined,
      title: [row.detail || row.title, row.cwd ? t('acp.backgroundWorkingDirectory') + ': ' + row.cwd : null].filter(Boolean).join('\n') },
      h(ui.StateDot, { state: row.dot }),
      h('span', { className: 'rssh-header-background-row-text' },
        h('span', { className: 'rssh-header-background-row-title', title: row.detail || row.title }, row.title),
        h('span', { className: 'rssh-header-background-row-status' }, row.status)))));
  return h(ui.Menu, { open, onClose: () => setOpen(false), autoFocus: false, role: 'dialog', align: 'end', className: 'rssh-header-background-panel', 'aria-label': label, anchor: trigger },
    h('div', { className: 'rssh-header-background-card' },
      h('div', { className: 'rssh-header-background-title' }, t('acp.backgroundTitle')),
      list));
}

/**
 * The header itself. Everything it is given is what was reported; anything that
 * is null is left out.
 * @param title           the Session's title
 * @param sessionId       the Session
 * @param statusEntry     what the Session list knows of its state
 * @param snapshot        what its Agent reported, as the conversation shows it
 * @param updatedAt       when the Session was last active, in milliseconds
 * @param metrics         the last reading of its host
 * @param onTerminal      opens a remote terminal, where the app has one; undefined where it has none
 * @param onFiles         shows the files of the workspace
 * @param newSession      the control that starts a new conversation in the same place
 * @param timing          how old a reading may be to still be shown; a test shortens it
 * @param renderFactorySlot  the app's component factories, by name; `contextMenu.button` is asked for the Session's menu control
 * @param openMenu        where the app's button is not had, opens a menu for a target below an element (the app's context-menu service)
 */
export function ConversationHeader({ title, sessionId, statusEntry, snapshot, updatedAt, metrics, mode, onTerminal, onFiles, newSession, timing = {}, renderFactorySlot, openMenu, panelOpen = false, onTogglePanel }) {
  const t = useT();
  const modeIcon = mode === 'host-runtime' ? 'sparkle' : mode === 'remote' ? 'external-link' : null;
  const modeLabel = mode === 'host-runtime' ? t('header.modeHostRuntime') : mode === 'remote' ? t('header.modeRemote') : '';
  // The header looks again at what it states every quarter minute, so that the words of a moment keep up, and once more at
  // the moment a reading of the host grows too old. Each look reads the clock as it is then (`now` below): the time is never
  // kept from the look before. A reading is dated the moment its host answered, which is mostly between two looks; judged
  // against the time of the last look, it was taken for one dated ahead of this page and left out until the next look, so
  // the host's group vanished for a few seconds at reading after reading while the host answered every time.
  const [, look] = React.useState(0);
  React.useEffect(() => { const timer = setInterval(() => look(value => value + 1), 15000); return () => clearInterval(timer); }, []);
  // A reading of the host leaves at the moment it grows too old, not at the next quarter-minute.
  const expiresAt = readingExpiresAt(metrics, timing.maxAge);
  React.useEffect(() => {
    if (expiresAt === null) return;
    const timer = setTimeout(() => look(value => value + 1), Math.max(0, expiresAt - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [expiresAt]);
  const now = Date.now();
  const status = headerStatus(statusEntry, sessionId);
  const running = runningSubagents(snapshot?.items);
  const agentBackground = Number.isSafeInteger(statusEntry?.background) && statusEntry.background > 0 ? statusEntry.background : 0;
  const backgroundRows = backgroundTasks(snapshot?.items, sessionId, t);
  const backgroundCount = Math.max(backgroundRows.length, running.background.length, agentBackground);
  const backgroundLabel = backgroundCount === 1 ? t('header.backgroundTasksOne') : t('header.backgroundTasks', { count: backgroundCount });
  const host = metricsItems(metrics, t, now, timing.maxAge);
  const active = timeAgo(updatedAt, now, t);
  const created = snapshot?.binding?.createdAt;
  const [openingTerminal, setOpeningTerminal] = React.useState(false);
  const [terminalFailure, setTerminalFailure] = React.useState('');
  React.useEffect(() => {
    if (!terminalFailure) return;
    const timer = setTimeout(() => setTerminalFailure(''), 10000);
    return () => clearTimeout(timer);
  }, [terminalFailure]);
  const count = (list, one, many) => list.length === 1 ? t(one) : t(many, { count: list.length });
  const names = list => t('header.runningList', { names: list.map(subagentName).filter(Boolean).join(t('header.nameSeparator')) || '—' });
  const backgroundTitle = running.background.length ? names(running.background) : backgroundLabel;
  const backgroundFact = backgroundRows.length
    ? h(BackgroundTasksFact, { key: 'background', rows: backgroundRows, label: backgroundLabel, title: backgroundTitle, t })
    : backgroundCount ? h(Fact, { key: 'background', item: 'background', icon: 'queue-outline', title: backgroundTitle }, backgroundLabel) : null;
  const statusLabel = status ? t(status.label) : '';
  // The Session's menu, the last control of the header, as the app's own header keeps it (DSH 0.3.0-rc.1 dsh-client-ui-conversation/src/client/
  // skeleton/ConversationSession.tsx:218-224): the app's `contextMenu.button` over the app's `sessionHeader` menu, which the plugin registers this
  // conversation's actions on too (src/client/session-actions.js), beside what the app itself puts there. Where the app's button is not had, the
  // plugin's own control opens the same menu through the app's service; where the app's button finds nothing registered, it draws nothing.
  const more = { target: { kind: 'sessionHeader', value: { sessionId } }, label: t('header.more'), size: 'sm' };
  const menuControl = typeof renderFactorySlot === 'function' ? renderFactorySlot('contextMenu.button', more)
    : typeof openMenu === 'function' ? h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-header-control', 'aria-label': more.label, title: more.label, 'aria-haspopup': 'menu',
      onClick: event => { const rect = event.currentTarget.getBoundingClientRect(); openMenu(more.target, { x: rect.left, y: rect.bottom }); } },
      h(NativeIcon, { name: 'more', size: 15 })) : null;
  return h('header', { className: 'rssh-conversation-header', 'data-window-drag': '' },
    modeIcon ? h('span', { className: 'rssh-conversation-mode', role: 'img', 'aria-label': modeLabel, title: modeLabel, 'data-mode': mode }, h(NativeIcon, { name: modeIcon, size: 16 })) : null,
    h('span', { className: 'rssh-conversation-title', title: title || undefined }, title),
    // What is reported, in three groups. The first is the one to keep when the rest does not fit.
    h('div', { className: 'rssh-header-facts' },
      status || running.subagents.length || backgroundCount ? h('div', { className: 'rssh-header-group', 'data-group': 'state', key: 'state' },
        // The state is the app's own mark for it; its word is the mark's name, for what cannot see the mark.
        status ? h('span', { className: 'rssh-header-status', role: 'img', 'aria-label': statusLabel, title: statusLabel },
          status.dot ? h(ui.StateDot, { state: status.dot }) : h(NativeIcon, { name: status.icon, size: 14 })) : null,
        running.subagents.length ? h(Fact, { key: 'subagents', item: 'subagents', icon: 'users-outline', title: names(running.subagents) }, count(running.subagents, 'header.subagentsOne', 'header.subagents')) : null,
        backgroundFact) : null,
      host ? h('div', { className: 'rssh-header-group', 'data-group': 'host', key: 'host' },
        host.map(item => h(Fact, { key: item.key, item: item.key, icon: item.icon, title: item.detail },
          h('span', { className: 'rssh-header-fact-name' }, item.name), ' ', h('span', { className: 'rssh-header-fact-value' }, item.value)))) : null,
      // How long ago the conversation was last active — said in full to what cannot see the clock beside it; when it was created is said on hover.
      active ? h('div', { className: 'rssh-header-group', 'data-group': 'time', key: 'time' },
        h(Fact, { icon: 'clock-outline', label: t('header.updatedAt', { ago: active }), title: [t('header.updatedAtFull', { time: moment(updatedAt, now) }), Number.isFinite(created) ? t('header.createdAtFull', { time: moment(created, now) }) : ''].filter(Boolean).join('\n') }, active)) : null),
    // The ways into the workspace, from the left: a terminal only where the app has one, the files, and a new conversation in the same place;
    // then the Session's own menu, last.
    h('div', { className: 'rssh-header-actions' },
      terminalFailure ? h('span', { role: 'alert', className: 'rssh-header-notice' }, terminalFailure) : null,
      typeof onTogglePanel === 'function' ? h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-header-control rssh-header-panel-toggle', 'data-rssh-panel-toggle': '',
        'aria-label': t(panelOpen ? 'header.hideSessionPanel' : 'header.showSessionPanel'), title: t(panelOpen ? 'header.hideSessionPanel' : 'header.showSessionPanel'),
        'aria-expanded': !!panelOpen, 'aria-controls': panelOpen ? 'rssh-session-panel' : undefined, onClick: onTogglePanel }, h(PanelToggleIcon)) : null,
      onTerminal ? h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-header-control', 'aria-label': t('header.terminal'), title: t('header.terminal'), loading: openingTerminal,
        onClick: async () => {
          setTerminalFailure(''); setOpeningTerminal(true);
          try { await onTerminal(sessionId, message => setTerminalFailure(String(message || ''))); }
          finally { setOpeningTerminal(false); }
        } }, h(NativeIcon, { name: 'terminal', size: 15 })) : null,
      onFiles ? h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-header-control', 'aria-label': t('header.files'), title: t('header.files'), onClick: onFiles }, h(NativeIcon, { name: 'folder-open', size: 15 })) : null,
      newSession,
      menuControl));
}

/** The leading mark of a native DSH conversation, in the app's own header slot. */
export function NativeModeIcon() {
  const t = useT();
  return h('span', { className: 'rssh-conversation-mode', role: 'img', 'aria-label': t('header.modeNative'), title: t('header.modeNative') },
    h(NativeIcon, { name: 'folder', size: 16 }));
}
