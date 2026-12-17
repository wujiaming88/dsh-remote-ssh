// The overview page — "炼丹炉", the Alchemy Furnace — and its entry in the sidebar's plugin list.
//
// The page watches every remote Session and every host of the plugin at once: what is running, what waits for a
// person, how each host stands, and what was done in the range chosen. Everything it shows was computed by the Host
// from what it already holds (lib/furnace.js); the page asks for the whole picture at a moment and draws it. It asks
// only while it is on screen, and for a host's processor, memory and disk it asks through the Host's own rules — never
// for a host with a Session running.
//
// Nothing is drawn until it is read: while the first answer is on its way the page shows bare outlines and no figure,
// and a figure the Host did not report is shown as "—", never as a zero. The chart is drawn with the page's own
// styles (furnace.css), as the context plugin does: its colours are the app's theme, so it follows the theme like the
// rest of the interface, and its values stay readable to whatever reads the page.
import React from 'react';
import { api, h, ui, useT, locale, NativeIcon, formatError } from './shared.js';
import { guarded } from './guard.js';
import { openSurface, openSidebar } from './sidebar-placement.js';
import { createFreshSession } from './session-setup-model.js';
import { formatCompactTokens } from './usage-model.js';
import { formatBytes } from './conversation-header-model.js';
import { messages } from './furnace-messages.js';
export { messages };
import { PANEL_ID, RANGES, takeSnapshot, takeResources, shouldReadResources, resourceBars, resourceView, chartModel, sparkline, averageTurn, tokenTotals,
  headerCounts, hostName, hostNames, rowSessionId, attentionItems, runningProgress, dayLabel, minutesAgo, agentOrder } from './furnace-model.js';

// How often the whole picture is read again while the page is on screen, and how often its elapsed times are redrawn.
const REFRESH_MS = 15 * 1000, TICK_MS = 1000;
// The colours that tell the Agents apart, each one the fallback of the theme variable of its index (furnace.css).
const AGENT_FALLBACKS = ['hsl(215 85% 56%)', 'hsl(160 62% 38%)', 'hsl(30 88% 52%)', 'hsl(272 58% 58%)', 'hsl(345 70% 56%)', 'hsl(50 80% 48%)', 'hsl(190 70% 48%)', 'hsl(320 60% 55%)', 'hsl(100 45% 45%)'];
const agentStyle = index => ({ '--fx-agent-color': `var(--fx-agent-${index % 5}, ${AGENT_FALLBACKS[index % AGENT_FALLBACKS.length]})` });
const timeText = ts => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const elapsedText = ms => { const total = Math.round(ms / 1000); return total < 60 ? `${total}s` : total < 3600 ? `${Math.floor(total / 60)}m ${total % 60}s` : `${Math.floor(total / 3600)}h ${Math.floor(total % 3600 / 60)}m`; };
const stopReasonText = (reason, t) => ['end_turn', 'error', 'cancelled', 'aborted'].includes(reason) ? t(`furnace.stopReason.${reason}`) : typeof reason === 'string' && reason ? reason : t('furnace.stopReason.other');

/** The page's mark in the plugin list: one of the app's own glyphs, drawn with the colour it is given. */
export function FurnaceIcon({ size = 20 }) {
  return h('span', { style: { display: 'grid', placeItems: 'center', width: size, height: size, color: 'inherit' }, 'aria-hidden': 'true' },
    h(NativeIcon, { name: 'sparkle', size: Math.max(15, size - 3) }));
}

const Dash = () => h('span', { 'data-missing': 'true' }, '—');

function RangeControl({ range, onChange, t }) {
  return h('div', { className: 'rssh-furnace-range', role: 'group', 'aria-label': t('furnace.rangeLabel') },
    RANGES.map(name => h('button', { key: name, type: 'button', 'aria-pressed': name === range, onClick: () => onChange(name) }, t(`furnace.range.${name}`))));
}

