// The remote Session panel: its rows from what the Agent reported, and the panel
// itself with the hand-written React of tests/helpers/client-standins.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mount, newHooks, page, unmountAll, nodes, text} from './helpers/client-standins.mjs';

const env = page();
const listeners = new Map(), dispatched = [];
let cards = [];
Object.assign(globalThis.document, {
  addEventListener(type, listener) { listeners.set(type, [...(listeners.get(type) || []), listener]); },
  removeEventListener(type, listener) { listeners.set(type, (listeners.get(type) || []).filter(value => value !== listener)); },
  dispatchEvent(event) { dispatched.push(event); for (const listener of listeners.get(event.type) || []) listener(event); return true; },
  querySelectorAll(selector) { return selector === '[data-rssh-subagent]' ? cards : []; },
});
if (typeof globalThis.CustomEvent !== 'function') globalThis.CustomEvent = class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } };

const {default: zh} = await import('../src/client/zh.js');
const {locale, ui} = await import('../src/client/shared.js');
const {messages: headerMessages, ConversationHeader} = await import('../src/client/conversation-header.js');
const {panelStatus, elapsedLabel, sessionPanelRows} = await import('../src/client/session-panel-model.js');
const {SessionPanel} = await import('../src/client/session-panel.js');
const messages = {...zh, ...headerMessages.zh};
const interpolate = (template, params) => String(template ?? '').replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match);
const t = (key, params = {}) => interpolate(messages[key] ?? key, params);
locale.t = t;
test.afterEach(() => { unmountAll(); listeners.clear(); dispatched.length = 0; cards = []; Date.now = realDateNow; });

const NOW = 1_700_000_000_000, realDateNow = Date.now;
test.beforeEach(() => { Date.now = () => NOW; });
const subagent = (identity, sub, extra = {}) => ({type: 'subagent', key: 'sub-' + identity, identity, subagent: sub, ...extra});
const stateItem = background => ({type: 'state', key: 'state-s1', sessionId: 's1', background});

function fixtureItems() {
  return [
    stateItem([
      {type: 'terminal', terminalId: 't1', status: 'running', title: 'make test'},
      {type: 'tool_call', toolCallId: 'c1', status: 'completed', title: 'Build'},
      {type: 'subagent', sessionId: 'child', status: 'running'},
    ]),
    subagent('a', {title: 'Review', description: 'Review the patch', state: 'running', background: true, outputFile: '/tmp/review.md', ts: NOW - 1000}, {startedAt: NOW - 65000}),
    subagent('b', {description: 'Explore the repo', state: 'completed', ts: NOW - 120000}, {startedAt: NOW - 300000}),
    subagent('c', {title: 'Fix tests', description: 'Fix tests', state: {state: 'failed'}, ts: NOW - 3000}, {startedAt: NOW - 5000}),
    subagent('child', {sessionId: 'child', title: 'Nested worker', state: {state: 'running', background: [{type: 'terminal', terminalId: 'own', status: 'running'}]}, ts: NOW - 500}, {startedAt: NOW - 10000}),
  ];
}

