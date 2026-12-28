import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { AcpSession, AcpStore, createAcpRuntime } from '../lib/acp.js';
import { createDurableSession, publicRemoteExecution } from '../lib/durable-session.js';
import { createWorkspaces } from '../lib/workspaces.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); promise.catch(() => {}); return { promise, resolve, reject }; };
const profile = { id: 'fixture', host: 'example.invalid', user: 'tester', port: 22, authMethod: 'key' };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-durable-facade-'));
  t.after(() => { assert.equal(dirname(resolve(dir)), resolve(tmpdir())); rmSync(dir, { recursive: true, force: true }); });
  const owners = new Map(), links = [], launches = [], dispatched = [], writes = [];
  const resumeControl = { fail: false, errorStart: false, fresh: 0 };
  let ownerCount = 0;
  // The journal answers each event with a promise that settles once the event is on disk; the
  // cursor moves only then, so a test waits for the writes it caused before it reads the facade.
  const track = written => { if (written && typeof written.then === 'function') writes.push(Promise.resolve(written)); };
  const settled = () => Promise.all(writes.splice(0));
  let runtime;
  function snapshot(owner) {
    return { type: 'attached', epoch: owner.epoch, headSeq: owner.session.eventSeq, state: owner.session.state(), requests: [...owner.session.requests.values()].map(({ promise, ...value }) => value), forkReservation: owner.forkReservation || null };
  }
  function broadcast(owner, event) {
    const live = () => links.filter(link => link.owner === owner && !link.closed && link.network);
    for (const link of live()) track(link.options.onEvent(event));
    setImmediate(() => { for (const link of live()) link.options.onState(snapshot(owner)); });
  }
  const build = options => {
    const persisted = runtime.store.get(options.sessionOptions.id);
    assert.equal(persisted.remoteExecution.id, options.identity.id, 'identity persisted before launch');
    assert.equal(persisted.remoteExecution.token, options.identity.token);
    launches.push(options);
    return { options };
  };
  function createLink(options) {
    const local = { options, network: true, closed: false, pending: new Map(), owner: null };
    links.push(local);
    function settle(entry) {
      if (!entry.operation.settled || !local.network || local.closed) return;
      local.pending.delete(entry.id);
      if (entry.operation.error) entry.gate.reject(entry.operation.error); else entry.gate.resolve(entry.operation.result);
    }
    local.start = async () => {
      let owner = owners.get(options.identity.id);
      const recreate = options.launchSpec?.options?.recreate === true;
      if (!owner) {
        if (!options.create && !recreate) throw Object.assign(new Error('Owner lost'), { code: 'remote_broker_lost' });
        owner = { epoch: 'epoch-' + options.identity.id + '-' + (++ownerCount), operations: new Map(), prompts: [], starts: 0, cancelled: 0, closed: 0 };
        const source = options.launchSpec.options.sessionOptions;
        const resumedId = recreate && source.resumeSessionId && !resumeControl.fail ? source.resumeSessionId : '';
        const sessionId = resumedId || (recreate ? 'remote-' + source.id + '-fresh-' + (++resumeControl.fresh) : 'remote-' + source.id);
        const controller = {
          ready: Promise.resolve({ sessionId, protocolCwd: '/remote/repo', capabilities: { agentCapabilities: { promptCapabilities: { image: true }, sessionCapabilities: { fork: {} } }, steering: { supported: false } },
            sessionResponse: { modes: { currentModeId: 'plan', availableModes: [{ id: 'plan' }, { id: 'acceptEdits' }] } } }),
          async setMode() { return {}; },
          prompt(value) { const gate = deferred(); owner.prompts.push({ value, ...gate }); return gate.promise; },
          async cancel() { owner.cancelled++; owner.prompts.at(-1)?.resolve({ stopReason: 'cancelled' }); return true; },
          async close() { owner.closed++; owner.prompts.at(-1)?.resolve({ stopReason: 'cancelled' }); },
          async dispose() { throw new Error('Host detach must never dispose the remote adapter'); },
        };
        owner.session = new AcpSession({ ...source, profile, connectImpl: () => { owner.starts++; return controller; }, onEvent: event => broadcast(owner, event) });
        owners.set(options.identity.id, owner);
        await owner.session.start();
        if (resumeControl.errorStart) { owner.session.status = 'error'; owner.session.lastError = 'fresh start failed'; owner.session.lastErrorCode = 'fresh_failed'; }
      }
      local.owner = owner;
      await local.reconnect();
      return snapshot(owner);
    };
    local.reconnect = async () => {
      local.network = true;
      options.onConnection({ state: 'connected' });
      for (const event of local.owner.session.eventsSince({ generation: local.owner.session.generation, seq: options.getCursor() }).events) track(options.onEvent(event));
      await settled();
      options.onIdentity({ ...options.identity, epoch: local.owner.epoch });
      options.onState(snapshot(local.owner));
      for (const entry of [...local.pending.values()]) settle(entry);
    };
    local.disconnect = () => { local.network = false; options.onConnection({ state: 'reconnecting', message: 'SSH dropped' }); };
    local.call = (method, args = {}, { opId } = {}) => {
      if (local.closed) return Promise.reject(Object.assign(new Error('detached'), { code: 'remote_detached' }));
      if (method === 'status') return Promise.resolve(snapshot(local.owner));
      let operation = local.owner.operations.get(opId);
      if (!operation) {
        dispatched.push({ method, args, opId });
        operation = { settled: false }; local.owner.operations.set(opId, operation);
        let promise;
        if (method === 'prompt' || method === 'steer') promise = local.owner.session[method](args.text, { requestId: args.requestId, attachments: args.attachments });
        else if (method === 'permission' || method === 'elicitation') promise = local.owner.session[method](args);
        else if (method === 'setMode') promise = local.owner.session.setMode(args.modeId);
        else if (method === 'beginFork') {
          local.owner.forkReservation = args; local.owner.session.forking = true; promise = Promise.resolve(args);
        } else if (method === 'endFork') {
          local.owner.forkReservation = null; local.owner.session.forking = false; promise = Promise.resolve({ released: true });
        } else promise = local.owner.session[method]();
        Promise.resolve(promise).then(result => { operation.settled = true; operation.result = result; }, error => { operation.settled = true; operation.error = error; }).then(() => {
          for (const linked of links) for (const entry of linked.pending.values()) if (entry.operation === operation) linked.settle(entry);
        });
      }
      const entry = { id: opId, operation, gate: deferred() }; local.pending.set(opId, entry); settle(entry); return entry.gate.promise;
    };
    local.settle = settle;
    local.query = async ids => ids.map(opId => ({ opId, status: local.owner.operations.has(opId) ? 'pending' : 'not_found' }));
    local.close = async () => {
      local.closed = true;
      for (const entry of local.pending.values()) entry.gate.reject(Object.assign(new Error('detached; task retained'), { code: 'remote_detached' }));
      local.pending.clear();
    };
    return local;
  }
  const runtimeOptions = { storePath: join(dir, 'sessions.json'), createSession: createDurableSession, getProfile: () => profile, buildDurableLaunchSpec: build, createDurableLink: createLink };
  function newRuntime(options) { runtime = createAcpRuntime({ ...runtimeOptions, ...options }); return runtime; }
  const args = { id: 'host-session', profile, workspaceId: 'workspace', dshSessionId: 'native-session', cwd: dir, remotePath: '/remote/repo', agent: 'claude', permission: 'plan' };
  return { dir, args, owners, links, launches, dispatched, resumeControl, newRuntime, settled, build, track, broadcast, snapshot, get runtime() { return runtime; }, set runtime(value) { runtime = value; } };
}

test('SSH loss preserves active prompt and pending permissions; replay never reinitializes or resubmits', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args), link = f.links[0], owner = link.owner;
  const prompt = session.prompt('continue remotely', { requestId: 'request-1' });
  await tick();
  const permission = owner.session.handlePermissionRequest({ sessionId: owner.session.sessionId, options: [{ optionId: 'yes', kind: 'allow_once' }] }, 'permission-1');
  await tick();
  await f.settled();
  link.disconnect();
  assert.equal(session.state().transportState, 'reconnecting'); assert.equal(session.status, 'prompting'); assert.equal(session.busy, true);
  assert.equal(session.state().pendingPermissions.length, 1); assert.equal(owner.session.broker.list().length, 1);
  assert.equal(session.events.filter(event => event.type === 'stop').length, 0);
  owner.session._emit({ type: 'text', text: 'work done offline' });
  await link.reconnect();
  await session.permission({ requestId: 'permission-1', optionId: 'yes' });
  assert.equal((await permission).outcome.optionId, 'yes');
  owner.prompts[0].resolve({ stopReason: 'end_turn' }); await prompt; await tick();
  assert.equal(owner.starts, 1); assert.equal(owner.prompts.length, 1); assert.equal(owner.cancelled, 0);
  assert.equal(session.events.filter(event => event.type === 'stop').length, 1);
  assert.equal(session.events.filter(event => event.text === 'work done offline').length, 1);
  await runtime.shutdown();
});

