// The background tasks a Session and its sub-agents report: the rows the header's
// background fact lists, the sub-agent card's small background lines, and the
// header's anchored dialog that opens them. Rendered with the hand-written React of
// tests/helpers/client-standins.mjs and the primitives stand-in, as client-*.test.mjs do.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mount, newHooks, page, unmountAll, nodes, text} from './helpers/client-standins.mjs';

page();
const {backgroundTasks, backgroundTaskRows, runningSubagents} = await import('../src/client/conversation-header-model.js');
const {default: zh} = await import('../src/client/zh.js');
const {default: en} = await import('../src/client/en.js');
const {locale, ui} = await import('../src/client/shared.js');
const {ConversationHeader, NativeModeIcon, BackgroundTasksFact, messages: headerMessages} = await import('../src/client/conversation-header.js');
const {ownedDisclosure} = await import('../src/client/disclosure.js');
const cards = await import('../src/client/cards.js');

const interpolate = (template, params) => String(template ?? '').replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match);
const t = (key, params = {}) => interpolate(({...zh, ...headerMessages.zh})[key] ?? key, params);
const tEn = (key, params = {}) => interpolate(({...en, ...headerMessages.en})[key] ?? key, params);
const tHeader = (key, params = {}) => interpolate(headerMessages.zh[key] ?? key, params);
locale.t = t;
test.afterEach(unmountAll);

const stateItem = (sessionId, background, extra = {}) => ({type: 'state', key: 'state-' + sessionId, sessionId, background, ...extra});
const backgroundSubagent = (sessionId, state, extra = {}) => ({type: 'subagent', identity: sessionId, subagent: {sessionId, title: sessionId, state: {state, background: [{type: 'terminal', terminalId: 'own', status: 'running'}]}, ...extra}});
const meta = subagent => mount(cards.AcpSubagentMeta, {subagent, t});
const classNamed = (tree, name) => nodes(tree, node => typeof node.props?.className === 'string' && node.props.className.split(' ').includes(name));
const labelled = (tree, name) => classNamed(tree, name)[0];
const dotState = (tree) => nodes(tree, node => node.type === ui.StateDot)[0]?.props.state;
const renderHeader = (props, context = newHooks()) => ({context, tree: mount(ConversationHeader, {title: 'A remote conversation', sessionId: 's1', ...props}, context),
  render: next => mount(ConversationHeader, {title: 'A remote conversation', sessionId: 's1', ...next}, context)});

test('the header marks Host Runtime and remote conversations with their own mode icon', () => {
  const host = renderHeader({ mode: 'host-runtime' }).tree;
  const hostMode = labelled(host, 'rssh-conversation-mode');
  assert.equal(hostMode.props['aria-label'], 'Host Runtime');
  assert.equal(hostMode.props.title, 'Host Runtime');
  assert.equal(nodes(hostMode, node => node.props?.name === 'sparkle').length, 1, 'Host Runtime uses the runtime icon');
  const remote = renderHeader({ mode: 'remote' }).tree;
  const remoteMode = labelled(remote, 'rssh-conversation-mode');
  assert.equal(remoteMode.props['aria-label'], '远端 SSH');
  assert.equal(remoteMode.props.title, '远端 SSH');
  assert.equal(nodes(remoteMode, node => node.props?.name === 'external-link').length, 1, 'remote SSH uses the remote-link icon');
  assert.equal(labelled(renderHeader({ mode: undefined }).tree, 'rssh-conversation-mode'), undefined, 'a conversation with no mode yet has no icon');
});

test('the native DSH header leading slot carries the local mode icon', () => {
  const tree = mount(NativeModeIcon, {});
  const icon = labelled(tree, 'rssh-conversation-mode');
  assert.equal(icon.props['aria-label'], '本机 DSH');
  assert.equal(icon.props.title, '本机 DSH');
  assert.equal(nodes(icon, node => node.props?.name === 'folder').length, 1);
});