test('a state is read as its dot, its word, whether it still runs and whether it failed; an unknown state keeps the Agent\'s own word', () => {
  assert.deepEqual(panelStatus('running', t), {dot: 'ongoing', label: '运行中', running: true, failed: false});
  assert.deepEqual(panelStatus({status: 'in progress'}, t), {dot: 'ongoing', label: '运行中', running: true, failed: false});
  assert.deepEqual(panelStatus({state: 'requires_action'}, t), {dot: 'warning', label: '等待中', running: true, failed: false});
  assert.deepEqual(panelStatus('queued', t), {dot: 'idle', label: '排队中', running: false, failed: false});
  assert.deepEqual(panelStatus('pendingInit', t), {dot: 'warning', label: '等待中', running: true, failed: false});
  assert.deepEqual(panelStatus('completed', t), {dot: 'done', label: '已完成', running: false, failed: false});
  assert.deepEqual(panelStatus('failed', t), {dot: 'error', label: '已失败', running: false, failed: true});
  assert.deepEqual(panelStatus('errored', t), {dot: 'error', label: '已失败', running: false, failed: true});
  assert.deepEqual(panelStatus('interrupted', t), {dot: 'idle', label: '已取消', running: false, failed: false});
  assert.deepEqual(panelStatus('shutdown', t), {dot: 'idle', label: '已停止', running: false, failed: false});
  assert.deepEqual(panelStatus('cancelled', t), {dot: 'idle', label: '已取消', running: false, failed: false});
  assert.deepEqual(panelStatus('stopped', t), {dot: 'idle', label: '已停止', running: false, failed: false});
  assert.deepEqual(panelStatus('idle', t), {dot: 'idle', label: '空闲', running: false, failed: false});
  assert.deepEqual(panelStatus({state: 'idle', stopReason: 'end_turn'}, t), {dot: 'done', label: '已完成', running: false, failed: false});
  assert.deepEqual(panelStatus({state: 'idle', stopReason: 'error'}, t), {dot: 'error', label: '已失败', running: false, failed: true});
  assert.deepEqual(panelStatus({state: 'idle', stopReason: 'cancelled'}, t), {dot: 'idle', label: '已取消', running: false, failed: false});
  assert.deepEqual(panelStatus({state: 'idle'}, t), {dot: 'idle', label: '空闲', running: false, failed: false});
  assert.deepEqual(panelStatus('mystery', t), {dot: 'idle', label: 'mystery', running: false, failed: false});
  assert.deepEqual(panelStatus(undefined, t), {dot: 'idle', label: '未知状态', running: false, failed: false});
  assert.deepEqual(panelStatus({}, key => key), {dot: 'idle', label: 'acp.stateUnknown', running: false, failed: false});
});

test('an elapsed time reads in seconds, minutes and hours, and nothing is made of a bad value', () => {
  assert.equal(elapsedLabel(0), '0s');
  assert.equal(elapsedLabel(59999), '59s');
  assert.equal(elapsedLabel(60000), '1m 00s');
  assert.equal(elapsedLabel(185000), '3m 05s');
  assert.equal(elapsedLabel(3661000), '1h 01m');
  for (const bad of [-1, NaN, Infinity, undefined, null]) assert.equal(elapsedLabel(bad), null);
});

test('the panel rows hold every known sub-agent, active first, and the background work its state lists', () => {
  const items = fixtureItems();
  const rows = sessionPanelRows(items, 's1', t, NOW);
  assert.deepEqual(rows.subagents.map(row => row.key), ['child', 'a', 'c', 'b'], 'running first, then the most recently updated');
  assert.deepEqual(rows.subagents.map(row => row.title), ['Nested worker', 'Review', 'Fix tests', 'Explore the repo']);
  assert.deepEqual(rows.subagents.map(row => row.status), ['运行中', '运行中', '已失败', '已完成']);
  assert.deepEqual(rows.subagents.map(row => row.statusDot), ['ongoing', 'ongoing', 'error', 'done']);
  assert.deepEqual(rows.subagents.map(row => row.time), ['10s', '1m 05s', '刚刚', '2 分钟前']);
  assert.deepEqual(rows.subagents.map(row => row.background), [true, true, false, false]);
  assert.deepEqual(rows.subagents.map(row => row.description), ['', 'Review the patch', 'Fix tests', 'Explore the repo']);
  assert.equal(rows.subagents[1].outputFile, '/tmp/review.md');
  assert.equal(rows.subagents[0].transcriptId, 'child', 'the announced child session id is kept for opening its transcript');
  assert.equal(rows.subagents[1].transcriptId, null, 'a row without an announced child session has no transcript id');
  assert.deepEqual(rows.background.map(row => [row.key, row.type, row.typeLabel, row.title, row.status, row.dot, row.running]), [
    ['terminal:t1', 'terminal', '终端', 'make test', '运行中', 'ongoing', true],
    ['tool_call:c1', 'tool_call', '工具调用', 'Build', '已完成', 'done', false],
    ['subagent:child', 'subagent', '子 Agent', 'Nested worker', '运行中', 'ongoing', true],
    ['subagent:a', 'subagent', '子 Agent', 'Review', '运行中', 'ongoing', true],
  ]);
});

