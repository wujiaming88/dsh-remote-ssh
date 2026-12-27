import test from 'node:test';
import assert from 'node:assert/strict';
import { format } from 'node:util';
import { createOwnerGovernor, OWNER_SLEEP_SWEEP_JITTER, OWNER_SLEEP_SWEEP_GROUP, WAKE_PERMIT_MAX_HOLD_MS, VERIFY_PER_SWEEP_PER_HOST } from '../lib/owner-governor.js';
import { ownerSleepDefaults } from '../lib/config.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const base = { ...ownerSleepDefaults(), enabled: true, idleMs: 10_000, hibernateSpacingMs: 0 };
const residentExecution = extra => ({ protocol: 'dsh-acp-broker/1', id: 'owner', token: 'secret', epoch: 'e1', taskStatus: 'ready', ...extra });
const zero = { ok: 0, not_idle: 0, failed: 0, unsupported: 0, skipped: 0, stopped: 0, verified: 0, verify_failed: 0 };
const unlooked = { verified: 0, verifyFailed: 0, hibernatedAfterVerify: 0 };

/** A Host with records, attached facades, movable clocks and the timers the governor asks for. */
function fixture(options = {}) {
  const records = new Map(), sessions = new Map(), turns = new Map(), asked = [], warnings = [], intervals = new Map(), timeouts = new Map(), placed = [], attached = [], released = [];
  const time = { at: 1_700_000_000_000, monotonic: 1_000, unrefs: 0 };
  const runtime = { get: id => sessions.get(String(id)) || null, store: { list: () => [...records.values()] } };
  const facade = (id, extra = {}) => { const value = { id, status: 'ready', remoteExecution: residentExecution(), idleState: () => ({ safe: true, reasons: [] }), disposed: 0, dispose: async () => { value.disposed++; }, ...extra }; sessions.set(id, value); return value; };
  // A Host that looks at its unverified owners gives how to attach one and how to let it go. The default attach
  // behaves as the runtime's resume does — the attach's persistence refreshes the record's `updatedAt` and the
  // facade is held from then on — and the default release lets it go.
  const looking = options.looking === true || options.attach !== undefined || options.release !== undefined;
  const governor = createOwnerGovernor({
    runtime, configuration: options.configuration ?? { snapshot: () => ({ ownerSleep: { ...base, ...options.ownerSleep } }) },
    hibernate: async (record, session) => { asked.push({ id: record.id, session }); return options.hibernate ? options.hibernate(record, session) : 'ok'; },
    countTurns: record => { if (options.countTurns) return options.countTurns(record); return turns.get(record.id) ?? 1; },
    inspectDetached: options.inspectDetached,
    now: () => time.at,
    monotonicNow: () => time.monotonic,
    setInterval: (callback, period) => { const handle = { callback, period, unref: () => { time.unrefs++; } }; intervals.set(handle, handle); return handle; },
    clearInterval: handle => intervals.delete(handle),
    setTimeout: (callback, ms) => { const handle = { callback, ms }; timeouts.set(handle, handle); return handle; },
    clearTimeout: handle => timeouts.delete(handle),
    logger: { warn: (...args) => warnings.push(format(...args)) },
    ...(options.sessionBackend ? { sessionBackend: async (id, args) => { placed.push({ id, args }); return options.sessionBackend(id); } } : {}),
    ...(options.rand !== undefined ? { rand: options.rand } : {}),
    ...(options.maxHoldMs !== undefined ? { maxHoldMs: options.maxHoldMs } : {}),
    ...(options.verifyPerSweepPerHost !== undefined ? { verifyPerSweepPerHost: options.verifyPerSweepPerHost } : {}),
    ...(looking ? {
      attach: async record => { attached.push(record.id); return options.attach ? options.attach(record, facade) : (record.updatedAt = time.at, facade(record.id)); },
      release: async (record, session) => { released.push({ id: record.id, session }); if (options.release) return options.release(record, session); sessions.delete(record.id); },
    } : {}),
  });
  return {
    governor, records, sessions, asked, warnings, intervals, timeouts, placed, turns, time, runtime, facade, attached, released,
    record: (id, extra = {}) => { const value = { id, agent: 'claude', profileId: 'h-' + id, dshSessionId: 'dsh-' + id, updatedAt: time.at - 60_000, remoteExecution: residentExecution(), ...extra }; records.set(id, value); return value; },
    fire: () => { const [handle] = [...intervals.keys()]; const { callback } = intervals.get(handle); intervals.delete(handle); callback(); },
    fireTimeout: () => { const [handle] = [...timeouts.keys()]; const { callback } = timeouts.get(handle); timeouts.delete(handle); callback(); },
  };
}

test('the governor needs the runtime, how to ask an owner to sleep and how to count its turns', () => {
  const hibernate = async () => 'ok', countTurns = () => 1;
  assert.throws(() => createOwnerGovernor({ hibernate, countTurns }), TypeError);
  assert.throws(() => createOwnerGovernor({ runtime: { get: () => null }, hibernate, countTurns }), TypeError);
  assert.throws(() => createOwnerGovernor({ runtime: { store: { list: () => [] } }, hibernate, countTurns }), TypeError);
  assert.throws(() => createOwnerGovernor({ runtime: { get: () => null, store: { list: () => [] } } }), TypeError);
  assert.throws(() => createOwnerGovernor({ runtime: { get: () => null, store: { list: () => [] } }, hibernate }), TypeError);
  // Looking at an unverified owner needs both how to attach it and how to let it go again, and a count of zero or more.
  const records = { get: () => null, store: { list: () => [] } };
  assert.throws(() => createOwnerGovernor({ runtime: records, hibernate, countTurns, attach: async () => null }), TypeError);
  assert.throws(() => createOwnerGovernor({ runtime: records, hibernate, countTurns, release: async () => {} }), TypeError);
  assert.throws(() => createOwnerGovernor({ runtime: records, hibernate, countTurns, attach: async () => null, release: async () => {}, verifyPerSweepPerHost: -1 }), TypeError);
  assert.throws(() => createOwnerGovernor({ runtime: records, hibernate, countTurns, attach: async () => null, release: async () => {}, verifyPerSweepPerHost: 1.5 }), TypeError);
  const { governor } = fixture();
  assert.equal(OWNER_SLEEP_SWEEP_JITTER, 0.2); assert.equal(WAKE_PERMIT_MAX_HOLD_MS, 120_000);
  assert.equal(VERIFY_PER_SWEEP_PER_HOST, 2);
  assert.deepEqual(governor.metrics(), { attached: {}, sleeping: 0, resident_unverified: 0, hibernations_total: { ok: 0, not_idle: 0, failed: 0, unsupported: 0 }, sweeps: 0, quota_rejections: 0, verifications: unlooked, wake_permits: { acquired: 0, held: 0, waiting: 0, timedOut: 0 } });
});