function Section({ title, children }) {
  return h('section', { className: 'rssh-furnace-section' }, h('h2', null, title), children);
}

function Skeleton() {
  return h('div', { 'aria-hidden': 'true' },
    h('div', { className: 'rssh-fx-skeleton', style: { width: '46%', height: 28 } }),
    h('div', { className: 'rssh-fx-skeleton', 'data-lines': 'block' }),
    h('div', { className: 'rssh-fx-skeleton', 'data-lines': 'block' }),
    h('div', { className: 'rssh-fx-skeleton', style: { width: '62%', height: 120 } }));
}

/** What needs a person: each row names the thing and opens its Session, or says why there is nothing to open. */
function Attention({ items, t, now, open }) {
  return h('div', { className: 'rssh-furnace-attention' }, items.map(item => {
    const detail = item.kind === 'waiting' && Number.isSafeInteger(item.since) ? t('furnace.attention.waitingDetail', { tool: item.waitingFor || '—', waiting: elapsedText(Math.max(0, now - item.since)) })
      : item.kind === 'failed' ? t('furnace.attention.failedDetail', { reason: stopReasonText(item.reason, t) }) : t('furnace.attention.unreachableDetail');
    const target = rowSessionId(item);
    return h('div', { key: `${item.kind}:${item.sessionId || item.profileId}`, className: 'rssh-furnace-attention-row', 'data-kind': item.kind },
      h('div', { className: 'rssh-furnace-attention-text' },
        h('span', { className: 'rssh-furnace-attention-kind' }, t(`furnace.attention.${item.kind}`)),
        h('span', { className: 'rssh-furnace-attention-title' }, item.kind === 'unreachable' ? hostName(item) : item.title || t('furnace.untitled')),
        h('span', { className: 'rssh-furnace-attention-detail' }, detail)),
      target ? h(ui.Button, { size: 'sm', variant: 'ghost', onClick: () => open(target) }, t('furnace.attention.open')) : null);
  }));
}

function ResourceRow({ name, part, t }) {
  const detail = part?.detail == null ? null : name === 'cpu' ? t('furnace.host.cores', { n: part.detail }) : formatBytes(part.detail);
  return h('div', { className: 'rssh-fx-row' },
    h('span', null, t(`furnace.host.${name}`)),
    h('div', { className: 'rssh-fx-bar', 'data-warn': name === 'disk' && part && part.percent >= 80 ? 'true' : 'false' }, part ? h('span', { style: { width: `${part.percent}%` } }) : null),
    part ? h('span', { className: 'rssh-fx-value', title: detail || undefined }, `${part.percent}%`) : h('span', { className: 'rssh-fx-value', 'data-missing': 'true' }, '—'));
}

