import test from 'node:test';
import assert from 'node:assert/strict';
import { format } from 'node:util';
import { createScheduler, SCHEDULER_DEFAULTS, SCHEDULER_LANES } from '../lib/scheduler.js';

const profile = (host, extra = {}) => ({ id: 'p-' + host, name: host, host, user: 'fixture', authMethod: 'key', ...extra });
const settle = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, what, ms = 2000) { for (const end = performance.now() + ms; !predicate(); ) { if (performance.now() > end) assert.fail(what); await settle(2); } }
const code = expected => error => { assert.equal(error.code, expected); return true; };
// A scheduler on a clock the test moves, with the lanes it names made small enough to fill.
function fixture(t, limits, logger) {
  let time = 1_000_000;
  const scheduler = createScheduler({ limits, now: () => time, logger });
  t.after(() => scheduler.shutdown());
  return { scheduler, advance: ms => { time += ms; }, now: () => time };
}
const laneLimits = (name, values) => ({ lanes: { [name]: values } });

test('the lanes, their limits and the budgets are what the design names', () => {
  assert.deepEqual(SCHEDULER_LANES, ['control', 'attach', 'reconnect', 'rpc', 'bulk', 'connect']);
  // Connections made without the reuse master are bounded per host, so a slow master cannot turn a queue into a storm.
  assert.deepEqual(SCHEDULER_DEFAULTS.lanes.connect, { host: 2, global: 8, maxHoldMs: 30000, queue: 256 });
  assert.deepEqual(SCHEDULER_DEFAULTS.lanes.rpc, { host: 8, global: 32, queue: 512 });
  assert.deepEqual(SCHEDULER_DEFAULTS.lanes.control, { host: 4, global: 16, maxHoldMs: 30000, queue: 256 });
  assert.deepEqual(SCHEDULER_DEFAULTS.bytes, { host: 64 << 20, global: 128 << 20 });
  assert.deepEqual(SCHEDULER_DEFAULTS.breaker, { failures: 5, windowMs: 30000, coolDownMs: 10000, maxCoolDownMs: 120000 });
  assert.equal(SCHEDULER_DEFAULTS.queueTimeoutMs, 30000);
  assert.equal(SCHEDULER_DEFAULTS.now, Date.now);
});

test('a lane admits as many as the host and the whole allow, and no more; the rest wait for a release', async t => {
  const { scheduler } = fixture(t, { lanes: { rpc: { host: 2, global: 3 } } });
  const a = await Promise.all([scheduler.acquire(profile('A'), 'rpc'), scheduler.acquire(profile('A'), 'rpc')]);
  const b = await scheduler.acquire('B', 'rpc');
  assert.deepEqual(a.map(permit => permit.queuedMs), [0, 0]);
  assert.equal(a[0].host, a[1].host, 'one connection is one host, whatever profile object names it');
  const waiting = [scheduler.acquire(profile('A'), 'rpc'), scheduler.acquire('B', 'rpc'), scheduler.acquire('C', 'rpc')];
  let metrics = scheduler.metrics();
  assert.equal(metrics.lanes.rpc.inflight, 3); assert.equal(metrics.lanes.rpc.queued, 3); assert.equal(metrics.lanes.rpc.admitted, 3);
  assert.equal(Object.keys(metrics.hosts).length, 3);
  // The first host is full, so the place set free goes to the second host's waiter.
  b.release();
  const third = await waiting[1]; assert.equal(third.host, 'B');
  assert.equal(scheduler.metrics().lanes.rpc.queued, 2);
  a[0].release(); a[1].release();
  const rest = await Promise.all([waiting[0], waiting[2]]);
  assert.deepEqual(rest.map(permit => permit.host), [a[0].host, 'C']);
  assert.equal(scheduler.metrics().lanes.rpc.queued, 0);
  [...rest, third].forEach(permit => permit.release());
  assert.equal(scheduler.metrics().lanes.rpc.inflight, 0);
  assert.equal(scheduler.metrics().lanes.rpc.queueMs.count, 6, 'every admission is sampled once');
});