test('wake admission reads current owner settings without building a full snapshot', async () => {
  let fullReads = 0, perHost = 1;
  const { governor } = fixture({ configuration: { ownerSleep: () => ({ wakeConcurrencyGlobal: 0, wakeConcurrencyPerHost: perHost }),
    snapshot: () => { fullReads++; return {}; } } });
  const releaseOne = await governor.wakePermit('host');
  const two = governor.wakePermit('host');
  assert.equal(governor.metrics().wake_permits.waiting, 1);
  perHost = 3;
  const releaseThree = await governor.wakePermit('host');
  const releaseTwo = await two;
  assert.equal(governor.metrics().wake_permits.held, 3);
  assert.equal(fullReads, 0);
  releaseThree(); releaseTwo(); releaseOne();
});

test('a sweep asks idle attached owners least recently used first and passes over everything else', async () => {
  const f = fixture();
  f.record('a', { updatedAt: f.time.at - 30_000 }); f.facade('a');
  f.record('b', { updatedAt: f.time.at - 50_000 }); f.facade('b');
  f.record('c', { updatedAt: f.time.at - 40_000 }); f.facade('c');
  f.record('d'); f.facade('d', { idleState: () => ({ safe: false, reasons: ['turn'] }) });
  f.record('e', { agent: 'traecli-outside-the-list' }); f.facade('e');
  f.record('f'); f.facade('f'); f.turns.set('f', 0);
  f.record('g', { updatedAt: f.time.at - base.idleMs + 1 }); f.facade('g');
  f.record('h'); f.facade('h', { remoteForkReservation: { operationId: 'op' } });
  f.record('i'); f.facade('i', { forking: true });
  f.record('s', { remoteExecution: residentExecution({ sleeping: true }) });
  f.record('wake-in-flight', { remoteExecution: residentExecution({ sleeping: true, wakeIntent: { nextEpoch: 'tentative' } }) });
  f.record('x', { remoteExecution: residentExecution({ taskStatus: 'closed' }) });
  f.record('y', { remoteExecution: residentExecution({ taskStatus: 'error' }) });
  f.record('z', { remoteExecution: residentExecution({ outcome: 'unknown' }) });
  f.record('w', { closedAt: f.time.at });
  f.record('u');
  const summary = await f.governor.sweep();
  assert.deepEqual(summary, { residents: 10, candidates: 3, verifying: 0, hibernated: ['b', 'c', 'a'], results: { ...zero, ok: 3 } });
  assert.deepEqual(f.asked.map(ask => ask.id), ['b', 'c', 'a'], 'oldest activity first');
  assert.ok(f.asked.every(ask => ask.session === f.sessions.get(ask.id)), 'the attached facade is handed over with the record');
  assert.deepEqual(f.governor.metrics(), { attached: { ready: 9 }, sleeping: 1, resident_unverified: 1, hibernations_total: { ok: 3, not_idle: 0, failed: 0, unsupported: 0 }, sweeps: 1, quota_rejections: 0, verifications: unlooked, wake_permits: { acquired: 0, held: 0, waiting: 0, timedOut: 0 } });
  assert.deepEqual(f.attached, [], 'a Host that gives no way to attach never looks');
});

test('on one host the asks keep their spacing, and an owner is asked again right before the ask', async () => {
  const f = fixture({ ownerSleep: { hibernateSpacingMs: 5_000 } });
  for (const id of ['a', 'b', 'c']) { f.record(id, { profileId: 'same', updatedAt: f.time.at - 60_000 + ['a', 'b', 'c'].indexOf(id) }); f.facade(id); }
  const pending = f.governor.sweep();
  await tick();
  assert.deepEqual(f.asked.map(ask => ask.id), ['a'], 'the first ask goes at once');
  assert.equal(f.timeouts.size, 1, 'the second waits for the spacing');
  assert.equal([...f.timeouts.values()][0].ms, 5_000);
  f.sessions.get('b').idleState = () => ({ safe: false, reasons: ['turn'] });
  f.time.at += 5_000; f.fireTimeout();
  const summary = await pending;
  assert.deepEqual(summary.results, { ...zero, ok: 2, skipped: 1 });
  assert.deepEqual(f.asked.map(ask => ask.id), ['a', 'c'], 'the one that became busy is passed over, and the next one on the host needs no further wait');
  assert.equal(f.timeouts.size, 0);
});

test('what the owner answers is counted: not idle, unsupported once per owner, failed with a warning, or ok', async () => {
  const answers = { a: Object.assign(new Error('Method forbidden'), { code: 'method_forbidden' }), b: new Error('link dropped'), c: { result: 'not_idle' }, d: undefined, e: { code: 'not_idle' } };
  const f = fixture({ hibernate: record => { const answer = answers[record.id]; if (answer instanceof Error) throw answer; return answer; } });
  for (const id of Object.keys(answers)) { f.record(id); f.facade(id); }
  const first = await f.governor.sweep();
  assert.deepEqual(first.results, { ...zero, ok: 1, not_idle: 2, failed: 1, unsupported: 1 });
  assert.deepEqual(first.hibernated, ['d']);
  assert.equal(f.warnings.length, 1); assert.match(f.warnings[0], /owner hibernation failed \(b\): link dropped/);
  assert.deepEqual(f.governor.metrics().hibernations_total, { ok: 1, not_idle: 2, failed: 1, unsupported: 1 });
  f.asked.length = 0;
  assert.deepEqual((await f.governor.sweep()).hibernated, ['d']);
  assert.deepEqual(f.asked.map(ask => ask.id), ['b', 'c', 'd', 'e'], 'an owner without the protocol is not asked again');
  f.sessions.get('a').remoteExecution = residentExecution({ epoch: 'e2' });
  f.asked.length = 0;
  assert.deepEqual((await f.governor.sweep()).hibernated, ['d']);
  assert.deepEqual(f.asked.map(ask => ask.id), ['a', 'b', 'c', 'd', 'e'], 'a new epoch is asked again — and answers again that it has no protocol');
  assert.deepEqual(f.governor.metrics().hibernations_total, { ok: 3, not_idle: 6, failed: 3, unsupported: 2 });
});