/** One host: how it stands, its Sessions, its resources when they may be read, the turns of its last twelve hours, and its ways in. */
function HostCard({ host, held, workspaceId, t, now, onRefresh, onNewSession, onFiles, refreshing, actionError }) {
  const view = resourceView(host, held, now), metrics = view.metrics, bars = resourceBars(metrics);
  const readAt = Number.isSafeInteger(metrics?.at) ? minutesAgo(metrics.at, now) : null;
  // A host that cannot be reached is said so without being asked, and one with a Session running is not asked, whoever asks.
  const note = view.reason === 'unreachable' ? t('furnace.host.resources.unreachable') : view.reason === 'none' ? t('furnace.host.resources.none') : view.reason === 'busy' ? t('furnace.host.resources.busy')
    : view.reason === 'no_standing_connection' ? t('furnace.host.resources.no_standing_connection')
    : readAt !== null ? t('furnace.host.resources.readAt', { minutes: readAt }) : '';
  const minutes = minutesAgo(host.lastActivityAt, now);
  const lastActivity = host.state === 'online' ? t('furnace.host.lastActivityNow') : minutes !== null ? t('furnace.host.lastActivity', { minutes }) : '';
  const state = host.state === 'online' ? 'done' : host.state === 'unreachable' ? 'warning' : 'idle';
  return h('article', { className: 'rssh-furnace-host', 'data-state': host.state },
    h('div', { className: 'rssh-furnace-host-head' },
      h('span', { className: 'rssh-furnace-host-name', title: hostName(host) }, hostName(host)),
      host.host ? h('span', { className: 'rssh-furnace-host-address', title: host.host }, host.host) : null,
      h('span', { className: 'rssh-furnace-host-state', 'data-state': host.state }, h(ui.StateDot, { state, label: t(`furnace.host.state.${host.state}`) }), t(`furnace.host.state.${host.state}`))),
    h('div', { className: 'rssh-furnace-host-sessions' },
      h('span', null, t('furnace.host.sessions', host.sessions)),
      host.sessions.error ? h('span', { 'data-tone': 'error' }, t('furnace.host.errors', { n: host.sessions.error })) : null,
      lastActivity ? h('span', { className: 'rssh-furnace-cell-dim' }, lastActivity) : null),
    h('div', { className: 'rssh-fx-rows' },
      h(ResourceRow, { name: 'cpu', part: bars.cpu, t }), h(ResourceRow, { name: 'memory', part: bars.memory, t }), h(ResourceRow, { name: 'disk', part: bars.disk, t }),
      h('div', { className: 'rssh-furnace-host-resources-note' }, note)),
    h('div', { className: 'rssh-furnace-host-foot' },
      h('div', null,
        h('div', { className: 'rssh-fx-spark', role: 'img', 'aria-label': t('furnace.host.turns12h', { n: host.turnsToday }) },
          sparkline(host.hourly).map(hour => h('span', { key: hour.index, style: { height: `${Math.max(4, hour.percent)}%` } }))),
        h('div', { className: 'rssh-fx-spark-label' }, t('furnace.host.turns12h', { n: host.turnsToday }))),
      h('div', { className: 'rssh-furnace-host-actions' },
        h(ui.Button, { size: 'sm', variant: 'ghost', disabled: !workspaceId, title: workspaceId ? undefined : t('furnace.host.noWorkspace'),
          icon: h(NativeIcon, { name: 'plus-outline', size: 14 }), onClick: () => onNewSession(host) }, t('furnace.host.newSession')),
        h(ui.Button, { size: 'sm', variant: 'ghost', disabled: !host.latest, title: host.latest ? undefined : t('furnace.host.noSession'),
          icon: h(NativeIcon, { name: 'folder-open', size: 14 }), onClick: () => onFiles(host) }, t('furnace.host.files')),
        h(ui.Button, { size: 'sm', variant: 'ghost', 'aria-label': t('furnace.host.resources.refresh'), title: t('furnace.host.resources.refresh'), loading: refreshing,
          icon: h(NativeIcon, { name: 'refresh-outline', size: 14 }), onClick: () => onRefresh(host) }))),
    actionError ? h('div', { className: 'rssh-furnace-host-action-error', role: 'alert' }, actionError) : null);
}

function ContextMeter({ context }) {
  if (!context || context.percent === null) return h(Dash);
  return h('span', { className: 'rssh-fx-meter', title: `${formatCompactTokens(context.used)} / ${formatCompactTokens(context.size)}` },
    h('span', { className: 'rssh-fx-bar' }, h('span', { style: { width: `${context.percent}%` } })), h('span', { className: 'rssh-furnace-cell-dim' }, `${context.percent}%`));
}

function HostCell({ row, names, withAgent }) {
  const agent = row.agentLabel || row.agent || null;
  return h('span', { className: 'rssh-furnace-agent' },
    withAgent && agent ? h('span', { className: 'rssh-fx-agent-dot', style: agentStyle(agentOrder(row.agent)) }) : null,
    `${names.get(String(row.profileId)) || row.profileId || '—'}${agent ? ` · ${agent}` : ''}`);
}

