// The overview page — the Activity Dashboard — and its entry in the sidebar's plugin list.
//
// The page watches every remote Session and every host of the plugin at once: what is running, what waits for a
// person, how each host stands, and what was done in the range chosen. Everything it shows was computed by the Host
// from what it already holds (lib/furnace.js); the page asks for the whole picture at a moment and draws it. It asks
// only while it is on screen, and for a host's processor, memory and disk it asks through the Host's own rules — never
// for a host with a Session running.
//
// Nothing is drawn until it is read: while the first answer is on its way the page shows bare outlines and no figure,
// and a figure the Host did not report is shown as "—", never as a zero. The charts are drawn with Chart.js using the
// page's theme colours; their legends, labels and live figures stay ordinary DOM text, so the values remain readable to
// whatever reads the page.
import React from 'react';
import { Chart, DoughnutController, ArcElement, BarController, BarElement, LineController, LineElement, PointElement, CategoryScale, LinearScale, Tooltip } from 'chart.js';
import { MatrixController, MatrixElement } from 'chartjs-chart-matrix';
import { api, h, ui, useT, locale, NativeIcon, formatError } from './shared.js';
import { guarded } from './guard.js';
import { AgentMark } from './agent-mark.js';
import { AGENT_ICON_NAMES, agentMark } from './agent-icon.js';
import { formatCompactTokens } from './usage-model.js';
import { formatBytes } from './conversation-header-model.js';
import { messages } from './furnace-messages.js';
export { messages };
import { PANEL_ID, RANGES, takeSnapshot, takeResources, shouldReadResources, resourceBars, resourceView, chartModel, turnHistogram, histogramTotal, histogramPeak, tokenTotals, tokenActivity, cacheHitRate, toolCallsPerTurn, breakdownRows,
  hostName, hostNames, hostStanding, rowSessionId, runningProgress, dayLabel, minutesAgo, agentOrder, pendingRetryDelay } from './furnace-model.js';

// The charts use only these controllers and the tooltip; legends, labels and the live data stay ordinary DOM text.
Chart.register(DoughnutController, ArcElement, BarController, BarElement, LineController, LineElement, PointElement, CategoryScale, LinearScale, Tooltip, MatrixController, MatrixElement);

// How often the whole picture is read again while the page is on screen, and how often its elapsed times are redrawn.
const REFRESH_MS = 15 * 1000, TICK_MS = 1000;
// The colours that tell the Agents apart, each one the fallback of the theme variable of its index (furnace.css).
const AGENT_FALLBACKS = ['hsl(215 85% 56%)', 'hsl(160 62% 38%)', 'hsl(30 88% 52%)', 'hsl(272 58% 58%)', 'hsl(345 70% 56%)', 'hsl(50 80% 48%)', 'hsl(190 70% 48%)', 'hsl(320 60% 55%)', 'hsl(100 45% 45%)'];
const agentColor = index => `var(--fx-agent-${index % 5}, ${AGENT_FALLBACKS[index % AGENT_FALLBACKS.length]})`;
const agentStyle = index => ({ '--fx-agent-color': agentColor(index) });
const timeText = ts => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const elapsedText = ms => { const total = Math.round(ms / 1000); return total < 60 ? `${total}s` : total < 3600 ? `${Math.floor(total / 60)}m ${total % 60}s` : `${Math.floor(total / 3600)}h ${Math.floor(total % 3600 / 60)}m`; };
const stopReasonText = (reason, t) => ['end_turn', 'error', 'cancelled', 'aborted'].includes(reason) ? t(`furnace.stopReason.${reason}`) : typeof reason === 'string' && reason ? reason : t('furnace.stopReason.other');

/** The Agent's mark where the dashboard would otherwise print its raw catalogue id. The name stays in the
 * accessible label and the hover title, so the icons are never the only way to tell the Agents apart. */
const agentDisplay = (agent, t) => !agent || agent === 'unknown' ? t('furnace.breakdown.unknown') : (AGENT_ICON_NAMES[agent] || agent);
function AgentGlyph({ agent, label }) {
  if (!agent || !agentMark(agent)) return h('span', { className: 'rssh-fx-agent-name' }, label);
  return h('span', { className: 'rssh-fx-agent-icon', role: 'img', 'aria-label': label, title: label, 'data-agent': agent },
    h(AgentMark, { agent }));
}

// One clock per page. Its value is handed to the few components that show moving relative times, so the tick does not
// redraw the statistics, the tables and the chart once a second while the reading itself has not changed.
const NowContext = React.createContext(0);
const useNow = () => React.useContext(NowContext);
// Charts paint their theme colours on a canvas; a theme switch rebuilds them, while the DOM text simply follows CSS.
const ThemeContext = React.createContext(0);
function NowTicker({ visible, children }) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!visible) return;
    const tick = () => { if (document.visibilityState === 'visible') setNow(Date.now()); };
    tick();
    const timer = setInterval(tick, TICK_MS);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  }, [visible]);
  return h(NowContext.Provider, { value: now }, children);
}

/** The page's mark in the plugin list: one of the app's own glyphs, drawn with the colour it is given. */
export function FurnaceIcon({ size = 20 }) {
  return h('span', { style: { display: 'grid', placeItems: 'center', width: size, height: size, color: 'inherit' }, 'aria-hidden': 'true' },
    h(NativeIcon, { name: 'sparkle', size: Math.max(15, size - 3) }));
}

const Dash = () => h('span', { 'data-missing': 'true' }, '—');

function Segmented({ options, value, onChange, label, words }) {
  return h('div', { className: 'rssh-furnace-range', role: 'group', 'aria-label': label },
    options.map((name, index) => h('button', { key: name, type: 'button', 'aria-pressed': name === value, onClick: () => onChange(name) }, words[index])));
}
const RangeControl = ({ range, onChange, t }) => h(Segmented, { options: RANGES, value: range, onChange, label: t('furnace.rangeLabel'),
  words: RANGES.map(name => t(`furnace.range.${name}`)) });

function Section({ title, children }) {
  return h('section', { className: 'rssh-furnace-section' }, h('h2', null, title), children);
}

function Skeleton() {
  // Outlines only, laid out like the host cards they stand in for: the answer does not replace a thin line with a page.
  return h('div', { 'aria-hidden': 'true', className: 'rssh-fx-skeleton-page' },
    h('div', { className: 'rssh-fx-skeleton', style: { width: '34%', height: 22 } }),
    h('div', { className: 'rssh-fx-skeleton-cards' }, [0, 1, 2].map(index => h('div', { key: index, className: 'rssh-fx-skeleton-card' },
      h('div', { className: 'rssh-fx-skeleton', style: { width: '58%', height: 16 } }),
      h('div', { className: 'rssh-fx-skeleton', style: { height: 5 } }),
      h('div', { className: 'rssh-fx-skeleton', style: { height: 5 } }),
      h('div', { className: 'rssh-fx-skeleton', style: { height: 5 } }),
      h('div', { className: 'rssh-fx-skeleton', style: { width: '44%', height: 22 } })))),
    h('div', { className: 'rssh-fx-skeleton', style: { width: '100%', height: 74 } }));
}

function ResourceRow({ name, part, t }) {
  const detail = part?.detail == null ? null : name === 'cpu' ? t('furnace.host.cores', { n: part.detail }) : formatBytes(part.detail);
  return h('div', { className: 'rssh-fx-row' },
    h('span', null, t(`furnace.host.${name}`)),
    h('div', { className: 'rssh-fx-bar', 'data-warn': name === 'disk' && part && part.percent >= 80 ? 'true' : 'false' }, part ? h('span', { style: { width: `${part.percent}%` } }) : null),
    part ? h('span', { className: 'rssh-fx-value', title: detail || undefined }, `${part.percent}%`) : h('span', { className: 'rssh-fx-value', 'data-missing': 'true' }, '—'));
}