test('an owner whose turns cannot be counted or whose idle state cannot be read is not asked, nor is one let go while its host waited', async () => {
  const f = fixture({ ownerSleep: { hibernateSpacingMs: 5_000 }, countTurns: record => { if (record.id === 'a') throw new Error('journal unreadable'); return 1; } });
  f.record('a'); f.facade('a');
  f.record('b'); f.facade('b', { idleState: () => { throw new Error('gone'); } });
  f.record('c'); f.facade('c', { idleState: undefined });
  f.record('d', { profileId: 'same' }); f.facade('d');
  f.record('e', { profileId: 'same' }); f.facade('e');
  const pending = f.governor.sweep();
  await tick();
  assert.deepEqual(f.asked.map(ask => ask.id), ['d']);
  f.sessions.delete('e'); f.time.at += 5_000; f.fireTimeout();
  const summary = await pending;
  assert.deepEqual(summary.results, { ...zero, ok: 1, skipped: 1 });
  assert.deepEqual(f.asked.map(ask => ask.id), ['d'], 'the facade let go by the idle LRU meanwhile is not asked');
  assert.equal(f.warnings.length, 0);
});

test('a record that names no host is placed through its Session; one that cannot be placed stays with the other unplaced ones', async () => {
  const placed = fixture({ ownerSleep: { residentOwnersPerHost: 1 }, sessionBackend: () => ({ workspace: { profileId: 'placed' } }) });
  placed.record('a', { profileId: '', dshSessionId: 'dsh-a' }); placed.facade('a');
  assert.deepEqual(await placed.governor.admit('placed'), { ok: true, host: 'placed', perHost: 1, global: 1, soft: true });
  assert.deepEqual(placed.placed, [{ id: 'dsh-a', args: { capture: false } }, { id: 'dsh-a', args: { capture: false } }], 'once by the admission, once by the sweep it asked for');
  await tick();
  assert.deepEqual((await placed.governor.sweep()).hibernated, ['a']);
  assert.equal(placed.placed.length, 3);
  const failed = fixture({ sessionBackend: () => { throw new Error('no such Session'); } });
  failed.record('a', { profileId: '' }); failed.facade('a');
  assert.deepEqual((await failed.governor.sweep()).hibernated, ['a'], 'an unplaced record is still asked on the host it shares with no other');
  assert.deepEqual(failed.placed, [{ id: 'dsh-a', args: { capture: false } }]);
  const none = fixture({ ownerSleep: { residentOwnersPerHost: 1, hardQuota: true } });
  none.record('a', { profileId: '' }); none.record('b', { profileId: '', dshSessionId: '' });
  assert.deepEqual(await none.governor.admit('elsewhere'), { ok: true, host: 'elsewhere', perHost: 0, global: 2 });
  assert.deepEqual(none.placed, []);
  await assert.rejects(fixture().governor.admit(undefined), TypeError);
});

test('over a soft quota a new Session is admitted and a sweep is asked for; the owners are only ever asked', async () => {
  const f = fixture({ ownerSleep: { residentOwnersPerHost: 2, residentOwnersGlobal: 10 } });
  f.record('a', { profileId: 'h1' }); f.facade('a', { idleState: () => ({ safe: false, reasons: ['turn'] }) });
  f.record('b', { profileId: 'h1' }); f.facade('b', { idleState: () => ({ safe: false, reasons: ['turn'] }) });
  assert.deepEqual(await f.governor.admit({ id: 'h1' }), { ok: true, host: 'h1', perHost: 2, global: 2, soft: true });
  await tick();
  assert.equal(f.governor.metrics().sweeps, 1, 'the sweep was asked for');
  assert.deepEqual(f.asked, [], 'a busy owner is never asked, however far over the quota its host is');
  assert.equal(f.sessions.size, 2); assert.ok([...f.sessions.values()].every(session => session.disposed === 0));
  const all = fixture({ ownerSleep: { residentOwnersPerHost: 5, residentOwnersGlobal: 2 } });
  all.record('a', { profileId: 'h1' }); all.record('b', { profileId: 'h2' });
  assert.deepEqual(await all.governor.admit('h3'), { ok: true, host: 'h3', perHost: 0, global: 2, soft: true }, 'the global quota is a soft one too');
  await tick();
  assert.equal(all.governor.metrics().sweeps, 1);
  const under = fixture({ ownerSleep: { residentOwnersPerHost: 2, residentOwnersGlobal: 3 } });
  under.record('a', { profileId: 'h1' });
  assert.deepEqual(await under.governor.admit('h1'), { ok: true, host: 'h1', perHost: 1, global: 1 }, 'under the quotas nothing is asked for');
  assert.equal(under.governor.metrics().sweeps, 0);
  const unbounded = fixture();
  for (let i = 0; i < 9; i++) unbounded.record('u' + i, { profileId: 'h1' });
  assert.deepEqual(await unbounded.governor.admit('h1'), { ok: true, host: 'h1', perHost: 9, global: 9 }, 'the default has no resident owner limit');
  assert.equal(unbounded.governor.metrics().sweeps, 0, 'no quota sweep is triggered by the unlimited default');
});

test('failed verification cannot permanently starve later records on the same host', async () => {
  const f = fixture({ ownerSleep: { sweepIntervalMs: 1000 }, attach: async () => { throw new Error('unable to attach'); } });
  for (const id of ['a', 'b', 'c']) f.record(id, { profileId: 'same' });
  assert.equal((await f.governor.sweep()).results.verify_failed, 2);
  assert.equal((await f.governor.sweep()).results.verify_failed, 2);
  assert.deepEqual(f.attached, ['a', 'b', 'c', 'a']);
  f.records.delete('a');
  await f.governor.sweep();
  assert.deepEqual(f.attached.slice(-2), ['b', 'c']);
});

