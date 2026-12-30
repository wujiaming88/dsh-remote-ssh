import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough, Readable, Writable} from 'node:stream';
import {agent as agentV2, methods as methodsV2, ndJsonStream as ndJsonStreamV2} from '@agentclientprotocol/sdk/experimental/v2/unstable';
import {openRemoteAcpWatch, connectAcp} from '../lib/acp-transport.js';
import {watchAgentControl, normalizeAuth, normalizeLegacyAuth, normalizeQuota, normalizeChanges, normalizeTopics} from '../lib/acp-watch.js';
import {mapSessionUpdate} from '../lib/acp-events.js';
import {PermissionBroker} from '../lib/acp-requests.js';
import {AcpSession, createAcpRuntime} from '../lib/acp.js';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const profile = {id: 'remote', host: 'example.invalid', user: 'alice', authMethod: 'key', keyPath: '/tmp/key', proxyJump: '', port: 22};
const tick = () => new Promise(resolve => setImmediate(resolve));
function fakeProcess() {
  const child = new EventEmitter();
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.pid = 0; child.kill = () => true;
  return child;
}
async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw new Error('timed out waiting for condition');
}

function controlAgent(options = {}) {
  const child = fakeProcess();
  const state = {initialize: null, notify: null, subscribe: [], unsubscribe: [], list: [],
    auth: {state: 'authenticated', accounts: [{label: 'Claude subscription', description: 'OAuth token', active: true}]},
    quota: {pools: [{poolId: 'p1', label: 'Plan', state: 'available', meters: [{meterId: 'm1', label: '5-hour', usedPercent: 42, used: 3, limit: 10, remaining: 7, unit: 'tokens', window: 'PT5H', resetsAt: '2026-01-01T00:00:00Z', status: 'ok'}]}]}};
  const capabilities = options.capabilities || {
    session: {prompt: {image: {}, embeddedContext: {}}, list: {}},
    providers: {}, auth: {status: {}}, quota: {}
  };
  const meta = options.meta === undefined ? {jetbrains: {air: {version: 1, capabilities: ['sessionListSubscribe']}}} : options.meta;
  const agent = agentV2({name: 'watch-test'})
    .onRequest(methodsV2.agent.initialize, ({params}) => {
      state.initialize = params;
      return {protocolVersion: 2, info: {name: 'watch-test', version: '1'}, capabilities, _meta: meta};
    })
    .onRequest(methodsV2.agent.providers.list, ({client}) => {
      state.notify = client.notify.bind(client);
      if (options.failProviders) throw Object.assign(new Error('providers failed'), {code: 'providers_failed'});
      return {providers: [{providerId: 'main', supported: ['anthropic'], required: false, current: {apiType: 'anthropic', baseUrl: 'https://api.anthropic.com'}}]};
    })
    .onRequest(methodsV2.agent.auth.status, () => state.auth)
    .onRequest(methodsV2.agent.quota.status, () => state.quota)
    .onRequest('_session/list/subscribe', params => params, ({params}) => { state.subscribe.push(params); if (options.failSubscribe) throw Object.assign(new Error('subscribe failed'), {code: 'subscribe_failed'}); return {subscriptionId: 'sub-1'}; })
    .onRequest('_session/list/unsubscribe', params => params, ({params}) => { state.unsubscribe.push(params); return {}; })
    .onRequest(methodsV2.agent.session.list, ({params}) => { state.list.push(params); return {sessions: [{sessionId: 's1', cwd: '/canonical/remote', title: 'One', updatedAt: '2026-01-01T00:00:00.000Z'}], nextCursor: 'next'}; });
  const connection = agent.connect(ndJsonStreamV2(Writable.toWeb(child.stdout), Readable.toWeb(child.stdin)));
  queueMicrotask(() => child.stderr.write('[dsh-acp-runtime] ' + JSON.stringify({type: 'ready', cwd: '/canonical/remote'}) + '\n'));
  return {child, connection, state};
}