const SESSION_TONE = { running: 'accent', waiting: 'warn', error: 'error' };

/** How one host's Sessions are spent: a proportion track with the same counts named under it. A Session that is waiting
 * is part of the track and named when it exists; the three ordinary states stay readable at zero. */
function SessionMix({ sessions, t }) {
  const counts = sessions || {};
  const all = [
    ['running', counts.running || 0, 'furnace.host.running'], ['waiting', counts.waiting || 0, 'furnace.host.waiting'],
    ['idle', counts.idle || 0, 'furnace.host.idle'], ['sleeping', counts.sleeping || 0, 'furnace.host.sleeping'],
    ['error', counts.error || 0, 'furnace.host.errors'],
  ].map(([key, count, message]) => ({ key, count, text: t(message, { n: count }) }));
  const legend = all.filter(item => item.count > 0 || ['running', 'idle', 'sleeping'].includes(item.key));
  return h(React.Fragment, null,
    h('div', { className: 'rssh-fx-session-track', role: 'img', 'aria-label': legend.map(item => item.text).join(' · ') },
      all.filter(item => item.count > 0).map(item => h('span', { key: item.key, className: 'rssh-fx-session-seg', 'data-state': item.key,
        style: { flexGrow: item.count }, title: item.text }))),
    h('div', { className: 'rssh-fx-session-legend' }, legend.map(item => h('span', { key: item.key, className: 'rssh-fx-chip',
      'data-tone': SESSION_TONE[item.key], 'data-state': item.key, 'data-zero': item.count === 0 ? 'true' : undefined }, item.text))));
}

/** The whole page’s activity in the chosen range as a Chart.js matrix card: left the scope and exact total, right
/** one rounded cell per hour of today so far or per day of the last seven days, with the counts written on them, */
/** a less-to-more legend, and first-to-now axis labels. */
function ActivityHeatmap({ activity, days = [], since, t }) {
  const histogram = turnHistogram(activity?.counts);
  if (!histogram.length) return null;
  const last = histogram.length - 1, isDay = activity.unit === 'day';
  const labels = histogram.map(bucket => isDay ? dayLabel(days[bucket.index] ?? '', bucket.index, last, t) : timeText(since + bucket.index * 3600000));
  const total = histogramTotal(histogram), peak = histogramPeak(histogram), range = isDay ? '7d' : 'today';
  const summary = t(`furnace.activity.summary.${range}`, { n: total });
  const spoken = histogram.filter(bucket => bucket.count > 0)
    .map(bucket => t('furnace.activity.at', { time: labels[bucket.index], n: bucket.count })).join(' · ');
  const levels = histogram.map(bucket => bucket.count === 0 ? 0 : Math.ceil(bucket.count / peak * 4));
  const chartKey = JSON.stringify([range, labels, histogram, levels, spoken, t('furnace.activity.title')]);
  return h('div', { className: 'rssh-fx-activity' },
    h('div', { className: 'rssh-fx-activity-summary' },
      h('span', { className: 'rssh-fx-activity-scope' }, t(`furnace.activity.scope.${range}`)),
      h('div', { className: 'rssh-fx-activity-total' }, h('strong', null, total), ' ', h('span', null, t('furnace.activity.unit'))),
      h('span', { className: 'rssh-fx-activity-note' }, t('furnace.activity.note'))),
    h('div', { className: 'rssh-fx-activity-body' },
      h('div', { className: 'rssh-fx-activity-legend', 'aria-hidden': 'true' },
        h('span', null, t('furnace.activity.less')),
        [0, 1, 2, 3, 4].map(level => h('span', { key: level, className: 'rssh-fx-activity-swatch', 'data-level': level })),
        h('span', null, t('furnace.activity.more'))),
      h(ChartCanvas, { className: 'rssh-fx-activity-plot', label: spoken ? summary + ' · ' + spoken : summary, chartKey, make: (canvas, onTooltip) => {
        const palette = chartPalette(canvas);
        const cellColors = [palette.zero, withAlpha(palette.primary, .16), withAlpha(palette.primary, .34), withAlpha(palette.primary, .58), palette.primary];
        const heatCounts = {
          id: 'activityHeatCounts',
          afterDatasetsDraw(chart) {
            const meta = chart.getDatasetMeta(0);
            if (!meta?.data) return;
            const ctx = chart.ctx;
            ctx.save();
            ctx.font = '600 13px ' + palette.font;
            ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            meta.data.forEach((cell, index) => {
              const count = histogram[index].count;
              if (!count) return;
              const center = cell.getCenterPoint();
              ctx.fillStyle = levels[index] === 4 ? palette.onColor : levels[index] === 3 ? palette.strong : palette.text;
              ctx.fillText(String(count), center.x, center.y);
            });
            ctx.restore();
          }
        };
        return {
          type: 'matrix',
          data: { datasets: [{ label: t('furnace.activity.title'), data: histogram.map(bucket => ({ x: bucket.index, y: 0, v: bucket.count })),
            backgroundColor: levels.map(level => cellColors[level]), width: ({ chart }) => Math.max(2, chart.chartArea.width / histogram.length - 4),
            height: ({ chart }) => Math.max(2, chart.chartArea.height - 6), borderRadius: 8 }] },
          options: { responsive: true, maintainAspectRatio: false, animation: false, layout: { padding: 0 }, font: { family: palette.font },
            scales: { x: { type: 'linear', min: -0.5, max: histogram.length - 0.5, offset: false, display: false }, y: { type: 'linear', min: -0.5, max: 0.5, display: false } },
            plugins: { legend: { display: false }, tooltip: { enabled: false, external: onTooltip, callbacks: {
              title: items => labels[items[0].dataIndex],
              label: context => t('furnace.chart.turns', { n: context.raw.v })
            } } } },
          plugins: [heatCounts]
        };
      } }),
      h('div', { className: 'rssh-fx-activity-axis', 'aria-hidden': 'true' },
        h('span', null, labels[0]), h('span', null, labels[Math.floor(last / 2)]), h('span', null, isDay ? labels[last] : t('furnace.activity.now')))));
}