test('opt-in detached reconciliation never attaches or takes over cold, uncertain, or archived owners', async () => {
  const looked = [];
  const f = fixture({ looking: true, ownerSleep: { detachedIdleMs: 60_000, sweepIntervalMs: 1 }, inspectDetached(record) {
    looked.push(record.id);
    return record.id === 'archived' ? 'skipped' : record.id === 'lost' ? 'verify_failed' : 'verified';
  } });
  f.record('known'); f.record('archived'); f.record('lost', { remoteExecution: residentExecution({ outcome: 'unknown' }) });
  const result = await f.governor.sweep();
  assert.deepEqual(looked, ['known', 'archived', 'lost']);
  assert.deepEqual(f.attached, []); assert.deepEqual(f.released, []); assert.deepEqual(f.asked, []);
  assert.equal(result.residents, 2, 'unresolved observations do not inflate the resident quota');
  assert.deepEqual(result.results, { ...zero, skipped: 1, verified: 1, verify_failed: 1 });
});

test('an authoritative transient refusal is not counted as a transport failure', async () => {
  const f = fixture({ hibernate: async () => { throw Object.assign(new Error('busy at the owner'), { code: 'not_idle' }); } });
  f.record('a'); f.facade('a');
  assert.deepEqual((await f.governor.sweep()).results, { ...zero, not_idle: 1 });
  assert.deepEqual(f.warnings, []);
});

test('a hard quota refuses a new Session with resident_quota_exceeded and still ends nothing', async () => {
  const f = fixture({ ownerSleep: { residentOwnersPerHost: 1, residentOwnersGlobal: 0, hardQuota: true } });
  f.record('a', { profileId: 'h1' }); f.facade('a');
  await assert.rejects(f.governor.admit('h1'), error => error.code === 'resident_quota_exceeded' && error.host === 'h1' && error.perHost === 1 && error.global === 1 && /resident on h1: 1 of 1 per host, 1 of 0 in all/.test(error.message));
  assert.equal(f.governor.metrics().quota_rejections, 1);
  assert.deepEqual(f.asked, []); assert.equal(f.sessions.size, 1); assert.equal(f.sessions.get('a').disposed, 0);
  assert.equal(f.governor.metrics().sweeps, 0, 'a refusal asks for no sweep');
  const all = fixture({ ownerSleep: { residentOwnersPerHost: 0, residentOwnersGlobal: 2, hardQuota: true } });
  all.record('a', { profileId: 'h1' }); all.record('b', { profileId: 'h2' });
  await assert.rejects(all.governor.admit('h1'), error => error.code === 'resident_quota_exceeded' && error.host === 'h1' && error.perHost === 1 && error.global === 2, 'the global quota refuses as well');
  assert.equal(all.governor.metrics().quota_rejections, 1);
  const unlimited = fixture({ ownerSleep: { residentOwnersPerHost: 0, residentOwnersGlobal: 0, hardQuota: true } });
  unlimited.record('a', { profileId: 'h1' }); unlimited.record('b', { profileId: 'h1' });
  assert.deepEqual(await unlimited.governor.admit('h1'), { ok: true, host: 'h1', perHost: 2, global: 2 }, 'a quota of 0 is no quota');
  const off = fixture({ ownerSleep: { enabled: false, residentOwnersPerHost: 1, hardQuota: true } });
  off.record('a', { profileId: 'h1' }); off.facade('a');
  assert.deepEqual(await off.governor.admit('h1'), { ok: true, host: 'h1', disabled: true }, 'with automatic sleeping off, no Session is refused for the quota');
  assert.deepEqual(await off.governor.sweep(), { residents: 0, candidates: 0, verifying: 0, hibernated: [], results: { ...zero }, disabled: true });
  assert.equal(off.governor.metrics().sweeps, 0); assert.deepEqual(off.asked, []);
});

test('wake permits: one per host and two for the whole Host, taken in the order asked, released once', async () => {
  // One wake permit per host is asked for here; the default since 3.0.0-rc.163 is two.
  const f = fixture({ ownerSleep: { wakeConcurrencyPerHost: 1 } });
  const release1 = await f.governor.wakePermit('a');
  const second = f.governor.wakePermit('a'); let granted = false; second.then(() => { granted = true; });
  const release3 = await f.governor.wakePermit({ id: 'b' });
  const fourth = f.governor.wakePermit('c');
  await tick();
  assert.equal(granted, false, 'the second wake on a host waits');
  assert.deepEqual(f.governor.metrics().wake_permits, { acquired: 2, held: 2, waiting: 2, timedOut: 0 });
  release1(); release1();
  const release2 = await second;
  await tick();
  assert.equal(f.governor.metrics().wake_permits.held, 2, 'the fourth still waits: two are held for the whole Host');
  release3();
  const release4 = await fourth;
  assert.deepEqual(f.governor.metrics().wake_permits, { acquired: 4, held: 2, waiting: 0, timedOut: 0 });
  release2(); release4();
  assert.deepEqual(f.governor.metrics().wake_permits, { acquired: 4, held: 0, waiting: 0, timedOut: 0 });
  // The default: two wakes at once on one host, the third waiting behind them.
  {
    const two = fixture();
    const first = await two.governor.wakePermit('a'), secondWake = await two.governor.wakePermit('a');
    const third = two.governor.wakePermit('a'); let granted = false; third.then(() => { granted = true; });
    await tick();
    assert.equal(granted, false, 'the third wake on a host waits');
    assert.deepEqual(two.governor.metrics().wake_permits, { acquired: 2, held: 2, waiting: 1, timedOut: 0 });
    first(); const thirdRelease = await third;
    assert.equal(two.governor.metrics().wake_permits.held, 2, 'one let go, one taken');
    secondWake(); thirdRelease();
    assert.deepEqual(two.governor.metrics().wake_permits, { acquired: 3, held: 0, waiting: 0, timedOut: 0 });
  }
  const unlimited = fixture({ ownerSleep: { wakeConcurrencyPerHost: 0, wakeConcurrencyGlobal: 0 } });
  const releases = await Promise.all([unlimited.governor.wakePermit('a'), unlimited.governor.wakePermit('a'), unlimited.governor.wakePermit('a')]);
  assert.equal(releases.length, 3, 'a concurrency of 0 is no limit');
  releases.forEach(release => release());
  assert.equal(unlimited.governor.metrics().wake_permits.held, 0);
});

