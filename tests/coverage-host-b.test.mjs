// Host line coverage, part B: the ACP session orchestration (AcpSession), the
// ACP runtime facade and side conversations. Every adapter is a stand-in that
// answers the ACP requests the production code sends; nothing is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { RequestError } from '@agentclientprotocol/sdk';
import { AcpSession, AcpStore, createAcpRuntime, agentErrorText } from '../lib/acp.js';
import { createSideChats, sideChatPreamble, sideChatInherits, SIDE_CHAT_RULES, SIDE_CHAT_RULES_VERSION } from '../lib/side-chats.js';

const defer = () => Promise.withResolvers();
const tick = () => new Promise(resolve => setImmediate(resolve));
const code = expected => error => error && error.code === expected;
const profile = { id: 'p', host: 'example.invalid', user: 'alice', authMethod: 'kerberos' };
const fingerprint = (prompt, attachments = []) => createHash('sha256').update(JSON.stringify({ prompt, attachments })).digest('hex');
function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-acp-session-'));
  t.after(() => { assert.equal(dirname(resolve(dir)), resolve(tmpdir())); rmSync(dir, { recursive: true, force: true }); });
  return dir;
}

const ADAPTER_CAPS = { agentCapabilities: { sessionCapabilities: { fork: {}, title: {} }, promptCapabilities: { image: true, audio: true, embeddedContext: true } }, _meta: { steering: { supported: true, priorities: ['now', 'later'] } } };
const done = stopReason => ({ stopReason, response: { stopReason } });

/** A recording ACP adapter connection whose answers reflect what it was asked to change. */
function controllerFixture(overrides = {}) {
  const calls = { prompts: [], steers: [], modes: [], configs: [], cancels: 0, titles: [], closes: 0, disposes: 0 };
  const gates = [];
  const current = { mode: 'default', model: 'm1', effort: 'high', bool: false };
  const options = {
    mode: { id: 'mode', category: 'mode', type: 'select', options: ['default', 'plan', 'acceptEdits', 'bypassPermissions'].map(value => ({ value })) },
    model: { id: 'model', category: 'model', type: 'select', options: [{ value: 'm1' }, { value: 'm2' }] },
    effort: { id: 'effort', category: 'thought_level', type: 'select', options: [{ value: 'high' }, { value: 'low' }] },
    bool: { id: 'bool', category: 'misc', type: 'boolean' },
  };
  const advertised = () => [
    { ...options.mode, currentValue: current.mode }, { ...options.model, currentValue: current.model }, { ...options.effort, currentValue: current.effort }, { ...options.bool, currentValue: current.bool },
  ];
  const sessionResponse = () => ({ sessionId: 'remote-1', modes: { currentModeId: current.mode, availableModes: ['default', 'plan', 'acceptEdits', 'bypassPermissions'].map(id => ({ id, name: id })) }, configOptions: advertised() });
  const controller = {
    adapter: { pid: 1 },
    ready: Promise.resolve({ sessionId: 'remote-1', sessionResponse: sessionResponse(), initialize: ADAPTER_CAPS, protocolCwd: '/remote/repo' }),
    prompt(value) { calls.prompts.push(value); const gate = defer(); gates.push(gate); return gate.promise; },
    async steer(value, options) { calls.steers.push({ value, options }); return { outcome: 'injected' }; },
    async cancel() { calls.cancels++; gates.at(-1)?.resolve(done('cancelled')); return true; },
    async setMode(id) { calls.modes.push(id); current.mode = id; return { currentModeId: id }; },
    async setConfig(id, value) {
      calls.configs.push({ id, value });
      const option = Object.values(options).find(item => item.id === id);
      current[Object.keys(options).find(key => options[key] === option)] = value;
      return { configOptions: advertised() };
    },
    async setTitle(title) { calls.titles.push(title); return { title }; },
    async dispose() { calls.disposes++; },
    async close() { calls.closes++; },
    ...overrides,
  };
  if (!overrides.ready) Object.defineProperty(controller, 'ready', { get: () => Promise.resolve({ sessionId: 'remote-1', sessionResponse: sessionResponse(), initialize: ADAPTER_CAPS, protocolCwd: '/remote/repo' }) });
  return { controller, calls, gates, current, advertised, sessionResponse };
}
/** The ACP SDK surface the real transport needs, answered without a process. `respond` overrides individual methods. */
function sdkFixture(respond = {}) {
  const handlers = { requests: {}, notifications: {} };
  const sdk = {
    respond,
    client() {
      const app = { onRequest(name, fn) { handlers.requests[name] = fn; return app; }, onNotification(name, fn) { handlers.notifications[name] = fn; return app; },
        async connectWith(stream, ready) {
          let writer;
          await ready({ signal: new AbortController().signal,
            request: async (method, params) => {
              writer ||= stream.writable.getWriter();
              await writer.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) + '\n');
              if (Object.hasOwn(respond, method)) return typeof respond[method] === 'function' ? respond[method](params) : structuredClone(respond[method]);
              if (method === 'initialize') return { agentCapabilities: { sessionCapabilities: { fork: {}, title: {} }, promptCapabilities: { image: true } } };
              if (method === 'session/new') return { sessionId: 'remote-1', modes: { currentModeId: 'plan', availableModes: [{ id: 'plan' }, { id: 'acceptEdits' }] } };
              throw Object.assign(new Error('unhandled ' + method), { code: -32601 });
            },
            notify: async () => {} });
          return 'done';
        } };
      return app;
    },
    ndJsonStream: (writable, readable) => ({ writable, readable }),
  };
  return { sdk, handlers };
}
const adapterFixture = () => Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() { return true; } });

function sessionFixture(t, overrides = {}, controller = {}) {
  const dir = tempDir(t);
  const f = controllerFixture(controller);
  const events = [];
  const persisted = [];
  const session = new AcpSession({ profile, agent: 'claude', cwd: dir, remotePath: '/remote', permission: 'acceptEdits', startTimeoutMs: 1000,
    onEvent: event => events.push(event), persistMetadata: () => persisted.push(session.title), ...overrides, connectImpl: () => f.controller });
  return { dir, session, ...f, events, persisted };
}

/* ------------------------------------------------------------------ *
 * AcpSession: construction, events and state
 * ------------------------------------------------------------------ */

test('a new AcpSession reports its identity and refuses to start twice or for an unknown agent', async t => {
  const f = sessionFixture(t);
  const state = f.session.state();
  assert.equal(state.id, f.session.id);
  assert.equal(state.lifecycle, 'idle');
  assert.equal(state.agentLabel, 'Claude Code');
  assert.equal(state.permissionStatus.applied, false);
  assert.equal(state.resumable, false, 'nothing was ever started, so there is nothing to resume');
  assert.equal(state.cursor.seq, 0);
  assert.equal(f.session.alive, false);
  assert.equal(f.session.busy, false);
  await assert.rejects(new AcpSession({ agent: 'nope', profile }).start(), code('unsupported_agent'));
  await assert.rejects(new AcpSession({ agent: 'unknown', profile }).start(), code('unsupported_agent'));
  const twice = sessionFixture(t).session;
  await twice.start();
  await assert.rejects(twice.start(), code('bad_state'));
  assert.equal(twice.state().lifecycle, 'active');
  assert.equal(twice.state().resumable, false, 'a live session is used, not resumed');
  assert.equal(agentErrorText({ message: 'Internal error', data: { message: 'tool missing' } }), 'Internal error · tool missing');
  assert.equal(agentErrorText({ message: 'Internal error', data: 'same' }), 'Internal error · same');
  assert.equal(agentErrorText({ message: 'same', data: { message: 'same' } }), 'same');
  assert.equal(agentErrorText({ message: 'Internal error', data: 'detail' }), 'Internal error · detail');
  assert.equal(agentErrorText('plain'), 'plain');
  assert.equal(agentErrorText(null), 'null');
});

test('emitted events are decorated, journaled in order and trimmed to the retention bound', async t => {
  const f = sessionFixture(t, { maxEvents: 3 });
  await f.session.start();
  const seen = [];
  const stop = f.session.subscribe(event => { seen.push(event); if (event.type === 'notice') throw new Error('subscriber failure is isolated'); });
  assert.equal(seen.length, 2, 'a subscriber first receives the buffered events: the session opened and its mode was set');
  const second = f.session.subscribe(() => {}, { replay: false });
  assert.equal(typeof second, 'function');
  assert.equal(f.session.subscribers.size, 2);
  second();
  assert.throws(() => f.session.subscribe(null), code('bad_request'));
  assert.throws(() => f.session.subscribeTurnLifecycle(null), code('bad_request'));
  const lifecycle = [];
  f.session.subscribeTurnLifecycle(event => lifecycle.push(event.type));
  assert.equal(f.session._emit('text'), null);
  const first = f.session._emit({ type: 'text', text: 'a', turnId: 'turn-x' });
  assert.equal(first.seq, f.session.eventSeq);
  assert.equal(first.agent, 'claude');
  assert.equal(first.agentLabel, 'Claude Code');
  assert.equal(first.dshSessionId, '');
  assert.equal(first.model, 'm1');
  assert.equal(first.mode, 'acceptEdits');
  f.session._emit({ type: 'thought', text: 'b' });
  f.session._emit({ type: 'notice', title: 'c' });
  f.session._emit({ type: 'notice', title: 'd' });
  assert.equal(f.session.bufferedEvents().length, 3, 'the in-memory buffer keeps only the newest events');
  assert.deepEqual(f.session.bufferedEvents().map(event => [event.type, event.text]), [['thought', 'b'], ['notice', undefined], ['notice', undefined]], 'the oldest events were trimmed');
  assert.equal(seen.length, 6);
  stop();
  assert.equal(f.session.subscribers.size, 0);
  // A child session event keeps its own sessionId and names its root.
  const child = f.session._emit({ type: 'text', text: 'e', sessionId: 'child' });
  assert.equal(child.sessionId, 'child');
  assert.equal(child.rootSessionId, 'remote-1');
  assert.equal(f.session._emit({ type: 'text', text: 'f', sessionId: 'remote-1' }).rootSessionId, undefined);
  assert.deepEqual(f.session.eventsSince(null, { limit: 2 }).events.map(event => event.seq), f.session.bufferedEvents().slice(0, 2).map(event => event.seq), 'a null cursor reads the buffer from its oldest retained event');
  assert.equal(lifecycle.length, 0);
});

test('eventsSince pages the in-memory buffer and serves older cursors from the durable store', async t => {
  const dir = tempDir(t);
  const store = new AcpStore({ storePath: join(dir, 'sessions.json') });
  const f = sessionFixture(t, { maxEvents: 3, eventStore: store, onEvent: event => { f.events.push(event); store.appendEvent(f.session.id, event); } });
  await f.session.start();
  for (let i = 0; i < 5; i++) f.session._emit({ type: 'text', text: 't' + i });
  assert.deepEqual(f.session.bufferedEvents().map(event => event.text), ['t2', 't3', 't4']);
  const memory = f.session.eventsSince({ generation: f.session.generation, seq: 4 }, { limit: 2 });
  assert.deepEqual(memory.events.map(event => event.text), ['t2', 't3']);
  assert.equal(memory.hasMore, true);
  assert.equal(memory.reset, false);
  assert.deepEqual(memory.cursor, { generation: f.session.generation, seq: 6 });
  // A cursor older than the buffer is answered from the store, which holds every event.
  const stored = f.session.eventsSince({ generation: f.session.generation, seq: 0 }, { limit: 2 });
  assert.deepEqual(stored.events.map(event => event.type), ['mode', 'session'], 'the mode is applied before the session is announced');
  assert.equal(stored.hasMore, true);
  assert.equal(stored.reset, false);
  assert.equal(stored.cursor.seq, 2);
  const next = f.session.eventsSince(stored.cursor, { limit: 2 });
  assert.deepEqual(next.events.map(event => event.text), ['t0', 't1']);
  assert.deepEqual(f.session.eventsSince(next.cursor, { limit: 2 }).events.map(event => event.text), ['t2', 't3']);
  const tail = f.session.eventsSince({ generation: f.session.generation, seq: 0 }, { limit: 2, tail: true });
  assert.deepEqual(tail.events.map(event => event.text), ['t3', 't4']);
  assert.equal(tail.hasEarlier, true);
  const before = f.session.eventsSince({ generation: f.session.generation, seq: 0 }, { beforeSeq: 4, limit: 10 });
  assert.deepEqual(before.events.map(event => event.text), [undefined, undefined, 't0']);
  const window = f.session.eventsSince({ generation: f.session.generation, seq: 0 }, { tail: true, limit: 2, turnWindow: { minTurns: 1 } });
  assert.deepEqual(window.events.map(event => event.text), ['t3', 't4']);
  const reset = f.session.eventsSince({ generation: 'previous', seq: 3 }, { limit: 10 });
  assert.equal(reset.reset, true);
  assert.deepEqual(reset.events.map(event => event.type), ['mode', 'session', 'text', 'text', 'text', 'text', 'text'], 'a new generation replays from the start');
  assert.throws(() => f.session.eventsSince('bad'), code('bad_cursor'));
  assert.throws(() => f.session.eventsSince({ generation: 'g', seq: 1.5 }), code('bad_cursor'));
  assert.throws(() => f.session.eventsSince({ seq: -1 }), code('bad_cursor'));
  const withoutStore = new AcpSession({ profile, maxEvents: 2 });
  withoutStore._emit({ type: 'text', text: 'a' });
  withoutStore._emit({ type: 'text', text: 'b' });
  withoutStore._emit({ type: 'text', text: 'c' });
  const older = withoutStore.eventsSince({ generation: withoutStore.generation, seq: 0 }, { limit: 10 });
  assert.deepEqual(older.events.map(event => event.text), ['b', 'c'], 'without a store only what is buffered is available');
  assert.equal(older.reset, false, 'and the reader is not told that older events exist');
  assert.equal(older.cursor.seq, 3);
  const fresh = new AcpSession({ profile });
  assert.deepEqual(fresh.eventsSince(null), { events: [], cursor: { generation: fresh.generation, seq: 0 }, reset: false, hasMore: false, hasEarlier: false, oldestSeq: null });
});

