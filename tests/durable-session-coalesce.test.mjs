import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpSession, createAcpRuntime } from '../lib/acp.js';
import { createDurableSession } from '../lib/durable-session.js';
import { buildDurableLaunchSpec } from '../lib/durable-launch.js';
import { recordPath } from '../lib/metadata-store.js';
import { RemoteTurnRecorder, remoteMessageId } from '../lib/remote-turn-recorder.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const until = async (predicate, what) => {
  for (let tries = 0; tries < 400 && !predicate(); tries++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(predicate(), what);
};
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); promise.catch(() => {}); return { promise, resolve, reject }; };
const writes = [];
const settled = () => Promise.all(writes.splice(0));
const profile = { id: 'fixture', host: 'example.invalid', user: 'tester', port: 22, authMethod: 'key' };
const stored = (store, id) => JSON.parse(readFileSync(recordPath(store.root, id), 'utf8'));

// A link whose owner is an AcpSession in this process, with a real store beneath the facade: what reaches the disk is
// what the test sees, without a broker or SSH.
function fixture(t, { createSession = createDurableSession } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-durable-coalesce-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const owners = new Map(), links = [], dispatched = [];
  let runtime;
  function snapshot(owner) {
    return { type: 'attached', epoch: owner.epoch, headSeq: owner.session.eventSeq, state: owner.session.state(), requests: [...owner.session.requests.values()].map(({ promise, ...value }) => value), forkReservation: owner.forkReservation || null };
  }
  function broadcast(owner, event) {
    // Each event is a journal write that settles on disk; a test waits for them before it reads.
    const live = () => links.filter(link => link.owner === owner && !link.closed && link.network);
    for (const link of live()) { const written = link.options.onEvent(event); if (written) writes.push(Promise.resolve(written)); }
    setImmediate(() => { for (const link of live()) link.options.onState(snapshot(owner)); });
  }
  const build = options => {
    const persisted = runtime.store.get(options.sessionOptions.id);
    assert.equal(persisted.remoteExecution.id, options.identity.id, 'identity persisted before launch');
    return { options };
  };
  function createLink(options) {
    const local = { options, network: true, closed: false, owner: null };
    links.push(local);
    local.start = async () => {
      let owner = owners.get(options.identity.id);
      if (!owner) {
        owner = { epoch: 'epoch-' + options.identity.id, prompts: [] };
        const source = options.launchSpec.options.sessionOptions;
        const controller = {
          ready: Promise.resolve({ sessionId: 'remote-' + source.id, protocolCwd: '/remote/repo', capabilities: { agentCapabilities: { promptCapabilities: { image: true } }, steering: { supported: true } }, sessionResponse: { modes: { currentModeId: 'plan', availableModes: [{ id: 'plan' }, { id: 'acceptEdits' }] } } }),
          async setMode() { return {}; },
          async steer() { return { outcome: 'injected' }; },
          prompt(value) { const gate = deferred(); owner.prompts.push({ value, ...gate }); return gate.promise; },
          async cancel() { owner.prompts.at(-1)?.resolve({ stopReason: 'cancelled' }); return true; },
          async close() { owner.prompts.at(-1)?.resolve({ stopReason: 'cancelled' }); },
          async dispose() { throw new Error('Host detach must never dispose the remote adapter'); },
        };
        owner.session = new AcpSession({ ...source, profile, connectImpl: () => controller, onEvent: event => broadcast(owner, event) });
        owners.set(options.identity.id, owner);
        await owner.session.start();
      }
      local.owner = owner;
      await local.reconnect();
      return snapshot(owner);
    };
    local.reconnect = async () => {
      options.onConnection({ state: 'connected' });
      for (const event of local.owner.session.eventsSince({ generation: local.owner.session.generation, seq: options.getCursor() }).events) await options.onEvent(event);
      options.onIdentity({ ...options.identity, epoch: local.owner.epoch });
      await options.onState(snapshot(local.owner));
    };
    local.close = async () => { local.closed = true; };
    local.call = (method, args = {}, { opId } = {}) => {
      if (local.closed) return Promise.reject(Object.assign(new Error('detached'), { code: 'remote_detached' }));
      if (method === 'status') return Promise.resolve(snapshot(local.owner));
      dispatched.push({ method, args, opId });
      const operation = { settled: false };
      const promise = method === 'prompt' || method === 'steer' ? local.owner.session[method](args.text, { requestId: args.requestId, attachments: args.attachments }) : local.owner.session[method]();
      return Promise.resolve(promise).then(value => { operation.settled = true; return value; });
    };
    return local;
  }
  const storePath = join(dir, 'sessions.json');
  function newRuntime() {
    runtime = createAcpRuntime({ storePath, createSession, getProfile: () => profile, buildDurableLaunchSpec: build, createDurableLink: createLink });
    runtime.store.syncFile = () => {};
    return runtime;
  }
  const args = { id: 'host-session', profile, workspaceId: 'workspace', dshSessionId: 'native-session', cwd: dir, remotePath: '/remote/repo', agent: 'claude', permission: 'plan' };
  return { dir, storePath, owners, links, dispatched, newRuntime, snapshot, settled, get runtime() { return runtime; } };
}

