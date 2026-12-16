import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIdleLru, IDLE_LRU_MAX_ENTRIES, IDLE_LRU_IDLE_MS, IDLE_LRU_SWEEP_MS, IDLE_LRU_REASON } from '../lib/idle-lru.js';
import { createAcpRuntime } from '../lib/acp.js';
import { createDurableSession } from '../lib/durable-session.js';

const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); promise.catch(() => {}); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
const until = async predicate => { for (let tries = 0; tries < 400 && !predicate(); tries++) await new Promise(resolve => setTimeout(resolve, 5)); assert.ok(predicate(), 'the condition arrived'); };
const facadeOf = (safe, reasons = []) => ({ idleState: () => ({ safe, reasons }) });
const busy = (reason = 'turn') => facadeOf(false, [reason]);
const idle = () => facadeOf(true, []);

/** A clock the test moves, with the interval the LRU asks for. */
function clock() {
  const state = { at: 1000, timers: new Map(), next: 0, unrefs: 0 };
  return {
    get at() { return state.at; },
    advance(ms) { state.at += ms; },
    interval: (callback, period) => { const handle = { id: ++state.next, unref: () => { state.unrefs++; } }; state.timers.set(handle, { callback, period }); return handle; },
    clear: handle => state.timers.delete(handle),
    tick() { for (const [handle, timer] of [...state.timers]) if (state.timers.has(handle)) timer.callback(); },
    get size() { return state.timers.size; },
    get unrefs() { return state.unrefs; },
  };
}

function fixture(options = {}) {
  const sessions = new Map(), detached = [], time = clock(), warnings = [], failing = new Set();
  const lru = createIdleLru({ sessions: () => sessions, detach: async (id, reason) => {
    detached.push({ id, reason }); if (failing.has(id)) throw new Error('detach refused'); sessions.delete(id);
  }, now: () => time.at, setInterval: time.interval, clearInterval: time.clear, sweepMs: 0, idleMs: 10_000, logger: { warn: (...args) => warnings.push(args) }, ...options });
  return { lru, sessions, detached, time, warnings, fail: (id, on = true) => on ? failing.add(id) : failing.delete(id), add: (id, session) => sessions.set(id, session) };
}

test('defaults: a bound and an idle time that leave the documented load attached, swept every minute', () => {
  assert.equal(IDLE_LRU_MAX_ENTRIES, 64);
  assert.equal(IDLE_LRU_IDLE_MS, 30 * 60_000);
  assert.equal(IDLE_LRU_SWEEP_MS, 60_000);
  assert.equal(IDLE_LRU_REASON, 'idle-lru');
  const { lru } = fixture();
  assert.deepEqual(lru.metrics(), { entries: 0, maxEntries: 64, idleMs: 10_000, sweeps: 0, touched: 0, evictions: 0, capacityEvictions: 0, idleEvictions: 0, evictionFailures: 0, sweepFailures: 0, blocked: {}, disposed: false });
});

test('a facade is let go only once it has been idle across sweeps for the idle time, least recently used first', async () => {
  const f = fixture({ maxEntries: 100 });
  f.add('a', idle()); f.add('b', idle()); f.add('c', busy());
  assert.deepEqual(await f.lru.sweep(), { evicted: [], failed: 0, entries: 3, added: 3, removed: 0 });
  assert.deepEqual(f.lru.metrics().blocked, { turn: 1 });
  f.time.advance(9_999);
  assert.deepEqual((await f.lru.sweep()).evicted, [], 'not yet idle for long enough');
  f.time.advance(1);
  assert.deepEqual((await f.lru.sweep()).evicted, ['a', 'b'], 'both idle for the idle time, in the order they were last used');
  assert.deepEqual(f.detached, [{ id: 'a', reason: 'idle-lru' }, { id: 'b', reason: 'idle-lru' }]);
  assert.equal(f.lru.metrics().idleEvictions, 2); assert.equal(f.lru.metrics().evictions, 2);
  assert.deepEqual((await f.lru.sweep()).evicted, [], 'a busy facade is never let go');
  assert.equal(f.sessions.size, 1);
});

