// The overview page's figures: arithmetic over records that exist (furnace-model.js), and the gathering of them on
// the Host (furnace.js) — which asks nothing of a remote host except, under its own rules, one reading of an idle one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { HOST_PROBE_MS, aggregateActivity, contextUsage, hostCondition, hourlyTurns, hourlyTokens, localDay, rangeDayKeys, rangeDays, rangeStart, sessionBucket, sessionPerformance, spread, summarizeActivity, summarizeStepPerformance } from '../lib/furnace-model.js';
import { createFurnace, RESOURCES_INTERVAL_MS, RESOURCES_STALE_MS } from '../lib/furnace.js';

// A fixed "now": 2026-12-17 10:30:00 by this machine's clock, so that the days below are what the calendar says.
const NOW = new Date(2026, 11, 17, 10, 30, 0, 0).getTime();
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const event = (type, at, extra = {}) => ({ type, seq: at % 1000 + 1, ts: at, ...extra });
// A turn: begun by the person, two tools, an answer asked for and given after `wait` ms, ended `duration` ms after it began.
function turn(at, id, { duration = 60_000, wait = 5000, stopReason = 'end_turn', usage = { input: 100, output: 20 }, error, ttftMs } = {}) {
  const events = [event('turn_start', at, { turnId: id, submitted: true }), event('tool_call', at + 1000, { turnId: id, title: 'Bash: ls' }),
    event('permission', at + 2000, { turnId: id, requestId: 'r-' + id }), event('permission_resolved', at + 2000 + wait, { turnId: id, requestId: 'r-' + id, outcome: 'selected' }),
    event('tool_call', at + 3000 + wait, { turnId: id, title: 'Read' })];
  if (error) events.push(event('error', at + 4000, { turnId: id, code: 'model_error' }));
  events.push(event('stop', at + duration, { turnId: id, stopReason, ...(ttftMs !== undefined ? { ttftMs } : {}), ...(usage ? { usage } : {}) }));
  return events;
}
const noTokenBucket = () => ({ input: null, output: null, cachedRead: null, cachedWrite: null });
const tokenBucket = (input, output, cachedRead = null, cachedWrite = null) => ({ input, output, cachedRead, cachedWrite });

/* ---------- the range ---------- */

test('a range is today or the last seven days, counted in calendar days from midnight', () => {
  assert.equal(rangeDays('today'), 1);
  assert.equal(rangeDays('7d'), 7);
  assert.equal(rangeStart('today', NOW), new Date(2026, 11, 17).getTime());
  assert.equal(rangeStart('7d', NOW), new Date(2026, 11, 11).getTime());
  assert.deepEqual(rangeDayKeys('7d', NOW), ['2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17']);
  assert.deepEqual(rangeDayKeys('today', NOW), ['2026-12-17']);
  assert.equal(localDay(NOW), '2026-12-17');
  assert.equal(localDay(new Date(2026, 0, 5).getTime()), '2026-01-05');
  assert.throws(() => rangeDays('30d'), { code: 'invalid_furnace_range' });
  assert.throws(() => rangeStart('month', NOW), { code: 'invalid_furnace_range' });
});

/* ---------- one Session ---------- */

test('what one Session did inside a window: turns by when they ended, how long, with what tools, answers and tokens', () => {
  const today = new Date(2026, 11, 17).getTime();
  const events = [
    ...turn(today - 2 * DAY, 'old', { duration: 10_000 }),
    ...turn(today - 10_000, 't1', { duration: 90_000, wait: 10_000 }),   // begun before midnight, ended after it
    ...turn(today + 2 * HOUR, 't2', { duration: 30_000, usage: null }),
    ...turn(today + 3 * HOUR, 't3', { duration: 45_000, stopReason: 'error' }),
    event('error', today + 3 * HOUR + 44_000, { turnId: 't3', code: 'model_error' }),
    event('error', today + 3 * HOUR + 44_500, { turnId: 't3', code: 'model_error' }),
    event('tool_call', today + 4 * HOUR, { turnId: 't4', title: 'a tool of a turn that is still running' }),
    event('turn_start', today + 4 * HOUR - 5000, { turnId: 't4', submitted: true }),
    event('turn_start', today + 4 * HOUR + 10_000, { turnId: 'side', submitted: false }),
    event('usage', today + 4 * HOUR + 20_000, { used: 12_000, size: 200_000 }),
    event('permission', today + 4 * HOUR + 25_000, { turnId: 't4', requestId: 'r-t4' }),
  ];
  const summary = summarizeActivity(events, { since: today, until: NOW });
  assert.equal(summary.turns, 3, 'three turns ended today; the one from two days ago did not');
  assert.deepEqual(summary.durations, [90_000, 30_000, 45_000]);
  assert.equal(summary.toolCalls, 6, 'each call by its own time: five made today by the ended turns, one by the running turn; the call made before midnight belongs to yesterday');
  assert.equal(summary.failedTurns, 1, 'the turn that stopped with an error, counted once with its two error events');
  assert.deepEqual(summary.lastError, { at: today + 3 * HOUR + 44_500, reason: 'model_error' });
  assert.deepEqual(summary.tokens, { input: 200, output: 40, cachedRead: null, cachedWrite: null }, 'the turns that reported; the turn that reported none added nothing, and is not a zero; nothing is said of a cache no Agent named');
  assert.equal(summary.tokenTurns, 2);
  assert.equal(summary.asks, 3, 'the answer asked for before midnight belongs to yesterday');
  assert.deepEqual(summary.waits, [5000, 5000], 'two answers given; the running turn has none yet');
  assert.equal(summary.unansweredAsks, 1);
  assert.deepEqual(summary.lastStop, { at: today + 3 * HOUR + 45_000, stopReason: 'error', durationMs: 45_000 });
  assert.equal(summary.lastActivityAt, today + 4 * HOUR + 25_000);
  assert.equal(summary.runningSince, today + 4 * HOUR - 5000, 'the turn the person started, not the Agent\x27s own');
  assert.deepEqual(summary.lastTool, { at: today + 4 * HOUR, title: 'a tool of a turn that is still running' });
  assert.deepEqual(summary.context, { used: 12_000, size: 200_000 });
  assert.deepEqual(summary.days['2026-12-17'], { turns: 3, toolCalls: 6, tokens: { input: 200, output: 40, cachedRead: null, cachedWrite: null } }, 'the day keeps the token parts its turns reported');
  assert.deepEqual(summary.days['2026-12-15'], undefined, 'a day outside the window has no bucket');
  assert.deepEqual(summarizeActivity(events, { since: today, until: NOW }).tokens, { input: 200, output: 40, cachedRead: null, cachedWrite: null });
  const week = summarizeActivity(events, { since: rangeStart('7d', NOW), until: NOW });
  assert.equal(week.turns, 4, 'over the week the old turn is counted too');
  assert.equal(week.days['2026-12-15'].turns, 1);
  assert.deepEqual(week.days['2026-12-15'].tokens, { input: 100, output: 20, cachedRead: null, cachedWrite: null });
  assert.deepEqual(summarizeActivity([], { since: 0, until: NOW }), { turns: 0, toolCalls: 0, durations: [], ttft: [], speed: { tokens: 0, ms: 0 }, failedTurns: 0, asks: 0, waits: [], unansweredAsks: 0,
    tokens: { input: null, output: null, cachedRead: null, cachedWrite: null }, tokenTurns: 0, days: {}, lastStop: null, lastActivityAt: null, runningSince: null, lastTool: null, lastError: null, context: null });
});