test('a wake wait ends when its signal aborts, when the governor stops, or when the holder never reports back', async () => {
  // One permit per host, so that the waits below are behind a holder.
  const f = fixture({ maxHoldMs: 30_000, ownerSleep: { wakeConcurrencyPerHost: 1 } });
  const release = await f.governor.wakePermit('a');
  const controller = new AbortController(), reason = new Error('Session closed');
  const aborted = f.governor.wakePermit('a', { signal: controller.signal });
  const gone = f.governor.wakePermit('a');
  await tick();
  assert.deepEqual(f.governor.metrics().wake_permits, { acquired: 1, held: 1, waiting: 2, timedOut: 0 });
  controller.abort(reason);
  await assert.rejects(aborted, error => error === reason);
  await assert.rejects(f.governor.wakePermit('a', { signal: controller.signal }), error => error === reason, 'an aborted signal is not queued');
  assert.equal(f.governor.metrics().wake_permits.waiting, 1);
  assert.equal(f.timeouts.size, 1); assert.equal([...f.timeouts.values()][0].ms, 30_000);
  f.fireTimeout();
  const releaseGone = await gone;
  assert.deepEqual(f.governor.metrics().wake_permits, { acquired: 2, held: 1, waiting: 0, timedOut: 1 }, 'a permit held past its longest hold is given up');
  assert.throws(() => release.assertUsable(), { code: 'wake_permit_expired' });
  release();
  assert.equal(f.governor.metrics().wake_permits.held, 1, 'a release after the hold was given up changes nothing');
  releaseGone();
  const held = fixture({ ownerSleep: { wakeConcurrencyPerHost: 1 } });
  const keep = await held.governor.wakePermit('a');
  const waiting = held.governor.wakePermit('a');
  await held.governor.stop();
  await assert.rejects(waiting, { code: 'owner_governor_stopped' });
  await assert.rejects(held.governor.wakePermit('a'), { code: 'owner_governor_stopped' });
  assert.deepEqual(held.governor.metrics().wake_permits, { acquired: 1, held: 1, waiting: 0, timedOut: 0 });
  keep();
  assert.equal(held.governor.metrics().wake_permits.held, 0);
});

test('a wake commit checks the monotonic deadline even before its expiry timer runs', async () => {
  const f = fixture({ maxHoldMs: 50, ownerSleep: { wakeConcurrencyPerHost: 1 } });
  const release = await f.governor.wakePermit('a');
  const [{ callback }] = f.timeouts.values(), queued = f.governor.wakePermit('a');
  f.time.at += 1_000_000;
  f.time.monotonic += 49;
  assert.doesNotThrow(() => release.assertUsable(), 'wall clock jumps do not shorten the hold');
  f.time.at -= 2_000_000;
  f.time.monotonic += 1;
  assert.throws(() => release.assertUsable(), { code: 'wake_permit_expired' }, 'the deadline is exclusive');
  const nextRelease = await queued;
  assert.doesNotThrow(() => nextRelease.assertUsable(), 'a queued wake has its own deadline starting at grant');
  assert.equal(f.timeouts.size, 1, 'only the successor timer remains');
  assert.throws(() => release.assertUsable(), { code: 'wake_permit_expired' });
  release(); callback();
  assert.deepEqual(f.governor.metrics().wake_permits, { acquired: 2, held: 1, waiting: 0, timedOut: 1 }, 'nothing can expire the same permit twice');
  nextRelease();
  assert.deepEqual(f.governor.metrics().wake_permits, { acquired: 2, held: 0, waiting: 0, timedOut: 1 });
});

test('a wake commit rejects an already released, aborted or stopped permit synchronously', async () => {
  const f = fixture();
  const released = await f.governor.wakePermit('a');
  const [{ callback }] = f.timeouts.values();
  assert.doesNotThrow(() => released.assertUsable());
  released(); released(); callback();
  assert.throws(() => released.assertUsable(), { code: 'wake_permit_released' });
  assert.deepEqual(f.governor.metrics().wake_permits, { acquired: 1, held: 0, waiting: 0, timedOut: 0 });

  const controller = new AbortController(), reason = new Error('Session closed');
  const granted = f.governor.wakePermit('a', { signal: controller.signal });
  controller.abort(reason);
  const aborted = await granted;
  assert.throws(() => aborted.assertUsable(), failure => failure === reason);
  assert.equal(f.governor.metrics().wake_permits.held, 1, 'abort does not release a granted permit behind its holder');
  aborted();

  const stopped = await f.governor.wakePermit('a');
  const stopping = f.governor.stop();
  assert.throws(() => stopped.assertUsable(), { code: 'owner_governor_stopped' });
  await stopping;
  assert.equal(f.governor.metrics().wake_permits.held, 1, 'stop leaves the granted permit with its holder');
  stopped();
  assert.deepEqual(f.governor.metrics().wake_permits, { acquired: 3, held: 0, waiting: 0, timedOut: 0 });
});

test('retry delays are spread around their base by the configured jitter, and the sweep period by a fifth', async () => {
  let unit = 0;
  const f = fixture({ rand: () => unit });
  assert.equal(f.governor.jitteredDelay(1000), 750);
  unit = 1; assert.equal(f.governor.jitteredDelay(1000), 1250);
  unit = 0.5; assert.equal(f.governor.jitteredDelay(1000), 1000);
  assert.equal(f.governor.jitteredDelay(1000, 0), 1000, 'no jitter is the base itself');
  assert.equal(f.governor.jitteredDelay(-5), 0); assert.equal(f.governor.jitteredDelay(NaN), 0); assert.equal(f.governor.jitteredDelay(0), 0);
  unit = 7; assert.equal(f.governor.jitteredDelay(1000, 5), 2000, 'the jitter and the draw stay within their bounds');
  unit = 0;
  f.governor.start(); f.governor.start();
  assert.equal(f.intervals.size, 1, 'started once');
  assert.equal([...f.intervals.values()][0].period, 48_000); assert.equal(f.time.unrefs, 1);
  f.record('a'); f.facade('a');
  unit = 1; f.fire();
  assert.equal([...f.intervals.values()][0].period, 72_000, 'every period is drawn again');
  assert.equal(f.governor.metrics().sweeps, 1, 'the timer sweeps');
  unit = 0.5; f.fire();
  assert.equal([...f.intervals.values()][0].period, 60_000);
  const manual = fixture({ ownerSleep: { sweepIntervalMs: 0 } });
  manual.governor.start();
  assert.equal(manual.intervals.size, 0, 'no period means no timer');
  const broken = fixture(); broken.records.set('a', {}); broken.runtime.store.list = () => { throw new Error('store unreadable'); };
  broken.governor.start(); broken.fire();
  await tick();
  assert.equal(broken.warnings.length, 1); assert.match(broken.warnings[0], /owner sweep failed: store unreadable/);
});