test('over the bound, the least recently used idle facades go at once; a busy one is kept and the bound is exceeded', async () => {
  const f = fixture({ maxEntries: 3, idleMs: 1e9 });
  f.add('old', idle()); f.add('used', busy()); f.add('new', idle()); f.add('newest', idle());
  const result = await f.lru.sweep();
  assert.deepEqual(result.evicted, ['old'], 'one eviction brings the count to the bound, the oldest idle one goes');
  assert.equal(result.entries, 3); assert.equal(f.lru.metrics().capacityEvictions, 1); assert.equal(f.lru.metrics().idleEvictions, 0);
  // `used` turned idle since: it is the most recently used now, so `new` is the next to go.
  f.time.advance(60_000);
  assert.deepEqual((await f.lru.sweep()).evicted, [], 'at the bound, nothing goes while used is still busy');
  f.time.advance(60_000);
  f.add('used', idle()); f.add('later', idle());
  assert.deepEqual((await f.lru.sweep()).evicted, ['new']);
  assert.equal(f.lru.metrics().capacityEvictions, 2);
  assert.deepEqual([...f.sessions.keys()], ['used', 'newest', 'later']);
  // Nothing left to let go: the bound is exceeded and nothing is forced.
  f.add('old', busy()); f.add('used', busy()); f.add('newest', busy()); f.add('later', busy());
  assert.deepEqual((await f.lru.sweep()).evicted, []); assert.equal(f.lru.metrics().entries, 4);
  f.add('new', idle());
  assert.deepEqual((await f.lru.sweep()).evicted, ['new'], 'one safe facade over the bound is let go');
  f.add('even', busy()); f.add('more', busy());
  assert.deepEqual((await f.lru.sweep()).evicted, []); assert.equal(f.lru.metrics().entries, 6);
});

test('a facade that is busy again has its idle time start over, and a touched one is not idle until a later sweep', async () => {
  const f = fixture({ idleMs: 10_000 });
  f.add('a', idle()); f.add('b', idle());
  await f.lru.sweep(); f.time.advance(5_000);
  f.add('a', busy('held')); f.add('b', idle());
  await f.lru.sweep(); f.time.advance(5_000);
  f.add('a', idle());
  assert.deepEqual((await f.lru.sweep()).evicted, ['b'], 'b was idle for the whole time; a was not');
  f.time.advance(10_000);
  assert.deepEqual((await f.lru.sweep()).evicted, ['a'], 'a has now been idle since the sweep that saw it idle');
  // Touched: used now, whatever its facade says, until the next sweep.
  f.add('c', idle()); await f.lru.sweep(); f.time.advance(10_000);
  assert.equal(f.lru.touch('c'), true); assert.equal(f.lru.touch('missing'), false);
  assert.deepEqual((await f.lru.sweep()).evicted, [], 'the touch made it used at this moment');
  f.time.advance(10_000);
  assert.deepEqual((await f.lru.sweep()).evicted, ['c']);
  assert.equal(f.lru.metrics().touched, 1);
});

test('what the runtime no longer holds is forgotten, and what it newly holds starts as used', async () => {
  const f = fixture();
  f.add('a', idle()); f.add('b', idle());
  await f.lru.sweep();
  f.sessions.delete('b'); f.add('c', busy('operation'));
  assert.deepEqual(await f.lru.sweep(), { evicted: [], failed: 0, entries: 2, added: 1, removed: 1 });
  assert.deepEqual(f.lru.reconcile(), { added: 0, removed: 0 });
  assert.deepEqual(f.lru.metrics().blocked, { operation: 1 });
  f.time.advance(10_000);
  assert.deepEqual((await f.lru.sweep()).evicted, ['a'], 'a was idle all along; c is still busy');
});

test('a facade that cannot say whether it is idle, or whose answer fails, is kept', async () => {
  const f = fixture({ idleMs: 0 });
  f.add('plain', {}); f.add('broken', { idleState() { throw new Error('state unavailable'); } }); f.add('odd', { idleState: () => ({ safe: 'yes' }) });
  f.add('none', { idleState: () => null }); f.add('unreasoned', { idleState: () => ({ safe: false }) }); f.add('listed', { idleState: () => ({ safe: false, reasons: 'turn' }) });
  await f.lru.sweep();
  assert.deepEqual(f.lru.metrics().blocked, { unknown: 2, error: 1 });
  assert.deepEqual(f.detached, []); assert.equal(f.lru.metrics().entries, 6);
});

test('a detach that fails is counted, reported, and the facade is judged again by the next sweep', async () => {
  const f = fixture({ idleMs: 0 });
  f.add('a', idle()); f.add('b', idle()); f.fail('a');
  const result = await f.lru.sweep();
  assert.deepEqual(result.evicted, ['b']); assert.equal(result.failed, 1);
  assert.equal(f.lru.metrics().evictionFailures, 1); assert.equal(f.lru.metrics().evictions, 1);
  assert.equal(f.warnings.length, 1); assert.match(f.warnings[0].at(-1), /detach refused/);
  // The runtime still holds a: the next sweep sees it again as used now, and it goes once its detach works.
  assert.equal(f.lru.metrics().entries, 0); assert.equal(f.sessions.has('a'), true);
  f.fail('a', false);
  f.time.advance(60_000);
  assert.deepEqual((await f.lru.sweep()).evicted, ['a']);
});