test('Host shutdown detaches; a new runtime restores the same task, gates, cursor and native admissions', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args), owner = f.links[0].owner;
  const admitted = [{ type: 'text', text: 'inspect image' }, { type: 'image', attachment: { id: 'host-admitted-image' } }];
  session.registerNativeContent('request-2', admitted);
  const prompt = session.prompt('inspect image', { requestId: 'request-2' }); prompt.catch(() => {}); await tick();
  const question = owner.session.handleElicitationRequest({ mode: 'form', message: 'Which?', requestedSchema: { type: 'object', properties: { choice: { type: 'string' } } } }, 'question');
  await tick();
  const before = session.eventSeq;
  await runtime.shutdown(); await assert.rejects(prompt, { code: 'remote_detached' });
  assert.equal(owner.session.status, 'prompting'); assert.equal(owner.session.pendingElicitations.size, 1); assert.equal(owner.cancelled, 0); assert.equal(owner.closed, 0);
  owner.session._emit({ type: 'text', text: 'while Host was gone' });
  const restoredRuntime = f.newRuntime(), cold = restoredRuntime.list()[0];
  assert.equal(cold.busy, true); assert.equal(cold.remoteTaskStatus, 'prompting');
  assert.equal(JSON.stringify(cold).includes('host-admitted-image'), false); assert.equal(cold.remoteExecution.token, undefined);
  const resumed = await restoredRuntime.resume(session.id);
  assert.equal(f.launches[1].create, false); assert.equal(owner.starts, 1); assert.ok(resumed.eventSeq > before);
  assert.deepEqual(resumed.nativeContentFor({ requestId: 'request-2', generation: resumed.generation }), admitted);
  assert.equal(resumed.state().pendingElicitations.length, 1); assert.equal(resumed.busy, true);
  await resumed.elicitation({ requestId: 'question', action: 'accept', content: { choice: 'local answer' } }); assert.equal((await question).action, 'accept');
  owner.prompts[0].resolve({ stopReason: 'end_turn' }); await tick();
  assert.equal(resumed.events.filter(event => event.type === 'stop').length, 1); assert.equal(owner.prompts.length, 1);
  await restoredRuntime.shutdown();
});

test('canonical append failure does not advance cursor or publish an invented stop', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args), link = f.links[0];
  const before = session.eventSeq, original = runtime.store.appendEvent;
  runtime.store.appendEvent = () => { throw new Error('disk full'); };
  const event = { eventVersion: 1, generation: session.generation, seq: before + 1, type: 'text', text: 'must retry' };
  const batch = runtime.store.appendEvents;
  runtime.store.appendEvents = () => Promise.reject(new Error('disk full'));
  await assert.rejects(link.options.onEvent(event), /disk full/); assert.equal(session.eventSeq, before);
  assert.equal(session.events.some(event => event.text === 'must retry'), false);
  runtime.store.appendEvents = batch; runtime.store.appendEvent = original;
  await link.options.onEvent(event); await link.options.onEvent(event);
  assert.equal(session.eventSeq, before + 1); assert.equal(session.events.filter(event => event.text === 'must retry').length, 1);
  assert.equal(runtime.store.readEvents(session.id).events.at(-1).text, 'must retry', 'the journal is the immediate recovery source');
  link.options.onState({ headSeq: session.eventSeq, state: session.state(), requests: [] });
  assert.equal(runtime.store.get(session.id).eventSeq, before + 1, 'the authoritative state frame persists metadata');
  await runtime.shutdown();
});

test('native admission must persist before submission and remote events cannot inject native content', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args), link = f.links[0];
  const save = runtime.store.upsert;
  runtime.store.upsert = () => { throw new Error('metadata failure'); };
  assert.throws(() => session.registerNativeContent('r', [{ type: 'text', text: 'actual text' }]), /metadata failure/);
  assert.equal(session.nativeAdmissions.has('r'), false); assert.equal(f.dispatched.length, 0);
  runtime.store.upsert = save;
  session.registerNativeContent('r', [{ type: 'text', text: 'actual text' }]);
  const event = { eventVersion: 1, generation: session.generation, seq: session.eventSeq + 1, type: 'turn_start', turnId: 't', requestId: 'r', nativeContent: [{ type: 'text', text: 'injected' }], content: [{ type: 'text', text: 'injected' }] };
  await link.options.onEvent(event);
  assert.equal(session.events.at(-1).nativeContent, undefined); assert.equal(session.events.at(-1).content, undefined);
  assert.deepEqual(session.nativeContentFor(event), [{ type: 'text', text: 'actual text' }]);
  const stored = readFileSync(runtime.store.historyPath(session.id), 'utf8'); assert.equal(stored.includes('injected'), false);
  await runtime.shutdown();
});

test('owner activeTurn snapshots restore running and terminal state independently of busy', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args), link = f.links[0], owner = link.owner;
  const running = { id: 'owner-turn', requestId: 'owner-request', settled: false, completionReceived: false };
  const frame = (activeTurn, busy, pendingTurns) => ({ epoch: owner.epoch, headSeq: session.eventSeq,
    state: { ...owner.session.state(), status: busy ? 'prompting' : 'ready', busy, pendingTurns, activeTurn } });
  link.options.onState(frame(running, true, 1));
  assert.deepEqual(session.activeTurn, running);
  assert.equal(Object.hasOwn(session.state(), 'activeTurn'), false, 'the internal durable field is not added to the browser state');
  const settled = { ...running, settled: true, completionReceived: true };
  link.options.onState(frame(settled, false, 0));
  assert.deepEqual(session.activeTurn, settled, 'a terminal owner object is not cleared by busy=false');
  link.options.onState(frame(null, true, 1));
  assert.equal(session.activeTurn, null, 'an explicit owner null clears the old identity even while busy');
  await runtime.shutdown();
});

test('legacy owner snapshots neither infer nor erase a canonical replay turn', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args), link = f.links[0], owner = link.owner;
  const legacy = (busy, pendingTurns) => {
    const state = { ...owner.session.state(), status: busy ? 'prompting' : 'ready', busy, pendingTurns };
    delete state.activeTurn;
    return { epoch: owner.epoch, headSeq: session.eventSeq, state };
  };
  assert.ok(session.eventSeq > 0, 'this attach resumes after a nonzero cursor without a new turn_start');
  link.options.onState(legacy(true, 1));
  assert.equal(session.activeTurn, null, 'busy is not evidence of an active turn identity');
  await link.options.onEvent({ eventVersion: 1, generation: session.generation, seq: session.eventSeq + 1, type: 'turn_start', turnId: 'replayed-turn', requestId: 'replayed-request' });
  const replayed = { id: 'replayed-turn', requestId: 'replayed-request' };
  assert.deepEqual(session.activeTurn, replayed);
  link.options.onState(legacy(false, 0));
  assert.deepEqual(session.activeTurn, replayed, 'an absent field is unknown and preserves the exact replay fold');
  assert.throws(() => link.options.onState({ ...legacy(false, 0), epoch: 'stale-owner' }), { code: 'broker_epoch_mismatch' });
  assert.throws(() => link.options.onState({ ...legacy(false, 0), headSeq: session.eventSeq + 1 }), { code: 'durable_event_gap' });
  await runtime.shutdown();
});

test('legacy owner absent preserves the canonical activeTurn supplied at construction', async t => {
  const initial = { id: 'canonical-turn', requestId: 'canonical-request', settled: false, completionReceived: false };
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create({ ...f.args, activeTurn: initial }), link = f.links[0], owner = link.owner;
  assert.deepEqual(session.activeTurn, initial);
  const state = { ...owner.session.state(), busy: false, pendingTurns: 0 };
  delete state.activeTurn;
  link.options.onState({ epoch: owner.epoch, headSeq: session.eventSeq, state });
  assert.deepEqual(session.activeTurn, initial, 'an old owner cannot erase the canonical identity it does not know');
  assert.throws(() => createDurableSession({ activeTurn: { id: 'invalid' } }), { code: 'durable_event_invalid' });
  await runtime.shutdown();
});

test('runtime restores a legacy active turn from the turn ledger beyond the replay window', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args), owner = f.links[0].owner;
  const prompt = session.prompt('long remote turn', { requestId: 'ledger-request' }); prompt.catch(() => {});
  await tick();
  const turnId = owner.session.activeTurn.id;
  for (let i = 0; i < 1001; i++) owner.session._emit({ type: 'thought', text: 'x' });
  await runtime.shutdown();

  const restored = f.newRuntime(), resumed = await restored.resume(session.id);
  assert.ok(resumed.events.length <= 1000);
  assert.equal(resumed.events.some(event => event.type === 'turn_start'), false, 'the base start is outside the retained replay window');
  assert.deepEqual(resumed.activeTurn, { id: turnId, requestId: 'ledger-request', settled: false, completionReceived: false });

  owner.prompts[0].resolve({ stopReason: 'end_turn' }); await tick(); await f.settled();
  assert.equal(resumed.activeTurn, null, 'the canonical stop clears the ledger-restored identity');
  await restored.shutdown();

  const cold = f.newRuntime(), afterStop = await cold.resume(session.id);
  assert.equal(afterStop.activeTurn, null, 'a completed turn is not resurrected from an old start');
  await cold.shutdown();
});

test('canonical Agent turn starts never become a steerable user activeTurn', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args), link = f.links[0];
  await link.options.onEvent({ eventVersion: 1, generation: session.generation, seq: session.eventSeq + 1, type: 'turn_start', turnId: 'agent-turn', initiator: 'agent', submitted: false });
  assert.equal(session.activeTurn, null);
  assert.equal(session.status, 'prompting'); assert.equal(session.busy, true, 'the Agent turn remains visible as work without a user steering identity');
  await runtime.shutdown();
});

test('malformed owner activeTurn snapshots are rejected before changing the facade', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args), link = f.links[0], owner = link.owner;
  const valid = { id: 'owner-turn', requestId: 'owner-request', settled: false, completionReceived: false };
  const frame = activeTurn => ({ epoch: owner.epoch, headSeq: session.eventSeq, state: { ...owner.session.state(), activeTurn } });
  link.options.onState(frame(valid));
  for (const activeTurn of [undefined, 'owner-turn', [], {}, { ...valid, requestId: 7 }, { ...valid, settled: 1 }, { ...valid, completionReceived: null }]) {
    assert.throws(() => link.options.onState(frame(activeTurn)), { code: 'durable_event_invalid' });
    assert.deepEqual(session.activeTurn, valid);
  }
  await runtime.shutdown();
});

test('cold explicit close reattaches and awaits remote acknowledgement before removing history', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args), owner = f.links[0].owner;
  await runtime.shutdown();
  const recovered = f.newRuntime(); const result = await recovered.close(session.id);
  assert.equal(result.removed, true); assert.equal(owner.closed, 1); assert.equal(owner.starts, 1); assert.equal(recovered.store.get(session.id), null);
});

