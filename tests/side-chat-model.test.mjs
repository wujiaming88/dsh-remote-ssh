import test from 'node:test';
import assert from 'node:assert/strict';
import { createSideChatBridge, followsTail, sideChatFailureText, agentFailureReasonOf, createStartChoice, startConfiguration, sideChatStarters } from '../src/client/side-chat-model.js';
import { sideChatInherits } from '../lib/side-chats.js';
import { composerConfiguration } from '../src/client/native-composer-model.js';
import { SIDE_BY_SIDE_COLUMN, surfaceOptions, openSurface, toggleFiles } from '../src/client/sidebar-placement.js';
import { readFileSync } from 'node:fs';
import { runInThisContext } from 'node:vm';

// The seats are built by the module of the model select, which is executed here with its components stood in,
// as the other tests of the interface do: what is checked is what it builds and sends, not how it is drawn.
const seatsUrl = new URL('../src/client/acp-model-select.js', import.meta.url);
const h = (type, props, ...children) => ({ type, props: { ...props, ...(children.length ? { children: children.length === 1 ? children[0] : children } : {}) } });
Object.assign(globalThis, { h, NativeIcon: 'NativeIcon', ui: { Button: 'Button', Menu: 'Menu', IconChevronDownOutlineRegular: 'ChevronDown' }, Select: 'Select', PermissionIcon: 'PermissionIcon' });
const seatsSource = readFileSync(seatsUrl, 'utf8').replace(/^import .*$/gm, row => ' '.repeat(row.length)).replace(/^export /gm, '       ') + '\n({ AcpModelSelect, composerSeats, AcpAdvancedConfig });';
const { AcpModelSelect, composerSeats, AcpAdvancedConfig } = runInThisContext(seatsSource, { filename: seatsUrl.href });

const t = key => ({ 'side.failed.unstarted': '主对话还没有开始。', 'side.failed.unsupported': '不支持。', 'side.failed.notRemote': '没有远程对话。' }[key] || key);

test('text offered by a selection toolbar waits for the side chat panel of that conversation, and is taken once', () => {
  const bridge = createSideChatBridge(), heard = [];
  const stop = bridge.subscribe(key => heard.push(key));
  assert.deepEqual(bridge.take('A'), [], 'nothing was offered yet');
  assert.equal(bridge.offer('A', 'first line'), true);
  assert.equal(bridge.offer('A', 'second line'), true);
  assert.equal(bridge.offer('B', 'another conversation'), true, 'each conversation has its own');
  assert.equal(bridge.offer('', 'text'), false, 'text of no conversation is not kept');
  assert.equal(bridge.offer('A', '   '), false, 'nothing is not text');
  assert.deepEqual(heard, ['A', 'A', 'B'], 'a panel that is already open hears each offer');
  assert.deepEqual(bridge.take('A'), ['first line', 'second line']);
  assert.deepEqual(bridge.take('A'), [], 'what was taken is not offered again');
  assert.deepEqual(bridge.take('B'), ['another conversation']);
  stop(); bridge.offer('A', 'after the panel closed'); assert.deepEqual(heard, ['A', 'A', 'B'], 'a closed panel is not told');
  assert.deepEqual(bridge.take('A'), ['after the panel closed'], 'but the text waits for it');
});