test('ACP v2 token_usage calls are summed into their Turn and hourly token series, while a stop usage still wins', () => {
  const at = NOW - 60_000, today = rangeStart('today', NOW);
  const events = [
    event('turn_start', at, { turnId: 'v2', submitted: true }),
    event('token_usage', at + 1000, { turnId: 'v2', usage: { input: 10, output: 10, cachedRead: 80, cachedWrite: 0 } }),
    event('token_usage', at + 2000, { turnId: 'v2', usage: { input: 10, output: 5, cachedRead: 30, cachedWrite: 0 } }),
    event('stop', at + 3000, { turnId: 'v2', stopReason: 'end_turn' }),
    ...turn(at + 10_000, 'v1', { duration: 5000, usage: { input: 7, output: 3 } }),
    event('token_usage', at + 12_000, { turnId: 'v1', usage: { input: 99, output: 99, cachedRead: 0, cachedWrite: 0 } }),
    ...turn(at + 20_000, 'partial', { duration: 5000, usage: null }),
    event('token_usage', at + 21_000, { turnId: 'partial', usage: { input: null, output: 4, cachedRead: null, cachedWrite: null } }),
    event('token_usage', at + 22_000, { turnId: 'partial', usage: { input: 10, output: 6, cachedRead: 0, cachedWrite: 0 } }),
    event('token_usage', at + 22_500, { usage: { input: 100, output: 100, cachedRead: 0, cachedWrite: 0 } }),
  ];
  const summary = summarizeActivity(events, { since: today, until: NOW });
  assert.equal(summary.turns, 3, 'the v2 turn plus the v1 and partial turns; the token-only event adds no turn');
  assert.equal(summary.tokenTurns, 3);
  assert.deepEqual(summary.tokens, { input: 27, output: 28, cachedRead: 110, cachedWrite: 0 },
    'uncached inputs 10+10, v1 stop usage 7, partial output 10; missing cache fields leave only their own parts unknown');
  assert.deepEqual(summary.days['2026-12-17'].tokens, summary.tokens);
  const buckets = hourlyTokens([events], { now: NOW, since: today });
  assert.deepEqual(buckets.at(-1), summary.tokens, 'the token hour follows the stop and uses the same ACP v2 fallback');
});