test('the latest state item of the Session and its running background sub-agents make the rows, deduplicated by their reported identifiers', () => {
  const items = [
    {type: 'text', text: 'an answer'},
    stateItem('other', [{type: 'tool_call', toolCallId: 'other', title: 'Other session'}] ),
    stateItem('s1', [
      {type: 'terminal', terminalId: 't1', status: 'running', title: 'make test'},
      {type: 'tool_call', toolCallId: 'c1', status: 'completed', title: 'Build'},
      {type: 'tool_call', toolCallId: 'c2', status: 'queued'},
      {type: 'subagent', sessionId: 'child-1', status: 'running'},
      {type: 'tool_call', toolCallId: 'c1', status: 'failed', title: 'Build again'},
      {type: 'terminal', terminalId: 't1', status: 'done', title: 'again'},
      {type: 'job', status: 'mystery', title: 'Custom job'},
      {type: 'thing'},
      null,
    ]),
    backgroundSubagent('child-1', 'running', {title: 'Explore repo', description: 'Map it'} ),
    backgroundSubagent('child-2', 'running', {title: ''} ),
  ];
  const rows = backgroundTasks(items, 's1', t);
  assert.deepEqual(rows.map(row => row.key), ['terminal:t1', 'tool_call:c1', 'tool_call:c2', 'subagent:child-1', 'job:#6', 'thing:#7', 'subagent:child-2']);
  assert.deepEqual(rows.map(row => [row.type, row.title, row.status, row.dot]), [
    ['terminal', 'make test', '运行中', 'ongoing'],
    ['tool_call', 'Build', '已完成', 'done'],
    ['tool_call', '工具调用', '排队中', 'idle'],
    ['subagent', 'Explore repo', '运行中', 'ongoing'],
    ['job', 'Custom job', 'mystery', 'idle'],
    ['thing', 'thing', '未知状态', 'idle'],
    ['subagent', '子 Agent', '运行中', 'ongoing'],
  ]);
  assert.deepEqual(backgroundTasks(items, 's1', t).map(row => row.key), rows.map(row => row.key), 'the same report gives the same keys');
  // Only the Session's latest state item is read: an older list and another Session's list are not this conversation.
  const latest = backgroundTasks([stateItem('s1', [{type: 'tool_call', toolCallId: 'old', title: 'Old'}]), stateItem('s1', [{type: 'tool_call', toolCallId: 'new', title: 'New'}])], 's1', t);
  assert.deepEqual(latest.map(row => [row.key, row.title]), [['tool_call:new', 'New']]);
  assert.deepEqual(backgroundTasks(null, 's1', t), []);
  assert.deepEqual(backgroundTasks([], 's1', t), []);
  assert.deepEqual(backgroundTasks([stateItem('s1', null)], 's1', t), []);
  assert.deepEqual(backgroundTasks([stateItem('s2', [{type: 'terminal', terminalId: 'x'}])], 's1', t), [], 'another Session\u2019s tasks are not this Session\u2019s');
  // The Host decorates its events with the DSH Session beside the Agent\u2019s own sessionId: that is the identity the header has.
  const remoteState = {type: 'state', key: 'r1', sessionId: 'acp-remote', dshSessionId: 's1', background: [{type: 'terminal', terminalId: 'd1', status: 'running', title: 'Remote'}]};
  const foreignState = {type: 'state', key: 'r2', sessionId: 'acp-other', dshSessionId: 's2', background: [{type: 'terminal', terminalId: 'd2', status: 'running', title: 'Other'}]};
  assert.deepEqual(backgroundTasks([foreignState, remoteState], 's1', t).map(row => row.key), ['terminal:d1']);
  const childState = {type: 'state', key: 'r3', sessionId: 'acp-child', rootSessionId: 'acp-remote', dshSessionId: 's1', background: [{type: 'terminal', terminalId: 'd3', status: 'running', title: 'Child'}]};
  assert.deepEqual(backgroundTasks([remoteState, childState], 's1', t).map(row => row.key), ['terminal:d1'], 'a child Session\u2019s state report is not the Session\u2019s own');
  // Without a translator the keys and type names stay as the plugin\u2019s own keys; nothing is invented.
  assert.deepEqual(backgroundTasks([stateItem('s1', [{type: 'tool_call', toolCallId: 'c9'}])], 's1'),
    [{key: 'tool_call:c9', type: 'tool_call', title: 'acp.backgroundTypeToolCall', status: 'acp.stateUnknown', dot: 'idle'}]);
});