test('watchAgentControl subscribes to status and sessions, emits normalized pushes, and unsubscribes on abort', async t => {
  const fake = controlAgent();
  t.after(() => fake.connection.close());
  const controller = new AbortController();
  const events = [];
  const watch = watchAgentControl({profile, agent: 'claude', remotePath: '~/project', spawn: () => fake.child, env: {}, signal: controller.signal},
    {topics: ['status', 'sessions'], onEvent: event => events.push(event)});
  await waitFor(() => events.some(event => event.type === 'status' && event.supported === true) && events.some(event => event.type === 'sessions' && event.supported === true));
  assert.equal(fake.state.initialize.capabilities.session.promptSuggestions != null, true);
  assert.deepEqual(fake.state.list, [{cwd: '/canonical/remote'}]);
  assert.deepEqual(fake.state.subscribe, [{cwd: '/canonical/remote'}]);
  const status = events.find(event => event.type === 'status');
  assert.equal(status.agent, 'claude');
  assert.equal(status.auth.accounts[0].label, 'Claude subscription');
  assert.equal(status.quota.pools[0].meters[0].usedPercent, 42);
  assert.equal(status.providers.providers[0].providerId, 'main');
  assert.deepEqual(status.features, {providers: true, authStatus: true, quota: true, list: true, listSubscribe: true});
  const sessions = events.find(event => event.type === 'sessions');
  assert.deepEqual(sessions.sessions, [{sessionId: 's1', cwd: '/canonical/remote', title: 'One', updatedAt: '2026-01-01T00:00:00.000Z'}]);
  assert.equal(sessions.nextCursor, 'next');
  await fake.state.notify('auth/status_update', {state: 'unauthenticated', accounts: []});
  await fake.state.notify('_auth/status_update', {authStatus: {kind: 'none'}});
  await fake.state.notify('quota/status_update', {pools: [{poolId: 'p2', label: 'Other', meters: [{meterId: 'm2', used: 1, limit: 2, unit: 'requests'}]}]});
  await fake.state.notify('_session/list/changes', {subscriptionId: 'sub-1', sessions: [{sessionId: 's2', cwd: '/canonical/remote', title: 'Two', updatedAt: '2026-01-02T00:00:00.000Z'}], removed: ['s0']});
  await waitFor(() => events.filter(event => event.type === 'auth').length === 2 && events.some(event => event.type === 'quota') && events.some(event => event.type === 'sessions_changed'));
  assert.deepEqual(events.filter(event => event.type === 'auth').map(event => event.auth), [{state: 'unauthenticated', accounts: []}, {state: 'unauthenticated', accounts: []}]);
  assert.deepEqual(events.find(event => event.type === 'quota').quota, {pools: [{poolId: 'p2', label: 'Other', meters: [{meterId: 'm2', used: 1, limit: 2, unit: 'requests'}]}]});
  assert.deepEqual(events.find(event => event.type === 'sessions_changed'), {type: 'sessions_changed', agent: 'claude', subscriptionId: 'sub-1', sessions: [{sessionId: 's2', cwd: '/canonical/remote', title: 'Two', updatedAt: '2026-01-02T00:00:00.000Z'}], removed: ['s0']});
  controller.abort();
  await watch;
  assert.deepEqual(fake.state.unsubscribe, [{subscriptionId: 'sub-1'}]);
});

test('watchAgentControl reports unsupported topics without inventing data and rejects an empty topic list', async t => {
  await assert.rejects(watchAgentControl({profile, agent: 'claude', remotePath: '~/project', spawn: () => fakeProcess(), env: {}}, {topics: ['nope'], onEvent() {}}), {code: 'bad_request'});
  const fake = controlAgent({capabilities: {session: {prompt: {}, list: {}}}, meta: null});
  t.after(() => fake.connection.close());
  const controller = new AbortController();
  const events = [];
  const watch = watchAgentControl({profile, agent: 'claude', remotePath: '~/project', spawn: () => fake.child, env: {}, signal: controller.signal},
    {topics: ['status', 'sessions'], onEvent: event => events.push(event)});
  await waitFor(() => events.some(event => event.type === 'status') && events.some(event => event.type === 'sessions'));
  assert.deepEqual(events.find(event => event.type === 'status'), {type: 'status', agent: 'claude', supported: false, reason: 'unsupported', features: {providers: false, authStatus: false, quota: false, list: true, listSubscribe: false}});
  assert.deepEqual(events.find(event => event.type === 'sessions'), {type: 'sessions', agent: 'claude', supported: false, reason: 'subscribe_unsupported', features: {providers: false, authStatus: false, quota: false, list: true, listSubscribe: false}});
  controller.abort(); await watch;
});