test('TTFT and TPS come only from step records: every timed step counts, TPS only from turns whose every step was timed', () => {
  const since = rangeStart('today', NOW);
  const events = [
    ...turn(NOW - 30_000, 'a', { duration: 10_000, ttftMs: 2_000, usage: { input: 100, output: 50 } }),
    ...turn(NOW - 20_000, 'b', { duration: 6_000, ttftMs: 1_000, usage: { input: 100, output: 40 } }),
    ...turn(NOW - 10_000, 'c', { duration: 8_000, usage: { input: 100, output: 20 } }),
    ...turn(NOW - 5_000, 'd', { duration: 3_000, ttftMs: 4_000, usage: { input: 100, output: 20 } }),
  ];
  const steps = [
    { seq: 1, turnId: 'a', ts: NOW - 20_000, submitted: true, ttftMs: [2_000, 1_000], decodeMs: 10_000, complete: true, output: 50 },
    { seq: 2, turnId: 'b', ts: NOW - 14_000, submitted: true, ttftMs: [500], decodeMs: 2_000, complete: true, output: 40 },
    { seq: 3, turnId: 'c', ts: NOW - 2_000, submitted: true, ttftMs: [900], decodeMs: 4_000, complete: false, output: 20 },
    { seq: 4, turnId: 'd', ts: NOW - 1_000, submitted: true, ttftMs: [4_000], decodeMs: 0, complete: true, output: 20 },
    { seq: 5, turnId: 'side', ts: NOW - 1000, submitted: false, ttftMs: [1], decodeMs: 0, complete: true, output: 1 },
    { seq: 6, turnId: 'old', ts: since - 1, submitted: true, ttftMs: [1], decodeMs: 1, complete: true, output: 1 },
  ];
  const summary = summarizeActivity(events, { since, until: NOW, steps });
  assert.deepEqual(summary.ttft, [2_000, 1_000, 500, 900, 4_000], 'all timed steps, in record order; the incomplete turn still contributes its measured step');
  assert.deepEqual(summary.speed, { tokens: 90, ms: 12_000 }, 'only complete turns with output and decode time; the incomplete turn cannot split its one total across steps');
  const totals = aggregateActivity([{ agent: 'claude', summary }], { range: 'today', now: NOW });
  assert.deepEqual(totals.ttft, { count: 5, averageMs: 1680, medianMs: 1000, p90Ms: 4000, maxMs: 4000 });
  assert.equal(totals.tps, 7.5, '90 output tokens over 12 decode seconds');
  assert.deepEqual(sessionPerformance(summary), { turns: 0, steps: 0, llmMs: 0, toolMs: 0, ttft: { count: 5, averageMs: 1680 }, tps: 7.5 }, 'the dialog reads the same step-level summary');
  const empty = summarizeActivity([], { since, until: NOW });
  assert.equal(aggregateActivity([{ agent: 'claude', summary: empty }], { range: 'today', now: NOW }).tps, null);
  assert.equal(aggregateActivity([{ agent: 'claude', summary: empty }], { range: 'today', now: NOW }).ttft, null);
  assert.deepEqual(sessionPerformance(empty), { turns: 0, steps: 0, llmMs: 0, toolMs: 0, ttft: null, tps: null });
});

test('the native session statistics read observed turns, steps, model/tool time, TTFT and TPS from step records', () => {
  const records = [
    { seq: 1, turnId: 'a', ts: NOW - 1000, submitted: true, steps: 2, ttftMs: [2000, 1000], decodeMs: 10_000, llmMs: 2500, toolMs: 400, complete: true, output: 50 },
    { seq: 2, turnId: 'b', ts: NOW - 900, submitted: true, steps: 1, ttftMs: [], decodeMs: 0, llmMs: 300, toolMs: 0, complete: false, output: 10 },
    { seq: 3, turnId: 'side', ts: NOW - 800, submitted: false, steps: 9, ttftMs: [1], decodeMs: 0, llmMs: 9999, toolMs: 9999, complete: true, output: 99 },
    { seq: 4, turnId: 'old', ts: 1, submitted: true, steps: 5, ttftMs: [1], decodeMs: 0, llmMs: 1, toolMs: 1, complete: true, output: 1 },
  ];
  const summary = summarizeStepPerformance(records, { since: NOW - 5000, until: NOW });
  assert.deepEqual(summary, { turns: 2, steps: 3, llmMs: 2800, toolMs: 400, ttft: [2000, 1000], speed: { tokens: 50, ms: 10_000 } });
  assert.deepEqual(sessionPerformance(summary), { turns: 2, steps: 3, llmMs: 2800, toolMs: 400, ttft: { count: 2, averageMs: 1500 }, tps: 5 });
});

test('a turn whose start was never seen is not a turn, and a stop without a reason is no failure', () => {
  const events = [event('stop', NOW - 1000, { turnId: 'unseen', stopReason: 'end_turn' }), event('stop', NOW - 500, { stopReason: 'cancelled' })];
  const summary = summarizeActivity(events, { since: 0, until: NOW });
  assert.equal(summary.turns, 0);
  assert.equal(summary.failedTurns, 0);
  assert.equal(summary.lastStop.at, NOW - 500);
  assert.equal(summary.lastStop.durationMs, null);
});

/* ---------- every Session ---------- */