test('within a lane the foreground goes first, then the default, then the background, whatever order they came in', async t => {
  const { scheduler } = fixture(t, laneLimits('rpc', { host: 1, global: 1 }));
  const held = await scheduler.acquire('A', 'rpc');
  const order = [];
  const queued = [['background', 'bg'], [undefined, 'default'], ['foreground', 'fg'], [2, 'bg2'], [0, 'fg2']].map(([priority, name]) => scheduler.acquire('A', 'rpc', { priority }).then(permit => { order.push(name); permit.release(); }));
  held.release(); await Promise.all(queued);
  assert.deepEqual(order, ['fg', 'fg2', 'default', 'bg', 'bg2']);
});

test('hosts take turns within a lane, and each host keeps its own order', async t => {
  const { scheduler } = fixture(t, laneLimits('attach', { host: 1, global: 1 }));
  const held = await scheduler.acquire('A', 'attach');
  const order = [];
  const queued = [['A', 'a1'], ['A', 'a2'], ['B', 'b1'], ['B', 'b2'], ['C', 'c1']].map(([host, name]) => scheduler.acquire(host, 'attach').then(permit => { order.push(name); permit.release(); }));
  held.release(); await Promise.all(queued);
  assert.deepEqual(order, ['a1', 'b1', 'c1', 'a2', 'b2']);
});

test('a lane refuses what its queue cannot hold, and nobody waits longer than the queue timeout', async t => {
  const { scheduler } = fixture(t, { ...laneLimits('rpc', { host: 1, global: 1, queue: 2 }), queueTimeoutMs: 30 });
  const held = await scheduler.acquire('A', 'rpc');
  const queued = [scheduler.acquire('A', 'rpc'), scheduler.acquire('B', 'rpc')];
  await assert.rejects(scheduler.acquire('A', 'rpc'), code('ssh_queue_full'));
  const began = performance.now();
  await Promise.all(queued.map(promise => assert.rejects(promise, error => error.code === 'ssh_queue_timeout' && /30 ms/.test(error.message))));
  assert.ok(performance.now() - began >= 25, 'the whole timeout was waited');
  const metrics = scheduler.metrics();
  assert.equal(metrics.lanes.rpc.rejected, 3); assert.equal(metrics.lanes.rpc.queued, 0, 'a timed-out waiter leaves the queue');
  held.release(); assert.equal(metrics.lanes.rpc.inflight, 1);
  // A waiter cancelled while it waits leaves as well, and is never admitted.
  const second = await scheduler.acquire('A', 'rpc'), abort = new AbortController();
  const cancelled = scheduler.acquire('A', 'rpc', { signal: abort.signal });
  assert.equal(scheduler.metrics().lanes.rpc.queued, 1);
  abort.abort(); await assert.rejects(cancelled, code('ssh_cancelled'));
  assert.equal(scheduler.metrics().lanes.rpc.queued, 0); assert.equal(scheduler.metrics().lanes.rpc.rejected, 4);
  second.release();
});

test('an unknown lane, a missing profile and a signal already aborted are refused at once', async t => {
  const { scheduler } = fixture(t);
  await assert.rejects(scheduler.acquire('A', 'tty'), code('invalid_lane'));
  await assert.rejects(scheduler.acquire(null, 'rpc'), code('invalid_profile'));
  await assert.rejects(scheduler.acquire(7, 'rpc'), code('invalid_profile'));
  const done = new AbortController(); done.abort('bye');
  await assert.rejects(scheduler.acquire('A', 'rpc', { signal: done.signal }), code('ssh_cancelled'));
  const metrics = scheduler.metrics();
  assert.deepEqual(metrics.lanes.rpc, { admitted: 0, rejected: 0, inflight: 0, queued: 0, queueMs: { count: 0, p50: 0, p95: 0, max: 0 } });
  assert.equal(scheduler.state('nobody'), 'closed');
});