test('a row with no start or update time shows its state word instead, and an item with no identity is left out', () => {
  const rows = sessionPanelRows([
    {type: 'text', text: 'not a sub-agent'},
    {type: 'subagent', identity: '', subagent: {title: 'nameless'}},
    subagent('x', {status: 'running', description: 'No title'}),
    subagent('y', {status: 'completed'}),
    subagent('z', {status: 'mystery'}),
  ], 's1', t, NOW);
  assert.deepEqual(rows.subagents.map(row => [row.key, row.title, row.status, row.time]), [
    ['x', 'No title', '运行中', null],
    ['y', '子 Agent', '已完成', null],
    ['z', '子 Agent', 'mystery', null],
  ]);
  assert.deepEqual(rows.background, []);
});

test('a later report of the same sub-agent replaces the earlier row in place', () => {
  const first = subagent('same', {title: 'First', state: 'running', ts: NOW - 1000});
  const later = subagent('same', {title: 'Second', state: 'completed', ts: NOW - 500});
  const rows = sessionPanelRows([first, later], 's1', t, NOW);
  assert.equal(rows.subagents.length, 1);
  assert.equal(rows.subagents[0].title, 'Second');
  assert.equal(rows.subagents[0].status, '已完成');
  assert.equal(rows.subagents[0].time, '刚刚');
});

test('an old Codex session with no sub-agent updates gets read-only rows from its spawnAgent/wait/closeAgent tool reports', () => {
  const items = [
    {type: 'text', text: 'not a tool'},
    {type: 'tool', tool: {title: 'spawnAgent'}},
    {type: 'tool', tool: {title: 'wait', rawInput: {receiverThreadIds: []}}},
    {type: 'tool', tool: {title: 'spawnAgent', ts: NOW - 180000, rawInput: {prompt: 'Worker one\nsecond line', receiverThreadIds: ['c1', 'c2', 'c3', 'c4'], agentsStates: {c1: {status: 'pendingInit'}, c2: {status: 'pendingInit'}, c3: {status: 'running'}}}}},
    {type: 'tool', tool: {title: 'wait', ts: NOW - 90000, rawInput: {prompt: null, receiverThreadIds: ['c1'], agentsStates: {c1: {status: 'completed'}}}}},
    {type: 'tool', tool: {name: 'closeAgent', ts: NOW - 60000, rawInput: {receiverThreadIds: ['c2'], agentsStates: {c2: {status: 'errored'}}}}},
  ];
  const rows = sessionPanelRows(items, 's1', t, NOW);
  assert.deepEqual(rows.subagents.map(row => [row.key, row.title, row.status, row.statusDot, row.running, row.time, row.source]), [
    ['legacy:c3', 'Worker one', '运行中', 'ongoing', true, '3m 00s', 'tool'],
    ['legacy:c2', 'Worker one', '已失败', 'error', false, '1 分钟前', 'tool'],
    ['legacy:c1', 'Worker one', '已完成', 'done', false, '1 分钟前', 'tool'],
    ['legacy:c4', 'Worker one', '未知状态', 'idle', false, '3 分钟前', 'tool'],
  ]);
  assert.deepEqual(rows.subagents.map(row => row.transcriptId), ['c3', 'c2', 'c1', 'c4'], 'legacy tool rows carry the reported child thread id');
  assert.equal(rows.subagents[0].description, 'Worker one\nsecond line');
  assert.equal(rows.subagents[0].background, false);
  assert.equal(rows.subagents[0].outputFile, '');
  assert.deepEqual(rows.background, []);
  // Without a spawnAgent prompt the row still names itself with the plugin's word, and with no reported time it says only its state.
  const unnamed = sessionPanelRows([{type: 'tool', tool: {title: 'wait', rawInput: {receiverThreadIds: ['c9']}}}], 's1', t, NOW);
  assert.deepEqual(unnamed.subagents.map(row => [row.key, row.title, row.status, row.time, row.description]), [['legacy:c9', '子 Agent', '未知状态', null, '']]);
  // A session with structured sub-agent updates never mixes in tool-derived rows for the same or other children.
  const structured = sessionPanelRows([subagent('c1', {title: 'Structured', state: 'running', ts: NOW}), ...items], 's1', t, NOW);
  assert.deepEqual(structured.subagents.map(row => [row.key, row.title, row.source]), [['c1', 'Structured', undefined]]);
});