test('the totals: by day across the whole range, by Agent, with the spread of what was measured and nothing where nothing was', () => {
  const entries = [
    { agent: 'claude', model: 'glm-5-4', summary: summarizeActivity(turn(NOW - HOUR, 'a', { usage: { input: 100, output: 20, cachedRead: 700 } }), { since: rangeStart('today', NOW), until: NOW }) },
    { agent: 'codex', model: 'gpt-5-codex', summary: summarizeActivity([...turn(NOW - 2 * HOUR, 'b', { duration: 100_000, usage: { input: 50, output: 5 } }), ...turn(NOW - 3 * HOUR, 'c', { usage: null })], { since: rangeStart('today', NOW), until: NOW }) },
    { agent: 'hermes', summary: summarizeActivity([event('thought', NOW - HOUR)], { since: rangeStart('today', NOW), until: NOW }) },
  ];
  const totals = aggregateActivity(entries, { range: 'today', now: NOW });
  assert.equal(totals.sessions, 2, 'a Session with no turn, tool or answer in the range is not counted as active');
  assert.equal(totals.turns, 3);
  assert.equal(totals.toolCalls, 6);
  assert.deepEqual(totals.durations, { count: 3, averageMs: 73_333, medianMs: 60_000, p90Ms: 100_000, maxMs: 100_000 });
  assert.deepEqual(totals.waits, { count: 3, averageMs: 5000, medianMs: 5000, p90Ms: 5000, maxMs: 5000 });
  assert.deepEqual(totals.tokens, { input: 150, output: 25, cachedRead: 700, cachedWrite: null, agents: ['claude', 'codex'], turns: 2 }, 'the cache read is summed over the one turn that named it, and nothing stands in for the other');
  assert.deepEqual(totals.byAgent, {
    claude: { sessions: 1, turns: 1, toolCalls: 2, asks: 1, durations: { count: 1, averageMs: 60_000, medianMs: 60_000, p90Ms: 60_000, maxMs: 60_000 }, tokens: { input: 100, output: 20, cachedRead: 700, cachedWrite: null, turns: 1 } },
    codex: { sessions: 1, turns: 2, toolCalls: 4, asks: 2, durations: { count: 2, averageMs: 80_000, medianMs: 60_000, p90Ms: 100_000, maxMs: 100_000 }, tokens: { input: 50, output: 5, cachedRead: null, cachedWrite: null, turns: 1 } },
  }, 'each Agent with its Sessions, turns, tools, answers, durations and such tokens as were reported');
  assert.deepEqual(Object.keys(totals.byModel), ['glm-5-4', 'gpt-5-codex'], 'and each model the same way; a Session with no model is one group of its own');
  assert.deepEqual(totals.byModel['gpt-5-codex'].tokens, { input: 50, output: 5, cachedRead: null, cachedWrite: null, turns: 1 });
  assert.equal(aggregateActivity([{ agent: 'claude', summary: entries[0].summary }], { range: 'today', now: NOW }).byModel.unknown.turns, 1);
  assert.deepEqual(totals.byDay, [{ day: '2026-12-17', turns: 3, toolCalls: 6, byAgent: { claude: 1, codex: 2 }, tokens: { input: 150, output: 25, cachedRead: 700, cachedWrite: null } }], 'the day sums the same token parts as the range');
  const week = aggregateActivity(entries, { range: '7d', now: NOW });
  assert.equal(week.byDay.length, 7);
  assert.deepEqual(week.byDay.map(day => day.turns), [0, 0, 0, 0, 0, 0, 3], 'the days before the range\x27s turns are there, empty');
  assert.deepEqual(week.byDay[6].tokens, { input: 150, output: 25, cachedRead: 700, cachedWrite: null });
  assert.deepEqual(week.byDay[0].tokens, { input: null, output: null, cachedRead: null, cachedWrite: null }, 'a day with no token report has null parts, not zeros');
  const empty = aggregateActivity([], { range: '7d', now: NOW });
  assert.equal(empty.durations, null);
  assert.equal(empty.waits, null);
  assert.deepEqual(empty.tokens, { input: null, output: null, cachedRead: null, cachedWrite: null, agents: [], turns: 0 });
  assert.deepEqual(spread([5, 1, 3, null, NaN]), { count: 3, averageMs: 3, medianMs: 3, p90Ms: 5, maxMs: 5 });
  assert.equal(spread([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]).p90Ms, 9, 'P90 is nearest-rank: the 9th of 10 sorted values');
  assert.equal(spread([]), null);
});

/* ---------- how a Session and a host stand ---------- */

test('how a Session stands for the page', () => {
  const waiting = [{ requestId: 'r', createdAt: NOW, tool: { title: 'Write' } }];
  assert.equal(sessionBucket({ status: 'prompting', busy: true }), 'running');
  assert.equal(sessionBucket({ status: 'starting', busy: true }), 'running', 'a Session busy from its first moment is running');
  assert.equal(sessionBucket({ status: 'prompting', busy: false }), 'idle', 'a facade only being verified or starting is not running');
  assert.equal(sessionBucket({ status: 'starting', busy: false, pendingTurns: 0 }), 'idle');
  assert.equal(sessionBucket({ status: 'ready', pendingTurns: 1 }), 'running', 'a queued turn is real work');
  assert.equal(sessionBucket({ status: 'prompting', pendingPermissions: waiting }), 'waiting');
  assert.equal(sessionBucket({ status: 'idle', remoteExecution: { sleeping: true } }), 'sleeping');
  assert.equal(sessionBucket({ status: 'error' }), 'error');
  assert.equal(sessionBucket({ status: 'detached', lifecycle: 'detached' }), 'idle');
  assert.equal(sessionBucket({ status: 'closed' }), 'closed');
  assert.equal(sessionBucket({ lifecycle: 'closed', status: 'prompting', pendingPermissions: waiting }), 'closed', 'closed before anything else');
  assert.equal(sessionBucket(null), 'idle');
});

test('a historic Session being verified is not counted as running while its facade starts', async () => {
  const { service } = furnace({ sessions: [base('old', 'p1', { status: 'starting', busy: false, pendingTurns: 0 })] });
  const snapshot = await service.snapshot({ range: '7d' });
  assert.equal(snapshot.running.length, 0, 'no running row for a facade that is not doing a turn');
  assert.deepEqual(snapshot.hosts[0].sessions, { running: 0, waiting: 0, idle: 1, sleeping: 0, error: 0 });
});