test('a sweep that cannot read the runtime fails and is counted; sweeps are single-flight; the LRU needs its three inputs', async () => {
  const sessions = new Map([['a', idle()]]);
  let broken = false;
  const lru = createIdleLru({ sessions: () => { if (broken) throw new Error('runtime gone'); return sessions; }, detach: async () => {}, sweepMs: 0 });
  await lru.sweep();
  broken = true;
  await assert.rejects(lru.sweep(), /runtime gone/);
  assert.equal(lru.metrics().sweepFailures, 1); assert.equal(lru.metrics().sweeps, 1);
  assert.equal(lru.metrics().evictions, 0, 'nothing was let go of a runtime that could not be read');
  assert.throws(() => createIdleLru({ detach: async () => {} }), TypeError);
  assert.throws(() => createIdleLru({ sessions: () => sessions }), TypeError);
  assert.throws(() => createIdleLru({ sessions: () => sessions, detach: async () => {}, isSafeIdle: true }), TypeError);
  let finish;
  let detaches = 0;
  const slow = createIdleLru({ sessions: () => sessions, detach: () => { detaches++; return new Promise(resolve => { finish = resolve; }); }, sweepMs: 0, idleMs: 0 });
  const first = slow.sweep(), second = slow.sweep();
  await tick(); finish();
  assert.deepEqual((await first).evicted, ['a']); assert.deepEqual((await second).evicted, ['a']);
  assert.equal(detaches, 1, 'a sweep already running is the sweep');
  await slow.dispose();
});

test('the timer sweeps on its own interval, unref’d, and reports failures; dispose stops it, forgets everything and is idempotent', async () => {
  const f = fixture({ sweepMs: 60_000, idleMs: 0 });
  f.add('a', idle());
  assert.equal(f.time.size, 1); assert.equal(f.time.unrefs, 1);
  await f.lru.dispose();
  assert.equal(f.time.size, 0); assert.equal(f.lru.metrics().disposed, true); assert.equal(f.lru.metrics().entries, 0);
  assert.deepEqual(await f.lru.sweep(), { evicted: [], failed: 0, entries: 0, added: 0, removed: 0 });
  assert.equal(f.lru.touch('a'), false); await f.lru.dispose();
  assert.deepEqual(f.detached, []);

  const sessions = new Map([['a', idle()], ['b', busy()]]);
  let broken = false;
  const time = clock(), warnings = [];
  const lru = createIdleLru({ sessions: () => { if (broken) throw new Error('runtime gone'); return sessions; }, detach: async id => { sessions.delete(id); },
    now: () => time.at, setInterval: time.interval, clearInterval: time.clear, sweepMs: 60_000, idleMs: 0, logger: { warn: (...args) => warnings.push(args) } });
  time.tick(); await tick();
  assert.equal(sessions.has('a'), false, 'the idle facade was let go by the timed sweep'); assert.equal(lru.metrics().sweeps, 1);
  broken = true;
  time.tick(); await tick();
  assert.equal(lru.metrics().sweepFailures, 1); assert.equal(lru.metrics().sweeps, 1);
  assert.equal(warnings.length, 1); assert.match(warnings[0].at(-1), /runtime gone/);
  await lru.dispose(); assert.equal(time.size, 0);
});

test('a dispose waits for a sweep still letting go of facades', async () => {
  const sessions = new Map([['a', idle()]]);
  let finish;
  const lru = createIdleLru({ sessions: () => sessions, detach: () => new Promise(resolve => { finish = resolve; }), sweepMs: 0, idleMs: 0 });
  const sweeping = lru.sweep();
  let disposed = false;
  const disposing = lru.dispose().then(() => { disposed = true; });
  await tick();
  assert.equal(disposed, false);
  finish(); await sweeping; await disposing;
  assert.equal(disposed, true); assert.equal(lru.metrics().entries, 0);
});

