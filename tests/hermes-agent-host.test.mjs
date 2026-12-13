// Hermes as the Host sees it, with a stand-in that answers as Hermes answered
// on the owner's hosts (the research's wire records): the handshake, three
// modes reported twice, an edit approval with two choices, a turn that fails
// with a request error, and usage without a cost. Nothing here reaches a host.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RequestError } from '@agentclientprotocol/sdk';
import { AcpError } from '../lib/acp-core.js';
import { normalizeCapabilities, supportsSessionAction } from '../lib/acp-transport.js';
import { AcpSession, AcpStore, agentFailureReason, createAcpRuntime } from '../lib/acp.js';

const INITIALIZE = { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { fork: {}, list: {}, resume: {} } },
  agentInfo: { name: 'hermes-agent', version: '1.0.2' }, authMethods: [{ id: 'custom', name: 'custom runtime credentials' }] };
const MODES = { currentModeId: 'default', availableModes: [
  { id: 'default', name: 'Default', description: 'Ask before edits.' },
  { id: 'accept_edits', name: 'Accept Edits', description: 'Auto-allow workspace and temp-dir edits; still asks for sensitive paths.' },
  { id: 'dont_ask', name: "Don't Ask", description: 'Auto-allow file edits for this session except sensitive paths.' }] };
// The same three modes, as the option Hermes reports beside them.
const EDIT_POLICY = { category: 'mode', id: 'edit_approval_policy', name: 'Edits', type: 'select', currentValue: 'ask', options: [{ name: 'Default', value: 'ask' }, { name: 'Accept Edits', value: 'workspace_session' }, { name: "Don't Ask", value: 'session' }] };
const CONFIG_OPTIONS = [EDIT_POLICY,
  { category: 'model', id: 'model', name: 'Model', type: 'select', currentValue: 'custom:ark:glm-5-4-261123', options: [{ name: 'Ark · glm-5-4-261123', value: 'custom:ark:glm-5-4-261123' }, { name: 'Ark · other', value: 'custom:ark:other' }] },
  { category: 'thought_level', id: 'reasoning_effort', name: 'Reasoning effort', type: 'select', currentValue: 'max', options: [{ name: 'low', value: 'low' }, { name: 'max', value: 'max' }] }];
const EDIT_APPROVAL = { sessionId: 'local-1', options: [{ kind: 'allow_once', name: 'Allow once', optionId: 'allow_once' }, { kind: 'reject_once', name: 'Deny', optionId: 'deny' }],
  toolCall: { toolCallId: 'edit-approval-1', kind: 'edit', status: 'pending', title: 'Approve edit: /remote/probe.txt', rawInput: { tool: 'write_file', arguments: { path: '/remote/probe.txt', content: 'probe\n' } } } };
const profile = { id: 'p', host: 'example.invalid', user: 'alice', authMethod: 'kerberos' };
const code = expected => error => error?.code === expected;
const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(read, what) {
  for (let i = 0; i < 200 && !read(); i++) await tick();
  assert.ok(read(), what);
}