test('stop() ends the timer, lets the ask in flight finish, asks nothing more and settles its waiters', async () => {
  const answer = deferred();
  const f = fixture({ hibernate: record => record.id === 'b' ? answer.promise : 'ok' });
  for (const id of ['a', 'b', 'c']) { f.record(id, { profileId: 'same' }); f.facade(id); }
  f.record('d', { profileId: 'other' }); f.facade('d');
  f.governor.start();
  const queued = [...f.intervals.values()][0].callback;
  const sweeping = f.governor.sweep();
  await tick();
  assert.deepEqual(f.asked.map(ask => ask.id), ['a', 'd', 'b'], 'one host takes its turns while the other host is asked meanwhile');
  const stopping = f.governor.stop();
  let stopped = false; stopping.then(() => { stopped = true; });
  await tick();
  assert.equal(stopped, false, 'the ask still in flight is waited for');
  assert.equal(f.intervals.size, 0, 'the timer is gone');
  answer.resolve('ok');
  await stopping;
  assert.deepEqual((await sweeping).results, { ...zero, ok: 3, stopped: 1 }, 'nothing queued behind the ask in flight is asked once stopped');
  assert.deepEqual(f.asked.map(ask => ask.id), ['a', 'd', 'b']);
  assert.deepEqual(await f.governor.sweep(), { residents: 0, candidates: 0, verifying: 0, hibernated: [], results: {}, stopped: true });
  assert.equal(f.governor.metrics().sweeps, 1);
  f.governor.start();
  assert.equal(f.intervals.size, 0, 'a stopped governor does not start again');
  queued();
  assert.equal(f.intervals.size, 0, 'a timer callback already queued does not reschedule');
  assert.equal(f.governor.stop(), f.governor.stop(), 'stopping once is stopping');
});

test('the resident default applies without a configuration, and an unreadable one stops neither a wake nor a disabled sweep', async () => {
  const bare = createOwnerGovernor({ runtime: { get: () => null, store: { list: () => [] } }, hibernate: async () => 'ok', countTurns: () => 1 });
  const release = await bare.wakePermit('a');
  assert.equal(bare.metrics().wake_permits.held, 1); release();
  assert.equal(bare.jitteredDelay(1000, 0), 1000);
  await bare.stop();
  const f = fixture();
  const unreadable = createOwnerGovernor({ runtime: f.runtime, hibernate: async () => 'ok', countTurns: () => 1, now: () => f.time.at, configuration: { snapshot: () => { throw new Error('schema'); } } });
  const keep = await unreadable.wakePermit('a');
  const waiting = unreadable.wakePermit('a');
  keep();
  (await waiting)();
  assert.equal(unreadable.metrics().wake_permits.held, 0);
  f.record('a', { updatedAt: f.time.at - 60_000 }); f.facade('a', { status: undefined });
  assert.deepEqual(await unreadable.sweep(), { residents: 0, candidates: 0, verifying: 0, hibernated: [], results: { ...zero }, disabled: true }, 'automatic sleep is off by default; an unreadable configuration does not enable it');
  assert.deepEqual(unreadable.metrics().attached, { unknown: 1 });
  await unreadable.stop();
});

// ---- Looking at unverified owners: what a Host does with the owners it did not hold when it restarted ----

// Idle for the idle time and a whole sweep interval more: old enough to be looked at.
const overlooked = f => f.time.at - base.idleMs - base.sweepIntervalMs;
// What the Host does around a hibernation (lib/index.js): the record says sleeping and the facade is let go.
const sleeps = f => async record => { record.remoteExecution = residentExecution({ sleeping: true }); f.sessions.delete(record.id); return 'ok'; };

test('an unverified idle owner is looked at a few per host and sweep, the least recently used first: asked to sleep when it may be let go, let go otherwise', async () => {
  const facades = {};
  const f = fixture({ looking: true, hibernate: async (record, session) => sleeps(f)(record, session), countTurns: record => { if (record.id === 'c') throw new Error('journal unreadable'); return f.turns.get(record.id) ?? 1; },
    // The runtime's attach refreshes the record's `updatedAt`; two owners answer a facade that may not be let go.
    attach: async (record, facade) => {
      record.updatedAt = f.time.at;
      return facades[record.id] = facade(record.id, record.id === 'u2' ? { idleState: () => ({ safe: false, reasons: ['turn'] }) } : record.id === 'u4' ? { idleState: () => ({ safe: false, reasons: ['held'] }) } : {});
    } });
  f.record('a', { profileId: 'h1' }); f.facade('a');
  f.record('u1', { profileId: 'h1', updatedAt: overlooked(f) - 3000 }); f.record('u2', { profileId: 'h1', updatedAt: overlooked(f) - 2000 }); f.record('u3', { profileId: 'h1', updatedAt: overlooked(f) - 1000 });
  f.record('u4', { profileId: 'h2', updatedAt: overlooked(f) - 1000 });
  f.record('u5', { profileId: 'h2', updatedAt: overlooked(f) + 1 });
  f.record('u6', { profileId: 'h2', agent: 'traecli-outside-the-list' }); f.record('u7', { profileId: 'h2' }); f.turns.set('u7', 0);
  f.record('u8', { profileId: 'h2', remoteExecution: residentExecution({ outcome: 'unknown' }) }); f.record('u9', { profileId: 'h2', remoteExecution: residentExecution({ persistenceError: 'EIO' }) });
  f.record('s', { profileId: 'h2', remoteExecution: residentExecution({ sleeping: true }) });
  f.record('c', { profileId: 'h2' });
  const first = await f.governor.sweep();
  assert.deepEqual(first, { residents: 9, candidates: 1, verifying: 3, hibernated: ['a', 'u1'], results: { ...zero, ok: 2, verified: 2 } });
  assert.deepEqual(f.asked.map(ask => ask.id), ['a', 'u1'], "the host's own ask goes first, then the oldest unverified one; the rest of the host waits for another sweep");
  assert.deepEqual([...f.attached].sort(), ['u1', 'u2', 'u4'], 'two on the first host and one on the second, never a sleeping, lost, uncounted, too recent or unentitled one');
  assert.ok(f.attached.indexOf('u1') < f.attached.indexOf('u2'), 'the least recently used first');
  assert.ok(f.asked[1].session.status === 'ready', 'the looked-at owner is asked through the facade the attach answered');
  assert.deepEqual(f.released.map(release => release.id), ['u2'], 'one that may not be let go is let go again; one someone holds is left with them; the sleeping one let go of itself');
  assert.equal(f.released[0].session, facades.u2, 'released with the facade the look attached');
  assert.equal(f.sessions.has('u2'), false); assert.equal(f.sessions.has('u4'), true, 'a facade someone holds stays attached');
  assert.equal(f.warnings.length, 0, 'an owner whose turns cannot be counted is passed over silently, like an attached one');
  assert.deepEqual(f.governor.metrics(), { attached: { ready: 1 }, sleeping: 3, resident_unverified: 6, hibernations_total: { ok: 2, not_idle: 0, failed: 0, unsupported: 0 }, sweeps: 1, quota_rejections: 0,
    verifications: { verified: 3, verifyFailed: 0, hibernatedAfterVerify: 1 }, wake_permits: { acquired: 0, held: 0, waiting: 0, timedOut: 0 } });
  // The attach refreshed what was looked at: nothing of it is looked at again until it has been idle once more; the third one on the first host is next.
  const second = await f.governor.sweep();
  assert.deepEqual([second.verifying, second.hibernated, second.results], [1, ['u3'], { ...zero, ok: 1 }], 'one look, and that owner sleeps');
  assert.deepEqual(f.attached.slice(3), ['u3']);
  assert.equal((await f.governor.sweep()).verifying, 0, 'and then nothing is left to look at');
  assert.deepEqual(f.governor.metrics().verifications, { verified: 4, verifyFailed: 0, hibernatedAfterVerify: 2 });
});