test('cold locator without a session id is attachable and unconfirmed create keeps its start-once identity', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args);
  const id = session.remoteExecution.id; await runtime.shutdown();
  runtime.store.upsert({ ...runtime.store.get(session.id), sessionId: '', remoteExecution: { ...session.remoteExecution, epoch: undefined } });
  const restored = f.newRuntime(), resumed = await restored.resume(session.id);
  assert.equal(resumed.remoteExecution.id, id); assert.equal(f.launches.at(-1).create, true); assert.equal(f.owners.get(id).starts, 1);
  await restored.shutdown();
});

test('missing owner on cold close retains its locator and never creates a replacement', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args);
  const locator = session.remoteExecution.id; await runtime.shutdown(); f.owners.delete(locator);
  const restored = f.newRuntime();
  await assert.rejects(restored.close(session.id), { code: 'remote_broker_lost' });
  assert.equal(restored.store.get(session.id).remoteExecution.id, locator);
  assert.equal(f.launches.at(-1).create, false); assert.equal(f.owners.size, 0);
  await restored.shutdown();
});

test('fork reserves the remote source and child canonical events continue after the inherited prefix', async t => {
  const f = fixture(t), runtime = f.newRuntime(), source = await runtime.create(f.args), owner = f.links[0].owner;
  const prompt = source.prompt('parent turn', { requestId: 'parent-request' }); await tick();
  owner.prompts[0].resolve({ stopReason: 'end_turn' }); await prompt;
  const child = await runtime.fork(source.id, { operationId: 'durable-fork', id: 'child-host-session', dshSessionId: 'child-native', remotePath: '/remote/repo' });
  assert.deepEqual(f.dispatched.filter(call => call.method === 'beginFork' || call.method === 'endFork').map(call => call.method), ['beginFork', 'endFork']);
  assert.equal(owner.forkReservation, null); assert.equal(source.remoteForkReservation, null);
  const launch = f.launches.find(value => value.sessionOptions.id === child.id);
  assert.ok(launch.sessionOptions.eventSeq > 0); assert.equal(launch.sessionOptions.generation, child.generation);
  const own = child.events.filter(event => !event.inherited);
  assert.equal(own[0].seq, launch.sessionOptions.eventSeq + 1);
  assert.equal(new Set(child.events.map(event => event.seq)).size, child.events.length);
  assert.equal(child.nativeAdmissions.size, 0);
  await runtime.shutdown();
});

test('workspace and profile removal refuse an unknown durable task without touching SSH or configuration', async () => {
  const profile = { id: 'p' }, workspace = { id: 'w', profileId: 'p', remotePath: '/remote', mirrorPath: '/mirror', shellWorkspaceId: 'native' };
  let edits = 0, ssh = 0, stopped = 0;
  const api = createWorkspaces({ configuration: { snapshot: () => ({ profiles: [profile], workspaces: [workspace] }), profile: () => profile, update: () => { edits++; } }, registry: { get: () => null }, runtime: {
    list: () => [{ id: 'a', workspaceId: 'w', profileId: 'p', remoteExecution: { id: 'broker', protocol: 'dsh-acp-broker/1' } }], shutdownSession: () => { stopped++; },
  }, ssh: { run: () => { ssh++; } }, stateDir: '/private/state' });
  await assert.rejects(api.remove({ id: 'w' }), { code: 'remote_execution_active' });
  await assert.rejects(api.removeProfile({ id: 'p' }), { code: 'remote_execution_active' });
  assert.deepEqual([edits, ssh, stopped], [0, 0, 0]);
});


test('shutdown interrupts permanently disconnected title and fork waits without cancelling remote owners', { timeout: 1500 }, async t => {
  const f = fixture(t), runtime = f.newRuntime(), source = await runtime.create(f.args), link = f.links[0], owner = link.owner;
  const original = link.call;
  link.call = (method, args, opts) => {
    if (method === 'setTitle' || method === 'beginFork') {
      if (method === 'beginFork') { owner.forkReservation = args; owner.session.forking = true; }
      return new Promise(() => {}); // The SSH link never returns, even on close.
    }
    return original(method, args, opts);
  };
  const title = runtime.setTitle(source.id, 'possibly accepted'); title.catch(() => {});
  const fork = runtime.fork(source.id, { operationId: 'uncertain-fork', id: 'uncertain-child', dshSessionId: 'uncertain-native', remotePath: '/remote/repo' }); fork.catch(() => {});
  await tick(); link.disconnect();
  const states = []; source.subscribeState(state => states.push(state));
  await runtime.shutdown();
  await assert.rejects(title, { code: 'remote_detached' });
  await assert.rejects(fork, { code: 'remote_detached' });
  assert.equal(source.forking, false); assert.equal(runtime.sessions.size, 0);
  assert.equal(runtime.forkOperation('uncertain-fork').outcome, 'unknown');
  assert.equal(owner.cancelled, 0); assert.equal(owner.closed, 0);
  assert.ok(owner.forkReservation); assert.equal(owner.session.events.filter(event => event.type === 'stop').length, 0);
  assert.equal(states.at(-1).transportState, 'detached');
  assert.equal(states.some(state => state.remoteExecution.token !== undefined), false);
});

test('canonical events persist the journal before cursor progress without rewriting metadata per event', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args);
  const before = session.eventSeq, journalBefore = runtime.store.readEvents(session.id).events.length;
  const upsert = runtime.store.upsert.bind(runtime.store); let metadataWrites = 0;
  runtime.store.upsert = record => { metadataWrites++; return upsert(record); };
  // Derived state frames are coalesced into the store's checkpoint instead of a commit; both persist.
  const checkpoint = runtime.store.checkpoint?.bind(runtime.store);
  if (checkpoint) runtime.store.checkpoint = record => { metadataWrites++; return checkpoint(record); };
  for (let index = 0; index < 20; index++) f.links[0].owner.session._emit({ type: 'text', turnId: 'turn', text: String(index) });
  await f.settled();
  assert.equal(session.eventSeq, before + 20, 'every canonical event advances only after append');
  assert.equal(runtime.store.readEvents(session.id).events.length, journalBefore + 20, 'every canonical event is immediately durable');
  assert.ok(metadataWrites <= 1, 'canonical events do not each rewrite the full metadata store: at most one coalesced frame follows the burst');
  await tick();
  assert.ok(metadataWrites > 0, 'authoritative state frames persist the final cursor');
  assert.equal(runtime.store.get(session.id).eventSeq, before + 20);
  await runtime.shutdown();
});

test('confirmed close preserves readable history and forbids a new execution for the same binding', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args), owner = f.links[0].owner;
  const prompt = session.prompt('retained history', { requestId: 'retained' }); await tick();
  owner.prompts[0].resolve({ stopReason: 'end_turn' }); await prompt;
  const generation = session.generation, link = f.links[0], call = link.call;
  let terminal = false; const methods = [];
  link.call = (method, args, options) => {
    methods.push(method);
    if (method === 'status' && terminal) return Promise.reject(Object.assign(new Error('Terminal owner has exited'), { code: 'owner_closed' }));
    const result = call(method, args, options);
    return method === 'close' ? result.then(value => { terminal = true; return value; }) : result;
  };
  const result = await runtime.close(session.id, { preserveHistory: true });
  assert.equal(methods.filter((method, index) => method === 'status' && methods[index - 1] === 'close').length, 0, 'terminal close must not be followed by a status request');
  assert.equal(result.closed, true); assert.equal(result.removed, false); assert.equal(result.historyPreserved, true);
  const state = runtime.list()[0];
  assert.equal(state.status, 'closed'); assert.equal(state.resumable, false); assert.equal(state.alive, false); assert.equal(state.remoteExecution.taskStatus, 'closed');
  assert.ok(runtime.events(session.id).events.some(event => event.text === 'retained history'));
  assert.equal(runtime.store.get(session.id).generation, generation);
  await assert.rejects(runtime.resume(session.id), { code: 'session_closed' });
  await assert.rejects(runtime.create(f.args), { code: 'session_closed' });
  const starts = f.launches.length;
  await runtime.close(session.id, { preserveHistory: true });
  assert.equal(f.launches.length, starts); assert.equal(owner.closed, 1);
  await runtime.shutdown();
});

test('a Session whose owner the remote host reports gone keeps that through the writes that follow, until a new owner runs', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args);
  await runtime.shutdown();
  const restored = f.newRuntime(), resumed = await restored.resume(session.id), link = f.links.at(-1);
  assert.equal(resumed.remoteExecution.outcome, undefined);
  // The remote host reports the original owner gone without a record of how it ended.
  link.options.onConnection({ state: 'failed', code: 'remote_broker_lost', message: 'The original remote owner is unavailable; its outcome is unknown and no prompt was resent' });
  assert.equal(resumed.remoteExecution.outcome, 'unknown');
  // It survives a later state of the owner and the Host letting go.
  await link.reconnect();
  assert.equal(resumed.remoteExecution.outcome, 'unknown');
  assert.equal(resumed.state().remoteExecution.outcome, 'unknown', 'a Session the Host holds reports it, as it reports a persistence failure');
  await restored.shutdown();
  const kept = new AcpStore({ storePath: join(f.dir, 'sessions.json') }).get(session.id);
  assert.equal(kept.remoteExecution.outcome, 'unknown', 'the record keeps it for the Host');
  // A new owner has not failed: the rebuild clears it, and a persistence failure too.
  // Neither may travel with the owner's identity and come back on its first frame.
  new AcpStore({ storePath: join(f.dir, 'sessions.json') }).upsert({ ...kept, remoteExecution: { ...kept.remoteExecution, persistenceError: 'disk full' } });
  f.owners.delete(kept.remoteExecution.id);
  const again = f.newRuntime(), rebuilt = await again.resume(session.id, { recreate: true });
  assert.equal(rebuilt.remoteExecution.outcome, undefined); assert.equal(rebuilt.remoteExecution.persistenceError, undefined);
  assert.ok(rebuilt.remoteExecution.epoch, 'the new owner has an epoch of its own');
  // An explicit rebuild without the reboot-recovery intent still starts the Agent afresh.
  await f.settled();
  assert.equal(f.launches.at(-1).sessionOptions.resumeSessionId, '');
  assert.equal(f.launches.at(-1).resumeFallback, undefined);
  const notices = rebuilt.events.filter(event => event.type === 'notice');
  assert.equal(notices.length, 1); assert.equal(notices[0].severity, 'warning'); assert.match(notices[0].description, /does not remember what came before/);
  assert.doesNotMatch(notices[0].description, /could not resume its previous session/);
  await again.shutdown();
});