test('openRemoteAcpWatch rejects v1 and unknown Agents and cleans up after a failed initialize', async t => {
  await assert.rejects(openRemoteAcpWatch({profile, agent: 'traecli', remotePath: '~/project'}), {code: 'acp_v2_required'});
  await assert.rejects(openRemoteAcpWatch({profile, agent: 'nope', remotePath: '~/project'}), {code: 'unsupported_agent'});
  const child = fakeProcess();
  const agent = agentV2({name: 'failing-watch'}).onRequest(methodsV2.agent.initialize, () => { throw new Error('init failed'); });
  const connection = agent.connect(ndJsonStreamV2(Writable.toWeb(child.stdout), Readable.toWeb(child.stdin)));
  t.after(() => connection.close());
  queueMicrotask(() => child.stderr.write('[dsh-acp-runtime] ' + JSON.stringify({type: 'ready', cwd: '/canonical/remote'}) + '\n'));
  await assert.rejects(openRemoteAcpWatch({profile, agent: 'claude', remotePath: '~/project', spawn: () => child, env: {}}, {onNotification() {}}));
});

test('connectAcp declares the v2 capabilities and gives permission handlers the request abort signal', async t => {
  const child = fakeProcess();
  const raw = [];
  child.stdin.on('data', chunk => raw.push(String(chunk)));
  let seenSignal = null, seenInit = null;
  const agent = agentV2({name: 'permission-signal-test'})
    .onRequest(methodsV2.agent.initialize, ({params}) => { seenInit = params; return {protocolVersion: 2, info: {name: 'permission-test', version: '1'}, capabilities: {session: {prompt: {}}}}; })
    .onRequest(methodsV2.agent.session.new, () => ({sessionId: 's1', configOptions: [{configId: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: [{value: 'default', name: 'Default'}]}], availableCommands: []}))
    .onRequest(methodsV2.agent.session.prompt, async ({params, client}) => {
      const outcome = await client.request('session/request_permission', {sessionId: params.sessionId, title: 'Confirm', subject: {type: 'tool_call', toolCall: {toolCallId: 't1', title: 'Edit', status: 'pending'}}, options: [{optionId: 'allow', name: 'Allow', kind: 'allow_once'}]});
      assert.deepEqual(outcome, {outcome: {outcome: 'cancelled'}});
      await client.notify('session/update', {sessionId: params.sessionId, update: {sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn'}});
      return {messageId: 'm1'};
    })
    .onRequest(methodsV2.agent.session.close, () => ({}));
  const connection = agent.connect(ndJsonStreamV2(Writable.toWeb(child.stdout), Readable.toWeb(child.stdin)));
  t.after(() => connection.close());
  queueMicrotask(() => child.stderr.write('[dsh-acp-runtime] ' + JSON.stringify({type: 'ready', cwd: '/canonical/remote'}) + '\n'));
  const controller = await connectAcp({profile, agent: 'claude', remotePath: '~/project', cwd: '/does-not-exist', spawn: () => child, env: {}, protocol: 2, launchSpec: {command: 'node', args: [], payload: {agent: 'claude'}}, startTimeoutMs: 1000,
    onPermission: (params, requestId, signal) => { seenSignal = signal; return {outcome: {outcome: 'cancelled'}}; }});
  try {
    await controller.ready;
    await controller.prompt('hello');
    const initialize = raw.join('').split('\n').filter(Boolean).map(line => JSON.parse(line)).find(message => message.method === 'initialize');
    assert.equal(initialize.params.capabilities.session.tokenUsage != null, true);
    assert.deepEqual(initialize.params.capabilities.subagents, {}, 'the standard ACP subagent-session opt-in');
    assert.deepEqual(initialize.params.capabilities._meta.jetbrains.air, {version: 1, capabilities: ['sessionIndex']});
    assert.equal(seenInit.capabilities.session.promptSuggestions != null, true);
    assert.equal(seenSignal instanceof AbortSignal, true);
    assert.equal(seenSignal.aborted, false);
  } finally { await controller.close(); }
});

test('connectAcp chooses ACP v2 from the Agent named on the connection when the embedded launch has no payload', async t => {
  const child = fakeProcess(), raw = [];
  child.stdin.on('data', chunk => raw.push(String(chunk)));
  const agent = agentV2({name: 'agent-option-test'})
    .onRequest(methodsV2.agent.initialize, () => ({protocolVersion: 2, info: {name: 'agent-option-test', version: '1'}, capabilities: {session: {prompt: {}}}}))
    .onRequest(methodsV2.agent.session.new, () => ({sessionId: 's1', configOptions: [], availableCommands: []}));
  const connection = agent.connect(ndJsonStreamV2(Writable.toWeb(child.stdout), Readable.toWeb(child.stdin)));
  t.after(() => connection.close());
  queueMicrotask(() => child.stderr.write('[dsh-acp-runtime] ' + JSON.stringify({type: 'ready', cwd: '/canonical/remote'}) + '\n'));
  const controller = await connectAcp({profile, agent: 'codex', remotePath: '~/project', cwd: '/does-not-exist', spawn: () => child, env: {}, launchSpec: {command: 'node', args: [], payload: {}}, startTimeoutMs: 1000});
  try {
    await controller.ready;
    const initialize = raw.join('').split('\n').filter(Boolean).map(line => JSON.parse(line)).find(message => message.method === 'initialize');
    assert.equal(initialize.params.protocolVersion, 2);
    assert.deepEqual(initialize.params.capabilities.subagents, {});
  } finally { await controller.close(); }
});

test('PermissionBroker resolves pending and already-aborted signals and clears its listener', async () => {
  const broker = new PermissionBroker({timeoutMs: 1000});
  const controller = new AbortController();
  const aborted = [];
  const gate = broker.enqueue({options: [{optionId: 'allow'}]}, 'r1', controller.signal, id => aborted.push(id));
  controller.abort();
  assert.deepEqual(await gate.promise, {outcome: {outcome: 'cancelled'}});
  assert.deepEqual(aborted, ['r1']);
  assert.equal(broker.get('r1'), null);
  const pre = new AbortController(); pre.abort();
  const preAborted = [];
  const already = broker.enqueue({options: []}, 'r2', pre.signal, id => preAborted.push(id));
  assert.deepEqual(await already.promise, {outcome: {outcome: 'cancelled'}});
  await tick();
  assert.deepEqual(preAborted, ['r2']);
  assert.equal(broker.get('r2'), null);
  const held = broker.enqueue({options: [{optionId: 'allow'}]}, 'r3');
  assert.equal(broker.cancel('r3'), true);
  assert.deepEqual(await held.promise, {outcome: {outcome: 'cancelled'}});
});

test('AcpSession emits a permission resolution when its request signal aborts', async () => {
  const session = new AcpSession({profile, agent: 'claude', remotePath: '~/project', cwd: '/does-not-exist'});
  const events = [];
  session.subscribe(event => events.push(event), {replay: false});
  const controller = new AbortController();
  const pending = session.handlePermissionRequest({options: [{optionId: 'allow', name: 'Allow', kind: 'allow_once'}]}, 'p1', controller.signal);
  await tick();
  assert.equal(events.some(event => event.type === 'permission' && event.requestId === 'p1'), true);
  controller.abort();
  assert.deepEqual(await pending, {outcome: {outcome: 'cancelled'}});
  await tick();
  assert.equal(events.some(event => event.type === 'permission_resolved' && event.requestId === 'p1' && event.outcome === 'cancelled'), true);
});

test('an Agent cancelling its pending permission request through $/cancel_request removes the pending card', async t => {
  const child = fakeProcess();
  const agent = agentV2({name: 'permission-cancel-test'})
    .onRequest(methodsV2.agent.initialize, () => ({protocolVersion: 2, info: {name: 'permission-cancel-test', version: '1'}, capabilities: {session: {prompt: {}}}}))
    .onRequest(methodsV2.agent.session.new, () => ({sessionId: 's1', configOptions: [{configId: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: [{value: 'default', name: 'Default'}]}], availableCommands: []}))
    .onRequest(methodsV2.agent.session.setConfigOption, ({params}) => ({configOptions: [{configId: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: params.value, options: [{value: 'default', name: 'Default'}]}]}))
    .onRequest(methodsV2.agent.session.prompt, async ({params, client}) => {
      const abort = new AbortController();
      const permission = client.request('session/request_permission', {sessionId: params.sessionId, title: 'Confirm', subject: {type: 'tool_call', toolCall: {toolCallId: 't1', title: 'Edit', status: 'pending'}}, options: [{optionId: 'allow', name: 'Allow', kind: 'allow_once'}]}, {cancellationSignal: abort.signal, stopWaitingOnCancel: true});
      setTimeout(() => abort.abort(), 10);
      await assert.rejects(permission);
      await client.notify('session/update', {sessionId: params.sessionId, update: {sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn'}});
      return {messageId: 'm1'};
    })
    .onRequest(methodsV2.agent.session.close, () => ({}));
  const connection = agent.connect(ndJsonStreamV2(Writable.toWeb(child.stdout), Readable.toWeb(child.stdin)));
  t.after(() => connection.close());
  queueMicrotask(() => child.stderr.write('[dsh-acp-runtime] ' + JSON.stringify({type: 'ready', cwd: '/canonical/remote'}) + '\n'));
  const session = new AcpSession({profile, agent: 'claude', remotePath: '~/project', cwd: '/does-not-exist', spawn: () => child, startTimeoutMs: 1000, permission: 'default'});
  await session.start();
  const events = [];
  session.subscribe(event => events.push(event), {replay: false});
  const result = await session.prompt('hello');
  assert.equal(result.stopReason, 'end_turn');
  assert.equal(events.some(event => event.type === 'permission'), true);
  assert.equal(events.some(event => event.type === 'permission_resolved' && event.outcome === 'cancelled'), true);
  await session.close();
});

test('mapSessionUpdate maps prompt suggestions, replay/cursor/rewind/token usage without raw fallbacks', () => {
  assert.deepEqual(mapSessionUpdate({sessionUpdate: 'prompt_suggestions_update', suggestions: [{prompt: [{type: 'text', text: 'Next?'}]}]}), {type: 'suggestions', native: 'prompt_suggestions_update', suggestions: [{text: 'Next?', content: [{type: 'text', text: 'Next?'}]}]});
  assert.deepEqual(mapSessionUpdate({sessionUpdate: 'session_info_update', _meta: {promptSuggestions: {suggestions: [{text: 'Follow up'}]}}}).suggestions, [{text: 'Follow up', content: [{type: 'text', text: 'Follow up'}]}]);
  assert.equal(mapSessionUpdate({sessionUpdate: 'session_info_update', _meta: {promptSuggestions: {suggestions: []}}}).suggestions.length, 0);
  assert.deepEqual(mapSessionUpdate({sessionUpdate: 'replay_complete'}), {type: 'replay_complete', native: 'replay_complete'});
  assert.deepEqual(mapSessionUpdate({sessionUpdate: 'cursor_update', cursorId: 'c1', capabilities: {fork: {}}, anchor: {type: 'user_message', messageId: 'u1'}}), {type: 'cursor', native: 'cursor_update', cursorId: 'c1', capabilities: {fork: {}}, anchor: {type: 'user_message', messageId: 'u1'}});
  assert.deepEqual(mapSessionUpdate({sessionUpdate: 'session_rewound', cursorId: 'c1'}), {type: 'session_rewound', native: 'session_rewound', cursorId: 'c1'});
  assert.deepEqual(mapSessionUpdate({sessionUpdate: 'token_usage', usage: {input_tokens: 2}, model: 'm'}), {type: 'token_usage', native: 'token_usage', usage: {input_tokens: 2}, model: 'm'});
});

test('control normalization accepts full account and meter fields and rejects malformed entries', () => {
  assert.equal(normalizeAuth(null), null);
  assert.deepEqual(normalizeAuth({state: 'authenticated', accounts: [
    {label: 'Account', description: 'desc', active: true, name: 'N', email: 'e', organization: 'o'},
    {label: ''}, null]}), {state: 'authenticated', accounts: [{label: 'Account', description: 'desc', name: 'N', email: 'e', organization: 'o', active: true}]});
  assert.equal(normalizeLegacyAuth({}), null);
  assert.deepEqual(normalizeLegacyAuth({authStatus: {kind: 'unknown'}}), {state: 'unknown', accounts: []});
  assert.deepEqual(normalizeLegacyAuth({authStatus: {kind: 'apiKey', label: 'API key', detail: 'ENV', account: {name: 'N', email: 'e', organization: 'o'}}}),
    {state: 'authenticated', accounts: [{label: 'API key', active: true, description: 'ENV', name: 'N', email: 'e', organization: 'o'}]});
  assert.deepEqual(normalizeQuota({pools: [{poolId: 'p', label: 'P', description: 'D', url: 'https://x', state: 'available', meters: [
    {meterId: 'm', label: 'M', unit: 'tokens', window: 'PT5H', resetsAt: '2026-01-01T00:00:00Z', status: 'ok', usedPercent: 1, used: 2, limit: 3, remaining: 1},
    {meterId: ''}, null]}, {poolId: ''}, null]}),
  {pools: [{poolId: 'p', label: 'P', description: 'D', url: 'https://x', state: 'available', meters: [{meterId: 'm', label: 'M', unit: 'tokens', window: 'PT5H', resetsAt: '2026-01-01T00:00:00Z', status: 'ok', usedPercent: 1, used: 2, limit: 3, remaining: 1}]}]});
  assert.equal(normalizeQuota(null), null);
  assert.equal(normalizeChanges({subscriptionId: '', sessions: []}), null);
  assert.deepEqual(normalizeChanges({subscriptionId: 's', sessions: [{sessionId: 'a', cwd: '/x', title: 'T', updatedAt: 'now'}, {sessionId: ''}], removed: ['old', 2]}), {subscriptionId: 's', sessions: [{sessionId: 'a', cwd: '/x', title: 'T', updatedAt: 'now'}], removed: ['old']});
  assert.deepEqual(normalizeTopics(['status', 'status', 'sessions', 'bogus']), ['status', 'sessions']);
});

test('watchAgentControl reports a failed status query and a failed list subscription without inventing data', async t => {
  const fake = controlAgent({failProviders: true, failSubscribe: true});
  t.after(() => fake.connection.close());
  const controller = new AbortController();
  const events = [];
  const watch = watchAgentControl({profile, agent: 'claude', remotePath: '~/project', spawn: () => fake.child, env: {}, signal: controller.signal},
    {topics: ['status', 'sessions'], onEvent: event => events.push(event)});
  await waitFor(() => events.some(event => event.type === 'status') && events.some(event => event.type === 'sessions'));
  assert.equal(events.find(event => event.type === 'status').errors.providers, -32603);
  assert.equal(events.find(event => event.type === 'sessions').supported, false);
  assert.equal(events.find(event => event.type === 'sessions').reason, -32603);
  controller.abort(); await watch;
});

test('watchAgentControl closes and rejects when the control connection breaks outside a topic query', async () => {
  const controller = {ready: Promise.resolve({protocolCwd: '/remote'}), initialize: {agentCapabilities: {}}, request: async () => ({}), close: async () => { controller.closed = true; }};
  await assert.rejects(watchAgentControl({profile, agent: 'claude', remotePath: '~/project', connectImpl: () => controller}, {topics: ['status'], onEvent() {}}));
  assert.equal(controller.closed, true);
});

test('runtime.watchControl runs the control watch through its injected connection and closes on abort', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-acp-watch-runtime-'));
  t.after(() => rmSync(directory, {recursive: true, force: true}));
  let closed = false, release;
  const controller = {
    ready: Promise.resolve({protocolCwd: '/remote'}),
    initialize: {agentCapabilities: {providers: {}, auth: {status: {}}, quota: {}, sessionCapabilities: {list: {}}},
      _meta: {jetbrains: {air: {capabilities: ['sessionListSubscribe']}}}},
    exited: new Promise(resolve => { release = resolve; }),
    request: async method => method === 'providers/list' ? {providers: []} : method === 'auth/status' ? {state: 'authenticated', accounts: []} : method === 'quota/status' ? {pools: []} : {},
    close: async () => { closed = true; release(); }
  };
  const runtime = createAcpRuntime({storePath: join(directory, 'sessions.json'), getProfile: () => profile, connectImpl: () => controller});
  const events = [], abort = new AbortController();
  const watch = runtime.watchControl({profile, agent: 'claude', remotePath: '~/project', topics: ['status'], signal: abort.signal}, event => events.push(event));
  await waitFor(() => events.some(event => event.type === 'status'));
  assert.equal(events[0].supported, true);
  abort.abort();
  await watch;
  assert.equal(closed, true);
});

test('AcpSession exposes auth and quota pushes from its own connection and closes the listener with the session', async t => {
  const child = fakeProcess();
  let notify = null;
  const agent = agentV2({name: 'session-control-test'})
    .onRequest(methodsV2.agent.initialize, () => ({protocolVersion: 2, info: {name: 'session-control-test', version: '1'}, capabilities: {session: {prompt: {}}, providers: {}, auth: {status: {}}, quota: {}}}))
    .onRequest(methodsV2.agent.session.new, ({client}) => { notify = client.notify.bind(client); return {sessionId: 's1', configOptions: [{configId: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: [{value: 'default', name: 'Default'}]}], availableCommands: []}; })
    .onRequest(methodsV2.agent.session.setConfigOption, ({params}) => ({configOptions: [{configId: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: params.value, options: [{value: 'default', name: 'Default'}]}]}))
    .onRequest(methodsV2.agent.session.close, () => ({}));
  const connection = agent.connect(ndJsonStreamV2(Writable.toWeb(child.stdout), Readable.toWeb(child.stdin)));
  t.after(() => connection.close());
  queueMicrotask(() => child.stderr.write('[dsh-acp-runtime] ' + JSON.stringify({type: 'ready', cwd: '/canonical/remote'}) + '\n'));
  const session = new AcpSession({profile, agent: 'claude', remotePath: '~/project', cwd: '/does-not-exist', spawn: () => child, startTimeoutMs: 1000, permission: 'default'});
  await session.start();
  const events = [];
  const off = session.watchControl(event => events.push(event));
  await notify('auth/status_update', {state: 'unauthenticated', accounts: []});
  await notify('_auth/status_update', {authStatus: {kind: 'apiKey', label: 'API key', detail: 'ENV'}});
  await notify('quota/status_update', {pools: [{poolId: 'p', meters: []}]});
  await waitFor(() => events.filter(event => event.type === 'auth').length === 2 && events.some(event => event.type === 'quota'));
  assert.deepEqual(session.controlSnapshot(), {auth: {state: 'authenticated', accounts: [{label: 'API key', active: true, description: 'ENV'}]}, quota: {pools: [{poolId: 'p', meters: []}]}});
  off();
  const closedEvents = [];
  session.watchControl(event => closedEvents.push(event));
  await session.close();
  assert.equal(events.some(event => event.type === 'control_closed'), false, 'the listener was removed before close');
  assert.equal(closedEvents.some(event => event.type === 'control_closed'), true);
});

test('a standalone control watch re-reads auth and quota and only emits changed values', async t => {
  const fake = controlAgent();
  t.after(() => fake.connection.close());
  const controller = new AbortController();
  const events = [];
  const watch = watchAgentControl({profile, agent: 'claude', remotePath: '~/project', spawn: () => fake.child, env: {}, signal: controller.signal},
    {topics: ['status'], onEvent: event => events.push(event), refreshMs: 10});
  await waitFor(() => events.some(event => event.type === 'status'));
  fake.state.auth = {state: 'unauthenticated', accounts: []};
  fake.state.quota = {pools: [{poolId: 'p2', meters: []}]};
  await waitFor(() => events.filter(event => event.type === 'auth').length === 1 && events.some(event => event.type === 'quota' && event.quota.pools[0].poolId === 'p2'));
  assert.equal(events.find(event => event.type === 'auth').auth.state, 'unauthenticated');
  controller.abort(); await watch;
});