test('session updates become events only for announced tool calls and never after the session closed', async t => {
  const f = sessionFixture(t);
  await f.session.start();
  f.session._emitUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'unannounced', status: 'completed' }, { sessionId: 'remote-1' });
  assert.equal(f.session.bufferedEvents().length, 2, 'an update for a tool the session never announced is not an event');
  f.session._emitUpdate(null, {});
  f.session._emitUpdate({ sessionUpdate: 'tool_call', toolCallId: 'a', status: 'pending', title: 'Read' }, { sessionId: 'remote-1' });
  f.session._emitUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed' }, { sessionId: 'remote-1' });
  // A call the Agent makes with no prompt in flight is work it began: the turn it opens is written first, and
  // the call and its result belong to that turn.
  const agentTurn = f.session.bufferedEvents()[2];
  assert.deepEqual(f.session.bufferedEvents().slice(2).map(event => [event.type, event.status, event.turnId]),
    [['turn_start', undefined, agentTurn.turnId], ['tool_call', 'pending', agentTurn.turnId], ['tool_call_update', 'completed', agentTurn.turnId]]);
  for (let i = 0; i < 4097; i++) f.session.announcedToolCalls.add('c' + i);
  f.session._emitUpdate({ sessionUpdate: 'tool_call', toolCallId: 'b' });
  assert.equal(f.session.announcedToolCalls.has('a'), false, 'the announced-call set is bounded: the oldest id is dropped');
  assert.equal(f.session.announcedToolCalls.size, 4098);
  await f.session.close();
  // Closing the Session ends the turn the Agent had open, saying that closing it is how the turn ended.
  const ended = f.session.bufferedEvents().at(-1);
  assert.deepEqual([ended.type, ended.turnId, ended.initiator, ended.stopReason], ['stop', agentTurn.turnId, 'agent', 'closed']);
  const before = f.session.bufferedEvents().length;
  f.session._emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'late' } });
  assert.equal(f.session.bufferedEvents().length, before, 'nothing is journaled for a session that closed');
});

test('config, mode, commands and title updates keep the session projection in step with the adapter', async t => {
  const f = sessionFixture(t);
  await f.session.start();
  f.session._emit({ type: 'config', configOptions: [{ id: 'mode', category: 'mode', currentValue: 'bypassPermissions', options: [{ value: 'bypassPermissions', name: 'Bypass' }] }] });
  assert.equal(f.session.config.mode, 'bypassPermissions');
  assert.equal(f.session.config.modes.currentModeId, 'bypassPermissions');
  assert.deepEqual(f.session.config.modes.availableModes, [{ id: 'bypassPermissions', name: 'Bypass' }]);
  assert.equal(f.session.permissionMode, 'bypass');
  f.session._emit({ type: 'config', configOptions: [{ id: 'model', category: 'model', currentValue: 'm2', options: [{ value: 'm1' }, { value: 'm2' }] }] });
  assert.equal(f.session.config.model, 'm2');
  assert.equal(f.session.config.mode, 'bypassPermissions', 'a config update without a mode option leaves the mode alone');
  f.session._emit({ type: 'mode', currentModeId: 'plan' });
  assert.equal(f.session.config.modes.currentModeId, 'plan');
  assert.equal(f.session.permissionMode, 'plan');
  f.session._emit({ type: 'commands', commands: [{ name: '/init' }] });
  assert.deepEqual(f.session.commands, [{ name: '/init' }]);
  f.session._emit({ type: 'session_info', title: 'From adapter' });
  assert.equal(f.session.title, 'From adapter');
  assert.deepEqual(f.session.titleStatus, { outcome: 'confirmed', source: 'session_info' });
  // A child session's config or title is not this session's.
  f.session._emit({ type: 'session_info', title: 'Child', sessionId: 'child' });
  f.session._emit({ type: 'mode', currentModeId: 'x', sessionId: 'child' });
  f.session._emit({ type: 'config', configOptions: [], sessionId: 'child' });
  assert.equal(f.session.title, 'From adapter');
  assert.equal(f.session.config.mode, 'plan');
  const unstarted = sessionFixture(t).session;
  unstarted._emit({ type: 'mode', currentModeId: 'acceptEdits' });
  assert.deepEqual(unstarted.config.modes, { currentModeId: 'acceptEdits', availableModes: [] }, 'a mode reported before the adapter described its modes is kept with an empty list');
  unstarted._emit({ type: 'commands', commands: [{ name: '/x' }] });
  assert.deepEqual(unstarted.commands, [{ name: '/x' }]);
  const withoutSession = new AcpSession({ profile });
  withoutSession._emit({ type: 'commands', commands: [{ name: '/y' }], sessionId: 'child' });
  assert.deepEqual(withoutSession.commands, [{ name: '/y' }], 'commands of a child session are accepted before the root has an identity');
  const failing = sessionFixture(t, { onEvent() { throw new Error('disk full'); } });
  failing.session._emit({ type: 'text', text: 'x' });
  assert.equal(failing.session.persistenceError, 'disk full');
});

/* ------------------------------------------------------------------ *
 * AcpSession: start
 * ------------------------------------------------------------------ */

test('startup applies the requested permission, the requested model and the adapter workspace', async t => {
  const f = sessionFixture(t, { permission: 'bypass', model: 'm2', mcpServers: [{ name: 'm' }] });
  await f.session.start();
  assert.deepEqual(f.calls.modes, ['bypassPermissions']);
  assert.deepEqual(f.calls.configs, [{ id: 'model', value: 'm2' }]);
  assert.equal(f.session.remotePath, '/remote/repo');
  assert.equal(f.session.config.sessionId, 'remote-1');
  assert.equal(f.session.status, 'ready');
  assert.equal(f.session.permissionMode, 'bypass');
  assert.deepEqual(f.session.state().permissionStatus, { requested: 'bypass', supported: true, applied: true, modeId: 'bypassPermissions', effective: 'bypass' });
  const opened = f.events.find(event => event.type === 'session');
  assert.equal(opened.session.permission, 'bypass');
  assert.equal(opened.session.resumed, false);
  assert.equal(opened.session.remoteRuntimeDir, '~/.local/share/dsh-remote-acp/v1');
  assert.equal(opened.config.model, 'm2');
  const caseModel = sessionFixture(t, { model: 'M2' });
  await caseModel.session.start();
  assert.deepEqual(caseModel.calls.configs, [{ id: 'model', value: 'm2' }], 'a saved model whose advertised id changed case is matched to the advertised value');
  assert.equal(caseModel.session.config.model, 'm2');
  assert.equal(caseModel.events.some(event => event.type === 'notice'), false, 'no warning when the saved model was found');
  const resumedCase = sessionFixture(t, { resumeSessionId: 'remote-7', model: 'M2' });
  await resumedCase.session.start();
  assert.deepEqual(resumedCase.calls.configs, [{ id: 'model', value: 'm2' }], 'a resumed owner matches the saved model to the advertised value');
  const missing = sessionFixture(t, { model: 'm9' });
  await missing.session.start();
  assert.equal(missing.session.status, 'ready');
  assert.deepEqual(missing.calls.configs, [], 'an unavailable saved model is not forced on the Agent');
  assert.equal(missing.session.config.model, 'm1', 'the Agent current default is kept');
  const missingNotice = missing.events.find(event => event.type === 'notice');
  assert.equal(missingNotice?.severity, 'warning');
  assert.match(missingNotice.description, /m9/); assert.match(missingNotice.description, /m1/);
  const noModels = sessionFixture(t, { model: 'm1' }, { ready: Promise.resolve({ sessionId: 'r', sessionResponse: { sessionId: 'r', modes: f.sessionResponse().modes }, initialize: {} }) });
  await noModels.session.start();
  assert.equal(noModels.session.status, 'ready');
  assert.deepEqual(noModels.calls.configs, []);
  assert.match(noModels.events.find(event => event.type === 'notice')?.description || '', /m1/, 'an Agent without model selection starts on its default and says so');
  const resumed = sessionFixture(t, { resumeSessionId: 'remote-7' });
  await resumed.session.start();
  assert.equal(resumed.events.find(event => event.type === 'session').session.resumed, true);
  const modeless = sessionFixture(t, { modeId: 'plan' });
  await modeless.session.start();
  assert.deepEqual(modeless.calls.modes, ['plan'], 'an explicit mode wins over the requested permission');
});

test('a failing or slow start reports the adapter error, reclaims the connection and leaves the session in error', async t => {
  const refused = Promise.reject(Object.assign(new Error('session/new refused'), { code: 'protocol_error' }));
  refused.catch(() => {});
  const withStderr = sessionFixture(t, {}, { ready: refused });
  withStderr.session.lastStderr = 'stderr: adapter crashed';
  await assert.rejects(withStderr.session.start(), error => error.code === 'protocol_error' && error.message === 'session/new refused | adapter stderr: stderr: adapter crashed');
  assert.equal(withStderr.session.status, 'error');
  assert.equal(withStderr.session.lastError, 'session/new refused | adapter stderr: stderr: adapter crashed');
  assert.equal(withStderr.calls.closes, 1, 'the transport is closed after a failed start');
  const slow = sessionFixture(t, { startTimeoutMs: 20 }, { ready: new Promise(() => {}) });
  await assert.rejects(slow.session.start(), code('timeout'));
  assert.equal(slow.calls.closes, 2, 'a start that times out is closed at the timeout and again by the failure path');
  assert.equal(slow.session.status, 'error');
  assert.equal(slow.session.broker.pending.size, 0);
  const uncoded = Promise.reject(new Error('no code'));
  uncoded.catch(() => {});
  await assert.rejects(sessionFixture(t, {}, { ready: uncoded }).session.start(), error => error.code === 'start_failed' && error.message === 'no code');
});

test('a forked session confirms the source configuration before it becomes ready', async t => {
  const forkOptions = { forkSessionId: 'remote-1', forkConfig: { mode: 'plan', model: 'm2', reasoningEffort: 'low' }, permission: 'plan' };
  const f = sessionFixture(t, forkOptions);
  Object.defineProperty(f.controller, 'ready', { get: () => Promise.resolve({ sessionId: 'remote-2', sessionResponse: { sessionId: 'remote-2', modes: f.sessionResponse().modes, configOptions: f.advertised() }, initialize: ADAPTER_CAPS }) });
  await f.session.start();
  assert.deepEqual(f.calls.modes, ['plan']);
  assert.deepEqual(f.calls.configs, [{ id: 'model', value: 'm2' }, { id: 'effort', value: 'low' }]);
  assert.equal(f.session.permissionMode, 'plan');
  const sameMode = sessionFixture(t, { ...forkOptions, forkConfig: { mode: 'default' } });
  Object.defineProperty(sameMode.controller, 'ready', { get: () => Promise.resolve({ sessionId: 'remote-3', sessionResponse: { sessionId: 'remote-3', modes: sameMode.sessionResponse().modes, configOptions: sameMode.advertised() }, initialize: ADAPTER_CAPS }) });
  await sameMode.session.start();
  assert.deepEqual(sameMode.calls.modes, [], 'a source mode the fork already has is not sent again');
  assert.equal(sameMode.session.permissionMode, 'default');
  const sourceOnly = (t, forkConfig, extra = {}) => {
    const fixture = sessionFixture(t, { ...forkOptions, forkConfig }, extra);
    Object.defineProperty(fixture.controller, 'ready', { get: () => Promise.resolve({ sessionId: 'remote-4', sessionResponse: { sessionId: 'remote-4', modes: fixture.sessionResponse().modes, configOptions: fixture.advertised() }, initialize: ADAPTER_CAPS }) });
    return fixture;
  };
  const unconfirmed = sourceOnly(t, { mode: 'plan', model: 'm2', reasoningEffort: 'low' }, { setConfig: async () => ({ configOptions: unconfirmed.advertised() }) });
  await assert.rejects(unconfirmed.session.start(), error => error.code === 'fork_config_unconfirmed' && /was not confirmed/.test(error.message));
  await assert.rejects(sourceOnly(t, { model: 'm2' }).session.start(), error => error.code === 'fork_config_unconfirmed' && /Source mode is unconfirmed/.test(error.message));
  await assert.rejects(sourceOnly(t, { mode: 'plan', model: 'zzz' }).session.start(), code('bad_option'));
  const noModels = sourceOnly(t, { mode: 'plan', model: 'm2' }, { setConfig: undefined });
  Object.defineProperty(noModels.controller, 'ready', { get: () => Promise.resolve({ sessionId: 'remote-5', sessionResponse: { sessionId: 'remote-5', modes: noModels.sessionResponse().modes }, initialize: ADAPTER_CAPS }) });
  await assert.rejects(noModels.session.start(), error => error.code === 'fork_config_unconfirmed' && /Fork did not advertise model/.test(error.message));
  const noReasoning = sourceOnly(t, { mode: 'plan', reasoningEffort: 'low' }, { setConfig: undefined });
  Object.defineProperty(noReasoning.controller, 'ready', { get: () => Promise.resolve({ sessionId: 'remote-6', sessionResponse: { sessionId: 'remote-6', modes: noReasoning.sessionResponse().modes, configOptions: [noReasoning.advertised()[1]] }, initialize: ADAPTER_CAPS }) });
  await assert.rejects(noReasoning.session.start(), error => error.code === 'fork_config_unconfirmed' && /Fork did not advertise reasoningEffort/.test(error.message));
  for (const sessionId of ['remote-1', 5, '']) {
    const invalid = sessionFixture(t, forkOptions);
    Object.defineProperty(invalid.controller, 'ready', { get: () => Promise.resolve({ sessionId, sessionResponse: { sessionId }, initialize: ADAPTER_CAPS }) });
    await assert.rejects(invalid.session.start(), code('fork_invalid_response'));
    assert.equal(invalid.calls.disposes, 1, 'a fork that is not a new session is disposed, never closed');
    assert.equal(invalid.calls.closes, 0);
  }
  const interrupted = sourceOnly(t, { mode: 'plan', model: 'm2' }, { setConfig: async () => { throw new Error('cut'); } });
  await assert.rejects(interrupted.session.start(), /cut/);
  assert.equal(interrupted.calls.disposes, 1);
  const slowFork = sourceOnly(t, { mode: 'plan', model: 'm2' }, { setMode: () => new Promise(() => {}) });
  slowFork.session.startTimeoutMs = 20;
  await assert.rejects(slowFork.session.start(), code('timeout'));
  assert.equal(slowFork.calls.closes, 0, 'a fork timeout leaves disposal to the outer failure path');
  assert.equal(slowFork.calls.disposes, 1);
  const closedFork = sourceOnly(t, { mode: 'default', model: 'm2', reasoningEffort: 'low' }, { setConfig: async (id, value) => { closedFork.session.closed = true; return { configOptions: closedFork.advertised() }; } });
  await assert.rejects(closedFork.session.start(), code('fork_config_unconfirmed'));
});

test('an agent that keeps its own approval policy is never given a mode', async t => {
  const pi = sessionFixture(t, { agent: 'pi', permission: 'bypass', forkSessionId: 'remote-1', forkConfig: { mode: 'bypassPermissions' } },
    { ready: Promise.resolve({ sessionId: 'pi-child', sessionResponse: { sessionId: 'pi-child', _meta: { pi: { commands: [{ name: '/pi' }] } } }, initialize: {} }) });
  await pi.session.start();
  assert.deepEqual(pi.calls.modes, []);
  assert.deepEqual(pi.session.commands, [{ name: '/pi' }], 'Pi reports its commands in its session metadata');
  assert.equal(pi.session.permissionMode, 'default');
  assert.deepEqual(pi.session.state().permissionStatus, { requested: 'bypass', supported: false, applied: false, effective: 'default' });
  const trae = sessionFixture(t, { agent: 'traecli', permission: 'default' }, { ready: Promise.resolve({ sessionId: 'trae', sessionResponse: { sessionId: 'trae' }, initialize: {} }) });
  await trae.session.start();
  assert.deepEqual(trae.calls.modes, []);
  assert.equal(trae.session.permissionMode, 'default');
  const traeBypass = sessionFixture(t, { agent: 'traecli', permission: 'bypass' });
  await traeBypass.session.start();
  assert.deepEqual(traeBypass.calls.modes, ['bypassPermissions'], 'TRAE is given a mode once one is requested');
  const noProtocolCwd = sessionFixture(t, { agent: 'traecli', permission: 'default' }, { ready: Promise.resolve({ sessionId: 'r', sessionResponse: { sessionId: 'r' }, initialize: {} }) });
  await noProtocolCwd.session.start();
  assert.equal(noProtocolCwd.session.remotePath, '/remote');
});

