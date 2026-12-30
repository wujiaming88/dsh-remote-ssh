// The overview page (src/client/furnace.js and furnace-model.js): what a person gets, from the Host's answers to what is
// drawn — bare outlines and no figure until the first answer, "—" for what was not reported, each row opening its
// Session, a host with a Session running never asked for its resources, and nothing asked at all while the page is off
// screen.
//
// What runs where. The model is tested under any node. The page is rendered into a real DOM with React and used like a
// person uses it, which needs two things this repository does not depend on, given by two variables:
//   DSH_UI_DEPS        a directory whose node_modules hold react, react-dom and jsdom
//   DSH_INSTALL_DIR    the DSH installation its own packages are resolved from
// and the DSH's own Electron as the runtime (ELECTRON_RUN_AS_NODE=1), as the app runs them. Under plain node this file
// is run once more in that Electron, named by DSH_NODE_EXECUTABLE, and its summary is checked here.
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('coverage-client-views-furnace.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

import { PANEL_ID, RANGES, RESOURCE_INTERVAL_MS, RESOURCE_STALE_MS, agentOrder, averageTurn, chartModel, dayLabel, hostName, hostNames, minutesAgo,
  resourceBars, resourceView, breakdownRows, hostStanding, rowSessionId, runningProgress, shouldReadResources, turnHistogram, histogramTotal, histogramPeak, dailyValues, takeResources, takeSnapshot, tokenTotals, tokenActivity, cacheHitRate, toolCallsPerTurn, pendingRetryDelay } from '../src/client/furnace-model.js';

const furnaceCss = readFileSync(new URL('../src/client/furnace.css', import.meta.url), 'utf8');
const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
const uiDeps = process.env.DSH_UI_DEPS ? realpathSync(process.env.DSH_UI_DEPS) : '';
if (installed && uiDeps) registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('.css')) return next(specifier, context);
    if (/^(react|react-dom|scheduler)(\/|$)/.test(specifier)) return next(specifier, { ...context, parentURL: pathToFileURL(join(uiDeps, 'package.json')).href });
    return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
  },
  load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default "";', shortCircuit: true } : next(url, context); },
});
if (installed && uiDeps) (await import('./helpers/ui-primitives.mjs')).installUiPrimitives();

// The page keeps its own clock, so the figures of the fixture are moments relative to now.
const NOW = Date.now(), HOUR = 60 * 60 * 1000;
const noTokens = () => ({ input: null, output: null, cachedRead: null, cachedWrite: null });
const tokenUse = (input, output, cachedRead = null, cachedWrite = null) => ({ input, output, cachedRead, cachedWrite });

// ---- furnace-model.js -----------------------------------------------------------------------------------------

const snapshot = () => ({ ok: true, generatedAt: NOW, activity: { unit: 'day', counts: [0, 0, 0, 0, 0, 5, 7], tokens: [noTokens(), noTokens(), noTokens(), noTokens(), noTokens(), tokenUse(400, 100), tokenUse(800, 200, 900)] }, range: '7d', since: NOW - 6 * 86400000, pending: 0, unavailable: 0,
  hosts: [{ id: 'p1', name: 'devbox', host: '10.0.0.1', state: 'online', lastActivityAt: NOW - 30_000, sessions: { running: 1, waiting: 0, idle: 2, sleeping: 1, error: 0 }, turnsToday: 99, latest: { sessionId: 'acp_a', dshSessionId: 'dsh-a', title: 'A' } },
    { id: 'p2', name: 'devbox2', host: '10.0.0.2', state: 'unreachable', lastActivityAt: NOW - 2 * HOUR, sessions: { running: 0, waiting: 0, idle: 0, sleeping: 0, error: 1 }, turnsToday: 0, latest: null }],
  running: [{ sessionId: 'acp_a', dshSessionId: 'dsh-a', title: 'Fix the login', profileId: 'p1', agent: 'claude', agentLabel: 'Claude Code', bucket: 'running', since: NOW - 125_000, waitingSince: null, waitingFor: null, tool: 'npm test', context: { used: 50_000, size: 200_000, percent: 25 } },
    { sessionId: 'acp_b', dshSessionId: 'dsh-b', title: null, profileId: 'p1', agent: 'codex', agentLabel: 'Codex', bucket: 'waiting', since: NOW - 200_000, waitingSince: NOW - 40_000, waitingFor: 'Write', tool: null, context: { used: null, size: null, percent: null } }],
  recent: [{ sessionId: 'acp_c', dshSessionId: 'dsh-c', title: 'Write docs', profileId: 'p2', agent: 'hermes', agentLabel: 'Hermes', endedAt: NOW - HOUR, stopReason: 'end_turn', durationMs: 90_000, turnsToday: 3 }],
  stats: { sessions: 4, turns: 12, toolCalls: 30, failedTurns: 1, ttft: { count: 12, averageMs: 3000, medianMs: 2000, p90Ms: 6000, maxMs: 8000 }, tps: 48.6, asks: 3, durations: { count: 12, averageMs: 80_000, medianMs: 60_000, p90Ms: 120_000, maxMs: 200_000 }, waits: { count: 3, averageMs: 5000, medianMs: 5000, maxMs: 9000 },
    tokens: { input: 1200, output: 300, cachedRead: 900, cachedWrite: null, agents: ['claude', 'codex'], turns: 5 },
    byAgent: { claude: { sessions: 3, turns: 8, toolCalls: 20, asks: 2, durations: { count: 8, averageMs: 60_000, medianMs: 60_000, maxMs: 90_000 }, tokens: { input: 1000, output: 250, cachedRead: 900, cachedWrite: null, turns: 4 } },
      codex: { sessions: 1, turns: 4, toolCalls: 10, asks: 1, durations: { count: 4, averageMs: 120_000, medianMs: 120_000, maxMs: 150_000 }, tokens: { input: 200, output: 50, cachedRead: null, cachedWrite: null, turns: 1 } } },
    byModel: { 'glm-5-4': { sessions: 3, turns: 8, toolCalls: 20, asks: 2, durations: { count: 8, averageMs: 60_000, medianMs: 60_000, maxMs: 90_000 }, tokens: { input: 1000, output: 250, cachedRead: 900, cachedWrite: null, turns: 4 } }, unknown: { sessions: 1, turns: 4, toolCalls: 10, asks: 1, durations: { count: 4, averageMs: 120_000, medianMs: 120_000, maxMs: 150_000 }, tokens: { input: 200, output: 50, cachedRead: null, cachedWrite: null, turns: 1 } } },
    byDay: [{ day: '2026-12-11', turns: 0, toolCalls: 0, byAgent: {}, tokens: noTokens() }, { day: '2026-12-12', turns: 0, toolCalls: 0, byAgent: {}, tokens: noTokens() }, { day: '2026-12-13', turns: 0, toolCalls: 0, byAgent: {}, tokens: noTokens() }, { day: '2026-12-14', turns: 0, toolCalls: 0, byAgent: {}, tokens: noTokens() },
      { day: '2026-12-15', turns: 0, toolCalls: 0, byAgent: {}, tokens: noTokens() }, { day: '2026-12-16', turns: 5, toolCalls: 12, byAgent: { claude: 5 }, tokens: tokenUse(400, 100) }, { day: '2026-12-17', turns: 7, toolCalls: 18, byAgent: { claude: 3, codex: 4 }, tokens: tokenUse(800, 200, 900) }] } });

// Today's activity is the elapsed local hours (00:00 through the current hour), as the Host builds it. The counts
// below are fixed for every run length so morning clocks (a shorter array) never index past the end.
const TODAY_START = (() => { const start = new Date(NOW); start.setHours(0, 0, 0, 0); return start.getTime(); })();
const TODAY_HOURS = Math.floor((NOW - TODAY_START) / HOUR) + 1;
function todaySnapshot() {
  const counts = new Array(TODAY_HOURS).fill(0);
  counts[TODAY_HOURS - 1] = 4;
  if (TODAY_HOURS > 1) counts[0] = 2;
  if (TODAY_HOURS > 3) counts[2] = 1;
  if (TODAY_HOURS > 5) counts[4] = 1;
  const tokenHours = Array.from({ length: TODAY_HOURS }, noTokens);
  tokenHours[TODAY_HOURS - 1] = TODAY_HOURS > 1 ? tokenUse(1000, 260, 900) : tokenUse(1200, 300, 900);
  if (TODAY_HOURS > 1) tokenHours[0] = tokenUse(200, 40);
  const snap = snapshot();
  snap.range = 'today'; snap.since = TODAY_START; snap.activity = { unit: 'hour', counts, tokens: tokenHours };
  return snap;
}

test('while records are still being read the page retries soon at first, then eases back to its quarter-minute poll', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 99].map(pendingRetryDelay), [250, 500, 1000, 2000, 4000, 8000, 15000, 15000, 15000]);
  assert.equal(pendingRetryDelay(), 250); assert.equal(pendingRetryDelay(-1), 250); assert.equal(pendingRetryDelay('x'), 250);
});

test('an answer is taken only when it is the whole picture; anything else is no answer', () => {
  assert.equal(takeSnapshot(snapshot())?.hosts.length, 2);
  assert.equal(takeSnapshot({ ok: false, code: 'x' }), null);
  assert.equal(takeSnapshot(null), null);
  for (const broken of [{ hosts: null }, { running: null }, { recent: 'no' }, { generatedAt: 'now' }, { range: '30d' }])
    assert.equal(takeSnapshot({ ...snapshot(), ...broken }), null, JSON.stringify(broken));
  assert.equal(takeResources({ ok: true, reason: 'read', metrics: {} })?.reason, 'read');
  assert.equal(takeResources({ ok: false }), null);
  assert.equal(takeResources(null), null);
  assert.equal(takeResources({ ok: true }), null, 'a reading says why it is what it is');
});

test('a host is asked for its resources at most once a minute, whatever its standing: the Host decides what a reading costs', () => {
  const host = snapshot().hosts[0];
  assert.equal(shouldReadResources(host, undefined, NOW), true);
  assert.equal(shouldReadResources(host, { at: NOW - RESOURCE_INTERVAL_MS + 1 }, NOW), false);
  assert.equal(shouldReadResources(host, { at: NOW - RESOURCE_INTERVAL_MS }, NOW), true);
  assert.equal(shouldReadResources({ ...host, state: 'unreachable' }, undefined, NOW), true, 'a host that could not be reached is asked again: the answer is what tells whether it is back');
  assert.equal(shouldReadResources(host, { at: 'soon' }, NOW), true);
});