/** One host: how it stands, its Sessions, and its resources when they may be read. */
function HostCard({ host, held, t, onRefresh, refreshing, actionError }) {
  const now = useNow();
  const standing = hostStanding(host, held);
  const view = resourceView(host, held, now), metrics = view.metrics, bars = resourceBars(metrics);
  const readAt = Number.isSafeInteger(metrics?.at) ? minutesAgo(metrics.at, now) : null;
  // A host that cannot be reached is said so — with ssh's words when it gave any — and one with a Session running is not asked, whoever asks.
  const note = view.reason === 'unreachable' ? (view.error ? t('furnace.host.resources.unreachableDetail', { error: view.error }) : t('furnace.host.resources.unreachable'))
    : view.reason === 'none' ? t('furnace.host.resources.none') : view.reason === 'busy' ? t('furnace.host.resources.busy')
    : readAt !== null ? (readAt < 1 ? t('furnace.host.resources.readNow') : t('furnace.host.resources.readAt', { minutes: readAt })) : '';
  const minutes = minutesAgo(host.lastActivityAt, now);
  const lastActivity = minutes === null ? ''
    : minutes < 1 ? t('furnace.host.lastActivityNow')
    : minutes < 60 ? t('furnace.host.lastActivity', { minutes })
    : minutes < 1440 ? t('furnace.host.lastActivityHours', { hours: Math.floor(minutes / 60) })
    : t('furnace.host.lastActivityDays', { days: Math.floor(minutes / 1440) });
  const state = standing === 'online' ? 'done' : standing === 'unreachable' ? 'warning' : 'idle';
  return h('article', { className: 'rssh-furnace-host', 'data-state': standing },
    h('div', { className: 'rssh-furnace-host-head' },
      h('div', { className: 'rssh-furnace-host-id' },
        h('span', { className: 'rssh-furnace-host-name', title: hostName(host) }, hostName(host)),
        host.host ? h('span', { className: 'rssh-furnace-host-address' }, host.host) : null),
      h('div', { className: 'rssh-furnace-host-head-actions' },
        h('span', { className: 'rssh-furnace-host-state', 'data-state': standing }, h(ui.StateDot, { state, label: t(`furnace.host.state.${standing}`) }), t(`furnace.host.state.${standing}`)),
        h(ui.Button, { size: 'sm', variant: 'ghost', 'aria-label': t('furnace.host.resources.refresh'), title: t('furnace.host.resources.refresh'), loading: refreshing,
          icon: h(NativeIcon, { name: 'refresh-outline', size: 14 }), onClick: () => onRefresh(host) }))),
    h('div', { className: 'rssh-furnace-host-sessions' },
      h(SessionMix, { sessions: host.sessions, t }),
      lastActivity ? h('span', { className: 'rssh-furnace-host-activity' }, lastActivity) : null),
    h('div', { className: 'rssh-fx-resources' },
      h('div', { className: 'rssh-fx-rows' },
        h(ResourceRow, { name: 'cpu', part: bars.cpu, t }), h(ResourceRow, { name: 'memory', part: bars.memory, t }), h(ResourceRow, { name: 'disk', part: bars.disk, t })),
      note ? h('div', { className: 'rssh-furnace-host-resources-note' }, note) : null),
    actionError ? h('div', { className: 'rssh-furnace-host-action-error', role: 'alert' }, actionError) : null);
}

function ContextMeter({ context }) {
  if (!context || context.percent === null) return h(Dash);
  return h('span', { className: 'rssh-fx-meter', title: `${formatCompactTokens(context.used)} / ${formatCompactTokens(context.size)}` },
    h('span', { className: 'rssh-fx-bar' }, h('span', { style: { width: `${context.percent}%` } })), h('span', { className: 'rssh-furnace-cell-dim' }, `${context.percent}%`));
}

function HostCell({ row, names, withAgent, t }) {
  const agent = withAgent ? row.agentLabel || (row.agent ? agentDisplay(row.agent, t) : null) : null;
  const host = names.get(String(row.profileId)) || row.profileId || '—';
  return h('span', { className: 'rssh-furnace-agent' },
    withAgent && agent ? h('span', { className: 'rssh-fx-agent-dot', 'aria-hidden': 'true', style: agentStyle(agentOrder(row.agent)) }) : null,
    h('span', null, `${host}${agent ? ' ·' : ''}`),
    agent ? h(AgentGlyph, { agent: row.agent, label: agent }) : null);
}

/** A Session's title: its whole text is in the page, kept to one line by the stylesheet; the app's tooltip shows the whole on hover. */
function SessionTitle({ title, t, className }) {
  const label = title || t('furnace.untitled');
  const classes = className ? `rssh-furnace-session-title ${className}` : 'rssh-furnace-session-title';
  if (!title) return h('span', { className: classes }, label);
  return h(ui.Tooltip, { label: title, side: 'top', align: 'start', delayMs: 500 }, h('span', { className: classes }, label));
}

function RunningTable({ rows, names, t, open }) {
  const now = useNow();
  if (!rows.length) return h('div', { className: 'rssh-furnace-empty' }, t('furnace.running.empty'));
  return h('table', { className: 'rssh-furnace-table' },
    h('thead', null, h('tr', null, ['session', 'machine', 'status', 'doing', 'elapsed', 'context'].map(name => h('th', { key: name, scope: 'col' }, t(`furnace.col.${name}`))))),
    h('tbody', null, rows.map(row => {
      const target = rowSessionId(row), waiting = row.bucket === 'waiting';
      return h('tr', { key: row.sessionId, 'data-openable': target ? 'true' : 'false', onClick: target ? () => open(target) : undefined },
        h('td', { className: 'rssh-furnace-cell-main' }, h(SessionTitle, { title: row.title, t })),
        h('td', null, h(HostCell, { row, names, withAgent: true, t })),
        h('td', null, h('span', { className: 'rssh-furnace-state', 'data-tone': waiting ? 'waiting' : 'running' }, h(ui.StateDot, { state: waiting ? 'warning' : 'ongoing' }), t(`furnace.running.status.${row.bucket}`))),
        h('td', { className: 'rssh-furnace-cell-main' }, waiting ? t('furnace.running.waitingFor', { tool: row.waitingFor || '—' }) : row.tool || h(Dash)),
        h('td', null, runningProgress(row, now).elapsed || h(Dash)),
        h('td', null, h(ContextMeter, { context: row.context })));
    })));
}

/** The metric name is plain text; its short explanation stays a hover or keyboard-focus tooltip. */
function StatLabel({ kind, label, t }) {
  const tip = label + ' · ' + t('furnace.stats.' + kind + 'Hint');
  return h(ui.Tooltip, { label: tip, side: 'top', align: 'center', delayMs: 400 },
    h('span', { className: 'rssh-furnace-tile-label', tabIndex: 0, 'aria-label': tip }, label));
}

/** Resolve a CSS colour to rgba(...) so Chart.js can paint graded heat cells on its canvas. */
export function withAlpha(color, alpha) {
  const value = String(color || '').trim();
  let match = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i), red, green, blue;
  if (match) {
    const hex = match[1].length === 3 ? match[1].replace(/./g, digit => digit + digit) : match[1];
    red = parseInt(hex.slice(0, 2), 16); green = parseInt(hex.slice(2, 4), 16); blue = parseInt(hex.slice(4, 6), 16);
  } else if ((match = value.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i))) {
    red = Number(match[1]); green = Number(match[2]); blue = Number(match[3]);
  } else if ((match = value.match(/^hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%/i))) {
    const hue = ((Number(match[1]) % 360) + 360) % 360, saturation = Number(match[2]) / 100, lightness = Number(match[3]) / 100;
    const chroma = saturation * Math.min(lightness, 1 - lightness);
    const channel = offset => { const k = (offset + hue / 30) % 12; return lightness - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
    red = 255 * channel(0); green = 255 * channel(8); blue = 255 * channel(4);
  } else return 'color-mix(in srgb, ' + value + ' ' + Math.round(alpha * 100) + '%, transparent)';
  return 'rgba(' + Math.round(red) + ', ' + Math.round(green) + ', ' + Math.round(blue) + ', ' + alpha + ')';
}

/** Chart.js paints on a canvas, where CSS variables do not resolve; read the current theme's values for each chart. */
function chartPalette(node) {
  const styles = getComputedStyle(node);
  const read = (name, fallback) => styles.getPropertyValue(name).trim() || fallback;
  const primary = read('--dsw-alias-state-business-primary', '#2f66f5');
  return {
    agent: index => read('--fx-agent-' + (index % 5), AGENT_FALLBACKS[index % AGENT_FALLBACKS.length]),
    primary,
    success: read('--dsw-alias-state-success-primary', primary),
    border: read('--dsw-alias-border-l1', '#e6e9ee'),
    text: read('--dsw-alias-label-secondary', '#5c6370'),
    strong: read('--dsw-alias-label-primary', '#1d2129'),
    muted: read('--dsw-alias-label-tertiary', '#8a919c'),
    onColor: read('--dsw-alias-label-on-color', '#ffffff'),
    warn: read('--dsw-alias-state-warn-primary', '#f0a020'),
    zero: read('--dsw-alias-interactive-bg-hover', '#f2f4f7'),
    font: styles.fontFamily || 'system-ui, sans-serif',
  };
}