const backend = {sessionId: 's1'};
function conversation(items) {
  const snapshot = {items};
  const client = {getSnapshot: () => snapshot, subscribe: () => () => {}};
  return {clients: {peek: () => client, subscribe: () => () => {}}, backend};
}
const rowsOf = (tree, kind) => nodes(tree, node => node.props?.['data-rssh-panel-row'] === kind);
const sectionsOf = (tree, id) => nodes(tree, node => node.props?.['data-rssh-panel-section'] === id);

test('the panel draws only the sections with rows, with their counts, status dots and hover details, and says so when both are empty', () => {
  const {clients} = conversation(fixtureItems());
  const tree = mount(SessionPanel, {sessionId: 's1', backend, clients, onClose: () => {}});
  const aside = nodes(tree, node => node.props?.['data-rssh-session-panel'] !== undefined)[0];
  assert.equal(aside.type, 'aside'); assert.equal(aside.props.id, 'rssh-session-panel');
  assert.deepEqual(nodes(tree, node => node.props?.['data-rssh-panel-section'] !== undefined).map(node => node.props['data-rssh-panel-section']), ['subagents', 'background']);
  assert.deepEqual(nodes(tree, node => node.props?.['data-rssh-panel-section'] !== undefined).map(node => text(node.children[0])), ['子智能体4', '后台任务4']);
  const subagents = rowsOf(tree, 'subagents'), background = rowsOf(tree, 'background');
  assert.deepEqual(subagents.map(row => row.props['data-key']), ['child', 'a', 'c', 'b']);
  assert.deepEqual(subagents.map(row => text(row)), ['Nested worker10s', 'Review1m 05s', 'Fix tests刚刚', 'Explore the repo2 分钟前']);
  assert.deepEqual(subagents.map(row => nodes(row, node => node.type === ui.StateDot)[0].props.state), ['ongoing', 'ongoing', 'error', 'done']);
  assert.match(subagents[1].props.title, /^Review\n运行中 · 后台\nReview the patch\n输出文件: \/tmp\/review\.md$/);
  assert.equal(subagents[1].props['aria-label'], 'Review · 运行中');
  assert.deepEqual(background.map(row => text(row)), ['make test运行中', 'Build已完成', 'Nested worker运行中', 'Review运行中']);
  assert.match(background[0].props.title, /^make test\n终端 · 运行中$/);
  const empty = mount(SessionPanel, {sessionId: 's1', backend, ...conversation([]), onClose: () => {}});
  assert.equal(text(nodes(empty, node => typeof node.props?.className === 'string' && node.props.className.includes('rssh-session-panel-empty'))[0]), '暂无子智能体和后台任务');
  assert.equal(nodes(empty, node => node.props?.['data-rssh-panel-section'] !== undefined).length, 0);
  // Nothing is said while the conversation is still reading: there may be work the reader has not seen yet.
  const loading = conversation([]); const loadingClient = {getSnapshot: () => ({items: [], loading: true}), subscribe: () => () => {}};
  loading.clients = {peek: () => loadingClient, subscribe: () => () => {}};
  const unread = mount(SessionPanel, {sessionId: 's1', backend, ...loading, onClose: () => {}});
  assert.equal(nodes(unread, node => typeof node.props?.className === 'string' && node.props.className.includes('rssh-session-panel-empty')).length, 0, 'no empty claim before the conversation has loaded');
});

