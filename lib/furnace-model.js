/** The figures of the plugin's overview page (furnace.js), from what the Host already holds.
 *
 * Everything here is arithmetic over records that exist: what each Session's activity file holds (activity-ledger.js),
 * what the Host knows of each Session and of each host's connection. Nothing is estimated and nothing is asked of a
 * remote host: a figure with nothing behind it is null, and the page shows it as "—".
 *
 * The page is read in one of two ranges — today, or the last seven days — counted in the calendar days of the machine
 * the Host runs on.
 */
import { error } from './ssh.js';

/** How many calendar days a range covers, today included. */
export const FURNACE_RANGES = Object.freeze({ today: 1, '7d': 7 });
/** A host whose last command was this recently is spoken of as online. */
export const HOST_FRESH_MS = 60 * 1000;
/** How long the page's last reading of a host stands for whether it can be reached. */
export const HOST_PROBE_MS = 10 * 60 * 1000;
/** What "waiting" a permission request is called by each stop reason a turn can end with. */
export const FAILED_REASONS = new Set(['error', 'cancelled', 'aborted']);

const DAY_MS = 24 * 60 * 60 * 1000;
const isTime = value => Number.isSafeInteger(value) && value > 0;
const nonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

export function rangeDays(range) {
  const days = Object.hasOwn(FURNACE_RANGES, range) ? FURNACE_RANGES[range] : null;
  if (!days) throw error('invalid_furnace_range', 'The range of the overview is today or the last 7 days');
  return days;
}

/** When a range begins: the midnight that starts its first day, by the Host's own calendar. */
export function rangeStart(range, now) {
  const first = new Date(now);
  first.setHours(0, 0, 0, 0);
  first.setDate(first.getDate() - (rangeDays(range) - 1));
  return first.getTime();
}