// Every write the store is asked for, by kind.
function counting(store) {
  const counts = { commits: 0, checkpoints: 0, flushes: 0 }, upsert = store.upsert.bind(store), checkpoint = store.checkpoint.bind(store);
  store.upsert = (record, options) => { if (options?.kind === 'checkpoint') counts.flushes++; else counts.commits++; return upsert(record, options); };
  store.checkpoint = record => { counts.checkpoints++; return checkpoint(record); };
  return counts;
}

test('frames that change nothing critical are checkpointed, not written in line; a new request and the snapshot after an operation are committed before the caller goes on', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args), link = f.links[0], owner = link.owner, store = runtime.store;
  await tick();
  await until(() => store.dirty.size === 0, 'the frames of the start are on disk');
  await until(() => Date.now() - store.lastWrittenAt.get(session.id) >= store.checkpointIntervalMs, 'the interval since the last checkpoint has passed');
  const counts = counting(store);
  const commits = counts.commits, baseline = session.eventSeq, coalesced = store.metrics.coalescedFrames, written = store.metrics.checkpointWrites;
  for (let index = 0; index < 5; index++) owner.session._emit({ type: 'text', turnId: 'turn', text: 'work ' + index });
  await f.settled();
  assert.equal(session.eventSeq, baseline + 5, 'the journal took every event');
  assert.equal(counts.commits, commits, 'a burst of canonical events commits nothing by itself');
  assert.ok(counts.checkpoints <= 5, 'the frames that follow are checkpoints, never commits');
  await tick();
  assert.equal(counts.checkpoints, 5, 'every frame reached the store as a checkpoint');
  assert.equal(counts.commits, commits, 'none of them was a commit');
  assert.ok(store.metrics.coalescedFrames - coalesced >= 3, 'the frames after the first of a burst are coalesced into one write');
  const afterBurst = store.metrics.checkpointWrites - written;
  assert.ok(afterBurst >= 1 && afterBurst <= 5, 'the burst cost at most one write per frame, and at least one');
  assert.equal(session.eventSeq, baseline + 5);
  assert.equal(store.get(session.id).eventSeq, baseline + 5, 'the record readers see holds the latest frame');
  await until(() => store.dirty.size === 0, 'the last frame of the burst is written once the interval has passed');
  assert.equal(stored(store, session.id).eventSeq, baseline + 5);
  assert.ok(store.metrics.checkpointWrites - written <= 2, 'five frames cost two writes at most');
  assert.ok(store.get(session.id).remoteExecution.lastRemoteSeq <= store.readEvents(session.id).events.at(-1).seq, 'the cursor never leads the journal');

  // A frame carrying a request the Host has not seen is committed before the frame returns.
  owner.session.requests.set('request-1', { requestId: 'request-1', kind: 'prompt', turnId: 'turn-1', status: 'pending', promise: Promise.resolve() });
  const before = counts.commits;
  link.options.onState(f.snapshot(owner));
  assert.equal(counts.commits, before + 1, 'committed in line');
  assert.deepEqual(store.get(session.id).requests.map(request => request.requestId), ['request-1']);
  assert.equal(stored(store, session.id).requests[0].requestId, 'request-1', 'durable before the caller goes on');

  // The reconciliation snapshot after an operation is committed before the operation's result returns.
  const prompt = session.prompt('hello', { requestId: 'prompt-1' });
  await tick();
  owner.session.requests.get('prompt-1').status = 'completed';
  owner.prompts[0].resolve({ stopReason: 'end_turn' });
  const commitsAtReturn = counts.commits + 1;
  await prompt;
  assert.ok(counts.commits >= commitsAtReturn, 'the snapshot after the operation was committed');
  assert.equal(store.get(session.id).requests.find(request => request.requestId === 'prompt-1').status, 'completed');
  assert.equal(stored(store, session.id).requests.at(-1).status, 'completed');

  // Letting go writes what waited for the Session, with the Session's own last word on every field.
  store.checkpoint({ id: session.id, eventSeq: 99 });
  assert.equal(store.dirty.size, 1);
  const closed = await runtime.close(session.id, { preserveHistory: true });
  assert.equal(closed.closed, true);
  assert.equal(store.dirty.size, 0, 'closing commits the whole record');
  const { nativeAdmissions, ...plain } = store.get(session.id);
  assert.deepEqual(stored(store, session.id), plain);
  assert.equal(stored(store, session.id).eventSeq, session.eventSeq);
  assert.equal(stored(store, session.id).remoteExecution.taskStatus, 'closed');
  await runtime.shutdown();
  assert.equal(store.dirty.size, 0);
});