/** Where a fixed chart tooltip sits: above the plot, or below it when there is no room above, clamped to the viewport.
 * The arrow stays near the hovered x while the box itself never leaves the viewport. */
export function placeChartTooltip({ x, plotTop, plotBottom, width, height, viewportWidth, viewportHeight, gap = 10, margin = 8 }) {
  const boxWidth = Math.max(0, Number(width) || 0), boxHeight = Math.max(0, Number(height) || 0);
  const viewWidth = Math.max(0, Number(viewportWidth) || 0), viewHeight = Math.max(0, Number(viewportHeight) || 0);
  const left = Math.min(Math.max(x - boxWidth / 2, margin), Math.max(margin, viewWidth - boxWidth - margin));
  const above = plotTop - boxHeight - gap, below = plotBottom + gap;
  let placement = 'top', top = above;
  if (above < margin) {
    if (below + boxHeight <= viewHeight - margin) { placement = 'bottom'; top = below; }
    else top = Math.min(Math.max(above, margin), Math.max(margin, viewHeight - boxHeight - margin));
  }
  const arrowX = Math.min(Math.max(x - left, 12), Math.max(12, boxWidth - 12));
  return { left: Math.round(left), top: Math.round(top), placement, arrowX: Math.round(arrowX) };
}

/** One Chart.js canvas for the page's current theme; it is rebuilt when its data or label changes. Chart.js paints
 * no tooltip on the canvas: an external handler raises a DOM card above the plot, so it is readable outside a tiny
 * ring, never clipped by the card, and uses the page's own theme instead of Chart.js's fixed dark box. */
function ChartCanvas({ label, chartKey, make, className }) {
  const canvasRef = React.useRef(null), tipRef = React.useRef(null);
  const [tip, setTip] = React.useState(null);
  const theme = React.useContext(ThemeContext);
  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    setTip(null);
    const onTooltip = ({ chart, tooltip }) => {
      if (!tooltip || tooltip.opacity === 0 || !Array.isArray(tooltip.body) || !tooltip.body.length) { setTip(null); return; }
      const rect = chart.canvas.getBoundingClientRect();
      const area = chart.chartArea || { left: 0, right: rect.width, top: 0, bottom: rect.height };
      const donut = chart.config.type === 'doughnut';
      const x = donut ? rect.left + rect.width / 2 : rect.left + (Number.isFinite(tooltip.caretX) ? tooltip.caretX : (area.left + area.right) / 2);
      const plotTop = rect.top + (donut ? 0 : (Number.isFinite(area.top) ? area.top : 0));
      const plotBottom = rect.top + (donut ? rect.height : (Number.isFinite(area.bottom) ? area.bottom : rect.height));
      const title = Array.isArray(tooltip.title) ? tooltip.title.join(' ') : '';
      const rows = tooltip.body.map(body => {
        const text = (body.lines || []).join(' '), at = text.lastIndexOf(' · ');
        const raw = body.colors?.[0]?.backgroundColor, color = Array.isArray(raw) ? raw[0] : raw;
        return { label: at > 0 ? text.slice(0, at) : text, value: at > 0 ? text.slice(at + 3) : '',
          color: typeof color === 'string' && color && color !== 'transparent' ? color : null };
      }).filter(row => row.label || row.value);
      if (!title && !rows.length) { setTip(null); return; }
      setTip({ title, rows, x, plotTop, plotBottom });
    };
    const chart = new Chart(canvas, make(canvas, onTooltip));
    return () => chart.destroy();
  }, [chartKey, theme, label]);
  // A tooltip is anchored to a point on the page; scrolling or resizing makes that point stale, so withdraw it.
  React.useEffect(() => {
    if (!tip) return undefined;
    const hide = () => setTip(null);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => { window.removeEventListener('scroll', hide, true); window.removeEventListener('resize', hide); };
  }, [tip]);
  React.useLayoutEffect(() => {
    const el = tipRef.current;
    if (!tip || !el) return undefined;
    let raised = false;
    if (typeof el.showPopover === 'function') { try { el.showPopover(); raised = true; } catch {} }
    const box = el.getBoundingClientRect();
    const placed = placeChartTooltip({ x: tip.x, plotTop: tip.plotTop, plotBottom: tip.plotBottom,
      width: box.width, height: box.height, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight });
    el.style.left = placed.left + 'px'; el.style.top = placed.top + 'px';
    el.style.setProperty('--fx-tip-arrow-x', placed.arrowX + 'px');
    el.dataset.placement = placed.placement;
    el.style.visibility = 'visible';
    return () => { if (raised) { try { el.hidePopover(); } catch {} } };
  }, [tip]);
  return h('div', { className, role: 'img', 'aria-label': label },
    h('canvas', { ref: canvasRef, 'aria-hidden': 'true' }),
    tip ? h('div', { ref: tipRef, className: 'rssh-fx-tooltip', popover: 'manual', role: 'tooltip', style: { visibility: 'hidden' } },
      tip.title ? h('div', { className: 'rssh-fx-tooltip-title' }, tip.title) : null,
      tip.rows.length ? h('div', { className: 'rssh-fx-tooltip-rows' }, tip.rows.map((row, index) =>
        h('div', { key: index, className: 'rssh-fx-tooltip-row' },
          h('span', { className: row.color ? 'rssh-fx-tooltip-swatch' : 'rssh-fx-tooltip-swatch rssh-fx-tooltip-swatch-empty',
            'aria-hidden': 'true', style: row.color ? { background: row.color } : undefined }),
          h('span', { className: 'rssh-fx-tooltip-label' }, row.label),
          row.value ? h('span', { className: 'rssh-fx-tooltip-value' }, row.value) : null))) : null) : null);
}

/** A part-to-whole doughnut: Chart.js draws the slices, while its legend stays readable DOM text beside it. */
function Donut({ parts, label }) {
  const chartKey = JSON.stringify(parts.map(part => [part.key, part.value, part.display, part.name, part.index ?? null, part.tone ?? null]));
  return h(ChartCanvas, { className: 'rssh-fx-donut', label, chartKey, make: (canvas, onTooltip) => {
    const palette = chartPalette(canvas);
    const total = parts.reduce((sum, part) => sum + part.value, 0);
    const colors = parts.map(part => part.tone === 'primary' ? palette.primary : part.tone === 'success' ? palette.success : palette.agent(part.index));
    return {
      type: 'doughnut',
      data: { labels: parts.map(part => part.name), datasets: [{ data: parts.map(part => part.value), backgroundColor: colors, borderWidth: 0, borderRadius: 2,
        spacing: parts.length > 1 ? 2 : 0, hoverOffset: 2 }] },
      options: { responsive: true, maintainAspectRatio: false, animation: false, cutout: '70%', font: { family: palette.font },
        plugins: { legend: { display: false }, tooltip: { enabled: false, external: onTooltip, callbacks: {
          title: items => parts[items[0].dataIndex].name,
          label: context => { const part = parts[context.dataIndex]; return part.display + ' · ' + Math.round(part.value / total * 100) + '%'; }
        } } } }
    };
  } });
}

function DonutLegend({ parts }) {
  return h('div', { className: 'rssh-fx-donut-legend' }, parts.map(part =>
    h('span', { key: part.key, className: 'rssh-fx-donut-key' },
      h('span', { className: 'rssh-fx-donut-dot', 'aria-hidden': 'true', style: { background: part.color } }),
      part.agent ? h(AgentGlyph, { agent: part.agent, label: part.name }) : h('span', { className: 'rssh-fx-donut-name' }, part.name),
      h('span', { className: 'rssh-fx-donut-count' }, part.display))));
}

function shareSummary(label, parts) {
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  return label + ' · ' + parts.map(part => part.name + ' ' + Math.round(part.value / total * 100) + '%').join(' · ');
}