test('a background task named only by its terminal id shows the command and state the transcript reported, with cwd in its hover details', () => {
  const items = [
    {type: 'state', key: 'state-s1', sessionId: 's1', background: [{type: 'terminal', terminalId: 'call_1'}]},
    {type: 'terminal_event', key: 'term', sessionId: 's1', terminalId: 'call_1', command: 'cd /repo && npm run dev\nsecond line', cwd: '/repo', exitStatus: null},
    {type: 'tool', key: 'tool', sessionId: 's1', tool: {toolCallId: 'call_1', sessionId: 's1', title: 'cd /repo && npm run dev\nsecond line', status: 'in_progress'}},
  ];
  const tree = mount(SessionPanel, {sessionId: 's1', backend, ...conversation(items), onClose: () => {}});
  const row = rowsOf(tree, 'background')[0];
  assert.equal(row.type, 'div');
  assert.equal(text(row), 'cd /repo && npm run dev运行中');
  assert.equal(row.props.title, 'cd /repo && npm run dev\nsecond line\n终端 · 运行中\n工作目录: /repo');
  assert.equal(nodes(row, node => node.type === ui.StateDot)[0].props.state, 'ongoing');
});

test('a section folds and opens, a long list shows five rows at first, and a sub-agent row asks the transcript to reveal its card', () => {
  const {clients} = conversation(fixtureItems());
  const hooks = newHooks(), props = {sessionId: 's1', backend, clients, onClose: () => {}};
  let tree = mount(SessionPanel, props, hooks);
  const head = (id) => sectionsOf(tree, id)[0].children[0];
  assert.equal(head('subagents').props['aria-expanded'], true);
  head('subagents').props.onClick();
  tree = mount(SessionPanel, props, hooks);
  assert.equal(head('subagents').props['aria-expanded'], false);
  assert.equal(sectionsOf(tree, 'subagents')[0].children[1].props.hidden, true);
  head('subagents').props.onClick();
  tree = mount(SessionPanel, props, hooks);
  rowsOf(tree, 'subagents')[1].props.onClick();
  assert.equal(dispatched.at(-1).type, 'rssh:reveal-subagent');
  assert.deepEqual(dispatched.at(-1).detail, {identity: 'a'});
  assert.equal(nodes(tree, node => node.props?.['data-rssh-panel-reveal'] !== undefined).length, 1, 'only the row with a child session keeps a separate reveal control');
  const many = conversation(Array.from({length: 8}, (_, index) => subagent('s' + index, {title: 'Worker ' + index, state: 'completed', ts: NOW - index * 1000})));
  const longHooks = newHooks();
  tree = mount(SessionPanel, {sessionId: 's1', ...many, onClose: () => {}}, longHooks);
  assert.equal(rowsOf(tree, 'subagents').length, 5);
  const fold = nodes(tree, node => typeof node.props?.className === 'string' && node.props.className.includes('rssh-session-panel-more'))[0];
  assert.equal(text(fold), '显示其余 3 个');
  assert.equal(fold.props['aria-expanded'], false);
  fold.props.onClick();
  tree = mount(SessionPanel, {sessionId: 's1', ...many, onClose: () => {}}, longHooks);
  assert.equal(rowsOf(tree, 'subagents').length, 8);
  const foldAgain = nodes(tree, node => typeof node.props?.className === 'string' && node.props.className.includes('rssh-session-panel-more'))[0];
  assert.equal(text(foldAgain), '收起');
  assert.equal(foldAgain.props['aria-expanded'], true);
});

test('a legacy sub-agent row opens its child thread transcript and keeps the tool-reported state and prompt', () => {
  const items = [
    {type: 'tool', tool: {title: 'spawnAgent', ts: NOW - 180000, rawInput: {prompt: 'Reply hi', receiverThreadIds: ['c1'], agentsStates: {c1: {status: 'running'}}}}},
    {type: 'tool', tool: {title: 'wait', ts: NOW - 120000, rawInput: {receiverThreadIds: ['c1'], agentsStates: {c1: {status: 'completed'}}}}},
  ];
  const {clients} = conversation(items);
  const tree = mount(SessionPanel, {sessionId: 's1', backend, clients, onClose: () => {}});
  const row = rowsOf(tree, 'subagents')[0];
  assert.equal(row.type, 'button'); assert.equal(row.props['data-source'], 'tool');
  assert.equal(row.props['aria-label'], 'Reply hi · 已完成 · 查看完整对话'); assert.match(row.props.title, /^Reply hi\n已完成\n查看完整对话$/);
  assert.equal(nodes(tree, node => node.props?.['data-rssh-panel-reveal'] !== undefined).length, 0, 'a legacy row has no card to reveal');
  row.props.onClick();
  assert.equal(dispatched.at(-1).type, 'rssh:open-subagent-transcript');
  assert.deepEqual(dispatched.at(-1).detail, {sessionId: 's1', title: 'Reply hi', subagentSessionId: 'c1'});
  assert.equal(text(row), 'Reply hi2 分钟前');
  const status = nodes(row, node => node.type === ui.StateDot)[0];
  assert.equal(status.props.state, 'done');
});