test('a background list is read on its own for a sub-agent card, with the same fallbacks and one row per identifier', () => {
  const rows = backgroundTaskRows([
    {type: 'terminal', terminalId: 't', status: 'failed', title: 'Fail'},
    {type: 'terminal', terminalId: 't', status: 'completed'},
    {type: 'tool_call', toolCallId: 'c', status: 'completed'},
    {},
    null,
  ], t);
  assert.deepEqual(rows.map(row => [row.key, row.type, row.title, row.status, row.dot]), [
    ['terminal:t', 'terminal', 'Fail', '已失败', 'error'],
    ['tool_call:c', 'tool_call', '工具调用', '已完成', 'done'],
    ['background:#3', '', '后台任务', '未知状态', 'idle'],
  ]);
  assert.deepEqual(backgroundTaskRows(null, t), []);
  assert.deepEqual(backgroundTaskRows(undefined, t), []);
  assert.deepEqual(backgroundTaskRows([{type: 'terminal', terminalId: 'x'}]), [{key: 'terminal:x', type: 'terminal', title: 'acp.backgroundTypeTerminal', status: 'acp.stateUnknown', dot: 'idle'}]);
});

test('a background entry named only by id takes its command, cwd and status from the matching transcript events; explicit fields win', () => {
  const tool = (toolCallId, title, status, sessionId = 's1', rawInput) => ({type: 'tool', key: 'tool-' + toolCallId, sessionId, tool: {toolCallId, sessionId, title, status, ...(rawInput ? {rawInput} : {})}});
  const terminal = (terminalId, command, exitStatus, extra = {}) => ({type: 'terminal_event', key: 'term-' + terminalId, sessionId: 's1', terminalId, command, exitStatus, ...extra});
  const items = [
    stateItem('s1', [
      {type: 'terminal', terminalId: 't1'},
      {type: 'terminal', terminalId: 't2', title: 'Explicit title', status: 'completed'},
      {type: 'terminal', terminalId: 't3'},
      {type: 'tool_call', toolCallId: 'c4'},
      {type: 'tool_call', toolCallId: 'c5'},
      {type: 'terminal', terminalId: 't6'},
      {type: 'tool_call', toolCallId: 'c7'},
    ]),
    terminal('t1', 'npm run dev\nsecond line', {exitCode: null, signal: null}, {cwd: '/repo'}),
    tool('t1', 'npm run dev\nsecond line', 'in_progress'),
    terminal('t2', 'npm run build', {exitCode: 0, signal: null}, {cwd: '/repo'}),
    tool('t2', 'ignored title', 'in_progress'),
    terminal('t3', 'false', {exitCode: 2, signal: null}, {cwd: '/repo'}),
    tool('t3', 'false', 'in_progress'),
    tool('c4', 'Build app', 'failed'),
    tool('c5', 'child command', 'running', 'child'),
    terminal('t6', 'sleep 10', {exitCode: null, signal: 'SIGTERM'}),
    tool('c7', '', '', 's1', {command: 'make test', cwd: '/raw'}),
  ];
  const rows = backgroundTasks(items, 's1', t);
  assert.deepEqual(rows.map(row => [row.key, row.title, row.status, row.dot, row.detail || '', row.cwd || '']), [
    ['terminal:t1', 'npm run dev', '运行中', 'ongoing', 'npm run dev\nsecond line', '/repo'],
    ['terminal:t2', 'Explicit title', '已完成', 'done', 'npm run build', '/repo'],
    ['terminal:t3', 'false', '已失败', 'error', '', '/repo'],
    ['tool_call:c4', 'Build app', '已失败', 'error', '', ''],
    ['tool_call:c5', '工具调用', '未知状态', 'idle', '', ''],
    ['terminal:t6', 'sleep 10', '已停止', 'idle', '', ''],
    ['tool_call:c7', 'make test', '未知状态', 'idle', '', '/raw'],
  ]);
  // The same evidence enriches the header dialog without inventing a status it never reported.
  const tree = mount(BackgroundTasksFact, {rows: rows.slice(0, 2), label: '2 个后台任务', title: 'Tasks', t});
  const list = labelled(tree, 'rssh-header-background-list');
  const itemsInDialog = classNamed(list, 'rssh-header-background-row');
  assert.deepEqual(itemsInDialog.map(item => item.props.title), ['npm run dev\nsecond line\n工作目录: /repo', 'npm run build\n工作目录: /repo']);
  assert.equal(text(labelled(itemsInDialog[0], 'rssh-header-background-row-title')), 'npm run dev');
  assert.equal(text(labelled(itemsInDialog[0], 'rssh-header-background-row-status')), '运行中');
});
test('a tool row that already carries its folded terminal supplies the same background evidence', () => {
  const toolRow = (toolCallId, title, terminal) => ({
    type: 'tool', key: 'tool-' + toolCallId, sessionId: 's1',
    tool: {toolCallId, sessionId: 's1', title, status: 'completed', terminals: [terminal]},
  });
  const items = [
    stateItem('s1', [
      {type: 'terminal', terminalId: 't1'},
      {type: 'tool_call', toolCallId: 'c2'},
    ]),
    toolRow('t1', 'ignored title', {type: 'terminal', terminalId: 't1', command: 'npm run dev\nsecond line', cwd: '/repo', exitStatus: {exitCode: 2, signal: null}}),
    // The background entry names only the tool call; its terminal block has a different id.
    toolRow('c2', '', {type: 'terminal', terminalId: 'term-2', command: 'sleep 10', cwd: '/tmp', exitStatus: {exitCode: 0, signal: null}}),
  ];
  const rows = backgroundTasks(items, 's1', t);
  assert.deepEqual(rows.map(row => [row.key, row.title, row.status, row.dot, row.detail || '', row.cwd || '']), [
    ['terminal:t1', 'npm run dev', '已失败', 'error', 'npm run dev\nsecond line', '/repo'],
    ['tool_call:c2', 'sleep 10', '已完成', 'done', '', '/tmp'],
  ]);
});