/** The slices a field has by Agent, from the same rows the breakdown table uses. Nothing to show means no ring. */
function AgentShare({ rows, field, label, t }) {
  const parts = rows.filter(row => row[field] > 0).map(row => { const index = agentOrder(row.key); return { key: row.key, value: row[field], display: String(row[field]),
    name: agentDisplay(row.key, t), agent: row.key, color: agentColor(index), index }; })
    .sort((left, right) => right.value - left.value || (left.key < right.key ? -1 : 1));
  if (!parts.length) return null;
  return h('div', { className: 'rssh-fx-donut-wrap' },
    h(Donut, { parts, label: shareSummary(label, parts) }), h(DonutLegend, { parts }));
}

/** One token part by Agent, on the other rings' Agent colours and a compact-token legend. */
function TokenAgentShare({ rows, field, label, t }) {
  const parts = rows.map(row => { const index = agentOrder(row.key); return { key: row.key, value: row.tokens[field], display: formatCompactTokens(row.tokens[field]),
    name: agentDisplay(row.key, t), agent: row.key, color: agentColor(index), index }; })
    .filter(part => part.value > 0)
    .sort((left, right) => right.value - left.value || (left.key < right.key ? -1 : 1));
  if (!parts.length) return null;
  return h('div', { className: 'rssh-fx-donut-wrap' },
    h(Donut, { parts, label: shareSummary(label, parts) }), h(DonutLegend, { parts }));
}

/** Cache reads are hits; uncached input and cache writes are misses. A ring appears only when a cache read was reported. */
function CacheHitShare({ tokens, label, t }) {
  if (tokens.cachedRead === null) return null;
  const missed = (tokens.input ?? 0) + (tokens.cachedWrite ?? 0);
  const parts = [
    { key: 'hit', value: tokens.cachedRead, display: formatCompactTokens(tokens.cachedRead), name: t('furnace.stats.cacheHitPart.hit'),
      color: 'var(--dsw-alias-state-success-primary, var(--dsw-alias-state-business-primary))', tone: 'success' },
    { key: 'miss', value: missed, display: formatCompactTokens(missed), name: t('furnace.stats.cacheHitPart.miss'),
      color: 'var(--dsw-alias-state-business-primary)', tone: 'primary' }
  ].filter(part => part.value > 0);
  if (!parts.length) return null;
  return h('div', { className: 'rssh-fx-donut-wrap' },
    h(Donut, { parts, label: shareSummary(label, parts) }), h(DonutLegend, { parts }));
}

/** The turn-duration distribution: P50 and P90 bars on one scale, not an average stretched by the longest turn. */
function DurationQuantiles({ durations, label }) {
  const median = durations?.medianMs, p90 = durations?.p90Ms;
  if (!Number.isFinite(median) || !Number.isFinite(p90) || p90 <= 0) return null;
  return h(ChartCanvas, { className: 'rssh-fx-duration', label, chartKey: JSON.stringify([median, p90, label]), make: canvas => {
    const palette = chartPalette(canvas);
    return {
      type: 'bar',
      data: { labels: ['P50', 'P90'], datasets: [{ data: [median, p90],
        backgroundColor: [palette.primary, withAlpha(palette.primary, .42)], borderWidth: 0, borderRadius: 3, barPercentage: .58 }] },
      options: { indexAxis: 'y', responsive: true, maintainAspectRatio: false, animation: false, font: { family: palette.font },
        scales: { x: { beginAtZero: true, max: p90, display: false }, y: { grid: { display: false }, border: { display: false },
          ticks: { color: palette.text, font: { size: 11 } } } },
        plugins: { legend: { display: false }, tooltip: { enabled: false } } }
    };
  } });
}

function Tile({ kind, label, t, value, detail, missing, visual }) {
  return h('div', { className: 'rssh-furnace-tile', 'data-kind': kind }, h(StatLabel, { kind, label, t }),
    h('div', { className: 'rssh-furnace-tile-value', 'data-missing': missing ? 'true' : 'false' }, value),
    detail ? h('div', { className: 'rssh-furnace-tile-detail', title: detail }, detail) : null,
    visual ? h('div', { className: 'rssh-fx-stat-visual' }, visual) : null);
}

/** The range's turns by day and Agent: Chart.js draws the stacked bars, axes and tooltips, while the title and
 * Agent legend stay DOM text. A small Chart.js plugin writes each day's total just above its bar. */
function DailyChart({ chart, t, range }) {
  if (!chart.total || !chart.agents.length) return h('p', { className: 'rssh-furnace-note' }, t('furnace.chart.empty'));
  const labels = chart.days.map((day, index) => dayLabel(day.day, index, chart.days.length - 1, t));
  const chartLabel = t('furnace.chart.title') + ' · ' + t('furnace.range.' + range);
  const chartKey = JSON.stringify([labels, chart.days.map(day => [day.turns, day.toolCalls, day.segments]), chart.agents]);
  return h('div', { className: 'rssh-fx-daily' },
    h('div', { className: 'rssh-fx-daily-head' },
      h('h3', { className: 'rssh-fx-subtitle' }, t('furnace.chart.title')),
      h('div', { className: 'rssh-fx-legend', role: 'list' }, chart.agents.map(entry => h('span', { key: entry.agent, className: 'rssh-fx-legend-item', role: 'listitem', style: agentStyle(entry.index) },
        h('span', { className: 'rssh-fx-agent-dot', 'aria-hidden': 'true' }), h(AgentGlyph, { agent: entry.agent, label: agentDisplay(entry.agent, t) }))))),
    h(ChartCanvas, { className: 'rssh-fx-chart', label: chartLabel, chartKey, make: (canvas, onTooltip) => {
      const palette = chartPalette(canvas);
      const totals = chart.days.map(day => day.turns);
      const totalLabels = {
        id: 'dailyTurnTotals',
        afterDatasetsDraw(context) {
          const ctx = context.ctx, scale = context.scales.y, first = context.getDatasetMeta(0).data;
          ctx.save();
          ctx.font = '600 11px ' + palette.font;
          ctx.fillStyle = palette.text; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
          totals.forEach((total, index) => { if (total > 0 && first[index]) ctx.fillText(String(total), first[index].x, scale.getPixelForValue(total) - 4); });
          ctx.restore();
        }
      };
      return {
        type: 'bar',
        data: { labels, datasets: chart.agents.map(entry => ({ label: agentDisplay(entry.agent, t),
          data: chart.days.map(day => (day.segments.find(segment => segment.agent === entry.agent)?.turns) || 0),
          backgroundColor: palette.agent(entry.index), borderWidth: 0, borderRadius: 3, borderSkipped: false,
          barPercentage: 0.62, categoryPercentage: 0.72 })) },
        options: { responsive: true, maintainAspectRatio: false, animation: false, font: { family: palette.font },
          interaction: { mode: 'index', intersect: false },
          scales: { x: { stacked: true, grid: { display: false }, border: { display: false }, ticks: { color: palette.muted, font: { size: 11 } } },
            y: { stacked: true, beginAtZero: true, grace: '12%', border: { display: false }, grid: { color: palette.border }, ticks: { color: palette.muted, precision: 0, font: { size: 11 } } } },
          plugins: { legend: { display: false }, tooltip: { enabled: false, external: onTooltip, callbacks: {
            title: items => { const index = items[0].dataIndex; return labels[index] + ' · ' + t('furnace.chart.turns', { n: chart.days[index].turns }) + ' · ' + t('furnace.chart.toolCalls', { n: chart.days[index].toolCalls }); },
            label: context => context.dataset.label + ' · ' + t('furnace.chart.turns', { n: context.raw })
          } } }
        },
        plugins: [totalLabels]
      };
    } })
  );
}