function RunningTable({ rows, names, t, now, open }) {
  if (!rows.length) return h('div', { className: 'rssh-furnace-empty' }, t('furnace.running.empty'));
  return h('table', { className: 'rssh-furnace-table' },
    h('thead', null, h('tr', null, ['session', 'machine', 'status', 'doing', 'elapsed', 'context'].map(name => h('th', { key: name, scope: 'col' }, t(`furnace.col.${name}`))))),
    h('tbody', null, rows.map(row => {
      const target = rowSessionId(row), waiting = row.bucket === 'waiting';
      return h('tr', { key: row.sessionId, 'data-openable': target ? 'true' : 'false', onClick: target ? () => open(target) : undefined },
        h('td', { className: 'rssh-furnace-cell-main' }, row.title || t('furnace.untitled')),
        h('td', null, h(HostCell, { row, names, withAgent: true })),
        h('td', null, h('span', { className: 'rssh-furnace-state', 'data-tone': waiting ? 'waiting' : 'running' }, h(ui.StateDot, { state: waiting ? 'warning' : 'ongoing' }), t(`furnace.running.status.${row.bucket}`))),
        h('td', { className: 'rssh-furnace-cell-main' }, waiting ? t('furnace.running.waitingFor', { tool: row.waitingFor || '—' }) : row.tool || h(Dash)),
        h('td', null, runningProgress(row, now).elapsed || h(Dash)),
        h('td', null, h(ContextMeter, { context: row.context })));
    })));
}

function Tile({ label, value, detail, missing }) {
  return h('div', { className: 'rssh-furnace-tile' }, h('div', { className: 'rssh-furnace-tile-label' }, label),
    h('div', { className: 'rssh-furnace-tile-value', 'data-missing': missing ? 'true' : 'false' }, value), detail ? h('div', { className: 'rssh-furnace-tile-detail', title: detail }, detail) : null);
}

/** Six figures and the chart of turns by day and Agent; nothing where nothing was measured. */
function Statistics({ stats, t, range }) {
  const average = averageTurn(stats), tokens = tokenTotals(stats), chart = chartModel(stats), last = chart.days.length - 1;
  const noTokens = tokens.input === null && tokens.output === null;
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } },
    h('div', { className: 'rssh-furnace-tiles' },
      h(Tile, { label: t('furnace.stats.sessions'), value: stats.sessions }),
      h(Tile, { label: t('furnace.stats.turns'), value: stats.turns, detail: stats.failedTurns ? t('furnace.stats.failed', { n: stats.failedTurns }) : null }),
      h(Tile, { label: t('furnace.stats.average'), value: average || '—', missing: !average,
        detail: stats.durations ? `p50 ${elapsedText(stats.durations.medianMs)} · n = ${stats.durations.count}` : null }),
      h(Tile, { label: t('furnace.stats.asks'), value: stats.asks, detail: stats.asks ? t('furnace.stats.asksDetail', { count: stats.asks, wait: stats.waits ? elapsedText(stats.waits.averageMs) : '—' }) : null }),
      h(Tile, { label: t('furnace.stats.toolCalls'), value: stats.toolCalls }),
      h(Tile, { label: t('furnace.stats.tokens'), value: noTokens ? '—' : formatCompactTokens((tokens.input || 0) + (tokens.output || 0)), missing: noTokens,
        detail: noTokens ? null : `${t('furnace.stats.tokensDetail', { input: formatCompactTokens(tokens.input ?? 0), output: formatCompactTokens(tokens.output ?? 0) })} · ${stats.tokens.agents.join(' · ')}` })),
    h('div', { className: 'rssh-fx-chart', role: 'img', 'aria-label': `${t('furnace.chart.title')} · ${t(`furnace.range.${range}`)}` },
      chart.days.map((day, index) => h('div', { key: day.day, className: 'rssh-fx-day',
        title: `${dayLabel(day.day, index, last, t)} · ${t('furnace.chart.turns', { n: day.turns })} · ${t('furnace.chart.toolCalls', { n: day.toolCalls })}` },
        h('span', { className: 'rssh-fx-day-total' }, day.turns || ''),
        h('div', { className: 'rssh-fx-day-bar', style: { height: `${Math.max(2, day.turns / chart.max * 118)}px` } },
          day.shares.map(share => h('span', { key: share.agent, style: { height: `${share.percent}%`, ...agentStyle(share.index) }, title: `${share.agent} ${share.turns}` }))),
        h('span', { className: 'rssh-fx-day-label', 'data-today': index === last ? 'true' : 'false' }, dayLabel(day.day, index, last, t))))),
    chart.total ? h('div', { className: 'rssh-fx-legend', role: 'list' }, chart.agents.map(entry => h('span', { key: entry.agent, className: 'rssh-fx-legend-item', role: 'listitem', style: agentStyle(entry.index) },
      h('span', { className: 'rssh-fx-agent-dot' }), entry.agent))) : h('p', { className: 'rssh-furnace-note' }, t('furnace.chart.empty')));
}

