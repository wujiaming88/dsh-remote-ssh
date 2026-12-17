// The overview page (src/client/furnace.js and furnace-model.js): what a person gets, from the Host's answers to what is
// drawn — bare outlines and no figure until the first answer, "—" for what was not reported, each row opening its
// Session, a host with a Session running never asked for its resources, and nothing asked at all while the page is off
// screen.
//
// What runs where. The model is tested under any node. The page is rendered into a real DOM with React and used like a
// person uses it, which needs two things this repository does not depend on, given by two variables:
//   DSH_UI_DEPS        a directory whose node_modules hold react, react-dom and jsdom
//   DSH_INSTALL_DIR    the DSH installation its own packages are resolved from
// and the DSH's own Electron as the runtime (ELECTRON_RUN_AS_NODE=1), as the app runs them. Under plain node the
// rendered tests are skipped.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

import { PANEL_ID, RANGES, RESOURCE_INTERVAL_MS, RESOURCE_STALE_MS, agentOrder, attentionItems, averageTurn, chartModel, dayLabel, headerCounts, hostName, hostNames, minutesAgo,
  resourceBars, resourceView, rowSessionId, runningProgress, shouldReadResources, sparkline, takeResources, takeSnapshot, tokenTotals } from '../src/client/furnace-model.js';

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

// ---- furnace-model.js -----------------------------------------------------------------------------------------

const snapshot = () => ({ ok: true, generatedAt: NOW, range: '7d', since: NOW - 6 * 86400000, pending: 0, unavailable: 0, attentionCount: 2,
  hosts: [{ id: 'p1', name: 'devbox', host: '10.0.0.1', state: 'online', lastActivityAt: NOW - 30_000, sessions: { running: 1, waiting: 0, idle: 2, sleeping: 1, error: 0 }, hourly: [0, 1, 2, 1, 0, 0, 0, 0, 0, 0, 0, 3], turnsToday: 7, latest: { sessionId: 'acp_a', dshSessionId: 'dsh-a', title: 'A' } },
    { id: 'p2', name: 'devbox2', host: '10.0.0.2', state: 'unreachable', lastActivityAt: NOW - 2 * HOUR, sessions: { running: 0, waiting: 0, idle: 0, sleeping: 0, error: 1 }, hourly: new Array(12).fill(0), turnsToday: 0, latest: null }],
  running: [{ sessionId: 'acp_a', dshSessionId: 'dsh-a', title: 'Fix the login', profileId: 'p1', agent: 'claude', agentLabel: 'Claude Code', bucket: 'running', since: NOW - 125_000, waitingSince: null, waitingFor: null, tool: 'npm test', context: { used: 50_000, size: 200_000, percent: 25 } },
    { sessionId: 'acp_b', dshSessionId: 'dsh-b', title: null, profileId: 'p1', agent: 'codex', agentLabel: 'Codex', bucket: 'waiting', since: NOW - 200_000, waitingSince: NOW - 40_000, waitingFor: 'Write', tool: null, context: { used: null, size: null, percent: null } }],
  recent: [{ sessionId: 'acp_c', dshSessionId: 'dsh-c', title: 'Write docs', profileId: 'p2', agent: 'hermes', agentLabel: 'Hermes', endedAt: NOW - HOUR, stopReason: 'end_turn', durationMs: 90_000, turnsToday: 3 }],
  attention: { waiting: [{ kind: 'waiting', sessionId: 'acp_b', dshSessionId: 'dsh-b', title: null, profileId: 'p1', since: NOW - 40_000, waitingFor: 'Write' }],
    failed: [{ kind: 'failed', sessionId: 'acp_d', dshSessionId: 'dsh-d', title: 'Broken', profileId: 'p1', at: NOW - HOUR, reason: 'model_error' }],
    unreachable: [{ kind: 'unreachable', profileId: 'p2', name: 'devbox2' }] },
  stats: { sessions: 4, turns: 12, toolCalls: 30, failedTurns: 1, asks: 3, durations: { count: 12, averageMs: 80_000, medianMs: 60_000, maxMs: 200_000 }, waits: { count: 3, averageMs: 5000, medianMs: 5000, maxMs: 9000 },
    tokens: { input: 1200, output: 300, agents: ['claude', 'codex'], turns: 5 },
    byAgent: { claude: { turns: 8, toolCalls: 20 }, codex: { turns: 4, toolCalls: 10 } },
    byDay: [{ day: '2026-12-11', turns: 0, toolCalls: 0, byAgent: {} }, { day: '2026-12-12', turns: 0, toolCalls: 0, byAgent: {} }, { day: '2026-12-13', turns: 0, toolCalls: 0, byAgent: {} }, { day: '2026-12-14', turns: 0, toolCalls: 0, byAgent: {} },
      { day: '2026-12-15', turns: 0, toolCalls: 0, byAgent: {} }, { day: '2026-12-16', turns: 5, toolCalls: 12, byAgent: { claude: 5 } }, { day: '2026-12-17', turns: 7, toolCalls: 18, byAgent: { claude: 3, codex: 4 } }] } });