test('how a host stands, from what the Host has seen and nothing it asks now', () => {
  assert.equal(hostCondition({ breaker: 'open', standing: true, lastActivityAt: NOW, now: NOW }).state, 'unreachable', 'an open circuit is said first');
  assert.equal(hostCondition({ breaker: 'half-open', standing: true, lastActivityAt: null, now: NOW }).state, 'online', 'a standing connection is online');
  assert.equal(hostCondition({ breaker: 'closed', standing: false, lastActivityAt: NOW - 60_000, now: NOW }).state, 'online', 'so is an event a minute old');
  // As the owner has it: a host one can connect to is online. The page's own reading of it is what tells.
  assert.equal(hostCondition({ breaker: 'closed', running: 1, lastActivityAt: null, now: NOW }).state, 'online', 'a Session running on it leaves no doubt');
  assert.equal(hostCondition({ breaker: 'closed', probe: { ok: true, at: NOW - HOST_PROBE_MS }, lastActivityAt: null, now: NOW }).state, 'online', 'a reading that answered within ten minutes');
  assert.deepEqual(hostCondition({ breaker: 'closed', probe: { ok: false, at: NOW - 60_000 }, lastActivityAt: NOW - HOUR, now: NOW }), { state: 'unreachable', lastActivityAt: NOW - HOUR }, 'one that did not');
  assert.deepEqual(hostCondition({ breaker: 'closed', probe: { ok: false, at: NOW - HOST_PROBE_MS - 1 }, lastActivityAt: null, now: NOW }), { state: 'unknown', lastActivityAt: null }, 'and neither, once it is older than that');
  assert.deepEqual(hostCondition({ breaker: 'closed', probe: { ok: false, at: 'yesterday' }, lastActivityAt: null, now: NOW }), { state: 'unknown', lastActivityAt: null }, 'a reading with no time is no reading');
  assert.deepEqual(hostCondition({ breaker: 'closed', standing: false, lastActivityAt: NOW - 61_000, now: NOW }), { state: 'unknown', lastActivityAt: NOW - 61_000 }, 'with nothing seen of it, its last activity is kept and it is not called online');
  assert.deepEqual(hostCondition({ breaker: 'closed', standing: false, lastActivityAt: null, now: NOW }), { state: 'unknown', lastActivityAt: null });
  assert.deepEqual(hostCondition({ breaker: 'closed', standing: false, lastActivityAt: 0, now: NOW }), { state: 'unknown', lastActivityAt: null });
});

test('a context reading and the hours of today’s activity', () => {
  assert.deepEqual(contextUsage({ used: 50_000, size: 200_000 }), { used: 50_000, size: 200_000, percent: 25 });
  assert.deepEqual(contextUsage({ used: 50_000 }), { used: 50_000, size: null, percent: null });
  assert.deepEqual(contextUsage({ used: 300, size: 200 }), { used: 300, size: 200, percent: 100 }, 'never above the whole');
  assert.deepEqual(contextUsage(null), { used: null, size: null, percent: null });
  const hourStart = Math.floor(NOW / HOUR) * HOUR;
  const events = [[...turn(hourStart - 3 * HOUR + 60_000, 'x'), ...turn(NOW - 1000, 'y', { duration: 500 })], [event('stop', hourStart + 60_000, { turnId: 'z' })], [event('stop', NOW - 14 * HOUR, { turnId: 'too-old' })]];
  const today = rangeStart('today', NOW);
  assert.deepEqual(hourlyTurns(events, { now: NOW, since: today }), [0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 2], 'from today’s midnight through its elapsed hour');
  assert.deepEqual(hourlyTurns([], { now: NOW, since: today }), new Array(11).fill(0));
  assert.deepEqual(hourlyTokens(events, { now: NOW, since: today }), Array.from({ length: 11 }, (_, index) => index === 7 || index === 10 ? tokenBucket(100, 20) : noTokenBucket()), 'token buckets use the same hours, by when the turn ended');
  assert.deepEqual(hourlyTokens([], { now: NOW, since: today }), Array.from({ length: 11 }, noTokenBucket), 'no reported turns mean null parts, not zeroes');
});

/* ---------- the gathering on the Host ---------- */

function furnace({ sessions, held = {}, steps = {}, breaker = {}, standing = {}, readings = {}, readFailure = null } = {}) {
  const calls = { ensure: [], prewarm: [], read: [], stepEnsure: [] };
  const activity = {
    peek: id => held[id] || { events: [], complete: true },
    ensure: id => { calls.ensure.push(id); return Promise.resolve(); },
    prewarm: ids => { calls.prewarm.push(ids); const stop = () => {}; stop.done = Promise.resolve(); return stop; },
  };
  const hostMetrics = {
    cached: id => readings[id] || null,
    readProfile: async (profile, path, options) => { calls.read.push({ profile: profile.id, path, ...options }); if (readFailure) throw Object.assign(new Error('ssh said so'), { code: readFailure, error: 'ssh exited 255' }); return { cpu: { percent: 7 }, at: NOW }; },
  };
  const stepLedger = {
    peek: (id, lastStop) => steps[id] || { records: [], complete: true },
    ensure: (id, lastStop) => { calls.stepEnsure.push([id, lastStop]); return Promise.resolve(); },
  };
  const service = createFurnace({ profiles: () => [{ id: 'p1', name: 'devbox', host: '10.0.0.1', remoteRoot: '~' }, { id: 'p2', name: 'devbox2', host: '10.0.0.2', remoteRoot: '/data' }],
    sessions: () => sessions, activity, stepLedger, breakerOf: profile => breaker[profile.id] || 'closed', standingOf: profile => standing[profile.id] || false, hostMetrics, now: () => NOW });
  return { service, calls };
}
const base = (id, profileId, extra = {}) => ({ id, dshSessionId: 'dsh-' + id, title: 'Session ' + id, profileId, agent: 'claude', agentLabel: 'Claude Code', status: 'ready', busy: false, pendingTurns: 0, lifecycle: 'active', config: { model: 'glm-5-4' }, updatedAt: NOW, remotePath: '/home/me/proj', ...extra });