test('a reboot rebuild tries the lost Agent session first and keeps it when the resume succeeds', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args);
  const oldSessionId = session.sessionId, execution = session.remoteExecution.id;
  assert.equal(oldSessionId, 'remote-host-session');
  await runtime.shutdown();
  f.owners.delete(execution);
  const store = new AcpStore({ storePath: join(f.dir, 'sessions.json') }), kept = store.get(session.id);
  store.upsert({ ...kept, remoteExecution: { ...kept.remoteExecution, outcome: 'unknown' } });
  const again = f.newRuntime(), rebuilt = await again.resume(session.id, { recreate: true, resumeSession: true });
  const launch = f.launches.at(-1);
  assert.equal(launch.recreate, true);
  assert.equal(launch.resumeFallback, true, 'the worker may start fresh if the resume fails');
  assert.equal(launch.sessionOptions.resumeSessionId, oldSessionId);
  assert.deepEqual(launch.sessionOptions.replayedIds, { toolCalls: [], messages: [] });
  assert.equal(rebuilt.sessionId, oldSessionId, 'the Agent session was resumed, not replaced');
  assert.equal(rebuilt.remoteExecution.outcome, undefined);
  assert.equal(rebuilt.events.filter(event => event.type === 'notice').length, 0, 'no new-session warning when the context was kept');
  await again.shutdown();
});

test('a reboot rebuild whose Agent resume fails starts fresh and says the context was not restored', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args);
  const oldSessionId = session.sessionId, execution = session.remoteExecution.id;
  await runtime.shutdown();
  f.owners.delete(execution);
  f.resumeControl.fail = true;
  const store = new AcpStore({ storePath: join(f.dir, 'sessions.json') }), kept = store.get(session.id);
  store.upsert({ ...kept, remoteExecution: { ...kept.remoteExecution, outcome: 'unknown' } });
  const again = f.newRuntime(), rebuilt = await again.resume(session.id, { recreate: true, resumeSession: true });
  const launch = f.launches.at(-1);
  assert.equal(launch.sessionOptions.resumeSessionId, oldSessionId, 'the lost session id was tried first');
  assert.equal(launch.resumeFallback, true);
  assert.notEqual(rebuilt.sessionId, oldSessionId);
  assert.match(rebuilt.sessionId, /^remote-host-session-fresh-/);
  const notices = rebuilt.events.filter(event => event.type === 'notice');
  assert.equal(notices.length, 1); assert.equal(notices[0].severity, 'warning');
  assert.match(notices[0].description, /could not resume its previous session/);
  assert.match(notices[0].description, /does not remember what came before/);
  await again.shutdown();
});

test('a reboot rebuild whose fresh Agent also fails reports the Agent error instead of an error owner', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args);
  const execution = session.remoteExecution.id;
  await runtime.shutdown();
  f.owners.delete(execution);
  f.resumeControl.fail = true; f.resumeControl.errorStart = true;
  const store = new AcpStore({ storePath: join(f.dir, 'sessions.json') }), kept = store.get(session.id);
  store.upsert({ ...kept, remoteExecution: { ...kept.remoteExecution, outcome: 'unknown' } });
  const again = f.newRuntime();
  await assert.rejects(again.resume(session.id, { recreate: true, resumeSession: true }),
    error => error.code === 'fresh_failed' && /fresh start failed/.test(error.message));
  await again.shutdown();
});

test('an empty sessionId in a failed start snapshot never erases the Agent session the Host remembers', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args), link = f.links[0], owner = link.owner;
  const oldSessionId = session.sessionId;
  const state = { ...owner.session.state(), sessionId: '', status: 'error' };
  link.options.onState({ epoch: owner.epoch, headSeq: session.eventSeq, state });
  assert.equal(session.sessionId, oldSessionId);
  await runtime.shutdown();
});

test('a turn the Agent began reaches the Host facade as a running Session, is stopped through the link like any turn, and outlives a Host restart', async t => {
  const f = fixture(t), runtime = f.newRuntime(), session = await runtime.create(f.args), link = f.links[0], owner = link.owner;
  assert.equal(session.state().busy, false);
  const work = update => { owner.session._emitUpdate({ sessionUpdate: update, content: { type: 'text', text: 'working on its own' } }, { sessionId: owner.session.sessionId }); };
  const before = session.eventSeq;
  work('agent_thought_chunk'); await f.settled(); await tick();
  assert.deepEqual(session.eventsSince({ generation: session.generation, seq: before }).events.map(event => [event.type, event.initiator]), [['turn_start', 'agent'], ['thought', undefined]], 'the owner’s journal reaches the facade as it was written');
  assert.equal(session.state().busy, true, 'the facade reports the Session running while the owner holds the Agent’s turn');
  assert.equal(runtime.list()[0].busy, true, 'and so does the Host’s list');
  // Stopping it takes the road a stop always takes: through the link, to the owner.
  const stopped = await session.stop();
  assert.equal(stopped.sent, true); assert.equal(stopped.ok, true); assert.equal(owner.cancelled, 1, 'the owner was told to cancel');
  await tick();
  assert.equal(session.state().busy, false); assert.equal(runtime.list()[0].busy, false);
  assert.deepEqual(session.events.filter(event => event.type === 'stop').map(event => [event.initiator, event.stopReason]), [['agent', 'cancelled']]);
  // The Host lets go while the Agent works on: nothing is sent to the owner, the turn stays open there, and the
  // resumed facade finds it again.
  work('agent_message_chunk'); await tick();
  assert.equal(owner.session.state().busy, true, 'the owner keeps the turn open');
  await runtime.shutdown();
  assert.equal(f.newRuntime().list()[0].busy, true, 'the stored record keeps the remote task busy');
  const restored = f.newRuntime(), resumed = await restored.resume(session.id);
  assert.equal(resumed.state().busy, true, 'the resumed facade replays the open turn and reports the Session running');
  assert.equal(resumed.eventsSince(null).events.filter(event => event.type === 'turn_start' && event.initiator === 'agent').length, 2, 'both turns the Agent began are in the journal');
  await restored.shutdown();
});

// ---- Sleeping protocol: wake on resume, hibernate, and a facade asked not to wake ----