test('a permit held past its lane\'s longest hold is given up by itself, and the holder\'s later release is nothing', async t => {
  const { scheduler } = fixture(t, { ...laneLimits('control', { host: 1, global: 1, maxHoldMs: 25 }), queueTimeoutMs: 500 });
  const permit = await scheduler.acquire('A', 'control');
  const next = scheduler.acquire('A', 'control');
  await until(() => scheduler.metrics().lanes.control.queued === 0, 'the waiting operation was admitted after the hold ran out');
  const successor = await next;
  assert.equal(scheduler.metrics().lanes.control.inflight, 1);
  permit.release(); permit.release();
  assert.equal(scheduler.metrics().lanes.control.inflight, 1, 'a released permit is not released twice');
  successor.release();
  assert.equal(scheduler.metrics().lanes.control.inflight, 0);
  // A lane without a limit takes one from the caller.
  const brief = await scheduler.acquire('A', 'rpc', { maxHoldMs: 15 });
  await until(() => scheduler.metrics().lanes.rpc.inflight === 0, 'the rpc permit was given up');
  brief.release();
});

test('bulk reserves its bytes against the host and the whole: only a new transfer waits, one already running is never cut off', async t => {
  const { scheduler, advance } = fixture(t, { bytes: { host: 100, global: 150 }, ...laneLimits('bulk', { host: 4, global: 4, queue: 8 }) });
  const first = await scheduler.acquire('A', 'bulk', { bytes: 60 });
  const second = scheduler.acquire('A', 'bulk', { bytes: 50 });
  const small = await scheduler.acquire('A', 'bulk', { bytes: 30 });
  advance(5);
  let metrics = scheduler.metrics();
  assert.deepEqual(metrics.bytes, { inflight: 90, peak: 90, reserved: 90 });
  assert.equal(metrics.lanes.bulk.queued, 1, 'the larger transfer does not fit beside the small one');
  first.setBytes(1000); first.setBytes(1000);
  assert.deepEqual(scheduler.metrics().bytes, { inflight: 1030, peak: 1030, reserved: 90 }, 'a transfer that grew past the budget goes on');
  assert.equal(scheduler.metrics().lanes.bulk.inflight, 2);
  small.release(); first.release();
  const larger = await second; assert.equal(larger.queuedMs > 0, true);
  assert.equal(scheduler.metrics().bytes.inflight, 50);
  larger.release();
  const other = await scheduler.acquire('B', 'bulk', { bytes: 100 });
  const over = scheduler.acquire('C', 'bulk', { bytes: 60 });
  advance(5);
  assert.equal(scheduler.metrics().lanes.bulk.queued, 1, 'the whole\'s budget is spent');
  other.release(); (await over).release();
  await assert.rejects(scheduler.acquire('A', 'bulk', { bytes: 101 }), code('ssh_queue_full'));
  await assert.rejects(scheduler.acquire('A', 'bulk', { bytes: 151 }), code('ssh_queue_full'));
  assert.equal(scheduler.metrics().lanes.bulk.rejected, 2);
  metrics = scheduler.metrics();
  assert.deepEqual(metrics.bytes, { inflight: 0, peak: 1030, reserved: 60 + 30 + 50 + 100 + 60 });
  // Nothing is reserved for the other lanes, however many bytes a caller names.
  const rpc = await scheduler.acquire('A', 'rpc', { bytes: 5000 });
  assert.equal(scheduler.metrics().bytes.inflight, 0);
  rpc.setBytes(50); assert.equal(scheduler.metrics().bytes.inflight, 0, 'a permit outside bulk reserves nothing');
  rpc.release();
});