test('a row with an announced child session opens its transcript from the row and its card from the trailing action', () => {
  const items = [subagent('root:subagent:worker-1', {sessionId: 'root:subagent:worker-1', title: 'Worker', description: 'Read the patch', state: 'running', ts: NOW}, {startedAt: NOW - 1000})];
  const {clients} = conversation(items);
  const tree = mount(SessionPanel, {sessionId: 's1', backend, clients, onClose: () => {}});
  const row = rowsOf(tree, 'subagents')[0];
  assert.equal(row.type, 'button'); assert.equal(row.props['data-key'], 'root:subagent:worker-1');
  assert.equal(row.props['aria-label'], 'Worker · 运行中 · 查看完整对话');
  assert.match(row.props.title, /^Worker\n运行中\nRead the patch\n查看完整对话$/);
  assert.equal(nodes(row, node => node.props?.['data-rssh-panel-reveal'] !== undefined).length, 0, 'the reveal action is its sibling, not nested inside the row button');
  row.props.onClick();
  assert.equal(dispatched.at(-1).type, 'rssh:open-subagent-transcript');
  assert.deepEqual(dispatched.at(-1).detail, {sessionId: 's1', title: 'Worker', subagentSessionId: 'root:subagent:worker-1'});
  const reveal = nodes(tree, node => node.props?.['data-rssh-panel-reveal'] === 'root:subagent:worker-1')[0];
  assert.ok(reveal); assert.equal(reveal.props['aria-label'], '在对话中定位: Worker');
  reveal.props.onClick();
  assert.equal(dispatched.at(-1).type, 'rssh:reveal-subagent');
  assert.deepEqual(dispatched.at(-1).detail, {identity: 'root:subagent:worker-1'});
});

test('Escape closes the panel and unmounting takes its key listener and timer away', () => {
  const closes = [];
  const {clients} = conversation(fixtureItems());
  const tree = mount(SessionPanel, {sessionId: 's1', backend, clients, onClose: () => closes.push('closed')});
  assert.equal(typeof tree, 'object');
  assert.equal(listeners.get('keydown')?.length, 1);
  let prevented = false;
  listeners.get('keydown')[0]({key: 'Enter', preventDefault: () => { prevented = true; }});
  assert.equal(closes.length, 0);
  listeners.get('keydown')[0]({key: 'Escape', preventDefault: () => { prevented = true; }});
  assert.equal(prevented, true);
  assert.deepEqual(closes, ['closed']);
  unmountAll();
  assert.equal(listeners.get('keydown')?.length ?? 0, 0);
});

test('the header has a panel toggle only when the conversation offers one, named for the open state it is in', () => {
  const props = {title: 'A remote conversation', sessionId: 's1', statusEntry: null, snapshot: {items: []}, updatedAt: 0, metrics: null};
  const toggled = [];
  let tree = mount(ConversationHeader, {...props, panelOpen: false, onTogglePanel: () => toggled.push('toggle')});
  const toggle = () => nodes(tree, node => node.props?.['data-rssh-panel-toggle'] === '')[0];
  assert.ok(toggle()); assert.equal(toggle().props['aria-label'], '打开会话面板'); assert.equal(toggle().props['aria-expanded'], false);
  assert.equal(toggle().props['aria-controls'], undefined);
  toggle().props.onClick(); assert.deepEqual(toggled, ['toggle']);
  tree = mount(ConversationHeader, {...props, panelOpen: true, onTogglePanel: () => toggled.push('toggle')});
  assert.equal(toggle().props['aria-label'], '关闭会话面板'); assert.equal(toggle().props['aria-expanded'], true);
  assert.equal(toggle().props['aria-controls'], 'rssh-session-panel');
  const without = mount(ConversationHeader, props);
  assert.equal(nodes(without, node => node.props?.['data-rssh-panel-toggle'] === '').length, 0, 'without the callback the header draws no panel control');
});