// What stands behind the links: an owner (a real AcpSession behind a fake controller), the standalone helper
// serving a sleeping owner's durable record, an owner still exiting after it began to hibernate, or no owner at
// all. Every attach reports what it was asked for, so a test can read the wake the facade sent.
async function sleepFixture(t, hooks = {}) {
  const base = fixture(t);
  const world = { sleeping: 'awake', exitingFor: 0, ownerAlive: false, headSeq: 0, sleptAt: 5, epoch: 'sleeping-epoch', attaches: [], hibernates: [], closes: [], failResume: false, afterHibernate: hooks.afterHibernate || (() => 'helper') };
  let owners = 0;
  const state = status => ({ status, sessionId: 'remote-session', cursor: { generation: world.generation, seq: world.headSeq }, generation: world.generation, busy: false, pendingTurns: 0, pendingPermissions: [], pendingElicitations: [], queuedMessages: [], config: { mode: 'plan' }, capabilities: {}, lastError: status === 'error' ? 'No conversation found' : null, lastErrorCode: status === 'error' ? 'session_not_found' : null });
  const sleepingFrame = () => ({ type: 'attached', epoch: world.epoch, headSeq: world.headSeq, sleeping: true, ...(world.sleeping === 'helper' ? { terminal: false, ownerAlive: world.ownerAlive, sleptAt: world.sleptAt } : {}), state: state('detached'), requests: [], forkReservation: null });
  function createLink(options) {
    const local = { options, network: true, closed: false, calls: [] };
    base.links.push(local);
    local.start = async () => {
      let launch = options.launchSpec.options, wake = launch.wake || null;
      if (world.sleeping === 'helper' && options.prepareWakeOffer) {
        const proposed = await options.prepareWakeOffer(sleepingFrame(), { signal: new AbortController().signal, observe() {} });
        proposed.beforeCommit(); proposed.persist(); proposed.beforeCommit();
        launch = proposed.bootstrap; wake = launch.wake;
        world.continuationIntent = base.runtime.store.get(base.args.id).remoteExecution.wakeIntent;
      }
      if (wake) {
        options.beforeWakeCommit?.();
        const rollback = options.persistWakeCommit?.();
        try { options.beforeWakeCommit?.(); } catch (error) { rollback?.(); throw error; }
      }
      world.attaches.push({ wake: wake || undefined, create: options.create, epoch: options.identity.epoch, sessionOptions: launch.sessionOptions });
      if (world.sleeping === 'lost') { options.onConnection({ state: 'error', code: 'remote_broker_lost', message: 'Owner lost' }); throw Object.assign(new Error('Owner lost'), { code: 'remote_broker_lost' }); }
      options.onConnection({ state: 'connected' });
      // A wake replaces the sleeping owner: its directory is set aside and a new worker is started.
      if (wake) world.sleeping = 'awake';
      // An owner that is exiting answers a few attaches itself, then is gone and only the helper answers.
      if (world.sleeping === 'exiting' && world.exitingFor-- <= 0) world.sleeping = 'helper';
      if (world.sleeping !== 'awake') { const frame = sleepingFrame(); options.onIdentity({ ...options.identity, epoch: world.epoch }); await options.onState(frame); return frame; }
      let owner = base.owners.get(options.identity.id);
      if (wake || !owner) {
        if (!owner && !options.create) throw Object.assign(new Error('Owner lost'), { code: 'remote_broker_lost' });
        owner = { epoch: wake?.nextEpoch || 'owner-epoch-' + ++owners, operations: new Map(), prompts: [], starts: 0, cancelled: 0, closed: 0, forkReservation: null };
        const source = launch.sessionOptions;
        const controller = { ready: Promise.resolve({ sessionId: 'remote-session', protocolCwd: '/remote/repo', capabilities: { agentCapabilities: { promptCapabilities: { image: true } } }, sessionResponse: { modes: { currentModeId: 'plan', availableModes: [{ id: 'plan' }] } } }),
          async setMode() { return {}; }, prompt() { return new Promise(() => {}); }, async cancel() { return true; }, async close() {}, async dispose() { this.disposed = true; } };
        if (world.failResume) controller.ready = Promise.reject(Object.assign(new Error('No conversation found'), { code: 'session_not_found' }));
        owner.session = new AcpSession({ ...source, id: source.id, profile, connectImpl: () => { owner.starts++; return controller; }, onEvent: event => base.broadcast(owner, event) });
        base.owners.set(options.identity.id, owner);
        local.owner = owner;
        try { await owner.session.start(); } catch (error) { owner.startError = error; }
      }
      if (wake && world.dropWakeReceipt) {
        world.dropWakeReceipt(base.runtime.store.get(base.args.id));
        throw Object.assign(new Error('Lost confirmation'), { code: 'remote_wake_unconfirmed' });
      }
      if (!wake && options.identity.epoch && owner.epoch !== options.identity.epoch) throw Object.assign(new Error('Wrong target'), { code: 'remote_binding_mismatch' });
      // As the link does: the frame's identity is adopted before any state of the owner is applied.
      local.owner = owner;
      options.onIdentity({ ...options.identity, epoch: owner.epoch });
      world.generation = owner.session.generation;
      for (const event of owner.session.eventsSince({ generation: owner.session.generation, seq: options.getCursor() }).events) base.track(options.onEvent(event));
      await base.settled();
      const frame = base.snapshot(owner); await options.onState(frame);
      return frame;
    };
    local.call = (method, args = {}, { opId } = {}) => {
      local.calls.push({ method, args, opId });
      if (local.closed) return Promise.reject(Object.assign(new Error('detached'), { code: 'remote_detached' }));
      if (world.sleeping !== 'awake' && !local.owner) {
        if (method === 'status') return Promise.resolve(sleepingFrame());
        if (method === 'close') { world.closes.push(opId); world.sleeping = 'closed'; return Promise.resolve({ closed: true, sleeping: true }); }
        return Promise.reject(Object.assign(new Error('hibernated'), { code: 'owner_hibernated' }));
      }
      if (method === 'status') return Promise.resolve(base.snapshot(local.owner));
      if (method === 'hibernate') {
        world.hibernates.push(opId);
        if (world.hibernateError) return Promise.reject(world.hibernateError);
        const epoch = local.owner.epoch;
        return local.owner.session.dispose().then(() => { world.sleeping = world.afterHibernate(); world.headSeq = local.owner.session.eventSeq; world.epoch = epoch; local.owner = null; return { ok: true, headSeq: world.headSeq, sessionId: 'remote-session', pid: 4242 }; });
      }
      if (method === 'close') { world.closes.push(opId); return Promise.resolve({ closed: true }); }
      return Promise.resolve({});
    };
    local.close = async () => { local.closed = true; local.network = false; };
    return local;
  }
  const build = args => { const spec = base.build(args); return hooks.simulateContinuation ? { ...spec, bootstrap: { ...args } } : spec; };
  const runtimeOptions = { storePath: join(base.dir, 'sessions.json'), createSession: createDurableSession, getProfile: () => profile, buildDurableLaunchSpec: build, createDurableLink: createLink, exitRetryMs: 1, ...hooks };
  const runtime = createAcpRuntime(runtimeOptions);
  // The fixture's launch builder reads the record it is launched for from the runtime it is given.
  base.runtime = runtime;
  return { ...base, world, runtime, async restart() { await runtime.shutdown(); return base.runtime = createAcpRuntime(runtimeOptions); } };
}
async function putToSleep(f, session) {
  f.world.sleeping = 'helper'; f.world.headSeq = session.eventSeq; f.world.epoch = session.remoteExecution.epoch;
  f.runtime.store.upsert({ ...f.runtime.store.get(session.id), remoteExecution: { ...session.remoteExecution, sleeping: true, sleepingEpoch: session.remoteExecution.epoch, sleepHeadSeq: session.eventSeq, sleptAt: 1 } });
  await f.runtime.detach(session.id, 'test');
}

test('closing a cold sleeping owner never wakes it, and an unproven epoch never starts one', async t => {
  const f = await sleepFixture(t), session = await f.runtime.create(f.args);
  await putToSleep(f, session);
  const saved = f.runtime.store.get(session.id);
  f.runtime.store.upsert({ ...saved, remoteExecution: { ...saved.remoteExecution, epoch: undefined } });
  await assert.rejects(f.runtime.close(session.id, { preserveHistory: true }), { code: 'remote_close_unconfirmed' });
  assert.equal(f.world.attaches.length, 1);
  f.runtime.store.upsert(saved);
  const closed = await f.runtime.close(session.id, { preserveHistory: true });
  assert.equal(closed.closed, true);
  assert.deepEqual(f.world.closes, ['close:' + saved.remoteExecution.id]);
  assert.equal(f.world.attaches.some(attach => attach.wake), false);
  await f.runtime.shutdown();
});

test('a sleeping record is woken on resume: the launcher gets the sleeping receipt, the Agent session resumes and the record forgets it slept', async t => {
  const f = await sleepFixture(t), session = await f.runtime.create(f.args), owner = f.links[0].owner;
  await putToSleep(f, session);
  const woken = await f.runtime.resume(session.id);
  const launch = f.world.attaches.at(-1);
  assert.deepEqual(launch.wake, { epoch: owner.epoch, headSeq: f.world.headSeq }, 'the receipt of the sleep: its epoch and head sequence');
  assert.equal(launch.create, false); assert.equal(launch.epoch, undefined, 'the dead epoch does not travel with the identity');
  assert.equal(launch.sessionOptions.resumeSessionId, 'remote-session', 'a wake resumes; only a rebuild starts afresh');
  assert.deepEqual(launch.sessionOptions.replayedIds, { toolCalls: [], messages: [] }, 'the ids the journal holds travel to the owner');
  assert.notEqual(woken.remoteExecution.epoch, owner.epoch, 'the woken owner has a new epoch');
  for (const key of ['sleeping', 'sleepingEpoch', 'sleepHeadSeq', 'sleptAt']) assert.equal(woken.remoteExecution[key], undefined, key);
  assert.equal(woken.status, 'ready'); assert.equal(woken.state().resumable, true);
  assert.equal(f.owners.get(woken.remoteExecution.id).session.resumeSessionId, 'remote-session');
  assert.equal(f.runtime.store.get(session.id).remoteExecution.sleeping, undefined);
  await f.runtime.shutdown();
});

test('an ordinary attach that finds a sleeping owner marks the record from the helper\'s answer and then wakes it; an owner still exiting is waited for', async t => {
  const f = await sleepFixture(t), session = await f.runtime.create(f.args);
  await f.runtime.detach(session.id, 'test');
  // The Host never wrote the record (it crashed before it could): the helper's answer is what tells it.
  f.world.sleeping = 'helper'; f.world.headSeq = session.eventSeq; f.world.epoch = session.remoteExecution.epoch;
  const woken = await f.runtime.resume(session.id);
  assert.deepEqual(f.world.attaches.map(attach => attach.wake), [undefined, undefined, { epoch: session.remoteExecution.epoch, headSeq: f.world.headSeq }], 'the first attach learns, the second wakes');
  assert.equal(woken.remoteExecution.sleeping, undefined); assert.equal(woken.status, 'ready');
  // The same through an attach that reaches the owner while it is still exiting: nothing is marked until it is gone.
  await f.runtime.detach(woken.id, 'test');
  f.world.sleeping = 'exiting'; f.world.exitingFor = 1; f.world.headSeq = woken.eventSeq; f.world.epoch = woken.remoteExecution.epoch;
  const again = await f.runtime.resume(woken.id);
  assert.deepEqual(f.world.attaches.slice(3).map(attach => attach.wake), [undefined, undefined, { epoch: woken.remoteExecution.epoch, headSeq: f.world.headSeq }], 'still exiting, then gone, then woken');
  assert.equal(again.remoteExecution.sleeping, undefined);
  // An owner that never exits is not called sleeping: the resume is refused and nothing is rebuilt.
  await f.runtime.detach(again.id, 'test');
  f.world.sleeping = 'exiting'; f.world.exitingFor = Infinity; f.world.epoch = again.remoteExecution.epoch; const before = f.world.attaches.length;
  await assert.rejects(f.runtime.resume(again.id), { code: 'remote_owner_alive' });
  assert.equal(f.world.attaches.length - before, 7, 'one attach and six retries');
  assert.equal(f.runtime.store.get(again.id).remoteExecution.sleeping, undefined);
  await f.runtime.shutdown();
});