test('a reported status chooses the app\u2019s StateDot mark and its words; a status the plugin has no word for is kept as reported', () => {
  const statuses = ['running', 'in_progress', 'working', 'started', 'starting', 'stopping', 'pending', 'waiting', 'requires_action', 'requires-action', 'queued',
    'completed', 'done', 'finished', 'succeeded', 'success', 'failed', 'error', 'killed', 'cancelled', 'canceled', 'stopped', 'aborted', 'odd', ''];
  const rows = backgroundTaskRows(statuses.map((status, index) => ({type: 'tool_call', toolCallId: 'c' + index, status})), t);
  const expected = ['ongoing', 'ongoing', 'ongoing', 'ongoing', 'ongoing', 'ongoing', 'warning', 'warning', 'warning', 'warning', 'idle',
    'done', 'done', 'done', 'done', 'done', 'error', 'error', 'idle', 'idle', 'idle', 'idle', 'idle', 'idle', 'idle'];
  assert.deepEqual(rows.map(row => row.dot), expected);
  assert.deepEqual(rows.map(row => row.status), ['运行中', '运行中', '运行中', '运行中', '运行中', '正在停止', '等待中', '等待中', '等待中', '等待中', '排队中',
    '已完成', '已完成', '已完成', '已完成', '已完成', '已失败', '已失败', '已取消', '已取消', '已取消', '已停止', '已停止', 'odd', '未知状态']);
  assert.equal(rows.at(-1).status, '未知状态');
  const english = backgroundTaskRows([{type: 'terminal', terminalId: 't', status: 'running'}], tEn);
  assert.deepEqual([english[0].title, english[0].status], ['Terminal', 'Running']);
  // The header model carries its own copy of these words, so a translator bound to the header table alone reads them too.
  const headerOnly = backgroundTaskRows([{type: 'tool_call', toolCallId: 'c', status: 'completed'}], tHeader);
  assert.deepEqual([headerOnly[0].title, headerOnly[0].status], ['工具调用', '已完成']);
  for (const key of Object.keys(headerMessages.zh).filter(name => name.startsWith('acp.background') || name === 'acp.stateUnknown')) assert.equal(headerMessages.zh[key], zh[key], key);
  for (const key of Object.keys(headerMessages.en).filter(name => name.startsWith('acp.background') || name === 'acp.stateUnknown')) assert.equal(headerMessages.en[key], en[key], key);
});

test('a sub-agent whose state reports background work counts as a background sub-agent, and the existing background flag still does too', () => {
  const withWork = {type: 'subagent', identity: 'a', subagent: {sessionId: 'a', title: 'A', state: {state: 'running', background: [{type: 'tool_call', toolCallId: 'c'}]}}};
  const withoutWork = {type: 'subagent', identity: 'b', subagent: {sessionId: 'b', title: 'B', state: {state: 'running', background: []}}};
  const noList = {type: 'subagent', identity: 'c', subagent: {sessionId: 'c', title: 'C', state: {state: 'running'}}};
  const flagged = {type: 'subagent', identity: 'd', subagent: {title: 'D', state: 'running', background: true}};
  const result = runningSubagents([withWork, withoutWork, noList, flagged]);
  assert.deepEqual(result.subagents.map(item => item.identity), ['b', 'c']);
  assert.deepEqual(result.background.map(item => item.identity), ['a', 'd']);
  assert.deepEqual(runningSubagents([{type: 'subagent', identity: 'e', subagent: {state: 'completed', background: [{type: 'terminal', terminalId: 't'}]}}]).background, [], 'a finished sub-agent is not running in the background');
});