test('what a host\'s card shows: a Session that has begun makes the host one that is not asked, at once, and a reading is shown only while it is current', () => {
  // Seen in the owner's window on 2026-12-17: a Session had just begun on a host whose card still said no connection stood.
  const idle = { id: 'p1', state: 'idle', sessions: { running: 0, waiting: 0, idle: 3 } }, busy = { id: 'p1', state: 'idle', sessions: { running: 1, waiting: 0, idle: 2 } };
  const waiting = { id: 'p1', state: 'idle', sessions: { running: 0, waiting: 1, idle: 2 } };
  const read = { reason: 'read', metrics: { cpu: { percent: 4 }, at: NOW - 30_000 } }, stale = { reason: 'read', metrics: { cpu: { percent: 4 }, at: NOW - RESOURCE_STALE_MS - 1 } };
  assert.deepEqual(resourceView(idle, null, NOW), { reason: 'none', metrics: null });
  assert.deepEqual(resourceView(idle, read, NOW), { reason: 'read', metrics: read.metrics });
  assert.deepEqual(resourceView(busy, null, NOW), { reason: 'busy', metrics: null }, 'said before the Host is asked');
  assert.deepEqual(resourceView(idle, { reason: 'unreachable', metrics: null, error: 'ssh exited 255' }, NOW), { reason: 'unreachable', metrics: null, error: 'ssh exited 255' }, 'a host that did not answer is said so with ssh\x27s words');
  assert.deepEqual(resourceView(waiting, read, NOW), { reason: 'busy', metrics: read.metrics }, 'a reading of the last ten minutes stays');
  assert.deepEqual(resourceView(busy, stale, NOW), { reason: 'busy', metrics: null }, 'and one older than that does not');
  assert.deepEqual(resourceView(idle, stale, NOW), { reason: 'read', metrics: null }, 'an old reading is no figure on any host');
  assert.deepEqual(resourceView({ ...busy, state: 'unreachable' }, read, NOW), { reason: 'unreachable', metrics: null, error: null }, 'a host that cannot be reached is said so first');
  // Seen in the owner's window on 2026-12-17: three hosts read a moment before, and every one still "not checked" until the next picture.
  assert.equal(hostStanding({ state: 'unknown' }, read), 'online', 'a host that has just answered is online at once');
  assert.equal(hostStanding({ state: 'online' }, { reason: 'unreachable', metrics: null }), 'unreachable', 'and one that has just refused is not');
  assert.equal(hostStanding({ state: 'online' }, null), 'online');
  assert.equal(hostStanding(null, null), 'unknown');
});

test('the bars of a host\'s resources: a part not reported is no bar, and the disk is the whole of its file system', () => {
  const metrics = { cpu: { percent: 12, cores: 8 }, memory: { percent: 40, usedBytes: 4, totalBytes: 10 }, disk: { percent: 83, usedBytes: 5, totalBytes: 6, availBytes: 1 } };
  assert.deepEqual(resourceBars(metrics), { cpu: { percent: 12, detail: 8 }, memory: { percent: 40, detail: 10 }, disk: { percent: 83, detail: 6 } });
  assert.deepEqual(resourceBars({}), { cpu: null, memory: null, disk: null });
  assert.deepEqual(resourceBars(null), { cpu: null, memory: null, disk: null });
  assert.deepEqual(resourceBars({ cpu: { percent: 140 } }), { cpu: { percent: 100, detail: null }, memory: null, disk: null }, 'never above the whole');
  assert.deepEqual(resourceBars({ cpu: { percent: 'x' } }).cpu, null);
  assert.deepEqual(resourceBars({ memory: { percent: 50, totalBytes: -1 } }).memory, { percent: 50, detail: null });
});

test('the chart: one bar per day of the range, cut into the Agents\' shares, coloured by the order the Agents are known in', () => {
  const chart = chartModel(snapshot().stats);
  assert.equal(chart.days.length, 7);
  assert.equal(chart.max, 7);
  assert.equal(chart.total, 12);
  assert.deepEqual(chart.agents, [{ agent: 'claude', index: 0 }, { agent: 'codex', index: 1 }]);
  assert.deepEqual(chart.days[5].shares.map(share => [share.agent, share.turns, share.percent, share.first, share.last]), [['claude', 5, 100, true, true]]);
  assert.deepEqual(chart.days[6].shares.map(share => [share.agent, share.turns, share.percent]), [['claude', 3, 42.9], ['codex', 4, 57.1]]);
  assert.deepEqual(chart.days[0], { day: '2026-12-11', turns: 0, toolCalls: 0, segments: [], shares: [] });
  assert.equal(chartModel(null), null);
  assert.equal(chartModel({ byDay: 'none' }), null);
  const empty = chartModel({ byDay: [{ day: '2026-12-17', turns: 0, byAgent: {} }] });
  assert.equal(empty.max, 1, 'an empty day still has a scale');
  assert.equal(agentOrder('claude'), 0);
  assert.equal(agentOrder('codex'), 1);
  assert.equal(agentOrder('hermes'), 2);
  assert.equal(agentOrder('pi'), 3);
  assert.equal(agentOrder('traecli'), 4);
  assert.ok(agentOrder('custom-agent') >= 5 && agentOrder('custom-agent') <= 8, 'an Agent not known keeps a colour of its own');
  assert.equal(agentOrder('custom-agent'), agentOrder('custom-agent'));
  assert.ok(agentOrder(null) >= 5);
});

test('the activity histogram, the figures of the statistics, the header and the rows', () => {
  const histogram = turnHistogram([0, 1, 2, 1, 0, 0, 0, 0, 0, 0, 0, 3]);
  assert.deepEqual(histogram.map(hour => hour.count), [0, 1, 2, 1, 0, 0, 0, 0, 0, 0, 0, 3], 'the exact count of each hour');
  assert.equal(histogramTotal(histogram), 7, 'the total across the buckets of the chosen range');
  assert.equal(histogramPeak(histogram), 3, 'the tallest bucket sets the colour scale');
  assert.deepEqual(turnHistogram([null, 'x', -1]).map(hour => hour.count), [0, 0, 0]);
  assert.deepEqual(turnHistogram([]), []);
  assert.deepEqual(turnHistogram(null), []);
  assert.equal(turnHistogram([9])[0].count, 9, 'a busy hour keeps every turn; nothing is capped');
  assert.equal(histogramPeak(turnHistogram([1, 9, 2])), 9);
  assert.equal(histogramPeak([]), 0);
  assert.deepEqual(dailyValues(snapshot().stats, 'turns'), [0, 0, 0, 0, 0, 5, 7]);
  assert.deepEqual(dailyValues(snapshot().stats, 'toolCalls'), [0, 0, 0, 0, 0, 12, 18]);
  assert.deepEqual(dailyValues(null, 'turns'), []);
  assert.deepEqual(dailyValues({ byDay: [{ turns: 4, toolCalls: -1 }] }, 'toolCalls'), [0]);
  assert.equal(averageTurn(snapshot().stats), '1m 20s');
  assert.equal(averageTurn({ durations: null }), null);
  assert.equal(averageTurn(null), null);
  assert.deepEqual(tokenTotals(snapshot().stats), { input: 1200, output: 300, cachedRead: 900, cachedWrite: null }, 'the cache is summed where an Agent named it, and left unsaid otherwise');
  assert.deepEqual(tokenTotals({ tokens: { input: null, output: 5 } }), { input: null, output: 5, cachedRead: null, cachedWrite: null });
  assert.deepEqual(tokenTotals(null), { input: null, output: null, cachedRead: null, cachedWrite: null });
  assert.deepEqual(tokenActivity(snapshot().activity).map(bucket => [bucket.input, bucket.output, bucket.cachedRead, bucket.cachedWrite]),
    [[null, null, null, null], [null, null, null, null], [null, null, null, null], [null, null, null, null], [null, null, null, null], [400, 100, null, null], [800, 200, 900, null]],
    'the token buckets align with the activity counts and keep unreported parts null');
  assert.deepEqual(tokenActivity({ counts: [0, 1], tokens: [{ input: 3, output: -1, cachedRead: 4 }, {}] }),
    [{ input: 3, output: null, cachedRead: 4, cachedWrite: null }, { input: null, output: null, cachedRead: null, cachedWrite: null }], 'invalid parts are gaps, not numbers');
  assert.deepEqual(tokenActivity({ counts: [0], tokens: null }), []);
  assert.deepEqual(tokenActivity({ counts: [0, 1], tokens: [{}] }), [], 'a series of another length than the time buckets is not used');
  assert.equal(cacheHitRate(snapshot().stats).toFixed(1), '42.9', 'cache read over uncached input + cache read + cache write');
  assert.equal(cacheHitRate({ tokens: { input: 300, cachedRead: 600, cachedWrite: 100 } }), 60);
  assert.equal(cacheHitRate({ tokens: { input: 0, cachedRead: null } }), null, 'no reported cache read is not a zero hit');
  assert.equal(cacheHitRate({ tokens: { cachedRead: 0, input: 0 } }), null);
  assert.equal(cacheHitRate(null), null);
  assert.equal(toolCallsPerTurn(snapshot().stats), 2.5);
  assert.equal(toolCallsPerTurn({ turns: 0, toolCalls: 5 }), null);
  assert.equal(toolCallsPerTurn(null), null);
  // The breakdown: the most turns first, each row with its figures; by Agent or by model, as asked.
  assert.deepEqual(breakdownRows(snapshot().stats, 'agent').map(row => [row.key, row.sessions, row.turns, row.averageMs, row.tokens.cachedRead]), [['claude', 3, 8, 60_000, 900], ['codex', 1, 4, 120_000, null]]);
  assert.deepEqual(breakdownRows(snapshot().stats, 'model').map(row => row.key), ['glm-5-4', 'unknown']);
  assert.deepEqual(breakdownRows({ byAgent: {} }, 'agent'), []);
  assert.deepEqual(breakdownRows(null, 'agent'), []);
  assert.equal(hostName({ name: 'devbox' }), 'devbox');
  assert.equal(hostName({ host: '10.0.0.1' }), '10.0.0.1');
  assert.equal(hostName({ id: 'p9' }), 'p9');
  assert.equal(hostName(null), '');
  assert.deepEqual([...hostNames(snapshot()).entries()], [['p1', 'devbox'], ['p2', 'devbox2']]);
  assert.equal(hostNames(null).size, 0);
  assert.equal(rowSessionId({ dshSessionId: 'dsh-a' }), 'dsh-a');
  assert.equal(rowSessionId({ dshSessionId: '' }), null);
  assert.equal(rowSessionId(null), null);
  assert.deepEqual(runningProgress(snapshot().running[0], NOW), { elapsed: '2m 5s', waiting: null });
  assert.deepEqual(runningProgress(snapshot().running[1], NOW), { elapsed: '3m 20s', waiting: '40s' });
  assert.deepEqual(runningProgress({ since: 'x' }, NOW), { elapsed: null, waiting: null });
  assert.equal(dayLabel('2026-12-16', 5, 6, key => key), '12/16');
  assert.equal(dayLabel('2026-12-17', 6, 6, key => key), 'furnace.chart.today');
  assert.equal(minutesAgo(NOW - 5 * 60_000 - 59_000, NOW), 5);
  assert.equal(minutesAgo(NOW + 60_000, NOW), 0);
  assert.equal(minutesAgo(null, NOW), null);
  assert.equal(RANGES.at(-1), '7d', 'the page opens on the week');
  assert.equal(PANEL_ID, 'alchemy-furnace');
});