function fixture(t, permission = 'default') {
  const dir = mkdtempSync(join(tmpdir(), 'hermes-agent-host-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = { prompts: [], turns: [], modes: [], configs: [], cancels: 0, steers: 0 }, hooks = {};
  const controller = {
    ready: Promise.resolve({ sessionId: 'local-1', protocolCwd: '/remote', initialize: INITIALIZE, capabilities: normalizeCapabilities(INITIALIZE),
      sessionResponse: { sessionId: 'local-1', modes: MODES, configOptions: CONFIG_OPTIONS, models: { currentModelId: 'custom:ark:glm-5-4-261123', availableModels: [] } } }),
    // As the transport's controller answers: the stop reason, and the Agent's whole response.
    async prompt(blocks) { calls.prompts.push(blocks); return await new Promise((resolve, reject) => calls.turns.push({ resolve: value => resolve({ stopReason: value && value.stopReason, response: value }), reject })); },
    async cancel() { calls.cancels++; return true; },
    async steer() { calls.steers++; throw new AcpError('Adapter does not advertise native steering', 'steering_unsupported'); },
    async setMode(modeId) { calls.modes.push(modeId); return {}; },
    async setConfig(configId, value) { calls.configs.push([configId, value]); return { configOptions: CONFIG_OPTIONS }; },
    async setTitle() { throw new Error('Method not found'); },
    async close() {}, async dispose() {}
  };
  const runtime = createAcpRuntime({ store: new AcpStore({ storePath: join(dir, 'sessions.json') }), startTimeoutMs: 5000,
    connectImpl: options => { Object.assign(hooks, options); return controller; }, getProfile: async () => profile });
  t.after(() => runtime.shutdown());
  const events = [];
  const session = runtime.sessions && null;
  return { calls, hooks, runtime, events, dir, async start() {
    const started = await runtime.create({ id: 'main', profile, agent: 'hermes', remotePath: '/remote', permission });
    started.subscribe(event => events.push(event), { replay: true });
    return started;
  } };
}
const update = (hooks, value) => hooks.onUpdate(value, { sessionId: 'local-1' });

test('Hermes: the handshake leaves the Session able to do exactly what Hermes reported', async t => {
  const f = fixture(t), session = await f.start();
  assert.equal(session.agent, 'hermes'); assert.equal(session.def.label, 'Hermes');
  assert.deepEqual(session.capabilities.promptCapabilities, { image: true });
  assert.equal(session.capabilities.steering.supported, false, 'no method to steer a running turn');
  for (const action of ['fork', 'list', 'resume']) assert.equal(supportsSessionAction(session.capabilities, action), true, action);
  assert.equal(supportsSessionAction(session.capabilities, 'title'), false, 'a title cannot be set');
  assert.deepEqual(session.config.modes.availableModes, MODES.availableModes);
  assert.deepEqual(session.config.models.options.map(option => option.value), ['custom:ark:glm-5-4-261123', 'custom:ark:other']);
  assert.equal(session.config.reasoning.configId, 'reasoning_effort'); assert.equal(session.config.reasoningEffort, 'max');
  // Its default permission is a mode of its own, and it is the one the Session starts in.
  assert.deepEqual(f.calls.modes, ['default']); assert.equal(session.permissionMode, 'default');
  assert.deepEqual(session.permissionStatus, { requested: 'default', supported: true, applied: true, modeId: 'default', effective: 'default' });
  assert.equal(f.events[0].agent, 'hermes'); assert.equal(f.events[0].agentLabel, 'Hermes');
});

test('Hermes: a turn records its text, its thoughts and its usage, and reports no cost', async t => {
  const f = fixture(t), session = await f.start();
  const turn = session.prompt('Reply with the single word pong');
  update(f.hooks, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'The word is pong.' }, messageId: 'm1' });
  update(f.hooks, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'pong' }, messageId: 'm2' });
  update(f.hooks, { sessionUpdate: 'usage_update', size: 512000, used: 12340 });
  f.calls.turns[0].resolve({ stopReason: 'end_turn', usage: { inputTokens: 12299, outputTokens: 41, thoughtTokens: 40, totalTokens: 12340 } });
  assert.deepEqual(await turn, { turnId: (await turn).turnId, requestId: undefined, stopReason: 'end_turn', response: { stopReason: 'end_turn', usage: { inputTokens: 12299, outputTokens: 41, thoughtTokens: 40, totalTokens: 12340 } } });
  assert.deepEqual(f.events.map(event => event.type), ['mode', 'session', 'user_message', 'queue_snapshot', 'queue_snapshot', 'turn_start', 'thought', 'text', 'usage', 'stop']);
  assert.equal(f.events.filter(event => event.type === 'thought').map(event => event.text).join(''), 'The word is pong.');
  assert.equal(f.events.filter(event => event.type === 'text').map(event => event.text).join(''), 'pong');
  // Hermes reports tokens and no money: none is shown.
  const usage = f.events.find(event => event.type === 'usage');
  assert.deepEqual([usage.used, usage.size, usage.cost], [12340, 512000, null]);
  assert.equal(f.events.find(event => event.type === 'text').agentLabel, 'Hermes');
  // Hermes reports tokens and no money: none is shown. The end of the turn carries no cost either.
  assert.deepEqual(f.events.find(event => event.type === 'stop').response, { stopReason: 'end_turn', usage: { inputTokens: 12299, outputTokens: 41, thoughtTokens: 40, totalTokens: 12340 } });
  assert.equal(Object.hasOwn(f.events.find(event => event.type === 'stop').response, 'cost'), false);
});