test('a limit that is not usable falls back to its default', () => {
  const none = new Map(), timers = [];
  const build = options => createIdleLru({ sessions: () => none, detach: async () => {}, setInterval: (callback, period) => { timers.push(period); return { unref() {} }; }, ...options });
  assert.equal(build({ maxEntries: 0 }).metrics().maxEntries, 64);
  assert.equal(build({ maxEntries: 2.5 }).metrics().maxEntries, 64);
  assert.equal(build({ idleMs: -5 }).metrics().idleMs, IDLE_LRU_IDLE_MS);
  assert.equal(build({ idleMs: NaN }).metrics().idleMs, IDLE_LRU_IDLE_MS);
  assert.deepEqual(timers.splice(0), [60_000, 60_000, 60_000, 60_000]);
  build({ sweepMs: -1 }); assert.deepEqual(timers.splice(0), [], 'no interval for a negative sweep period');
  build({ sweepMs: 5_000 }); assert.deepEqual(timers, [5_000]);
});

// The real facade: what it says about itself in each state, what holds it, and the runtime letting it go and taking it back.
const profile = { id: 'fixture', host: 'example.invalid', user: 'tester', port: 22, authMethod: 'key' };
const READY = { status: 'ready', sessionId: 'remote-1', pendingTurns: 0, busy: false };
function facadeFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-idle-facade-'));
  const links = [];
  const createDurableLink = options => {
    const link = { options, closes: 0, gate: null, calls: [] };
    link.start = async () => { const gate = link.gate; await gate?.promise; return { type: 'attached', epoch: 'epoch-1', headSeq: options.getCursor().seq, state: READY }; };
    link.call = (method, args, { opId } = {}) => {
      if (method === 'status') return Promise.resolve({ status: 'ready' });
      const gate = deferred(); link.calls.push({ method, args, opId, gate }); return gate.promise;
    };
    link.close = async () => { link.closes++; };
    links.push(link);
    return link;
  };
  const runtime = createAcpRuntime({ storePath: join(dir, 'sessions.json'), createSession: createDurableSession, getProfile: () => profile,
    buildDurableLaunchSpec: async () => ({ options: {} }), createDurableLink });
  const args = { id: 'facade', profile, workspaceId: 'workspace', dshSessionId: 'native-session', cwd: dir, remotePath: '/remote/repo', agent: 'claude', permission: 'plan' };
  return { dir, links, runtime, args, dispose: () => rmSync(dir, { recursive: true, force: true }) };
}
const reasons = session => session.idleState().reasons;
const bare = { start: async () => ({ type: 'attached', epoch: 'epoch-1', headSeq: 0, state: READY }), call: async () => ({}), close: async () => {} };

test('a durable facade names everything that keeps it: attach, fork, turn, input, a holder, and its own end', async t => {
  const f = facadeFixture(); t.after(f.dispose);
  const session = createDurableSession({ ...f.args, eventStore: f.runtime.store, buildDurableLaunchSpec: async () => ({}), createDurableLink: () => bare });
  assert.deepEqual(reasons(session), ['unattached']);
  // Held by a client stream: the hold counts until released, and a second release changes nothing.
  const release = session.retain(), releaseAgain = session.retain();
  assert.deepEqual(reasons(session), ['unattached', 'held']);
  release(); release(); releaseAgain();
  assert.deepEqual(reasons(session), ['unattached']);
  session.forking = true; session.remoteForkReservation = { operationId: 'fork' };
  assert.deepEqual(reasons(session), ['unattached', 'fork']);
  session.forking = false; session.remoteForkReservation = null;
  session.cancelling = true; session.agentTurn = { id: 'agent-turn' }; session.activeTurn = { id: 'turn' }; session.pendingTurns = 2;
  assert.deepEqual(reasons(session), ['unattached', 'turn']);
  session.cancelling = false; session.agentTurn = null; session.activeTurn = null; session.pendingTurns = 0;
  session.pendingElicitations.set('e1', { event: {} });
  assert.deepEqual(reasons(session), ['unattached', 'input']);
  session.pendingElicitations.clear();
  assert.deepEqual(session.idleState(), { safe: false, reasons: ['unattached'] });
  await session.dispose();
  assert.deepEqual(reasons(session), ['detached', 'unattached']);
});

