// The overview page's own arithmetic: what the Host's snapshot becomes on screen. Pure functions — no React, no DOM —
// so that what is shown can be checked without a page. Nothing here makes a figure: a value the Host did not report
// is null, and the page shows it as "—".
import { formatElapsed } from './usage-model.js';

/** The page's id among the app's main panels, and the id of its entry in the sidebar's plugin list. */
export const PANEL_ID = 'alchemy-furnace';
/** The ranges the page is read in; the first is the page's default. */
export const RANGES = Object.freeze(['today', '7d']);
/** How often an idle host may be asked for its resources, whatever the page does. */
export const RESOURCE_INTERVAL_MS = 60 * 1000;
/** How long a reading stays current: the Host's own limit (lib/furnace.js, RESOURCES_STALE_MS). */
export const RESOURCE_STALE_MS = 10 * 60 * 1000;
/** How soon the page asks again after the Host says some activity ledgers are still being read: quick at first so a
 * small catch-up is not hidden behind the quarter-minute poll, backing off to that poll for a large journal. */
export const PENDING_RETRY_MS = 250;
export const PENDING_RETRY_MAX_MS = 15 * 1000;
export function pendingRetryDelay(attempt) {
  const tries = Number.isSafeInteger(attempt) && attempt > 0 ? attempt : 0;
  return Math.min(PENDING_RETRY_MS * 2 ** Math.min(tries, 16), PENDING_RETRY_MAX_MS);
}

const nonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

/** The Agents the plugin knows, in the order the chart and the tables colour them; one it does not know keeps a colour of its own by its name. */
export const AGENT_ORDER = Object.freeze(['claude', 'codex', 'hermes', 'pi', 'traecli']);
export function agentOrder(agent) {
  const at = AGENT_ORDER.indexOf(agent);
  if (at >= 0) return at;
  let hash = 0; for (const letter of String(agent || '')) hash = (hash * 31 + letter.codePointAt(0)) >>> 0;
  return AGENT_ORDER.length + (hash % 4);
}

/** The names of the hosts, by the id the rows of the tables name them by. */
export function hostNames(snapshot) {
  return new Map((snapshot?.hosts || []).map(host => [String(host.id), hostName(host)]));
}

/** The Host's answer as the page takes it, or null when it is not an answer the page can show. */
export function takeSnapshot(result) {
  if (result?.ok !== true || !Array.isArray(result.hosts) || !Array.isArray(result.running) || !Array.isArray(result.recent) || !result.attention
    || !Number.isSafeInteger(result.generatedAt) || !RANGES.includes(result.range)) return null;
  return result;
}

/** The Host's answer about one host's resources, or null when it is not one. */
export function takeResources(result) {
  if (result?.ok !== true || typeof result.reason !== 'string') return null;
  return result;
}

/** What a host's card shows of its resources: the Host's last answer, corrected at once for a Session that has begun since — such a host is
 * not asked, whoever asks — with a reading shown only while it is current. `none` is a host not yet asked for. */
export function resourceView(host, held, now) {
  const sessions = host?.sessions || {};
  const busy = (sessions.running || 0) + (sessions.waiting || 0) > 0;
  const metrics = held?.metrics && Number.isSafeInteger(held.metrics.at) && now - held.metrics.at <= RESOURCE_STALE_MS ? held.metrics : null;
  if (host?.state === 'unreachable') return { reason: 'unreachable', metrics: null, error: null };
  if (busy) return { reason: 'busy', metrics };
  if (!held) return { reason: 'none', metrics: null };
  if (held.reason === 'unreachable') return { reason: 'unreachable', metrics: null, error: typeof held.error === 'string' ? held.error : null };
  return { reason: 'read', metrics };
}

/** How a host stands for the page, as far as the page knows now: the Host's picture, or its last reading when that is newer — a host that has
 * just answered a reading is online without waiting for the next picture, and one that has just refused is not. */
export function hostStanding(host, held) {
  if (held?.reason === 'read') return 'online';
  if (held?.reason === 'unreachable') return 'unreachable';
  return host?.state || 'unknown';
}

/** Whether a host may be asked for its resources now: the page keeps from asking more than once a minute; what a reading costs is the Host's to decide. */
export function shouldReadResources(host, held, now) {
  return !(held && Number.isSafeInteger(held.at) && now - held.at < RESOURCE_INTERVAL_MS);
}