test('an owner that cannot be attached is counted as failed, with whatever the attempt left behind let go, and is not looked at twice in one sweep', async () => {
  const f = fixture({ looking: true, verifyPerSweepPerHost: 3, attach: async (record, facade) => {
    if (record.id === 'x1') throw new Error('ssh down');
    if (record.id === 'x2') return null;
    if (record.id === 'x3') { facade(record.id, { status: 'detached' }); throw new Error('link dropped'); }
    throw new Error('the bound was not kept: ' + record.id + ' was looked at');
  } });
  for (const id of ['x1', 'x2', 'x3']) f.record(id, { profileId: 'same', updatedAt: overlooked(f) });
  f.record('x4', { profileId: 'same', updatedAt: overlooked(f) });
  const summary = await f.governor.sweep();
  assert.deepEqual([summary.verifying, summary.results.verify_failed, summary.hibernated], [3, 3, []], 'the bound holds for failed looks too');
  assert.deepEqual(f.attached, ['x1', 'x2', 'x3'], 'each is tried once, and the fourth waits for another sweep');
  assert.deepEqual(f.released.map(release => [release.id, release.session?.id ?? null]), [['x1', null], ['x2', null], ['x3', 'x3']], 'the facade a failed attach left behind is let go as well');
  assert.equal(f.sessions.size, 0);
  assert.deepEqual(f.warnings, ['[dsh-remote-ssh] owner verification failed (x1): ssh down', '[dsh-remote-ssh] owner verification failed (x3): link dropped']);
  assert.deepEqual(f.governor.metrics().verifications, { verified: 0, verifyFailed: 3, hibernatedAfterVerify: 0 });
  assert.equal(f.governor.metrics().resident_unverified, 4, 'a failed look changes nothing about the owners');
  const none = fixture({ looking: true, verifyPerSweepPerHost: 0 });
  none.record('u', { updatedAt: overlooked(none) });
  assert.equal((await none.governor.sweep()).verifying, 0, 'a count of zero looks at nothing');
  assert.deepEqual(none.attached, []);
});

test('a sleeping owner is never looked at, and one the look finds sleeping, lost, closed, forking or unreadable is let go without being asked', async () => {
  const looks = {
    s: () => { throw new Error('a sleeping owner is never attached'); },
    u: facade => facade('u', { remoteExecution: residentExecution({ sleeping: true }), status: 'detached' }),
    v: facade => facade('v', { status: 'error' }), w: facade => facade('w', { status: 'closed' }), x: facade => facade('x', { forking: true }),
    y: facade => facade('y', { idleState: undefined }), z: facade => facade('z', { idleState: () => { throw new Error('gone'); } }),
    r: facade => facade('r', { remoteForkReservation: { operationId: 'op' } }),
  };
  const f = fixture({ looking: true, verifyPerSweepPerHost: 8, attach: async (record, facade) => looks[record.id](facade) });
  f.record('s', { remoteExecution: residentExecution({ sleeping: true }) });
  for (const id of Object.keys(looks).slice(1)) f.record(id, { updatedAt: overlooked(f) });
  const summary = await f.governor.sweep();
  assert.deepEqual([summary.verifying, summary.results, summary.hibernated], [7, { ...zero, verified: 7 }, []], 'looked at, none asked');
  assert.deepEqual(f.attached, ['u', 'v', 'w', 'x', 'y', 'z', 'r']);
  assert.deepEqual(f.released.map(release => release.id), ['u', 'v', 'w', 'x', 'y', 'z', 'r'], 'each is let go again');
  assert.equal(f.sessions.size, 0); assert.deepEqual(f.asked, []); assert.equal(f.warnings.length, 0);
  assert.deepEqual(f.governor.metrics().verifications, { verified: 7, verifyFailed: 0, hibernatedAfterVerify: 0 });
  assert.deepEqual(f.governor.metrics().hibernations_total, { ok: 0, not_idle: 0, failed: 0, unsupported: 0 });
});