/** A day as its own key, `YYYY-MM-DD`, by the Host's own calendar. */
export function localDay(ts) {
  const date = new Date(ts);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** The keys of the days a range holds, oldest first. */
export function rangeDayKeys(range, now) {
  const days = [], start = rangeStart(range, now);
  for (let at = start, index = 0; index < rangeDays(range); index++, at += DAY_MS) days.push(localDay(at));
  return days;
}

/** The four parts of a token bucket; a part no turn reported stays null, never zero. */
const emptyTokens = () => ({ input: null, output: null, cachedRead: null, cachedWrite: null });
/** Add the parts another bucket did report; an unreported part says nothing and is left alone. */
const addTokenParts = (to, from) => {
  for (const part of ['input', 'output', 'cachedRead', 'cachedWrite']) if (from[part] !== null) to[part] = (to[part] ?? 0) + from[part];
};
const TOKEN_FIELDS = ['input', 'output', 'cachedRead', 'cachedWrite'];

// ACP v2 reports each model call as its own `token_usage` event, so a turn's token parts are the sum
// of its calls. A field any call did not report is unknown for the turn, as in the per-turn footer.
function acpTokenUsageByTurn(events) {
  const calls = new Map();
  for (const event of events || []) {
    if (event?.type !== 'token_usage' || !event.turnId || !event.usage || typeof event.usage !== 'object') continue;
    let acc = calls.get(event.turnId);
    if (!acc) {
      acc = { sums: {}, complete: {} };
      for (const field of TOKEN_FIELDS) { acc.sums[field] = 0; acc.complete[field] = true; }
      calls.set(event.turnId, acc);
    }
    for (const field of TOKEN_FIELDS) {
      const value = nonnegative(event.usage[field]);
      if (value === null) acc.complete[field] = false;
      else acc.sums[field] += value;
    }
  }
  const usage = new Map();
  for (const [turnId, acc] of calls) {
    const parts = {};
    for (const field of TOKEN_FIELDS) parts[field] = acc.complete[field] ? acc.sums[field] : null;
    usage.set(turnId, parts);
  }
  return usage;
}

/** The mean and the middle of what was measured; null where nothing was. */
export function spread(values) {
  const sorted = values.filter(isTime).sort((left, right) => left - right);
  if (!sorted.length) return null;
  const sum = sorted.reduce((total, value) => total + value, 0);
  return { count: sorted.length, averageMs: Math.round(sum / sorted.length), medianMs: sorted[Math.floor((sorted.length - 1) / 2)],
    p90Ms: sorted[Math.max(0, Math.ceil(sorted.length * 0.9) - 1)], maxMs: sorted.at(-1) };
}

function tpsReading(speed) {
  const tokens = nonnegative(speed?.tokens), ms = nonnegative(speed?.ms);
  return tokens !== null && ms !== null && ms > 0 ? Math.round(tokens / (ms / 1000) * 10) / 10 : null;
}

/** The composer statistics dialog's whole-Session counts, times, TTFT and TPS, from the same step-level readings the overview uses. */
export function sessionPerformance(summary) {
  const ttft = spread(summary?.ttft || []);
  const turns = nonnegative(summary?.turns), steps = nonnegative(summary?.steps);
  return { turns: turns !== null && steps !== null ? turns : 0, steps: steps !== null ? steps : 0,
    llmMs: nonnegative(summary?.llmMs) ?? 0, toolMs: nonnegative(summary?.toolMs) ?? 0,
    ttft: ttft ? { count: ttft.count, averageMs: ttft.averageMs } : null,
    tps: tpsReading(summary?.speed) };
}

/**
 * TTFT readings and TPS from the step ledger's records. Every timed step contributes its TTFT. TPS sums output
 * tokens only over turns whose every observed step had a first token: the stop reports one token total for the
 * whole turn, so a turn with an untimed step cannot be split without inventing token counts.
 */
export function summarizeStepPerformance(records, { since, until }) {
  const ttft = [], speed = { tokens: 0, ms: 0 };
  const turns = new Set();
  let steps = 0, llmMs = 0, toolMs = 0;
  for (const record of records || []) {
    if (!record || record.submitted !== true || !isTime(record.ts) || record.ts < since || record.ts > until) continue;
    if (Number.isSafeInteger(record.steps) && record.steps > 0) {
      steps += record.steps;
      turns.add(typeof record.turnId === 'string' && record.turnId ? record.turnId : `seq:${record.seq}`);
    }
    llmMs += nonnegative(record.llmMs) ?? 0;
    toolMs += nonnegative(record.toolMs) ?? 0;
    for (const value of Array.isArray(record.ttftMs) ? record.ttftMs : []) {
      const measured = nonnegative(value);
      if (measured !== null) ttft.push(measured);
    }
    const tokens = nonnegative(record.output), ms = nonnegative(record.decodeMs);
    if (record.complete === true && tokens !== null && ms !== null && ms > 0) {
      speed.tokens += tokens;
      speed.ms += ms;
    }
  }
  return { turns: turns.size, steps, llmMs, toolMs, ttft, speed };
}

/**
 * What one Session did inside a window, from its activity file.
 * @param events  the file's events, in sequence order
 * @param since   the window's start, in milliseconds
 * @param until   the window's end
 * @param steps   the step ledger's records for the Session; TTFT and TPS come only from these
 */
export function summarizeActivity(events, { since, until, steps = [] }) {
  const summary = { turns: 0, toolCalls: 0, durations: [], ttft: [], speed: { tokens: 0, ms: 0 }, failedTurns: 0, asks: 0, waits: [], unansweredAsks: 0,
    tokens: { input: null, output: null, cachedRead: null, cachedWrite: null }, tokenTurns: 0, days: {}, lastStop: null, lastActivityAt: null, runningSince: null, lastTool: null, lastError: null, context: null };
  const tokenUsage = acpTokenUsageByTurn(events);
  // A turn is counted when the person started it inside the window and it ended; one still running is the Session's `runningSince`.
  const open = new Map(), failed = new Set(), asked = new Map();
  let running = null;
  const inWindow = event => isTime(event.ts) && event.ts >= since && event.ts <= until;
  const day = ts => { const key = localDay(ts); return summary.days[key] || (summary.days[key] = { turns: 0, toolCalls: 0, tokens: emptyTokens() }); };
  for (const event of events) {
    if (isTime(event.ts) && event.ts > (summary.lastActivityAt || 0)) summary.lastActivityAt = event.ts;
    const turnId = typeof event.turnId === 'string' ? event.turnId : null;
    switch (event.type) {
      case 'turn_start': {
        if (event.submitted !== true) break;
        const started = { ts: isTime(event.ts) ? event.ts : null };
        if (turnId) open.set(turnId, started);
        running = turnId ? { turnId, ...started } : started;
        break;
      }
      case 'stop': {
        const started = turnId ? open.get(turnId) : null;
        if (turnId) open.delete(turnId);
        if (running && turnId && running.turnId === turnId) running = null;
        const durationMs = started?.ts != null && isTime(event.ts) ? event.ts - started.ts : null;
        if (started && inWindow(event)) {
          summary.turns++;
          if (durationMs !== null) summary.durations.push(durationMs);
          // A turn that failed is counted once; an error event before the stop already named the reason.
          if (FAILED_REASONS.has(event.stopReason) && !failed.has(turnId || `stop-${event.seq}`)) { failed.add(turnId || `stop-${event.seq}`); summary.lastError = { at: event.ts, reason: event.stopReason }; }
          const counted = day(event.ts);
          counted.turns++;
          // ACP v1 carries usage on the stop; ACP v2 reports it per model call through token_usage.
          const usage = event.usage && typeof event.usage === 'object' ? event.usage : (turnId ? tokenUsage.get(turnId) : null);
          if (usage) {
            // Tokens are summed only over the turns that reported them; a turn that reported none adds nothing and is not a zero.
            const input = nonnegative(usage.input), output = nonnegative(usage.output), cachedRead = nonnegative(usage.cachedRead), cachedWrite = nonnegative(usage.cachedWrite);
            if (input !== null || output !== null) {
              const parts = { input: input ?? 0, output: output ?? 0, cachedRead, cachedWrite };
              addTokenParts(summary.tokens, parts);
              addTokenParts(counted.tokens, parts);
              summary.tokenTurns = (summary.tokenTurns || 0) + 1;
            }
          }
        }
        if (isTime(event.ts) && (!summary.lastStop || summary.lastStop.at <= event.ts)) summary.lastStop = { at: event.ts, stopReason: event.stopReason ?? null, durationMs };
        break;
      }
      case 'usage': {
        // The Agent's latest word on how full its context is, whatever the window: a reading is a reading.
        const used = nonnegative(event.used), size = nonnegative(event.size);
        if (used !== null || size !== null) summary.context = { used, size };
        break;
      }
      case 'tool_call':
        if (inWindow(event)) { summary.toolCalls++; day(event.ts).toolCalls++; }
        if (isTime(event.ts)) summary.lastTool = { at: event.ts, title: event.title ?? null };
        break;
      case 'permission': {
        if (typeof event.requestId === 'string') asked.set(event.requestId, event.ts);
        if (inWindow(event)) summary.asks++;
        break;
      }
      case 'permission_resolved': {
        const at = typeof event.requestId === 'string' ? asked.get(event.requestId) : undefined;
        if (typeof event.requestId === 'string') asked.delete(event.requestId);
        if (isTime(at) && at >= since && isTime(event.ts)) summary.waits.push(event.ts - at);
        break;
      }
      default: {
        // An `error` event: a turn that failed before it stopped counts once, with its stop.
        if (!inWindow(event)) break;
        const key = turnId || `error-${event.seq}`;
        // Counted once however many events the turn raised; the event names the reason more exactly than its stop does.
        failed.add(key);
        summary.lastError = { at: event.ts, reason: event.code || 'error' };
      }
    }
  }
  summary.failedTurns = failed.size;
  for (const at of asked.values()) if (isTime(at)) summary.unansweredAsks++;
  summary.runningSince = running?.ts ?? null;
  const performance = summarizeStepPerformance(steps, { since, until });
  summary.ttft = performance.ttft;
  summary.speed = performance.speed;
  return summary;
}

/** Every Session's figures added up, by day, by Agent and by model, for the days a range holds. `entries` are `{ agent, model, summary }`, each made by
 * `summarizeActivity` for that same range. A group — an Agent or a model — is listed when one of its Sessions did something in the range, with its Sessions,
 * turns, tool calls, answers asked for, the spread of its turns' durations, and its tokens as far as they were reported. */
const emptyGroup = () => ({ sessions: 0, turns: 0, toolCalls: 0, asks: 0, durations: [], tokens: { input: null, output: null, cachedRead: null, cachedWrite: null, turns: 0 } });
const addTokens = (to, from) => {
  for (const part of ['input', 'output', 'cachedRead', 'cachedWrite']) if (from[part] !== null && from[part] !== undefined) to[part] = (to[part] ?? 0) + from[part];
  to.turns++;
};
export function aggregateActivity(entries, { range, now }) {
  const since = rangeStart(range, now), until = now;
  const ttft = [];
  let speedTokens = 0, speedMs = 0;
  const byDay = rangeDayKeys(range, now).map(day => ({ day, turns: 0, toolCalls: 0, byAgent: {}, tokens: emptyTokens() }));
  const totals = { sessions: 0, turns: 0, toolCalls: 0, durations: [], failedTurns: 0, asks: 0, waits: [], unansweredAsks: 0,
    tokens: { input: null, output: null, cachedRead: null, cachedWrite: null, agents: [], turns: 0 }, byAgent: {}, byModel: {}, byDay };
  for (const entry of entries) {
    const summary = entry.summary;
    const active = summary.turns || summary.toolCalls || summary.asks;
    if (active) totals.sessions++;
    totals.turns += summary.turns; totals.toolCalls += summary.toolCalls; totals.durations.push(...summary.durations);
    ttft.push(...(summary.ttft || []));
    if (summary.speed) { speedTokens += summary.speed.tokens; speedMs += summary.speed.ms; }
    totals.failedTurns += summary.failedTurns; totals.asks += summary.asks; totals.waits.push(...summary.waits); totals.unansweredAsks += summary.unansweredAsks;
    // An Agent, and a model, are listed when one of their Sessions did something in the range.
    if (!active) continue;
    const agent = entry.agent || 'unknown', model = entry.model || 'unknown';
    const byAgent = totals.byAgent[agent] || (totals.byAgent[agent] = emptyGroup()), byModel = totals.byModel[model] || (totals.byModel[model] = emptyGroup());
    for (const group of [byAgent, byModel]) {
      group.sessions++; group.turns += summary.turns; group.toolCalls += summary.toolCalls; group.asks += summary.asks; group.durations.push(...summary.durations);
      if (summary.tokenTurns) addTokens(group.tokens, summary.tokens);
    }
    if (summary.tokenTurns && !totals.tokens.agents.includes(entry.agent)) totals.tokens.agents.push(entry.agent);
    if (summary.tokenTurns) addTokens(totals.tokens, summary.tokens);
    for (const day of byDay) {
      const counted = summary.days[day.day];
      if (!counted) continue;
      day.turns += counted.turns; day.toolCalls += counted.toolCalls;
      addTokenParts(day.tokens, counted.tokens);
      day.byAgent[agent] = (day.byAgent[agent] || 0) + counted.turns;
    }
  }
  totals.tokens.agents.sort();
  totals.durations = spread(totals.durations);
  totals.ttft = spread(ttft);
  totals.tps = tpsReading({ tokens: speedTokens, ms: speedMs });
  totals.waits = spread(totals.waits);
  for (const groups of [totals.byAgent, totals.byModel]) for (const group of Object.values(groups)) group.durations = spread(group.durations);
  return { since, until, ...totals };
}

/** How many turns ended in each hour from `since` (a local hour start such as midnight) through the hour that
 * holds `now`, oldest first, over the events given. The last bucket is today's elapsed hour so far. */
export function hourlyTurns(eventLists, { now, since }) {
  const hourMs = 60 * 60 * 1000, hours = Math.max(0, Math.floor((now - since) / hourMs) + 1), counts = new Array(hours).fill(0);
  for (const events of eventLists) for (const event of events) {
    if (event.type !== 'stop' || !isTime(event.ts) || event.ts < since || event.ts > now) continue;
    counts[Math.min(hours - 1, Math.floor((event.ts - since) / hourMs))]++;
  }
  return counts;
}

/** Today's token use in the same elapsed-hour buckets as `hourlyTurns`: each stop's usage falls in the hour its
 * turn ended, and a bucket without a reported token turn carries null parts rather than invented zeros. */
export function hourlyTokens(eventLists, { now, since }) {
  const hourMs = 60 * 60 * 1000, hours = Math.max(0, Math.floor((now - since) / hourMs) + 1);
  const buckets = Array.from({ length: hours }, () => emptyTokens());
  for (const events of eventLists) {
    const tokenUsage = acpTokenUsageByTurn(events);
    for (const event of events) {
      if (event.type !== 'stop' || !isTime(event.ts) || event.ts < since || event.ts > now) continue;
      const usage = event.usage && typeof event.usage === 'object' ? event.usage : (event.turnId ? tokenUsage.get(event.turnId) : null);
      if (!usage) continue;
      const input = nonnegative(usage.input), output = nonnegative(usage.output), cachedRead = nonnegative(usage.cachedRead), cachedWrite = nonnegative(usage.cachedWrite);
      if (input === null && output === null) continue;
      addTokenParts(buckets[Math.min(hours - 1, Math.floor((event.ts - since) / hourMs))], { input: input ?? 0, output: output ?? 0, cachedRead, cachedWrite });
    }
  }
  return buckets;
}

/** How a Session stands for the page: one of `running`, `waiting`, `sleeping`, `error`, `idle`, `closed`. */
export function sessionBucket(session) {
  if (session?.lifecycle === 'closed' || session?.status === 'closed') return 'closed';
  if (Array.isArray(session?.pendingPermissions) && session.pendingPermissions.length) return 'waiting';
  // A status such as starting or prompting can belong to a facade the owner governor is only verifying: it is not
  // work. The runtime state's busy and pendingTurns are the turn itself.
  if (session?.busy === true || (Number.isSafeInteger(session?.pendingTurns) && session.pendingTurns > 0)) return 'running';
  if (session?.remoteExecution?.sleeping === true) return 'sleeping';
  if (session?.status === 'error' || session?.lifecycle === 'error') return 'error';
  return 'idle';
}

/**
 * How a host stands, from what the Host has seen of it and nothing it asks now.
 *   online       a Session of it is running or waiting, a connection of the plugin's stands for it, a Session wrote an
 *                event within the last minute, or the page's last reading of it succeeded within `probeMs`
 *   unreachable  the scheduler's circuit for it is open, or the page's last reading of it failed within `probeMs`
 *   unknown      nothing has been seen of it yet
 * @param breaker        the scheduler's circuit for the host: `closed`, `open` or `half-open`
 * @param standing       whether a connection of the plugin's own stands for the host
 * @param running        how many of its Sessions are running or waiting for a person
 * @param probe          the page's last reading of it, `{ ok, at }`, or null when it has not been asked
 * @param lastActivityAt when a Session on this host last wrote an event, if any
 */
export function hostCondition({ breaker, standing, running = 0, probe = null, lastActivityAt, now, freshMs = HOST_FRESH_MS, probeMs = HOST_PROBE_MS }) {
  const activity = isTime(lastActivityAt) ? lastActivityAt : null;
  const seen = probe && isTime(probe.at) && now - probe.at <= probeMs ? probe : null;
  if (breaker === 'open' || (seen && seen.ok === false)) return { state: 'unreachable', lastActivityAt: activity };
  if (running > 0 || standing || (seen && seen.ok === true) || (activity !== null && now - activity <= freshMs)) return { state: 'online', lastActivityAt: activity };
  return { state: 'unknown', lastActivityAt: activity };
}

/** The reading of a Session's context as the Agent reported it: used, capacity and the share between them, or null for any part not reported. */
export function contextUsage(usage) {
  const used = nonnegative(usage?.used), size = nonnegative(usage?.size);
  return { used, size, percent: used !== null && size !== null && size > 0 ? Math.min(100, Math.round(used / size * 100)) : null };
}