test('Hermes: an image is sent as an image block, and a file is never sent as a resource block', async t => {
  const f = fixture(t), session = await f.start();
  const turn = session.prompt('What colour is this square?', { attachments: [{ type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==' }] });
  await until(() => f.calls.prompts.length === 1, 'the prompt was sent');
  assert.deepEqual(f.calls.prompts[0].map(block => block.type), ['text', 'image']);
  // A file attached by its path is read on the host and would be a resource block. Hermes reports no
  // `embeddedContext`, so it is refused as it is for any Agent without that capability, and nothing is sent.
  const file = { name: 'note.txt', mimeType: 'text/plain', text: 'The passcode is 4711.' };
  await assert.rejects(session.prompt('Read this', { attachments: [file] }), error => error.code === 'attachment_unsupported' && error.message === 'Adapter does not support attachment type: resource');
  await assert.rejects(session.prompt('Read this', { attachments: [{ uri: 'file:///dsh/note.txt', name: 'note.txt', mimeType: 'text/plain' }] }),
    error => error.code === 'attachment_unsupported' && error.message === 'Adapter does not support attachment type: resource_link');
  assert.equal(f.calls.prompts.length, 1, 'nothing was sent for either');
  const asText = () => AcpSession.prototype.preparePrompt.call({ capabilities: { agentCapabilities: { promptCapabilities: { image: false, embeddedContext: false } } }, agent: 'pi' }, 'Read this', { attachments: [file] });
  assert.throws(asText, error => error.code === 'attachment_unsupported' && error.message === 'Adapter does not support attachment type: resource');
  // The same file as a text attachment goes as text: its content, with no URI for Hermes to look up on the disk.
  f.calls.turns[0].resolve({ stopReason: 'end_turn', usage: {} }); await turn;
  const second = session.prompt('Read this', { attachments: [{ type: 'text', ...file }] });
  await until(() => f.calls.prompts.length === 2, 'the second prompt was sent');
  assert.deepEqual(f.calls.prompts[1], [{ type: 'text', text: 'Read this' }, { type: 'text', text: 'The passcode is 4711.' }]);
  f.calls.turns[1].resolve({ stopReason: 'end_turn', usage: {} }); await second;
});

test('Hermes: a file edit asks the person first; allowed once, the call is completed', async t => {
  const f = fixture(t), session = await f.start();
  const turn = session.prompt('Create a file named probe.txt containing the word probe.');
  await until(() => f.calls.prompts.length === 1, 'the prompt was sent');
  update(f.hooks, { sessionUpdate: 'tool_call', toolCallId: 'call_1', kind: 'edit', title: 'write_file: /remote/probe.txt', status: 'pending' });
  const asked = f.hooks.onPermission(EDIT_APPROVAL, 0);
  await until(() => session.state().pendingPermissions.length === 1, 'the approval is pending');
  const request = f.events.find(event => event.type === 'permission');
  assert.deepEqual(request.options.map(option => [option.optionId, option.kind, option.name]), [['allow_once', 'allow_once', 'Allow once'], ['deny', 'reject_once', 'Deny']]);
  assert.deepEqual(await session.permission({ requestId: request.requestId, optionId: 'allow_once' }), { requestId: request.requestId, optionId: 'allow_once', outcome: 'selected', ok: true });
  assert.deepEqual(await asked, { outcome: { outcome: 'selected', optionId: 'allow_once' } });
  update(f.hooks, { sessionUpdate: 'tool_call_update', toolCallId: 'call_1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'write_file completed' } }] });
  update(f.hooks, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'probe.txt' }, messageId: 'm3' });
  f.calls.turns[0].resolve({ stopReason: 'end_turn', usage: {} });
  assert.equal((await turn).stopReason, 'end_turn');
  const types = f.events.map(event => event.type);
  assert.ok(types.indexOf('tool_call') < types.indexOf('permission') && types.indexOf('permission') < types.indexOf('tool_call_update'));
  assert.equal(f.events.find(event => event.type === 'tool_call_update').status, 'completed');
  assert.equal(f.events.find(event => event.type === 'permission_resolved').optionId, 'allow_once');
});

test('Hermes: with its "Don\'t Ask" mode chosen as bypass, an edit is allowed without asking the person', async t => {
  const f = fixture(t, 'bypass'), session = await f.start();
  assert.deepEqual(f.calls.modes, ['dont_ask']); assert.equal(session.permissionMode, 'bypass');
  assert.deepEqual(await f.hooks.onPermission(EDIT_APPROVAL, 0), { outcome: { outcome: 'selected', optionId: 'allow_once' } });
  const request = f.events.find(event => event.type === 'permission');
  assert.equal(request.autoResolved, true); assert.equal(request.resolvedOptionId, 'allow_once');
});

test('Hermes: the Session switches between two of its modes, and to no mode it does not have', async t => {
  const f = fixture(t), session = await f.start();
  const switched = await session.setMode('acceptEdits');
  assert.equal(switched.modeId, 'accept_edits'); assert.deepEqual(f.calls.modes, ['default', 'accept_edits']);
  assert.equal(session.permissionMode, 'acceptEdits'); assert.equal(session.permissionStatus.modeId, 'accept_edits');
  assert.equal(session.config.modes.currentModeId, 'accept_edits');
  await session.setMode('default');
  assert.equal(session.permissionMode, 'default'); assert.equal(session.config.modes.currentModeId, 'default');
  await assert.rejects(session.setMode('plan'), code('mode_unsupported'));
  // A configuration update carries the same modes under other ids; the ones the Session took from `modes` stay.
  update(f.hooks, { sessionUpdate: 'config_option_update', configOptions: [{ ...EDIT_POLICY, currentValue: 'workspace_session' }] });
  assert.deepEqual(session.config.modes.availableModes.map(mode => mode.id), ['default', 'accept_edits', 'dont_ask']);
  assert.equal(session.config.mode, 'default'); assert.equal(session.permissionMode, 'default');
});

test('Hermes: a message for a running turn waits in the queue and is sent after that turn', async t => {
  const f = fixture(t), session = await f.start();
  const first = session.prompt('Count from 1 to 300.');
  await until(() => session.status === 'prompting', 'the first turn is running');
  assert.deepEqual(await session.queue('Then say done.', { requestId: 'q2' }), { accepted: true, outcome: 'queued', delivery: 'queued', requestId: 'q2', turnId: session.queuedMessages()[0].turnId });
  await assert.rejects(session.promoteQueued('q2'), code('steering_unsupported'));
  await assert.rejects(session.steer('Then say done.'), code('steering_unsupported'));
  assert.equal(f.calls.steers, 0, 'the steering method is never called');
  assert.deepEqual(session.queuedMessages().map(message => message.text), ['Then say done.']);
  f.calls.turns[0].resolve({ stopReason: 'end_turn', usage: {} }); await first;
  await until(() => f.calls.prompts.length === 2, 'the queued message was sent after the first turn');
  assert.equal(f.calls.prompts[1], 'Then say done.');
  assert.equal(f.events.find(event => event.type === 'user_message' && event.text === 'Then say done.').delivery, 'queued');
  f.calls.turns[1].resolve({ stopReason: 'end_turn', usage: {} });
});

test('Hermes: a cancelled turn ends as cancelled', async t => {
  const f = fixture(t), session = await f.start();
  const turn = session.prompt('List 60 animal names.');
  await until(() => session.status === 'prompting', 'the turn is running');
  assert.deepEqual(await session.cancel(), { ok: true, sent: true, cancelledPermissions: 0, cancelledQueued: 0 });
  assert.equal(f.calls.cancels, 1);
  f.calls.turns[0].resolve({ stopReason: 'cancelled', usage: {} });
  assert.equal((await turn).stopReason, 'cancelled');
  assert.equal(f.events.find(event => event.type === 'stop').stopReason, 'cancelled');
  assert.equal(session.status, 'ready');
});

test('Hermes: a turn that fails with a request error ends with its reason, and the Session can be used again', async t => {
  const f = fixture(t), session = await f.start();
  const turn = session.prompt('This one fails.');
  await until(() => f.calls.turns.length === 1, 'the prompt was sent');
  update(f.hooks, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: "Model 'x' isn't available. Pick a different model." }, messageId: 'm4' });
  f.calls.turns[0].reject(new RequestError(-32603, 'Internal error', { details: 'admitted_turn_failed' }));
  await assert.rejects(turn, /Internal error/);
  const failure = f.events.find(event => event.type === 'error'), stop = f.events.at(-1);
  assert.deepEqual([failure.code, failure.message, failure.fatal], [-32603, 'Internal error', false]);
  // Hermes keeps its reason in the error's data; it travels beside the message, for the page to show.
  assert.equal(failure.reason, 'admitted_turn_failed');
  assert.deepEqual([stop.type, stop.stopReason], ['stop', 'error']);
  assert.equal(session.status, 'ready'); assert.equal(session.lastError, 'Internal error');
  const next = session.prompt('This one is answered.');
  await until(() => f.calls.turns.length === 2, 'the next prompt was sent');
  f.calls.turns[1].resolve({ stopReason: 'end_turn', usage: {} });
  assert.equal((await next).stopReason, 'end_turn');
});

test('Hermes: only a model it advertised is sent for it, and a title cannot be set', async t => {
  const f = fixture(t), session = await f.start();
  await assert.rejects(session.setConfig('model', 'no-such-model-xyz'), code('bad_option'));
  assert.deepEqual(f.calls.configs, []);
  await session.setConfig('reasoning_effort', 'low');
  assert.deepEqual(f.calls.configs, [['reasoning_effort', 'low']]);
  await assert.rejects(session.setTitle('A new title'), code('title_unsupported'));
});

test('Hermes: a record names the Agent, and is read back under that name', async t => {
  const f = fixture(t), session = await f.start();
  const record = f.runtime.store.get(session.id);
  assert.equal(record.agent, 'hermes'); assert.equal(record.permission, 'default'); assert.equal(record.sessionId, 'local-1');
  assert.deepEqual(f.runtime.list().map(state => [state.agent, state.agentLabel]), [['hermes', 'Hermes']]);
});

test('the reason of a failed turn is the Agent\'s own, and an Agent that gave none leaves the message as it was', () => {
  const failed = (message, data) => Object.assign(new Error(message), { code: -32603, ...(data === undefined ? {} : { data }) });
  // Hermes: the reason in `details`. Another Agent may keep it in `message`, or in the data itself.
  assert.equal(agentFailureReason(failed('Internal error', { details: 'admitted_turn_failed' })), 'admitted_turn_failed');
  assert.equal(agentFailureReason(failed('Internal error', { details: 'session_busy' })), 'session_busy');
  assert.equal(agentFailureReason(failed('Internal error', { message: 'Request service failed (996)' })), 'Request service failed (996)');
  assert.equal(agentFailureReason(failed('Internal error', 'model `` is unavailable')), 'model `` is unavailable');
  // No reason, one that only repeats the message, or one that is not words: nothing is passed on.
  for (const error of [failed('API Error 429: quota exceeded'), failed('Internal error', {}), failed('Internal error', { code: 42 }), failed('Internal error', { message: 'Internal error' }),
    failed('API Error 401: unauthorized', { message: 'unauthorized' }), new Error('x'), null, undefined]) assert.equal(agentFailureReason(error), null, String(error && error.message));
});