test('five connection failures in the window open the host\'s circuit: rpc, bulk and background work fail fast, the rest wait', async t => {
  const warnings = [], { scheduler } = fixture(t, { breaker: { failures: 5, windowMs: 30000, coolDownMs: 1000 } }, { warn: (...args) => warnings.push(format(...args)), info() {} });
  const key = 'down.invalid';
  assert.equal(scheduler.failure(key, 'ssh_command_failed'), false, 'only a connection-phase failure is recorded');
  assert.equal(scheduler.failure(key, 'ssh_output_too_large'), false);
  assert.equal(scheduler.metrics().hosts[key], undefined, 'nothing was recorded for the host');
  for (const codeToRecord of ['ssh_timeout', 'ssh_connection_failed', 'ssh_authentication_failed']) assert.equal(scheduler.failure(key, codeToRecord), true);
  assert.equal(scheduler.state(key), 'closed'); assert.equal(scheduler.metrics().hosts[key].failures, 3);
  scheduler.failure(key, 'ssh_connection_failed');
  assert.equal(scheduler.state(key), 'closed', 'four do not open it');
  const admitted = await scheduler.acquire(key, 'rpc'); admitted.release();
  scheduler.success(key); assert.equal(scheduler.metrics().hosts[key].failures, 0, 'a connection established starts the count again');
  for (let n = 0; n < 4; n++) scheduler.failure(key, 'ssh_connection_failed');
  assert.equal(scheduler.state(key), 'closed');
  scheduler.failure(key, 'ssh_connection_failed');
  assert.equal(scheduler.state(key), 'open'); assert.equal(scheduler.metrics().hosts[key].breaker, 'open');
  assert.ok(scheduler.metrics().hosts[key].coolDownMs > 900);
  assert.equal(warnings.length, 1); assert.match(warnings[0], /circuit open for down\.invalid after 5 connection failures/);
  await assert.rejects(scheduler.acquire(key, 'rpc'), code('remote_host_circuit_open'));
  await assert.rejects(scheduler.acquire(key, 'bulk', { bytes: 10 }), code('remote_host_circuit_open'));
  await assert.rejects(scheduler.acquire(key, 'attach', { priority: 'background' }), code('remote_host_circuit_open'));
  assert.equal(scheduler.metrics().lanes.rpc.rejected, 1);
  const waiting = [scheduler.acquire(key, 'control'), scheduler.acquire(key, 'attach'), scheduler.acquire(key, 'reconnect'), scheduler.acquire(key, 'rpc', { waitOnBreaker: true })];
  await settle(5);
  assert.equal(scheduler.metrics().lanes.control.queued + scheduler.metrics().lanes.attach.queued + scheduler.metrics().lanes.reconnect.queued + scheduler.metrics().lanes.rpc.queued, 4, 'control, attach and reconnect wait for the host');
  scheduler.success(key);
  assert.equal(scheduler.state(key), 'closed');
  (await Promise.all(waiting)).forEach(permit => permit.release());
  assert.equal(scheduler.metrics().lanes.control.inflight + scheduler.metrics().lanes.attach.inflight + scheduler.metrics().lanes.reconnect.inflight + scheduler.metrics().lanes.rpc.inflight, 0);
  // Work queued behind a full lane is told at once when the circuit opens meanwhile; one that asked to wait keeps its place.
  const { scheduler: second, advance: advanceSecond } = fixture(t, { ...laneLimits('rpc', { host: 1, global: 1 }), breaker: { failures: 2, windowMs: 30000, coolDownMs: 40 } });
  const held = await second.acquire('other', 'rpc');
  const behind = second.acquire('other', 'rpc'), patient = second.acquire('other', 'rpc', { waitOnBreaker: true });
  second.failure('other', 'ssh_timeout'); second.failure('other', 'ssh_timeout');
  assert.equal(second.state('other'), 'open');
  await assert.rejects(behind, code('remote_host_circuit_open'));
  await settle(5); assert.equal(second.metrics().lanes.rpc.queued, 1);
  held.release();
  assert.equal(second.metrics().lanes.rpc.inflight, 0, 'the open circuit holds the patient waiter back');
  advanceSecond(100);
  await until(() => second.metrics().lanes.rpc.inflight === 1, 'the patient waiter was let through once the circuit allowed a probe');
  (await patient).release(); second.shutdown();
});