test('a wake waits before making its link, while an ordinary attach or wake:false does not need its permit', async t => {
  const requested = deferred(), granted = deferred(), phases = [];
  let acquisitions = 0, releases = 0;
  const acquireWakePermit = async (selected, { signal }) => {
    assert.equal(selected.id, profile.id); assert.equal(signal.aborted, false);
    acquisitions++; requested.resolve(); await granted.promise;
    return () => { releases++; };
  };
  const asleep = await sleepFixture(t, { acquireWakePermit, detachedIdleMs: 30, resolveDetachedIdleMs: agent => agent === 'claude' ? 0 : undefined });
  let warmPolicyReads = 0;
  const warm = await sleepFixture(t, { acquireWakePermit, detachedIdleMs: 30, resolveDetachedIdleMs: () => { warmPolicyReads++; } });
  const session = await asleep.runtime.create(asleep.args), ready = await warm.runtime.create(warm.args);
  assert.equal(warm.world.attaches.length, 1, 'new sessions use one SSH launch, with no preliminary inspection');
  assert.equal(await warm.runtime.resume(ready.id), ready, 'a held owner is reused');
  assert.equal(warm.world.attaches.length, 1, 'a held owner needs no extra SSH launch');
  assert.equal(asleep.launches.at(-1).detachedIdleMs, 0, 'an explicit disabled setting is not replaced by the fallback');
  assert.equal(warm.launches.at(-1).detachedIdleMs, 30);
  assert.ok(!Object.hasOwn(asleep.launches.at(-1), 'acquireWakePermit') && !Object.hasOwn(asleep.launches.at(-1), 'resolveDetachedIdleMs'));
  await putToSleep(asleep, session);
  await warm.runtime.detach(ready.id, 'test');
  assert.equal((await asleep.runtime.resume(session.id, { wake: false })).status, 'detached');
  assert.equal(acquisitions, 0);

  const pending = asleep.runtime.resume(session.id, {}, phase => phases.push(phase));
  await requested.promise;
  assert.equal(asleep.runtime.get(session.id).alive, false, 'the queued facade is not offered as a live owner');
  assert.deepEqual(phases, ['permit-wait']);
  assert.equal(asleep.world.attaches.filter(attach => attach.wake).length, 0);
  assert.equal((await warm.runtime.resume(ready.id)).status, 'ready');
  assert.equal(warm.world.attaches.length, 2, 'reopening a still-resident owner needs just one attach');
  assert.equal(warmPolicyReads, 1, 'only creation reads the current idle policy');
  assert.equal(warm.launches.at(-1).detachedIdleMs, undefined, 'ordinary attaches never send a startup-only policy');
  assert.equal(acquisitions, 1, 'ordinary attaches do not queue for a wake permit');

  granted.resolve();
  assert.equal((await pending).status, 'ready');
  assert.equal(asleep.world.attaches.filter(attach => attach.wake).length, 1, 'a known sleep receipt needs one wake launch');
  assert.deepEqual(phases, ['permit-wait', 'permit-acquired']);
  assert.deepEqual([acquisitions, releases], [1, 1]);
  await Promise.all([asleep.runtime.shutdown(), warm.runtime.shutdown()]);
});

test('pilot reopening discovers and wakes on one link; exit verification never enables continuation', async t => {
  let slots = 0;
  const f = await sleepFixture(t, { detachedIdleMs: 60_000, simulateContinuation: true,
    acquireWakePermit: async () => { slots++; return () => {}; } });
  const session = await f.runtime.create(f.args);
  assert.equal((await session.hibernate()).sleeping, true);
  assert.equal(f.links.at(-1).options.prepareWakeOffer, undefined, 'checking exit must not wake');
  await f.runtime.detach(session.id, 'test');
  const record = f.runtime.store.get(session.id);
  const {sleeping, sleepingEpoch, sleepHeadSeq, sleptAt, ...unknown} = record.remoteExecution;
  f.runtime.store.upsert({ ...record, remoteExecution: unknown });
  const count = f.links.length;
  const resumed = await f.runtime.resume(session.id);
  assert.equal(f.links.length, count + 1); assert.equal(slots, 1);
  assert.equal(resumed.remoteExecution.epoch, f.world.continuationIntent.nextEpoch);
  assert.equal(resumed.remoteExecution.wakeIntent, undefined); assert.equal(resumed.remoteExecution.sleeping, undefined);
  await f.runtime.shutdown();
});

test('lost wake confirmation survives Host restart; reopen only attaches to the saved target', async t => {
  let permits = 0;
  const f = await sleepFixture(t, { detachedIdleMs: 60_000, acquireWakePermit: async () => { permits++; return () => {}; } });
  const session = await f.runtime.create(f.args);
  await session.hibernate(); await f.runtime.detach(session.id, 'test');
  const old = f.runtime.store.get(session.id).remoteExecution;
  let recorded; f.world.dropWakeReceipt = record => { recorded = record.remoteExecution.wakeIntent; };
  await assert.rejects(f.runtime.resume(session.id), { code: 'remote_wake_unconfirmed' });
  assert.equal(recorded.epoch, old.epoch); assert.equal(recorded.headSeq, old.sleepHeadSeq);
  assert.match(recorded.nextEpoch, /^[0-9a-f-]{36}$/);
  const restarted = await f.restart();
  assert.deepEqual(restarted.store.get(session.id).remoteExecution.wakeIntent, recorded);
  const summary = restarted.list().find(r => r.id === session.id).remoteExecution;
  assert.equal(Object.hasOwn(summary, 'wakeIntent'), false);
  assert.equal(Object.hasOwn(summary, 'sleeping'), false, 'old receipt does not prove the new owner sleeps');
  await assert.rejects(restarted.resume(session.id, { wake: false }), { code: 'remote_wake_unconfirmed' });
  const owner = f.owners.get(old.id), epoch = owner.epoch;
  owner.epoch = 'other-epoch';
  await assert.rejects(restarted.resume(session.id), { code: 'remote_wake_unconfirmed' });
  assert.deepEqual(restarted.store.get(session.id).remoteExecution.wakeIntent, recorded);
  owner.epoch = epoch;
  const resumed = await restarted.resume(session.id);
  assert.equal(resumed.remoteExecution.epoch, recorded.nextEpoch);
  assert.equal(resumed.remoteExecution.wakeIntent, undefined);
  assert.equal(resumed.remoteExecution.sleeping, undefined);
  assert.equal(f.world.attaches.at(-1).epoch, recorded.nextEpoch);
  assert.equal(f.world.attaches.at(-1).create, false);
  assert.equal(f.world.attaches.filter(a => a.wake).length, 1);
  assert.equal(permits, 1); assert.deepEqual(f.world.closes, []);
  await restarted.shutdown();
});

test('a persisted target is cleared if the session can prove no wake was written', async t => {
  let checks = 0;
  const release = Object.assign(() => {}, { assertUsable() {
    if (++checks === 2) throw Object.assign(new Error('expired after writing the intent'), { code: 'wake_permit_expired' });
  } });
  const f = await sleepFixture(t, { detachedIdleMs: 60_000, acquireWakePermit: async () => release });
  const session = await f.runtime.create(f.args);
  await session.hibernate(); await f.runtime.detach(session.id, 'test');
  await assert.rejects(f.runtime.resume(session.id), { code: 'wake_permit_expired' });
  const record = f.runtime.store.get(session.id).remoteExecution;
  assert.equal(record.sleeping, true); assert.equal(Object.hasOwn(record, 'wakeIntent'), false);
  assert.equal(f.world.attaches.filter(a => a.wake).length, 0);
  const resumed = await f.runtime.resume(session.id);
  assert.equal(resumed.status, 'ready'); assert.equal(f.world.attaches.filter(a => a.wake).length, 1);
  await f.runtime.shutdown();
});

test('a lease lost before the link commits leaves the known sleeping receipt intact and releases the slot', async t => {
  let releases = 0, checks = 0;
  const release = Object.assign(() => { releases++; }, { assertUsable() {
    checks++; throw Object.assign(new Error('expired'), { code: 'wake_permit_expired' });
  } });
  const f = await sleepFixture(t, { acquireWakePermit: async () => release });
  const session = await f.runtime.create(f.args);
  assert.equal((await session.hibernate()).sleeping, true);
  await f.runtime.detach(session.id, 'test');
  const saved = f.runtime.store.get(session.id).remoteExecution;
  assert.equal(saved.sleeping, true);
  await assert.rejects(f.runtime.resume(session.id), { code: 'wake_permit_expired' });
  assert.equal(f.world.attaches.filter(a => a.wake).length, 0);
  assert.deepEqual([checks, releases], [1, 1]);
  const kept = f.runtime.store.get(session.id).remoteExecution;
  assert.equal(kept.sleeping, true);
  assert.equal(kept.sleepingEpoch, saved.sleepingEpoch);
  assert.equal(kept.sleepHeadSeq, saved.sleepHeadSeq);
  await f.runtime.shutdown();
});

for (const stop of ['interruptLocalWaits', 'dispose']) test(`${stop} while waking cancels the permit instead of launching`, async t => {
  const requested = deferred();
  const f = await sleepFixture(t, {
    acquireWakePermit(_profile, { signal }) {
      requested.resolve(signal);
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    },
  });
  const session = await f.runtime.create(f.args);
  await putToSleep(f, session);
  const pending = assert.rejects(f.runtime.resume(session.id), { code: 'remote_detached' });
  const signal = await requested.promise;
  await f.runtime.get(session.id)[stop]();
  await pending;
  assert.equal(signal.aborted, true);
  assert.equal(f.world.attaches.filter(attach => attach.wake).length, 0);
  assert.equal(f.runtime.store.get(session.id).remoteExecution.sleeping, true);
  await f.runtime.shutdown();
});

test('an interrupt racing with a grant returns the permit without launching', async t => {
  const requested = deferred(), grant = deferred();
  let releases = 0;
  const f = await sleepFixture(t, { acquireWakePermit() { requested.resolve(); return grant.promise; } });
  const session = await f.runtime.create(f.args);
  await putToSleep(f, session);
  const pending = assert.rejects(f.runtime.resume(session.id), { code: 'remote_detached' });
  await requested.promise;
  grant.resolve(() => { releases++; });
  await f.runtime.get(session.id).interruptLocalWaits();
  await pending;
  assert.equal(releases, 1);
  assert.equal(f.world.attaches.filter(attach => attach.wake).length, 0);
  await f.runtime.shutdown();
});

