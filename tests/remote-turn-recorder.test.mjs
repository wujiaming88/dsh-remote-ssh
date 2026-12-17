import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('remote-turn-recorder.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { forkNativeSession } from './helpers/native-session.mjs';

// Desktop's own Electron runtime reads its packaged ASAR. These fixtures create
// isolated Cordis stores only: no profile, user Session, model, or SSH is opened.
if (!process.versions.electron) {
  test('installed DSH offline RemoteTurnRecorder integration', () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required for installed-version integration');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], {
      env, encoding: 'utf8', timeout: 30000,
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/, 'ASAR-aware child must actually execute the integration tests');
    process.stdout.write(result.stdout);
  });
} else {
  const installed = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
  const { Context } = await import(installed.resolve('@deepseek-ai/cordis'));
  const { SessionStore } = await import(installed.resolve('@deepseek-ai/dsh-session-store'));
  const { SessionProjectionRegistry } = await import(installed.resolve('@deepseek-ai/dsh-session-projection'));
  const { ApiSessionList } = await import(pathToFileURL(join(dirname(installed.resolve('@deepseek-ai/dsh-api-session-controller/package.json')), 'lib/types/list.js')).href);
  const { RemoteTurnRecorder, remoteTurnProjectionDefinition, remoteMessageId } = await import('../lib/remote-turn-recorder.js');
  const { REMOTE_SESSION_PROJECTION_KEY } = await import('../lib/protocol.js');
  const { AcpSession } = await import('../lib/acp.js');
  const { createTurnLedger } = await import('../lib/turn-ledger.js');
  const tick = () => new Promise(resolve => setImmediate(resolve));
  function gate() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }

  async function fixture(t) {
    const ctx = new Context();
    await ctx.plugin(SessionStore);
    await ctx.plugin((await import(installed.resolve('@deepseek-ai/dsh-session-data-persisted'))).PersistedSessionDataService); await ctx.plugin(SessionProjectionRegistry);
    let nativeCalls = 0;
    // The app's session query, which registers the Session-list metadata projection the list and the Host read (DSH 0.3.0).
    await ctx.plugin((await import(installed.resolve('@deepseek-ai/dsh-session-query'))).SessionQueryEngine);
    const list = new ApiSessionList({
      sessionProjections: ctx.sessionProjections,
      sessionQuery: ctx.sessionQuery,
      agents: { get: () => undefined, prompt: () => { nativeCalls++; throw Error('Native model must not run'); } },
      attachments: { imageLimits: { maxImageBytes: 1, maxImagesPerMessage: 1, maxMessageImageBytes: 1, maxImagePixels: 1, maxImageDimension: 1, mediaTypes: ['image/png'] } },
      logger: ctx.logger,
    }, 5);
    await list.initialize();
    const detachments = [], recorders = [], acps = [];
    t.after(async () => {
      for (const acp of acps) await acp.dispose();
      for (const recorder of recorders) { try { await recorder.dispose(); } catch {} }
      for (const detach of detachments) detach();
      await ctx.fiber.dispose();
    });
    // Made as the app makes one (its guide `session-construction-data`): data from the session data service, prepared by the
    // store, flushed, then entered and announced. It is entered under the fixture, so the tests that unload a native
    // Session themselves still hold its detach.
    async function native(id, seed) {
      const data = await ctx.sessionData.create(id, seed ? { createdAt: 0, cwd: tmpdir(), isSeeded: false } : { cwd: tmpdir() }, seed ? { seed, inheritedEventCount: 0 } : undefined);
      const session = ctx.sessions.prepare(data, { mode: 'create' });
      await data.flush();
      const detach = ctx.sessions.enter(session); ctx.sessions.announce(session); detachments.push(detach);
      return { session, detach };
    }
    async function acp(id, dshSessionId, agent = 'claude') {
      const pending = [], calls = [];
      const controller = {
        ready: Promise.resolve({ sessionId: 'remote-' + id, protocolCwd: '/remote/work', initialize: { agentCapabilities: { promptCapabilities: { image: true } }, _meta: { steering: { supported: true } } }, sessionResponse: { sessionId: 'remote-' + id, modes: { currentModeId: 'default', availableModes: [{ id: 'acceptEdits' }] } } }),
        setMode: async () => ({}),
        prompt: content => { calls.push(content); const next = gate(); pending.push(next); return next.promise; },
        steer: async () => ({ outcome: 'injected' }),
        cancelCalls: 0,
        async cancel() { this.cancelCalls++; pending.at(-1)?.resolve({ stopReason: 'cancelled' }); return true; },
        async dispose() {}, async close() {},
      };
      const session = new AcpSession({ id, dshSessionId, agent, profile: { id: 'fixture', host: 'unused.invalid', user: 'fixture', authMethod: 'key' }, remotePath: '/remote/work', connectImpl: () => controller });
      await session.start(); acps.push(session);
      return { session, controller, pending, calls };
    }
    async function recorder(options = {}) {
      const result = await RemoteTurnRecorder.create({ sessions: ctx.sessions, sessionProjections: ctx.sessionProjections, ...options });
      recorders.push(result); return result;
    }
    return { ctx, list, native, acp, recorder, nativeCalls: () => nativeCalls };
  }

  test('real execution changes native blank eligibility; queued/cancelled input does not open a turn', async t => {
    const f = await fixture(t), native = await f.native('native-a'), spare = await f.native('native-blank');
    const remote = await f.acp('acp-a', native.session.id), recorder = await f.recorder();
    recorder.attach(remote.session, native.session); await recorder.flush();
    assert.equal(f.list.summaryFor(native.session).blank, true);
    const one = remote.session.prompt('first real prompt'), queued = remote.session.prompt('queued but never executed');
    await recorder.flush();
    assert.deepEqual(native.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message']);
    assert.equal(native.session.deriveMessages()[0].content[0].text, 'first real prompt');
    assert.deepEqual(f.ctx.sessions.list().filter(session => f.list.summaryFor(session).blank).map(session => session.id), [spare.session.id]);
    assert.equal(remote.calls.length, 1);
    await remote.session.cancel(); await one; await queued; await recorder.flush(); await tick();
    assert.deepEqual(native.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message', 'turn/end']);
    assert.equal(native.session.snapshotEvents().at(-1).data.reason.kind, 'aborted');
    const next = remote.session.prompt('second real prompt'); await recorder.flush();
    remote.pending.at(-1).resolve({ stopReason: 'end_turn' }); await next; await recorder.flush();
    const events = native.session.snapshotEvents();
    assert.deepEqual(events.filter(event => event.type === 'turn/start').map(event => event.data.turn), [1, 2]);
    assert.deepEqual(events.filter(event => event.type === 'turn/end').map(event => event.data.turn), [1, 2]);
    assert.equal(events.some(event => event.type.startsWith('step/') || event.type.startsWith('assistant/')), false);
    assert.equal(f.nativeCalls(), 0);
    assert.equal(remote.session.bufferedEvents().filter(event => event.type === 'turn_start').every(event => !Object.hasOwn(event, 'content')), true);
  });

  test('a turn the Agent began is left out of the native log, live and on replay, and the person’s turns around it are still recorded', async t => {
    const failures = [];
    const f = await fixture(t), native = await f.native('agent-turn'), remote = await f.acp('acp-agent-turn', native.session.id);
    const recorder = await f.recorder({ onError: error => failures.push(error.code) });
    const work = update => remote.session._emitUpdate({ sessionUpdate: update, content: { type: 'text', text: 'on its own' } }, { sessionId: 'remote-acp-agent-turn' });
    recorder.attach(remote.session, native.session); await recorder.flush();
    work('agent_thought_chunk'); work('agent_message_chunk'); await recorder.flush();
    assert.equal(remote.session.state().busy, true, 'the Agent is working on its own');
    assert.deepEqual(native.session.snapshotEvents(), [], 'nothing is written into the native log for a turn nobody asked for: it has no message to record');
    const asked = remote.session.prompt('real prompt'); await recorder.flush();
    remote.pending.at(-1).resolve({ stopReason: 'end_turn' }); await asked; await recorder.flush();
    assert.deepEqual(native.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message', 'turn/end'], 'the person’s turn that took over is recorded as any turn is');
    assert.equal(native.session.deriveMessages()[0].content[0].text, 'real prompt');
    assert.equal(recorder.inspect(native.session).foreign, false);
    work('agent_message_chunk');
    remote.session._emitUpdate({ sessionUpdate: 'state_update', state: 'idle' }, { sessionId: 'remote-acp-agent-turn' }); await recorder.flush();
    assert.deepEqual(native.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message', 'turn/end'], 'and neither is the turn the Agent reported ended');
    assert.equal(recorder.inspect(native.session).foreign, false, 'the native Session is not given up as foreign');
    // A recorder attaching later replays the journal, Agent turns included, and still records what follows.
    await recorder.dispose();
    const later = await f.recorder({ onError: error => failures.push(error.code) });
    later.attach(remote.session, native.session); await later.flush();
    const next = remote.session.prompt('second real prompt'); await later.flush();
    remote.pending.at(-1).resolve({ stopReason: 'end_turn' }); await next; await later.flush();
    const events = native.session.snapshotEvents();
    assert.deepEqual(events.filter(event => event.type === 'turn/start').map(event => event.data.turn), [1, 2], 'the native log counts two turns, both the person’s');
    assert.deepEqual(events.filter(event => event.type === 'turn/end').map(event => event.data.turn), [1, 2]);
    assert.deepEqual(native.session.deriveMessages().map(message => message.content[0].text), ['real prompt', 'second real prompt']);
    assert.equal(f.nativeCalls(), 0);
    assert.deepEqual(failures, [], 'no record failed');
    assert.deepEqual(remote.session.bufferedEvents().filter(event => event.type === 'turn_start').map(event => event.initiator), ['agent', undefined, 'agent', undefined], 'the journal keeps both turns the Agent began and both of the person’s');
  });

  test('public wire exposes only a durable remote fact without marking blank/native sessions or republishing internal changes', async t => {
    const f = await fixture(t), native = await f.native('wire-remote'), untouched = await f.native('wire-blank'), ordinary = await f.native('wire-native');
    const remote = await f.acp('acp-wire', native.session.id), recorder = await f.recorder();
    const wire = session => f.ctx.sessionProjections.getProjections(session, [REMOTE_SESSION_PROJECTION_KEY]).values[REMOTE_SESSION_PROJECTION_KEY];
    recorder.attach(remote.session, native.session); await recorder.flush();
    assert.deepEqual(wire(native.session), { remote: false });
    assert.deepEqual(wire(untouched.session), { remote: false });
    assert.equal(native.session.seq, 0); assert.equal(untouched.session.seq, 0);
    ordinary.session.append([
      ['turn/start', { turn: 1 }],
      ['user/message', { id: 'ordinary-user', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'ordinary native input' }] }, { surfaceOp: 'append' }],
      ['turn/end', { turn: 1, reason: { kind: 'completed' } }],
    ]);
    assert.deepEqual(wire(ordinary.session), { remote: false });
    const changes = [];
    f.ctx.sessionProjections.onChanged((session, key, value) => {
      if (session === native.session && key === REMOTE_SESSION_PROJECTION_KEY) changes.push(value);
    });
    const pending = remote.session.prompt('real remote input'); pending.catch(() => {}); await recorder.flush();
    assert.deepEqual(wire(native.session), { remote: true });
    // One frame, for the batch that committed the remote user message: on DSH 0.3.0 a client-visible unit publishes its current view once
    // at its first driven event, carrying that event's final values, and publishes nothing when a Session is only attached
    // (the app's guide `session-projection-publication`).
    assert.deepEqual(changes, [{ remote: true }]);
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await pending; await recorder.flush();
    assert.deepEqual(changes, [{ remote: true }]); // Closing a turn only changes private projection state, so no further frame is published.
    assert.equal(f.ctx.sessionProjections.summaryKeys().has(REMOTE_SESSION_PROJECTION_KEY), true);
    assert.deepEqual(wire(untouched.session), { remote: false }); assert.equal(untouched.session.seq, 0);
  });

  test('steered user input belongs to the active turn and does not fabricate a second turn', async t => {
    const f = await fixture(t), native = await f.native('steering'), remote = await f.acp('acp-steering', native.session.id), recorder = await f.recorder();
    recorder.attach(remote.session, native.session);
    const pending = remote.session.prompt('original'); await recorder.flush();
    await remote.session.steer('actual injected request', { requestId: 'steer-1' }); await recorder.flush();
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await pending; await recorder.flush();
    const events = native.session.snapshotEvents();
    assert.deepEqual(events.map(event => event.type), ['turn/start', 'user/message', 'user/message', 'turn/end']);
    assert.deepEqual(native.session.deriveMessages().map(message => message.content[0].text), ['original', 'actual injected request']);
  });

  test('steering after Host shutdown continues a durable remote turn without a native conflict', async t => {
    const f = await fixture(t), native = await f.native('steering-after-host-stop'), remote = await f.acp('acp-steering-after-host-stop', native.session.id);
    const failures = [];
    const first = await f.recorder({ onError: error => failures.push(error.code) });
    first.attach(remote.session, native.session);
    const pending = remote.session.prompt('original before Host stop'); await first.flush();
    await first.dispose();
    assert.deepEqual(native.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message', 'turn/end']);
    const restored = await f.recorder({ onError: error => failures.push(error.code) });
    restored.attach(remote.session, native.session); await restored.flush();
    await remote.session.steer('steered after Host restart', { requestId: 'steer-after-host-restart' }); await restored.flush();
    assert.deepEqual(failures, []);
    assert.equal(remote.session.busy, true);
    assert.deepEqual(native.session.deriveMessages().map(message => message.content[0].text), ['original before Host stop', 'steered after Host restart']);
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await pending; await restored.flush();
    const events = native.session.snapshotEvents();
    assert.deepEqual(events.map(event => event.type), ['turn/start', 'user/message', 'turn/end', 'turn/start', 'user/message', 'turn/end']);
    assert.equal(events.at(-1).data.reason.kind, 'completed');
    assert.equal(restored.inspect(native.session).foreign, false);
  });

  test('a continuation survives another Host restart and closes with the original ACP turn', async t => {
    const f = await fixture(t), native = await f.native('steering-twice-after-host-stop'), remote = await f.acp('acp-steering-twice-after-host-stop', native.session.id);
    const failures = [];
    const first = await f.recorder({ onError: error => failures.push(error.code) });
    first.attach(remote.session, native.session);
    const pending = remote.session.prompt('base'); await first.flush(); await first.dispose();
    const second = await f.recorder({ onError: error => failures.push(error.code) });
    second.attach(remote.session, native.session);
    await remote.session.steer('first continuation', { requestId: 'continuation-one' }); await second.flush(); await second.dispose();
    const third = await f.recorder({ onError: error => failures.push(error.code) });
    third.attach(remote.session, native.session);
    await remote.session.steer('second continuation', { requestId: 'continuation-two' }); await third.flush();
    assert.deepEqual(native.session.deriveMessages().map(message => message.content[0].text), ['base', 'first continuation', 'second continuation']);
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await pending; await third.flush();
    assert.deepEqual(failures, []);
    assert.deepEqual(native.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message', 'turn/end', 'turn/start', 'user/message', 'turn/end', 'turn/start', 'user/message', 'turn/end']);
    assert.equal(native.session.snapshotEvents().at(-1).data.reason.kind, 'completed');
    assert.equal(remote.calls.length, 1, 'recovery never resubmits the original remote prompt');
  });

  test('offline steering and stop after Host shutdown replay in canonical order and are idempotent', async t => {
    const f = await fixture(t), native = await f.native('offline-steering-replay'), remote = await f.acp('acp-offline-steering-replay', native.session.id);
    const failures = [];
    const turnBoundaries = async () => ({ events: remote.session.events.filter(event => event.type === 'turn_start' || event.type === 'stop'), tailSeq: remote.session.eventSeq });
    const first = await f.recorder({ turnBoundaries, onError: error => failures.push(error.code) });
    first.attach(remote.session, native.session);
    const pending = remote.session.prompt('base before offline steering'); await first.flush();
    await first.dispose();
    assert.deepEqual(native.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message', 'turn/end']);

    await remote.session.steer('first steering while offline', { requestId: 'offline-steered-one' });
    await remote.session.steer('second steering in the same offline continuation', { requestId: 'offline-steered-two' });
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await pending; await tick();
    assert.equal(remote.session.activeTurn, null);
    assert.equal(remote.session.busy, false, 'the remote turn has already ended before the Host reconnects');

    const replayed = await f.recorder({ turnBoundaries, onError: error => failures.push(error.code) });
    replayed.attach(remote.session, native.session); await replayed.flush();
    const events = native.session.snapshotEvents();
    assert.deepEqual(events.map(event => event.type), ['turn/start', 'user/message', 'turn/end', 'turn/start', 'user/message', 'user/message', 'turn/end']);
    assert.deepEqual(native.session.deriveMessages().map(message => message.content[0].text), ['base before offline steering', 'first steering while offline', 'second steering in the same offline continuation']);
    assert.deepEqual(events.filter(event => event.type === 'turn/end').map(event => event.data.reason.kind), ['aborted', 'completed']);
    assert.equal(replayed.stateOf(native.session).open, null);

    const replayedSeq = native.session.seq;
    await replayed.dispose();
    const repeated = await f.recorder({ turnBoundaries, onError: error => failures.push(error.code) });
    repeated.attach(remote.session, native.session); await repeated.flush();
    assert.equal(native.session.seq, replayedSeq, 'replaying the same steered id and stop appends nothing');
    assert.deepEqual(native.session.snapshotEvents(), events);
    assert.deepEqual(failures, []);
  });

  test('a durable stop boundary rejects late steering even when the stop is outside the bounded tail', async t => {
    const f = await fixture(t), native = await f.native('boundary-before-tail'), remote = await f.acp('acp-boundary-before-tail', native.session.id);
    const journal = [];
    remote.session.subscribe(event => { journal.push(event); });
    const ledger = createTurnLedger({ store: {
      readEvents: (id, { tail } = {}) => ({ events: tail ? journal.slice(-1) : journal, lastSeq: journal.at(-1)?.seq || 0 }),
      scanEvents: async (id, { types, sinceSeq }) => journal.filter(event => event.seq > sinceSeq && types.includes(event.type)),
    } });
    const turnBoundaries = id => ledger.boundaries(id), failures = [];
    const first = await f.recorder({ turnBoundaries, onError: error => failures.push(error.code) });
    first.attach(remote.session, native.session);
    const pending = remote.session.prompt('base with an old stop'); await first.flush();
    const start = remote.session.events.find(event => event.type === 'turn_start');
    await first.dispose();
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await pending;
    for (let index = 0; index < 1005; index++) remote.session._emit({ type: 'assistant_message', turnId: start.turnId, text: 'tail filler' });
    remote.session._emit({ type: 'user_message', turnId: start.turnId, requestId: 'late-outside-tail', delivery: 'steered', text: 'must not reopen' });
    const tail = remote.session.eventsSince(null, { tail: true, limit: 1000 }).events;
    assert.equal(tail.some(event => event.type === 'stop'), false);
    assert.equal(tail.some(event => event.requestId === 'late-outside-tail'), true);

    const replayed = await f.recorder({ turnBoundaries, onError: error => failures.push(error.code) });
    replayed.attach(remote.session, native.session);
    await assert.rejects(replayed.flush(), { code: 'native_turn_conflict' });
    assert.deepEqual(native.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message', 'turn/end']);
    assert.equal(native.session.deriveMessages().length, 1);
    assert.deepEqual(failures, ['native_turn_conflict']);
  });

  test('turn boundary loading fails closed and sticky while a later stop still closes the base', async t => {
    const f = await fixture(t), native = await f.native('boundary-load-failure'), remote = await f.acp('acp-boundary-load-failure', native.session.id);
    const failures = [];
    const recorder = await f.recorder({
      turnBoundaries: async () => { const error = new Error('boundary store unavailable'); error.code = 'boundary_unavailable'; throw error; },
      onError: error => failures.push(error.code),
    });
    recorder.attach(remote.session, native.session);
    const pending = remote.session.prompt('base during boundary outage');
    await remote.session.steer('not admitted without boundaries', { requestId: 'boundary-outage-steered' });
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await pending;
    await assert.rejects(recorder.flush(), { code: 'boundary_unavailable' });
    assert.deepEqual(native.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message', 'turn/end']);
    assert.deepEqual(native.session.deriveMessages().map(message => message.content[0].text), ['base during boundary outage']);
    assert.equal(native.session.snapshotEvents().at(-1).data.reason.kind, 'completed');
    assert.deepEqual(failures, ['boundary_unavailable']);
  });

  test('session-scoped flush isolates one binding failure from another native Session', async t => {
    const f = await fixture(t), nativeA = await f.native('flush-a'), nativeB = await f.native('flush-b');
    const remoteA = await f.acp('acp-flush-a', nativeA.session.id), remoteB = await f.acp('acp-flush-b', nativeB.session.id);
    const flushed = [], recorder = await f.recorder({ flushSession: async session => { flushed.push(session.id); await f.ctx.sessions.flush(session); } });
    recorder.attach(remoteA.session, nativeA.session); recorder.attach(remoteB.session, nativeB.session);
    const pendingA = remoteA.session.prompt('A base');
    remoteA.pending[0].resolve({ stopReason: 'end_turn' }); await pendingA;
    const pendingB = remoteB.session.prompt('B base'); await recorder.flush();
    flushed.length = 0;
    const startA = remoteA.session.events.find(event => event.type === 'turn_start');
    remoteA.session._emit({ type: 'user_message', turnId: startA.turnId, requestId: 'A-late-after-stop', delivery: 'steered', text: 'A failure' });
    remoteB.pending[0].resolve({ stopReason: 'end_turn' }); await pendingB;

    await assert.rejects(recorder.flush(nativeA.session.id), { code: 'native_turn_conflict' });
    assert.deepEqual(flushed, [nativeA.session.id]);
    await recorder.flush(nativeB.session.id);
    assert.deepEqual(flushed, [nativeA.session.id, nativeB.session.id]);
    assert.deepEqual(nativeB.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message', 'turn/end']);
    await assert.rejects(recorder.flush(), { code: 'native_turn_conflict' }, 'the no-argument flush retains global dispose semantics');
    assert.deepEqual(flushed, [nativeA.session.id, nativeB.session.id, nativeA.session.id, nativeB.session.id]);
  });

  test('historical stop then late steering rejects a Host-stopped base without appending', async t => {
    const f = await fixture(t), native = await f.native('historical-late-steering'), remote = await f.acp('acp-historical-late-steering', native.session.id);
    const first = await f.recorder(); first.attach(remote.session, native.session);
    const pending = remote.session.prompt('Host-stopped base'); await first.flush();
    const start = remote.session.events.find(event => event.type === 'turn_start');
    await first.dispose();
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await pending;
    remote.session._emit({ type: 'user_message', turnId: start.turnId, requestId: 'historical-late-after-stop', delivery: 'steered', text: 'must not reopen' });

    const failures = [], replayed = await f.recorder({ onError: error => failures.push(error.code) });
    replayed.attach(remote.session, native.session);
    await assert.rejects(replayed.flush(), { code: 'native_turn_conflict' });
    assert.deepEqual(native.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message', 'turn/end']);
    assert.deepEqual(native.session.deriveMessages().map(message => message.content[0].text), ['Host-stopped base']);
    assert.deepEqual(failures, ['native_turn_conflict']);
  });

  test('live late steering after stop rejects a Host-stopped base without appending', async t => {
    const f = await fixture(t), native = await f.native('live-late-steering'), remote = await f.acp('acp-live-late-steering', native.session.id);
    const first = await f.recorder(); first.attach(remote.session, native.session);
    const pending = remote.session.prompt('Host-stopped live base'); await first.flush();
    const start = remote.session.events.find(event => event.type === 'turn_start');
    await first.dispose();
    const restored = await f.recorder(); restored.attach(remote.session, native.session); await restored.flush();
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await pending; await restored.flush();
    remote.session._emit({ type: 'user_message', turnId: start.turnId, requestId: 'live-late-after-stop', delivery: 'steered', text: 'must not reopen' });
    await assert.rejects(restored.flush(), { code: 'native_turn_conflict' });
    assert.deepEqual(native.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message', 'turn/end']);
    assert.equal(native.session.deriveMessages().length, 1);
  });

  test('live Host-stopped continuation requires the exact unsettled active ACP turn', async t => {
    const f = await fixture(t), native = await f.native('active-turn-guard'), remote = await f.acp('acp-active-turn-guard', native.session.id);
    const failures = [], first = await f.recorder({ onError: error => failures.push(error.code) });
    first.attach(remote.session, native.session);
    const pending = remote.session.prompt('active guard base'); await first.flush();
    const start = remote.session.events.find(event => event.type === 'turn_start');
    await first.dispose();
    const restored = await f.recorder({ onError: error => failures.push(error.code) });
    restored.attach(remote.session, native.session); await restored.flush();
    const active = remote.session.activeTurn;
    assert.equal(remote.session.busy, true);

    remote.session.activeTurn = { ...active, id: 'some-other-active-turn' };
    remote.session._emit({ type: 'user_message', turnId: start.turnId, requestId: 'wrong-active-turn', delivery: 'steered', text: 'wrong active turn' });
    remote.session.activeTurn = active;
    active.completionReceived = true;
    remote.session._emit({ type: 'user_message', turnId: start.turnId, requestId: 'completion-already-received', delivery: 'steered', text: 'completed active turn' });
    await assert.rejects(restored.flush(), { code: 'native_turn_conflict' });
    assert.deepEqual(native.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message', 'turn/end']);

    active.completionReceived = false;
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await pending;
    await assert.rejects(restored.flush(), { code: 'native_turn_conflict' }, 'the first recorder failure stays visible after the independent stop');
    assert.deepEqual(native.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message', 'turn/end']);
    assert.deepEqual(failures, ['native_turn_conflict']);
  });

  test('a recorder failure retains its error but does not poison a later stop or replay recovery', async t => {
    const f = await fixture(t), native = await f.native('failure-then-stop'), remote = await f.acp('acp-failure-then-stop', native.session.id);
    const failures = [], recorder = await f.recorder({ onError: error => { failures.push(error.code); throw new Error('throwing error observer'); } });
    const detach = recorder.attach(remote.session, native.session);
    const pending = remote.session.prompt('base whose stop must survive'); await recorder.flush();
    const start = remote.session.events.find(event => event.type === 'turn_start');
    const append = native.session.append.bind(native.session);
    let injectFailure = true;
    native.session.append = (...args) => {
      if (injectFailure && args[0] === 'turn/end') {
        injectFailure = false;
        const error = new Error('injected recorder append failure'); error.code = 'injected_recorder_failure'; throw error;
      }
      return append(...args);
    };
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await pending;
    remote.session._emit({ type: 'stop', turnId: start.turnId, submitted: true, stopReason: 'end_turn' });

    await assert.rejects(recorder.flush(), { code: 'injected_recorder_failure' });
    assert.deepEqual(native.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message', 'turn/end']);
    assert.equal(native.session.snapshotEvents().at(-1).data.reason.kind, 'completed', 'the later independent stop was processed');
    assert.deepEqual(failures, ['injected_recorder_failure']);
    await assert.rejects(recorder.flush(), { code: 'injected_recorder_failure' }, 'a later flush cannot silently clear the first failure');
    await assert.rejects(recorder.waitForSession(native.session.id), { code: 'injected_recorder_failure' });
    await assert.rejects(detach(), { code: 'injected_recorder_failure' }, 'detach drains the queue but still reports its retained failure');
    await assert.rejects(detach(), { code: 'injected_recorder_failure' }, 'repeating detach cannot silently clear that failure');

    const recovered = await f.recorder({ onError: error => { failures.push(error.code); throw new Error('throwing error observer'); } });
    const recoveredDetach = recovered.attach(remote.session, native.session); await recovered.flush();
    assert.deepEqual(native.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message', 'turn/end']);
    assert.equal(recovered.stateOf(native.session).open, null);
    assert.equal(recovered.stateOf(native.session).foreign, false);
    assert.deepEqual(failures, ['injected_recorder_failure'], 'historical replay recovers without repeating the transient failure');
    await recoveredDetach(); await recoveredDetach();
  });

  test('a genuinely completed base turn is not reopened for a late steered event', async t => {
    const f = await fixture(t), native = await f.native('late-steering-after-completion'), remote = await f.acp('acp-late-steering-after-completion', native.session.id);
    const recorder = await f.recorder(); recorder.attach(remote.session, native.session);
    const pending = remote.session.prompt('completed base');
    const start = remote.session.events.find(event => event.type === 'turn_start');
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await pending; await recorder.flush();
    remote.session._emit({ type: 'user_message', turnId: start.turnId, requestId: 'late-after-completion', delivery: 'steered', text: 'must not reopen' });
    await assert.rejects(recorder.flush(), { code: 'native_turn_conflict' });
    assert.deepEqual(native.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message', 'turn/end']);
  });

  test('late steering ACK records Host-admitted attachment content before ending its original native turn', async t => {
    const f = await fixture(t), native = await f.native('late-steering'), remote = await f.acp('acp-late-steering', native.session.id), recorder = await f.recorder();
    const ack = gate(), requestId = 'late-steer', admitted = [{type:'text',text:'consider this'}, {type:'text',text:'Host-admitted file reference: /remote/work/report.pdf'}];
    remote.controller.steer = () => ack.promise;
    remote.session.nativeContentFor = event => event.requestId === requestId ? admitted : undefined;
    recorder.attach(remote.session,native.session);
    const prompt = remote.session.prompt('original'); await recorder.flush();
    const steering = remote.session.steer('consider this',{requestId,attachments:[{type:'text',text:admitted[1].text}]});
    remote.pending[0].resolve({stopReason:'end_turn'}); await tick(); await recorder.flush();
    assert.deepEqual(native.session.snapshotEvents().map(event=>event.type),['turn/start','user/message']);
    ack.resolve({outcome:'injected'}); await steering; await prompt; await recorder.flush();
    assert.deepEqual(native.session.snapshotEvents().map(event=>event.type),['turn/start','user/message','user/message','turn/end']);
    assert.deepEqual(native.session.deriveMessages()[1].content,admitted);
    assert.equal(remote.controller.cancelCalls,0);
  });

  test('projection rebuild restores the numeric counter and suppresses replay duplicates', async t => {
    const f = await fixture(t), initial = await f.native('restored'), remote = await f.acp('acp-restored', initial.session.id), recorder = await f.recorder();
    recorder.attach(remote.session, initial.session);
    const pending = remote.session.prompt('persisted user content'); await recorder.flush();
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await pending; await recorder.flush();
    const seed = JSON.parse(JSON.stringify(initial.session.snapshotEvents()));
    await recorder.dispose(); initial.detach();
    const restored = await f.native('restored', seed), nextRecorder = await f.recorder();
    const restoredCount = restored.session.seq; // DSH itself appends session/end-seed on restore.
    assert.deepEqual(f.ctx.sessionProjections.getProjections(restored.session, [REMOTE_SESSION_PROJECTION_KEY]).values[REMOTE_SESSION_PROJECTION_KEY], { remote: true });
    assert.equal(restored.session.seq, restoredCount); // The public fact rebuilds before any private ACP attach/RPC.
    const reads = [], subscriptions = [], eventsSince = remote.session.eventsSince.bind(remote.session), subscribe = remote.session.subscribe.bind(remote.session);
    remote.session.eventsSince = (cursor, options) => { reads.push({ cursor, options }); return eventsSince(cursor, options); };
    remote.session.subscribe = (fn, options) => { subscriptions.push(options); return subscribe(fn, options); };
    nextRecorder.attach(remote.session, restored.session); await nextRecorder.flush();
    assert.deepEqual(reads, [{ cursor: null, options: { tail: true, limit: 1000 } }], 'known native history reads only one recent page');
    assert.deepEqual(subscriptions, [{ replay: false }], 'known native history never scans from cursor zero');
    assert.equal(restored.session.seq, restoredCount);
    const next = remote.session.prompt('after restore'); await nextRecorder.flush();
    remote.pending[1].resolve({ stopReason: 'end_turn' }); await next; await nextRecorder.flush();
    assert.deepEqual(restored.session.snapshotEvents().filter(event => event.type === 'turn/start').map(event => event.data.turn), [1, 2]);
    assert.equal(f.list.summaryFor(restored.session).blank, false);
  });

  test('pre-admission rejects unsupported native content before any remote or native turn', async t => {
    const f = await fixture(t), native = await f.native('admission'), remote = await f.acp('acp-admission', native.session.id), recorder = await f.recorder();
    recorder.attach(remote.session, native.session); await recorder.flush();
    await assert.rejects(recorder.prepare(remote.session, '', { attachments: [{ type: 'image', mimeType: 'image/png', data: 'AA==' }] }), { code: 'native_content_admission_required' });
    assert.equal(remote.calls.length, 0); assert.equal(native.session.seq, 0); assert.equal(f.list.summaryFor(native.session).blank, true);
    await recorder.prepare(remote.session, 'admitted text'); assert.equal(native.session.seq, 0);
    const pending = remote.session.prompt('admitted text'); await recorder.flush();
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await pending; await recorder.flush();
    assert.equal(native.session.deriveMessages()[0].content[0].text, 'admitted text');
  });

  test('explicit file-reference text records exactly the ACP content without embeddedContext capability', async t => {
    const f = await fixture(t), native = await f.native('file-reference'), remote = await f.acp('acp-file-reference', native.session.id), recorder = await f.recorder();
    recorder.attach(remote.session, native.session);
    const options = { attachments: [{ type: 'text', name: 'archive.zip', remotePath: '/remote/work/.dsh-attachments/session/id/archive.zip', size: 123,
      text: 'Uploaded file: archive.zip (123 bytes) at /remote/work/.dsh-attachments/session/id/archive.zip' }] };
    const admitted = await recorder.prepare(remote.session, 'Inspect this file', options);
    const pending = remote.session.prompt('Inspect this file', options); await recorder.flush();
    assert.deepEqual(remote.calls[0], admitted);
    assert.deepEqual(native.session.deriveMessages()[0].content, remote.calls[0]);
    assert.equal(remote.session.bufferedEvents().find(event => event.type === 'user_message').attachments[0].remotePath, options.attachments[0].remotePath);
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await pending; await recorder.flush();
    assert.equal(f.nativeCalls(), 0);
  });

  test('existing nonblank native conversations are preserved and never rebound remotely', async t => {
    const f = await fixture(t), native = await f.native('native-history'), remote = await f.acp('acp-foreign', native.session.id), recorder = await f.recorder();
    native.session.append([
      ['turn/start', { turn: 1 }],
      ['user/message', { id: 'native-user', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'native conversation' }] }, { surfaceOp: 'append' }],
      ['turn/end', { turn: 1, reason: { kind: 'completed' } }],
    ]);
    const before = native.session.seq;
    assert.throws(() => recorder.attach(remote.session, native.session), { code: 'native_session_not_blank' });
    assert.equal(native.session.seq, before); assert.equal(remote.calls.length, 0);
  });

  // The records of a turn the application's own session-auto-resume service ran in a conversation, in the order its
  // record carries them: the turn opens, a step and a system message precede its first message, which names that service.
  const applicationTurn = (turn, first, end = ['turn/end', { turn, reason: { kind: 'aborted', reason: { kind: 'disposed' } } }]) => [
    ['turn/start', { turn }],
    ['agent/inbox/spliced', { target: 'inbox', start: 1, inserted: 1 }],
    ['step/start', { turn, step: 1 }],
    ['system/message', { turn, step: 1, message: { content: [{ type: 'text', text: 'system' }] } }, { surfaceOp: 'append' }],
    ['user/message', { id: 'native-' + turn, role: 'user', source: { kind: first }, content: [{ type: 'text', text: 'continued' }] }, { surfaceOp: 'append' }],
    ['user/message', { id: 'native-' + turn + '-time', role: 'user', source: { kind: 'time-context' }, content: [{ type: 'text', text: 'time' }] }, { surfaceOp: 'append' }],
    ['step/end', { turn, step: 1 }],
    end,
  ];
  const fold = events => events.reduce((state, [type, data]) => remoteTurnProjectionDefinition.apply(state, { type, data, seq: 0 }),
    remoteTurnProjectionDefinition.init({ id: 'session-fold', isSeeded: false }));
  const remoteTurns = count => Array.from({ length: count }, (_, n) => [
    ['turn/start', { turn: n + 1 }],
    ['user/message', { id: remoteMessageId('session-fold', 'acp-fold', 'turn-' + n), role: 'user', source: { kind: 'user' }, content: [] }],
    ['turn/end', { turn: n + 1, reason: { kind: 'completed' } }],
  ]).flat();

  test('a turn the application started by itself in a bound conversation is neither remote history nor a native one', () => {
    const ended = fold([...remoteTurns(2), ...applicationTurn(3, 'session-auto-resume')]);
    assert.deepEqual({ foreign: ended.foreign, lastTurn: ended.lastTurn, open: ended.open, messages: Object.keys(ended.messages).length }, { foreign: false, lastTurn: 3, open: null, messages: 2 });
    const running = fold([...remoteTurns(2), ...applicationTurn(3, 'session-auto-resume', null)].filter(event => event));
    assert.deepEqual({ foreign: running.foreign, open: running.open }, { foreign: false, open: { turn: 3, messageId: null, application: true } });
  });

  test('an application turn refused before its first step leaves the conversation remote', () => {
    const refused = fold([...remoteTurns(2), ['turn/start', { turn: 3 }], ['turn/end', { turn: 3, reason: { kind: 'aborted', reason: { kind: 'hook', reason: 'remote turn: refused' } } }]]);
    assert.deepEqual({ foreign: refused.foreign, lastTurn: refused.lastTurn, open: refused.open }, { foreign: false, lastTurn: 3, open: null });
    const stepped = fold([...remoteTurns(2), ['turn/start', { turn: 3 }], ['step/start', { turn: 3, step: 1 }], ['step/end', { turn: 3, step: 1 }], ['turn/end', { turn: 3, reason: { kind: 'aborted', reason: { kind: 'hook', reason: 'remote turn: refused' } } }]]);
    assert.equal(stepped.foreign, true, 'a step without a message is still a foreign history');
  });

  test('a native turn a person started is still a foreign history, wherever its steps stand', () => {
    assert.equal(fold([...remoteTurns(2), ...applicationTurn(3, 'user')]).foreign, true, 'its first message is a person’');
    assert.equal(fold([...remoteTurns(2), ['turn/start', { turn: 3 }], ['step/start', { turn: 3, step: 1 }], ['step/end', { turn: 3, step: 1 }], ['turn/end', { turn: 3, reason: { kind: 'completed' } }]]).foreign, true, 'steps, then no message');
    assert.equal(fold([...remoteTurns(2), ['turn/start', { turn: 3 }], ['step/start', { turn: 3, step: 1 }]]).foreign, false, 'steps alone wait for the first message');
    assert.equal(fold([['step/start', { turn: 1, step: 1 }]]).foreign, true, 'a step outside any turn');
    assert.equal(fold([...remoteTurns(2), ['turn/start', { turn: 3 }], ['user/message', { id: remoteMessageId('session-fold', 'acp-fold', 'turn-2'), role: 'user', source: { kind: 'user' }, content: [] }], ['step/start', { turn: 3, step: 1 }]]).foreign, true, 'a step beside a remote message');
  });

  test('a bound conversation in which the application ran a turn attaches again to its remote Agent, running or ended', async t => {
    const f = await fixture(t), native = await f.native('application-turn'), remote = await f.acp('acp-application-turn', native.session.id), recorder = await f.recorder();
    const detach = recorder.attach(remote.session, native.session);
    const first = remote.session.prompt('remote work'); await recorder.flush(); remote.pending[0].resolve({ stopReason: 'end_turn' }); await first; await recorder.flush();
    await detach();
    native.session.append(applicationTurn(2, 'session-auto-resume', null).filter(event => event));
    const next = await f.recorder();
    const during = next.attach(remote.session, native.session); await next.flush();
    assert.equal(next.stateOf(native.session).foreign, false);
    assert.deepEqual(next.stateOf(native.session).open, { turn: 2, messageId: null, application: true });
    native.session.append([['turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'disposed' } } }]]);
    await during();
    const again = await f.recorder(), detached = again.attach(remote.session, native.session); await again.flush();
    assert.equal(again.stateOf(native.session).foreign, false); assert.equal(Object.keys(again.stateOf(native.session).messages).length, 1);
    await detached();
  });

  test('an attached recorder cancels a running application turn by hook and then records the remote turn that takes over', async t => {
    const f = await fixture(t), native = await f.native('application-takeover'), remote = await f.acp('acp-application-takeover', native.session.id);
    let agent;
    const recorder = await f.recorder({ agents: { get: id => id === native.session.id ? agent : undefined } });
    const detach = recorder.attach(remote.session, native.session);
    const first = remote.session.prompt('remote work'); await recorder.flush(); remote.pending[0].resolve({ stopReason: 'end_turn' }); await first; await recorder.flush();
    native.session.append(applicationTurn(2, 'session-auto-resume', null).filter(event => event));
    const causes = [];
    agent = {
      session: native.session, status: 'running', inbox: { nextTurn: [], nextStep: [] },
      cancel(cause) {
        causes.push(cause); agent.status = 'idle';
        native.session.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: cause } });
      },
      async whenIdle() {},
    };
    const pending = remote.session.prompt('remote take over'); await recorder.flush();
    assert.deepEqual(causes, [{ kind: 'hook', reason: 'remote turn: superseded by the remote Agent' }]);
    assert.equal(recorder.stateOf(native.session).foreign, false);
    remote.pending[1].resolve({ stopReason: 'end_turn' }); await pending; await recorder.flush();
    assert.deepEqual(native.session.snapshotEvents().filter(event => event.type === 'turn/start').map(event => event.data.turn), [1, 2, 3]);
    assert.deepEqual(native.session.snapshotEvents().filter(event => event.type === 'turn/end').map(event => event.data.reason), [
      { kind: 'completed' }, { kind: 'aborted', reason: { kind: 'hook', reason: 'remote turn: superseded by the remote Agent' } }, { kind: 'completed' },
    ]);
    assert.equal(recorder.stateOf(native.session).open, null);
    await detach();
  });

  test('attaching while the application turn runs cancels its native activity; an uncancellable application turn still conflicts', async t => {
    const f = await fixture(t), native = await f.native('application-cancel'), remote = await f.acp('acp-application-cancel', native.session.id);
    let agent, agentError;
    const recorder = await f.recorder({ agents: { get: id => id === native.session.id ? agent : undefined } });
    const detach = recorder.attach(remote.session, native.session);
    const first = remote.session.prompt('remote work'); await recorder.flush(); remote.pending[0].resolve({ stopReason: 'end_turn' }); await first; await recorder.flush();
    await detach();
    native.session.append(applicationTurn(2, 'session-auto-resume', null).filter(event => event));
    const causes = [];
    agent = {
      session: native.session, status: 'running', inbox: { nextTurn: [], nextStep: [] },
      cancel(cause) { causes.push(cause); agent.status = 'idle'; native.session.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: cause } }); },
      async whenIdle() {},
    };
    const attached = recorder.attach(remote.session, native.session); await recorder.flush();
    assert.deepEqual(causes, [{ kind: 'hook', reason: 'remote turn: the remote conversation was attached' }]);
    assert.equal(recorder.stateOf(native.session).open, null);
    await attached();
    // The application turn runs again but its agent is no longer cancelable: the remote turn must fail closed.
    native.session.append(applicationTurn(3, 'session-auto-resume', null).filter(event => event));
    agent = undefined;
    const failed = await f.recorder({ agents: { get: () => undefined }, onError: error => { agentError = error; } });
    const off = failed.attach(remote.session, native.session); await failed.flush();
    const pendingError = remote.session.prompt('cannot record beside it'); pendingError.catch(() => {});
    await assert.rejects(failed.flush(), { code: 'native_turn_conflict' });
    assert.equal(agentError.code, 'native_turn_conflict');
    await off().catch(() => {});
  });

  test('a Session in which only the application ran a turn is still not blank for a new remote conversation', async t => {
    const f = await fixture(t), native = await f.native('application-only'), remote = await f.acp('acp-application-only', native.session.id), recorder = await f.recorder();
    native.session.append(applicationTurn(1, 'session-auto-resume'));
    assert.deepEqual({ foreign: recorder.stateOf(native.session).foreign, lastTurn: recorder.stateOf(native.session).lastTurn }, { foreign: false, lastTurn: 1 });
    assert.throws(() => recorder.attach(remote.session, native.session), { code: 'native_session_not_blank' });
  });

  test('actual SessionStore eviction blocks stale writes without cancelling the external task', async t => {
    const f = await fixture(t), native = await f.native('evicted'), remote = await f.acp('acp-evicted', native.session.id), recorder = await f.recorder();
    recorder.attach(remote.session, native.session);
    const pending = remote.session.prompt('survive UI cache eviction'); await recorder.flush();
    native.detach(); assert.equal(f.ctx.sessions.get(native.session.id), undefined);
    remote.pending[0].resolve({ stopReason: 'end_turn' }); assert.equal((await pending).stopReason, 'end_turn');
    await assert.rejects(recorder.flush(), { code: 'native_session_unavailable' });
    assert.equal(remote.controller.cancelCalls, 0); assert.equal(native.session.seq, 2);
    const seed = JSON.parse(JSON.stringify(native.session.snapshotEvents()));
    await assert.rejects(recorder.dispose(), { code: 'native_session_unavailable' });
    const retained = await f.native('evicted', seed), recovered = await f.recorder();
    recovered.attach(remote.session, retained.session); await recovered.flush();
    assert.deepEqual(retained.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message', 'session/end-seed', 'turn/end']);
    assert.equal(remote.controller.cancelCalls, 0);
  });

  test('durable replay records only the Host-admitted content and keeps a remotely active turn open', async t => {
    const f = await fixture(t), native = await f.native('durable-admission'), remote = await f.acp('acp-durable-admission', native.session.id);
    const requestId = 'host-admitted-request';
    const admission = [{ type: 'text', text: 'actual admitted content before Host crash' }];
    // The private Host mapping survives separately from the canonical journal.
    remote.session.nativeContentFor = event => event.requestId === requestId ? admission : undefined;
    const pending = remote.session.prompt(admission[0].text, { requestId });
    const start = remote.session.events.find(event => event.type === 'turn_start');
    assert.equal(start.content, undefined);
    start.nativeContent = [{ type: 'text', text: 'untrusted remote injection' }];
    const recorder = await f.recorder(); recorder.attach(remote.session, native.session); await recorder.flush();
    assert.deepEqual(native.session.deriveMessages()[0].content, admission);
    assert.deepEqual(native.session.snapshotEvents().map(event => event.type), ['turn/start', 'user/message']);
    // There is no orphan/failed turn merely because the local recorder restarted.
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await pending; await recorder.flush();
    assert.equal(native.session.snapshotEvents().filter(event => event.type === 'turn/end').length, 1);
    assert.equal(native.session.snapshotEvents().at(-1).data.reason.kind, 'completed');
  });

  test('unadmitted historical turns stay only in canonical ACP history without blocking later live recording', async t => {
    const f = await fixture(t), native = await f.native('unadmitted-replay'), remote = await f.acp('acp-unadmitted-replay', native.session.id);
    const pending = remote.session.prompt('old unadmitted content', { requestId: 'unadmitted' }); pending.catch(() => {});
    const start = remote.session.events.find(event => event.type === 'turn_start');
    start.nativeContent = [{ type: 'text', text: 'forged admission' }];
    remote.session._emit({ type: 'user_message', turnId: start.turnId, requestId: 'old-steered', delivery: 'steered', text: 'old steered input' });
    const recorder = await f.recorder(); recorder.attach(remote.session, native.session);
    await recorder.flush();
    assert.equal(native.session.seq, 0, 'history must not invent a native prompt');
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await pending; await recorder.flush();
    assert.equal(native.session.seq, 0, 'the skipped turn remains a canonical ACP-only record');
    const next = remote.session.prompt('fresh live input'); await recorder.flush();
    assert.deepEqual(native.session.deriveMessages().map(message => message.content[0].text), ['fresh live input']);
    remote.pending[1].resolve({ stopReason: 'end_turn' }); await next; await recorder.flush();
    assert.equal(native.session.snapshotEvents().filter(event => event.type === 'turn/end').length, 1);
  });

  test('reattach skips old ACP-only turns without conflicting with the active native turn', async t => {
    const f = await fixture(t), native = await f.native('active-reattach'), remote = await f.acp('acp-active-reattach', native.session.id), recorder = await f.recorder();
    const old = remote.session.prompt('old ACP-only turn', { requestId: 'old-acp-only' });
    const detach = recorder.attach(remote.session, native.session); await recorder.flush();
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await old; await recorder.flush();
    const active = remote.session.prompt('active native turn'); await recorder.flush();
    assert.equal(recorder.stateOf(native.session).open.turn, 1);
    await detach();
    const restored = await f.recorder(); restored.attach(remote.session, native.session); await restored.flush();
    assert.equal(restored.stateOf(native.session).open.turn, 1, 'reattach preserves the active native turn');
    remote.pending[1].resolve({ stopReason: 'end_turn' }); await active; await restored.flush();
    assert.equal(native.session.snapshotEvents().filter(event => event.type === 'turn/end').length, 1);
  });

  test('bounded replay and later live steering ignore a base turn outside the tail', async t => {
    const f = await fixture(t), native = await f.native('bounded-acp-only'), remote = await f.acp('acp-bounded-acp-only', native.session.id), recorder = await f.recorder();
    const detach = recorder.attach(remote.session, native.session);
    const first = remote.session.prompt('recorded native base'); await recorder.flush();
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await first; await recorder.flush();
    await detach();
    remote.session.maxEvents = 6;
    remote.session._emit({ type: 'turn_start', turnId: 'start-before-tail', requestId: 'unadmitted-before-tail', submitted: true });
    for (let index = 0; index < 7; index++) remote.session._emit({ type: 'assistant_message', turnId: 'start-before-tail', text: 'historical output' });
    remote.session._emit({ type: 'user_message', turnId: 'start-before-tail', requestId: 'late-steered', delivery: 'steered', text: 'late historical steering' });
    assert.equal(remote.session.eventsSince(null, { tail: true, limit: 6 }).events.some(event => event.type === 'turn_start'), false);
    const restored = await f.recorder(); restored.attach(remote.session, native.session); await restored.flush();
    assert.deepEqual(native.session.deriveMessages().map(message => message.content[0].text), ['recorded native base']);
    remote.session._emit({ type: 'user_message', turnId: 'start-before-tail', requestId: 'live-steered-after-tail', delivery: 'steered', text: 'live steering for ACP-only turn' });
    remote.session._emit({ type: 'stop', turnId: 'start-before-tail', submitted: true, stopReason: 'end_turn' }); await restored.flush();
    assert.deepEqual(native.session.deriveMessages().map(message => message.content[0].text), ['recorded native base']);
    const live = remote.session.prompt('live after bounded ACP-only turn'); await restored.flush();
    assert.deepEqual(native.session.deriveMessages().map(message => message.content[0].text), ['recorded native base', 'live after bounded ACP-only turn']);
    remote.pending[1].resolve({ stopReason: 'end_turn' }); await live; await restored.flush();
  });

  test('live execution without durable native admission still fails closed', async t => {
    const f = await fixture(t), native = await f.native('unadmitted-live'), remote = await f.acp('acp-unadmitted-live', native.session.id), recorder = await f.recorder();
    recorder.attach(remote.session, native.session);
    const event = { type: 'turn_start', turnId: 'live-without-admission', requestId: 'missing-admission', generation: remote.session.generation, submitted: true };
    for (const observer of remote.session.turnLifecycleSubscribers) observer(event);
    await assert.rejects(recorder.flush(), { code: 'native_turn_history_gap' });
    assert.equal(native.session.seq, 0);
  });

  test('detached steering and its genuine stop replay before any orphan reconciliation', async t => {
    const f = await fixture(t), native = await f.native('detached-steer-replay'), remote = await f.acp('acp-detached-steer-replay', native.session.id), recorder = await f.recorder();
    const detach = recorder.attach(remote.session, native.session);
    const pending = remote.session.prompt('base before detach'); await recorder.flush(); await detach();
    const steered = remote.session.steer('steered while detached', { requestId: 'detached-steer' });
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await Promise.all([pending, steered]);
    const reopened = await f.recorder(); reopened.attach(remote.session, native.session); await reopened.flush();
    assert.deepEqual(native.session.deriveMessages().map(message => message.content[0].text), ['base before detach', 'steered while detached']);
    assert.deepEqual(native.session.snapshotEvents().filter(event => event.type === 'turn/end').map(event => event.data.reason.kind), ['completed']);
  });

  test('a retained genuine stop wins over idle orphan cleanup', async t => {
    const f = await fixture(t), native = await f.native('detached-stop-replay'), remote = await f.acp('acp-detached-stop-replay', native.session.id), recorder = await f.recorder();
    const detach = recorder.attach(remote.session, native.session);
    const pending = remote.session.prompt('completed while detached'); await recorder.flush(); await detach();
    remote.pending[0].resolve({ stopReason: 'end_turn' }); await pending;
    const reopened = await f.recorder(); reopened.attach(remote.session, native.session); await reopened.flush();
    assert.deepEqual(native.session.snapshotEvents().filter(event => event.type === 'turn/end').map(event => event.data.reason.kind), ['completed']);
    assert.equal(reopened.stateOf(native.session).open, null);
  });

  for (const agent of ['claude', 'codex', 'pi']) test(`bounded replay closes a known idle orphan before admitting later completed turns: ${agent}`, async t => {
    const f = await fixture(t), native = await f.native('orphan-before-replay-'+agent), remote = await f.acp('acp-orphan-before-replay-'+agent, native.session.id, agent), recorder = await f.recorder();
    const detach = recorder.attach(remote.session, native.session);
    const first = remote.session.prompt('native turn left open by Host restart'); await recorder.flush();
    await detach(); remote.pending[0].resolve({ stopReason: 'end_turn' }); await first;
    const second = remote.session.prompt('later ACP turn completed while recorder was detached');
    remote.pending[1].resolve({ stopReason: 'end_turn' }); await second;
    assert.equal(recorder.stateOf(native.session).open.turn, 1);
    // The bounded resume page contains only the later turn_start/stop. The old
    // orphan must be closed before this page, not after its conflicting start.
    remote.session.maxEvents = 2;
    assert.deepEqual(remote.session.eventsSince(null, { tail: true, limit: 2 }).events.map(event => event.type), ['turn_start', 'stop']);
    const laterStart = remote.session.events.filter(event => event.type === 'turn_start').at(-1);
    remote.session.nativeContentFor = event => event.requestId === laterStart.requestId ? [{ type: 'text', text: 'later ACP turn completed while recorder was detached' }] : undefined;
    const reopened = await f.recorder(); reopened.attach(remote.session, native.session); await reopened.flush();
    const events = native.session.snapshotEvents();
    assert.deepEqual(events.filter(event => event.type === 'turn/start').map(event => event.data.turn), [1, 2]);
    const ends = events.filter(event => event.type === 'turn/end').map(event => event.data.reason);
    assert.deepEqual(ends.map(reason => reason.kind), ['aborted', 'completed']);
    assert.match(ends[0].reason.reason, /without an observed end$/);
    assert.equal(reopened.stateOf(native.session).open, null);
  });

  // The application's own rule (dsh-session-auto-resume): such a latest turn is continued with the native Agent at the next start.
  const applicationResumes = reason => reason.kind === 'interrupted' || (reason.kind === 'aborted' && reason.reason?.kind === 'disposed');
  test('a resumed idle adapter closes only its known orphan and continues at the next counter', async t => {
    const f = await fixture(t), native = await f.native('orphan'), remote = await f.acp('acp-orphan', native.session.id), recorder = await f.recorder();
    const detach = recorder.attach(remote.session, native.session);
    const pending = remote.session.prompt('real prompt before connection loss'); await recorder.flush();
    await detach(); await recorder.dispose(); await remote.session.dispose(); await assert.rejects(pending, { code: 'runtime_shutdown' });
    assert.equal(native.session.seq, 2);
    const resumed = await f.acp('acp-orphan', native.session.id), nextRecorder = await f.recorder();
    nextRecorder.attach(resumed.session, native.session); await nextRecorder.flush();
    const closed = native.session.snapshotEvents().at(-1);
    assert.equal(closed.type, 'turn/end');
    assert.deepEqual({ kind: closed.data.reason.kind, cause: closed.data.reason.reason.kind }, { kind: 'aborted', cause: 'hook' });
    assert.equal(applicationResumes(closed.data.reason), false, 'the application must not continue a remote turn with its native Agent');
    const next = resumed.session.prompt('actual resumed prompt'); await nextRecorder.flush();
    resumed.pending[0].resolve({ stopReason: 'end_turn' }); await next; await nextRecorder.flush();
    assert.deepEqual(native.session.snapshotEvents().filter(event => event.type === 'turn/start').map(event => event.data.turn), [1, 2]);
  });
  test('authorized remote fork inherits real native history without replaying execution', async t => {
    const f=await fixture(t), parent=await f.native('fork-parent'), source=await f.acp('fork-source',parent.session.id), recorder=await f.recorder();
    recorder.attach(source.session,parent.session);
    const first=source.session.prompt('parent context');await recorder.flush();source.pending[0].resolve({stopReason:'end_turn'});await first;await recorder.flush();
    const parentSeq=parent.session.seq,boundary=parentSeq-1;
    const nativeChild=await forkNativeSession(f.ctx,parent.session,'fork-child',boundary);
    const child=await f.acp('fork-remote-child',nativeChild.id);
    child.session.forkOrigin={sourceId:source.session.id,sourceDshSessionId:parent.session.id};
    const proof={operationId:'fork-op',sourceId:source.session.id,sourceDshSessionId:parent.session.id,childId:child.session.id,childDshSessionId:nativeChild.id,nativeBoundary:boundary,ancestors:[]};
    assert.equal(recorder.inspect(nativeChild).inherited.length,1);
    assert.equal(f.ctx.sessionProjections.getProjections(nativeChild,[REMOTE_SESSION_PROJECTION_KEY]).values[REMOTE_SESSION_PROJECTION_KEY].remote,true);
    assert.throws(()=>recorder.attach(child.session,nativeChild),{code:'native_fork_unbound'});
    child.session.events.push({type:'turn_start',inherited:true,submitted:true,turnId:'inherited-only',seq:++child.session.eventSeq,generation:child.session.generation});
    const childSeq=nativeChild.seq;
    recorder.attach(child.session,nativeChild,{forkOrigin:proof});await recorder.flush();assert.equal(nativeChild.seq,childSeq);
    const next=child.session.prompt('child only');await recorder.flush();child.pending[0].resolve({stopReason:'end_turn'});await next;await recorder.flush();
    assert.deepEqual(nativeChild.snapshotEvents().filter(event=>event.type==='turn/start').map(event=>event.data.turn),[1,2]);
    assert.equal(parent.session.seq,parentSeq);assert.equal(f.nativeCalls(),0);
  });
  test('fork-of-fork requires the explicit ancestor chain and rejects a wrong prefix', async t => {
    const f=await fixture(t), parent=await f.native('ancestor'), source=await f.acp('ancestor-acp',parent.session.id), recorder=await f.recorder();
    recorder.attach(source.session,parent.session);const one=source.session.prompt('ancestor');await recorder.flush();source.pending[0].resolve({stopReason:'end_turn'});await one;await recorder.flush();
    const rootBoundary=parent.session.seq-1,childNative=await forkNativeSession(f.ctx,parent.session,'descendant',rootBoundary);
    const child=await f.acp('descendant-acp',childNative.id);child.session.forkOrigin={sourceId:source.session.id,sourceDshSessionId:parent.session.id};
    const proof={sourceId:source.session.id,sourceDshSessionId:parent.session.id,childId:child.session.id,childDshSessionId:childNative.id,nativeBoundary:rootBoundary,ancestors:[]};
    recorder.attach(child.session,childNative,{forkOrigin:proof});const two=child.session.prompt('descendant');await recorder.flush();child.pending[0].resolve({stopReason:'end_turn'});await two;await recorder.flush();
    const boundary=childNative.seq-1,grandNative=await forkNativeSession(f.ctx,childNative,'grandchild',boundary),grand=await f.acp('grandchild-acp',grandNative.id);
    grand.session.forkOrigin={sourceId:child.session.id,sourceDshSessionId:childNative.id};
    const nextProof={sourceId:child.session.id,sourceDshSessionId:childNative.id,childId:grand.session.id,childDshSessionId:grandNative.id,nativeBoundary:boundary,ancestors:[]};
    assert.throws(()=>recorder.attach(grand.session,grandNative,{forkOrigin:nextProof}),{code:'native_fork_history_mismatch'});
    nextProof.ancestors=[{sourceId:source.session.id,sourceDshSessionId:parent.session.id,nativeBoundary:rootBoundary}];
    assert.throws(()=>recorder.attach(grand.session,grandNative,{forkOrigin:{...nextProof,nativeBoundary:boundary-1}}),{code:'native_fork_unbound'});
    recorder.attach(grand.session,grandNative,{forkOrigin:nextProof});const three=grand.session.prompt('grandchild');await recorder.flush();grand.pending[0].resolve({stopReason:'end_turn'});await three;await recorder.flush();
    assert.deepEqual(grandNative.snapshotEvents().filter(event=>event.type==='turn/start').map(event=>event.data.turn),[1,2,3]);assert.equal(f.nativeCalls(),0);
  });

  test('a blank native Session backfills a journal of more than one page: a turn whose stop is on a later page is recorded once and ends with its real stop, not as an idle orphan', async t => {
    const { AcpStore } = await import('../lib/acp.js');
    const { mkdtempSync, rmSync } = await import('node:fs');
    const dir = mkdtempSync(join(tmpdir(), 'dsh-recorder-backlog-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const f = await fixture(t), native = await f.native('multipage-backlog');
    // A durable journal, as the runtime gives a Session: in memory it keeps only its newest 1000 events, so a
    // backlog of more than that is handed over to a subscriber in pages, the first before subscribe() returns.
    const store = new AcpStore({ storePath: join(dir, 'sessions.json') });
    const pending = [];
    const controller = {
      ready: Promise.resolve({ sessionId: 'remote-acp-multipage-backlog', protocolCwd: '/remote/work', initialize: { agentCapabilities: { promptCapabilities: { image: true } }, _meta: { steering: { supported: true } } }, sessionResponse: { sessionId: 'remote-acp-multipage-backlog', modes: { currentModeId: 'default', availableModes: [{ id: 'acceptEdits' }] } } }),
      setMode: async () => ({}),
      prompt: () => { const next = gate(); pending.push(next); return next.promise; },
      steer: async () => ({ outcome: 'injected' }),
      async cancel() { pending.at(-1)?.resolve({ stopReason: 'cancelled' }); return true; },
      async dispose() {}, async close() {},
    };
    const acpSession = new AcpSession({ id: 'acp-multipage-backlog', dshSessionId: native.session.id, agent: 'claude', profile: { id: 'fixture', host: 'unused.invalid', user: 'fixture', authMethod: 'key' }, remotePath: '/remote/work', connectImpl: () => controller, eventStore: store, onEvent: event => store.appendEvent(acpSession.id, event) });
    t.after(() => acpSession.dispose());
    await acpSession.start();
    const text = 'turn whose stop is on a later page';
    const first = acpSession.prompt(text);
    const start = acpSession.events.find(event => event.type === 'turn_start');
    // The Host's own admission of that prompt survives apart from the journal, which keeps no content of a turn_start.
    acpSession.nativeContentFor = event => event.type === 'turn_start' && event.turnId === start.turnId ? [{ type: 'text', text }] : undefined;
    // Output of the turn, as the Agent reports it, pushes its stop beyond the second page.
    for (let index = 0; index < 2005; index++) acpSession._emit({ type: 'text', turnId: start.turnId, text: 'padding ' + index });
    pending[0].resolve({ stopReason: 'end_turn' }); await first;
    const stop = acpSession.events.find(event => event.type === 'stop' && event.turnId === start.turnId);
    assert.equal(stop.stopReason, 'end_turn');
    assert.ok(start.seq <= 1000 && stop.seq > 2000, `turn_start at ${start.seq} is on the first page, its stop at ${stop.seq} beyond the second`);
    assert.equal(acpSession.events[0].seq > start.seq, true, 'the turn_start is no longer in memory');
    const failures = [], recorder = await f.recorder({ onError: error => failures.push(error.code) });
    recorder.attach(acpSession, native.session);
    await recorder.flush();
    const events = native.session.snapshotEvents();
    assert.deepEqual(events.map(event => event.type), ['turn/start', 'user/message', 'turn/end'], 'one native turn: start, message, end');
    assert.deepEqual(native.session.deriveMessages().map(message => message.content[0].text), [text]);
    assert.deepEqual(events.at(-1).data.reason, { kind: 'completed' }, 'ended by the real stop, not closed as an idle orphan "without an observed end"');
    assert.equal(events.filter(event => event.type === 'turn/start').length, 1, 'the turn_start is recorded exactly once');
    assert.equal(recorder.stateOf(native.session).open, null);
    assert.deepEqual(failures, []);
    // The recorder is live now: the next turn is recorded as it happens, once.
    const second = acpSession.prompt('after the backlog'); await recorder.flush();
    pending[1].resolve({ stopReason: 'end_turn' }); await second; await recorder.flush();
    assert.deepEqual(native.session.snapshotEvents().filter(event => event.type === 'turn/start').map(event => event.data.turn), [1, 2]);
    assert.deepEqual(native.session.deriveMessages().map(message => message.content[0].text), [text, 'after the backlog']);
    assert.deepEqual(failures, []);
  });

}