/* ------------------------------------------------------------------ *
 * AcpSession: permissions and forms
 * ------------------------------------------------------------------ */

test('permission requests wait for an answer, are auto-approved only in bypass mode and are cancelled with the session', async t => {
  const f = sessionFixture(t);
  await f.session.start();
  const pending = f.session.handlePermissionRequest({ sessionId: 'remote-1', toolCall: { toolCallId: 'c' }, options: [{ optionId: 'a', kind: 'allow_once' }, { optionId: 'r', kind: 'reject_once' }] }, 'perm-1');
  assert.equal(f.session.broker.list().length, 1);
  assert.equal(f.session.state().pendingPermissions[0].requestId, 'perm-1');
  assert.equal(f.events.at(-1).type, 'permission');
  await assert.rejects(f.session.permission({ requestId: 'perm-1', optionId: 'zzz' }), code('bad_option'));
  await assert.rejects(f.session.permission({ requestId: 'missing', optionId: 'a' }), code('permission_not_found'));
  await assert.rejects(f.session.permission({ optionId: 'a' }), code('bad_request'));
  assert.deepEqual(await f.session.permission({ requestId: 'perm-1', cancelled: true }), { requestId: 'perm-1', outcome: 'cancelled', ok: true });
  assert.deepEqual(await pending, { outcome: { outcome: 'cancelled' } });
  assert.equal(f.events.at(-1).type, 'permission_resolved');
  const second = f.session.handlePermissionRequest({ options: [{ optionId: 'a', kind: 'allow_once' }] }, 'perm-2');
  assert.deepEqual(await f.session.permission({ requestId: 'perm-2', optionId: 'a' }), { requestId: 'perm-2', optionId: 'a', outcome: 'selected', ok: true });
  assert.equal((await second).outcome.optionId, 'a');
  // Bypass answers by itself, and records which option it chose.
  await f.session.setMode('bypassPermissions');
  const auto = f.session.handlePermissionRequest({ options: [{ optionId: 'allow', kind: 'allow_always' }] }, 'perm-3');
  assert.equal((await auto).outcome.optionId, 'allow');
  assert.equal(f.events.at(-1).autoResolved, true);
  assert.equal(f.events.at(-1).resolvedOptionId, 'allow');
  const refused = await f.session.handlePermissionRequest({ options: [{ optionId: 'no', kind: 'reject_once' }] }, 'perm-4');
  assert.deepEqual(refused, { outcome: { outcome: 'cancelled' } });
  assert.equal(f.session.broker.list().length, 0);
  await f.session.close();
  assert.deepEqual(await f.session.handlePermissionRequest({}, 'late'), { outcome: { outcome: 'cancelled' } });
  const forking = sessionFixture(t);
  forking.session.forking = true;
  assert.deepEqual(await forking.session.handlePermissionRequest({}, 'x'), { outcome: { outcome: 'cancelled' } });
  const startingFork = sessionFixture(t, { forkSessionId: 'r' });
  startingFork.session.status = 'starting';
  assert.deepEqual(await startingFork.session.handlePermissionRequest({}, 'x'), { outcome: { outcome: 'cancelled' } });
});

test('form requests are admitted only in the supported subset and resolved by an explicit answer', async t => {
  const f = sessionFixture(t);
  await f.session.start();
  assert.deepEqual(await f.session.handleElicitationRequest({ mode: 'url', message: 'open' }, 'url-1'), { action: 'decline' });
  assert.equal(f.events.at(-2).reason, 'Only form elicitation is supported; URL requests are never auto-approved');
  assert.equal(f.events.at(-2).supported, false);
  assert.equal(f.events.at(-1).type, 'elicitation_resolved');
  const schema = { type: 'object', properties: { name: { type: 'string' } } };
  await f.session.handleElicitationRequest({ mode: 'form', requestedSchema: { type: 'object', patternProperties: {} } }, 'form-bad');
  assert.match(f.events.at(-2).reason, /Unsupported object schema/);
  const abort = new AbortController();
  const pending = f.session.handleElicitationRequest({ mode: 'form', message: 'Who?', requestedSchema: schema, sessionId: 'remote-1', toolCallId: 'c1', requestId: 'scope' }, 'form-1', abort.signal);
  await assert.rejects(f.session.handleElicitationRequest({ mode: 'form', requestedSchema: schema }, 'form-1'), code('elicitation_conflict'));
  const shown = f.session.state().pendingElicitations[0];
  assert.equal(shown.requestId, 'form-1');
  assert.equal(shown.message, 'Who?');
  assert.equal(shown.scopeRequestId, 'scope');
  assert.equal(shown.toolCallId, 'c1');
  assert.equal(shown.supported, true);
  await assert.rejects(f.session.elicitation({ requestId: 'form-1', action: 'explode' }), code('bad_request'));
  await assert.rejects(f.session.elicitation({ requestId: 'form-1' }), code('bad_request'));
  await assert.rejects(f.session.elicitation({ requestId: 'missing', action: 'accept' }), code('elicitation_not_found'));
  await assert.rejects(f.session.elicitation({ requestId: 'form-1', action: 'accept', content: { other: 1 } }), code('invalid_elicitation_content'));
  assert.deepEqual(await f.session.elicitation({ requestId: 'form-1', action: 'accept', content: { name: 'Ada' } }), { ok: true, requestId: 'form-1', action: 'accept' });
  assert.deepEqual(await pending, { action: 'accept', content: { name: 'Ada' } });
  assert.equal(f.session.pendingElicitations.size, 0);
  assert.equal(f.session._resolveElicitation('form-1', { action: 'cancel' }), false);
  const aborted = new AbortController();
  const cancelled = f.session.handleElicitationRequest({ mode: 'form', requestedSchema: schema }, 'form-2', aborted.signal);
  aborted.abort();
  assert.deepEqual(await cancelled, { action: 'cancel' });
  assert.equal(f.events.at(-1).reason, 'Request aborted');
  const declined = f.session.handleElicitationRequest({ mode: 'form', requestedSchema: schema }, 'form-3');
  await assert.rejects(f.session.elicitation({ requestId: 'form-3', action: 'nope' }), code('bad_request'));
  await f.session.elicitation({ requestId: 'form-3', action: 'decline' });
  assert.deepEqual(await declined, { action: 'decline' });
  const forking = sessionFixture(t);
  forking.session.forking = true;
  assert.deepEqual(await forking.session.handleElicitationRequest({ mode: 'form', requestedSchema: schema }, 'x'), { action: 'decline' });
  const closed = sessionFixture(t);
  closed.session.closed = true;
  assert.deepEqual(await closed.session.handleElicitationRequest({ mode: 'form', requestedSchema: schema }, 'x'), { action: 'decline' });
  assert.equal(closed.session._cancelElicitations(), 0);
  const generated = sessionFixture(t);
  const open = generated.session.handleElicitationRequest({ mode: 'form', requestedSchema: schema });
  assert.equal(generated.session.state().pendingElicitations[0].requestId.startsWith('elicit-'), true, 'an unidentified request gets a generated id');
  assert.equal(generated.session._cancelElicitations('Shutting down'), 1);
  assert.deepEqual(await open, { action: 'cancel' });
  assert.equal(generated.session.events.at(-1).reason, 'Shutting down');
});

/* ------------------------------------------------------------------ *
 * AcpSession: titles
 * ------------------------------------------------------------------ */

test('titles are confirmed by the adapter, queued one after another and never claimed after a timeout', async t => {
  const f = sessionFixture(t, { titleStatus: { outcome: 'confirmed', timeout: true } });
  assert.equal(f.session.titleBlocked, true);
  await assert.rejects(f.session.setTitle('x'), code('not_ready'));
  await f.session.start();
  await assert.rejects(f.session.setTitle('   '), code('bad_title'));
  await assert.rejects(f.session.setTitle('x'), error => error.code === 'title_outcome_unknown' && error.titleStatus.timeout === true);
  f.session.titleBlocked = false;
  const slow = sessionFixture(t, { startTimeoutMs: 20 }, { setTitle: () => new Promise(() => {}) });
  await slow.session.start();
  await assert.rejects(slow.session.setTitle('slow'), error => error.code === 'timeout' && error.titleStatus.outcome === 'unknown' && error.titleStatus.timeout === true);
  assert.equal(slow.session.titleBlocked, true);
  assert.equal(slow.session.title, null);
  await assert.rejects(slow.session.setTitle('again'), error => error.code === 'title_outcome_unknown' && error.titleStatus.outcome === 'unknown');
  assert.equal(slow.session.titlePending, 0, 'a queued rename that is not sent does not stay pending');
  // A rename already waiting behind the one that timed out is dropped as well.
  const blocked = sessionFixture(t, { startTimeoutMs: 20 }, { setTitle: () => new Promise(() => {}) });
  await blocked.session.start();
  const timedOut = blocked.session.setTitle('first');
  const dropped = blocked.session.setTitle('second');
  await assert.rejects(timedOut, code('timeout'));
  await assert.rejects(dropped, error => error.code === 'title_outcome_unknown' && /queued rename not sent/.test(error.message) && error.titleStatus.timeout === true);
  assert.equal(blocked.session.titlePending, 0);
  assert.equal(blocked.session.title, null);
  const unconfirmed = sessionFixture(t, {}, { setTitle: async () => ({}) });
  await unconfirmed.session.start();
  await assert.rejects(unconfirmed.session.setTitle('x'), error => error.code === 'title_unconfirmed' && error.titleStatus.outcome === 'unknown');
  const failing = sessionFixture(t, { title: 'Old', persistMetadata() { throw new Error('no disk'); } }, { setTitle: async () => { throw new Error('rpc down'); } });
  await failing.session.start();
  await assert.rejects(failing.session.setTitle('New'), error => error.code === undefined && error.titleStatus.outcome === 'unknown' && error.titleStatus.previous === 'Old');
  assert.equal(failing.session.title, 'Old');
  assert.equal(failing.session.persistenceError, 'no disk');
  // A title the adapter confirmed but the Host could not persist is reported as unknown, not confirmed.
  const persistFails = sessionFixture(t, { persistMetadata() { throw new Error('no disk'); } });
  await persistFails.session.start();
  await assert.rejects(persistFails.session.setTitle('Kept'), error => error.message === 'no disk' && error.titleStatus.outcome === 'unknown' && error.titleStatus.remoteTitle === 'Kept' && error.titleStatus.persistenceFailed === true);
  assert.equal(persistFails.session.title, null);
  assert.equal(persistFails.session.persistenceError, 'no disk');
  // A rename still queued when the session closes is not sent.
  let confirmTitle;
  const closing = sessionFixture(t, {}, { setTitle: () => new Promise(resolve => { confirmTitle = resolve; }) });
  await closing.session.start();
  const sent = closing.session.setTitle('Sent');
  const queuedTitle = closing.session.setTitle('Queued');
  await tick();
  closing.session.closed = true;
  confirmTitle({ title: 'Sent' });
  await sent;
  await assert.rejects(queuedTitle, code('closed'));
  assert.equal(closing.session.title, 'Sent');
  assert.equal(closing.session.titlePending, 0);
  await assert.rejects(closing.session.setTitle('late'), code('not_ready'));
  const unsupported = sessionFixture(t, {}, { setTitle: undefined });
  await unsupported.session.start();
  await assert.rejects(unsupported.session.setTitle('x'), code('title_unsupported'));
  const noTitle = sessionFixture(t, {}, { ready: Promise.resolve({ sessionId: 'r', sessionResponse: { sessionId: 'r', modes: closing.sessionResponse().modes }, initialize: { agentCapabilities: { sessionCapabilities: {} } } }) });
  await noTitle.session.start();
  await assert.rejects(noTitle.session.setTitle('x'), code('title_unsupported'));
  const queue = sessionFixture(t);
  await queue.session.start();
  const [a, b] = await Promise.all([queue.session.setTitle('First'), queue.session.setTitle('Second')]);
  assert.equal(a.previous, null);
  assert.equal(b.previous, 'First');
  assert.deepEqual(queue.calls.titles, ['First', 'Second']);
  assert.equal(queue.session.title, 'Second');
  assert.equal(queue.session.titlePending, 0);
  assert.deepEqual(queue.session.state().titleStatus, { outcome: 'confirmed', previous: 'First', requested: 'Second' });
});

/* ------------------------------------------------------------------ *
 * AcpSession: prompts, queue and steering
 * ------------------------------------------------------------------ */