function RecentTable({ rows, names, t, open }) {
  if (!rows.length) return h('div', { className: 'rssh-furnace-empty' }, t('furnace.recent.empty'));
  return h('table', { className: 'rssh-furnace-table' },
    h('thead', null, h('tr', null, [t('furnace.col.session'), t('furnace.col.machine'), t('furnace.col.status'), t('furnace.recent.ended', { time: '' }).trim(), t('furnace.recent.turns', { n: '' }).trim()]
      .map((title, index) => h('th', { key: index, scope: 'col' }, title)))),
    h('tbody', null, rows.map(row => {
      const target = rowSessionId(row);
      return h('tr', { key: row.sessionId, 'data-openable': target ? 'true' : 'false', onClick: target ? () => open(target) : undefined },
        h('td', { className: 'rssh-furnace-cell-main' }, row.title || t('furnace.untitled')),
        h('td', null, h(HostCell, { row, names, withAgent: false })),
        h('td', null, h('span', { className: 'rssh-furnace-state', 'data-tone': row.stopReason === 'error' ? 'error' : 'running' }, stopReasonText(row.stopReason, t))),
        h('td', null, `${t('furnace.recent.ended', { time: timeText(row.endedAt) })}${Number.isSafeInteger(row.durationMs) ? ` · ${t('furnace.recent.duration', { duration: elapsedText(row.durationMs) })}` : ''}`),
        h('td', { className: 'rssh-furnace-cell-dim' }, t('furnace.recent.turns', { n: row.turnsToday })));
    })));
}

/**
 * The page for one running plugin: the app's services are taken from its context once, here.
 * @param ctx  the plugin's client context: `layout` (which panel is on screen, and navigation), `uiSession`, `sessions`,
 *   `uiWorkspace` and `sidebarRight`
 */