/** The range's token use over its own time buckets: input and output stack on the left axis, while a large cache
 * read is a line on its own right axis instead of flattening them. Unreported buckets stay gaps, never zero bars. */
function TokenTimeline({ activity, days = [], since, t }) {
  const buckets = tokenActivity(activity);
  if (!buckets.length) return null;
  const shows = { input: buckets.some(bucket => bucket.input !== null), output: buckets.some(bucket => bucket.output !== null),
    cachedRead: buckets.some(bucket => bucket.cachedRead !== null) };
  if (!shows.input && !shows.output && !shows.cachedRead) return h('p', { className: 'rssh-furnace-note' }, t('furnace.tokenChart.empty'));
  const isDay = activity.unit === 'day', range = isDay ? '7d' : 'today', last = buckets.length - 1;
  const labels = buckets.map((_, index) => isDay ? dayLabel(days[index] ?? '', index, last, t) : timeText(since + index * 3600000));
  const title = t('furnace.tokenChart.title'), chartLabel = title + ' · ' + t('furnace.range.' + range);
  const chartKey = JSON.stringify([range, labels, buckets, shows]);
  const legend = [
    shows.input ? { field: 'input', text: t('furnace.stats.inputTokens'), kind: 'bar', color: 'var(--dsw-alias-state-business-primary, #2f66f5)' } : null,
    shows.output ? { field: 'output', text: t('furnace.stats.outputTokens'), kind: 'bar', color: 'var(--dsw-alias-state-success-primary, #2fa86a)' } : null,
    shows.cachedRead ? { field: 'cachedRead', text: t('furnace.tokenChart.cacheReadAxis'), kind: 'line', color: 'var(--dsw-alias-state-warn-primary, #f0a020)' } : null
  ].filter(Boolean);
  return h('div', { className: 'rssh-fx-daily rssh-fx-token-usage' },
    h('div', { className: 'rssh-fx-daily-head' },
      h('div', { className: 'rssh-fx-token-head' }, h('h3', { className: 'rssh-fx-subtitle' }, title),
        h('span', { className: 'rssh-fx-token-scope' }, t('furnace.range.' + range))),
      h('div', { className: 'rssh-fx-legend rssh-fx-token-legend', role: 'list' }, legend.map(item => h('span', { key: item.field,
        className: 'rssh-fx-token-legend-item', role: 'listitem' },
        h('span', { className: 'rssh-fx-token-mark', 'data-kind': item.kind, style: item.kind === 'line' ? { color: item.color } : { background: item.color } }), item.text)))),
    h(ChartCanvas, { className: 'rssh-fx-chart rssh-fx-token-chart', label: chartLabel, chartKey, make: (canvas, onTooltip) => {
      const palette = chartPalette(canvas), colors = { input: palette.primary, output: palette.success, cachedRead: palette.warn };
      const datasets = ['input', 'output'].filter(field => shows[field]).map(field => ({ type: 'bar', label: t('furnace.stats.' + field + 'Tokens'),
        data: buckets.map(bucket => bucket[field]), backgroundColor: colors[field], borderWidth: 0, borderRadius: 3, borderSkipped: false,
        stack: 'tokens', barPercentage: 0.62, categoryPercentage: 0.72 }));
      if (shows.cachedRead) datasets.push({ type: 'line', label: t('furnace.tokenChart.cacheReadAxis'),
        data: buckets.map(bucket => bucket.cachedRead), yAxisID: 'y1', borderColor: colors.cachedRead, backgroundColor: colors.cachedRead,
        borderWidth: 2, pointRadius: 2, pointHoverRadius: 3, pointBackgroundColor: colors.cachedRead, tension: 0.3, spanGaps: true, fill: false });
      return { type: 'bar', data: { labels, datasets },
        options: { responsive: true, maintainAspectRatio: false, animation: false, font: { family: palette.font },
          interaction: { mode: 'index', intersect: false },
          scales: { x: { stacked: true, grid: { display: false }, border: { display: false }, ticks: { color: palette.muted, font: { size: 11 }, autoSkip: true, maxRotation: 0 } },
            y: { stacked: true, beginAtZero: true, grace: '12%', border: { display: false }, grid: { color: palette.border },
              ticks: { color: palette.muted, font: { size: 11 }, callback: value => formatCompactTokens(value) } },
            ...(shows.cachedRead ? { y1: { position: 'right', beginAtZero: true, grace: '12%', border: { display: false }, grid: { display: false },
              ticks: { color: palette.muted, font: { size: 11 }, maxTicksLimit: 4, callback: value => formatCompactTokens(value) } } } : {}) },
          plugins: { legend: { display: false }, tooltip: { enabled: false, external: onTooltip, callbacks: {
            title: items => labels[items[0].dataIndex],
            label: context => context.dataset.label + ' · ' + formatCompactTokens(context.raw) } } } } };
    } })
  );
}