test('the snapshot: hosts with their counts and standing, the Sessions running, what ended, and the totals', async () => {
  const today = new Date(2026, 11, 17).getTime();
  const sessions = [
    base('run', 'p1', { status: 'prompting', busy: true }),
    base('wait', 'p1', { status: 'prompting', pendingPermissions: [{ requestId: 'r', createdAt: NOW - 120_000, tool: { title: 'Write' } }] }),
    base('failed', 'p1', { agent: 'hermes', agentLabel: null, title: null }),
    base('sleep', 'p1', { remoteExecution: { sleeping: true }, status: 'detached', lifecycle: 'detached' }),
    base('gone', 'p1', { status: 'closed', lifecycle: 'closed' }),
    base('orphan', 'p9', { title: 'On a connection that was removed' }),
  ];
  const { service, calls } = furnace({ sessions, held: {
    run: { events: [event('turn_start', NOW - 60_000, { turnId: 't', submitted: true }), event('tool_call', NOW - 30_000, { turnId: 't', title: 'npm test' }), event('usage', NOW - 20_000, { used: 1000, size: 4000 })], complete: true },
    wait: { events: [], complete: false },
    failed: { events: [...turn(today + HOUR, 'f', { stopReason: 'error' })], complete: true },
    gone: { events: [...turn(today + 2 * HOUR, 'g')], complete: true },
  }, breaker: { p1: 'open' }, standing: { p2: true } });
  const snapshot = await service.snapshot({ range: '7d' });
  assert.equal(snapshot.range, '7d');
  assert.equal(snapshot.generatedAt, NOW);
  assert.equal(snapshot.pending, 1, 'one record is still being read');
  assert.ok(snapshot.stats, 'the complete Sessions are counted while one record is still being read');
  assert.equal(snapshot.stats.turns, 2, 'the waiting Session is left out of the totals');
  assert.deepEqual(calls.ensure, ['wait']);
  assert.equal(calls.prewarm.length, 1, 'the journals are asked for once');
  assert.deepEqual(snapshot.hosts.map(host => [host.id, host.name, host.state, host.sessions]), [
    ['p1', 'devbox', 'unreachable', { running: 1, waiting: 1, idle: 1, sleeping: 1, error: 0 }],
    ['p2', 'devbox2', 'online', { running: 0, waiting: 0, idle: 0, sleeping: 0, error: 0 }],
    ['p9', 'p9', 'unknown', { running: 0, waiting: 0, idle: 1, sleeping: 0, error: 0 }],
  ], 'a host with no Session is shown; a closed one is counted nowhere; a Session on a removed connection keeps its own group');
  assert.equal(snapshot.hosts[1].lastActivityAt, null);
  assert.deepEqual(snapshot.hosts[0].latest, { sessionId: 'run', dshSessionId: 'dsh-run', title: 'Session run' }, 'the newest Session on the host: the first of those read at the same moment');
  assert.equal(snapshot.hosts[1].latest, null, 'a host with no Session has none');
  assert.equal('activity' in snapshot.hosts[0], false, 'the activity series is global, not kept for a host');
  assert.deepEqual(snapshot.activity.counts, [0, 0, 0, 0, 0, 0, 2], 'complete Sessions fill the activity series at once');
  assert.equal(snapshot.hosts[0].turnsToday, 2, 'the failed turn and the turn of the closed Session');
  assert.deepEqual(snapshot.running.map(row => [row.sessionId, row.bucket, row.since, row.tool, row.waitingSince]), [
    ['run', 'running', NOW - 60_000, 'npm test', null],
    ['wait', 'waiting', null, null, NOW - 120_000],
  ], 'oldest first');
  assert.deepEqual(snapshot.running[0].context, { used: 1000, size: 4000, percent: 25 });
  assert.equal(snapshot.running[0].title, 'Session run');
  assert.equal(snapshot.running[1].waitingFor, 'Write');
  assert.equal('attention' in snapshot, false, 'the removed Needs you data is no longer part of the snapshot');
  assert.equal('attentionCount' in snapshot, false, 'and neither is its header count');
  assert.deepEqual(snapshot.recent.map(row => [row.sessionId, row.stopReason, row.durationMs, row.turnsToday]), [['gone', 'end_turn', 60_000, 1], ['failed', 'error', 60_000, 1]], 'the newest ending first, closed Sessions included');

  const complete = await furnace({ sessions, held: { failed: { events: [...turn(today + HOUR, 'f', { stopReason: 'error' })], complete: true }, gone: { events: [...turn(today + 2 * HOUR, 'g')], complete: true }, run: { events: [], complete: true, unavailable: true } } }).service.snapshot({ range: 'today' });
  assert.equal(complete.pending, 0);
  assert.equal(complete.stats.unavailable, 1, 'a record that could not be read is named');
  assert.equal(complete.stats.turns, 2);
  assert.equal('attention' in complete, false, 'the snapshot has no Needs you data in any range');
  assert.deepEqual(complete.activity, { unit: 'hour', counts: [0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0], tokens: Array.from({ length: 11 }, (_, index) => index === 1 || index === 2 ? tokenBucket(100, 20) : noTokenBucket()) }, 'today counts turns and their reported tokens in each elapsed local hour from midnight');
  assert.equal(complete.activity.counts.reduce((sum, n) => sum + n, 0), complete.stats.turns, 'the hourly total is the range total');
  await assert.rejects(service.snapshot({ range: '30d' }), { code: 'invalid_furnace_range' });
});