export function createFurnacePage(ctx) {
  const open = dshSessionId => { try { ctx.uiWorkspace.openSession(dshSessionId); } catch { /* the app says why elsewhere */ } };
  const navigation = () => { const signal = ctx.layout.beginNavigation?.(); return { get aborted() { return signal?.aborted === true; } }; };
  function FurnacePage() {
    const t = useT();
    const visible = React.useSyncExternalStore(ctx.layout.panelInfo.subscribe, () => ctx.layout.panelInfo.getSnapshot().activePanelId === PANEL_ID);
    const viewed = React.useSyncExternalStore(ctx.uiSession.adapter.current.subscribe, () => ctx.uiSession.adapter.current.getSnapshot().key || '');
    const [range, setRange] = React.useState(RANGES.at(-1));
    const [attempt, setAttempt] = React.useState(0);
    const [snapshot, setSnapshot] = React.useState(null);
    const [failure, setFailure] = React.useState(null);
    const [resources, setResources] = React.useState({});
    const [actions, setActions] = React.useState({});
    const [now, setNow] = React.useState(() => Date.now());
    const held = React.useRef(resources), workspaces = React.useRef(new Map());
    held.current = resources;

    // The whole picture: read when the page comes on screen, every quarter of a minute while it stays there, when it
    // returns from the background, and when the person asks again. A read on its way when the page goes away is dropped
    // with whatever it would have shown. A failed read takes nothing away that was shown before.
    React.useEffect(() => {
      if (!visible) return;
      let alive = true, controller = null, reading = false;
      const load = async () => {
        if (reading) return;
        reading = true; controller = new AbortController();
        const result = await api('overviewSnapshot', { range }, controller.signal);
        reading = false;
        if (!alive) return;
        const taken = takeSnapshot(result);
        if (taken) { setSnapshot(taken); setFailure(null); } else setFailure(formatError(result));
      };
      void load();
      const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, REFRESH_MS);
      const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
      document.addEventListener('visibilitychange', onVisible);
      return () => { alive = false; clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); controller?.abort(); };
    }, [visible, range, attempt]);
    // Elapsed times are redrawn each second while the page is on screen, and not otherwise.
    React.useEffect(() => { if (!visible) return; const timer = setInterval(() => setNow(Date.now()), TICK_MS); return () => clearInterval(timer); }, [visible]);
    // Each host's resources, through the Host's rules, asked for at most once a minute for a host.
    React.useEffect(() => {
      if (!visible || !snapshot) return;
      let alive = true;
      for (const host of snapshot.hosts) {
        if (!shouldReadResources(host, held.current[host.id], Date.now())) continue;
        void api('overviewHostMetrics', { profileId: host.id }).then(result => {
          const taken = takeResources(result);
          if (!alive || !taken) return;
          setResources(current => ({ ...current, [host.id]: { ...taken, at: Date.now() } }));
        });
      }
      return () => { alive = false; };
    }, [visible, snapshot]);
    // The workspaces of each host, for the way into a new Session; read once each time the page comes on screen.
    React.useEffect(() => {
      if (!visible) return;
      let alive = true;
      void api('listWorkspaces', {}).then(result => {
        if (!alive || !Array.isArray(result?.workspaces)) return;
        const byHost = new Map();
        for (const workspace of result.workspaces) {
          const id = String(workspace.profileId || '');
          if (!byHost.has(id)) byHost.set(id, []);
          byHost.get(id).push(workspace);
        }
        workspaces.current = byHost;
      });
      return () => { alive = false; };
    }, [visible]);

    if (!visible && !snapshot) return null;
    const counts = snapshot ? headerCounts(snapshot) : null;
    const items = snapshot ? attentionItems(snapshot, viewed) : [];
    const names = hostNames(snapshot);
    const workspaceOf = host => workspaces.current.get(String(host.id))?.[0] || null;
    // What an action failed with, as words — an error object's own message when it has one.
    const report = (host, patch) => setActions(current => ({ ...current, [host.id]: { ...(current[host.id] || {}), ...patch,
      error: patch.error ? (patch.error.message || String(patch.error)) : patch.error === null ? null : current[host.id]?.error } }));
    const newSession = host => {
      const workspace = workspaceOf(host), workspaceId = workspace?.shellWorkspaceId || workspace?.id || null;
      if (!workspaceId) return report(host, { error: t('furnace.host.noWorkspace') });
      createFreshSession({ createSession: options => ctx.sessions.create(options), openSession: id => ctx.uiWorkspace.openSession(id), beginNavigation: navigation,
        changed: patch => report(host, patch) }).run(workspaceId);
    };
    const files = host => {
      const target = host.latest?.dshSessionId;
      if (!target) return report(host, { error: t('furnace.host.noSession') });
      open(target);
      openSurface(ctx.sidebarRight, 'remote-files', { sidebar: openSidebar(globalThis.document) });
    };
    const refresh = async host => {
      report(host, { refreshing: true, error: null });
      const result = await api('overviewHostMetrics', { profileId: host.id, refresh: true });
      const taken = takeResources(result);
      if (taken) setResources(current => ({ ...current, [host.id]: { ...taken, at: Date.now() } })); else report(host, { error: formatError(result) });
      report(host, { refreshing: false });
    };

    return h('main', { className: 'rssh-furnace', 'aria-label': t('furnace.title') },
      h('div', { className: 'rssh-furnace-inner' },
        h('header', { className: 'rssh-furnace-head' },
          h('h1', { className: 'rssh-furnace-title' }, t('furnace.title')),
          counts ? h('div', { className: 'rssh-furnace-counts' },
            h('span', { className: 'rssh-furnace-count' }, t('furnace.header.running', { n: counts.running })),
            h('span', { className: 'rssh-furnace-count', 'data-tone': counts.pending ? 'error' : undefined }, t('furnace.header.pending', { n: counts.pending })),
            h('span', { className: 'rssh-furnace-count' }, t('furnace.header.online', { n: counts.online }))) : null,
          h('span', { className: 'rssh-furnace-spacer' }),
          h(RangeControl, { range, onChange: setRange, t }),
          snapshot ? h('span', { className: 'rssh-furnace-updated' }, t('furnace.updated', { time: timeText(snapshot.generatedAt) })) : null),
        !snapshot ? h('div', { role: 'status', className: 'rssh-furnace-status', 'data-tone': failure ? 'error' : undefined },
          h(ui.StateDot, { state: failure ? 'warning' : 'ongoing' }),
          h('span', null, failure ? `${t('furnace.loadFailed')} ${failure}` : t('furnace.loading')),
          failure ? h(ui.Button, { size: 'sm', variant: 'ghost', onClick: () => setAttempt(value => value + 1) }, t('furnace.retry')) : null,
          failure ? null : h(Skeleton))
          : h(React.Fragment, null,
            snapshot.pending ? h('p', { className: 'rssh-furnace-note', role: 'status' }, t('furnace.pendingReading', { n: snapshot.pending })) : null,
            snapshot.stats?.unavailable ? h('p', { className: 'rssh-furnace-note' }, t('furnace.unavailable', { n: snapshot.stats.unavailable })) : null,
            items.length ? h(Section, { title: t('furnace.attention.title') }, h(Attention, { items, t, now, open })) : null,
            h(Section, { title: t('furnace.hosts.title') },
              snapshot.hosts.length ? h('div', { className: 'rssh-furnace-hosts' }, snapshot.hosts.map(host => h(HostCard, { key: host.id, host, held: held.current[host.id],
                workspaceId: workspaceOf(host) ? (workspaceOf(host).shellWorkspaceId || workspaceOf(host).id) : null, t, now, onRefresh: refresh, onNewSession: newSession, onFiles: files,
                refreshing: actions[host.id]?.refreshing === true, actionError: actions[host.id]?.error || null })))
                : h('div', { className: 'rssh-furnace-empty' }, t('furnace.noHosts'))),
            h(Section, { title: t('furnace.running.title') }, h(RunningTable, { rows: snapshot.running, names, t, now, open })),
            h(Section, { title: t('furnace.stats.title') }, snapshot.stats ? h(Statistics, { stats: snapshot.stats, t, range }) : null),
            h(Section, { title: t('furnace.recent.title') }, h(RecentTable, { rows: snapshot.recent, names, t, open })))));
  }
  return FurnacePage;
}

/** Registers the page in the app's main area and its entry in the sidebar's plugin list. */
export function installFurnace(ctx) {
  const { slots } = ctx;
  const Page = createFurnacePage(ctx);
  // Both are drawn through the guard, as everything handed to the app is: what fails is left out and said on the console,
  // and the rest of the page stays.
  slots.inject('main', () => slots.register({ name: 'main', key: PANEL_ID }, guarded(Page, error => { console.warn('[dsh-remote-ssh] overview page:', error?.message || error); })));
  slots.inject('sidebar.panellist', () => slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 12, label: () => locale.t('furnace.title') }, guarded(FurnaceIcon)));
}