/** Twelve figures in two rows: activity and reliability, then token use and per-turn efficiency; nothing where nothing was measured. */
function Statistics({ stats, t, range, activity, since }) {
  const [by, setBy] = React.useState('agent');
  const tokens = tokenTotals(stats), chart = chartModel(stats), last = chart.days.length - 1;
  const rows = breakdownRows(stats, by);
  const agentRows = breakdownRows(stats, 'agent');
  const mostTurns = Math.max(1, ...rows.map(row => row.turns));
  const shared = field => h(AgentShare, { rows: agentRows, field, label: t(`furnace.stats.${field}`), t });
  const tokenShared = (field, label) => h(TokenAgentShare, { rows: agentRows, field, label, t });
  const words = { agent: t('furnace.breakdown.byAgent'), model: t('furnace.breakdown.byModel') };
  const dash = h(Dash);
  const durations = stats.durations;
  const medianMs = durations?.medianMs, p90Ms = durations?.p90Ms;
  const durationText = Number.isFinite(medianMs) ? elapsedText(medianMs) : null;
  const quantiles = Number.isFinite(medianMs) && Number.isFinite(p90Ms);
  const durationLabel = quantiles ? t('furnace.stats.durationRange', { median: durationText, p90: elapsedText(p90Ms), n: durations.count }) : null;
  const failed = Number.isFinite(stats.failedTurns) ? stats.failedTurns : null;
  const failureRate = failed !== null && stats.turns > 0 ? (failed / stats.turns * 100).toFixed(1) : null;
  const ttft = stats.ttft;
  const callsPerTurn = toolCallsPerTurn(stats);
  const hitRate = cacheHitRate(stats);
  const tps = Number.isFinite(stats.tps) ? stats.tps : null;
  const tokenTile = (kind, field) => {
    const value = tokens[field], label = t(`furnace.stats.${kind}`);
    return h(Tile, { kind, label, t, value: value === null ? dash : formatCompactTokens(value), missing: value === null, visual: tokenShared(field, label) });
  };
  return h('div', { className: 'rssh-furnace-stats' },
    h('div', { className: 'rssh-furnace-tiles' },
      h(Tile, { kind: 'sessions', label: t('furnace.stats.sessions'), t, value: stats.sessions, visual: shared('sessions') }),
      h(Tile, { kind: 'turns', label: t('furnace.stats.turns'), t, value: stats.turns, visual: shared('turns') }),
      h(Tile, { kind: 'duration', label: t('furnace.stats.duration'), t, value: durationText || dash, missing: !durationText,
        detail: quantiles ? t('furnace.stats.durationDetail', { p90: elapsedText(p90Ms), n: durations.count }) : null,
        visual: durationLabel ? h(DurationQuantiles, { durations, label: durationLabel }) : null }),
      h(Tile, { kind: 'toolCalls', label: t('furnace.stats.toolCalls'), t, value: stats.toolCalls, visual: shared('toolCalls') }),
      h(Tile, { kind: 'failedTurns', label: t('furnace.stats.failedTurns'), t, value: failed === null ? dash : failed, missing: failed === null,
        detail: failureRate !== null ? t('furnace.stats.failedDetail', { rate: failureRate }) : null }),
      h(Tile, { kind: 'ttft', label: t('furnace.stats.ttft'), t, value: ttft ? elapsedText(ttft.averageMs) : dash, missing: !ttft,
        detail: ttft ? t('furnace.stats.ttftDetail', { median: elapsedText(ttft.medianMs), n: ttft.count }) : null }),
      tokenTile('inputTokens', 'input'),
      tokenTile('outputTokens', 'output'),
      h(Tile, { kind: 'cacheRead', label: t('furnace.stats.cacheRead'), t, value: tokens.cachedRead === null ? dash : formatCompactTokens(tokens.cachedRead), missing: tokens.cachedRead === null,
        detail: tokens.cachedWrite !== null && tokens.cachedWrite > 0 ? t('furnace.stats.cacheWrite', { n: formatCompactTokens(tokens.cachedWrite) }) : null,
        visual: tokenShared('cachedRead', t('furnace.stats.cacheRead')) }),
      h(Tile, { kind: 'cacheHit', label: t('furnace.stats.cacheHit'), t, value: hitRate === null ? dash : hitRate.toFixed(1) + '%', missing: hitRate === null,
        visual: h(CacheHitShare, { tokens, label: t('furnace.stats.cacheHit'), t }) }),
      h(Tile, { kind: 'toolsPerTurn', label: t('furnace.stats.toolsPerTurn'), t, value: callsPerTurn === null ? dash : String(Math.round(callsPerTurn * 10) / 10), missing: callsPerTurn === null,
        detail: stats.turns > 0 ? t('furnace.stats.toolsPerTurnDetail', { calls: stats.toolCalls, turns: stats.turns }) : null }),
      h(Tile, { kind: 'tps', label: t('furnace.stats.tps'), t, value: tps === null ? dash : tps.toFixed(1), missing: tps === null,
        detail: tps === null ? null : t('furnace.stats.tpsUnit') })),

    h('div', { className: 'rssh-fx-breakdown' },
      h('div', { className: 'rssh-fx-breakdown-head' },
        h('h3', { className: 'rssh-fx-subtitle' }, t('furnace.breakdown.title')),
        h(Segmented, { options: ['agent', 'model'], value: by, onChange: setBy, label: t('furnace.breakdown.title'), words: [words.agent, words.model] })),
      rows.length ? h('table', { className: 'rssh-furnace-table rssh-fx-breakdown-table' },
        h('thead', null, h('tr', null, [by === 'agent' ? 'agent' : 'model', 'sessions', 'turns', 'toolCalls', 'average', 'tokens'].map(name => h('th', { key: name, scope: 'col', className: name === 'tokens' || name === 'average' ? 'rssh-fx-num' : undefined }, t(`furnace.breakdown.${name}`))))),
        h('tbody', null, rows.map(row => h('tr', { key: row.key },
          h('td', { className: 'rssh-furnace-cell-main' }, h('span', { className: 'rssh-furnace-agent' },
            by === 'agent' ? h('span', { className: 'rssh-fx-agent-dot', 'aria-hidden': 'true', style: agentStyle(agentOrder(row.key)) }) : null,
            by === 'agent' ? h(AgentGlyph, { agent: row.key, label: agentDisplay(row.key, t) }) : (row.key === 'unknown' ? t('furnace.breakdown.unknown') : row.key))),
          h('td', { className: 'rssh-fx-num' }, row.sessions),
          h('td', { className: 'rssh-fx-num rssh-fx-turn-cell' },
            h('span', { className: 'rssh-fx-turn-fill', 'aria-hidden': 'true', style: { width: `${row.turns / mostTurns * 100}%`, ...(by === 'agent' ? agentStyle(agentOrder(row.key)) : null) } }),
            h('span', null, row.turns)),
          h('td', { className: 'rssh-fx-num' }, row.toolCalls),
          h('td', { className: 'rssh-fx-num' }, row.averageMs === null ? dash : elapsedText(row.averageMs)),
          h('td', { className: 'rssh-fx-num rssh-fx-tokens' }, row.tokens.input === null && row.tokens.output === null ? dash
            : h(React.Fragment, null, formatCompactTokens((row.tokens.input || 0) + (row.tokens.output || 0)),
              h('span', { className: 'rssh-furnace-cell-dim' }, ` ${t('furnace.breakdown.tokensDetail', { input: formatCompactTokens(row.tokens.input ?? 0), output: formatCompactTokens(row.tokens.output ?? 0) })}`),
              row.tokens.cachedRead !== null ? h('span', { className: 'rssh-furnace-cell-dim' }, ` · ${t('furnace.breakdown.cacheRead', { n: formatCompactTokens(row.tokens.cachedRead) })}`) : null))))))
        : h('div', { className: 'rssh-furnace-empty' }, t('furnace.breakdown.empty'))),
    h(DailyChart, { chart, t, range }),
    h(TokenTimeline, { activity, days: chart.days.map(day => day.day), since, t }));
}