test('prompts are validated and prepared as content blocks the adapter advertised', async t => {
  const f = sessionFixture(t);
  await f.session.start();
  const prepared = f.session.preparePrompt('hello', { attachments: [
    { type: 'text', text: 'note' },
    { name: 'notes.txt', text: 'body', mimeType: 'text/plain' },
    { uri: 'file:///ref', name: 'ref', mimeType: 'text/plain' },
    { type: 'image', mimeType: 'image/png', data: 'AA', name: 'shot.png' },
    { type: 'audio', mimeType: 'audio/wav', data: 'AA' },
  ] });
  assert.deepEqual(prepared.prompt, [
    { type: 'text', text: 'hello' }, { type: 'text', text: 'note' },
    { type: 'resource', resource: { uri: 'attachment:notes.txt', mimeType: 'text/plain', text: 'body' } },
    { type: 'resource_link', uri: 'file:///ref', name: 'ref', mimeType: 'text/plain' },
    { type: 'image', mimeType: 'image/png', data: 'AA', name: 'shot.png' },
    { type: 'audio', mimeType: 'audio/wav', data: 'AA' },
  ]);
  assert.deepEqual(prepared.attachments.map(item => [item.type, item.name, item.mimeType]), [['text', 'attachment', ''], ['resource', 'notes.txt', 'text/plain'], ['resource_link', 'ref', 'text/plain'], ['image', 'shot.png', 'image/png'], ['audio', 'attachment', 'audio/wav']]);
  assert.equal(f.session.preparePrompt('x', { attachments: [{ uri: 'file:///a', name: 'a', remotePath: '/a', size: 3 }] }).attachments[0].remotePath, '/a');
  assert.deepEqual(f.session.preparePrompt('x', { attachments: [] }).prompt, 'x', 'a plain message stays a string on the wire');
  assert.equal(f.session.preparePrompt(null, { attachments: [{ type: 'text', text: 'only' }] }).value, '');
  await assert.rejects(f.session.prompt('   '), code('empty_prompt'));
  assert.throws(() => f.session.preparePrompt('x', { attachments: 'x' }), code('bad_attachment'));
  assert.throws(() => f.session.preparePrompt('x', { attachments: [null] }), code('bad_attachment'));
  assert.throws(() => f.session.preparePrompt('x', { attachments: [{ type: 'text', text: 5 }] }), code('bad_attachment'));
  assert.throws(() => f.session.preparePrompt('x', { attachments: [{ type: 'video' }] }), error => error.code === 'attachment_unsupported' && /video/.test(error.message));
  assert.throws(() => f.session.preparePrompt('x', { attachments: [{ type: 'image' }] }), code('bad_attachment'));
  assert.throws(() => f.session.preparePrompt('x', { attachments: [{ type: 'audio', mimeType: 'a/wav', data: 5 }] }), code('bad_attachment'));
  assert.deepEqual(f.session.preparePrompt('x', { attachments: [{ text: 'x', uri: '' }] }).prompt[1], { type: 'resource', resource: { uri: 'attachment:text', mimeType: 'text/plain', text: 'x' } }, 'an unnamed text attachment gets a generated identity');
  assert.deepEqual(JSON.parse(JSON.stringify(f.session.preparePrompt('x', { attachments: [{ uri: 'u', text: 5, name: 'n' }] }).prompt[1])), { type: 'resource_link', uri: 'u', name: 'n' }, 'a reference with only a uri links to it');
  assert.throws(() => f.session.preparePrompt('x', { attachments: [{ uri: '' }] }), error => error.code === 'attachment_unsupported' && /path/.test(error.message));
  assert.throws(() => f.session.preparePrompt('x', { attachments: [{ type: 'resource', resource: {} }] }), code('bad_attachment'));
  assert.throws(() => f.session.preparePrompt('x', { attachments: [{ type: 'resource', resource: { uri: 'u', text: 5, blob: 5 } }] }), code('bad_attachment'));
  assert.throws(() => f.session.preparePrompt('x', { attachments: [{ type: 'resource_link' }] }), code('bad_attachment'));
  assert.deepEqual(f.session.preparePrompt('', { attachments: [{ type: 'resource', resource: { uri: 'u', mimeType: 'a/b', blob: 'AA' } }] }).prompt, [{ type: 'resource', resource: { uri: 'u', mimeType: 'a/b', blob: 'AA' } }]);
  assert.equal(f.session.preparePrompt(42).value, '42');
  assert.throws(() => f.session.preparePrompt('x', { attachments: [{ type: 'text', text: 'x'.repeat(80 * 1024 * 1024 + 10) }] }), code('attachment_too_large'));
  const limited = sessionFixture(t, {}, { ready: Promise.resolve({ sessionId: 'r', sessionResponse: { sessionId: 'r', modes: f.sessionResponse().modes }, initialize: { agentCapabilities: { promptCapabilities: {} } } }) });
  await limited.session.start();
  assert.throws(() => limited.session.preparePrompt('x', { attachments: [{ type: 'image', mimeType: 'image/png', data: 'AA' }] }), code('attachment_unsupported'));
  assert.throws(() => limited.session.preparePrompt('x', { attachments: [{ uri: 'file:///a' }] }), code('attachment_unsupported'));
  assert.throws(() => limited.session.preparePrompt('x', { attachments: [{ type: 'audio', mimeType: 'a', data: 'AA' }] }), code('attachment_unsupported'));
  // Queue previews are bounded.
  const preview = sessionFixture(t);
  await preview.session.start();
  const turn = preview.session.prompt('active');
  const long = 'q'.repeat(5000);
  await preview.session.queue(long, { attachments: [{ type: 'text', text: 'a'.repeat(300), name: 'n'.repeat(300) }, { type: 'text', text: 'b', mimeType: 'm'.repeat(200), remotePath: '/r'.repeat(600), size: 1 }, { type: 'text', text: 'c' }] });
  const [message] = preview.session.queuedMessages();
  assert.equal(message.text.length, 4096);
  assert.equal(message.textTruncated, true);
  assert.equal(message.attachments.length, 3);
  assert.equal(message.attachments[0].name.length, 256);
  assert.equal(message.attachments[1].mimeType.length, 128);
  assert.equal(message.attachments[1].remotePath.length, 1024);
  assert.equal(message.attachmentsTruncated, true);
  preview.gates[0].resolve(done('end_turn'));
  await turn;
  // Display names belong to the journal; the adapter's prompt carries the image without one.
  const shot = sessionFixture(t);
  await shot.session.start();
  const shotTurn = shot.session.prompt('look', { attachments: [{ type: 'image', mimeType: 'image/png', data: 'AA', name: 'shot.png' }] });
  await tick();
  assert.deepEqual(shot.calls.prompts[0], [{ type: 'text', text: 'look' }, { type: 'image', mimeType: 'image/png', data: 'AA' }]);
  assert.equal(shot.session.bufferedEvents().find(event => event.type === 'user_message').attachments[0].name, 'shot.png', 'the journal keeps the display name');
  shot.gates[0].resolve(done('end_turn'));
  await shotTurn;
});

test('a prompt completes a turn, and a queued prompt follows it in order', async t => {
  const f = sessionFixture(t);
  await f.session.start();
  const lifecycle = [];
  f.session.subscribeTurnLifecycle(event => lifecycle.push([event.type, event.content]));
  const first = f.session.prompt('one', { requestId: 'req-1' });
  const second = f.session.prompt('two');
  await tick();
  assert.equal(f.calls.prompts.length, 1);
  assert.equal(f.session.state().status, 'prompting');
  assert.equal(f.session.state().pendingTurns, 2);
  assert.equal(f.session.busy, true);
  assert.deepEqual(f.session.queuedMessages().map(message => message.text), ['two']);
  assert.deepEqual(lifecycle[0], ['turn_start', [{ type: 'text', text: 'one' }]]);
  f.gates[0].resolve(done('end_turn'));
  const firstResult = await first;
  assert.deepEqual(firstResult, { turnId: firstResult.turnId, requestId: 'req-1', stopReason: 'end_turn', response: { stopReason: 'end_turn' } });
  assert.equal(f.events.find(event => event.type === 'turn_start').turnId, firstResult.turnId);
  await tick();
  assert.equal(f.calls.prompts.length, 2);
  assert.deepEqual(lifecycle.map(event => event[0]), ['turn_start', 'turn_start']);
  f.gates[1].resolve(done('end_turn'));
  await second;
  await tick();
  assert.equal(f.session.state().status, 'ready');
  assert.equal(f.session.pendingTurns, 0);
  assert.equal(f.session.requests.get('req-1').status, 'completed');
  assert.deepEqual(f.session.requests.get('req-1').result.stopReason, 'end_turn');
  assert.deepEqual(f.events.filter(event => event.type === 'stop').map(event => [event.stopReason, event.busy, event.submitted]), [['end_turn', true, true], ['end_turn', false, true]]);
  // The same request id is acknowledged as a duplicate instead of running again.
  assert.equal((await f.session.prompt('one', { requestId: 'req-1' })).deduplicated, true);
  assert.equal(f.events.at(-1).type, 'request_ack');
  assert.equal(f.events.at(-1).delivery, 'accepted');
  assert.equal(f.calls.prompts.length, 2);
  await assert.rejects(f.session.steer('x', { requestId: 'req-1' }), code('request_conflict'));
  await assert.rejects(f.session.queue('x', { requestId: 'req-1' }), code('request_conflict'));
  f.session.requests.set('req-9', { requestId: 'req-9', kind: 'prompt', status: 'unknown' });
  await assert.rejects(f.session.prompt('x', { requestId: 'req-9' }), code('request_outcome_unknown'));
  await f.session.close();
  await assert.rejects(f.session.prompt('x'), code('closed'));
  const idle = sessionFixture(t);
  await assert.rejects(idle.session.prompt('x'), code('not_ready'));
  idle.session.status = 'error';
  idle.session.lastError = 'broken';
  await assert.rejects(idle.session.prompt('x'), error => error.code === 'session_error' && error.message === 'broken');
  const forked = sessionFixture(t, { forkSessionId: 'r' });
  forked.session.forking = true;
  for (const action of [() => forked.session.prompt('x'), () => forked.session.queue('x'), () => forked.session.steer('x'), () => forked.session.setTitle('x'), () => forked.session.cancel(),
    () => forked.session.setConfig('model', 'm1'), () => forked.session.setMode('plan'), () => forked.session.dispose(), () => forked.session.close()]) {
    await assert.rejects(action(), code('fork_busy'));
  }
});

test('TTFT is the wait for the first streamed thought or text chunk, and an all-at-once message has none', async t => {
  const f = sessionFixture(t);
  await f.session.start();
  const first = f.session.prompt('first');
  await tick();
  await new Promise(resolve => setTimeout(resolve, 20));
  f.session._emitUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } }, { sessionId: 'remote-1' });
  const firstStart = f.events.find(event => event.type === 'turn_start');
  const thought = f.events.at(-1);
  await new Promise(resolve => setTimeout(resolve, 20));
  f.session._emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'an answer' } }, { sessionId: 'remote-1' });
  const text = f.events.at(-1);
  f.gates[0].resolve(done('end_turn'));
  await first;
  await tick();
  const stop = f.events.findLast(event => event.type === 'stop');
  assert.ok(stop.ttftMs >= 15, 'measured from turn_start to the first thought chunk');
  assert.ok(stop.ttftMs <= thought.ts - firstStart.ts, 'the first thought chunk is the first token, not the later answer');
  assert.ok(stop.ttftMs < text.ts - firstStart.ts, 'the later text chunk did not move the reading');
  assert.equal(f.events.find(event => event.type === 'thought').ttftMs, undefined, 'the reading lives on the stop, not as a new journal event');
  const second = f.session.prompt('second');
  await tick();
  f.session._emitUpdate({ sessionUpdate: 'agent_message', content: [{ type: 'text', text: 'whole answer at once' }] }, { sessionId: 'remote-1' });
  f.gates[1].resolve(done('end_turn'));
  await second;
  const stops = f.events.filter(event => event.type === 'stop');
  assert.equal(stops.at(-1).ttftMs, undefined, 'a full message arriving at the end is not a first-token arrival');
});