test('a journal that batches keeps the cursor and any snapshot head behind the write', async t => {
  let gate = null;
  const batching = options => createDurableSession({ ...options, persistCanonicalEvent: async (event, session) => { await (gate ? gate.promise : null); options.eventStore.appendEvent(session.id, event); } });
  const f = fixture(t, { createSession: batching }), runtime = f.newRuntime(), session = await runtime.create(f.args), link = f.links[0], owner = link.owner;
  const before = session.eventSeq;
  gate = deferred();
  const writing = link.options.onEvent({ eventVersion: 1, generation: session.generation, seq: before + 1, type: 'text', text: 'batched' });
  assert.equal(typeof writing.then, 'function', 'the link is told when the event is on disk');
  assert.equal(session.eventSeq, before, 'the cursor waits for the journal');
  const framing = link.options.onState({ ...f.snapshot(owner), headSeq: before + 1 });
  let framed = false;
  framing.then(() => { framed = true; });
  await tick();
  assert.equal(framed, false, 'a snapshot ahead of the cursor waits too, without a gap');
  gate.resolve();
  await Promise.all([writing, framing]);
  assert.equal(session.eventSeq, before + 1);
  assert.equal(session.events.at(-1).text, 'batched');
  assert.equal(runtime.store.get(session.id).eventSeq, before + 1);
  assert.throws(() => link.options.onState({ ...f.snapshot(owner), headSeq: before + 2 }), { code: 'durable_event_gap' }, 'a head the journal cannot reach is still refused');
  // A write that fails keeps the cursor and tells the link.
  gate = deferred();
  const failing = link.options.onEvent({ eventVersion: 1, generation: session.generation, seq: before + 2, type: 'text', text: 'never written' });
  gate.reject(Object.assign(new Error('disk full'), { code: 'EIO' }));
  await assert.rejects(failing, /disk full/);
  assert.equal(session.eventSeq, before + 1, 'the cursor did not move');
  gate = null;
  await link.options.onEvent({ eventVersion: 1, generation: session.generation, seq: before + 2, type: 'text', text: 'written on retry' });
  assert.equal(session.eventSeq, before + 2);
  await runtime.shutdown();
});