function RecentTable({ rows, names, t, open }) {
  if (!rows.length) return h('div', { className: 'rssh-furnace-empty' }, t('furnace.recent.empty'));
  return h('table', { className: 'rssh-furnace-table' },
    h('thead', null, h('tr', null, [t('furnace.col.session'), t('furnace.col.machine'), t('furnace.col.status'), t('furnace.recent.ended', { time: '' }).trim(), t('furnace.recent.turns', { n: '' }).trim()]
      .map((title, index) => h('th', { key: index, scope: 'col' }, title)))),
    h('tbody', null, rows.map(row => {
      const target = rowSessionId(row);
      return h('tr', { key: row.sessionId, 'data-openable': target ? 'true' : 'false', onClick: target ? () => open(target) : undefined },
        h('td', { className: 'rssh-furnace-cell-main' }, h(SessionTitle, { title: row.title, t })),
        h('td', null, h(HostCell, { row, names, withAgent: false, t })),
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
  // The app's theme service owns the palette. Follow its public change event and read its revision — never the DOM.
  const subscribeTheme = listener => {
    const off = ctx.on?.('theme/change', listener);
    return () => { if (typeof off === 'function') off(); };
  };
  const themeRevision = () => ctx.theme?.getTheme?.().revision ?? 0;
  const open = dshSessionId => { try { ctx.uiWorkspace.openSession(dshSessionId); } catch { /* the app says why elsewhere */ } };
  const navigation = () => { const signal = ctx.layout.beginNavigation?.(); return { get aborted() { return signal?.aborted === true; } }; };
  function FurnacePage() {
    const t = useT();
    const theme = React.useSyncExternalStore(subscribeTheme, themeRevision);
    const visible = React.useSyncExternalStore(ctx.layout.panelInfo.subscribe, () => ctx.layout.panelInfo.getSnapshot().activePanelId === PANEL_ID);
    const [range, setRange] = React.useState(RANGES.at(-1));
    const [attempt, setAttempt] = React.useState(0);
    const [snapshot, setSnapshot] = React.useState(null);
    const [failure, setFailure] = React.useState(null);
    const [resources, setResources] = React.useState({});
    const [actions, setActions] = React.useState({});
    const held = React.useRef(resources), asking = React.useRef(new Set()), shown = React.useRef(false), snapshots = React.useRef(new Map());
    held.current = resources;

    // The whole picture: read when the page comes on screen, every quarter of a minute while it stays there, when it
    // returns from the background, and when the person asks again. A read on its way when the page goes away is dropped
    // with whatever it would have shown. A failed read takes nothing away that was shown before.
    React.useEffect(() => {
      if (!visible) return;
      const cached = snapshots.current.get(range);
      if (cached) setSnapshot(cached);
      let alive = true, controller = null, reading = false, retryTimer = null, retryAttempt = 0;
      const cancelRetry = () => { if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null; } };
      const load = async () => {
        if (reading) return;
        reading = true; controller = new AbortController();
        const result = await api('overviewSnapshot', { range }, controller.signal);
        reading = false;
        if (!alive) return;
        const taken = takeSnapshot(result);
        if (taken) {
          snapshots.current.set(taken.range, taken); setSnapshot(taken); setFailure(null);
          if (taken.pending > 0) {
            // The Host has started catching up the records it is still missing. Ask again soon instead of waiting out the
            // quarter-minute poll, easing off while a large journal is brought up to date.
            if (retryTimer === null) retryTimer = setTimeout(() => { retryTimer = null; if (document.visibilityState === 'visible') void load(); }, pendingRetryDelay(retryAttempt++));
          } else { retryAttempt = 0; cancelRetry(); }
        } else setFailure(formatError(result));
      };
      void load();
      const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, REFRESH_MS);
      const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
      document.addEventListener('visibilitychange', onVisible);
      return () => { alive = false; clearInterval(timer); cancelRetry(); document.removeEventListener('visibilitychange', onVisible); controller?.abort(); };
    }, [visible, range, attempt]);
    // An answer is shown while the page is on screen, and not after it has left or gone away.
    React.useEffect(() => { shown.current = visible; return () => { shown.current = false; }; }, [visible]);
    // Each host's resources, through the Host's rules, asked for at most once a minute for a host and never twice at once.
    // A reading may take longer than the fifteen seconds between two pictures: its answer is kept across the next one,
    // and the host is not asked again while the first reading is on its way.
    React.useEffect(() => {
      if (!visible || !snapshot) return;
      for (const host of snapshot.hosts) {
        if (asking.current.has(host.id) || !shouldReadResources(host, held.current[host.id], Date.now())) continue;
        asking.current.add(host.id);
        void api('overviewHostMetrics', { profileId: host.id }).then(result => {
          asking.current.delete(host.id);
          const taken = takeResources(result);
          if (!shown.current || !taken) return;
          setResources(current => ({ ...current, [host.id]: { ...taken, at: Date.now() } }));
        }, () => { asking.current.delete(host.id); });
      }
    }, [visible, snapshot]);
    if (!visible && !snapshot) return null;
    const switching = snapshot ? snapshot.range !== range : false;
    const counts = snapshot ? { running: snapshot.running.length, online: snapshot.hosts.filter(host => hostStanding(host, held.current[host.id]) === 'online').length } : null;
    // While records are still being read, say so beside the figures they qualify,
    // not as a stray paragraph above the first section. The pill is a status, not a
    // control: the full sentence stays available through title and the accessible name.
    const pending = snapshot?.pending ? h('span', {
      className: 'rssh-furnace-pending', role: 'status',
      title: t('furnace.pendingReading', { n: snapshot.pending }),
      'aria-label': t('furnace.pendingReading', { n: snapshot.pending }),
    },
      h('span', { className: 'rssh-furnace-pending-mark', 'aria-hidden': true }, h(ui.StateDot, { state: 'ongoing', size: 12 })),
      h('span', { className: 'rssh-furnace-pending-body' },
        h('span', { className: 'rssh-furnace-pending-label' }, t('furnace.pendingReadingLead'), h('b', { className: 'rssh-furnace-pending-count' }, snapshot.pending), t('furnace.pendingReadingTrail')),
        h('span', { className: 'rssh-furnace-pending-separator', 'aria-hidden': true }, ' · '),
        h('span', { className: 'rssh-furnace-pending-excluded' }, t('furnace.pendingReadingExcluded')))) : null;
    const names = hostNames(snapshot);
    // What an action failed with, as words — an error object's own message when it has one.
    const report = (host, patch) => setActions(current => ({ ...current, [host.id]: { ...(current[host.id] || {}), ...patch,
      error: patch.error ? (patch.error.message || String(patch.error)) : patch.error === null ? null : current[host.id]?.error } }));
    const refresh = async host => {
      report(host, { refreshing: true, error: null });
      const result = await api('overviewHostMetrics', { profileId: host.id, refresh: true });
      const taken = takeResources(result);
      if (taken) setResources(current => ({ ...current, [host.id]: { ...taken, at: Date.now() } })); else report(host, { error: formatError(result) });
      report(host, { refreshing: false });
    };
    return h('main', { className: 'rssh-furnace', 'aria-label': t('furnace.title'), 'aria-busy': switching ? 'true' : undefined },
      h(ThemeContext.Provider, { value: theme }, h(NowTicker, { visible }, h('div', { className: 'rssh-furnace-inner' },
        h('header', { className: 'rssh-furnace-head' },
          h('h1', { className: 'rssh-furnace-title' }, t('furnace.title')),
          counts ? h('div', { className: 'rssh-furnace-counts' },
            h('span', { className: 'rssh-furnace-count', 'data-tone': 'running', 'data-zero': counts.running === 0 ? 'true' : undefined }, h('b', null, counts.running), ' ', t('furnace.header.running')),
            h('span', { className: 'rssh-furnace-count', 'data-tone': counts.online ? 'done' : undefined, 'data-zero': counts.online === 0 ? 'true' : undefined }, h('b', null, counts.online), ' ', t('furnace.header.online'))) : null,
          pending,
          h('span', { className: 'rssh-furnace-spacer' }),
          h(RangeControl, { range, onChange: setRange, t }),
          snapshot ? h('span', { className: 'rssh-furnace-updated', 'aria-live': 'polite' }, switching ? t('furnace.refreshing') : t('furnace.updated', { time: timeText(snapshot.generatedAt) })) : null),
        !snapshot ? h('div', { role: 'status', className: 'rssh-furnace-status', 'data-tone': failure ? 'error' : undefined },
          h(ui.StateDot, { state: failure ? 'warning' : 'ongoing' }),
          h('span', null, failure ? `${t('furnace.loadFailed')} ${failure}` : t('furnace.loading')),
          failure ? h(ui.Button, { size: 'sm', variant: 'ghost', onClick: () => setAttempt(value => value + 1) }, t('furnace.retry')) : null,
          failure ? null : h(Skeleton))
          : h(React.Fragment, null,
            snapshot.stats?.unavailable ? h('p', { className: 'rssh-furnace-note' }, t('furnace.unavailable', { n: snapshot.stats.unavailable })) : null,
            h(Section, { title: t('furnace.hosts.title') },
              snapshot.hosts.length ? h('div', { className: 'rssh-furnace-hosts' }, snapshot.hosts.map(host => h(HostCard, { key: host.id, host, held: held.current[host.id], t, onRefresh: refresh,
                refreshing: actions[host.id]?.refreshing === true, actionError: actions[host.id]?.error || null })))
                : h('div', { className: 'rssh-furnace-empty' }, t('furnace.noHosts'))),
            snapshot.activity?.counts?.length ? h(Section, { title: t('furnace.activity.title') },
              h(ActivityHeatmap, { activity: snapshot.activity, days: snapshot.stats?.byDay?.map(day => day.day) ?? [], since: snapshot.since, t })) : null,
            h(Section, { title: t('furnace.running.title') }, h(RunningTable, { rows: snapshot.running, names, t, open })),
            h(Section, { title: t('furnace.stats.title') }, snapshot.stats ? h(Statistics, { stats: snapshot.stats, t, range, activity: snapshot.activity, since: snapshot.since }) : null),
            h(Section, { title: t('furnace.recent.title') }, h(RecentTable, { rows: snapshot.recent, names, t, open })))))));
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
  slots.inject('sidebar.panellist', () => slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 12, label: () => locale.t('furnace.entryTitle') }, guarded(FurnaceIcon)));
}