test('a failed turn ends the session unless the adapter gave a definitive answer', async t => {
  const rpc = sessionFixture(t);
  await rpc.session.start();
  const failed = rpc.session.prompt('x');
  rpc.gates[0].reject(new RequestError(-32603, 'tool crashed'));
  await assert.rejects(failed, /tool crashed/);
  await tick();
  assert.equal(rpc.session.status, 'ready', 'a JSON-RPC error is a definitive turn result');
  assert.equal(rpc.session.state().lifecycle, 'active');
  assert.equal(rpc.calls.disposes, 0);
  assert.equal(rpc.events.at(-1).type, 'stop');
  const queuedBehind = rpc.session.prompt('after failure');
  await tick();
  rpc.gates[1].resolve(done('end_turn'));
  assert.equal((await queuedBehind).stopReason, 'end_turn');
  const broken = sessionFixture(t);
  await broken.session.start();
  const lost = broken.session.prompt('x', { requestId: 'lost-1' });
  const behind = broken.session.prompt('never sent');
  await tick();
  broken.gates[0].reject(new Error('socket hang up'));
  await assert.rejects(lost, /socket hang up/);
  assert.deepEqual(await behind, { turnId: (await behind).turnId, requestId: undefined, stopReason: 'cancelled', response: null }, 'a queued message that was never sent is cancelled, not failed');
  assert.equal(broken.events.find(event => event.type === 'error' && event.fatal === false && event.code === 'cancelled').message, 'Previous turn outcome unknown');
  await tick();
  assert.equal(broken.session.status, 'error');
  assert.equal(broken.calls.disposes, 1, 'an ambiguous transport failure disposes the adapter');
  assert.equal(broken.session.requests.get('lost-1').status, 'unknown');
  assert.equal(broken.events.find(event => event.type === 'error').code, 'prompt_failed');
  const malformed = sessionFixture(t);
  await malformed.session.start();
  const turn = malformed.session.prompt('x');
  await tick();
  malformed.gates[0].reject(new RequestError(-32600, 'malformed'));
  await assert.rejects(turn, /malformed/);
  await tick();
  assert.equal(malformed.session.status, 'error');
  const timeout = sessionFixture(t, { promptTimeoutMs: 20 });
  await timeout.session.start();
  await assert.rejects(timeout.session.prompt('x'), code('timeout'));
  await tick();
  assert.equal(timeout.session.status, 'error');
  const promptLess = sessionFixture(t, {}, { prompt: undefined });
  await promptLess.session.start();
  await assert.rejects(promptLess.session.prompt('x'), TypeError);
  // The adapter itself reporting a fatal transport loss ends the active turn the same way.
  // Over the real transport, an adapter that exits mid-turn is a fatal loss: the turn fails for good, queued work is
  // cancelled and pending questions are withdrawn.
  const transport = sdkFixture({ 'session/prompt': () => new Promise(() => {}), 'session/set_mode': () => ({}) });
  const adapter = adapterFixture();
  const droppedEvents = [];
  const dropped = new AcpSession({ profile, agent: 'claude', cwd: tempDir(t), remotePath: '/remote', permission: 'plan', startTimeoutMs: 1000, sdk: transport.sdk, protocol: 1,
    spawn: () => { setImmediate(() => adapter.stderr.write('[dsh-acp-runtime] {"type":"ready","cwd":"/remote/repo"}\n')); return adapter; }, onEvent: event => droppedEvents.push(event) });
  await dropped.start();
  assert.equal(dropped.remotePath, '/remote/repo');
  const droppedTurn = dropped.prompt('x', { requestId: 'dropped' });
  droppedTurn.catch(() => {});
  const droppedQueued = dropped.prompt('y');
  const droppedPermission = dropped.handlePermissionRequest({ options: [{ optionId: 'a', kind: 'allow_once' }] }, 'dp');
  await tick();
  adapter.stderr.write('warning: adapter unhappy\n');
  assert.equal(dropped.lastStderr.endsWith('warning: adapter unhappy\n'), true, 'adapter stderr is retained for error reports');
  // The adapter's notification handler, as the transport registers it.
  transport.handlers.notifications['session/update']({ params: { sessionId: 'remote-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'partial' } } } });
  assert.deepEqual(await transport.handlers.requests['elicitation/create']({ params: { mode: 'url' }, requestId: 'url' }), { action: 'decline' });
  adapter.emit('exit', 1, null);
  await assert.rejects(droppedTurn, error => error.code === 'adapter_exit' && /code=1/.test(error.message));
  assert.equal((await droppedQueued).stopReason, 'cancelled');
  assert.deepEqual(await droppedPermission, { outcome: { outcome: 'cancelled' } });
  assert.equal(dropped.status, 'error');
  assert.match(dropped.lastError, /adapter unhappy/);
  assert.equal(droppedEvents.at(-1).fatal, true);
  assert.equal(droppedEvents.at(-1).code, 'adapter_exit');
  assert.equal(dropped.requests.get('dropped').status, 'unknown');
  assert.deepEqual(droppedEvents.filter(event => event.native === 'agent_message_chunk').map(event => event.text), ['partial'], 'updates from the adapter are journaled like any other');
  assert.equal(droppedEvents.find(event => event.native === 'agent_message_chunk').sessionId, 'remote-1');
  await dropped.close();
  const emitted = droppedEvents.length;
  adapter.emit('exit', 1, null);
  await tick();
  assert.equal(droppedEvents.length, emitted, 'a report after the session closed changes nothing');
});

test('queued work is admitted with a receipt, can be rewritten or removed, and is never resent', async t => {
  const f = sessionFixture(t);
  await f.session.start();
  const active = f.session.prompt('active', { requestId: 'active' });
  await tick();
  const receipt = await f.session.queue('queued one', { requestId: 'q1' });
  assert.deepEqual(receipt, { accepted: true, outcome: 'queued', delivery: 'queued', requestId: 'q1', turnId: receipt.turnId });
  assert.equal((await f.session.queue('queued one', { requestId: 'q1' })).deduplicated, true);
  await assert.rejects(f.session.queue('different', { requestId: 'q1' }), code('request_conflict'));
  await assert.rejects(f.session.queue('x', { requestId: 'r'.repeat(201) }), code('bad_request'));
  f.session.requests.set('q9', { requestId: 'q9', kind: 'queue', fingerprint: fingerprint('x') });
  await assert.rejects(f.session.queue('x', { requestId: 'q9' }), code('request_outcome_unknown'));
  f.session.requests.set('q8', { requestId: 'q8', kind: 'queue', fingerprint: 'other' });
  await assert.rejects(f.session.queue('x', { requestId: 'q8' }), code('request_conflict'));
  // An attachment changed after admission does not change the admitted work.
  const attachments = [{ type: 'text', text: 'original' }];
  await f.session.queue('with attachment', { requestId: 'q2', attachments });
  attachments[0].text = 'mutated';
  await tick();
  assert.equal(f.session.turnQueue[1].prompt[1].text, 'original');
  assert.deepEqual((await f.session.queue('with attachment', { requestId: 'q2', attachments: [{ type: 'text', text: 'original' }] })).deduplicated, true);
  const rewritten = await f.session.updateQueued({ targetRequestId: 'q1', text: 'rewritten' });
  assert.deepEqual(rewritten, { updated: true, targetRequestId: 'q1', requestId: 'q1', turnId: receipt.turnId });
  assert.equal((await f.session.updateQueued({ targetRequestId: 'q1', text: 'rewritten' })).deduplicated, true);
  assert.equal(f.session.turnQueue[0].value, 'rewritten');
  assert.equal(f.events.filter(event => event.type === 'user_message' && event.requestId === 'q1').at(-1).text, 'rewritten');
  await assert.rejects(f.session.updateQueued(''), code('bad_request'));
  await assert.rejects(f.session.updateQueued({ targetRequestId: 'zzz', text: 'x' }), code('queue_not_found'));
  await assert.rejects(f.session.removeQueued(''), code('bad_request'));
  await assert.rejects(f.session.removeQueued('zzz'), code('queue_not_found'));
  await assert.rejects(f.session.removeQueued('active'), code('queue_already_started'));
  await assert.rejects(f.session.updateQueued({ targetRequestId: 'active', text: 'x' }), code('queue_already_started'));
  f.session.requests.set('settled', { requestId: 'settled', kind: 'queue', status: 'completed' });
  await assert.rejects(f.session.removeQueued('settled'), code('queue_already_started'));
  await assert.rejects(f.session.updateQueued({ targetRequestId: 'settled', text: 'x' }), code('queue_already_started'));
  const removed = await f.session.removeQueued('q2');
  assert.deepEqual(removed, { removed: true, outcome: 'removed', targetRequestId: 'q2', requestId: 'q2', turnId: removed.turnId });
  assert.equal((await f.session.removeQueued('q2')).deduplicated, true);
  assert.equal(f.session.requests.get('q2').status, 'removed');
  f.session.requests.get('q1').updateDigest = 'other';
  await assert.rejects(f.session.updateQueued({ targetRequestId: 'q1', text: 'x'.repeat(97 * 1024 * 1024) }), code('queue_full'));
  assert.equal(f.session.turnQueue.length, 1);
  f.gates[0].resolve(done('end_turn'));
  await active;
  await tick();
  assert.equal(f.calls.prompts.length, 2);
  assert.equal(f.calls.prompts[1], 'rewritten');
  f.gates[1].resolve(done('end_turn'));
  await tick();
  assert.equal(f.session.requests.get('q1').status, 'completed');
  assert.equal(f.session.requests.get('q1').submitted, true);
  // Settled prompt identities are bounded when a turn finishes; queue and steering identities are never forgotten.
  for (let i = 0; i < 1002; i++) f.session.requests.set('old-' + i, { requestId: 'old-' + i, kind: 'prompt', status: 'completed' });
  const boundedActive = f.session.prompt('bounded');
  await tick();
  f.gates[2].resolve(done('end_turn'));
  await boundedActive;
  assert.equal(f.session.requests.has('old-0'), false);
  assert.equal(f.session.requests.has('old-1'), false);
  assert.equal(f.session.requests.has('old-1001'), true);
  assert.equal(f.session.requests.has('q1'), true);
  assert.equal(f.session.requests.has('q2'), true);
  const full = sessionFixture(t);
  await full.session.start();
  const fullActive = full.session.prompt('active');
  await tick();
  for (let i = 0; i < 32; i++) await full.session.queue('m' + i);
  await assert.rejects(full.session.queue('one too many'), code('queue_full'));
  full.gates[0].resolve(done('end_turn'));
  await fullActive;
});

test('a message queued behind a running tool is steered in at the tool boundary when the adapter supports it', async t => {
  const f = sessionFixture(t);
  await f.session.start();
  const active = f.session.prompt('active');
  const queued = f.session.prompt('later message', { requestId: 'later' });
  await tick();
  assert.equal(f.calls.steers.length, 0);
  f.session._emitUpdate({ sessionUpdate: 'tool_call', toolCallId: 'tool-1', status: 'pending', title: 'Bash' }, { sessionId: 'remote-1' });
  assert.equal(f.calls.steers.length, 0, 'nothing is injected while a tool runs');
  f.session._emitUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'tool-1', status: 'completed' }, { sessionId: 'remote-1' });
  await tick();
  assert.equal(f.calls.steers.length, 1);
  assert.equal(f.calls.steers[0].options.priority, 'later', 'the adapter advertised the later priority');
  assert.equal(f.calls.steers[0].value[0].text, 'later message');
  const activeId = f.session.activeTurn.id;
  assert.deepEqual(await queued, { turnId: activeId, requestId: 'later', stopReason: 'injected', outcome: 'injected' });
  assert.equal(f.session.turnQueue.length, 0);
  assert.equal(f.session.requests.get('later').steeredResult.outcome, 'injected');
  f.gates[0].resolve(done('end_turn'));
  await active;
  // Without the later priority the injection asks for now; an injection the adapter declines leaves the message queued.
  const nowSteers = [];
  const now = sessionFixture(t, { permission: 'default' }, { ready: Promise.resolve({ sessionId: 'remote-1', sessionResponse: { sessionId: 'remote-1', modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] } }, initialize: { ...ADAPTER_CAPS, _meta: { steering: { supported: true } } } }),
    steer: async (value, options) => { nowSteers.push({ value, options }); return { outcome: 'promptRequired' }; } });
  await now.session.start();
  const activeNow = now.session.prompt('active');
  const queuedNow = now.session.prompt('later');
  await tick();
  now.session._emitUpdate({ sessionUpdate: 'tool_call', toolCallId: 't', status: 'pending' }, { sessionId: 'remote-1' });
  now.session._emitUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'failed' }, { sessionId: 'remote-1' });
  await tick();
  assert.equal(nowSteers.length, 1);
  assert.equal(nowSteers[0].options.priority, 'now');
  assert.equal(now.session.turnQueue.length, 1, 'a message the adapter did not inject stays queued');
  now.gates[0].resolve(done('end_turn'));
  await activeNow;
  await tick();
  now.gates[1].resolve(done('end_turn'));
  assert.equal((await queuedNow).stopReason, 'end_turn');
  // An adapter without native steering never sees an injection.
  const codex = sessionFixture(t, { agent: 'codex' });
  await codex.session.start();
  const codexActive = codex.session.prompt('active');
  codex.session.prompt('later');
  await tick();
  codex.session._emitUpdate({ sessionUpdate: 'tool_call', toolCallId: 't', status: 'pending' }, { sessionId: 'remote-1' });
  codex.session._emitUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed' }, { sessionId: 'remote-1' });
  await tick();
  assert.equal(codex.calls.steers.length, 0);
  codex.gates[0].resolve(done('end_turn'));
  await codexActive;
});

test('steering injects into the running turn and reports uncertain outcomes instead of guessing', async t => {
  const f = sessionFixture(t);
  await f.session.start();
  await assert.rejects(f.session.steer('x'), code('no_active_turn'));
  const active = f.session.prompt('active');
  await tick();
  const attachments = [{ type: 'text', text: 'extra' }];
  const injected = await f.session.steer('steer this', { requestId: 'steer-1', attachments });
  assert.equal(injected.outcome, 'injected');
  assert.equal(injected.steering, true);
  assert.equal(f.calls.steers[0].value[1].text, 'extra');
  assert.equal(f.calls.steers[0].options.priority, 'now');
  assert.equal(f.session.events.filter(event => event.type === 'user_message').at(-1).delivery, 'steered');
  assert.equal((await f.session.steer('steer this', { requestId: 'steer-1', attachments })).deduplicated, true);
  assert.equal(f.events.at(-1).type, 'request_ack');
  assert.equal(f.events.at(-1).delivery, 'steered');
  await assert.rejects(f.session.steer('other', { requestId: 'steer-1' }), code('request_conflict'));
  await assert.rejects(f.session.steer('x', { requestId: 's'.repeat(201) }), code('bad_request'));
  f.controller.steer = async () => ({ outcome: 'promptRequired' });
  const notNow = await f.session.steer('not now');
  assert.equal(notNow.outcome, 'promptRequired');
  assert.equal(notNow.steering, false);
  assert.equal(notNow.turnId, injected.turnId);
  assert.match(notNow.requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 'a steering request without an id gets a generated one');
  assert.equal(f.session.events.at(-1).type, 'steering_result');
  assert.equal(f.session.events.at(-1).outcome, 'promptRequired');
  f.controller.steer = async () => ({ outcome: 'mystery' });
  await assert.rejects(f.session.steer('x'), error => error.code === 'steering_unknown' && /not resent/.test(error.message));
  assert.equal(f.session.steeringUncertain, true);
  assert.equal(f.session.state().steeringUncertain, true);
  assert.equal(f.events.at(-1).outcome, 'unknown');
  await assert.rejects(f.session.steer('x'), code('steering_unknown'));
  await assert.rejects(f.session.prompt('x'), code('steering_unknown'));
  f.session.steeringUncertain = false;
  f.gates[0].resolve(done('end_turn'));
  await active;
  // A turn that ends before the steering acknowledgement leaves the outcome unknown, even when the answer then says yes.
  const racing = sessionFixture(t);
  await racing.session.start();
  const racingTurn = racing.session.prompt('active', { requestId: 'racing-turn' });
  racingTurn.catch(() => {});
  await tick();
  racing.controller.steer = () => Promise.resolve({ outcome: 'injected' });
  const racingSteer = racing.session.steer('x', { requestId: 'racing' });
  const closing = racing.session.close();
  await assert.rejects(racingSteer, error => error.code === 'steering_unknown' && /Turn ended before steering acknowledgement/.test(error.message));
  assert.equal(racing.session.requests.get('racing').status, 'unknown');
  assert.equal(racing.session.steeringUncertain, true);
  assert.equal(racing.events.at(-1).type, 'steering_result');
  assert.equal(racing.events.at(-1).outcome, 'unknown');
  assert.equal((await racingTurn).stopReason, 'cancelled');
  await closing;
  // A steering request that itself fails is unknown as well, and a timeout is bounded.
  const failing = sessionFixture(t);
  await failing.session.start();
  const failingTurn = failing.session.prompt('active');
  await tick();
  failing.controller.steer = async () => { throw new Error('transport gone'); };
  await assert.rejects(failing.session.steer('x'), error => error.code === 'steering_unknown' && /transport gone/.test(error.message));
  assert.equal(failing.events.at(-1).outcome, 'unknown');
  const slow = sessionFixture(t, { steerTimeoutMs: 20 });
  await slow.session.start();
  const slowTurn = slow.session.prompt('active');
  await tick();
  slow.controller.steer = () => new Promise(() => {});
  await assert.rejects(slow.session.steer('x'), code('steering_unknown'));
  const unsupported = sessionFixture(t, {}, { steer: undefined });
  await unsupported.session.start();
  const unsupportedTurn = unsupported.session.prompt('active');
  await tick();
  await assert.rejects(unsupported.session.steer('x'), code('steering_unsupported'));
  unsupported.gates[0].resolve(done('end_turn'));
  await unsupportedTurn;
  const images = sessionFixture(t);
  await images.session.start();
  const imageTurn = images.session.prompt('active');
  await tick();
  await assert.rejects(images.session.steer('x', { attachments: [{ type: 'image', mimeType: 'image/tiff', data: 'AA' }] }), code('steer_content_unsupported'));
  await assert.rejects(images.session.steer('x', { attachments: [{ type: 'image', mimeType: 'image/png', data: 'not base64!' }] }), code('bad_attachment'));
  images.gates[0].resolve(done('end_turn'));
  await imageTurn;
  for (const fixture of [failing, slow]) { fixture.session.steeringUncertain = false; fixture.gates[0].resolve(done('end_turn')); }
});