test('a sub-agent card labels its reported background work and lists each task in small secondary rows, keeping the existing background label', () => {
  const subagent = {title: 'Explore', description: 'Map the repository', background: true, outputFile: '/tmp/explore.md',
    state: {state: 'running', background: [
      {type: 'tool_call', toolCallId: 'c1', title: 'Build', status: 'running'},
      {type: 'terminal', terminalId: 't1', status: 'completed'},
      {type: 'tool_call', toolCallId: 'c1', title: 'duplicate', status: 'failed'},
    ]}};
  const tree = meta(subagent);
  assert.equal(text(labelled(tree, 'rssh-flow-source')), '后台 · 2');
  const list = labelled(tree, 'rssh-flow-background-tasks');
  const rows = classNamed(list, 'rssh-flow-background-task');
  assert.deepEqual(rows.map(row => row.props.key), ['tool_call:c1', 'terminal:t1']);
  assert.deepEqual(rows.map(dotState), ['ongoing', 'done']);
  assert.deepEqual(rows.map(row => text(labelled(row, 'rssh-flow-background-task-title'))), ['Build', '终端']);
  assert.deepEqual(rows.map(row => text(labelled(row, 'rssh-flow-background-task-status'))), ['运行中', '已完成']);
  assert.equal(text(labelled(tree, 'rssh-flow-agent-meta').children[0]), 'Map the repository');
  assert.ok(labelled(tree, 'rssh-flow-source'), 'the existing background label is still drawn');
  // The existing flag alone keeps exactly its old label and adds no list.
  const flagged = meta({background: true});
  assert.equal(text(labelled(flagged, 'rssh-flow-source')), '后台');
  assert.equal(labelled(flagged, 'rssh-flow-background-tasks'), undefined);
  // A reported list without the old flag gets the label too, with its count; an empty list or no state gets neither.
  const reported = meta({state: {state: 'running', background: [{type: 'terminal', terminalId: 't', status: 'failed'}]}});
  assert.equal(text(labelled(reported, 'rssh-flow-source')), '后台 · 1');
  const failed = classNamed(reported, 'rssh-flow-background-task')[0];
  assert.equal(dotState(failed), 'error');
  assert.equal(text(labelled(failed, 'rssh-flow-background-task-status')), '已失败');
  assert.equal(labelled(meta({title: 'Plain'}), 'rssh-flow-source'), undefined);
  assert.equal(labelled(meta({state: {state: 'running', background: []}}), 'rssh-flow-source'), undefined);
  assert.equal(labelled(meta({state: 'running'}), 'rssh-flow-background-tasks'), undefined);
});

test('the sub-agent card carries the meta rows its state reports when its body is drawn', () => {
  const subagent = {title: 'Explore', state: {state: 'running', background: [{type: 'terminal', terminalId: 't1', title: 'Watch', status: 'running'}]}};
  const item = {type: 'subagent', key: 'sa', sessionId: 's', subagent};
  const card = mount(cards.AcpSubagentCard, {item, subagent, t, labels: {markdown: {}}});
  const disclosure = nodes(card, node => node.type === ownedDisclosure)[0];
  assert.ok(disclosure, 'the card is a disclosure');
  const body = disclosure.props.children();
  const metaElement = nodes(body, node => node.type === cards.AcpSubagentMeta)[0];
  assert.ok(metaElement, 'the body includes the sub-agent meta');
  const rendered = mount(metaElement.type, metaElement.props);
  assert.equal(text(labelled(rendered, 'rssh-flow-source')), '后台 · 1');
  assert.equal(text(labelled(rendered, 'rssh-flow-background-task-title')), 'Watch');
  assert.equal(dotState(rendered), 'ongoing');
});