test('a facade asked not to wake stays on the helper, where a query and an explicit close are answered', async t => {
  const f = await sleepFixture(t), session = await f.runtime.create(f.args);
  await f.runtime.detach(session.id, 'test');
  f.world.sleeping = 'helper'; f.world.headSeq = session.eventSeq; f.world.epoch = session.remoteExecution.epoch;
  const sleeping = await f.runtime.resume(session.id, { wake: false });
  assert.equal(f.world.attaches.at(-1).wake, undefined, 'nothing is woken');
  assert.equal(sleeping.remoteExecution.sleeping, true); assert.equal(sleeping.remoteExecution.sleepHeadSeq, f.world.headSeq); assert.equal(sleeping.remoteExecution.sleptAt, 5);
  assert.equal(sleeping.status, 'detached'); assert.equal(sleeping.state().remoteExecution.sleeping, true, 'the page is told it sleeps');
  await assert.rejects(sleeping.prompt('x'), { code: 'owner_hibernated' });
  // A facade asked not to wake that reaches an owner still exiting keeps that link; nothing is marked.
  await f.runtime.detach(session.id, 'test');
  f.world.sleeping = 'exiting'; f.world.exitingFor = Infinity; f.world.epoch = 'owner-epoch-1';
  const exiting = await f.runtime.resume(session.id, { wake: false });
  assert.equal(f.world.attaches.length, 3, 'no retry: it stays on the owner it reached');
  assert.equal(exiting.remoteExecution.sleeping, true, 'the record said so before and nothing contradicts it');
  await f.runtime.detach(session.id, 'test');
  f.world.sleeping = 'helper';
  const again = await f.runtime.resume(session.id, { wake: false });
  await again.close();
  assert.deepEqual(f.world.closes, ['close:' + session.remoteExecution.id], 'the stable close identity');
  const record = f.runtime.store.get(session.id).remoteExecution;
  assert.equal(record.taskStatus, 'closed'); assert.equal(record.sleeping, undefined, 'a closed record is no longer sleeping');
  assert.equal(f.runtime.list().find(item => item.id === session.id).remoteExecution.sleeping, undefined);
  await f.runtime.shutdown();
});

test('cold list projections report a sleeping record without the sleeping receipt', async t => {
  const f = await sleepFixture(t), session = await f.runtime.create(f.args);
  await f.runtime.detach(session.id, 'test');
  f.runtime.store.upsert({ ...f.runtime.store.get(session.id), remoteExecution: { ...session.remoteExecution, sleeping: true, sleptAt: 7, sleepingEpoch: 'e', sleepHeadSeq: 3 } });
  const cold = f.runtime.list().find(item => item.id === session.id);
  assert.equal(cold.remoteExecution.sleeping, true); assert.equal(cold.remoteExecution.sleptAt, 7); assert.equal(cold.remoteExecution.sleepingEpoch, undefined); assert.equal(cold.remoteExecution.token, undefined);
  assert.deepEqual(Object.keys(publicRemoteExecution({ protocol: 1, id: 'i', token: 'secret', sleeping: true, sleptAt: 2, sleepingEpoch: 'e' })).sort(), ['id', 'protocol', 'sleeping', 'sleptAt']);
  await f.runtime.shutdown();
});

async function detachedReconciliationFixture(t) {
  const f = fixture(t), published = [];
  const runtime = f.newRuntime({ onEvent: event => published.push(event) });
  const session = await runtime.create(f.args), owner = f.links[0].owner;
  await runtime.detach(session.id, 'test');
  const record = structuredClone(runtime.store.get(session.id));
  const { id, epoch } = record.remoteExecution;
  const evidence = { kind: 'sleeping', id, epoch, generation: record.generation, headSeq: record.eventSeq };
  const detachment = JSON.parse(JSON.stringify(owner.session._emit({ type: 'lifecycle', status: 'detached' })));
  return { ...f, runtime, session, owner, record, evidence, detachment, published };
}

test('detached sleep reconciliation commits aligned evidence without rewriting history or publishing events', async t => {
  const { runtime, record: observed, evidence, published, launches } = await detachedReconciliationFixture(t);
  const record = runtime.store.upsert({ ...observed, requests: [{ requestId: 'done', status: 'completed' }],
    titleStatus: { outcome: 'unknown', source: 'inherited' } });
  const before = readFileSync(runtime.store.historyPath(record.id)), eventCount = published.length;
  assert.equal(await runtime.reconcileDetachedSleep(record, evidence), true);
  assert.equal(await runtime.reconcileDetachedSleep(record, evidence), false, 'the observation is now stale');
  const saved = runtime.store.get(record.id);
  assert.deepEqual(saved.remoteExecution, { ...record.remoteExecution, taskStatus: 'detached', busy: false, pendingTurns: 0,
    sleeping: true, sleepingEpoch: evidence.epoch, sleepHeadSeq: record.eventSeq });
  assert.equal(saved.eventSeq, record.eventSeq);
  assert.deepEqual(saved.requests, record.requests);
  assert.deepEqual(saved.titleStatus, record.titleStatus);
  assert.deepEqual(readFileSync(runtime.store.historyPath(record.id)), before);
  assert.equal(published.length, eventCount); assert.equal(launches.length, 1);
  await runtime.shutdown();
});

test('detached sleep reconciliation serializes with the binding and retries across a metadata failure without appending twice', async t => {
  const { runtime, record, evidence, detachment, published, newRuntime } = await detachedReconciliationFixture(t);
  const receipt = { ...evidence, detachment, headSeq: detachment.seq, sleptAt: detachment.ts + 1 };
  const eventCount = published.length, append = runtime.store.appendEvents.bind(runtime.store), upsert = runtime.store.upsert.bind(runtime.store);
  const pending = deferred(), entered = deferred();
  runtime.store.appendEvents = async (...args) => {
    entered.resolve(); await pending.promise; return await append(...args);
  };
  runtime.store.upsert = () => { throw new Error('interrupted after append'); };
  const first = runtime.reconcileDetachedSleep(record, receipt);
  await entered.promise;
  let secondEntered = false;
  const second = runtime.reconcileDetachedSleep(record, receipt).then(result => { secondEntered = true; return result; });
  await tick(); assert.equal(secondEntered, false, 'second reconciliation waits for the binding lock');
  pending.resolve();
  assert.equal(await first, false); assert.equal(await second, false);
  assert.deepEqual(runtime.store.get(record.id), record);
  assert.equal(published.length, eventCount);
  runtime.store.upsert = upsert;
  await runtime.shutdown();
  const restarted = newRuntime();
  const stale = restarted.store.get(record.id);
  assert.equal(stale.eventSeq, record.eventSeq);
  assert.equal(restarted.store.readEvents(record.id, { tail: true, limit: 1 }).lastSeq, detachment.seq);
  restarted.store.appendEvents = async () => assert.fail('already durable detachment was appended twice');
  assert.equal(await restarted.reconcileDetachedSleep(stale, receipt), true);
  assert.equal(restarted.store.get(record.id).remoteExecution.sleptAt, receipt.sleptAt);
  assert.equal(restarted.store.get(record.id).remoteExecution.lastRemoteSeq, detachment.seq);
  assert.equal(restarted.store.get(record.id).eventSeq, detachment.seq);
  assert.deepEqual(restarted.store.readEvents(record.id, { sinceSeq: record.eventSeq }).events, [detachment]);
  await restarted.shutdown();
});

test('detached sleep reconciliation rejects stale bindings, bad receipts, live facades and unresolved records', async t => {
  const { runtime, record, evidence, detachment } = await detachedReconciliationFixture(t);
  const receipt = { ...evidence, detachment, headSeq: detachment.seq };
  for (const wrong of [{ kind: 'terminal' }, { id: 'other-owner' }, { epoch: 'other-epoch' }, { generation: 'other-history' },
    { headSeq: evidence.headSeq + 1 }, { headSeq: evidence.headSeq - 1 }, { headSeq: -1 }, { headSeq: NaN }, { sleptAt: 'yesterday' }]) {
    assert.equal(await runtime.reconcileDetachedSleep(record, { ...evidence, ...wrong }), false);
  }
  for (const wrong of [{ type: 'text' }, { status: 'ready' }, { eventVersion: 0 }, { generation: 'different-history' },
    { seq: receipt.headSeq + 1 }, { ts: 0 }, { nativeContent: [] }, { content: 'not a lifecycle field' }, { sessionId: 'nested-agent' }]) {
    assert.equal(await runtime.reconcileDetachedSleep(record, { ...receipt, detachment: { ...detachment, ...wrong } }), false);
  }
  for (const changed of [{ token: 'different-token' }, { epoch: 'new-epoch' }, { lastRemoteSeq: record.eventSeq + 1 },
    { binding: { ...record.remoteExecution.binding, host: 'elsewhere.invalid' } }, { outcome: 'unknown' },
    { persistenceError: 'disk' }, { taskStatus: 'closed' }, { busy: true }, { pendingTurns: 1 }]) {
    const current = runtime.store.upsert({ ...record, remoteExecution: { ...record.remoteExecution, ...changed } });
    assert.equal(await runtime.reconcileDetachedSleep(record, receipt), false);
    if (changed.outcome || changed.persistenceError || changed.taskStatus || changed.busy || changed.pendingTurns) {
      assert.equal(await runtime.reconcileDetachedSleep(current, receipt), false);
    }
    assert.equal(runtime.store.get(record.id), current);
  }
  for (const patch of [{ requests: [{ requestId: 'r', status: 'pending' }] }, { requests: [{ requestId: 'r', status: 'unknown' }] },
    { queuedMessages: [{ requestId: 'q' }] }, { nativeAdmissions: [{ requestId: 'q', content: [] }] }, { closedAt: 1 }, { status: 'closed' }]) {
    const current = runtime.store.upsert({ ...record, closedAt: undefined, status: undefined, ...patch });
    assert.equal(await runtime.reconcileDetachedSleep(current, receipt), false);
    assert.equal(runtime.store.get(record.id), current);
  }
  const current = runtime.store.upsert({ ...record, closedAt: undefined, status: undefined });
  runtime.sessions.set(record.id, { alive: false });
  assert.equal(await runtime.reconcileDetachedSleep(current, receipt), false, 'even a non-alive facade has not given up the binding');
  runtime.sessions.delete(record.id);
  assert.equal(runtime.store.readEvents(record.id, { tail: true, limit: 1 }).lastSeq, record.eventSeq);
  await runtime.shutdown();
});