test('an answer is taken only when it is the whole picture; anything else is no answer', () => {
  assert.equal(takeSnapshot(snapshot())?.hosts.length, 2);
  assert.equal(takeSnapshot({ ok: false, code: 'x' }), null);
  assert.equal(takeSnapshot(null), null);
  for (const broken of [{ hosts: null }, { running: null }, { recent: 'no' }, { attention: null }, { generatedAt: 'now' }, { range: '30d' }])
    assert.equal(takeSnapshot({ ...snapshot(), ...broken }), null, JSON.stringify(broken));
  assert.equal(takeResources({ ok: true, reason: 'read', metrics: {} })?.reason, 'read');
  assert.equal(takeResources({ ok: false }), null);
  assert.equal(takeResources(null), null);
  assert.equal(takeResources({ ok: true }), null, 'a reading says why it is what it is');
});

test('a host is asked for its resources at most once a minute and never when it cannot be reached', () => {
  const host = snapshot().hosts[0];
  assert.equal(shouldReadResources(host, undefined, NOW), true);
  assert.equal(shouldReadResources(host, { at: NOW - RESOURCE_INTERVAL_MS + 1 }, NOW), false);
  assert.equal(shouldReadResources(host, { at: NOW - RESOURCE_INTERVAL_MS }, NOW), true);
  assert.equal(shouldReadResources({ ...host, state: 'unreachable' }, undefined, NOW), false);
  assert.equal(shouldReadResources(host, { at: 'soon' }, NOW), true);
});