test('the header\u2019s background fact is a button with the reported rows, and stays a read-only count without them or absent with no report', () => {
  const details = stateItem('s1', [
    {type: 'terminal', terminalId: 't1', status: 'running', title: 'make test'},
    {type: 'tool_call', toolCallId: 'c1', status: 'completed', title: 'Build'},
  ]);
  const withDetails = renderHeader({statusEntry: {sessionId: 's1', status: 'running', background: 2}, snapshot: {items: [details]}, updatedAt: Date.now()}).tree;
  const fact = nodes(withDetails, node => node.type === BackgroundTasksFact)[0];
  assert.ok(fact, 'details are drawn as the interactive fact');
  assert.equal(fact.props.label, '2 个后台任务');
  assert.equal(fact.props.title, '2 个后台任务');
  assert.deepEqual(fact.props.rows.map(row => [row.key, row.title, row.status, row.dot]), [
    ['terminal:t1', 'make test', '运行中', 'ongoing'],
    ['tool_call:c1', 'Build', '已完成', 'done'],
  ]);
  assert.equal(nodes(withDetails, node => node.props?.item === 'background').length, 0, 'the count-only fact is not drawn beside the button');
  // The Host reported only a count: the header keeps the read-only fact, and nothing clickable is drawn.
  const countOnly = renderHeader({statusEntry: {sessionId: 's1', status: 'running', background: 2}, snapshot: {items: [stateItem('s1', [])]}, updatedAt: Date.now()}).tree;
  assert.equal(nodes(countOnly, node => node.type === BackgroundTasksFact).length, 0);
  assert.equal(nodes(countOnly, node => node.type === ui.Menu).length, 0);
  const countFact = nodes(countOnly, node => node.props?.item === 'background')[0];
  assert.equal(text(countFact), '2 个后台任务');
  assert.equal(countFact.props.title, '2 个后台任务');
  // A background sub-agent the transcript reports running gives the details even when the status count is absent.
  const subagent = backgroundSubagent('child', 'running', {title: 'Explore'});
  const subOnly = renderHeader({statusEntry: null, snapshot: {items: [subagent]}, updatedAt: Date.now()}).tree;
  const subFact = nodes(subOnly, node => node.type === BackgroundTasksFact)[0];
  assert.equal(subFact.props.label, '1 个后台任务');
  assert.deepEqual(subFact.props.rows.map(row => [row.key, row.title, row.status]), [['subagent:child', 'Explore', '运行中']]);
  // When a count and details differ, the count keeps the Host\u2019s number while the panel lists what was reported.
  const mixed = renderHeader({statusEntry: {sessionId: 's1', status: 'running', background: 3}, snapshot: {items: [stateItem('s1', [{type: 'terminal', terminalId: 't', title: 'One', status: 'running'}])]}, updatedAt: Date.now()}).tree;
  const mixedFact = nodes(mixed, node => node.type === BackgroundTasksFact)[0];
  assert.equal(mixedFact.props.label, '3 个后台任务');
  assert.equal(mixedFact.props.rows.length, 1);
  // Nothing reported: no fact at all, and no panel.
  const none = renderHeader({statusEntry: null, snapshot: null, updatedAt: 0}).tree;
  assert.equal(nodes(none, node => node.props?.item === 'background').length, 0);
  assert.equal(nodes(none, node => node.type === BackgroundTasksFact).length, 0);
});