test('the panel takes the app\'s compact surface, sits beside the transcript, and the conversation mounts it only while open', () => {
  const css = readFileSync(new URL('../src/client/session-panel.css', import.meta.url), 'utf8');
  const rule = selector => { const found = css.match(new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}')); assert.ok(found, selector); return found[1].replace(/\s+/g, ' '); };
  const panel = rule('.rssh-session-panel');
  assert.match(panel, /position: absolute;/); assert.match(panel, /top: 12px; right: 8px;/);
  assert.match(panel, /width: min\(300px, calc\(100% - 16px\)\);/); assert.match(panel, /max-height: calc\(100% - 24px\);/);
  assert.match(panel, /background: var\(--dsw-alias-bg-layer-1\);/); assert.match(panel, /box-shadow: var\(--dsw-elevation-prominent\);/);
  assert.match(panel, /border-radius: var\(--dsw-radius-lg\);/); assert.match(panel, /overflow-y: auto;/);
  assert.match(panel, /z-index: 30;/);
  const row = rule('.rssh-session-panel-row');
  assert.match(row, /gap: 8px;/); assert.match(row, /min-height: 28px;/); assert.match(row, /font-size: 13px;/);
  assert.match(rule('.rssh-session-panel-sectionTitle'), /color: var\(--dsw-alias-label-secondary\);/);
  assert.match(rule('.rssh-session-panel-count'), /border-radius: 999px;/);
  assert.match(rule('.rssh-header-panel-toggle[aria-expanded=\'true\']'), /background: var\(--dsw-alias-interactive-bg-hover\);/);
  assert.doesNotMatch(css, /rssh-conversation-body/, 'a floating panel reserves no side column');
  const entry = readFileSync(new URL('../src/client/index.js', import.meta.url), 'utf8');
  assert.match(entry, /import panelCss from '\.\/session-panel\.css';/);
  assert.doesNotMatch(entry, /rssh-conversation-body/);
  assert.match(entry, /aside: panelOpen \? h\(SessionPanel, \{ key: props\.sessionId, sessionId: props\.sessionId, backend: routing\.value, clients: props\.clients, onClose:/);
  assert.match(entry, /panelOpen, onTogglePanel: remote \? togglePanel : undefined,/);
  const chat = readFileSync(new URL('../src/client/chat.js', import.meta.url), 'utf8');
  assert.match(chat, /function ConnectedChatPane\(\{[^}]*aside \}\)/);
  assert.match(chat, /:null,aside\),/);
});

test('the transcript answers the panel\'s reveal by opening the card\'s group, its own body, and scrolling it into view', async () => {
  const {Transcript} = await import('../src/client/transcript.js');
  const calls = {open: 0, scroll: 0, intent: 0};
  const toggle = {getAttribute: name => name === 'aria-expanded' ? 'false' : null, click() { calls.open++; }, dispatchEvent() { calls.intent++; return true; }};
  cards = [{getAttribute: name => name === 'data-rssh-subagent' ? 'worker-1' : null,
    querySelector: selector => selector === '.rssh-flow-toggle' ? toggle : null,
    scrollIntoView(options) { calls.scroll++; assert.deepEqual(options, {block: 'center'}); },
    dispatchEvent() { calls.intent++; return true; }}];
  const items = [subagent('worker-1', {title: 'Worker', state: 'running', ts: NOW}, {seq: 1, turnId: 'turn', sessionId: 's1', startedAt: NOW - 1000})];
  const turns = {[JSON.stringify(['s1', 'turn'])]: {status: 'completed', startSeq: 1, endSeq: 2, startedAt: NOW - 2000, endedAt: NOW - 1000}};
  const props = {items, running: false, turns, preferences: {transcriptView: 'standard'}, t, labels: {markdown: {}}, openFile: () => '', rootSessionId: 's1'};
  const hooks = newHooks();
  let tree = mount(Transcript, props, hooks);
  const disclosure = () => (Array.isArray(tree) ? tree : [tree]).flatMap(root => nodes(root, node => typeof node.props?.className === 'string' && node.props.className.includes('rssh-process-disclosure')))[0];
  assert.equal(listeners.get('rssh:reveal-subagent')?.length, 1);
  assert.equal(disclosure().props.open, false, 'the completed process group starts folded');
  listeners.get('rssh:reveal-subagent')[0]({detail: {identity: 'worker-1'}});
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(calls, {open: 1, scroll: 1, intent: 1});
  tree = mount(Transcript, props, hooks);
  assert.equal(disclosure().props.open, true, 'the containing process group is opened');
  // A second request for an id the transcript does not hold asks for nothing.
  calls.scroll = 0;
  listeners.get('rssh:reveal-subagent')[0]({detail: {identity: 'not-here'}});
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(calls.scroll, 0);
});

test('a sub-agent card carries its identity as the attribute the transcript looks it up by', async () => {
  const {ownedDisclosure} = await import('../src/client/disclosure.js');
  const cards = await import('../src/client/cards.js');
  const section = mount(ownedDisclosure, {title: 'Worker', attributes: {'data-rssh-subagent': 'worker-1'}});
  assert.equal(section.type, 'section'); assert.equal(section.props['data-rssh-subagent'], 'worker-1');
  const tree = mount(cards.AcpSubagentCard, {subagent: {title: 'Worker', state: 'running'}, item: {type: 'subagent', identity: 'worker-1', subagent: {title: 'Worker', state: 'running'}}, t, labels: {markdown: {}}, showProcessSummary: true});
  const marked = nodes(tree, node => node.props?.attributes?.['data-rssh-subagent'] === 'worker-1')[0];
  assert.ok(marked, 'the card hands the marker down to its disclosure');
});

test('a transport failure in the transcript is a compact connection notice, while an ordinary Agent error stays its own row', async () => {
  const {Transcript} = await import('../src/client/transcript.js');
  const adapter = 'ACP adapter 退出（code=255, signal=null） | stderr: bash: cannot set terminal process group (-1): Inappropriate ioctl for device\nRead from remote host 10.0.0.1: Broken pipe';
  const props = {items: [{type: 'error', key: 'e1', text: adapter}, {type: 'error', key: 'e2', text: 'agent crashed'}], running: false, turns: {},
    preferences: {transcriptView: 'standard'}, t: key => key, labels: {markdown: {}}, openFile: () => '', rootSessionId: 's1'};
  const tree = mount(Transcript, props, newHooks());
  const roots = Array.isArray(tree) ? tree : [tree];
  const transport = roots.flatMap(root => nodes(root, node => node.type?.name === 'AcpTransportError'));
  assert.equal(transport.length, 1, 'the transport error is handed to the compact notice');
  assert.equal(transport[0].props.item.key, 'e1');
  const plain = roots.flatMap(root => nodes(root, node => node.props?.className === 'ra-acp-error'));
  assert.ok(plain.some(node => (node.children || []).includes('agent crashed')), 'an ordinary Agent error keeps its own row');
});

test('the panel\'s words exist in both languages of the plugin', () => {
  for (const language of ['zh', 'en']) for (const key of ['header.showSessionPanel', 'header.hideSessionPanel', 'sessionPanel.title', 'sessionPanel.subagents', 'sessionPanel.background', 'sessionPanel.empty', 'sessionPanel.showMore', 'sessionPanel.showLess', 'sessionPanel.openTranscript', 'sessionPanel.showInConversation']) {
    assert.equal(typeof headerMessages[language][key], 'string', language + ': ' + key);
    assert.ok(headerMessages[language][key].length > 0, language + ': ' + key);
  }
});