test('an admission whose mirror is recorded gives up its content, keeps its identity, and never admits that identity again', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args), store = runtime.store;
  const content = [{ type: 'text', text: 'the admitted words' }], fingerprint = 'a'.repeat(64);
  assert.equal(session.nativeAdmissionState('none'), 'none');
  session.registerNativeContent('done', content, fingerprint);
  session.registerNativeContent('pending', content);
  session.registerNativeContent('unknown', content, 'c'.repeat(64));
  session.requests.set('done', { requestId: 'done', kind: 'prompt', turnId: 'turn-done', status: 'completed' });
  session.requests.set('pending', { requestId: 'pending', kind: 'queue', turnId: 'turn-pending', status: 'pending' });
  session.requests.set('unknown', { requestId: 'unknown', kind: 'prompt', turnId: 'turn-unknown', status: 'unknown' });
  assert.equal(session.nativeAdmissionState('done'), 'admitted');
  // The recorder is not there, or says nothing: nothing is given up.
  assert.equal(session.settleNativeAdmissions(undefined), 0);
  assert.equal(session.settleNativeAdmissions(() => false), 0);
  assert.deepEqual(session.nativeContentFor({ requestId: 'done', generation: session.generation }), content);
  // The recorder confirms one turn, and only the finished request whose turn it is gives up its content.
  const asked = [];
  const settled = session.settleNativeAdmissions((turnId, requestId, kind) => { asked.push([turnId, requestId, kind]); return turnId === 'turn-done' && kind === 'prompt'; });
  assert.equal(settled, 1);
  assert.deepEqual(asked, [['turn-done', 'done', 'prompt']]);
  assert.equal(session.nativeAdmissionState('done'), 'settled');
  assert.equal(session.nativeContentFor({ requestId: 'done', generation: session.generation }), undefined);
  assert.equal(session.nativeAdmissionState('pending'), 'admitted');
  assert.equal(session.nativeAdmissionState('unknown'), 'admitted', 'an unknown outcome is never given up');
  assert.deepEqual(session.nativeContentFor({ requestId: 'pending', generation: session.generation }), content);
  // A retry under the settled identity is neither admitted nor persisted again; a different input under it is refused.
  session.registerNativeContent('done', [{ type: 'text', text: 'second try' }], fingerprint);
  assert.equal(session.nativeAdmissionState('done'), 'settled');
  assert.deepEqual(session.nativeContentFor({ requestId: 'done', generation: session.generation }), undefined);
  assert.doesNotThrow(() => session.validateNativeContentInput('done', fingerprint));
  assert.throws(() => session.validateNativeContentInput('done', 'b'.repeat(64)), { code: 'request_conflict' });
  assert.doesNotThrow(() => session.validateNativeContentInput('never', 'd'.repeat(64)));
  assert.throws(() => session.validateNativeContentInput('pending', 'e'.repeat(64)), { code: 'request_outcome_unknown' }, 'a live admission without a proof is still refused');
  assert.throws(() => session.validateNativeContentInput('unknown', 'b'.repeat(64)), { code: 'request_conflict' });
  assert.doesNotThrow(() => session.validateNativeContentInput('unknown', 'c'.repeat(64)));
  // Nothing more to settle, and a settled one is not asked about again.
  assert.equal(session.settleNativeAdmissions(() => true), 0, 'an unfinished request keeps its content whatever the mirror says');
  assert.equal(session.settleNativeAdmissions(() => true), 0);
  await f.settled(); await tick();
  // The tombstone is in the record and on disk, so a facade restored from it knows the identity is settled.
  const record = store.get(session.id);
  assert.deepEqual(record.nativeAdmissions.map(entry => entry.requestId), ['done', 'pending', 'unknown']);
  assert.deepEqual(record.nativeAdmissions[0], { requestId: 'done', fingerprint, turnId: 'turn-done', settledAt: record.nativeAdmissions[0].settledAt });
  assert.equal(stored(store, session.id) && JSON.parse(readFileSync(join(store.root, 'admissions', Buffer.from(session.id).toString('hex') + '.json'), 'utf8')).entries.done.content, undefined);
  const restored = createDurableSession({ ...session.opts, nativeAdmissions: record.nativeAdmissions, persistMetadata: null });
  assert.equal(restored.nativeAdmissionState('done'), 'settled');
  assert.equal(restored.nativeAdmissionState('pending'), 'admitted');
  assert.equal(restored.nativeAdmissionTombstones.get('done').fingerprint, fingerprint);
  assert.throws(() => restored.validateNativeContentInput('done', 'b'.repeat(64)), { code: 'request_conflict' });
  await restored.dispose?.();
  await runtime.shutdown();
});