test('an explicit promotion injects one queued message and refuses anything that is not still queued', async t => {
  const f = sessionFixture(t);
  await f.session.start();
  await assert.rejects(f.session.promoteQueued(''), code('bad_request'));
  await assert.rejects(f.session.promoteQueued('zzz'), code('queue_not_found'));
  await assert.rejects(f.session.promoteQueued({}), code('bad_request'));
  const active = f.session.prompt('active', { requestId: 'active' });
  await tick();
  await f.session.queue('first', { requestId: 'q1' });
  await f.session.queue('second', { requestId: 'q2' });
  await assert.rejects(f.session.promoteQueued('active'), code('queue_already_started'));
  f.session.requests.set('gone', { requestId: 'gone', kind: 'queue', status: 'completed' });
  await assert.rejects(f.session.promoteQueued('gone'), code('queue_already_started'));
  let release;
  f.controller.steer = () => new Promise(resolve => { release = resolve; });
  const promoting = f.session.promoteQueued('q1');
  await tick();
  await assert.rejects(f.session.promoteQueued('q2'), code('queue_promotion_in_progress'));
  await assert.rejects(f.session.removeQueued('q1'), code('queue_promotion_in_progress'));
  await assert.rejects(f.session.updateQueued({ targetRequestId: 'q1', text: 'x' }), code('queue_promotion_in_progress'));
  release({ outcome: 'injected' });
  const promoted = await promoting;
  assert.equal(promoted.promoted, true);
  assert.equal(promoted.turnId, f.session.activeTurn.id);
  assert.equal(f.session.turnQueue.length, 1);
  assert.equal(f.session.requests.get('q1').status, 'completed');
  f.controller.steer = async () => ({ outcome: 'injected' });
  assert.equal((await f.session.promoteQueued('q1')).deduplicated, true);
  f.gates[0].resolve(done('end_turn'));
  await active;
  await tick();
  assert.equal(f.calls.prompts.length, 2);
  assert.equal(f.calls.prompts[1], 'second', 'the un-promoted message runs on its own');
  f.gates[1].resolve(done('end_turn'));
  await tick();
  // Joining an automatic injection of the same message reports the shared outcome.
  const joined = sessionFixture(t);
  await joined.session.start();
  const joinedActive = joined.session.prompt('active');
  const joinedQueued = joined.session.prompt('same', { requestId: 'same' });
  await tick();
  joined.controller.steer = () => new Promise(resolve => { release = resolve; });
  joined.session._emitUpdate({ sessionUpdate: 'tool_call', toolCallId: 't', status: 'pending' }, { sessionId: 'remote-1' });
  joined.session._emitUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed' }, { sessionId: 'remote-1' });
  await tick();
  assert.equal(joined.session.queuedPromotion?.native, true);
  const joinedPromotion = joined.session.promoteQueued('same');
  release({ outcome: 'injected' });
  assert.deepEqual(await joinedPromotion, { promoted: true, outcome: 'injected', steering: true, targetRequestId: 'same', requestId: 'same', turnId: joined.session.activeTurn.id, deduplicated: true });
  await joinedQueued;
  joined.gates[0].resolve(done('end_turn'));
  await joinedActive;
  const declined = sessionFixture(t);
  await declined.session.start();
  const declinedActive = declined.session.prompt('active');
  declined.session.prompt('q', { requestId: 'dq' });
  await tick();
  declined.controller.steer = () => new Promise(resolve => { release = resolve; });
  const declining = declined.session.promoteQueued('dq');
  await tick();
  release({ outcome: 'promptRequired' });
  assert.deepEqual(await declining, { outcome: 'promptRequired', steering: false, turnId: declined.session.activeTurn.id, requestId: 'dq' });
  assert.equal(declined.session.turnQueue.length, 1);
  declined.gates[0].resolve(done('end_turn'));
  await declinedActive;
  // A queued message cannot be promoted while the active turn is waiting for an earlier steering acknowledgement.
  const waiting = sessionFixture(t);
  await waiting.session.start();
  const waitingActive = waiting.session.prompt('active');
  waiting.session.prompt('q', { requestId: 'wq' });
  await tick();
  waiting.controller.steer = () => new Promise(resolve => { release = resolve; });
  const waitingSteer = waiting.session.steer('x');
  waitingSteer.catch(() => {});
  waiting.gates[0].resolve(done('end_turn'));
  await tick();
  await assert.rejects(waiting.session.promoteQueued('wq'), code('queue_awaiting_turn'));
  release({ outcome: 'injected' });
  await waitingSteer;
  assert.equal((await waitingActive).stopReason, 'end_turn');
});

test('commands, cancellation and stop only use what the adapter advertised', async t => {
  const f = sessionFixture(t);
  await f.session.start();
  f.session.commands = [{ name: '/init' }, { name: '/bad\nname' }];
  await assert.rejects(f.session.command('nope'), code('command_unsupported'));
  await assert.rejects(f.session.command('bad\nname'), code('bad_request'));
  const command = f.session.command('init', 'arg');
  await tick();
  assert.equal(f.calls.prompts[0], '/init arg');
  f.gates[0].resolve(done('end_turn'));
  assert.equal((await command).stopReason, 'end_turn');
  // Cancel clears queued work, pending permissions and forms, and notifies the adapter.
  const active = f.session.prompt('active');
  const queued = f.session.prompt('queued');
  const permission = f.session.handlePermissionRequest({ options: [{ optionId: 'a', kind: 'allow_once' }] }, 'p1');
  await tick();
  const stopped = await f.session.stop();
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.closed, false);
  assert.equal(stopped.sent, true);
  assert.equal(stopped.cancelledQueued, 1);
  assert.equal(stopped.cancelledPermissions, 1);
  assert.equal(stopped.id, f.session.id);
  assert.equal(f.calls.cancels, 1);
  assert.deepEqual(await permission, { outcome: { outcome: 'cancelled' } });
  assert.equal((await queued).stopReason, 'cancelled');
  f.gates[1].resolve(done('cancelled'));
  assert.equal((await active).stopReason, 'cancelled');
  await tick();
  assert.equal(f.events.filter(event => event.type === 'permission_cancelled').length, 1);
  await f.session.close();
  assert.deepEqual(await f.session.cancel(), { ok: false, error: '会话已关闭' });
  const throwing = sessionFixture(t);
  await throwing.session.start();
  const throwingTurn = throwing.session.prompt('x');
  await tick();
  throwing.controller.cancel = async () => { throw new Error('cancel refused'); };
  assert.deepEqual(await throwing.session.cancel(), { ok: false, error: 'cancel refused', sent: false, cancelledPermissions: 0, cancelledQueued: 0 });
  throwing.gates[0].resolve(done('end_turn'));
  await throwingTurn;
  const steering = sessionFixture(t);
  await steering.session.start();
  const steeringTurn = steering.session.prompt('x');
  await tick();
  steering.controller.steer = () => new Promise(() => {});
  const pendingSteer = steering.session.steer('x');
  pendingSteer.catch(() => {});
  await tick();
  assert.deepEqual(await steering.session.cancel(), { ok: true, sent: true, cancelledPermissions: 0, cancelledQueued: 0 });
  assert.equal(steering.session.steeringUncertain, true);
  await assert.rejects(pendingSteer, code('steering_unknown'));
  steering.gates[0].resolve(done('cancelled'));
  await steeringTurn;
  await tick();
  assert.equal(steering.session.status, 'error', 'a cancelled turn with an unacknowledged steering ends the session');
});

test('configuration and mode changes are confirmed by the adapter and reported honestly', async t => {
  const f = sessionFixture(t);
  await assert.rejects(f.session.setConfig('model', 'm1'), code('not_ready'));
  await assert.rejects(f.session.setMode('plan'), code('not_ready'));
  await f.session.start();
  assert.equal((await f.session.setConfig('model', 'm2')).config.model, 'm2');
  assert.equal((await f.session.setConfig('bool', true)).config.configOptions.at(-1).currentValue, true);
  await assert.rejects(f.session.setConfig('nope', 1), code('config_unsupported'));
  await assert.rejects(f.session.setConfig('model', 'zzz'), code('bad_option'));
  await assert.rejects(f.session.setConfig('bool', 'yes'), code('bad_option'));
  f.controller.setConfig = async () => ({});
  await assert.rejects(f.session.setConfig('model', 'm1'), code('config_unconfirmed'));
  f.controller.setConfig = controllerFixture().controller.setConfig;
  assert.equal((await f.session.setMode('plan')).permission, 'plan');
  const bypass = await f.session.setMode('bypass');
  assert.equal(bypass.permission, 'bypass');
  assert.equal(bypass.permissionStatus.modeId, 'bypassPermissions');
  assert.equal(f.session.requestedPermission, 'bypass');
  assert.equal((await f.session.setMode('default')).permission, 'default');
  f.session.modeChanging = true;
  await assert.rejects(f.session.setMode('plan'), code('mode_busy'));
  await assert.rejects(f.session.setConfig('mode', 'plan'), code('mode_busy'));
  f.session.modeChanging = false;
  await assert.rejects(f.session.setMode('zzz'), code('mode_unsupported'));
  assert.equal(f.session.permissionMode, 'default', 'an unsupported mode request still revokes bypass');
  assert.deepEqual(f.session.state().permissionStatus, { requested: 'zzz', supported: false, applied: false, effective: 'default' });
  await assert.rejects(f.session.setMode(''), code('mode_unsupported'));
  f.controller.setMode = async () => { throw new Error('mode refused'); };
  await assert.rejects(f.session.setMode('bypass'), /mode refused/);
  assert.equal(f.session.permissionMode, 'default');
  assert.deepEqual(f.session.state().permissionStatus, { requested: 'bypass', supported: true, applied: false, effective: 'default', previous: 'default' }, 'an ambiguous failure does not restore the bypass that was being left');
  f.controller.setMode = undefined;
  await assert.rejects(f.session.setMode('plan'), code('mode_unsupported'));
  f.controller.setMode = async () => { f.session.closed = true; throw new Error('closed meanwhile'); };
  await assert.rejects(f.session.setMode('plan'), /closed meanwhile/);
  f.session.closed = false;
  f.controller.setMode = controllerFixture().controller.setMode;
  f.controller.setConfig = async () => { throw new Error('mode option refused'); };
  await assert.rejects(f.session.setConfig('mode', 'plan'), /mode option refused/);
  assert.equal(f.session.permissionMode, 'default');
  assert.equal(f.session.configChanging, 0);
  f.controller.setConfig = async () => ({});
  await assert.rejects(f.session.setConfig('mode', 'plan'), code('config_unconfirmed'));
  assert.equal(f.session.configChanging, 0);
});

test('dispose detaches a session for a later resume while close ends it', async t => {
  const f = sessionFixture(t);
  await f.session.start();
  const turn = f.session.prompt('x');
  const queued = f.session.prompt('y');
  await tick();
  await f.session.dispose();
  await assert.rejects(turn, code('runtime_shutdown'));
  assert.equal((await queued).stopReason, 'cancelled');
  assert.equal(f.session.status, 'detached');
  assert.equal(f.calls.disposes, 1);
  assert.equal(f.calls.closes, 0);
  assert.equal(f.session.state().lifecycle, 'detached');
  assert.equal(f.session.state().resumable, true);
  assert.equal(f.events.at(-1).type, 'lifecycle');
  assert.equal(f.session.subscribers.size, 0);
  await f.session.dispose();
  assert.equal(f.calls.disposes, 1, 'a second dispose does nothing');
  const closed = sessionFixture(t);
  await closed.session.start();
  const closedQueued = closed.session.prompt('x');
  closed.session.closed = true;
  await closed.session.close();
  closed.session.closed = false;
  await closed.session.close();
  assert.equal((await closedQueued).stopReason, 'cancelled', 'the running turn is reported as cancelled when the session closes');
  assert.equal(closed.session.status, 'closed');
  assert.equal(closed.calls.closes, 1);
  assert.equal(closed.session.state().lifecycle, 'closed');
  assert.equal(closed.session.state().resumable, false);
  const idle = sessionFixture(t);
  await idle.session.close();
  assert.equal(idle.session.status, 'closed');
  assert.equal(idle.session.state().lifecycle, 'closed');
});

/* ------------------------------------------------------------------ *
 * createAcpRuntime
 * ------------------------------------------------------------------ */

function runtimeFixture(t, overrides = {}) {
  const dir = tempDir(t);
  const store = new AcpStore({ storePath: join(dir, 'sessions.json') });
  const activities = [];
  const warnings = [];
  const runtime = createAcpRuntime({ storePath: join(dir, 'unused.json'), store, getProfile: id => id === 'p' ? profile : null, onActivity: () => { activities.push(1); throw new Error('ignored'); },
    connectImpl: overrides.connectImpl || (() => connect()), logger: { warn: (...args) => warnings.push(args) }, ...overrides });
  const controllers = [];
  const connect = () => { const f = controllerFixture(); controllers.push(f); return f.controller; };
  // A guard against any code path that would otherwise spawn the real SSH transport.
  overrides.spawn = overrides.spawn || (() => { throw new Error('the real transport must not be used by these tests'); });
  return { dir, store, runtime, activities, warnings, controllers, connect };
}
const coldRecord = (patch = {}) => ({ id: 'cold-1', profileId: 'p', workspaceId: '', recordVersion: 3, agent: 'claude', cwd: '/w', remotePath: '/remote', agentPath: '', remoteRuntimeDir: '~/.local/share/dsh-remote-acp/v1', configuredRemotePath: '~',
  sessionId: 'remote-cold', dshSessionId: 'dsh-1', permission: 'acceptEdits', requestedPermission: 'acceptEdits', permissionStatus: {}, config: {}, commands: [], capabilities: {}, title: 'Cold', titleStatus: {},
  forkOrigin: null, forkOperation: null, side: null, generation: 'g', eventSeq: 0, requests: [], createdAt: 1, updatedAt: 2,
  closedAt: null, detachedReason: null, remoteExecution: null, ...patch });
const createArgs = (f, patch = {}) => ({ dshSessionId: 'dsh-1', profile, agent: 'claude', cwd: '/w', remotePath: '/remote', permission: 'acceptEdits', connectImpl: f.connect, ...patch });

test('the runtime creates sessions once per DSH binding, reusing or replacing what exists', async t => {
  const f = runtimeFixture(t);
  const created = await f.runtime.create(createArgs(f));
  assert.equal(created.reused, false);
  assert.equal(created.replacedId, '');
  assert.equal(f.store.get(created.id).dshSessionId, 'dsh-1');
  assert.equal(f.store.get(created.id).requests.length, 0);
  // The same binding asked for again is the same live session.
  const reused = await f.runtime.create(createArgs(f));
  assert.equal(reused, created);
  assert.equal(reused.reused, true);
  for (const patch of [{ agent: 'codex' }, { cwd: '/other' }, { remotePath: '/elsewhere' }, { remoteRuntimeDir: '/rt' }, { agentPath: '/cli' }, { workspaceId: 'ws' }, { permission: 'plan' }, { modeId: 'plan' }, { model: 'm2' }]) {
    await assert.rejects(f.runtime.create(createArgs(f, patch)), error => error.code === 'binding_conflict' && error.activeId === created.id);
  }
  // A replacement detaches the old session and keeps its record.
  const replacement = await f.runtime.create(createArgs(f, { replace: true }));
  assert.equal(replacement.replacedId, created.id);
  assert.equal(created.status, 'detached');
  assert.equal(f.store.get(created.id).detachedReason, 'replaced');
  await assert.rejects(f.runtime.create(createArgs(f, { id: replacement.id, dshSessionId: '' })), code('session_exists'));
  f.store.upsert(coldRecord());
  await assert.rejects(f.runtime.create(createArgs(f, { id: 'cold-1', dshSessionId: '' })), code('session_exists'));
  const boom = Promise.reject(new Error('boom'));
  boom.catch(() => {});
  await assert.rejects(f.runtime.create({ id: 'nope', profile, agent: 'claude', dshSessionId: '', connectImpl: () => ({ ready: boom, close: async () => {}, dispose: async () => {} }) }), /boom/);
  assert.equal(f.store.get('nope'), null, 'a session that never started leaves no record');
  const listed = f.runtime.list();
  assert.equal(listed.filter(item => item.persisted).length, 3);
  assert.equal(listed.filter(item => item.persisted).map(item => item.id).sort().join(), [created.id, replacement.id, 'cold-1'].sort().join());
  assert.equal(listed.find(item => item.id === created.id).status, 'detached');
  assert.equal(f.runtime.get(created.id), null);
  assert.equal(f.runtime.findActive('dsh-1'), replacement);
  assert.equal(f.runtime.get('missing'), null);
  assert.equal(f.runtime.findActive('missing'), null);
  assert.deepEqual(f.runtime.list({ dshSessionId: 'none' }), []);
  // The same binding asked for after its session was detached resumes the stored history instead of starting over.
  await f.runtime.detach(replacement.id, 'test');
  const resumedByCreate = await f.runtime.create(createArgs(f));
  assert.equal(resumedByCreate.reused, true);
  assert.equal(resumedByCreate.replacedId, '');
  assert.notEqual(resumedByCreate, replacement);
  assert.equal(resumedByCreate.resumeSessionId, 'remote-1');
  await f.runtime.shutdown();
  assert.equal(f.activities.length > 0, true);
  await assert.rejects(f.runtime.create(createArgs(f)), code('runtime_shutdown'));
});