// ---- furnace.js, the page --------------------------------------------------------------------------------------
if (installed && uiDeps) {
  const requireDeps = createRequire(join(uiDeps, 'package.json'));
  const { JSDOM } = requireDeps('jsdom');
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/' });
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLCanvasElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'getComputedStyle'])
    Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  // Chart.js paints into a 2D canvas. JSDOM has no canvas implementation, so give each canvas its own no-op context:
  // the chart data, options and plugin lifecycle still run in these page tests, as they do in the app.
  const contexts = new WeakMap();
  dom.window.HTMLCanvasElement.prototype.getContext = function (kind) {
    if (kind !== '2d') return null;
    let context = contexts.get(this);
    if (!context) {
      context = new Proxy({ canvas: this }, {
        get(target, property) {
          if (property === 'measureText') return text => ({ width: String(text).length * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 });
          if (property === 'createLinearGradient' || property === 'createRadialGradient') return () => ({ addColorStop() {} });
          if (property === 'getLineDash') return () => [];
          if (property === 'canvas') return target.canvas;
          if (property in target) return target[property];
          return () => {};
        },
        set(target, property, value) { target[property] = value; return true; }
      });
      contexts.set(this, context);
    }
    return context;
  };
  class TestResizeObserver { constructor(callback) { this.callback = callback; } observe() {} unobserve() {} disconnect() {} }
  globalThis.ResizeObserver = TestResizeObserver;
  dom.window.ResizeObserver = TestResizeObserver;
  globalThis.requestAnimationFrame = callback => setTimeout(() => callback(Date.now()), 0);
  globalThis.cancelAnimationFrame = id => clearTimeout(id);
  dom.window.requestAnimationFrame = globalThis.requestAnimationFrame;
  dom.window.cancelAnimationFrame = globalThis.cancelAnimationFrame;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.CustomEvent = dom.window.CustomEvent;

  const { Chart } = await import('chart.js');
  const React = (await import('react')).default;
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react');
  const { locale } = await import('../src/client/shared.js');
  const { messages: furnaceMessages } = await import('../src/client/furnace-messages.js');
  const { installFurnace, FurnaceIcon, withAlpha, placeChartTooltip } = await import('../src/client/furnace.js');
  const { default: baseMessages } = await import('../src/client/zh.js');
  const table = { ...baseMessages, ...furnaceMessages.zh };
  locale.t = (key, params) => { const template = table[key] ?? key; return params ? template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match) : template; };
  locale.subscribe = () => () => {};
  locale.getSnapshot = () => 0;

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const text = (selector, root = document) => $(selector, root)?.textContent ?? null;
  const chartOf = (selector, root = document) => {
    const node = $(selector, root);
    const canvas = node?.matches?.('canvas') ? node : $('canvas', node);
    return canvas ? Chart.getChart(canvas) : null;
  };

  test('the graded heat colours read hex, rgb, hsl and leave other colour syntax to CSS', () => {
    assert.equal(withAlpha('#2f66f5', .5), 'rgba(47, 102, 245, 0.5)');
    assert.equal(withAlpha('#abc', .5), 'rgba(170, 187, 204, 0.5)');
    assert.equal(withAlpha('rgb(10, 20, 30)', .25), 'rgba(10, 20, 30, 0.25)');
    assert.equal(withAlpha('hsl(0 100% 50%)', .5), 'rgba(255, 0, 0, 0.5)');
    assert.equal(withAlpha('oklch(70% 0.1 200)', .2), 'color-mix(in srgb, oklch(70% 0.1 200) 20%, transparent)');
  });
  const storeOf = value => { let current = value; const listeners = new Set(); return { getSnapshot: () => current, subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); }, set: next => { current = next; for (const fn of listeners) fn(); } }; };
  // The app as the page uses it: which panel is on screen, which Session is being viewed, the ways into a Session, and
  // every call the page makes to the Host, answered as a test tells.
  function harness({ answers = {} } = {}) {
    const calls = [], opened = [], tabs = [], created = [];
    const panelInfo = storeOf({ activePanelId: null }), current = storeOf({ key: '' });
    const registrations = new Map();
    let themeRevision = 0; const themeListeners = new Set();
    const ctx = { layout: { panelInfo, beginNavigation: () => ({ aborted: false }) }, uiSession: { adapter: { current } },
      theme: { getTheme: () => ({ revision: themeRevision }) },
      on: (name, listener) => { if (name !== 'theme/change') return () => {}; themeListeners.add(listener); return () => themeListeners.delete(listener); },
      sessions: { create: async options => { created.push(options); return 'dsh-new'; } }, uiWorkspace: { openSession: id => opened.push(id) }, sidebarRight: { openTab: (...args) => tabs.push(args) },
      // The app's slots: what is registered, and the component registered — the entry carries the key or the label.
      slots: { inject: (name, make) => { injecting = name; return make(); }, register: (entry, component) => { registrations.set(injecting, { entry, component }); return () => {}; } } };
    let injecting = null;
    installFurnace(ctx);
    globalThis.fetch = async (url, init) => {
      const method = String(url).split('/').at(-1), args = JSON.parse(init.body || '{}');
      calls.push([method, args]);
      const answer = typeof answers[method] === 'function' ? answers[method](args, calls) : answers[method];
      return { ok: true, status: 200, json: async () => answer ?? { ok: false, code: 'unknown', error: `no answer for ${method}` } };
    };
    return { ctx, calls, opened, tabs, created, panelInfo, current, Page: registrations.get('main').component, Icon: registrations.get('sidebar.panellist').entry, IconComponent: registrations.get('sidebar.panellist').component,
      bumpTheme: () => { themeRevision += 1; for (const listener of [...themeListeners]) listener(ctx.theme.getTheme()); } };
  }
  async function mount(element) {
    const container = document.createElement('div'); document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => { root.render(element); });
    return { container, unmount: async () => { await act(async () => { root.unmount(); }); container.remove(); } };
  }
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  const click = element => act(async () => { element.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })); });

  test('the page draws nothing but outlines until the Host has answered, then every block from that one answer', async t => {
    // The first answer is held back until the test lets it go, so that the page is seen while it waits.
    let release = () => {};
    const gate = new Promise(resolve => { release = resolve; });
    const app = harness({ answers: { overviewSnapshot: () => gate, overviewHostMetrics: { ok: true, reason: 'busy', metrics: null }, listWorkspaces: { ok: true, workspaces: [{ id: 'w1', profileId: 'p1', shellWorkspaceId: 'w1' }] } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle();
    assert.equal($('.rssh-fx-skeleton') !== null, true, 'bare outlines');
    assert.equal($('.rssh-furnace-counts'), null, 'no figure while nothing is read');
    assert.equal($('.rssh-furnace-table'), null, 'and no block that would need one');
    assert.match(text('.rssh-furnace-status'), /正在读取总览…/);
    assert.deepEqual(app.calls.map(([method]) => method), ['overviewSnapshot'], 'the picture is asked for once; the page has no other read of its own');
    release(snapshot());
    await settle(); await settle(); await settle();
    assert.equal($('.rssh-fx-skeleton'), null);
    assert.equal(text('.rssh-furnace-title'), '运行看板');
    assert.deepEqual($$('.rssh-furnace-count').map(node => [node.textContent, $('b', node).textContent]), [['2 运行中', '2'], ['1 机器在线', '1']], 'the figure leads its label, without a box around it');
    assert.equal($$('.rssh-furnace-count').length, 2, 'the removed Needs you count is not in the header');
    assert.equal($('.rssh-furnace-attention'), null, 'there is no Needs you list');
    assert.equal($$('.rssh-furnace-section').some(node => text('h2', node) === '待处理'), false, 'and no Needs you section');
    assert.equal(furnaceCss.includes('rssh-furnace-attention'), false, 'nor any Needs you style');
    assert.equal($$('.rssh-furnace-host').length, 2);
    assert.equal(text('.rssh-furnace-host .rssh-furnace-host-name'), 'devbox');
    assert.equal($('.rssh-furnace-host').dataset.state, 'online');
    assert.equal($('.rssh-furnace-host .rssh-furnace-host-state').textContent, '在线');
    assert.deepEqual($$('.rssh-furnace-host-activity').map(node => node.textContent), ['刚刚有活动', '最近活动 2 小时前'], 'last activity reads in words from minutes to hours, not as 120 min');
    assert.equal($('.rssh-fx-activity', $('.rssh-furnace-host')), null, 'the activity card is no longer repeated in a host card');
    assert.equal($$('.rssh-fx-activity').length, 1, 'one global activity card, not one per host');
    assert.equal($$('.rssh-furnace-section > h2').some(node => node.textContent === '使用活动'), true, 'it has its own Usage activity section');
    assert.equal(text('.rssh-fx-activity-scope'), '过去 7 天');
    assert.equal(text('.rssh-fx-activity-total'), '12 轮', 'the range total, not the 99 turnsToday or a host’s own count');
    assert.equal(text('.rssh-fx-activity-note'), '全部机器合计');
    assert.deepEqual($$('.rssh-fx-activity-axis span').map(node => node.textContent), ['12/11', '12/14', '今天'], 'the day direction is named by its dates');
    const activity = chartOf('.rssh-fx-activity-plot');
    assert.equal(activity?.config.type, 'matrix', 'the range activity is a Chart.js matrix chart');
    assert.deepEqual(activity.data.datasets[0].data.map(hour => hour.v), [0, 0, 0, 0, 0, 5, 7], 'seven daily buckets carry the exact counts');
    const activityColors = activity.data.datasets[0].backgroundColor;
    assert.equal(new Set(activityColors).size, 3, 'empty, a middle and the peak step are painted by the matrix');
    assert.equal(activityColors[0], activityColors[4], 'empty days share the lightest step');
    assert.equal(activity.data.datasets[0].borderRadius, 8, 'days keep rounded cells');
    assert.equal(activity.options.scales.x.offset, false, 'the matrix fills the card without extra scale padding');
    assert.equal($('.rssh-fx-activity-plot').getAttribute('aria-label'), '全部机器 · 过去 7 天 12 轮 · 12/16 · 5 轮 · 今天 · 7 轮', 'the chart reads its days aloud');
    assert.deepEqual([5, 6].map(index => activity.options.plugins.tooltip.callbacks.title([{ dataIndex: index }])), ['12/16', '今天'], 'the tooltip names the day');
    assert.deepEqual($$('.rssh-fx-activity-swatch').map(node => node.dataset.level), ['0', '1', '2', '3', '4'], 'the less-to-more legend has all five steps');
    assert.equal($('.rssh-fx-activity-legend').textContent, '少多', 'the legend equates the scale from less to more');
    assert.equal(text('.rssh-furnace-host .rssh-furnace-host-resources-note'), '有会话在运行，未读取');
    assert.equal($('.rssh-furnace-host-foot'), null, 'the separate footer row is gone');
    assert.equal($('.rssh-furnace-host-head-actions button') !== null, true, 'the refresh control lives in the card header');
    assert.equal($('.rssh-furnace-host-head-actions .rssh-furnace-host-state') !== null, true, 'beside the host state');
    assert.equal($('.rssh-furnace-host .rssh-fx-resources').lastElementChild.className, 'rssh-furnace-host-resources-note', 'the read note is a compact caption under the resource bars');
    assert.deepEqual($$('.rssh-fx-chip', $('.rssh-furnace-host')).map(node => node.textContent), ['运行 1', '空闲 2', '休眠 1'], 'its Sessions as chips, the running ones marked');
    assert.deepEqual($$('.rssh-fx-session-seg', $('.rssh-furnace-host')).map(node => [node.dataset.state, node.style.flexGrow]), [['running', '1'], ['idle', '2'], ['sleeping', '1']], 'the same counts as a proportion track');
    assert.equal($('.rssh-fx-session-track', $('.rssh-furnace-host')).getAttribute('aria-label'), '运行 1 · 空闲 2 · 休眠 1');
    assert.equal($$('button', $('.rssh-furnace-host')).length, 1, 'the card has one button, to read the host again; no way into a new Session or its files');
    assert.deepEqual($$('.rssh-fx-value', $('.rssh-furnace-host')).map(node => node.textContent), ['—', '—', '—'], 'a host with a Session running shows no figure it did not read');
    assert.deepEqual($$('tbody tr', $('.rssh-furnace-table')).map(row => $('td', row).textContent), ['Fix the login', '未命名会话'], 'what is running, oldest first');
    assert.deepEqual($$('tbody tr', $('.rssh-furnace-table')).map(row => $('td:nth-child(2) .rssh-fx-agent-icon', row)?.getAttribute('aria-label')), ['Claude Code', 'Codex'], 'the machine column names the Agent with its mark');
    assert.equal($$('tbody tr', $('.rssh-furnace-table')).filter(row => $('td:nth-child(2) .rssh-fx-agent-icon .rssh-agent-mark', row)).length, 2, 'the Agent names there are icons, not lowercase ids');
    assert.deepEqual($$('.rssh-furnace-tile').map(node => node.dataset.kind), ['sessions', 'turns', 'duration', 'toolCalls', 'failedTurns', 'ttft', 'inputTokens', 'outputTokens', 'cacheRead', 'cacheHit', 'toolsPerTurn', 'tps']);
    assert.deepEqual($$('.rssh-furnace-tile').map(node => $('.rssh-furnace-tile-value', node).textContent), ['4', '12', '1m 0s', '30', '1', '3s', '1.2K', '300', '900', '42.9%', '2.5', '48.6']);
    assert.deepEqual($$('.rssh-furnace-tile-label').map(node => node.textContent), ['会话', '对话轮次', 'Turn耗时', '工具调用', '失败轮次', 'TTFT', '输入 Token', '输出 Token', '缓存读取', '缓存命中率', '平均每轮工具调用', 'TPS'], 'the metric name is plain text, not an icon');
    assert.deepEqual($$('.rssh-furnace-tile-label').map(node => node.getAttribute('aria-label')), [
      '会话 · 此范围内的会话数', '对话轮次 · 此范围内的对话轮次', 'Turn耗时 · Turn耗时的 P50 中位与 P90 分位', '工具调用 · 工具被调用的次数',
      '失败轮次 · 此范围内失败的对话轮次', 'TTFT · 每个模型步开始到首个文本或思考 Token 的平均等待', '输入 Token · 范围内已上报的输入 Token', '输出 Token · 范围内已上报的输出 Token',
      '缓存读取 · 范围内已上报的缓存读取 Token', '缓存命中率 · 缓存读取 ÷（输入 + 缓存读取 + 缓存写入）', '平均每轮工具调用 · 工具调用次数 ÷ 对话轮次',
      'TPS · 输出 Token ÷ 各步首 Token 到步结束的生成时长']);
    assert.equal($$('.rssh-furnace-tile-label svg').length, 0, 'no icon is drawn in a metric label');
    const tile = kind => $(`.rssh-furnace-tile[data-kind="${kind}"]`);
    const legend = node => $$('.rssh-fx-donut-key', node).map(key => [$('.rssh-fx-agent-icon', key)?.getAttribute('aria-label') || $('.rssh-fx-donut-name', key)?.textContent, $('.rssh-fx-donut-count', key).textContent]);
    assert.equal($$('.rssh-fx-stat-visual').length, 8, 'the share rings and the duration distribution have small charts');
    assert.equal($$('.rssh-fx-stat-visual canvas').every(canvas => Chart.getChart(canvas)), true, 'each metric visual is a live Chart.js chart');
    assert.deepEqual(legend(tile('sessions')), [['Claude Code', '3'], ['Codex', '1']], 'sessions are a part-to-whole ring by Agent, with icons instead of raw ids');
    assert.equal($$('.rssh-fx-donut-key .rssh-fx-agent-icon .rssh-agent-mark', tile('sessions')).length, 2, 'Agent names in the legend are drawn as icons');
    assert.equal($$('.rssh-fx-donut-key .rssh-fx-donut-name', tile('sessions')).length, 0, 'no lowercase Agent name text is printed there');
    const sessions = chartOf('.rssh-fx-donut', tile('sessions'));
    assert.equal(sessions.config.type, 'doughnut');
    assert.deepEqual(sessions.data.labels, ['Claude Code', 'Codex']);
    assert.deepEqual(sessions.data.datasets[0].data, [3, 1], 'sessions split by Agent');
    assert.equal(sessions.options.responsive, true);
    assert.equal(sessions.options.animation, false);
    assert.equal($('.rssh-fx-donut', tile('sessions')).getAttribute('aria-label'), '会话 · Claude Code 75% · Codex 25%');
    assert.deepEqual(legend(tile('turns')), [['Claude Code', '8'], ['Codex', '4']]);
    assert.deepEqual(legend(tile('toolCalls')), [['Claude Code', '20'], ['Codex', '10']]);
    assert.deepEqual(['turns', 'toolCalls'].map(kind => chartOf('.rssh-fx-donut', tile(kind)).data.datasets[0].data), [[8, 4], [20, 10]], 'the remaining Agent rings carry the same shares as their legends');
    assert.deepEqual(legend(tile('inputTokens')), [['Claude Code', '1K'], ['Codex', '200']], 'input tokens split by Agent');
    assert.deepEqual(legend(tile('outputTokens')), [['Claude Code', '250'], ['Codex', '50']]);
    assert.deepEqual(legend(tile('cacheRead')), [['Claude Code', '900']], 'cache-read tokens split by Agent where they were reported');
    assert.deepEqual(['inputTokens', 'outputTokens', 'cacheRead'].map(kind => chartOf('.rssh-fx-donut', tile(kind)).data.datasets[0].data), [[1000, 200], [250, 50], [900]]);
    assert.equal($('.rssh-fx-donut', tile('cacheRead')).getAttribute('aria-label'), '缓存读取 · Claude Code 100%');
    assert.deepEqual(legend(tile('cacheHit')), [['命中', '900'], ['未命中', '1.2K']], 'hits are cache reads; misses are uncached input + cache write');
    const hitChart = chartOf('.rssh-fx-donut', tile('cacheHit'));
    assert.deepEqual(hitChart.data.labels, ['命中', '未命中']);
    assert.deepEqual(hitChart.data.datasets[0].data, [900, 1200]);
    assert.equal($('.rssh-fx-donut', tile('cacheHit')).getAttribute('aria-label'), '缓存命中率 · 命中 43% · 未命中 57%');
    assert.equal($('.rssh-furnace-tile-detail', tile('duration')).textContent, 'P90 2m 0s · 12 轮');
    const duration = chartOf('.rssh-fx-duration', tile('duration'));
    assert.equal(duration.config.type, 'bar');
    assert.equal(duration.options.indexAxis, 'y', 'P50 and P90 run left to right on one time scale');
    assert.deepEqual(duration.data.labels, ['P50', 'P90']);
    assert.deepEqual(duration.data.datasets[0].data, [60_000, 120_000], 'the median and the 90th-percentile turn');
    assert.equal(duration.options.scales.x.max, 120_000);
    assert.equal($('.rssh-fx-duration', tile('duration')).getAttribute('aria-label'), 'Turn耗时 · P50 1m 0s · P90 2m 0s · 12 轮');
    assert.equal($('.rssh-furnace-tile-detail', tile('failedTurns')).textContent, '失败率 8.3%');
    assert.equal($('.rssh-furnace-tile-detail', tile('ttft')).textContent, '中位 2s · 12 步');
    assert.equal($('.rssh-furnace-tile-detail', tile('toolsPerTurn')).textContent, '30 次 ÷ 12 轮');
    assert.equal($('.rssh-furnace-tile-detail', tile('tps')).textContent, 'tok/s');
    assert.equal($('.rssh-furnace-tile-detail', tile('turns')), null, 'failures have their own tile');
    assert.match(furnaceCss, /\.rssh-furnace-tile \{[^}]*border: 1px solid var\(--dsw-alias-border-l1\)/, 'the twelve metrics are light cards in the design system');
    assert.match(furnaceCss, /\.rssh-furnace-tile-label \{[^}]*font-size: 12px/, 'the metric label is plain text, not an icon chip');
    assert.doesNotMatch(furnaceCss, /\.rssh-furnace-tile-label \{[^}]*width: 30px/, 'the icon chip styling is gone');
    assert.match(furnaceCss, /\.rssh-furnace-host-head-actions \{[^}]*align-items: center/, 'the refresh control sits in the header beside the state');
    assert.match(furnaceCss, /\.rssh-furnace-host-head-actions \.rssh-native-button \{[^}]*width: 24px/, 'the refresh control is a compact icon button');
    assert.match(furnaceCss, /\.rssh-furnace-host-resources-note \{[^}]*font-size: 11px/, 'the read note is a compact caption under the bars');
    assert.doesNotMatch(furnaceCss, /\.rssh-furnace-host-foot \{/, 'no separate footer row remains');
    assert.match(furnaceCss, /\.rssh-fx-activity \{[^}]*border: 1px solid var\(--dsw-alias-border-l1\)/, 'the range activity is a card');
    assert.match(furnaceCss, /\.rssh-furnace-pending \{[^}]*border: 1px solid var\(--dsw-alias-border-l1\)[^}]*border-radius: 999px/, 'the pending status is a compact pill in the header');
    assert.match(furnaceCss, /\.rssh-furnace-pending::after \{[^}]*animation: rssh-furnace-pending-sweep/, 'its sweep shows the count is still changing');
    assert.match(furnaceCss, /@media \(prefers-reduced-motion: reduce\) \{ \.rssh-furnace-pending::after \{ display: none; animation: none; \} \}/, 'the sweep stops for reduced motion');
    const daily = chartOf('.rssh-fx-chart');
    assert.equal(daily?.config.type, 'bar', 'the daily turns are a Chart.js bar chart');
    assert.deepEqual(daily.data.labels, ['12/11', '12/12', '12/13', '12/14', '12/15', '12/16', '今天']);
    assert.deepEqual(daily.data.datasets.map(dataset => dataset.label), ['Claude Code', 'Codex']);
    assert.deepEqual(daily.data.datasets.map(dataset => dataset.data), [[0, 0, 0, 0, 0, 5, 3], [0, 0, 0, 0, 0, 0, 4]], 'one stacked share per Agent and day');
    assert.equal(daily.options.scales.x.stacked, true, 'the Agents stack within each day');
    assert.equal(daily.options.scales.y.stacked, true, 'the Agents stack within each day');
    assert.equal(daily.options.responsive, true);
    assert.equal(daily.options.animation, false);
    assert.equal(text('.rssh-fx-daily-head h3'), '每天各 Agent 完成的轮次');
    assert.equal($('.rssh-fx-chart').getAttribute('aria-label'), '每天各 Agent 完成的轮次 · 7 天');
    assert.deepEqual(daily.data.datasets.map(dataset => dataset.backgroundColor), ['hsl(215 85% 56%)', 'hsl(160 62% 38%)'], 'each Agent keeps its own colour in the chart');
    assert.equal(text('.rssh-fx-token-head h3'), 'Token 消耗');
    assert.equal(text('.rssh-fx-token-scope'), '7 天');
    assert.deepEqual($$('.rssh-fx-token-legend-item').map(node => node.textContent), ['输入 Token', '输出 Token', '缓存读取（右轴）']);
    const tokenChart = chartOf('.rssh-fx-token-chart');
    assert.equal(tokenChart?.config.type, 'bar', 'the time-axis Token card is a Chart.js mixed chart');
    assert.deepEqual(tokenChart.data.labels, ['12/11', '12/12', '12/13', '12/14', '12/15', '12/16', '今天']);
    assert.deepEqual(tokenChart.data.datasets.map(dataset => [dataset.type, dataset.label]), [['bar', '输入 Token'], ['bar', '输出 Token'], ['line', '缓存读取（右轴）']]);
    assert.deepEqual(tokenChart.data.datasets.map(dataset => dataset.data), [
      [null, null, null, null, null, 400, 800], [null, null, null, null, null, 100, 200], [null, null, null, null, null, null, 900]], 'reported tokens only; quiet buckets are gaps');
    assert.equal(tokenChart.data.datasets[0].stack, 'tokens');
    assert.equal(tokenChart.data.datasets[1].stack, 'tokens');
    assert.equal(tokenChart.options.scales.y.stacked, true);
    assert.equal(tokenChart.options.scales.x.stacked, true);
    assert.equal(tokenChart.options.scales.y1.position, 'right');
    assert.equal(tokenChart.options.scales.y1.stacked, undefined, 'cache read is not stacked and has its own scale');
    assert.equal(tokenChart.options.scales.y.ticks.callback(1200), '1.2K');
    assert.equal(tokenChart.options.scales.y1.ticks.callback(900), '900');
    assert.equal(tokenChart.options.plugins.tooltip.callbacks.title([{ dataIndex: 6 }]), '今天');
    assert.equal(tokenChart.options.plugins.tooltip.callbacks.label({ dataset: { label: '输入 Token' }, raw: 800 }), '输入 Token · 800');
    for (const chart of [activity, sessions, daily, tokenChart]) {
      assert.equal(chart.options.plugins.tooltip.enabled, false, 'Chart.js does not paint its own canvas tooltip');
      assert.equal(typeof chart.options.plugins.tooltip.external, 'function', 'the page raises its own DOM tooltip');
    }
    assert.match(furnaceCss, /\.rssh-fx-tooltip \{[^}]*position: fixed/, 'the chart tooltip is positioned against the viewport');
    assert.match(furnaceCss, /\.rssh-fx-tooltip \{[^}]*background: var\(--dsw-alias-bg-layer-2\)/, 'the chart tooltip uses the theme surface, not a fixed dark box');
    assert.match(furnaceCss, /\.rssh-fx-tooltip \{[^}]*max-width: min\(320px, calc\(100vw - 24px\)\)/, 'long titles stay inside the viewport');
    assert.match(furnaceCss, /\.rssh-fx-tooltip-row \{[^}]*grid-template-columns: 8px minmax\(0, 1fr\) auto/, 'rows align swatch, label and value');
    assert.equal($('.rssh-fx-token-chart').getAttribute('aria-label'), 'Token 消耗 · 7 天');
    activity.resize(1100, 48); daily.resize(1100, 232); tokenChart.resize(1100, 232); // Chart.js needs a size to run its draw pass and canvas-label plugins
    assert.deepEqual($$('.rssh-fx-legend-item .rssh-fx-agent-icon').map(node => node.getAttribute('aria-label')), ['Claude Code', 'Codex']);
    assert.deepEqual($$('.rssh-fx-legend-item .rssh-fx-agent-icon .rssh-agent-mark').map(mark => [mark.getAttribute('data-rssh-mark'), mark.getAttribute('data-rssh-agent')]), [['image', 'claude'], ['mask', null]], 'the Agent legend is drawn as the Agents\' own marks');
    assert.equal($$('.rssh-fx-legend-item').map(node => node.textContent.trim()).join(''), '', 'the Agent legend prints no raw id');
    // Seen in the owner's window on 2026-12-17: the bars stood grey. A share is painted only by the colour its Agent lends it,
    // so each share and each legend mark must carry that colour, and the stylesheet must paint the share with it.
    assert.deepEqual($$('.rssh-fx-legend-item').map(node => node.style.getPropertyValue('--fx-agent-color').match(/--fx-agent-(\d)/)?.[1]), ['0', '1']);
    assert.deepEqual($$('.rssh-fx-turn-fill').map(node => node.style.width), ['100%', '50%'], 'the breakdown row bars share one scale');
    assert.match(furnaceCss, /\.rssh-fx-daily \{/);
    const codex = $$('.rssh-furnace-table tbody tr')[1];
    assert.equal($('[data-tone="waiting"]', codex) !== null, true);
    assert.equal($('td:last-child', codex).textContent, '—', 'a context the Agent did not report');
    // A row opens its Session.
    await click($$('.rssh-furnace-table tbody tr')[0]);
    assert.deepEqual(app.opened, ['dsh-a']);
    // The range is the page's question; changing it asks again with the new one.
    await click($$('.rssh-furnace-range button')[0]);
    await settle();
    assert.equal(app.calls.filter(([method]) => method === 'overviewSnapshot').at(-1)[1].range, 'today');
    assert.equal($$('.rssh-furnace-range button')[0].getAttribute('aria-pressed'), 'true');
  });

  test('a range change says it is switching, then shows that range\'s last answer while a fresh one is on its way', async t => {
    const week = snapshot(), today = todaySnapshot();
    today.stats = { ...today.stats, sessions: 77 };
    let resolveToday = null, weekCalls = 0;
    const app = harness({ answers: { overviewSnapshot: args => {
      if (args.range === 'today') return new Promise(resolve => { resolveToday = resolve; });
      weekCalls++;
      return weekCalls === 1 ? week : new Promise(() => {});
    }, overviewHostMetrics: { ok: true, reason: 'busy', metrics: null } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    assert.equal(text('.rssh-furnace-tile[data-kind="sessions"] .rssh-furnace-tile-value'), '4');
    const [todayButton, weekButton] = $$('.rssh-furnace-head .rssh-furnace-range button');
    await click(todayButton);
    assert.equal($('.rssh-furnace').getAttribute('aria-busy'), 'true');
    assert.equal(text('.rssh-furnace-updated'), '正在切换…');
    resolveToday(today);
    await settle(); await settle(); await settle();
    assert.equal(text('.rssh-furnace-tile[data-kind="sessions"] .rssh-furnace-tile-value'), '77');
    assert.equal($('.rssh-furnace').getAttribute('aria-busy'), null);
    assert.equal(text('.rssh-fx-activity-scope'), '今天', 'the activity card follows the range too');
    assert.deepEqual(chartOf('.rssh-fx-activity-plot').data.datasets[0].data.map(bucket => bucket.v), today.activity.counts, 'it shows the today answer’s hourly buckets');
    assert.equal(text('.rssh-fx-token-scope'), '今天', 'the token timeline follows the range too');
    const todayToken = chartOf('.rssh-fx-token-chart');
    assert.equal(todayToken.data.labels.length, TODAY_HOURS, 'its time axis is today’s elapsed hours');
    assert.deepEqual(todayToken.data.datasets.map(dataset => dataset.data), [
      today.activity.tokens.map(bucket => bucket.input), today.activity.tokens.map(bucket => bucket.output), today.activity.tokens.map(bucket => bucket.cachedRead)], 'its bars and line carry the today answer’s hourly token buckets');
    // Going back shows the saved seven-day answer at once; the fresh read can take its time.
    await click(weekButton);
    await settle();
    assert.equal(text('.rssh-furnace-tile[data-kind="sessions"] .rssh-furnace-tile-value'), '4', 'the cached range is shown without waiting for the new read');
    assert.equal(text('.rssh-fx-activity-scope'), '过去 7 天', 'the saved seven-day activity returns with its range');
    assert.deepEqual(chartOf('.rssh-fx-activity-plot').data.datasets[0].data.map(bucket => bucket.v), [0, 0, 0, 0, 0, 5, 7]);
    assert.equal(text('.rssh-fx-token-scope'), '7 天', 'the saved seven-day token timeline returns with it');
    assert.deepEqual(chartOf('.rssh-fx-token-chart').data.labels, ['12/11', '12/12', '12/13', '12/14', '12/15', '12/16', '今天']);
    assert.deepEqual(chartOf('.rssh-fx-token-chart').data.datasets.map(dataset => dataset.data), [
      week.activity.tokens.map(bucket => bucket.input), week.activity.tokens.map(bucket => bucket.output), week.activity.tokens.map(bucket => bucket.cachedRead)]);
    assert.deepEqual(app.calls.filter(([method]) => method === 'overviewSnapshot').map(([, args]) => args.range), ['7d', 'today', '7d']);
  });

  test('a Session waiting for an answer is named in the mix, not hidden', async t => {
    const waiting = snapshot();
    waiting.hosts[0].sessions = { ...waiting.hosts[0].sessions, waiting: 1 };
    const app = harness({ answers: { overviewSnapshot: waiting, overviewHostMetrics: { ok: true, reason: 'busy', metrics: null } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    const host = $('.rssh-furnace-host');
    assert.deepEqual($$('.rssh-fx-chip', host).map(node => node.textContent), ['运行 1', '等待 1', '空闲 2', '休眠 1']);
    assert.deepEqual($$('.rssh-fx-session-seg', host).map(node => node.dataset.state), ['running', 'waiting', 'idle', 'sleeping']);
    assert.equal($('.rssh-fx-session-track', host).getAttribute('aria-label'), '运行 1 · 等待 1 · 空闲 2 · 休眠 1');
  });

  test('a running Session\'s elapsed time moves with the page clock without another read of the Host', async t => {
    // JSDOM's document is "prerender" unless told otherwise; the page only ticks when it is visible, as in the app.
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    t.after(() => { delete document.visibilityState; });
    const live = snapshot();
    live.running[0].since = Date.now() - 125_000;
    const app = harness({ answers: { overviewSnapshot: live, overviewHostMetrics: { ok: true, reason: 'busy', metrics: null } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    const elapsed = () => $$('.rssh-furnace-table tbody tr')[0].querySelectorAll('td')[4].textContent;
    const before = elapsed();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 1150)); });
    assert.notEqual(elapsed(), before, 'the elapsed cell keeps moving');
    assert.equal(app.calls.filter(([method]) => method === 'overviewSnapshot').length, 1, 'no new picture was read for a tick');
  });

  test('off screen the page asks for nothing; a failed read says so and offers to try again; a host is read when it may be', async t => {
    let fail = true, reads = 0;
    // The first host has no Session running or waiting here, as the Host would have it answer a reading; the second cannot be reached.
    const idle = { ...snapshot(), hosts: [{ ...snapshot().hosts[0], sessions: { running: 0, waiting: 0, idle: 3, sleeping: 1, error: 0 } }, snapshot().hosts[1]], running: [] };
    const app = harness({ answers: { overviewSnapshot: () => fail ? { ok: false, error: { code: 'host_stopped', message: 'The Host has stopped' } } : idle,
      overviewHostMetrics: args => { reads++; return args.profileId === 'p1' ? { ok: true, reason: 'read', metrics: { cpu: { percent: 10, cores: 8 }, memory: { percent: 50, totalBytes: 10 }, disk: { percent: 91, totalBytes: 9 }, at: Date.now() } } : { ok: true, reason: 'unreachable', metrics: null }; },
      listWorkspaces: { ok: true, workspaces: [] } } });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle();
    assert.equal(app.calls.length, 0, 'nothing is asked while the page is not on screen');
    assert.equal(app.Icon.label(), '炼丹炉', 'the sidebar identifies the plugin, not the dashboard page');
    assert.notEqual(app.IconComponent, FurnaceIcon, 'the mark is handed to the app through the guard');
    assert.equal(typeof app.IconComponent, 'function');
    assert.equal(React.isValidElement(React.createElement(FurnaceIcon, { size: 18 })), true);
    // The mark itself: one of the app's own glyphs, drawn with the colour it is given, and not a word.
    const icon = await mount(React.createElement(FurnaceIcon, { size: 22 }));
    t.after(() => icon.unmount());
    assert.equal($('svg', icon.container)?.namespaceURI, 'http://www.w3.org/2000/svg');
    assert.equal($('span[aria-hidden]', icon.container) !== null, true);
    const wrapped = await mount(React.createElement(app.IconComponent, { size: 20 }));
    t.after(() => wrapped.unmount());
    assert.equal($('svg', wrapped.container)?.namespaceURI, 'http://www.w3.org/2000/svg', 'the guarded mark draws the same glyph');
    app.panelInfo.set({ activePanelId: PANEL_ID });
    await settle(); await settle();
    assert.match(text('.rssh-furnace-status'), /无法读取总览。.*The Host has stopped/);
    assert.equal($('.rssh-furnace-status').dataset.tone, 'error');
    fail = false;
    await click($('.rssh-furnace-status button'));
    await settle(); await settle(); await settle();
    assert.equal($('.rssh-furnace-status'), null);
    assert.equal(reads, 2, 'every host is asked once the picture has come: the answer is what tells whether a host can be reached');
    assert.equal($('.rssh-furnace-host .rssh-fx-value').textContent, '10%', 'the host without a Session running was read');
    assert.deepEqual($$('.rssh-furnace-host .rssh-fx-bar')[2].dataset.warn, 'true', 'a disk above four fifths is marked');
    assert.equal(text('.rssh-furnace-host .rssh-furnace-host-resources-note'), '刚刚读取', 'a fresh resource reading is said in words, not as 0 minutes ago');
    assert.equal($$('.rssh-furnace-host')[1].querySelector('.rssh-furnace-host-resources-note').textContent, '无法连接', 'the one that did not answer is said so');
    app.panelInfo.set({ activePanelId: null });
    await settle();
    const asked = app.calls.length;
    await settle();
    assert.equal(app.calls.length, asked, 'and nothing more is asked once it leaves the screen');
  });

  test('a card has but one button, to read its host again by hand; the statistics break down by Agent or by model', async t => {
    // The first host has no Session running or waiting: the Host would answer a reading asked for by hand on no other terms.
    const quiet = { ...snapshot(), hosts: [{ ...snapshot().hosts[0], sessions: { running: 0, waiting: 0, idle: 3, sleeping: 1, error: 0 } }, snapshot().hosts[1]] };
    const app = harness({ answers: { overviewSnapshot: quiet, overviewHostMetrics: { ok: true, reason: 'read', metrics: { cpu: { percent: 3 }, at: Date.now() } } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    const [devbox, other] = $$('.rssh-furnace-host');
    assert.equal($$('button', devbox).length, 1, 'no way into a new Session or into files: the owner asked for none (2026-12-17)');
    assert.equal($('button', devbox).title, '重新读取这台机器的资源');
    assert.equal($('button', other).disabled, false, 'a host that may not be read is still not refused the asking: the Host answers it');
    const before = app.calls.length;
    await click($('button', devbox));
    await settle();
    assert.equal(app.calls.length, before + 1);
    assert.deepEqual(app.calls.at(-1), ['overviewHostMetrics', { profileId: 'p1', refresh: true }]);
    // The breakdown: by Agent first, and by model when asked.
    assert.equal(text('.rssh-fx-subtitle'), '明细');
    assert.deepEqual($$('.rssh-fx-breakdown-table tbody tr').map(row => $('.rssh-fx-agent-icon', row)?.getAttribute('aria-label') || $('td', row).textContent), ['Claude Code', 'Codex'], 'the most turns first, with Agent icons in the Agent column');
    assert.equal(text('.rssh-fx-breakdown-table tbody tr .rssh-fx-tokens'), '1.3K 输入 1K · 输出 250 · 缓存读取 900', 'a row\x27s tokens with their parts, the cache where it was named');
    await click($$('.rssh-fx-breakdown-head .rssh-furnace-range button')[1]);
    await settle();
    assert.deepEqual($$('.rssh-fx-breakdown-table tbody tr').map(row => $('td', row).textContent), ['glm-5-4', '未标明'], 'a Session whose model is not known is a group of its own, and not a model');
    assert.deepEqual($$('.rssh-fx-breakdown-table tbody tr .rssh-fx-num').slice(0, 3).map(node => node.textContent), ['3', '8', '20'], 'sessions, turns and tool calls');
    // The token parts now live in their own tiles; the old aggregate and reported-turn count are gone.
    assert.equal($('.rssh-furnace-tile[data-kind="tokens"]'), null, 'the combined Token tile is gone');
    assert.equal($('.rssh-furnace-tile[data-kind="asks"]'), null, 'waiting for permission is gone from the statistics');
    assert.equal($$('.rssh-furnace-tile-detail').some(node => node.textContent.includes('轮上报')), false, 'the reported-turn count is gone');
    assert.equal($('.rssh-furnace-tile[data-kind="cacheRead"] .rssh-furnace-tile-detail'), null, 'no cache write was reported, so the cache-read tile carries no extra note');
  });

  test('a reported cache write adds a note under cache-read and stays in the hit-rate denominator', async t => {
    const withWrite = snapshot();
    withWrite.stats.tokens.cachedWrite = 150;
    const app = harness({ answers: { overviewSnapshot: withWrite, overviewHostMetrics: { ok: true, reason: 'busy', metrics: null } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    const tile = kind => $(`.rssh-furnace-tile[data-kind="${kind}"]`);
    assert.equal($('.rssh-furnace-tile-detail', tile('cacheRead')).textContent, '缓存写入 150', 'a positive cache write is named under cache read, without a thirteenth tile');
    assert.equal($$('.rssh-furnace-tile').length, 12, 'still 6 + 6 cards');
    assert.equal($('.rssh-furnace-tile-value', tile('cacheHit')).textContent, '40.0%', 'cache read / (input + cache read + cache write)');
    assert.deepEqual(chartOf('.rssh-fx-donut', tile('cacheHit')).data.datasets[0].data, [900, 1350], 'the miss ring includes the write');
  });

  test('a reading that takes longer than the next picture is shown when it comes, and the host is not asked again meanwhile', async t => {
    // A host an ocean away may need more than fifteen seconds to answer; the next picture must not throw the answer away.
    let release = null; const pending = new Map();
    const idle = { ...snapshot(), hosts: [{ ...snapshot().hosts[0], sessions: { running: 0, waiting: 0, idle: 3, sleeping: 1, error: 0 } }, snapshot().hosts[1]], running: [] };
    const app = harness({ answers: { overviewSnapshot: idle, overviewHostMetrics: args => new Promise(resolve => { pending.set(args.profileId, resolve); }) } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    const asked = () => app.calls.filter(([method, args]) => method === 'overviewHostMetrics' && args.profileId === 'p1').length;
    assert.equal(asked(), 1, 'asked once');
    await click($$('.rssh-furnace-range button')[0]);
    await settle(); await settle();
    assert.equal(asked(), 1, 'and not again while the first reading is on its way, though a new picture has come');
    release = pending.get('p1'); release({ ok: true, reason: 'read', metrics: { cpu: { percent: 12 }, at: Date.now() } });
    await settle(); await settle();
    assert.equal(text('.rssh-furnace-host .rssh-fx-value'), '12%', 'the answer is shown when it comes');
    assert.equal($('.rssh-furnace-host').dataset.state, 'online');
  });

  test('a reading asked for by hand that fails says what went wrong on the card, and keeps the page as it was', async t => {
    const app = harness({ answers: { overviewSnapshot: snapshot(), overviewHostMetrics: { ok: false, error: { code: 'ssh_timeout', message: 'SSH timed out' } } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    const devbox = $$('.rssh-furnace-host')[0];
    assert.equal($('.rssh-furnace-host-resources-note', devbox).textContent, '有会话在运行，未读取', 'a host with a Session running says so before anything is asked');
    await click($('button', devbox));
    await settle();
    assert.equal(text('.rssh-furnace-host-action-error', devbox), 'SSH timed out');
    assert.equal($$('.rssh-furnace-host').length, 2, 'the page is as it was');
  });

  test('a page with no host, no running Session and nothing ended says so in so many words', async t => {
    const empty = { ...snapshot(), hosts: [], running: [], recent: [],
      stats: { sessions: 0, turns: 0, toolCalls: 0, failedTurns: 0, asks: 0, durations: null, waits: null, tokens: { input: null, output: null, cachedRead: null, cachedWrite: null, agents: [], turns: 0 }, byAgent: {}, byModel: {}, byDay: [], unavailable: 1 }, pending: 2 };
    const app = harness({ answers: { overviewSnapshot: empty, overviewHostMetrics: { ok: true, reason: 'busy', metrics: null } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    assert.equal(text('.rssh-furnace-empty'), '还没有远端机器。在插件的设置里添加一台。');
    assert.equal($$('.rssh-furnace-empty').length, 4, 'hosts, running, the breakdown and the recent; the chart says it in a note');
    assert.equal(text('.rssh-furnace-note'), '1 个会话的记录无法读取，未计入统计。');
    assert.deepEqual($$('.rssh-furnace-note').map(node => node.textContent), ['1 个会话的记录无法读取，未计入统计。', '这段时间没有结束的轮次。']);
    const pending = $('.rssh-furnace-head .rssh-furnace-pending');
    assert.ok(pending, 'the pending record status sits in the header beside the figures it qualifies');
    assert.equal(pending.getAttribute('role'), 'status');
    assert.equal(pending.getAttribute('title'), '2 个会话的记录正在整理，未计入当前统计。');
    assert.equal(pending.textContent, '正在整理 2 个会话 · 未计入当前统计');
    assert.equal($('.rssh-furnace-pending-mark', pending).getAttribute('aria-hidden'), 'true', 'the spinner mark is decorative; the status is announced by the pill');
    assert.equal($$('.rssh-furnace-pending > .rssh-furnace-pending-mark').length, 1);
    assert.equal($('.rssh-furnace-tile-value[data-missing="true"]').textContent, '—');
    assert.equal(app.calls.filter(([method]) => method === 'overviewHostMetrics').length, 0, 'no host, nothing to read');
  });

  test('while the Host is still reading, the page asks again in a quarter second rather than waiting for its quarter-minute poll', async t => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    t.after(() => { delete document.visibilityState; });
    const pending = { ...snapshot(), pending: 3 };
    pending.stats = { ...pending.stats, sessions: 2 };
    let reads = 0;
    const app = harness({ answers: { overviewSnapshot: () => ++reads === 1 ? pending : snapshot(), overviewHostMetrics: { ok: true, reason: 'busy', metrics: null } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const started = Date.now(), page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    assert.equal(app.calls.filter(([method]) => method === 'overviewSnapshot').length, 1);
    assert.equal(text('.rssh-furnace-pending'), '正在整理 3 个会话 · 未计入当前统计');
    assert.equal(text('.rssh-furnace-tile[data-kind="sessions"] .rssh-furnace-tile-value'), '2', 'complete records show at once, before the retry');
    assert.ok($('.rssh-fx-activity'), 'the activity card is drawn over the complete records at once');
    for (const until = Date.now() + 5000; $('.rssh-furnace-tile[data-kind="sessions"] .rssh-furnace-tile-value')?.textContent !== '4' && Date.now() < until;) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    assert.equal(app.calls.filter(([method]) => method === 'overviewSnapshot').length, 2, 'the page asked again as soon as the Host could have finished');
    assert.ok(Date.now() - started < 5000, 'without waiting out the quarter-minute poll');
    assert.equal($('.rssh-furnace-pending'), null);
    assert.equal(text('.rssh-furnace-tile[data-kind="sessions"] .rssh-furnace-tile-value'), '4');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
    assert.equal(app.calls.filter(([method]) => method === 'overviewSnapshot').length, 2, 'a complete answer ends the quick retry');
  });

  test('the global activity strip says zero turns and draws one empty cell per day when nothing ran', async t => {
    const app = harness({ answers: { overviewSnapshot: { ...snapshot(), activity: { unit: 'day', counts: new Array(7).fill(0) } }, overviewHostMetrics: { ok: true, reason: 'busy', metrics: null } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    assert.equal($$('.rssh-fx-activity').length, 1);
    assert.equal(text('.rssh-fx-activity-scope'), '过去 7 天');
    assert.equal(text('.rssh-fx-activity-total'), '0 轮');
    assert.equal(text('.rssh-fx-activity-note'), '全部机器合计');
    const activity = chartOf('.rssh-fx-activity-plot');
    assert.equal(activity?.config.type, 'matrix');
    assert.deepEqual(activity.data.datasets[0].data.map(hour => hour.v), new Array(7).fill(0), 'seven empty days still render in the matrix');
    assert.equal(new Set(activity.data.datasets[0].backgroundColor).size, 1, 'empty days use the lightest step');
    assert.equal($('.rssh-fx-activity-plot').getAttribute('aria-label'), '全部机器 · 过去 7 天 0 轮');
  });

  test('today’s activity card reads the elapsed hours since midnight once the range changes', async t => {
    const today = todaySnapshot(), counts = today.activity.counts, total = counts.reduce((sum, n) => sum + n, 0);
    const app = harness({ answers: { overviewSnapshot: args => args.range === 'today' ? today : snapshot(), overviewHostMetrics: { ok: true, reason: 'busy', metrics: null } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    await click($$('.rssh-furnace-head .rssh-furnace-range button')[0]);
    await settle(); await settle(); await settle();
    const at = hour => new Date(TODAY_START + hour * HOUR).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    assert.equal(text('.rssh-fx-activity-scope'), '今天');
    assert.equal(text('.rssh-fx-activity-total'), total + ' 轮');
    assert.deepEqual($$('.rssh-fx-activity-axis span').map(node => node.textContent), [at(0), at(Math.floor((TODAY_HOURS - 1) / 2)), '现在'], 'the axis runs from midnight to now, not from 12 hours ago');
    const activity = chartOf('.rssh-fx-activity-plot');
    assert.equal(activity?.config.type, 'matrix');
    assert.deepEqual(activity.data.datasets[0].data.map(bucket => bucket.v), counts, 'one cell per hour of today so far, with the exact counts');
    const spoken = counts.map((n, index) => n ? at(index) + ' · ' + n + ' 轮' : null).filter(Boolean).join(' · ');
    assert.equal($('.rssh-fx-activity-plot').getAttribute('aria-label'), '全部机器 · 今天 ' + total + ' 轮 · ' + spoken);
    assert.equal(activity.options.plugins.tooltip.callbacks.title([{ dataIndex: 0 }]), at(0), 'the tooltip names the hour of the day');
    assert.equal(activity.options.plugins.tooltip.callbacks.title([{ dataIndex: TODAY_HOURS - 1 }]), at(TODAY_HOURS - 1));
    if (TODAY_HOURS > 5) assert.equal(activity.data.datasets[0].backgroundColor[2], activity.data.datasets[0].backgroundColor[4], 'hours with the same count share a step');
    const calls = app.calls.filter(([method]) => method === 'overviewSnapshot');
    assert.equal(calls.length, 2, 'one read for the initial range, one for the switch; the card asked for nothing by itself');
    assert.equal(calls.at(-1)[1].range, 'today');
  });

  test('a range with no reported Token use says so in a note and draws no all-zero chart', async t => {
    const none = snapshot();
    none.activity = { ...none.activity, tokens: none.activity.tokens.map(() => noTokens()) };
    const app = harness({ answers: { overviewSnapshot: none, overviewHostMetrics: { ok: true, reason: 'busy', metrics: null } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    assert.equal($('.rssh-fx-token-chart'), null, 'no fabricated all-zero Token chart');
    assert.ok($$('.rssh-furnace-note').some(node => node.textContent === '这段时间没有上报 Token 消耗。'));
  });

  test('a pending quick retry is dropped when the page goes away', async t => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    t.after(() => { delete document.visibilityState; });
    let reads = 0;
    const app = harness({ answers: { overviewSnapshot: () => { reads++; return { ...snapshot(), pending: 3, stats: null }; }, overviewHostMetrics: { ok: true, reason: 'busy', metrics: null } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    await settle(); await settle();
    assert.equal(app.calls.filter(([method]) => method === 'overviewSnapshot').length, 1);
    await page.unmount();
    await new Promise(resolve => setTimeout(resolve, 350));
    assert.equal(app.calls.filter(([method]) => method === 'overviewSnapshot').length, 1, 'no request after the page went away');
  });

  test('a long Session title stays one line with an ellipsis, and its whole text is one hover away', async t => {
    // Seen in the owner's window on 2026-12-22: a 255-character Session title began with ResponseMetadata JSON and
    // the title column showed only its first line. It still stays to one line; the app's tooltip shows it whole.
    const longTitle = '{ "ResponseMetadata": { "RequestId": "' + '0123456789ABCDEF'.repeat(8) + '", "Result": { "Name": "豆包" } }';
    const data = snapshot();
    data.running[0].title = longTitle; data.recent[0].title = longTitle;
    // jsdom has no pointer event; the same small stand-in the tooltip test uses carries the pointerType React reads.
    dom.window.PointerEvent ??= class PointerEvent extends dom.window.MouseEvent { constructor(type, init = {}) { super(type, init); this.pointerType = init.pointerType ?? ''; } };
    const priorObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class { constructor(callback) { this.callback = callback; } observe() {} disconnect() {} };
    t.after(() => { globalThis.ResizeObserver = priorObserver; });
    const app = harness({ answers: { overviewSnapshot: data, overviewHostMetrics: { ok: true, reason: 'busy', metrics: null } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    const sectionWith = heading => $$('.rssh-furnace-section').find(node => text('h2', node) === heading);
    const runningTable = $('.rssh-furnace-table', sectionWith('运行中'));
    const recentTable = $('.rssh-furnace-table', sectionWith('最近结束'));
    assert.ok(runningTable && recentTable, 'the running and recently ended tables');
    const titles = [
      $('td.rssh-furnace-cell-main span.rssh-furnace-session-title', runningTable),
      $('td.rssh-furnace-cell-main span.rssh-furnace-session-title', recentTable),
    ];
    assert.deepEqual(titles.map(node => node?.textContent), [longTitle, longTitle], 'the whole title is still in the page, not cut in its text');
    assert.match(furnaceCss, /\.rssh-furnace-cell-main \{[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap/);
    const hover = async node => {
      await act(async () => { node.dispatchEvent(new dom.window.PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 550)); });
    };
    const leave = node => act(async () => { node.dispatchEvent(new dom.window.PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' })); });
    for (const title of titles) {
      assert.equal($('[role="tooltip"]'), null, 'nothing is raised before a hover');
      await hover(title);
      const tip = $('[role="tooltip"]');
      assert.ok(tip, 'the title raises the app\'s tooltip');
      assert.equal(tip.textContent, longTitle, 'with the whole title');
      await leave(title);
      assert.equal($('[role="tooltip"]'), null, 'and it is put away when the pointer leaves');
    }
  });
  test('each metric label is plain text; hover still shows its short plain-word explanation', async t => {
    // jsdom has no pointer event; this small stand-in carries the pointerType React reads.
    dom.window.PointerEvent ??= class PointerEvent extends dom.window.MouseEvent { constructor(type, init = {}) { super(type, init); this.pointerType = init.pointerType ?? ''; } };
    const priorObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class { constructor(callback) { this.callback = callback; } observe() {} disconnect() {} };
    t.after(() => { globalThis.ResizeObserver = priorObserver; });
    const app = harness({ answers: { overviewSnapshot: snapshot(), overviewHostMetrics: { ok: true, reason: 'busy', metrics: null } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    const labels = $$('.rssh-furnace-tile-label');
    assert.equal(labels.length, 12);
    const tips = [];
    for (const label of labels) {
      assert.equal($('[role="tooltip"]'), null, 'nothing is raised before a hover');
      await act(async () => { label.dispatchEvent(new dom.window.PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })); });
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)); });
      const tip = $('[role="tooltip"]');
      assert.ok(tip, 'the label raises the app\'s tooltip');
      assert.equal(tip.textContent, label.getAttribute('aria-label'));
      tips.push(tip.textContent);
      await act(async () => { label.dispatchEvent(new dom.window.PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' })); });
      assert.equal($('[role="tooltip"]'), null, 'and it is put away when the pointer leaves');
    }
    assert.deepEqual(tips, ['会话 · 此范围内的会话数', '对话轮次 · 此范围内的对话轮次', 'Turn耗时 · Turn耗时的 P50 中位与 P90 分位', '工具调用 · 工具被调用的次数',
      '失败轮次 · 此范围内失败的对话轮次', 'TTFT · 每个模型步开始到首个文本或思考 Token 的平均等待', '输入 Token · 范围内已上报的输入 Token', '输出 Token · 范围内已上报的输出 Token',
      '缓存读取 · 范围内已上报的缓存读取 Token', '缓存命中率 · 缓存读取 ÷（输入 + 缓存读取 + 缓存写入）', '平均每轮工具调用 · 工具调用次数 ÷ 对话轮次',
      'TPS · 输出 Token ÷ 各步首 Token 到步结束的生成时长']);
  });
  test('a theme change event rebuilds the Chart.js charts in the new theme', async t => {
    const app = harness({ answers: { overviewSnapshot: snapshot(), overviewHostMetrics: { ok: true, reason: 'busy', metrics: null } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    const before = chartOf('.rssh-fx-activity-plot');
    assert.ok(before, 'the activity chart exists before the theme change');
    await act(async () => { app.bumpTheme(); await new Promise(resolve => setTimeout(resolve, 0)); });
    await settle(); await settle();
    const after = chartOf('.rssh-fx-activity-plot');
    assert.notEqual(after, before, 'the theme event rebuilds the chart so new theme colours are read');
    assert.equal(after?.config.type, 'matrix');
    assert.deepEqual(after.data.datasets[0].data.map(hour => hour.v), [0, 0, 0, 0, 0, 5, 7]);
  });

  test('chart tooltip placement stays above the plot, flips below when needed and stays in the viewport', () => {
    const base = { width: 160, height: 80, viewportWidth: 1000, viewportHeight: 700 };
    assert.deepEqual(placeChartTooltip({ ...base, x: 400, plotTop: 200, plotBottom: 400 }), { left: 320, top: 110, placement: 'top', arrowX: 80 });
    assert.deepEqual(placeChartTooltip({ ...base, x: 10, plotTop: 200, plotBottom: 400 }), { left: 8, top: 110, placement: 'top', arrowX: 12 });
    assert.deepEqual(placeChartTooltip({ ...base, x: 990, plotTop: 200, plotBottom: 400 }), { left: 832, top: 110, placement: 'top', arrowX: 148 });
    assert.deepEqual(placeChartTooltip({ ...base, x: 400, plotTop: 50, plotBottom: 250 }), { left: 320, top: 260, placement: 'bottom', arrowX: 80 });
    assert.deepEqual(placeChartTooltip({ ...base, viewportHeight: 150, x: 400, plotTop: 40, plotBottom: 120 }), { left: 320, top: 8, placement: 'top', arrowX: 80 });
  });

  test('chart tooltips are theme cards above the chart, with aligned rows and a colour swatch', async t => {
    const app = harness({ answers: { overviewSnapshot: snapshot(), overviewHostMetrics: { ok: true, reason: 'busy', metrics: null } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    const tile = kind => $(`.rssh-furnace-tile[data-kind="${kind}"]`);
    const sessions = chartOf('.rssh-fx-donut', tile('sessions'));
    sessions.canvas.getBoundingClientRect = () => ({ left: 100, top: 200, width: 52, height: 52, right: 152, bottom: 252 });
    await act(async () => {
      sessions.options.plugins.tooltip.external({ chart: sessions, tooltip: {
        opacity: 1, title: ['codex'], body: [{ lines: ['1 · 25%'], colors: [{ backgroundColor: '#16a34a' }] }], caretX: 26, caretY: 26 } });
    });
    await settle(); await settle();
    const ringTip = $('.rssh-fx-tooltip');
    assert.ok(ringTip, 'the ring raises a DOM tooltip');
    assert.equal(ringTip.getAttribute('role'), 'tooltip');
    assert.equal(ringTip.getAttribute('popover'), 'manual', 'the tooltip can be raised into the top layer');
    assert.equal(ringTip.dataset.placement, 'top', 'the ring tooltip sits above the ring, not over it');
    assert.equal(text('.rssh-fx-tooltip-title', ringTip), 'codex');
    assert.deepEqual($$('.rssh-fx-tooltip-row', ringTip).map(row => [text('.rssh-fx-tooltip-label', row), text('.rssh-fx-tooltip-value', row)]), [['1', '25%']]);
    assert.notEqual($('.rssh-fx-tooltip-swatch', ringTip).style.background, '', 'the Agent colour is carried by the row');
    await act(async () => {
      sessions.options.plugins.tooltip.external({ chart: sessions, tooltip: { opacity: 0, title: [], body: [] } });
    });
    await settle();
    assert.equal($('.rssh-fx-tooltip'), null, 'leaving the ring puts the tooltip away');

    const token = chartOf('.rssh-fx-token-chart');
    token.canvas.getBoundingClientRect = () => ({ left: 80, top: 400, width: 800, height: 232, right: 880, bottom: 632 });
    token.chartArea = { left: 40, right: 780, top: 10, bottom: 200 };
    await act(async () => {
      token.options.plugins.tooltip.external({ chart: token, tooltip: {
        opacity: 1, title: ['12/23'], caretX: 300, caretY: 100,
        body: [
          { lines: ['输入 Token · 2.6M'], colors: [{ backgroundColor: '#2f66f5' }] },
          { lines: ['输出 Token · 736.9K'], colors: [{ backgroundColor: '#2fa86a' }] },
          { lines: ['缓存读取（右轴） · 191.1M'], colors: [{ backgroundColor: '#f0a020' }] }
        ] } });
    });
    await settle(); await settle();
    const tokenTip = $('.rssh-fx-tooltip');
    assert.ok(tokenTip, 'the Token chart raises a DOM tooltip');
    assert.equal(tokenTip.dataset.placement, 'top', 'the chart tooltip sits above the plot, not over the bars');
    assert.equal(text('.rssh-fx-tooltip-title', tokenTip), '12/23');
    assert.deepEqual($$('.rssh-fx-tooltip-row', tokenTip).map(row => [text('.rssh-fx-tooltip-label', row), text('.rssh-fx-tooltip-value', row)]),
      [['输入 Token', '2.6M'], ['输出 Token', '736.9K'], ['缓存读取（右轴）', '191.1M']]);
    assert.equal($$('.rssh-fx-tooltip-swatch', tokenTip).length, 3);
    await act(async () => {
      token.options.plugins.tooltip.external({ chart: token, tooltip: { opacity: 0, title: [], body: [] } });
    });
    await settle();
    await act(async () => {
      token.resize(1100, 232);
      token.tooltip.setActiveElements([{ datasetIndex: 0, index: 6 }, { datasetIndex: 1, index: 6 }, { datasetIndex: 2, index: 6 }], { x: 0, y: 0 });
    });
    await settle(); await settle();
    const liveTip = $('.rssh-fx-tooltip');
    assert.ok(liveTip, 'a real Chart.js active element raises the page tooltip');
    assert.equal(text('.rssh-fx-tooltip-title', liveTip), '今天');
    assert.deepEqual($$('.rssh-fx-tooltip-row', liveTip).map(row => [text('.rssh-fx-tooltip-label', row), text('.rssh-fx-tooltip-value', row)]),
      [['输入 Token', '800'], ['输出 Token', '200'], ['缓存读取（右轴）', '900']]);
    await act(async () => { window.dispatchEvent(new window.Event('scroll')); });
    await settle();
    assert.equal($('.rssh-fx-tooltip'), null, 'scrolling withdraws the tooltip before its anchor moves');
  });

  test('last activity reads in minutes below an hour and in days once 24 hours pass', async t => {
    const old = snapshot();
    old.hosts = [{ ...old.hosts[0], lastActivityAt: NOW - 5 * 60_000 }, { ...old.hosts[1], lastActivityAt: NOW - 5 * 24 * HOUR }];
    const app = harness({ answers: { overviewSnapshot: old, overviewHostMetrics: { ok: true, reason: 'busy', metrics: null } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    assert.deepEqual($$('.rssh-furnace-host-activity').map(node => node.textContent), ['最近活动 5 分钟前', '最近活动 5 天前']);
  });


} else {
  test('the overview page, drawn into a page by the DSH\x27s Electron', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs DSH_NODE_EXECUTABLE (the DSH\x27s Electron), DSH_INSTALL_DIR and DSH_UI_DEPS; see the note at the top of this file' } : () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 180000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
}