test('the background fact opens the app\u2019s anchored dialog with the rows, and closes on Escape, an outside close (onClose) or its button again', () => {
  const rows = backgroundTasks([stateItem('s1', [
    {type: 'tool_call', toolCallId: 'c1', title: 'Build', status: 'running'},
    {type: 'terminal', terminalId: 't1', title: 'make test', status: 'completed'},
  ])], 's1', t);
  const props = {rows, label: '2 个后台任务', title: 'Explore', t};
  const context = newHooks();
  let menu = mount(BackgroundTasksFact, props, context);
  assert.equal(menu.type, ui.Menu);
  assert.equal(menu.props.open, false);
  assert.equal(menu.props.role, 'dialog');
  assert.equal(menu.props.autoFocus, false);
  assert.equal(menu.props.align, 'end');
  assert.equal(menu.props['aria-label'], props.label);
  assert.match(menu.props.className, /rssh-header-background-panel/);
  const trigger = menu.props.anchor;
  assert.equal(trigger.type, 'button');
  assert.equal(trigger.props.type, 'button');
  assert.equal(trigger.props['data-item'], 'background');
  assert.match(trigger.props.className, /rssh-header-fact/);
  assert.equal(trigger.props['aria-label'], props.label);
  assert.equal(trigger.props.title, props.title);
  const card = labelled(menu, 'rssh-header-background-card');
  assert.equal(text(labelled(card, 'rssh-header-background-title')), '后台任务');
  const list = labelled(card, 'rssh-header-background-list');
  const items = classNamed(list, 'rssh-header-background-row');
  assert.deepEqual(items.map(item => item.props.key), ['tool_call:c1', 'terminal:t1']);
  assert.deepEqual(items.map(item => item.props['data-type']), ['tool_call', 'terminal']);
  assert.deepEqual(items.map(dotState), ['ongoing', 'done']);
  assert.deepEqual(items.map(item => text(labelled(item, 'rssh-header-background-row-title'))), ['Build', 'make test']);
  assert.deepEqual(items.map(item => text(labelled(item, 'rssh-header-background-row-status'))), ['运行中', '已完成']);
  // Pressing the button opens the dialog.
  trigger.props.onClick();
  menu = mount(BackgroundTasksFact, props, context);
  assert.equal(menu.props.open, true);
  // Escape on the button closes it; another key leaves it open, and while closed no key is taken over.
  let prevented = 0, stopped = 0;
  menu.props.anchor.props.onKeyDown({key: 'Tab', preventDefault() { prevented += 1; }, stopPropagation() { stopped += 1; }});
  assert.deepEqual([prevented, stopped], [0, 0]);
  menu = mount(BackgroundTasksFact, props, context);
  assert.equal(menu.props.open, true);
  menu.props.anchor.props.onKeyDown({key: 'Escape', preventDefault() { prevented += 1; }, stopPropagation() { stopped += 1; }});
  assert.deepEqual([prevented, stopped], [1, 1]);
  menu = mount(BackgroundTasksFact, props, context);
  assert.equal(menu.props.open, false);
  menu.props.anchor.props.onKeyDown({key: 'Escape', preventDefault() { prevented += 1; }, stopPropagation() { stopped += 1; }});
  assert.deepEqual([prevented, stopped], [1, 1], 'a closed dialog takes no key');
  // ui.Menu calls onClose for an outside click and for Escape while the panel has focus.
  menu.props.anchor.props.onClick();
  menu = mount(BackgroundTasksFact, props, context);
  assert.equal(menu.props.open, true);
  assert.equal(typeof menu.props.onClose, 'function');
  menu.props.onClose();
  menu = mount(BackgroundTasksFact, props, context);
  assert.equal(menu.props.open, false);
  // A second press of the button closes it again.
  menu.props.anchor.props.onClick();
  menu = mount(BackgroundTasksFact, props, context);
  assert.equal(menu.props.open, true);
  menu.props.anchor.props.onClick();
  menu = mount(BackgroundTasksFact, props, context);
  assert.equal(menu.props.open, false);
});

test('the background panel and the sub-agent rows are styled with the header and existing theme variables', () => {
  const css = readFileSync(new URL('../src/client/styles.css', import.meta.url), 'utf8');
  for (const selector of ['.rssh-header-background-trigger', '.rssh-native-menu.rssh-header-background-panel', '.rssh-header-background-row', '.rssh-flow-background-tasks', '.rssh-flow-background-task']) {
    assert.ok(css.includes(selector), selector);
  }
  assert.match(css, /\.rssh-header-background-trigger \{[^}]*cursor: pointer;/);
  assert.match(css, /\.rssh-native-menu\.rssh-header-background-panel \{[^}]*width: min\(320px, calc\(100vw - 24px\)\);/);
  for (const locale of [zh, en]) for (const key of ['acp.subagentBackground', 'acp.backgroundTitle', 'acp.backgroundTypeSubagent', 'acp.backgroundTypeToolCall',
    'acp.backgroundTypeTerminal', 'acp.backgroundWorkingDirectory', 'acp.backgroundStatusRunning', 'acp.backgroundStatusStopping', 'acp.backgroundStatusWaiting', 'acp.backgroundStatusQueued',
    'acp.backgroundStatusCompleted', 'acp.backgroundStatusFailed', 'acp.backgroundStatusCancelled', 'acp.backgroundStatusStopped']) assert.equal(typeof locale[key], 'string', key);
});