test('a record still being read is left out without holding back the other records', async () => {
  const doneEvents = turn(NOW - 2 * HOUR, 'done'), readingEvents = turn(NOW - HOUR, 'reading');
  const sessions = [base('done', 'p1'), base('reading', 'p1')];
  const held = { done: { events: doneEvents, complete: true }, reading: { events: readingEvents, complete: false } };
  const { service, calls } = furnace({ sessions, held });
  const first = await service.snapshot({ range: '7d' });
  assert.equal(first.pending, 1);
  assert.ok(first.stats, 'the page has figures at once while one record is still being read');
  assert.equal(first.stats.turns, 1, 'only the complete Session is counted');
  assert.deepEqual(first.activity.counts, [0, 0, 0, 0, 0, 0, 1], 'the activity series follows the same complete Sessions');
  assert.deepEqual(calls.ensure, ['reading']);
  held.reading.complete = true;
  const after = await service.snapshot({ range: '7d' });
  assert.equal(after.pending, 0);
  assert.equal(after.stats.turns, 2, 'the record is counted as soon as the Host has it complete');
  assert.deepEqual(after.activity.counts, [0, 0, 0, 0, 0, 0, 2]);

  const cold = await furnace({ sessions, held: { done: { events: doneEvents, complete: false }, reading: { events: readingEvents, complete: false } } }).service.snapshot({ range: '7d' });
  assert.equal(cold.pending, 2);
  assert.ok(cold.stats, 'an unfinished cold read still gives the page a report to draw');
  assert.equal(cold.stats.turns, 0, 'nothing incomplete is estimated');
  assert.deepEqual(cold.activity.counts, [0, 0, 0, 0, 0, 0, 0]);
});

test('a step ledger behind the newest stop holds back only its Session, and available step records feed TTFT/TPS', async () => {
  const sessions = [base('done', 'p1'), base('waiting', 'p1')];
  const doneEvents = turn(NOW - 2 * HOUR, 'done', { duration: 10_000, usage: { input: 100, output: 50 } });
  const doneStop = doneEvents.find(event => event.type === 'stop');
  const steps = {
    done: { records: [{ seq: doneStop.seq, turnId: 'done', ts: doneStop.ts, submitted: true, ttftMs: [1000, 500], decodeMs: 2000, complete: true, output: 50 }], complete: true },
    waiting: { records: [], complete: false },
  };
  const held = { done: { events: doneEvents, complete: true }, waiting: { events: turn(NOW - HOUR, 'waiting'), complete: true } };
  const { service, calls } = furnace({ sessions, held, steps });
  const first = await service.snapshot({ range: '7d' });
  assert.equal(first.pending, 1, 'one Session has step records behind its newest stop');
  assert.equal(first.stats.turns, 1);
  assert.equal(first.stats.ttft.count, 2, 'both timed steps of the complete Session are counted');
  assert.equal(first.stats.tps, 25, '50 tokens over 2 decode seconds');
  assert.deepEqual(calls.stepEnsure.map(([id]) => id), ['waiting']);
  assert.equal(calls.ensure.length, 0, 'the activity file was already complete and not scanned again');
  steps.waiting.complete = true;
  const after = await service.snapshot({ range: '7d' });
  assert.equal(after.pending, 0);
  assert.equal(after.stats.turns, 2);
  assert.equal(after.stats.ttft.count, 2, 'the new Session has no timed steps yet');
  assert.equal(after.stats.tps, 25);

  const unavailable = await furnace({ sessions: [base('u', 'p1')], held: { u: { events: turn(NOW - HOUR, 'u'), complete: true } }, steps: { u: { records: [], complete: true, unavailable: true } } }).service.snapshot({ range: '7d' });
  assert.equal(unavailable.stats.unavailable, 1, 'a step ledger read that failed is named');
  assert.equal(unavailable.pending, 0);
});

test('the activity series follows the range: today’s elapsed hours, or one bucket per day for seven days', async () => {
  const sessions = [base('a', 'p1'), base('b', 'p2')];
  const held = {
    a: { events: [...turn(NOW - 2 * HOUR, 'a')], complete: true },
    b: { events: [...turn(NOW - HOUR, 'b')], complete: true },
  };
  const fake = furnace({ sessions, held });
  const week = await fake.service.snapshot({ range: '7d' });
  assert.deepEqual(week.activity, { unit: 'day', counts: [0, 0, 0, 0, 0, 0, 2], tokens: [...Array.from({ length: 6 }, noTokenBucket), tokenBucket(200, 40)] }, 'seven calendar days, oldest first, with both hosts’ turns and token reports in the one global series');
  assert.equal(week.activity.counts.reduce((sum, n) => sum + n, 0), week.stats.turns, 'the daily buckets add up to the range’s turns');
  assert.equal('activity' in week.hosts[0], false, 'the activity series is global, not kept for a host');
  assert.equal('activity' in week.hosts[1], false);
  const today = await fake.service.snapshot({ range: 'today' });
  assert.deepEqual(today.activity, { unit: 'hour', counts: [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0], tokens: Array.from({ length: 11 }, (_, index) => index === 8 || index === 9 ? tokenBucket(100, 20) : noTokenBucket()) }, 'today’s elapsed local hours from midnight carry the same turns and their tokens');
  assert.equal(today.activity.counts.reduce((sum, n) => sum + n, 0), today.stats.turns, 'the hourly buckets add up to the range’s turns');
  assert.equal('hourly' in today, false, 'the fixed twelve-hour strip is gone');
});

