// A subscription (acpAttach) that finds the remote owner asleep must not wake it (lib/stream-liveness.js `standby`).
// The stream answers with the same attach frames as any other, then nothing but its heartbeats, and ends without an
// error frame once something else woke the owner, when the response closes or when the Host is disposed. In every
// case it asks nothing of the owner: the fake facade below fails the test on any call that would reach it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { DRAIN_TIMEOUT_MS, HEARTBEAT_INTERVAL_MS, MAX_GLOBAL_PENDING_BYTES, WAKE_POLL_INTERVAL_MS, streamAcpSubscription } from '../lib/stream-liveness.js';

class Clock {
  now = 0;
  nextId = 0;
  timers = new Map();
  unrefs = 0;
  setInterval = (callback, period) => {
    const handle = { id: ++this.nextId, unref: () => this.unrefs++ };
    this.timers.set(handle, { callback, period, at: this.now + period });
    return handle;
  };
  clearInterval = handle => { this.timers.delete(handle); };
  setTimeout = (callback, delay) => {
    const handle = this.setInterval(callback, delay);
    this.timers.get(handle).once = true;
    return handle;
  };
  clearTimeout = this.clearInterval;
  advance(ms) {
    const until = this.now + ms;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.now = due[1].at;
      if (due[1].once) this.timers.delete(due[0]);
      else due[1].at += due[1].period;
      due[1].callback();
    }
    this.now = until;
  }
}
class Response extends EventEmitter {
  frames = [];
  heads = [];
  ends = 0;
  writableEnded = false;
  writeHead(...args) { this.heads.push(args); }
  write(line) {
    assert.ok(!this.writableEnded && !this.destroyed && !this.closed, 'no write after response close');
    this.frames.push(JSON.parse(line));
    return this.onWrite?.(this.frames.at(-1)) ?? true;
  }
  end() { this.ends++; this.writableEnded = true; this.emit('close'); }
  destroy() { this.destroyed = true; this.emit('close'); }
}
const HEADERS = { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' };
const CURSOR = { generation: 'generation', seq: 6 };
const REPLAY = { type: 'replay', reset: false, cursor: CURSOR };
const HEARTBEAT = { type: 'heartbeat' };
/** What the facade of a sleeping owner reports (lib/durable-session.js): `detached`, attached to the helper that
 *  serves the sleeping record, its owner locator saying that it sleeps. */
const SLEEPING = { id: 'generation', status: 'detached', busy: false, pendingTurns: 0, cursor: { generation: 'generation', seq: 7 },
  transportState: 'connected', lastTransportError: null, remoteTaskStatus: 'detached',
  remoteExecution: { id: 'owner-1', epoch: 'sleeping-epoch', protocol: 'dsh-acp-broker/1', taskStatus: 'detached', lastRemoteSeq: 7,
    sleeping: true, sleepingEpoch: 'sleeping-epoch', sleepHeadSeq: 7, sleptAt: 1_700_000_000_000 }, resumable: true };

/** One Host, or a part of one: streams opened on the same clock and `activeStreams` share the bound over every stream. */
function host() {
  return { clock: new Clock(), activeStreams: new Set() };
}
function wiring(session, shared, stream = {}) {
  const req = new EventEmitter(), res = new Response(), state = { allowed: true, disposed: false, checks: 0, policyError: false };
  const params = { session, req, res, cursor: CURSOR, activeStreams: shared.activeStreams,
    permitted: () => { state.checks++; if (state.policyError) throw new Error('policy unavailable'); return state.allowed; },
    isDisposed: () => state.disposed,
    setInterval: shared.clock.setInterval, clearInterval: shared.clock.clearInterval, setTimeout: shared.clock.setTimeout, clearTimeout: shared.clock.clearTimeout };
  return { req, res, state, params, start: extra => streamAcpSubscription({ ...params, ...stream, ...extra }) };
}
/** The facade of a sleeping owner. Every member that would reach the owner records the call and fails the test. */
function sleepingFixture({ shared, duringSubscribeState, stream } = {}) {
  shared = shared || host();
  const reached = [], held = { retains: 0, releases: 0 }, states = new Set(), awake = { value: false, throws: false, checks: 0 };
  let snapshot = SLEEPING;
  const forbidden = name => (...args) => { reached.push(name); assert.fail(`a standby must not ${name} the sleeping owner`); };
  const session = {
    generation: 'generation',
    eventsSince: forbidden('read events of'), subscribe: forbidden('subscribe to events of'), status: forbidden('query'),
    resume: forbidden('resume'), start: forbidden('start'), wake: forbidden('wake'), prompt: forbidden('prompt'),
    call: forbidden('call'), hibernate: forbidden('hibernate'), cancel: forbidden('cancel'), close: forbidden('close'),
    emit: forbidden('emit to the journal of'),
    subscribeState(observer, opts) {
      assert.deepEqual(opts, { replay: false });
      states.add(observer);
      duringSubscribeState?.({ res, states });
      return () => states.delete(observer);
    },
    state: () => snapshot,
    retain() { held.retains++; return () => { held.releases++; }; },
  };
  const w = wiring(session, shared, stream), { res } = w;
  return { ...w, ...shared, shared, held, states, awake, reached, session,
    get snapshot() { return snapshot; }, set snapshot(value) { snapshot = value; },
    // `awake` answers as the Host would be asked: false while the facade it holds still sleeps.
    start: extra => w.start({ standby: { awake: () => { awake.checks++; if (awake.throws) throw new Error('runtime unavailable'); return awake.value; } }, ...extra }),
    // What the facade does on a change of state (lib/durable-session.js notifyActivity).
    notify: value => { for (const observer of [...states]) observer(value ?? snapshot); },
  };
}
/** An ordinary facade for contrast: a journal of one event after the cursor, nothing sleeping about it. */
function awakeFixture({ shared, stream } = {}) {
  shared = shared || host();
  const subscribers = new Set(), reached = [], held = { retains: 0, releases: 0 };
  const session = {
    generation: 'generation',
    eventsSince: () => ({ reset: false }),
    subscribe(fn, opts) {
      assert.deepEqual(opts, { cursor: CURSOR, replay: true });
      fn({ type: 'update', seq: 7, text: 'awake' });
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    retain() { held.retains++; return () => { held.releases++; }; },
    resume: () => { reached.push('resume'); }, wake: () => { reached.push('wake'); },
  };
  const w = wiring(session, shared, stream);
  return { ...w, ...shared, shared, subscribers, reached, held };
}
function clean(f) {
  assert.equal(f.clock.timers.size, 0, 'no timer survives');
  assert.equal(f.activeStreams.size, 0, 'the Host no longer holds the stream');
  assert.equal(f.res.listenerCount('close'), 0); assert.equal(f.res.listenerCount('error'), 0);
  assert.equal(f.res.listenerCount('drain'), 0); assert.equal(f.req.listenerCount('aborted'), 0);
  assert.equal(f.held.retains, 1, 'the facade was held for the stream');
  assert.equal(f.held.releases, 1, 'and released once, with the stream');
}
const sleepingClean = f => {
  clean(f);
  assert.equal(f.states.size, 0, 'the state observer is let go');
  assert.deepEqual(f.reached, [], 'nothing that reaches the owner was called');
};
const noErrorFrame = f => assert.equal(f.res.frames.some(frame => frame.type === 'error'), false, 'a standby writes no error frame');
const heartbeats = f => f.res.frames.filter(frame => frame.type === 'heartbeat').length;

test('a standby answers with the same attach frames — replay, then the sleeping facade\'s snapshot — and holds the facade without asking anything of the owner', async () => {
  const f = sleepingFixture();
  const close = await f.start();
  assert.deepEqual(f.res.heads, [[200, HEADERS]]);
  assert.deepEqual(f.res.frames, [REPLAY, { type: 'snapshot', state: SLEEPING }]);
  assert.equal(f.res.frames[1].state.remoteExecution.sleeping, true); assert.equal(f.res.frames[1].state.status, 'detached');
  assert.equal(f.res.ends, 0, 'the response stays open');
  assert.equal(f.states.size, 1, 'the facade\'s state is observed from the start');
  assert.equal(f.activeStreams.size, 1); assert.equal(f.held.retains, 1);
  assert.equal(f.awake.checks, 0, 'whether the owner was woken is asked once a second, not before the first second');
  assert.deepEqual(f.reached, []);
  close(); sleepingClean(f);
  // Reset is cursor metadata read from the facade, never a journal query: a cursor of another generation says so.
  const other = sleepingFixture();
  const otherCursor = { generation: 'another-generation', seq: 6 };
  const closeOther = await other.start({ cursor: otherCursor });
  assert.deepEqual(other.res.frames, [{ type: 'replay', reset: true, cursor: otherCursor }, { type: 'snapshot', state: SLEEPING }]);
  closeOther(); sleepingClean(other);
});

test('while the owner sleeps nothing but heartbeats follow, one every 15 seconds, and whether it was woken is asked once a second', async () => {
  const f = sleepingFixture();
  const close = await f.start();
  f.clock.advance(HEARTBEAT_INTERVAL_MS - 1); assert.equal(f.res.frames.length, 2);
  assert.equal(f.awake.checks, HEARTBEAT_INTERVAL_MS / WAKE_POLL_INTERVAL_MS - 1, 'asked once a second, sending nothing');
  f.clock.advance(1); assert.deepEqual(f.res.frames.slice(2), [HEARTBEAT]);
  assert.equal(f.awake.checks, 16, 'the heartbeat asks too, in the same second');
  f.clock.advance(3 * HEARTBEAT_INTERVAL_MS); assert.deepEqual(f.res.frames.slice(2), Array(4).fill(HEARTBEAT));
  assert.ok(f.awake.checks >= 60 && f.awake.checks <= 64, 'about once a second over a minute: ' + f.awake.checks);
  assert.equal(f.state.checks, 5, 'policy is rechecked as on every heartbeat, after the check that sent the first snapshot');
  assert.equal(f.res.ends, 0); assert.equal(f.clock.unrefs, 2, 'one heartbeat timer and one wake poll'); assert.equal(f.res.listenerCount('drain'), 0);
  close(); sleepingClean(f);
});

test('woken by something else: the stream ends within a second, without an error frame, and holds nothing afterwards', async () => {
  const f = sleepingFixture();
  const close = await f.start();
  f.clock.advance(HEARTBEAT_INTERVAL_MS);
  f.awake.value = true;
  f.clock.advance(WAKE_POLL_INTERVAL_MS - 1); assert.equal(f.res.ends, 0, 'the page is told at the next poll');
  f.clock.advance(1);
  assert.equal(f.res.ends, 1); assert.deepEqual(f.res.frames.slice(2), [HEARTBEAT], 'the heartbeat that found the owner awake is not sent');
  noErrorFrame(f); sleepingClean(f);
  const count = f.res.frames.length;
  f.clock.advance(10 * HEARTBEAT_INTERVAL_MS); f.notify();
  assert.equal(f.res.frames.length, count); assert.equal(f.awake.checks, 17, 'nothing is asked once the stream has ended');
  close(); assert.equal(f.res.ends, 1);
});

test('an owner woken before the first poll is still answered with the attach frames; the stream then ends the same way', async () => {
  const f = sleepingFixture();
  f.awake.value = true;
  await f.start();
  assert.deepEqual(f.res.frames, [REPLAY, { type: 'snapshot', state: SLEEPING }]); assert.equal(f.res.ends, 0);
  f.clock.advance(WAKE_POLL_INTERVAL_MS);
  assert.equal(f.res.ends, 1); assert.equal(heartbeats(f), 0); noErrorFrame(f); sleepingClean(f);
});

test('a check that cannot answer is not a wake: the stream stands on until one answers', async () => {
  const f = sleepingFixture();
  await f.start();
  f.awake.throws = true;
  f.clock.advance(HEARTBEAT_INTERVAL_MS);
  assert.deepEqual(f.res.frames.slice(2), [HEARTBEAT]); assert.equal(f.res.ends, 0);
  f.awake.throws = false;
  f.clock.advance(HEARTBEAT_INTERVAL_MS); assert.equal(heartbeats(f), 2); assert.equal(f.res.ends, 0);
  f.awake.value = true;
  f.clock.advance(HEARTBEAT_INTERVAL_MS); assert.equal(f.res.ends, 1); assert.equal(heartbeats(f), 2);
  noErrorFrame(f); sleepingClean(f);
});

for (const reason of ['response close', 'response error', 'request abort', 'Host dispose']) {
  test(`${reason} ends a standby: nothing more is written, no timer, observer or listener survives`, async () => {
    const f = sleepingFixture();
    await f.start();
    if (reason === 'response close') { f.res.closed = true; f.res.emit('close'); }
    if (reason === 'response error') f.res.emit('error', new Error('socket error'));
    if (reason === 'request abort') { f.req.aborted = true; f.req.emit('aborted'); }
    if (reason === 'Host dispose') { f.state.disposed = true; for (const close of [...f.activeStreams]) close(); }
    sleepingClean(f); noErrorFrame(f);
    const count = f.res.frames.length;
    f.clock.advance(60_000); f.notify();
    assert.equal(f.res.frames.length, count); assert.equal(f.awake.checks, 0);
  });
}

test('a Host disposed without its callback is noticed at the next heartbeat: the standby ends without an error frame', async () => {
  const f = sleepingFixture();
  await f.start();
  f.state.disposed = true;
  f.clock.advance(HEARTBEAT_INTERVAL_MS);
  assert.equal(f.res.frames.length, 2, 'no heartbeat after disposal'); assert.equal(f.res.ends, 1);
  noErrorFrame(f); sleepingClean(f);
});

for (const reason of ['preclosed', 'preaborted', 'disposed']) {
  test(`${reason} before admission: a standby writes nothing, observes nothing and schedules nothing`, async () => {
    const f = sleepingFixture();
    if (reason === 'preclosed') f.res.closed = true;
    if (reason === 'preaborted') f.req.aborted = true;
    if (reason === 'disposed') f.state.disposed = true;
    await f.start();
    assert.equal(f.res.heads.length, 0); assert.equal(f.res.frames.length, 0);
    assert.equal(f.res.ends, reason === 'preclosed' ? 0 : 1, 'an open response is ended, a closed one is left alone');
    sleepingClean(f);
  });
}

for (const reason of ['revoked', 'policy failure']) {
  test(`${reason} while standing by is answered as for any stream: one denial, then the end`, async () => {
    const f = sleepingFixture();
    await f.start();
    if (reason === 'revoked') f.state.allowed = false; else f.state.policyError = true;
    f.clock.advance(HEARTBEAT_INTERVAL_MS);
    assert.deepEqual(f.res.frames.slice(2), [{ type: 'error', code: 'remote_access_denied', message: 'Access to this remote Session was revoked' }]);
    assert.equal(heartbeats(f), 0); assert.equal(f.res.ends, 1); sleepingClean(f);
  });
}

test('a change of the sleeping facade\'s state is forwarded as a snapshot, as on any stream', async () => {
  const f = sleepingFixture();
  const close = await f.start();
  f.snapshot = { ...SLEEPING, transportState: 'reconnecting', lastTransportError: 'link reset' };
  f.notify();
  assert.deepEqual(f.res.frames.slice(2), [{ type: 'snapshot', state: f.snapshot }]); assert.equal(f.res.ends, 0);
  f.notify({ ...SLEEPING, transportState: 'connected' });
  assert.equal(f.res.frames.length, 4); assert.equal(f.res.frames.at(-1).state.transportState, 'connected');
  close(); sleepingClean(f);
});

test('a response closed while the state observer is being attached leaves that observer behind with the rest', async () => {
  const f = sleepingFixture({ duringSubscribeState: ({ res }) => { res.closed = true; res.emit('close'); } });
  await f.start();
  assert.equal(f.states.size, 0); assert.equal(f.res.frames.some(frame => frame.type === 'snapshot'), false);
  sleepingClean(f);
});

test('backpressure on a standby heartbeat waits for drain as on any stream, without duplicating the accepted frame', async () => {
  const f = sleepingFixture();
  f.res.onWrite = frame => frame.type !== 'heartbeat';
  const close = await f.start();
  f.clock.advance(HEARTBEAT_INTERVAL_MS);
  // The frame was accepted by Node, not dropped: it is never written a second time.
  assert.deepEqual(f.res.frames.slice(2), [HEARTBEAT]); assert.equal(f.res.ends, 0);
  assert.equal(f.activeStreams.size, 1); assert.equal(f.res.listenerCount('drain'), 1); assert.equal(f.clock.timers.size, 3, 'heartbeat, wake poll and drain deadline');
  f.res.onWrite = () => true; f.res.emit('drain');
  assert.equal(f.res.frames.length, 3); assert.equal(f.res.listenerCount('drain'), 0); assert.equal(f.clock.timers.size, 2, 'the heartbeat and the wake poll remain');
  f.clock.advance(HEARTBEAT_INTERVAL_MS);
  assert.deepEqual(f.res.frames.slice(2), [HEARTBEAT, HEARTBEAT]); assert.equal(f.res.ends, 0);
  close(); sleepingClean(f);
});

test('a standby reader that never drains is detached by the same deadline, without an error frame', async () => {
  const f = sleepingFixture();
  f.res.onWrite = frame => frame.type !== 'heartbeat';
  await f.start();
  assert.ok(DRAIN_TIMEOUT_MS < HEARTBEAT_INTERVAL_MS, 'the deadline falls before a second heartbeat could queue');
  f.clock.advance(HEARTBEAT_INTERVAL_MS + DRAIN_TIMEOUT_MS - 1); assert.notEqual(f.res.destroyed, true);
  f.clock.advance(1);
  assert.equal(f.res.destroyed, true); assert.equal(f.res.ends, 0); noErrorFrame(f); sleepingClean(f);
});

test('a write that throws ends the standby and detaches everything', async () => {
  const f = sleepingFixture();
  f.res.onWrite = frame => { if (frame.type === 'heartbeat') throw new Error('broken pipe'); };
  await f.start();
  f.clock.advance(HEARTBEAT_INTERVAL_MS);
  assert.equal(f.res.ends, 1); assert.equal(f.res.frames.length, 3); noErrorFrame(f); sleepingClean(f);
});

test('a standby is neither judged by nor counted toward the bound over every stream', async () => {
  // One Host: a standby for which Node has accepted more than the whole bound, beside an ordinary stream with a
  // budget of a few bytes. The ordinary stream is written in full: the standby's bytes are not counted.
  const shared = host();
  const sleeper = sleepingFixture({ shared }), live = awakeFixture({ shared, stream: { maxGlobalPendingBytes: 4096 } });
  const closeSleeper = await sleeper.start();
  sleeper.res.writableLength = MAX_GLOBAL_PENDING_BYTES;
  assert.ok([...shared.activeStreams].every(close => close.pendingBytes === undefined), 'a standby reports no pending bytes');
  const closeLive = await live.start();
  assert.notEqual(live.res.destroyed, true); assert.equal(live.res.frames.length, 2);
  // And it is not judged either: with a budget of nothing an ordinary stream is detached at its first frame, a
  // standby writes its attach frames and its heartbeats.
  const other = host();
  const nothing = awakeFixture({ shared: other, stream: { maxGlobalPendingBytes: 0 } }), sleeper2 = sleepingFixture({ shared: other, stream: { maxGlobalPendingBytes: 0 } });
  await nothing.start();
  assert.equal(nothing.res.destroyed, true); assert.equal(nothing.res.frames.length, 0);
  const closeSleeper2 = await sleeper2.start();
  sleeper2.clock.advance(HEARTBEAT_INTERVAL_MS);
  assert.notEqual(sleeper2.res.destroyed, true); assert.equal(heartbeats(sleeper2), 1);
  assert.equal(other.clock.timers.size, 2, 'only the heartbeat and wake poll of the standby remain; the detached ordinary stream left nothing');
  closeSleeper(); closeLive(); closeSleeper2();
  sleepingClean(sleeper); clean(live); sleepingClean(sleeper2);
  clean(nothing);
});

test('a prompt never stands by: with a prompt the stream subscribes, runs it and ends as before, whatever standby says', async () => {
  const f = awakeFixture(); let prompts = 0;
  await f.start({ prompt: () => { prompts++; }, standby: { awake: () => true } });
  assert.equal(prompts, 1); assert.equal(f.subscribers.size, 0); assert.equal(f.res.ends, 1);
  assert.deepEqual(f.res.frames.map(frame => frame.type), ['replay', 'update']);
  clean(f);
});

test('standby without a function to ask is no standby: the stream is an ordinary one', async () => {
  const f = awakeFixture();
  const close = await f.start({ standby: { awake: 'yes' } });
  assert.equal(f.subscribers.size, 1); assert.equal(f.res.ends, 0);
  f.clock.advance(HEARTBEAT_INTERVAL_MS); assert.equal(heartbeats(f), 1);
  close(); clean(f);
});