test('an attached facade with nothing in flight is safe; each kind of in-flight work is named and clears by itself', async t => {
  const f = facadeFixture(); t.after(f.dispose);
  // The journal answers each event with a promise the test settles by hand: the cursor, and the facade, wait for it.
  const store = f.runtime.store, appendEvents = store.appendEvents.bind(store);
  let written;
  store.appendEvents = (id, events) => new Promise(resolve => { appendEvents(id, events).then(() => { written = resolve; }); });
  const session = await f.runtime.create(f.args), link = f.links[0];
  assert.deepEqual(session.idleState(), { safe: true, reasons: [] });
  // A journal write still settling.
  const accepted = link.options.onEvent({ eventVersion: 1, generation: session.generation, seq: 1, ts: 1, type: 'text', text: 'work' });
  assert.deepEqual(reasons(session), ['journal']);
  await until(() => typeof written === 'function'); written(); await accepted;
  assert.deepEqual(reasons(session), []);
  // An operation in flight.
  const stopping = session.stop();
  assert.deepEqual(reasons(session), ['operation']);
  assert.deepEqual(link.calls.map(call => call.method), ['stop']);
  link.calls[0].gate.resolve({});
  await stopping;
  assert.deepEqual(reasons(session), []);
  // A turn, then a permission and an elicitation waiting for the person.
  const TURN = { id: 'turn', requestId: 'r', settled: false, completionReceived: false };
  link.options.onState({ headSeq: 1, state: { status: 'prompting', busy: true, pendingTurns: 1, activeTurn: TURN } });
  assert.deepEqual(reasons(session), ['turn']);
  link.options.onState({ headSeq: 1, state: { status: 'prompting', busy: true, pendingTurns: 1, activeTurn: TURN, pendingPermissions: [{ requestId: 'p' }], pendingElicitations: [{ requestId: 'e', event: {} }] } });
  assert.deepEqual(reasons(session), ['turn', 'input']);
  link.options.onState({ headSeq: 1, state: { status: 'ready', busy: false, pendingTurns: 0, activeTurn: null, pendingPermissions: [], pendingElicitations: [] } });
  assert.deepEqual(session.idleState(), { safe: true, reasons: [] });
  // Interrupted by the Host's shutdown: detached, as a disposed facade is.
  await session.interruptLocalWaits();
  assert.deepEqual(reasons(session), ['detached']);
  await f.runtime.shutdown();
});

test('while the facade is attaching it is not idle; a second start is the same start; a facade that failed to attach is never safe', async t => {
  const f = facadeFixture(); t.after(f.dispose);
  const gate = deferred();
  const session = createDurableSession({ ...f.args, eventStore: f.runtime.store, buildDurableLaunchSpec: async () => ({}), createDurableLink: () => ({ ...bare, start: () => gate.promise }) });
  const starting = session.start();
  await tick();
  assert.deepEqual(reasons(session), ['starting', 'unattached']);
  const again = session.start();
  gate.resolve({ type: 'attached', epoch: 'epoch-1', headSeq: 0, state: READY });
  assert.equal(await starting, session); assert.equal(await again, session);
  assert.deepEqual(session.idleState(), { safe: true, reasons: [] });
  const failing = createDurableSession({ ...f.args, id: 'failing', eventStore: f.runtime.store, buildDurableLaunchSpec: async () => { throw new Error('launcher unavailable'); }, createDurableLink: () => bare });
  await assert.rejects(failing.start(), /launcher unavailable/);
  assert.deepEqual(failing.idleState(), { safe: false, reasons: ['unattached'] });
});

test('the LRU lets a real facade go through the runtime, which records why, and the next access resumes it', async t => {
  const f = facadeFixture(); t.after(f.dispose);
  const session = await f.runtime.create(f.args);
  const lru = createIdleLru({ sessions: () => f.runtime.sessions, detach: (id, reason) => f.runtime.detach(id, reason), sweepMs: 0, idleMs: 0 });
  // An open client stream holds it.
  const release = session.retain();
  await lru.sweep();
  assert.equal(f.runtime.sessions.has('facade'), true); assert.deepEqual(lru.metrics().blocked, { held: 1 });
  release();
  assert.deepEqual((await lru.sweep()).evicted, ['facade']);
  assert.equal(f.runtime.sessions.has('facade'), false);
  assert.equal(f.links[0].closes, 1, 'the link was closed');
  assert.equal(f.runtime.store.get('facade').detachedReason, 'idle-lru');
  assert.equal(f.runtime.store.get('facade').closedAt, undefined, 'the record is not closed');
  assert.equal(lru.metrics().idleEvictions, 1);
  // Wake: the next access resumes it through the runtime's own path, with a fresh link.
  const again = await f.runtime.resume('facade');
  assert.notEqual(again, session); assert.equal(again.alive, true); assert.equal(f.links.length, 2);
  assert.deepEqual(again.idleState(), { safe: true, reasons: [] });
  await f.runtime.shutdown();
});