test('why a side chat could not be opened is said in words of the interface, and what is not known keeps what the Host said', () => {
  assert.equal(sideChatFailureText('side_chat_unstarted', t), '主对话还没有开始。');
  assert.equal(sideChatFailureText('fork_unsupported', t), '不支持。');
  assert.equal(sideChatFailureText('binding_mismatch', t), '没有远程对话。');
  assert.equal(sideChatFailureText('remote_transport_error', t, 'ssh: connect to host failed'), 'ssh: connect to host failed');
  assert.equal(sideChatFailureText(undefined, t), 'side.failed.other', 'with nothing to go on, the general words are used');
  // What the Agent said of a failure besides its message, as the failure reaches the page.
  assert.equal(agentFailureReasonOf({ code: '-32603', message: 'Internal error', reason: 'session_busy' }), 'session_busy', "the Agent's own report when the Host passes it");
  assert.equal(agentFailureReasonOf({ code: '-32603', message: 'Internal error · session_busy' }), 'session_busy', "or the part the Host wrote beside the Agent's message");
  assert.equal(agentFailureReasonOf({ code: '-32603', message: 'Internal error · session_busy | adapter stderr: Traceback…' }), 'session_busy', 'which ends where what the adapter printed begins');
  assert.equal(agentFailureReasonOf({ code: '-32603', message: 'Internal error' }), '', 'nothing, when the Agent said nothing more');
  assert.equal(agentFailureReasonOf({ code: 'fork_failed', message: 'Adapter does not advertise session fork' }), '');
  // As the page's own request function gives a failed answer: the message under `error`, as a string.
  assert.equal(agentFailureReasonOf({ ok: false, code: '-32603', error: 'Internal error · session_busy' }), 'session_busy');
  assert.equal(agentFailureReasonOf({ ok: false, code: '-32603', error: 'Internal error', reason: 'session_busy' }), 'session_busy');
  for (const nothing of [undefined, null, {}, { reason: '   ' }]) assert.equal(agentFailureReasonOf(nothing), '');
  // The side conversation that cannot be opened while its conversation is answering: said by the Agent's report, in either language, and by nothing else.
  const say = (key, params) => ({ 'side.failed.busy': 'Hermes 正在回答，这一轮结束后才能打开侧边对话。', 'side.failed.unsupported': '不支持。' }[key] ?? key);
  assert.equal(sideChatFailureText('-32603', say, 'Internal error · session_busy', { code: '-32603', message: 'Internal error · session_busy' }), 'Hermes 正在回答，这一轮结束后才能打开侧边对话。');
  assert.equal(sideChatFailureText('-32603', say, 'Internal error · session_busy', { reason: 'session_busy', message: 'Internal error' }), 'Hermes 正在回答，这一轮结束后才能打开侧边对话。');
  assert.equal(sideChatFailureText('-32603', say, 'Internal error', { code: '-32603', message: 'Internal error' }), 'Internal error', 'another failure keeps what the Host said');
  assert.equal(sideChatFailureText('-32603', say, 'Internal error · adapter_stopped', { message: 'Internal error · adapter_stopped' }), 'Internal error · adapter_stopped');
  assert.equal(sideChatFailureText('-32603', say, 'Internal error · session_busy', { ok: false, code: '-32603', error: 'Internal error · session_busy' }), 'Hermes 正在回答，这一轮结束后才能打开侧边对话。');
});

test('a transcript stays with its newest content only while its reader is at the end', () => {
  const viewport = { scrollHeight: 1000, scrollTop: 920, clientHeight: 80 };
  assert.equal(followsTail(viewport), true, 'at the end');
  viewport.scrollTop = 600;
  assert.equal(followsTail(viewport), false, 'the reader scrolled up to read');
  viewport.scrollTop = 912;
  assert.equal(followsTail(viewport), true, 'within a line of the end still counts as the end');
  assert.equal(followsTail(null), true, 'with nothing to scroll, the newest content is what is shown');
});