/** The processor, memory and disk of a host as three bars, or fewer where a part was not reported. */
export function resourceBars(metrics) {
  const bar = (part, detail) => nonnegative(part?.percent) === null ? null : { percent: Math.min(100, part.percent), detail: detail || null };
  return {
    cpu: bar(metrics?.cpu, Number.isSafeInteger(metrics?.cpu?.cores) && metrics.cpu.cores > 0 ? metrics.cpu.cores : null),
    memory: bar(metrics?.memory, nonnegative(metrics?.memory?.totalBytes) !== null ? metrics.memory.totalBytes : null),
    disk: bar(metrics?.disk, nonnegative(metrics?.disk?.totalBytes) !== null ? metrics.disk.totalBytes : null),
  };
}

/** The chart of turns by day and by Agent: one bar per day of the range, each cut into the Agents' shares. */
export function chartModel(stats) {
  if (!stats || !Array.isArray(stats.byDay)) return null;
  const agents = [...new Set(stats.byDay.flatMap(day => Object.keys(day.byAgent || {})))].sort();
  const max = stats.byDay.reduce((most, day) => Math.max(most, day.turns || 0), 0);
  const days = stats.byDay.map(day => {
    const segments = agents.map(agent => ({ agent, index: agentOrder(agent), turns: day.byAgent?.[agent] || 0 })).filter(segment => segment.turns > 0);
    return { day: day.day, turns: day.turns || 0, toolCalls: day.toolCalls || 0, segments,
      shares: segments.map((segment, at, all) => ({ ...segment, percent: day.turns ? Math.round(segment.turns / day.turns * 1000) / 10 : 0, first: at === 0, last: at === all.length - 1 })) };
  });
  return { agents: agents.map(agent => ({ agent, index: agentOrder(agent) })), max: Math.max(max, 1), days, total: stats.turns || 0 };
}

/** The activity of the chosen range as a chart's exact bucket counts: each hour of today so far, or each of the
 * seven days, oldest first. A bucket's count is the number of turns that ended in it. */
export function turnHistogram(counts) {
  if (!Array.isArray(counts) || !counts.length) return [];
  return counts.map((value, index) => ({ index, count: nonnegative(value) ?? 0 }));
}

/** The total of a turnHistogram: today's turns so far, or the seven-day total. */
export function histogramTotal(histogram) {
  return histogram.reduce((sum, hour) => sum + hour.count, 0);
}

/** The tallest hour's count, for scaling the columns without changing any count. */
export function histogramPeak(histogram) {
  return histogram.reduce((most, hour) => Math.max(most, hour.count), 0);
}

/** One numeric field of a stats` byDay series, for the small trend beside a metric: [] when it was not given. */
export function dailyValues(stats, field) {
  if (!Array.isArray(stats?.byDay)) return [];
  return stats.byDay.map(day => nonnegative(day?.[field]) ?? 0);
}

/** How long a turn took on average, in the words the composer uses; "—" where no turn was measured. */
export function averageTurn(stats) {
  return nonnegative(stats?.durations?.averageMs) === null ? null : formatElapsed(stats.durations.averageMs);
}

/** The tokens of a range or of a group as their parts: input, output, and the cache as far as it was named — each null where nothing reported it. */
export function tokenParts(tokens) {
  return { input: nonnegative(tokens?.input), output: nonnegative(tokens?.output), cachedRead: nonnegative(tokens?.cachedRead), cachedWrite: nonnegative(tokens?.cachedWrite) };
}
export function tokenTotals(stats) {
  return tokenParts(stats?.tokens);
}

/** The token parts of the activity strip's buckets, normalized; [] if the Host did not give a series aligned with the counts. */
export function tokenActivity(activity) {
  if (!Array.isArray(activity?.counts) || !Array.isArray(activity?.tokens) || activity.tokens.length !== activity.counts.length) return [];
  return activity.tokens.map(bucket => ({ input: nonnegative(bucket?.input), output: nonnegative(bucket?.output),
    cachedRead: nonnegative(bucket?.cachedRead), cachedWrite: nonnegative(bucket?.cachedWrite) }));
}