test('detached sleep reconciliation checks the actual journal and never replaces a different suffix', async t => {
  const { runtime, record, evidence, detachment } = await detachedReconciliationFixture(t);
  const { store } = runtime, receipt = { ...evidence, detachment, headSeq: detachment.seq };
  const current = store.upsert({ ...record, eventSeq: record.eventSeq + 1, remoteExecution: { ...record.remoteExecution, lastRemoteSeq: record.eventSeq + 1 } });
  assert.equal(await runtime.reconcileDetachedSleep(current, { ...evidence, headSeq: current.eventSeq }), false, 'metadata ahead of journal');
  const restored = store.upsert(record), append = store.appendEvents.bind(store);
  store.appendEvents = async () => { throw new Error('no append'); };
  assert.equal(await runtime.reconcileDetachedSleep(restored, receipt), false);
  assert.equal(store.get(record.id), restored);
  assert.equal(store.readEvents(record.id, { tail: true, limit: 1 }).lastSeq, record.eventSeq);
  store.appendEvents = append;
  await append(record.id, [{ ...detachment, ts: detachment.ts + 1 }]);
  assert.equal(await runtime.reconcileDetachedSleep(restored, evidence), false, 'journal ahead of aligned metadata');
  assert.equal(await runtime.reconcileDetachedSleep(restored, receipt), false, 'same sequence does not prove the same event');
  assert.equal(store.get(record.id), restored);
  await runtime.shutdown();
});

test('detached sleep reconciliation cannot publish while a foreground binding operation is in progress', { timeout: 2000 }, async t => {
  const { runtime, record, evidence, detachment, args } = await detachedReconciliationFixture(t);
  const entered = deferred(), unblock = deferred();
  // A replacement has the same binding key but a different ACP record id.
  // Block its initial journal append while it holds the binding lock.
  const append = runtime.store.appendEvents.bind(runtime.store);
  runtime.store.appendEvents = async (id, events) => {
    if (id === 'replacement') { entered.resolve(); await unblock.promise; }
    return append(id, events);
  };
  const replacement = runtime.create({ ...args, id: 'replacement', replace: true });
  await entered.promise;
  let reconciled = false;
  const result = runtime.reconcileDetachedSleep(record, { ...evidence, detachment, headSeq: detachment.seq }).then(value => { reconciled = true; return value; });
  await tick(); assert.equal(reconciled, false);
  assert.equal(runtime.store.get(record.id).remoteExecution.sleeping, undefined);
  unblock.resolve();
  assert.equal((await replacement).dshSessionId, record.dshSessionId);
  assert.equal(await result, false, 'the binding has a live replacement facade');
  assert.equal(runtime.store.get(record.id).remoteExecution.sleeping, undefined);
  assert.equal(runtime.store.readEvents(record.id, { tail: true, limit: 1 }).lastSeq, record.eventSeq);
  await runtime.shutdown();
});

test('a wake whose Agent cannot resume its session closes the empty owner and leaves the outcome unknown, for an explicit rebuild', async t => {
  let held = 0;
  const f = await sleepFixture(t, { acquireWakePermit: async () => { held++; return () => { held--; }; } }), session = await f.runtime.create(f.args);
  await putToSleep(f, session);
  f.world.failResume = true;
  await assert.rejects(f.runtime.resume(session.id), error => /No conversation found/.test(error.message) && error.code === 'session_not_found');
  assert.equal(held, 0, 'a failed Agent resume releases its wake permit');
  assert.deepEqual(f.world.closes, ['close:' + session.remoteExecution.id], 'the empty owner is closed under its stable identity');
  const record = f.runtime.store.get(session.id).remoteExecution;
  assert.equal(record.outcome, 'unknown'); assert.equal(record.sleeping, undefined); assert.equal(record.taskStatus, 'error');
  assert.equal(f.world.attaches.filter(attach => attach.wake).length, 1, 'no automatic retry or rebuild');
  // A sleeping record whose owner left no sleep record is lost, not sleeping: the rebuild is allowed.
  f.world.sleeping = 'lost'; f.world.epoch = record.epoch;
  f.runtime.store.upsert({ ...f.runtime.store.get(session.id), remoteExecution: { ...record, sleeping: true, sleepingEpoch: record.epoch, sleepHeadSeq: 3 } });
  await assert.rejects(f.runtime.resume(session.id), { code: 'remote_broker_lost' });
  assert.equal(held, 0, 'a failed remote launch releases its wake permit');
  const lost = f.runtime.store.get(session.id).remoteExecution;
  assert.equal(lost.sleeping, undefined); assert.equal(lost.outcome, 'unknown');
  await f.runtime.shutdown();
});

test('hibernate asks the owner, confirms through the helper that it is gone, completes the native record, and only then writes sleeping and lets go', async t => {
  const order = [];
  const f = await sleepFixture(t, { settleRecording: async s => { order.push('record:' + s.remoteExecution.sleeping); }, onRecordingError: () => { order.push('error'); }, onHibernated: async s => { order.push('detach:' + s.remoteExecution.sleeping); } });
  const session = await f.runtime.create(f.args), link = f.links[0], epoch = session.remoteExecution.epoch;
  const result = await session.hibernate();
  assert.deepEqual(f.world.hibernates, ['hibernate:' + session.remoteExecution.id + ':' + epoch]);
  assert.deepEqual(result, { ok: true, sleeping: true, hibernated: true, headSeq: session.eventSeq, sessionId: 'remote-session' });
  assert.equal(link.closed, true, 'the link is let go so that the owner can exit');
  assert.equal(f.world.attaches.length, 2, 'one fresh attach confirmed the exit');
  assert.deepEqual(order, ['record:undefined', 'detach:true'], 'the native record completes before sleeping is written; the Host lets go afterwards');
  assert.equal(session.remoteExecution.sleeping, true); assert.equal(session.remoteExecution.sleepingEpoch, epoch); assert.equal(session.remoteExecution.sleepHeadSeq, session.eventSeq); assert.equal(session.remoteExecution.sleptAt, 5);
  assert.equal(f.runtime.store.get(session.id).remoteExecution.sleeping, true);
  assert.equal(session.events.filter(event => event.type === 'lifecycle').length, 1, 'the lifecycle event is journaled once');
  assert.equal(session.events.at(-1).status, 'detached');
  // A recorder failure keeps its diagnosis and leaves `sleeping` unwritten; the Host still lets go.
  order.length = 0;
  const g = await sleepFixture(t, { settleRecording: async () => { throw Object.assign(new Error('native writer gone'), { code: 'native_unavailable' }); }, onRecordingError: (s, error) => { order.push('error:' + error.code); }, onHibernated: async () => { order.push('detach'); } });
  const second = await g.runtime.create(f.args);
  assert.deepEqual(await second.hibernate(), { ok: true, sleeping: false, hibernated: true, headSeq: second.eventSeq, sessionId: 'remote-session', recordingError: { code: 'native_unavailable', message: 'native writer gone' } });
  assert.deepEqual(order, ['error:native_unavailable', 'detach']);
  assert.equal(second.remoteExecution.sleeping, undefined); assert.equal(g.runtime.store.get(second.id).remoteExecution.sleeping, undefined);
  await g.runtime.shutdown();
});

test('a definitive hibernate refusal rotates the attempt, but a dropped reply and facade detach do not', async t => {
  const f = await sleepFixture(t), first = await f.runtime.create(f.args);
  f.world.hibernateError = Object.assign(Error('busy'), { code: 'not_idle' });
  await assert.rejects(first.hibernate(), { code: 'not_idle' });
  f.world.hibernateError = Object.assign(Error('link gone'), { code: 'remote_disconnected' });
  await assert.rejects(first.hibernate(), { code: 'remote_disconnected' });
  await f.runtime.detach(first.id, 'fixture');
  const second = await f.runtime.resume(first.id); f.world.hibernateError = null;
  const sleeping = second.hibernate(); assert.equal(second.hibernate(), sleeping, 'concurrent calls share one attempt and confirmation');
  assert.equal((await sleeping).sleeping, true);
  assert.equal(f.world.hibernates.length, 3);
  assert.notEqual(f.world.hibernates[0], f.world.hibernates[1]);
  assert.equal(f.world.hibernates[1], f.world.hibernates[2]);
  await f.runtime.shutdown();
});

test('hibernate is refused or left unconfirmed when the owner is not gone: nothing is marked and the Host is not told to let go', async t => {
  let letGo = 0;
  const f = await sleepFixture(t, { afterHibernate: () => 'exiting', onHibernated: async () => { letGo++; } });
  const session = await f.runtime.create(f.args);
  f.world.exitingFor = Infinity;
  await assert.rejects(session.hibernate(), { code: 'remote_owner_alive' });
  assert.equal(f.world.attaches.length, 8, 'besides the initial attach: one probe and six retries reach the owner that is still exiting');
  assert.equal(session.remoteExecution.sleeping, undefined); assert.equal(letGo, 0);
  // Not attached, or attached without an owner identity: nothing is sent.
  await assert.rejects(createDurableSession(f.args).hibernate(), { code: 'remote_detached' });
  const g = await sleepFixture(t), attached = await g.runtime.create(f.args);
  delete attached.remoteExecution.epoch;
  await assert.rejects(attached.hibernate(), { code: 'not_ready' });
  await f.runtime.shutdown(); await g.runtime.shutdown();
  // The owner is lost while confirming: the outcome is unknown, nothing is sleeping.
  const h = await sleepFixture(t, { afterHibernate: () => 'lost' });
  const third = await h.runtime.create(f.args);
  await assert.rejects(third.hibernate(), { code: 'remote_broker_lost' });
  assert.equal(third.remoteExecution.outcome, 'unknown'); assert.equal(third.remoteExecution.sleeping, undefined);
  await h.runtime.shutdown();
});