test('the seats of a composer are built from what an Agent reports: a mode and a model where there are any, nothing where there are none, and a change goes to that conversation', () => {
  const t = key => key;
  const sent = [];
  const action = (method, payload) => sent.push([method, payload]);
  const codex = { modes: { currentModeId: 'workspace-write', availableModes: ['read-only', 'workspace-write'].map(id => ({ id, name: id })) },
    models: { configId: 'model', currentValue: 'glm-5-4-261123', options: [{ value: 'glm-5-4-261123', name: 'glm-5-4-261123' }, { value: 'kimi-k3-1-pro', name: 'kimi-k3-1-pro' }] } };
  const full = composerSeats(composerConfiguration(codex, t), action);
  assert.equal(full.modes.type, 'Select', 'the permission mode has a seat');
  assert.equal(full.modes.props.value, 'workspace-write', 'showing the mode the Agent reports');
  assert.deepEqual(full.modes.props.options.map(option => option.id), ['read-only', 'workspace-write']);
  assert.equal(full.controls.length, 1, 'the model has a seat');
  assert.equal(full.controls[0].type, AcpModelSelect, 'the model is chosen with the model select, as in the main conversation');
  assert.equal(full.controls[0].props.value, 'glm-5-4-261123');
  full.modes.props.onChange('read-only'); full.controls[0].props.onChange('model', 'kimi-k3-1-pro');
  assert.deepEqual(sent, [['acpSetMode', { modeId: 'read-only' }], ['acpSetConfig', { configId: 'model', value: 'kimi-k3-1-pro' }]]);

  // Pi reports no permission modes, and a conversation that was not started reports nothing: no seat is made up for either.
  const pi = composerSeats(composerConfiguration({ models: codex.models }, t), action);
  assert.equal(pi.modes, null, 'an Agent without permission modes shows no mode');
  assert.equal(pi.controls.length, 1);
  const empty = composerSeats(composerConfiguration(undefined, t), action);
  assert.equal(empty.modes, null); assert.deepEqual(empty.controls, []);
  const extra = composerSeats(composerConfiguration({ configOptions: [
    { id: 'ultracode', name: 'Ultracode', category: 'model_config', type: 'boolean', currentValue: true, description: 'Dynamic workflows on every task, at any effort level' },
    { id: 'collaboration_mode', name: 'Collaboration mode', category: 'collaboration_mode', type: 'select', currentValue: 'default', description: 'How Codex collaborates for subsequent turns',
      options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan', description: 'Plan before making changes' }] }
  ] }, t), action);
  assert.equal(extra.controls.length, 0, 'uncommon options do not occupy the always-visible row');
  assert.equal(extra.advanced.type, AcpAdvancedConfig, 'one compact settings button owns them');
  assert.deepEqual(extra.advanced.props.options.map(option => option.configId), ['ultracode', 'collaboration_mode']);
  assert.equal(extra.advanced.props.options[0].note, 'Dynamic workflows on every task, at any effort level');

  // Locked while a message is on its way: the seats are there, and cannot be changed.
  const locked = composerSeats(composerConfiguration(codex, t, true), action);
  assert.equal(locked.modes.props.disabled, true); assert.equal(locked.controls[0].props.disabled, true);
});

test('a conversation\'s side chat and its files open beside each other when the sidebar has room for two columns, and one at a time otherwise', () => {
  // Only an element with boxes is on screen; one kept mounted but hidden has none.
  const onScreen = { getClientRects: () => [{}] }, offScreen = { getClientRects: () => [] };
  assert.equal(SIDE_BY_SIDE_COLUMN, 360);
  // Exactly room: two columns of the narrowest width that is still worth reading.
  assert.deepEqual(surfaceOptions({ sidebar: { clientWidth: 720 }, showing: onScreen }), { preferNewPane: true });
  // One pixel short of room, or nothing showing to be beside: the app shows one at a time.
  assert.deepEqual(surfaceOptions({ sidebar: { clientWidth: 719 }, showing: onScreen }), {});
  assert.deepEqual(surfaceOptions({ sidebar: { clientWidth: 2000 }, showing: offScreen }), {});
  assert.deepEqual(surfaceOptions({ sidebar: { clientWidth: 2000 }, showing: null }), {});
  // A folded sidebar has no root to measure: nothing is beside anything.
  assert.deepEqual(surfaceOptions({ sidebar: null, showing: onScreen }), {});
  // The column is a parameter: with a wider one asked for, more sidebar is needed.
  assert.deepEqual(surfaceOptions({ sidebar: { clientWidth: 1000 }, showing: onScreen, column: 480 }), { preferNewPane: true });
  assert.deepEqual(surfaceOptions({ sidebar: { clientWidth: 900 }, showing: onScreen, column: 480 }), {});

  // What reaches the app: the options, with the tab's own parameters kept.
  const opened = [];
  const sidebarRight = { openTab: (kind, options) => opened.push([kind, options]) };
  openSurface(sidebarRight, 'remote-files', { sidebar: { clientWidth: 1200 }, beside: onScreen, params: { path: 'a/b.md' } });
  openSurface(sidebarRight, 'remote-side-chat', { sidebar: { clientWidth: 500 }, beside: onScreen });
  assert.deepEqual(opened, [['remote-files', { params: { path: 'a/b.md' }, preferNewPane: true }], ['remote-side-chat', {}]]);
});

test('the folder button shows the files — beside a side chat when there is room — and folds the sidebar only when the files are all it shows', () => {
  const calls = [];
  const state = { expanded: false };
  const sidebarRight = { isExpanded: () => state.expanded, toggleExpanded: () => calls.push(['toggle']), openTab: (kind, options) => calls.push(['open', kind, options]) };
  const onScreen = { getClientRects: () => [{}] }, offScreen = { getClientRects: () => [] };
  const sidebar = { clientWidth: 1200 };
  // Folded: the files are opened.
  state.expanded = false;
  toggleFiles(sidebarRight, { files: offScreen, sidebar, beside: offScreen });
  assert.deepEqual(calls.pop(), ['open', 'remote-files', {}]);
  // Open with a side chat showing and room: the files open beside it, and the sidebar stays.
  state.expanded = true;
  toggleFiles(sidebarRight, { files: offScreen, sidebar, beside: onScreen });
  assert.deepEqual(calls.pop(), ['open', 'remote-files', { preferNewPane: true }]);
  // Open with a side chat showing and no room: the files take its place (the side chat then ends, as any hidden one does).
  toggleFiles(sidebarRight, { files: offScreen, sidebar: { clientWidth: 600 }, beside: onScreen });
  assert.deepEqual(calls.pop(), ['open', 'remote-files', {}]);
  // Open, the files all it shows: the button folds the sidebar, as the app's own button does.
  toggleFiles(sidebarRight, { files: onScreen, sidebar, beside: offScreen });
  assert.deepEqual(calls.pop(), ['toggle']);
  // Open, the files beside a side chat: the sidebar stays. Folding it would take the side chat off the screen,
  // and a side chat that leaves the screen has ended; the files are removed by closing their tab.
  toggleFiles(sidebarRight, { files: onScreen, sidebar, beside: onScreen });
  assert.deepEqual(calls, []);
  toggleFiles(sidebarRight, { files: onScreen, sidebar: { clientWidth: 600 }, beside: onScreen });
  assert.deepEqual(calls, [], 'the same when the sidebar is too narrow for two columns, if both are showing somehow');
});

test('before a side chat has an Agent, its composer shows what the first message will be sent with: what the side chat starts with, and a choice made in place of it', async () => {
  const reported = { models: { configId: 'model', currentValue: 'm1', options: [{ value: 'm1', name: 'One' }, { value: 'm2', name: 'Two' }] }, mode: 'plan',
    modes: { currentModeId: 'plan', availableModes: [{ id: 'plan', name: 'Plan' }, { id: 'default', name: 'Ask' }] }, sessionId: 'x',
    configOptions: [{ id: 'ultracode', name: 'Ultracode', category: 'model_config', type: 'boolean', currentValue: true },
      { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'm1', options: [{ value: 'm1', name: 'One' }] }] };
  // Only what an Agent reported is passed on; anything else it holds is not, and a part it did not report is null.
  assert.deepEqual(sideChatInherits(reported), { models: reported.models, reasoning: null, modes: reported.modes, configOptions: [reported.configOptions[0]] });
  assert.equal(sideChatInherits(null), null);
  assert.deepEqual(sideChatInherits({ modes: { currentModeId: 'x', availableModes: [] } }), { models: null, reasoning: null, modes: null });
  const inherited = sideChatInherits(reported);
  // Nothing chosen: the main conversation's current mode and model read as selected.
  const none = composerConfiguration(startConfiguration(inherited, {}), t);
  assert.deepEqual(none.permission, { label: 'acp.mode', value: 'plan', disabled: false, options: [{ id: 'plan', label: 'Plan' }, { id: 'default', label: 'Ask' }] });
  assert.equal(none.modelSelection.value, 'm1');
  // A choice made before the start reads as selected in its place; the lists are as they were.
  const chosen = composerConfiguration(startConfiguration(inherited, { mode: 'default', model: 'm2' }), t);
  assert.equal(chosen.permission.value, 'default');
  assert.equal(chosen.modelSelection.value, 'm2');
  assert.deepEqual(chosen.permission.options, none.permission.options);
  assert.equal(startConfiguration(null, { mode: 'default' }), null, 'with nothing reported to start with, nothing is shown');
  const withExtra = composerConfiguration(startConfiguration(inherited, { ultracode: false }), t);
  assert.deepEqual(withExtra.selectors.map(value => ({ configId: value.configId, boolean: value.boolean, value: value.value })), [{ configId: 'ultracode', boolean: true, value: 'false' }]);
  const choice = createStartChoice();
  choice.choose('acpSetConfig', { configId: 'ultracode', value: false });
  const sent = [];
  await choice.apply(async (method, payload) => { sent.push([method, payload]); });
  assert.deepEqual(sent, [['acpSetConfig', { configId: 'ultracode', value: false }]]);
});

test('a choice made before the side chat starts is kept, shown, applied the moment the side chat runs — the mode first — and then forgotten', async () => {
  const start = createStartChoice(), heard = [];
  const stop = start.subscribe(() => heard.push(1));
  assert.deepEqual(start.get(), {});
  start.choose('acpSetConfig', { configId: 'model', value: 'm2' });
  start.choose('acpSetMode', { modeId: 'default' });
  start.choose('acpSetConfig', { configId: 'reasoning', value: 'high' });
  assert.deepEqual(start.get(), { model: 'm2', mode: 'default', reasoning: 'high' });
  assert.deepEqual(heard, [1, 1, 1], 'the composer is told each time, to show the choice');
  const sent = [];
  await start.apply(async (method, payload) => { sent.push([method, payload]); });
  assert.deepEqual(sent, [['acpSetMode', { modeId: 'default' }], ['acpSetConfig', { configId: 'model', value: 'm2' }], ['acpSetConfig', { configId: 'reasoning', value: 'high' }]],
    'the mode first, so that the rest is set in an Agent already in the mode it is to answer in');
  start.clear();
  assert.deepEqual(start.get(), {}); assert.deepEqual(heard, [1, 1, 1, 1], 'the composer is told that the choice is gone');
  // With nothing chosen, nothing is asked of the Agent.
  sent.length = 0; await start.apply(async (...args) => { sent.push(args); });
  assert.deepEqual(sent, []);
  stop(); start.choose('acpSetMode', { modeId: 'default' });
  assert.deepEqual(heard, [1, 1, 1, 1], 'a composer that stopped listening is not told');
});

test('the questions offered in place of an empty conversation are about the main conversation, or about text offered to the side chat', () => {
  const t = key => key.replace('side.suggest.', '');
  assert.deepEqual(sideChatStarters(t, false).map(question => question.text), ['progress', 'why', 'risks']);
  assert.deepEqual(sideChatStarters(t, true).map(question => question.text), ['meaning', 'problem', 'relate']);
  assert.deepEqual(sideChatStarters(t, false).map(question => question.key), ['progress', 'why', 'risks'], 'each has a key of its own, to be drawn by');
});

test('a side chat ends when its tab is closed and only then among the ways it leaves the screen: the app asks the plugin first, and the panel itself only releases', () => {
  const entry = readFileSync(new URL('../src/client/index.js', import.meta.url), 'utf8');
  assert.match(entry, /registerCloseHandler\('remote-side-chat', \(sessionId\) => \{ api\('sideChatEnd', \{ dshSessionId: sessionId \}\)/);
  const panel = readFileSync(new URL('../src/client/side-chat.js', import.meta.url), 'utf8');
  assert.match(panel, /api\('sideChatRelease', \{ dshSessionId, id: sideId\.current \}\)/, 'the panel releases its side chat as it leaves the screen');
  assert.doesNotMatch(panel, /api\('sideChatEnd'/, 'and never ends it there');
});