test('the runtime resumes a cold record with its profile and refuses what cannot be resumed', async t => {
  const f = runtimeFixture(t);
  for (const args of [undefined, {}, { profile: null }]) await assert.rejects(f.runtime.resume('missing', args), code('session_not_found'));
  f.store.upsert(coldRecord());
  f.store.upsert(coldRecord({ closedAt: 5 }));
  await assert.rejects(f.runtime.resume('cold-1'), code('session_closed'));
  f.store.upsert(coldRecord({ remoteExecution: { taskStatus: 'closed' } }));
  await assert.rejects(f.runtime.resume('cold-1'), code('session_closed'));
  f.store.upsert(coldRecord({ sessionId: '' }));
  await assert.rejects(f.runtime.resume('cold-1'), code('session_not_resumable'));
  f.store.upsert(coldRecord());
  const compacted = [];
  const failing = createAcpRuntime({ store: Object.assign(Object.create(f.store), { compactBase: async () => { throw new Error('disk'); }, readEvents: () => ({ events: [] }) }), getProfile: () => profile,
    connectImpl: f.connect, logger: { warn: (...args) => compacted.push(args) } });
  const resumed = await failing.resume('cold-1', { connectImpl: f.connect });
  assert.equal(resumed.resumeSessionId, 'remote-cold');
  assert.equal(resumed.reused, false);
  assert.equal(resumed.permissionMode, 'acceptEdits');
  await tick();
  assert.deepEqual(compacted, [['Legacy ACP journal compaction failed: %s', 'disk']], 'a failed background compaction is logged and never blocks the resume');
  assert.equal(f.store.get('cold-1').sessionId, 'remote-1');
  const again = await failing.resume('cold-1', { connectImpl: f.connect });
  assert.equal(again, resumed, 'a live session is returned as is');
  await assert.rejects(failing.create(createArgs(f, { cwd: '/elsewhere', connectImpl: f.connect })), error => error.code === 'binding_conflict' && error.activeId === 'cold-1');
  // A dead live session is detached before its record is resumed again.
  resumed.status = 'error';
  assert.equal(resumed.alive, false);
  const revived = await failing.resume('cold-1', { connectImpl: f.connect });
  assert.notEqual(revived, resumed);
  assert.equal(resumed.status, 'detached');
  assert.equal(f.store.get('cold-1').detachedReason, 'resume');
  await assert.rejects(failing.resume('missing', { profile }), code('session_not_found'));
  await failing.shutdown();
});

test('the runtime re-reads events from the durable store and projects cold records without private fields', async t => {
  const f = runtimeFixture(t);
  f.store.upsert(coldRecord({ eventSeq: 3, generation: 'g', remoteExecution: { protocol: 'dsh-acp-broker/1', id: 'x', epoch: 'e', taskStatus: 'running', busy: true, pendingTurns: 2, lastRemoteSeq: 4, token: 'secret' }, nativeAdmissions: [['r', {}]] }));
  for (const event of [{ seq: 1, type: 'text', text: 'a' }, { seq: 2, type: 'text', text: 'b' }, { seq: 3, type: 'stop' }]) f.store.appendEvent('cold-1', { ...event, ts: 1, generation: 'g', eventVersion: 1 });
  assert.throws(() => f.runtime.events('missing', null), code('session_not_found'));
  const page = f.runtime.events('cold-1', { generation: 'g', seq: 0 });
  assert.deepEqual(page.events.map(event => event.type), ['text', 'text', 'stop']);
  assert.equal(page.cursor.seq, 3);
  const resetPage = f.runtime.events('cold-1', { generation: 'old', seq: 2 });
  assert.equal(resetPage.reset, true);
  assert.equal(resetPage.cursor.seq, 3);
  const [cold] = f.runtime.list();
  assert.equal(cold.status, 'detached');
  assert.equal(cold.remoteExecution.token, undefined);
  assert.equal(cold.remoteExecution.taskStatus, 'running');
  assert.equal(cold.transportState, 'detached');
  assert.equal(cold.remoteTaskStatus, 'running');
  assert.equal(cold.pendingTurns, 2);
  assert.equal(cold.busy, true);
  assert.equal(cold.resumable, true);
  assert.equal(cold.agentLabel, 'Claude Code');
  assert.equal(cold.nativeAdmissions, undefined);
  assert.equal(cold.persisted, true);
  f.store.upsert(coldRecord({ closedAt: 9 }));
  assert.equal(f.runtime.list()[0].status, 'closed');
  assert.equal(f.runtime.list()[0].resumable, false);
  f.store.upsert(coldRecord({ id: 'side-1', dshSessionId: 'dsh-2', side: { sourceId: 'main' } }));
  assert.equal(f.runtime.list().length, 1, 'a side conversation is not listed with ordinary sessions');
  assert.equal(f.runtime.list({ side: true }).length, 2);
});

test('runtime operations find the live session or say it is missing', async t => {
  const f = runtimeFixture(t);
  await assert.rejects(f.runtime.elicitation('missing', {}), code('session_not_found'));
  await assert.rejects(f.runtime.stop('missing'), code('session_not_found'));
  assert.deepEqual(await f.runtime.shutdownSession('missing', { reason: 'x' }), { ok: false, detached: false, id: 'missing' }, 'an unknown id is reported, not thrown');
  assert.deepEqual(await f.runtime.detach('missing', 'rebuild'), { ok: false, detached: false, id: 'missing' });
  f.store.upsert(coldRecord());
  assert.deepEqual(await f.runtime.detach('cold-1', 'rebuild'), { ok: true, detached: true, id: 'cold-1' });
  const session = await f.runtime.create({ id: 'live', profile, agent: 'claude', dshSessionId: '', connectImpl: f.connect });
  assert.equal(session.dshSessionId, '');
  assert.equal((await f.runtime.stop('live')).stopped, true);
  const form = session.handleElicitationRequest({ mode: 'form', requestedSchema: { type: 'object', properties: { name: { type: 'string' } } } }, 'f1');
  assert.deepEqual(await f.runtime.elicitation('live', { requestId: 'f1', action: 'decline' }), { ok: true, requestId: 'f1', action: 'decline' });
  assert.deepEqual(await form, { action: 'decline' });
  assert.deepEqual(await f.runtime.detach('live', 'rebuild'), { ok: true, detached: true, closed: false, id: 'live', dshSessionId: '' });
  assert.equal(f.store.get('live').detachedReason, 'rebuild');
  const bound = await f.runtime.create({ id: 'bound', profile, agent: 'claude', dshSessionId: 'dsh-7', connectImpl: f.connect });
  // Nothing may detach, shut down or close a session while it is forking.
  bound.forking = true;
  await assert.rejects(f.runtime.detach(bound.id), code('fork_busy'));
  await assert.rejects(f.runtime.shutdownSession(bound.id), code('fork_busy'));
  await assert.rejects(f.runtime.close(bound.id), code('fork_busy'));
  assert.equal(f.runtime.get(bound.id), bound);
  bound.forking = false;
  assert.equal((await f.runtime.detach('bound', 'x')).dshSessionId, 'dsh-7');
  assert.equal(f.runtime.sideChats.isSide('bound'), false);
});

test('closing through the runtime either keeps the history or removes the record', async t => {
  const f = runtimeFixture(t);
  const session = await f.runtime.create({ id: 'live', profile, agent: 'claude', dshSessionId: 'dsh-1', connectImpl: f.connect });
  const kept = await f.runtime.close('live', { preserveHistory: true });
  assert.deepEqual(kept, { ok: true, closed: true, removed: false, historyPreserved: true, dshSessionId: 'dsh-1' });
  assert.equal(session.status, 'closed');
  assert.equal(f.store.get('live').closedAt > 0, true);
  assert.equal(f.store.get('live').detachedReason, 'explicit-close');
  assert.equal(f.runtime.get('live'), null);
  assert.equal((await f.runtime.close('live', { preserveHistory: true })).historyPreserved, true, 'closing a closed record again is harmless');
  await assert.rejects(f.runtime.close('missing', { preserveHistory: true }), code('remote_close_unconfirmed'));
  assert.deepEqual(await f.runtime.close('missing'), { ok: false, closed: false, removed: false, dshSessionId: '' });
  const second = await f.runtime.create({ id: 'second', profile, agent: 'claude', dshSessionId: '', connectImpl: f.connect });
  assert.deepEqual(await f.runtime.close('second'), { ok: true, closed: true, removed: true, dshSessionId: '' });
  assert.equal(f.store.get('second'), null);
  assert.equal(f.runtime.list().length, 1);
  // A detached durable owner is resumed through its transport so that its closure can be confirmed.
  f.store.upsert(coldRecord({ id: 'cold-2', sessionId: '', dshSessionId: 'dsh-2', remoteExecution: { taskStatus: 'running', id: 'task-2' } }));
  assert.deepEqual(await f.runtime.close('cold-2', { preserveHistory: true }), { ok: true, closed: true, removed: false, historyPreserved: true, dshSessionId: 'dsh-2' });
  assert.equal(f.runtime.get('cold-2'), null);
  f.store.upsert(coldRecord({ id: 'cold-3', dshSessionId: 'dsh-3', remoteExecution: { taskStatus: 'closed' } }));
  assert.deepEqual(await f.runtime.close('cold-3', { preserveHistory: true }), { ok: true, closed: true, removed: false, historyPreserved: true, dshSessionId: 'dsh-3' });
  assert.deepEqual(await f.runtime.shutdownSession('cold-3', { reason: 'done' }), { ok: true, detached: true, id: 'cold-3' }, 'a cold record is reported as detached');
  const attached = await f.runtime.create({ id: 'attached', profile, agent: 'claude', dshSessionId: 'dsh-8', connectImpl: f.connect });
  assert.deepEqual(await f.runtime.shutdownSession('attached', { reason: 'rebuild' }), { ok: true, detached: true, closed: false, id: 'attached', dshSessionId: 'dsh-8' });
  assert.equal(f.store.get('attached').detachedReason, 'rebuild');
  await f.runtime.shutdown();
});

test('titles of a cold session are set through a metadata-only connection', async t => {
  const f = runtimeFixture(t);
  await assert.rejects(f.runtime.setTitle('missing', 'x'), code('session_not_found'));
  f.store.upsert(coldRecord({ closedAt: 1 }));
  await assert.rejects(f.runtime.setTitle('cold-1', 'x'), code('session_closed'));
  f.store.upsert(coldRecord());
  await assert.rejects(f.runtime.setTitle('cold-1', ' '), code('bad_title'));
  assert.equal(f.store.get('cold-1').titleStatus.outcome, 'failed', 'a refused rename is recorded on the record');
  f.store.upsert(coldRecord({ sessionId: '' }));
  await assert.rejects(f.runtime.setTitle('cold-1', 'x'), code('session_not_resumable'));
  f.store.upsert(coldRecord({ remotePath: 'relative' }));
  await assert.rejects(f.runtime.setTitle('cold-1', 'x'), code('bad_remote_path'));
  f.store.upsert(coldRecord());
  const noProfile = createAcpRuntime({ store: f.store });
  await assert.rejects(noProfile.setTitle('cold-1', 'x'), code('profile_missing'));
  f.store.upsert(coldRecord());
  const connections = [];
  const titled = createAcpRuntime({ store: f.store, getProfile: () => profile, connectImpl: opts => { const c = controllerFixture(); c.titleSessionId = opts.titleSessionId; connections.push(c); return c.controller; } });
  assert.deepEqual(await titled.setTitle('cold-1', 'Renamed'), { title: 'Renamed', previous: 'Cold', titleStatus: { outcome: 'confirmed', previous: 'Cold', requested: 'Renamed' } });
  assert.equal(connections[0].titleSessionId, 'remote-cold');
  assert.equal(connections[0].calls.disposes, 1, 'the metadata connection is disposed, never closed');
  assert.equal(connections[0].calls.closes, 0);
  assert.equal(f.store.get('cold-1').title, 'Renamed');
  assert.equal(f.store.get('cold-1').sessionId, 'remote-cold', 'the stored record is otherwise unchanged');
  const failing = createAcpRuntime({ store: f.store, getProfile: () => profile, connectImpl: () => controllerFixture({ setTitle: async () => { throw new Error('title refused'); } }).controller });
  await assert.rejects(failing.setTitle('cold-1', 'Again'), /title refused/);
  assert.equal(f.store.get('cold-1').title, 'Renamed');
  assert.equal(f.store.get('cold-1').titleStatus.outcome, 'unknown');
  const noAdapter = Promise.reject(new Error('no adapter'));
  noAdapter.catch(() => {});
  const unready = createAcpRuntime({ store: f.store, getProfile: () => profile, connectImpl: () => ({ ready: noAdapter, dispose: async () => {} }) });
  await assert.rejects(unready.setTitle('cold-1', 'Third'), error => error.code === undefined && error.titleStatus.outcome === 'failed' && error.titleStatus.previous === 'Renamed');
  assert.equal(f.store.get('cold-1').title, 'Renamed');
  // A durable owner is the only client of its remote session: its title goes through the owner.
  f.store.upsert(coldRecord({ remoteExecution: { taskStatus: 'running' }, dshSessionId: 'dsh-9' }));
  const owner = await titled.resume('cold-1', { connectImpl: f.connect });
  assert.equal((await titled.setTitle('cold-1', 'By owner')).title, 'By owner');
  assert.equal(owner.title, 'By owner');
  assert.equal(f.store.get('cold-1').title, 'By owner');
  // A live session's title is set directly.
  assert.equal((await titled.setTitle('cold-1', 'Live')).title, 'Live');
  const realUpsert = f.store.upsert.bind(f.store);
  const unwritable = createAcpRuntime({ store: Object.assign(Object.create(f.store), { upsert(record) { if (record.titleStatus?.requested === 'x') throw new Error('read only'); return realUpsert(record); } }), getProfile: () => profile, connectImpl: () => controllerFixture({ setTitle: async () => { throw new Error('no'); } }).controller });
  owner.status = 'detached';
  await assert.rejects(unwritable.setTitle('cold-1', 'x'), error => error.message === 'no' && error.titleStatus.outcome === 'unknown' && error.titleStatus.previous === 'Live');
  assert.equal(unwritable.get('cold-1').persistenceError, 'read only', 'a rename the adapter did not confirm is not written over the stored title');
  assert.equal(f.store.get('cold-1').title, 'Live');
});