test('an owner that answers after a look is counted as any ask and let go again; one without the protocol is not looked at again; a release that fails is only reported', async () => {
  const answers = { n: { result: 'not_idle' }, f: new Error('link dropped'), p: Object.assign(new Error('Method forbidden'), { code: 'method_forbidden' }) };
  const f = fixture({ looking: true, hibernate: async (record, session) => {
    if (record.id === 'h') { session.idleState = () => ({ safe: false, reasons: ['held'] }); return { result: 'not_idle' }; }
    const answer = answers[record.id]; if (answer instanceof Error) throw answer; return answer;
  }, release: async (record, session) => { if (record.id === 'n') throw new Error('fork in progress'); f.sessions.delete(record.id); } });
  for (const id of ['n', 'f', 'p', 'h', 'o']) f.record(id, { updatedAt: overlooked(f) });
  const first = await f.governor.sweep();
  assert.deepEqual([first.hibernated, first.results], [['o'], { ...zero, ok: 1, not_idle: 2, failed: 1, unsupported: 1 }]);
  assert.deepEqual(f.released.map(release => release.id), ['n', 'f', 'p'], 'every answer but ok lets the facade go again; one someone holds by then is left with them');
  assert.equal(f.sessions.has('h'), true); assert.equal(f.sessions.has('n'), true, 'a release that fails is reported; the facade stays until the idle LRU lets it go');
  assert.deepEqual(f.warnings, ['[dsh-remote-ssh] owner hibernation failed (f): link dropped', '[dsh-remote-ssh] owner release failed (n): fork in progress']);
  assert.deepEqual(f.governor.metrics(), { attached: { ready: 3 }, sleeping: 0, resident_unverified: 2, hibernations_total: { ok: 1, not_idle: 2, failed: 1, unsupported: 1 }, sweeps: 1, quota_rejections: 0,
    verifications: { verified: 5, verifyFailed: 0, hibernatedAfterVerify: 1 }, wake_permits: { acquired: 0, held: 0, waiting: 0, timedOut: 0 } });
  f.sessions.delete('h'); f.sessions.delete('f'); f.sessions.delete('p');
  f.time.at += base.idleMs + base.sweepIntervalMs;
  const second = await f.governor.sweep();
  // The ones left attached (a failed release; the stub's ok does not let go) are asked for as any attached one.
  assert.deepEqual([second.verifying, f.attached.slice(5), f.asked.slice(5).map(ask => ask.id).sort()], [2, ['f', 'h'], ['f', 'h', 'n', 'o']], 'the owner without the protocol is not looked at again until its epoch changes');
});

test('a look keeps its host\'s spacing like an ask; one attached by someone else meanwhile is left alone; stop() waits for a look in flight and lets go of what it attached', async () => {
  const f = fixture({ looking: true, ownerSleep: { hibernateSpacingMs: 5_000 } });
  f.record('a', { profileId: 'same' }); f.facade('a'); f.record('u', { profileId: 'same', updatedAt: overlooked(f) }); f.record('v', { profileId: 'same', updatedAt: overlooked(f) + 1 });
  const sweeping = f.governor.sweep();
  await tick();
  assert.deepEqual([f.asked.map(ask => ask.id), f.attached, f.timeouts.size], [['a'], [], 1], 'the ask goes at once; the look waits for the spacing');
  assert.equal([...f.timeouts.values()][0].ms, 5_000);
  f.time.at += 5_000; f.fireTimeout();
  assert.deepEqual((await sweeping).results, { ...zero, ok: 2 }, 'the looked-at owner is asked once its turn comes');
  assert.deepEqual([f.asked.map(ask => ask.id), f.attached], [['a', 'u'], ['u']]);
  // Someone opens the record while its look waits for the spacing: it is theirs, and the next sweep asks for it as any attached one.
  const opened = fixture({ looking: true, ownerSleep: { hibernateSpacingMs: 5_000 } });
  opened.record('a', { profileId: 'same' }); opened.facade('a'); opened.record('u', { profileId: 'same', updatedAt: overlooked(opened) });
  const waiting = opened.governor.sweep();
  await tick(); opened.facade('u'); opened.time.at += 5_000; opened.fireTimeout();
  assert.deepEqual((await waiting).results, { ...zero, ok: 1, skipped: 1 });
  assert.deepEqual([opened.attached, opened.asked.map(ask => ask.id)], [[], ['a']], 'neither attached nor asked by the look');
  // stop() lets a look in flight finish: what it attached is let go, and nothing is asked.
  const answer = deferred();
  const stopping = fixture({ looking: true, attach: () => answer.promise });
  stopping.record('u', { updatedAt: overlooked(stopping) });
  const inFlight = stopping.governor.sweep();
  await tick();
  assert.deepEqual(stopping.attached, ['u']);
  let stopped = false; const stoppingDone = stopping.governor.stop(); stoppingDone.then(() => { stopped = true; });
  await tick();
  assert.equal(stopped, false, 'the look in flight is waited for');
  const facade = stopping.facade('u'); answer.resolve(facade);
  await stoppingDone;
  assert.deepEqual([(await inFlight).results, stopping.released.map(release => [release.id, release.session]), stopping.asked], [{ ...zero, stopped: 1 }, [['u', facade]], []]);
  assert.equal(stopping.sessions.size, 0);
  assert.deepEqual(stopping.governor.metrics().verifications, { verified: 1, verifyFailed: 0, hibernatedAfterVerify: 0 });
});

test('a sweep over many records gives the event loop a turn between one group of them and the next', async () => {
  const looks = [], watch = { turns: 0, timer: null, count() { watch.turns++; watch.timer = setImmediate(watch.count); } };
  const h = fixture({ looking: true, countTurns: record => { looks.push({ id: record.id, turns: watch.turns }); return 1; } });
  const count = 2 * OWNER_SLEEP_SWEEP_GROUP + 3;
  for (let n = 0; n < count; n++) h.record('u' + String(n).padStart(3, '0'));
  watch.count();
  try {
    const summary = await h.governor.sweep();
    assert.equal(summary.residents, count);
  } finally { clearImmediate(watch.timer); }
  // Every record was looked at once, and no group was followed by the next without a turn of the event loop in between.
  assert.deepEqual(looks.map(look => look.id), [...h.records.keys()]);
  for (let n = OWNER_SLEEP_SWEEP_GROUP; n < looks.length; n += OWNER_SLEEP_SWEEP_GROUP) assert.ok(looks[n].turns > looks[n - 1].turns, 'record ' + n + ' was looked at in the same turn as record ' + (n - 1) + ': ' + JSON.stringify(looks.slice(n - 1, n + 1)));
  await h.governor.stop();
});