/** Cache-hit share, from the same formula as the Session usage: cache read over uncached input + cache read + cache write. */
export function cacheHitRate(stats) {
  const tokens = tokenParts(stats?.tokens);
  if (tokens.cachedRead === null) return null;
  const denominator = (tokens.input ?? 0) + tokens.cachedRead + (tokens.cachedWrite ?? 0);
  return denominator > 0 ? tokens.cachedRead / denominator * 100 : null;
}

/** Average tool calls per turn in the range, or null when no turn was measured. */
export function toolCallsPerTurn(stats) {
  const turns = nonnegative(stats?.turns);
  const calls = nonnegative(stats?.toolCalls);
  return turns && calls !== null ? calls / turns : null;
}

/** The rows of the statistics' breakdown, by Agent or by model: the most turns first, then by name; each with its figures as the Host summed them. */
export function breakdownRows(stats, by) {
  const groups = by === 'model' ? stats?.byModel : stats?.byAgent;
  if (!groups || typeof groups !== 'object') return [];
  return Object.entries(groups).map(([key, group]) => ({ key, agent: by === 'agent' ? key : null, sessions: group.sessions || 0, turns: group.turns || 0, toolCalls: group.toolCalls || 0,
    asks: group.asks || 0, averageMs: nonnegative(group.durations?.averageMs), tokens: tokenParts(group.tokens) })).sort((left, right) => right.turns - left.turns || (left.key < right.key ? -1 : 1));
}

/** The count of what is on the page's header: Sessions running, items needing a person, hosts online. */
export function headerCounts(snapshot) {
  return { running: snapshot.running.length, pending: snapshot.attentionCount || 0,
    online: snapshot.hosts.filter(host => host.state === 'online').length };
}

/** A host's name as the page shows it. */
export function hostName(host) {
  return typeof host?.name === 'string' && host.name ? host.name : host?.host || host?.id || '';
}

/** The session a row opens, or null when the Host named none. */
export function rowSessionId(row) {
  return typeof row?.dshSessionId === 'string' && row.dshSessionId ? row.dshSessionId : null;
}

/** The items that need a person, the one being viewed left out — its own conversation asks for the answer itself. */
export function attentionItems(snapshot, viewedSessionId) {
  const all = [...(snapshot?.attention?.waiting || []), ...(snapshot?.attention?.failed || []), ...(snapshot?.attention?.unreachable || [])];
  return all.filter(item => item.kind !== 'waiting' || rowSessionId(item) !== viewedSessionId);
}

/** Local-only memory of a manually closed "Needs you" list; kept across page remounts. */
export const ATTENTION_DISMISSED_KEY = 'remote-acp.furnace.attention-dismissed.v1';

/** The identity of one attention row: the occurrence time separates a later approval or failure for the same Session. */
export function attentionItemKey(item) {
  if (!item || typeof item !== 'object' || typeof item.kind !== 'string' || !item.kind) return '';
  const occurrence = item.kind === 'waiting' ? item.since : item.kind === 'failed' ? item.at : null;
  return JSON.stringify([item.kind, String(item.sessionId || ''), String(item.profileId || ''), Number.isSafeInteger(occurrence) ? occurrence : null]);
}
/** Whether every item on display was covered by the last manual close; an empty list is never dismissed. */
export function attentionDismissed(items, dismissed) {
  if (!Array.isArray(items) || !items.length || !Array.isArray(dismissed) || !dismissed.length) return false;
  const keys = new Set(dismissed);
  return items.every(item => { const key = attentionItemKey(item); return !!key && keys.has(key); });
}

/** Which of a running Session's words are shown: what it is doing, and for how long. */
export function runningProgress(row, now) {
  const since = Number.isSafeInteger(row?.since) ? row.since : null;
  const waitingSince = Number.isSafeInteger(row?.waitingSince) ? row.waitingSince : null;
  return { elapsed: since !== null ? formatElapsed(Math.max(0, now - since)) : null, waiting: waitingSince !== null ? formatElapsed(Math.max(0, now - waitingSince)) : null };
}

/** The day labels of the chart, by the range: the last is "today". */
export function dayLabel(day, index, last, t) {
  return index === last ? t('furnace.chart.today') : day.slice(5).replace('-', '/');
}

/** How long ago a moment was, in whole minutes, or null. */
export function minutesAgo(ts, now) {
  return Number.isSafeInteger(ts) ? Math.max(0, Math.floor((now - ts) / 60_000)) : null;
}