test('a DSH binding is exclusive and rolled back when it cannot be persisted', async t => {
  const f = runtimeFixture(t);
  await assert.rejects(f.runtime.bindDshSession('missing', 'dsh-1'), code('session_not_found'));
  const first = await f.runtime.create({ id: 'first', profile, agent: 'claude', dshSessionId: '', connectImpl: f.connect });
  const second = await f.runtime.create({ id: 'second', profile, agent: 'claude', dshSessionId: '', connectImpl: f.connect });
  assert.equal(await f.runtime.bindDshSession('first', 'dsh-1'), first);
  await assert.rejects(f.runtime.bindDshSession('first', 'dsh-2'), code('binding_conflict'));
  await assert.rejects(f.runtime.bindDshSession('second', 'dsh-1'), code('binding_conflict'));
  await assert.rejects(f.runtime.bindDshSession('second', ''), code('binding_conflict'));
  f.store.upsert({ ...coldRecord(), id: 'stored', dshSessionId: 'dsh-3' });
  await assert.rejects(f.runtime.bindDshSession('second', 'dsh-3'), code('binding_conflict'));
  const realUpsert = f.store.upsert;
  f.store.upsert = () => { throw new Error('read only'); };
  await assert.rejects(f.runtime.bindDshSession('second', 'dsh-4'), /read only/);
  f.store.upsert = realUpsert;
  assert.equal(second.dshSessionId, '');
  const forking = await f.runtime.create({ id: 'forking', profile, agent: 'claude', dshSessionId: '', connectImpl: f.connect });
  forking.forking = true;
  await assert.rejects(f.runtime.bindDshSession('forking', 'dsh-5'), code('fork_busy'));
});

test('remote preparation actions run through the runtime and stop once it shuts down', async t => {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
  const spawn = () => { setImmediate(() => { child.stdout.write(JSON.stringify({ ok: true, type: 'ready' }) + '\n'); child.emit('close', 0); }); return child; };
  const f = runtimeFixture(t, { spawn });
  assert.deepEqual(await f.runtime.probeRemote({ profile, agent: 'claude' }), { ok: true, type: 'ready' });
  assert.equal(f.runtime.preparationPlan({ profile, agent: 'claude' }).action, 'prepare');
  assert.equal(f.runtime.preparationPlan({ profile, agent: 'traecli' }).packages.length, 0);
  await assert.rejects(f.runtime.prepareRemote({ profile, agent: 'claude' }), { code: 'confirmation_required' });
  assert.deepEqual(await f.runtime.prepareRemote({ profile, agent: 'claude' }, { confirmed: true }), { ok: true, type: 'ready' });
  await assert.rejects(f.runtime.probeRemote({ profile, agent: 'claude', signal: AbortSignal.abort() }), code('remote_cancelled'));
  await f.runtime.detachTransports();
  await assert.rejects(f.runtime.probeRemote({ profile, agent: 'claude' }), code('runtime_shutdown'));
  await assert.rejects(f.runtime.prepareRemote({ profile, agent: 'claude' }, { confirmed: true }), code('runtime_shutdown'));
  await f.runtime.shutdown();
  await f.runtime.dispose();
  assert.equal(await f.runtime.shutdown(), 0);
  const shutting = createAcpRuntime({ store: f.store });
  await shutting.detachTransports();
  await assert.rejects(shutting.create({ profile, agent: 'claude' }), code('runtime_shutdown'));
  await assert.rejects(shutting.resume('x'), code('runtime_shutdown'));
  await assert.rejects(shutting.sideChats.open({ sourceId: 'x' }), code('runtime_shutdown'));
});

/* ------------------------------------------------------------------ *
 * lib/side-chats.js
 * ------------------------------------------------------------------ */

test('a side conversation starts with the standing rules, or with nothing once it has a message', () => {
  const read = events => id => { assert.equal(id, 'main-1'); return { events }; };
  assert.equal(sideChatPreamble(read([]), 'main-1'), SIDE_CHAT_RULES);
  assert.equal(sideChatPreamble(read([{ type: 'text' }]), 'main-1'), SIDE_CHAT_RULES);
  assert.equal(sideChatPreamble(read([{ type: 'user_message' }]), 'main-1'), '');
  assert.match(SIDE_CHAT_RULES, /side conversation/);
  assert.equal(SIDE_CHAT_RULES_VERSION, 1);
  assert.equal(sideChatInherits(null), null);
  const config = { models: { configId: 'model', currentValue: 'm', options: [{ value: 'm' }] }, reasoning: { configId: 'effort', currentValue: 'high', options: [] }, modes: { currentModeId: 'plan', availableModes: [{ id: 'plan' }] } };
  assert.deepEqual(sideChatInherits(config), { models: config.models, reasoning: null, modes: config.modes }, 'a part the agent reported without options is not inherited');
  assert.deepEqual(sideChatInherits({ modes: { currentModeId: 'x', availableModes: [] } }), { models: null, reasoning: null, modes: null });
  assert.equal(createSideChats({ sessions: new Map(), store: { list: () => [], get: () => null } }).isSide('x'), false);
});

async function mainConversation(f, id) {
  const main = await f.runtime.create({ id, profile, agent: 'claude', cwd: '/w', remotePath: '/remote', permission: 'acceptEdits', connectImpl: f.connect });
  main.sessionId = 'remote-' + id;
  main.capabilities = { agentCapabilities: { sessionCapabilities: { fork: {} } } };
  main._emit({ type: 'user_message', text: 'first' });
  return main;
}

test('a side conversation is forked from a started main conversation and ends with it', async t => {
  const f = runtimeFixture(t);
  const main = await f.runtime.create({ id: 'main', profile, agent: 'claude', cwd: '/w', remotePath: '/remote', permission: 'acceptEdits', connectImpl: f.connect });
  await assert.rejects(f.runtime.sideChats.open({ sourceId: 'missing' }), code('session_not_found'));
  main.sessionId = '';
  await assert.rejects(f.runtime.sideChats.open({ sourceId: 'main' }), code('side_chat_unstarted'));
  main.sessionId = 'remote-main';
  await assert.rejects(f.runtime.sideChats.open({ sourceId: 'main' }), code('side_chat_unstarted'), 'a main conversation without a message has nothing to fork');
  main._emit({ type: 'user_message', text: 'first' });
  main.capabilities = { agentCapabilities: {} };
  await assert.rejects(f.runtime.sideChats.open({ sourceId: 'main' }), code('side_chat_unsupported'));
  main.capabilities = { agentCapabilities: { sessionCapabilities: { fork: {} } } };
  main.config = { mode: 'plan', model: 'm1' };
  main._emit({ type: 'user_message', text: 'second' }, );
  assert.equal(f.store.get('main').capabilities.agentCapabilities.sessionCapabilities.fork !== undefined, true, 'the record keeps what the adapter advertised');
  assert.equal(f.runtime.sideChats.isSide('main'), false);
  assert.equal(f.runtime.sideChats.lookup('main'), null);
  assert.deepEqual(f.runtime.sideChats.inherited('main'), { models: null, reasoning: null, modes: null });
  const side = await f.runtime.sideChats.open({ sourceId: 'main' });
  assert.match(side.id, /^side-acp_/);
  assert.equal(side.side.sourceId, 'main');
  assert.equal(side.side.sourceSessionId, 'remote-main');
  assert.equal(side.side.rules, SIDE_CHAT_RULES_VERSION);
  assert.equal(f.runtime.sideChats.isSide(side.id), true);
  assert.deepEqual(f.runtime.sideChats.lookup('main'), { id: side.id, running: true, sourceId: 'main' });
  assert.equal(f.runtime.sideChats.preamble(side), SIDE_CHAT_RULES);
  side._emit({ type: 'user_message', text: 'hello' });
  assert.equal(f.runtime.sideChats.preamble(side), '');
  assert.equal(await f.runtime.sideChats.open({ sourceId: 'main' }), side, 'asking again returns the existing side conversation');
  assert.deepEqual(await f.runtime.sideChats.release('nothing'), { ok: true, id: 'nothing', running: false });
  assert.deepEqual(await f.runtime.sideChats.release(main.id), { ok: true, id: 'main', running: false });
  assert.deepEqual(await f.runtime.sideChats.release(side.id), { ok: true, id: side.id, running: false });
  assert.equal(side.status, 'detached');
  assert.equal(f.runtime.sideChats.lookup('main').running, false);
  const resumedSide = await f.runtime.sideChats.ensure(side.id);
  assert.notEqual(resumedSide, side, 'a released side conversation is resumed as a new session on request');
  assert.equal(resumedSide.status, 'ready');
  assert.equal(resumedSide.side.sourceId, 'main');
  assert.equal(resumedSide.resumeSessionId, 'remote-1');
  assert.equal(await f.runtime.sideChats.ensure(resumedSide.id), resumedSide);
  // While answering, release waits for the turn to end.
  const turn = resumedSide.prompt('question');
  await tick();
  assert.deepEqual(await f.runtime.sideChats.release(resumedSide.id), { ok: true, id: side.id, running: true, releasesWhenIdle: true });
  assert.equal(resumedSide.sideEndWhenIdle, true);
  f.controllers.at(-1).gates[0].resolve(done('end_turn'));
  await turn;
  await tick();
  await tick();
  assert.equal(resumedSide.status, 'detached');
  assert.equal(resumedSide.sideEndWhenIdle, undefined);
  assert.deepEqual(await f.runtime.sideChats.end('nothing'), { ok: true, id: 'nothing', ended: false });
  assert.deepEqual(await f.runtime.sideChats.end(main.id), { ok: true, id: 'main', ended: false });
  assert.equal(main.alive, false, 'a main conversation is only detached, its history stays');
  assert.equal(f.store.get('main').detachedReason, 'side-chat-ended');
  // A busy side conversation that is asked for again is kept, and its deferred release is dropped.
  const busy = await f.runtime.sideChats.ensure(resumedSide.id);
  const busyTurn = busy.prompt('again');
  await tick();
  await f.runtime.sideChats.release(side.id);
  assert.equal(await f.runtime.sideChats.ensure(side.id), busy);
  assert.equal(busy.sideEndWhenIdle, undefined);
  f.controllers.at(-1).gates[0].resolve(done('end_turn'));
  await busyTurn;
  assert.equal(busy.status, 'ready');
  assert.deepEqual(await f.runtime.sideChats.endOfSource('main'), [side.id]);
  assert.equal(f.store.get(side.id), null);
  assert.deepEqual(await f.runtime.sideChats.endOfSource('main'), []);
  await assert.rejects(f.runtime.sideChats.ensure(side.id), code('session_not_found'));
  assert.deepEqual(f.runtime.list({ side: true }).length, 1);
});

test('a second side conversation ends the one of another main conversation, and a failed fork leaves nothing behind', async t => {
  const f = runtimeFixture(t);
  const main = await mainConversation(f, 'main');
  const other = await mainConversation(f, 'other');
  const first = await f.runtime.sideChats.open({ sourceId: 'main' });
  const second = await f.runtime.sideChats.open({ sourceId: 'other' });
  assert.equal(first.status, 'closed', 'a side conversation of another main conversation is ended before a new one starts');
  assert.equal(f.store.get(first.id), null, 'nothing of it is kept');
  assert.equal(second.alive, true);
  const realClose = f.runtime.close.bind(f.runtime);
  f.runtime.close = async () => { throw new Error('cannot close'); };
  const third = await f.runtime.sideChats.open({ sourceId: 'main' });
  assert.equal(second.status, 'detached', 'a side conversation that cannot be closed is detached instead');
  assert.equal(f.store.get(second.id).detachedReason, 'side-chat-replaced');
  assert.equal(third.alive, true);
  f.runtime.close = realClose;
  // A fork that fails to start is removed again.
  const failing = createAcpRuntime({ store: f.store, getProfile: () => profile, connectImpl: () => { const c = controllerFixture(); Object.defineProperty(c.controller, 'ready', { get: () => Promise.reject(new Error('fork failed')) }); c.controller.ready.catch(() => {}); return c.controller; } });
  const before = f.runtime.list({ side: true }).length;
  await assert.rejects(failing.sideChats.open({ sourceId: 'main' }), /fork failed/);
  assert.equal(f.runtime.list({ side: true }).length, before);
  // A profile that disappeared blocks a new fork, not an existing one.
  const noProfile = createAcpRuntime({ store: f.store });
  await assert.rejects(noProfile.sideChats.open({ sourceId: 'other' }), code('profile_missing'));
  // Ending a side conversation while its fork is still being made waits for the fork lock, then ends it.
  let inFork = true;
  f.runtime.close = async (id, args) => {
    if (inFork && id === third.id) { inFork = false; throw Object.assign(new Error('Session fork is in progress'), { code: 'fork_busy' }); }
    return realClose(id, args);
  };
  assert.deepEqual(await f.runtime.sideChats.end(third.id), { ok: true, id: third.id, ended: true });
  assert.equal(third.alive, false);
  assert.equal(f.store.get(third.id), null);
  // A main conversation that is only a stored record can still be asked for a side conversation.
  await f.runtime.detach('main', 'test');
  assert.equal(f.store.get('main').detachedReason, 'test');
  const coldMain = await f.runtime.sideChats.open({ sourceId: 'main' });
  assert.equal(f.runtime.sideChats.lookup('main').id, coldMain.id);
  await f.runtime.sideChats.end(coldMain.id);
  await f.runtime.detach('main', 'test');
  // A fork of a stored main conversation that fails to start leaves no side conversation behind.
  const failingFork = createAcpRuntime({ store: f.store, getProfile: () => profile, connectImpl: () => ({ ready: Promise.reject(new Error('fork failed')), close: async () => {}, dispose: async () => {} }) });
  const sidesBefore = failingFork.list({ side: true }).length;
  await assert.rejects(failingFork.sideChats.open({ sourceId: 'main' }), /fork failed/);
  assert.equal(failingFork.list({ side: true }).length, sidesBefore);
  assert.equal(failingFork.list({ side: true }).some(item => item.status === 'error'), false);
  // Without its connection profile a stored main conversation cannot be forked.
  const noProfileRuntime = createAcpRuntime({ store: f.store, connectImpl: f.connect });
  await assert.rejects(noProfileRuntime.sideChats.open({ sourceId: 'main' }), code('profile_missing'));
  await f.runtime.shutdown();
});