test('after the cool-down one probe is let through: a success closes the circuit and lets the rest start', async t => {
  const { scheduler, advance } = fixture(t, { breaker: { failures: 2, windowMs: 30000, coolDownMs: 40, maxCoolDownMs: 160 } });
  scheduler.failure('A', 'ssh_connection_failed'); scheduler.failure('A', 'ssh_authentication_failed');
  assert.equal(scheduler.state('A'), 'open');
  const waiting = [scheduler.acquire('A', 'control'), scheduler.acquire('A', 'attach'), scheduler.acquire('A', 'reconnect')];
  await settle(5);
  assert.equal(scheduler.metrics().lanes.control.queued, 1);
  advance(100);
  await until(() => scheduler.state('A') === 'half-open', 'the cool-down passed');
  const probe = await waiting[0];
  assert.equal(probe.probe, true, 'the first waiter is the probe');
  await settle(5);
  assert.equal(scheduler.metrics().lanes.attach.queued, 1, 'nobody else is let through while the probe is out');
  assert.equal(scheduler.state('A'), 'half-open');
  scheduler.success('A');
  assert.equal(scheduler.state('A'), 'closed');
  const rest = await Promise.all(waiting.slice(1));
  assert.deepEqual(rest.map(permit => permit.probe), [false, false]);
  assert.equal(scheduler.metrics().hosts.A.breaker, 'closed'); assert.equal(scheduler.metrics().hosts.A.coolDownMs, 0);
  [probe, ...rest].forEach(permit => permit.release());
});

test('a probe that fails opens the circuit again for twice as long; a probe that ends without a result lets the next one try', async t => {
  const { scheduler, advance } = fixture(t, { breaker: { failures: 1, windowMs: 30000, coolDownMs: 30, maxCoolDownMs: 100 } });
  scheduler.failure('A', 'ssh_connection_failed');
  assert.equal(scheduler.state('A'), 'open');
  const control = scheduler.acquire('A', 'control'), attach = scheduler.acquire('A', 'attach', { priority: 'foreground' }), reconnect = scheduler.acquire('A', 'reconnect');
  // A foreground attach ranks before a reconnect, and both before a background attach that asked to wait.
  const background = scheduler.acquire('A', 'attach', { priority: 'background', waitOnBreaker: true });
  advance(100);
  await until(() => scheduler.metrics().lanes.attach.inflight === 1, 'the probe was let through');
  const first = await attach; assert.equal(first.probe, true, 'the foreground attach goes before the reconnect');
  await settle(5); assert.equal(scheduler.metrics().lanes.reconnect.inflight, 0);
  scheduler.failure('A', 'ssh_timeout'); first.release();
  assert.equal(scheduler.state('A'), 'open');
  const coolDown = scheduler.metrics().hosts.A.coolDownMs;
  assert.ok(coolDown > 20 && coolDown <= 60, 'the second opening waits longer: ' + coolDown);
  advance(100);
  await until(() => scheduler.state('A') === 'half-open', 'the longer cool-down passed');
  assert.equal(scheduler.metrics().lanes.attach.inflight, 0);
  const probe = await control; assert.equal(probe.probe, true, 'after a failure the control operation probes next');
  scheduler.failure('A', 'ssh_connection_failed'); probe.release();
  assert.ok(scheduler.metrics().hosts.A.coolDownMs <= 100, 'never longer than the longest cool-down');
  advance(100);
  await until(() => scheduler.state('A') === 'half-open', 'the third cool-down passed');
  const turn = await reconnect; assert.equal(turn.probe, true, 'the reconnect ranks before the background attach');
  turn.release();
  const last = await background; assert.equal(last.probe, true, 'a probe that ended without a result frees the next one');
  assert.equal(scheduler.state('A'), 'half-open');
  scheduler.success('A'); last.release();
  assert.equal(scheduler.state('A'), 'closed');
});