test('what a host\'s card shows: a Session that has begun makes the host one that is not asked, at once, and a reading is shown only while it is current', () => {
  // Seen in the owner's window on 2026-12-17: a Session had just begun on a host whose card still said no connection stood.
  const idle = { id: 'p1', state: 'idle', sessions: { running: 0, waiting: 0, idle: 3 } }, busy = { id: 'p1', state: 'idle', sessions: { running: 1, waiting: 0, idle: 2 } };
  const waiting = { id: 'p1', state: 'idle', sessions: { running: 0, waiting: 1, idle: 2 } };
  const read = { reason: 'read', metrics: { cpu: { percent: 4 }, at: NOW - 30_000 } }, stale = { reason: 'read', metrics: { cpu: { percent: 4 }, at: NOW - RESOURCE_STALE_MS - 1 } };
  assert.deepEqual(resourceView(idle, null, NOW), { reason: 'none', metrics: null });
  assert.deepEqual(resourceView(idle, read, NOW), { reason: 'read', metrics: read.metrics });
  assert.deepEqual(resourceView(busy, { reason: 'no_standing_connection', metrics: null }, NOW), { reason: 'busy', metrics: null }, 'said before the Host is asked again');
  assert.deepEqual(resourceView(waiting, read, NOW), { reason: 'busy', metrics: read.metrics }, 'a reading of the last ten minutes stays');
  assert.deepEqual(resourceView(busy, stale, NOW), { reason: 'busy', metrics: null }, 'and one older than that does not');
  assert.deepEqual(resourceView(idle, stale, NOW), { reason: 'read', metrics: null }, 'an old reading is no figure on any host');
  assert.deepEqual(resourceView({ ...busy, state: 'unreachable' }, read, NOW), { reason: 'unreachable', metrics: null }, 'a host that cannot be reached is said so first');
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

test('the small chart of a host, the figures of the statistics, the header and the rows', () => {
  assert.deepEqual(sparkline([0, 1, 2, 1, 0, 0, 0, 0, 0, 0, 0, 3]).map(hour => hour.percent), [0, 33, 67, 33, 0, 0, 0, 0, 0, 0, 0, 100]);
  assert.deepEqual(sparkline([null, 'x', -1]).map(hour => hour.value), [0, 0, 0]);
  assert.deepEqual(sparkline([]), []);
  assert.deepEqual(sparkline(null), []);
  assert.equal(averageTurn(snapshot().stats), '1m 20s');
  assert.equal(averageTurn({ durations: null }), null);
  assert.equal(averageTurn(null), null);
  assert.deepEqual(tokenTotals(snapshot().stats), { input: 1200, output: 300 });
  assert.deepEqual(tokenTotals({ tokens: { input: null, output: 5 } }), { input: null, output: 5 });
  assert.deepEqual(tokenTotals(null), { input: null, output: null });
  assert.deepEqual(headerCounts(snapshot()), { running: 2, pending: 2, online: 1 });
  assert.equal(hostName({ name: 'devbox' }), 'devbox');
  assert.equal(hostName({ host: '10.0.0.1' }), '10.0.0.1');
  assert.equal(hostName({ id: 'p9' }), 'p9');
  assert.equal(hostName(null), '');
  assert.deepEqual([...hostNames(snapshot()).entries()], [['p1', 'devbox'], ['p2', 'devbox2']]);
  assert.equal(hostNames(null).size, 0);
  assert.equal(rowSessionId({ dshSessionId: 'dsh-a' }), 'dsh-a');
  assert.equal(rowSessionId({ dshSessionId: '' }), null);
  assert.equal(rowSessionId(null), null);
  assert.deepEqual(attentionItems(snapshot(), 'dsh-b').map(item => item.kind), ['failed', 'unreachable'], 'the Session being viewed asks in its own conversation');
  assert.equal(attentionItems(snapshot(), 'acp_b').length, 3, 'compared by the id the app opens a Session by, not by the id of the plugin');
  assert.deepEqual(attentionItems(snapshot(), null).map(item => item.kind), ['waiting', 'failed', 'unreachable']);
  assert.deepEqual(attentionItems(null, null), []);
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
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'getComputedStyle'])
    Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  globalThis.requestAnimationFrame ??= () => 1;
  globalThis.cancelAnimationFrame ??= () => {};
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.CustomEvent = dom.window.CustomEvent;

  const React = (await import('react')).default;
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react');
  const { locale } = await import('../src/client/shared.js');
  const { messages: furnaceMessages } = await import('../src/client/furnace-messages.js');
  const { installFurnace, FurnaceIcon } = await import('../src/client/furnace.js');
  const { default: baseMessages } = await import('../src/client/zh.js');
  const table = { ...baseMessages, ...furnaceMessages.zh };
  locale.t = (key, params) => { const template = table[key] ?? key; return params ? template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match) : template; };
  locale.subscribe = () => () => {};
  locale.getSnapshot = () => 0;

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const text = (selector, root = document) => $(selector, root)?.textContent ?? null;
  const storeOf = value => { let current = value; const listeners = new Set(); return { getSnapshot: () => current, subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); }, set: next => { current = next; for (const fn of listeners) fn(); } }; };
  // The app as the page uses it: which panel is on screen, which Session is being viewed, the ways into a Session, and
  // every call the page makes to the Host, answered as a test tells.
  function harness({ answers = {} } = {}) {
    const calls = [], opened = [], tabs = [], created = [];
    const panelInfo = storeOf({ activePanelId: null }), current = storeOf({ key: '' });
    const registrations = new Map();
    const ctx = { layout: { panelInfo, beginNavigation: () => ({ aborted: false }) }, uiSession: { adapter: { current } },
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
    return { ctx, calls, opened, tabs, created, panelInfo, current, Page: registrations.get('main').component, Icon: registrations.get('sidebar.panellist').entry, IconComponent: registrations.get('sidebar.panellist').component };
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
    assert.deepEqual(app.calls.map(([method]) => method).sort(), ['listWorkspaces', 'overviewSnapshot'], 'the picture and the workspaces are asked for once each');
    release(snapshot());
    await settle(); await settle(); await settle();
    assert.equal($('.rssh-fx-skeleton'), null);
    assert.equal(text('.rssh-furnace-title'), '炼丹炉');
    assert.deepEqual($$('.rssh-furnace-count').map(node => node.textContent), ['运行中 2', '待处理 2', '机器在线 1']);
    assert.deepEqual($$('.rssh-furnace-attention-row').map(node => [node.dataset.kind, $('.rssh-furnace-attention-title', node).textContent]), [['waiting', '未命名会话'], ['failed', 'Broken'], ['unreachable', 'devbox2']]);
    assert.match(text('.rssh-furnace-attention-row'), /等待你允许「Write」，已等待 4\ds/);
    assert.equal($$('.rssh-furnace-host').length, 2);
    assert.equal(text('.rssh-furnace-host .rssh-furnace-host-name'), 'devbox');
    assert.equal($('.rssh-furnace-host').dataset.state, 'online');
    assert.equal(text('.rssh-furnace-host .rssh-furnace-host-resources-note'), '有会话在运行，未读取');
    assert.deepEqual($$('.rssh-fx-value', $('.rssh-furnace-host')).map(node => node.textContent), ['—', '—', '—'], 'a host with a Session running shows no figure it did not read');
    assert.equal($$('.rssh-fx-spark > span', $('.rssh-furnace-host')).length, 12, 'twelve hours, one bar each');
    assert.deepEqual($$('.rssh-furnace-table tbody tr').map(row => $('td', row).textContent), ['Fix the login', '未命名会话', 'Write docs']);
    assert.deepEqual($$('.rssh-furnace-tile').map(node => [$('.rssh-furnace-tile-label', node).textContent, $('.rssh-furnace-tile-value', node).textContent]),
      [['会话', '4'], ['对话轮次', '12'], ['每轮平均用时', '1m 20s'], ['等待授权', '3'], ['工具调用', '30'], ['Token', '1.5K']]);
    assert.equal($$('.rssh-fx-day').length, 7);
    assert.deepEqual($$('.rssh-fx-day-total').map(node => node.textContent), ['', '', '', '', '', '5', '7']);
    assert.deepEqual($$('.rssh-fx-legend-item').map(node => node.textContent), ['claude', 'codex']);
    assert.equal(text('.rssh-fx-legend-item'), 'claude');
    // Seen in the owner's window on 2026-12-17: the bars stood grey. A share is painted only by the colour its Agent lends it,
    // so each share and each legend mark must carry that colour, and the stylesheet must paint the share with it.
    assert.deepEqual($$('.rssh-fx-legend-item').map(node => node.style.getPropertyValue('--fx-agent-color').match(/--fx-agent-(\d)/)?.[1]), ['0', '1']);
    assert.deepEqual($$('.rssh-fx-day-bar > span').map(node => node.style.getPropertyValue('--fx-agent-color').match(/--fx-agent-(\d)/)?.[1]), ['0', '0', '1'], 'the sixth day is Claude alone; the seventh is Claude under Codex');
    assert.match(furnaceCss, /\.rssh-fx-day-bar > span \{[^}]*background: var\(--fx-agent-color/);
    const codex = $$('.rssh-furnace-table tbody tr')[1];
    assert.equal($('[data-tone="waiting"]', codex) !== null, true);
    assert.equal($('td:last-child', codex).textContent, '—', 'a context the Agent did not report');
    // A row opens its Session; the attention rows do the same.
    await click($$('.rssh-furnace-table tbody tr')[0]);
    await click($('.rssh-furnace-attention-row button'));
    assert.deepEqual(app.opened, ['dsh-a', 'dsh-b']);
    // The Session being viewed is not listed as needing a person.
    app.current.set({ key: 'dsh-b' });
    await settle();
    assert.equal($$('.rssh-furnace-attention-row').length, 2);
    // The range is the page's question; changing it asks again with the new one.
    await click($$('.rssh-furnace-range button')[0]);
    await settle();
    assert.equal(app.calls.filter(([method]) => method === 'overviewSnapshot').at(-1)[1].range, 'today');
    assert.equal($$('.rssh-furnace-range button')[0].getAttribute('aria-pressed'), 'true');
  });

  test('off screen the page asks for nothing; a failed read says so and offers to try again; a host is read when it may be', async t => {
    let fail = true, reads = 0;
    // The first host has no Session running or waiting here, as the Host would have it answer a reading; the second cannot be reached.
    const idle = { ...snapshot(), hosts: [{ ...snapshot().hosts[0], sessions: { running: 0, waiting: 0, idle: 3, sleeping: 1, error: 0 } }, snapshot().hosts[1]], running: [], attention: { waiting: [], failed: [], unreachable: [] }, attentionCount: 0 };
    const app = harness({ answers: { overviewSnapshot: () => fail ? { ok: false, error: { code: 'host_stopped', message: 'The Host has stopped' } } : idle,
      overviewHostMetrics: args => { reads++; return args.profileId === 'p1' ? { ok: true, reason: 'read', metrics: { cpu: { percent: 10, cores: 8 }, memory: { percent: 50, totalBytes: 10 }, disk: { percent: 91, totalBytes: 9 }, at: Date.now() } } : { ok: true, reason: 'unreachable', metrics: null }; },
      listWorkspaces: { ok: true, workspaces: [] } } });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle();
    assert.equal(app.calls.length, 0, 'nothing is asked while the page is not on screen');
    assert.equal(app.Icon.label(), '炼丹炉', 'the plugin list shows the page by its name');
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
    assert.equal(reads, 1, 'the host that may be asked is asked for once the picture has come; the one that cannot be reached is not asked');
    assert.equal($('.rssh-furnace-host .rssh-fx-value').textContent, '10%', 'the host without a Session running was read');
    assert.deepEqual($$('.rssh-furnace-host .rssh-fx-bar')[2].dataset.warn, 'true', 'a disk above four fifths is marked');
    assert.match(text('.rssh-furnace-host .rssh-furnace-host-resources-note'), /0 分钟前读取/);
    assert.equal($$('.rssh-furnace-host')[1].querySelector('.rssh-furnace-host-resources-note').textContent, '无法连接', 'said without being asked');
    app.panelInfo.set({ activePanelId: null });
    await settle();
    const asked = app.calls.length;
    await settle();
    assert.equal(app.calls.length, asked, 'and nothing more is asked once it leaves the screen');
  });

  test('the ways into a host: a new Session in its first workspace, the files of its newest Session, and a reading asked for by hand', async t => {
    // The first host has no Session running or waiting: the Host would answer a reading asked for by hand on no other terms.
    const quiet = { ...snapshot(), hosts: [{ ...snapshot().hosts[0], sessions: { running: 0, waiting: 0, idle: 3, sleeping: 1, error: 0 } }, snapshot().hosts[1]] };
    const app = harness({ answers: { overviewSnapshot: quiet, listWorkspaces: { ok: true, workspaces: [{ id: 'w1', profileId: 'p1' }] },
      overviewHostMetrics: { ok: true, reason: 'no_standing_connection', metrics: null } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    const [devbox, other] = $$('.rssh-furnace-host');
    const buttons = host => $$('button', host);
    assert.equal(buttons(devbox)[0].disabled, false);
    assert.equal(buttons(other)[0].disabled, true, 'no workspace, no way into a new Session');
    assert.equal(buttons(other)[0].title, '这台机器上还没有工作区');
    assert.equal(buttons(other)[1].disabled, true, 'no Session, no files');
    assert.equal(buttons(other)[1].title, '这台机器上还没有会话');
    await click(buttons(devbox)[1]);
    assert.deepEqual(app.opened, ['dsh-a']);
    assert.equal(app.tabs.length, 1, 'the files are shown beside it');
    await click(buttons(devbox)[0]);
    await settle();
    assert.deepEqual(app.created, [{ workspaceId: 'w1' }]);
    assert.deepEqual(app.opened, ['dsh-a', 'dsh-new']);
    const before = app.calls.length;
    await click(buttons(devbox)[2]);
    await settle();
    assert.equal(app.calls.length, before + 1);
    assert.deepEqual(app.calls.at(-1), ['overviewHostMetrics', { profileId: 'p1', refresh: true }]);
    assert.equal(text('.rssh-furnace-host .rssh-furnace-host-resources-note'), '没有可用的连接，未读取');
  });

  test('the ways into a host say what went wrong when they do, and a failed reading asked for by hand keeps the page as it was', async t => {
    const app = harness({ answers: { overviewSnapshot: snapshot(), listWorkspaces: { ok: false, code: 'x', error: 'no workspaces' }, overviewHostMetrics: { ok: false, error: { code: 'ssh_timeout', message: 'SSH timed out' } } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    const devbox = $$('.rssh-furnace-host')[0], buttons = $$('button', devbox);
    assert.equal(buttons[0].disabled, true, 'without a workspace list none is offered');
    assert.equal(buttons[0].title, '这台机器上还没有工作区');
    await click(buttons[2]);
    await settle();
    assert.equal(text('.rssh-furnace-host-action-error', devbox), 'SSH timed out');
    await page.unmount();
    const gone = harness({ answers: { overviewSnapshot: { ...snapshot(), hosts: [{ ...snapshot().hosts[1], latest: null }] }, listWorkspaces: { ok: true, workspaces: [] }, overviewHostMetrics: { ok: true, reason: 'busy', metrics: null } } });
    gone.panelInfo.set({ activePanelId: PANEL_ID });
    const second = await mount(React.createElement(gone.Page));
    t.after(() => second.unmount());
    await settle(); await settle(); await settle();
    assert.equal($$('button', $$('.rssh-furnace-host')[0])[1].disabled, true, 'with no Session on the host the files are not offered');
    assert.equal($$('button', $$('.rssh-furnace-host')[0])[1].title, '这台机器上还没有会话');
  });

  test('a page with no host, no running Session and nothing ended says so in so many words', async t => {
    const empty = { ...snapshot(), hosts: [], running: [], recent: [], attention: { waiting: [], failed: [], unreachable: [] }, attentionCount: 0,
      stats: { sessions: 0, turns: 0, toolCalls: 0, failedTurns: 0, asks: 0, durations: null, waits: null, tokens: { input: null, output: null, agents: [], turns: 0 }, byAgent: {}, byDay: [], unavailable: 1 }, pending: 2 };
    const app = harness({ answers: { overviewSnapshot: empty, listWorkspaces: { ok: true, workspaces: [] }, overviewHostMetrics: { ok: true, reason: 'busy', metrics: null } } });
    app.panelInfo.set({ activePanelId: PANEL_ID });
    const page = await mount(React.createElement(app.Page));
    t.after(() => page.unmount());
    await settle(); await settle(); await settle();
    assert.equal(text('.rssh-furnace-empty'), '还没有远端机器。在插件的设置里添加一台。');
    assert.equal($$('.rssh-furnace-empty').length, 3, 'hosts, running and the recent; the chart says it in a note');
    assert.equal(text('.rssh-furnace-note'), '正在整理 2 个会话的记录，统计稍后显示。');
    assert.deepEqual($$('.rssh-furnace-note').map(node => node.textContent), ['正在整理 2 个会话的记录，统计稍后显示。', '1 个会话的记录无法读取，未计入统计。', '这段时间没有结束的轮次。']);
    assert.equal($('.rssh-furnace-tile-value[data-missing="true"]').textContent, '—');
    assert.equal(app.calls.filter(([method]) => method === 'overviewHostMetrics').length, 0, 'no host, nothing to read');
  });
} else {
  test('the overview page, rendered: skipped — run under the DSH Electron with DSH_UI_DEPS and DSH_INSTALL_DIR to draw it', { skip: true }, () => {});
}