test('the launcher node is remembered as a critical change, a bad one is ignored, and a steer without an admission is admitted first', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args), link = f.links[0], store = runtime.store, counts = counting(store);
  const before = counts.commits;
  link.options.onLauncher('relative/node');
  link.options.onLauncher('/bin/old\nnode');
  assert.equal(counts.commits, before, 'nothing to remember');
  link.options.onLauncher('/usr/bin/node');
  assert.equal(counts.commits, before + 1, 'committed in line');
  assert.equal(store.get(session.id).remoteExecution.nodePath, '/usr/bin/node');
  link.options.onLauncher('/usr/bin/node');
  assert.equal(counts.commits, before + 1, 'the same node is not written again');
  const upsert = store.upsert;
  store.upsert = () => { throw new Error('disk full'); };
  link.options.onLauncher('/opt/node');
  assert.equal(session.remoteExecution.nodePath, '/usr/bin/node', 'a note that could not be written is not kept');
  store.upsert = upsert;
  // A steer under a new identity admits its text before it is sent; with no turn to steer, the owner refuses it.
  await assert.rejects(session.steer('while nothing runs', { requestId: 'steer-1' }), { code: 'no_active_turn' });
  assert.equal(session.nativeAdmissionState('steer-1'), 'admitted');
  await runtime.shutdown();
});

test('the recorder names the mirror a request needs: the base prompt, its own steered message, either for an injected queue item, nothing without a Session', () => {
  const native = { id: 'dsh-1' }, sessions = new Map([['dsh-1', native]]);
  const state = { messages: {} };
  for (const [turnId, suffix] of [['turn-base', ''], ['turn-steer', 'steer:steer-1'], ['turn-steer', 'steer:queue-1']]) state.messages[remoteMessageId('dsh-1', 'acp_1', turnId, suffix)] = { turn: 1, ended: false, seq: 1 };
  const recorder = new RemoteTurnRecorder({ stateOf: () => state }, { sessions: { get: id => sessions.get(id) } });
  assert.equal(recorder.recordedTurn('dsh-1', 'acp_1', 'turn-base', 'request-1'), true, 'a prompt: the base mirror');
  assert.equal(recorder.recordedTurn('dsh-1', 'acp_1', 'turn-base', 'request-1', 'steer'), false, 'a steer needs its own message, not the turn\'s base');
  assert.equal(recorder.recordedTurn('dsh-1', 'acp_1', 'turn-steer', 'steer-1', 'steer'), true);
  assert.equal(recorder.recordedTurn('dsh-1', 'acp_1', 'turn-steer', 'queue-1', 'queue'), true, 'an injected queue item is mirrored as a steered message');
  assert.equal(recorder.recordedTurn('dsh-1', 'acp_1', 'turn-steer', 'queue-1', 'prompt'), false);
  assert.equal(recorder.recordedTurn('dsh-1', 'acp_1', 'turn-missing', 'request-1'), false, 'no mirror');
  assert.equal(recorder.recordedTurn('dsh-2', 'acp_1', 'turn-base', 'request-1'), false, 'a Session the store no longer retains has no mirror');
});