test('shutdown refuses every waiter and every later request; what had started releases as before', async t => {
  const { scheduler } = fixture(t, laneLimits('rpc', { host: 1, global: 1 }));
  const held = await scheduler.acquire('A', 'rpc');
  const queued = [scheduler.acquire('A', 'rpc'), scheduler.acquire('B', 'rpc')];
  scheduler.shutdown(); scheduler.shutdown();
  await Promise.all(queued.map(promise => assert.rejects(promise, error => error.code === 'ssh_cancelled' && /shut down/.test(error.message))));
  await assert.rejects(scheduler.acquire('A', 'rpc'), code('ssh_cancelled'));
  held.release();
  const metrics = scheduler.metrics();
  assert.deepEqual(metrics.lanes.rpc, { admitted: 1, rejected: 2, inflight: 0, queued: 0, queueMs: { count: 1, p50: 0, p95: 0, max: 0 } });
});

test('metrics report what happened: counts, waits, and the circuit of every host seen', async t => {
  const { scheduler, advance } = fixture(t, { ...laneLimits('rpc', { host: 1, global: 1 }), queueTimeoutMs: 20 });
  scheduler.count('new'); scheduler.count('reused'); scheduler.count('reused'); scheduler.count('masterCreated'); scheduler.count('masterFailed'); scheduler.count('muxSessionRefused'); scheduler.count('reuseDisabled'); scheduler.count('made-up');
  const first = await scheduler.acquire('A', 'rpc');
  const queued = scheduler.acquire('A', 'rpc');
  advance(9);
  first.release();
  const second = await queued; assert.equal(second.queuedMs, 9); second.release();
  const heldAgain = await scheduler.acquire('A', 'rpc');
  const timedOut = scheduler.acquire('A', 'rpc', { signal: new AbortController().signal });
  await assert.rejects(timedOut, code('ssh_queue_timeout'));
  heldAgain.release();
  scheduler.failure('A', 'ssh_connection_failed');
  const metrics = scheduler.metrics();
  assert.deepEqual(metrics.ssh, { new: 1, reused: 2, masterCreated: 1, masterFailed: 1, muxSessionRefused: 1, reuseDisabled: 1 });
  assert.equal(metrics.lanes.rpc.admitted, 3); assert.equal(metrics.lanes.rpc.rejected, 1);
  assert.deepEqual(metrics.lanes.rpc.queueMs, { count: 3, p50: 0, p95: 15, max: 9 });
  assert.deepEqual(metrics.hosts.A, { breaker: 'closed', failures: 1, coolDownMs: 0 });
  assert.deepEqual(Object.keys(metrics.lanes), ['control', 'attach', 'reconnect', 'rpc', 'bulk', 'connect']);
  // Failures older than the window are not reported.
  advance(31000);
  assert.deepEqual(scheduler.metrics().hosts.A, { breaker: 'closed', failures: 0, coolDownMs: 0 });
  // The reconnect gate reads its own shape from a lane's usage.
  const reconnect = await scheduler.acquire('A', 'reconnect');
  assert.deepEqual(scheduler.laneUsage('reconnect'), { inflight: 1, queued: 0, hosts: { A: { inflight: 1, queued: 0 } } });
  assert.deepEqual(scheduler.laneUsage('rpc'), { inflight: 0, queued: 0, hosts: { A: { inflight: 0, queued: 0 } } });
  assert.deepEqual(scheduler.laneUsage('tty'), { inflight: 0, queued: 0, hosts: {} });
  reconnect.release();
});