test('a host\x27s resources are read only for an idle host, at most once a minute, and whether it answered is kept', async () => {
  const running = [base('a', 'p1', { status: 'prompting', busy: true })];
  let fake = furnace({ sessions: running, readings: { p1: { cpu: { percent: 3 }, at: NOW - 1000 } } });
  assert.deepEqual(await fake.service.resources({ profileId: 'p1' }), { reason: 'busy', metrics: { cpu: { percent: 3 }, at: NOW - 1000 } }, 'a host with a Session running is not asked; a recent reading of a header is shown');
  assert.equal(fake.calls.read.length, 0);
  fake = furnace({ sessions: running, readings: { p1: { cpu: { percent: 3 }, at: NOW - RESOURCES_STALE_MS - 1 } } });
  assert.deepEqual(await fake.service.resources({ profileId: 'p1' }), { reason: 'busy', metrics: null }, 'and one that is older than that is not');
  fake = furnace({ sessions: [base('w', 'p1', { status: 'prompting', pendingPermissions: [{ createdAt: NOW }] })] });
  assert.equal((await fake.service.resources({ profileId: 'p1' })).reason, 'busy', 'waiting for a person is busy too');
  fake = furnace({ sessions: [], breaker: { p1: 'open' }, standing: { p1: true } });
  assert.deepEqual(await fake.service.resources({ profileId: 'p1' }), { reason: 'unreachable', metrics: null });
  assert.equal(fake.calls.read.length, 0, 'a host whose circuit is open is not asked either');
  // An idle host is read, whether or not a connection of the plugin's stands for it — the owner has a host one can
  // connect to as online, and the reading is what tells (2026-12-17).
  fake = furnace({ sessions: [base('idle', 'p1')], readings: { p1: { cpu: { percent: 9 }, at: NOW - 60_000 } } });
  assert.deepEqual(await fake.service.resources({ profileId: 'p1' }), { reason: 'read', metrics: { cpu: { percent: 7 }, at: NOW } });
  assert.deepEqual(fake.calls.read, [{ profile: 'p1', path: '/home/me/proj', maxAgeMs: RESOURCES_INTERVAL_MS, priority: 'background' }], 'on the plugin\x27s usual terms, behind everything else, a minute to a reading');
  assert.equal((await fake.service.snapshot({ range: '7d' })).hosts[0].state, 'online', 'and the host is online from then on');
  fake = furnace({ sessions: [base('idle', 'p1', { remotePath: '/home/me/a', updatedAt: 1 }), base('newer', 'p1', { remotePath: '/home/me/b', updatedAt: 2 })], standing: { p1: true } });
  await fake.service.resources({ profileId: 'p1' });
  assert.equal(fake.calls.read[0].path, '/home/me/b', 'the disk is the one the newest Session sits on');
  fake = furnace({ sessions: [] });
  await fake.service.resources({ profileId: 'p2' });
  assert.equal(fake.calls.read[0].path, '/data', 'with no Session, the connection\x27s own root');
  await assert.rejects(fake.service.resources({ profileId: 'nope' }), { code: 'profile_not_found' });
  // Asked for by hand, an idle host is read anew.
  fake = furnace({ sessions: [] });
  assert.deepEqual(await fake.service.resources({ profileId: 'p2', refresh: true }), { reason: 'read', metrics: { cpu: { percent: 7 }, at: NOW } });
  assert.deepEqual(fake.calls.read, [{ profile: 'p2', path: '/data', maxAgeMs: 0 }], 'read anew, on the usual terms of any command');
  fake = furnace({ sessions: [base('run', 'p1', { status: 'prompting', busy: true })] });
  assert.equal((await fake.service.resources({ profileId: 'p1', refresh: true })).reason, 'busy', 'but a host with a Session running is never asked, by hand or otherwise');
  assert.equal(fake.calls.read.length, 0);
});

test('a host that did not answer is said so with ssh\x27s words and known as one that cannot be reached; other failures are the Host\x27s', async () => {
  const fail = code => async () => { throw Object.assign(new Error(code), { code }); };
  let read = fail('remote_host_circuit_open');
  const service = createFurnace({ profiles: () => [{ id: 'p1', name: 'devbox' }], sessions: () => [{ ...base('idle', 'p1'), updatedAt: NOW - HOUR }], activity: { peek: () => ({ events: [], complete: true }), prewarm: () => ({ done: Promise.resolve() }) },
    stepLedger: { peek: () => ({ records: [], complete: true }), ensure: () => Promise.resolve() },
    standingOf: () => false, hostMetrics: { cached: () => null, readProfile: (...args) => read(...args) }, now: () => NOW });
  assert.deepEqual(await service.resources({ profileId: 'p1' }), { reason: 'unreachable', metrics: null }, 'the scheduler\x27s circuit says so first, and nothing is sent');
  assert.equal((await service.snapshot({ range: '7d' })).hosts[0].state, 'unknown', 'a host the page has not read yet is not called anything');
  read = fail('ssh_timeout');
  assert.deepEqual(await service.resources({ profileId: 'p1' }), { reason: 'unreachable', metrics: null, error: 'ssh_timeout' }, 'ssh\x27s own code is the word');
  assert.equal((await service.snapshot({ range: '7d' })).hosts[0].state, 'unreachable', 'and the host is known as one that cannot be reached');
  read = async () => ({ cpu: { percent: 1 }, at: NOW });
  assert.equal((await service.resources({ profileId: 'p1' })).reason, 'read');
  assert.equal((await service.snapshot({ range: '7d' })).hosts[0].state, 'online', 'until it answers again');
  read = fail('host_metrics_parse_failed');
  await assert.rejects(service.resources({ profileId: 'p1' }), { code: 'host_metrics_parse_failed' }, 'what is not ssh\x27s is the Host\x27s to answer for');
});
