/** Global and per-host admission for every connection the Host makes, with a circuit breaker per host.
 * It only decides when an operation may start: nothing is cancelled, reordered within a Session, or replayed here.
 * An operation whose admission is refused fails as it is, with one of ssh_queue_full, ssh_queue_timeout,
 * ssh_cancelled or remote_host_circuit_open. */
import { connectionKey } from './ssh.js';

export const SCHEDULER_DEFAULTS = Object.freeze({ lanes: { control:{host:4,global:16,maxHoldMs:30000,queue:256}, attach:{host:2,global:8,maxHoldMs:30000,queue:256},
  reconnect:{host:1,global:4,maxHoldMs:30000,queue:1024}, rpc:{host:8,global:32,queue:512}, bulk:{host:2,global:8,queue:64},
  // `connect` is not a lane for commands but a bound on connections a Host makes on their own, without a standing reuse
  // master (lib/ssh.js once), and on the making of a master itself (lib/ssh-mux.js): sshd drops connections that pile
  // up unauthenticated (MaxStartups), and a master that is slow to come up would otherwise turn every queued command into
  // one more connection. A place is held until the host has answered; a master gives its place up once none waits for it.
  connect:{host:2,global:8,maxHoldMs:30000,queue:256} }, bytes:{host:64<<20,global:128<<20},
  queueTimeoutMs: 30000, breaker:{failures:5, windowMs:30000, coolDownMs:10000, maxCoolDownMs:120000}, now: Date.now });
export const SCHEDULER_LANES = Object.freeze(Object.keys(SCHEDULER_DEFAULTS.lanes));
// Only a failure to establish the connection counts against a host; a command that ran and failed, or timed out, does not.
const CONNECTION_FAILURES = new Set(['ssh_timeout', 'ssh_connection_failed', 'ssh_authentication_failed']);
const SSH_COUNTS = ['new', 'reused', 'masterCreated', 'masterFailed', 'muxSessionRefused', 'reuseDisabled'];
const failure = (code, message) => Object.assign(new Error(message), { code });
const priorityOf = value => value === 'foreground' || value === 0 ? 0 : value === 'background' || value === 2 ? 2 : 1;
const isBackground = value => value === 'background' || value === 2;
const CIRCUIT_OPEN = 'The host\'s circuit is open after repeated connection failures';

// 64 buckets by log2 of the milliseconds waited: [0,1), [1,2), [2,4) … A percentile is reported as the upper bound of its bucket.
function histogram() {
  const buckets = new Array(64).fill(0); let count = 0, max = 0;
  const upper = bucket => bucket === 0 ? 0 : Math.min(Number.MAX_SAFE_INTEGER, 2 ** (bucket + 1) - 1);
  return {
    add(value) { const v = Math.max(0, Number(value) || 0); buckets[v < 1 ? 0 : Math.min(63, Math.floor(Math.log2(v)))]++; count++; if (v > max) max = v; },
    summary() {
      const at = share => { if (!count) return 0; const target = Math.ceil(share * count); let seen = 0; for (let bucket = 0; bucket < 64; bucket++) { seen += buckets[bucket]; if (seen >= target) return upper(bucket); } return max; };
      return { count, p50: at(0.5), p95: at(0.95), max };
    },
  };
}
function resolveLimits(given) {
  const base = SCHEDULER_DEFAULTS;
  const lanes = {}; for (const name of SCHEDULER_LANES) lanes[name] = { ...base.lanes[name], ...(given?.lanes?.[name] || {}) };
  return { lanes, bytes: { ...base.bytes, ...(given?.bytes || {}) }, queueTimeoutMs: given?.queueTimeoutMs ?? base.queueTimeoutMs, breaker: { ...base.breaker, ...(given?.breaker || {}) }, now: given?.now ?? base.now };
}

/**
 * `acquire(profileOrKey, lane, { bytes, priority, signal, waitOnBreaker, maxHoldMs })` resolves to a permit —
 * `{ host, queuedMs, release(), setBytes(n) }` — once the operation may start, and rejects when it may not.
 * `priority` is 'foreground' (0), the default (1) or 'background' (2). A lane's queue holds at most `queue` waiters
 * and none waits longer than `queueTimeoutMs`. A permit of a lane with `maxHoldMs` is given up by itself when
 * that time passes, so a slow host cannot hold a place for ever. Only `bulk` reserves `bytes` against the per-host
 * and global budgets, and only a new transfer is ever kept waiting by that.
 */
export function createScheduler({ limits: given, now: clock, logger } = {}) {
  const limits = resolveLimits(given), now = clock || limits.now;
  const lanes = new Map(SCHEDULER_LANES.map(name => [name, { name, def: limits.lanes[name], global: 0, queued: 0, admitted: 0, rejected: 0, hosts: new Map(), waits: histogram() }]));
  const hosts = new Map(); // hostKey → { bytes, breaker, timer }
  const counts = Object.fromEntries(SSH_COUNTS.map(name => [name, 0]));
  const bytes = { inflight: 0, peak: 0, reserved: 0 };
  const timers = new Set();
  let order = 0, disposed = false;
  const later = (fn, ms) => { const timer = setTimeout(() => { timers.delete(timer); fn(); }, Math.max(0, ms)); timer.unref?.(); timers.add(timer); return timer; };
  const cancel = timer => { if (timer) { clearTimeout(timer); timers.delete(timer); } };
  const host = (key, create) => { let value = hosts.get(key); if (!value && create) { value = { key, bytes: 0, timer: null, breaker: { state: 'closed', failures: [], coolDownUntil: 0, openings: 0, probe: null, reported: false } }; hosts.set(key, value); } return value; };
  function keyOf(profileOrKey) {
    if (typeof profileOrKey === 'string' && profileOrKey) return profileOrKey;
    if (!profileOrKey || typeof profileOrKey !== 'object') throw failure('invalid_profile', 'SSH profile is required');
    return connectionKey(profileOrKey);
  }
  // An operation is let through the breaker of its host: freely while the breaker is closed, one at a time while it is half-open, never while it is open.
  function breakerState(key) {
    const state = host(key)?.breaker; if (!state || state.state !== 'open') return state?.state || 'closed';
    if (now() >= state.coolDownUntil) state.state = 'half-open';
    return state.state;
  }
  function allows(key) { const state = breakerState(key); return state === 'closed' ? 'yes' : state === 'open' ? 'no' : host(key).breaker.probe ? 'no' : 'probe'; }
  function prune(state, time) { state.failures = state.failures.filter(at => at > time - limits.breaker.windowMs); }
  // rpc, bulk and background work never wait for an open circuit; control, a foreground or default attach and a reconnect do, until they are cancelled.
  function waitsForBreaker(waiter) { return waiter.waitOnBreaker === true || !(['rpc', 'bulk'].includes(waiter.lane.name) || isBackground(waiter.priority)); }
  function trip(key, time) {
    const record = host(key, true), state = record.breaker;
    state.openings++; state.state = 'open'; state.coolDownUntil = time + Math.min(limits.breaker.maxCoolDownMs, limits.breaker.coolDownMs * 2 ** (state.openings - 1));
    logger?.warn?.('SSH circuit open for %s after %d connection failures: new work fails fast for %d ms', key, state.failures.length, state.coolDownUntil - time);
    // What was already waiting to start is told at once, unless it has asked to wait for the host to come back.
    for (const lane of lanes.values()) { const bucket = lane.hosts.get(key); if (bucket) for (const waiter of [...bucket.waiters]) if (!waitsForBreaker(waiter)) drop(waiter, failure('remote_host_circuit_open', CIRCUIT_OPEN)); }
    wake(key);
  }
  // While a breaker is open and somebody waits for it, a timer looks again when its cool-down has passed.
  function wake(key) {
    const record = host(key); if (!record || disposed || record.timer) return;
    if (record.breaker.state !== 'open' || ![...lanes.values()].some(lane => lane.hosts.get(key)?.waiters.some(waitsForBreaker))) return;
    record.timer = later(() => { record.timer = null; pump(); }, record.breaker.coolDownUntil - now());
  }
  function admit(waiter, how) {
    const lane = waiter.lane, bucket = lane.hosts.get(waiter.key), record = host(waiter.key, true);
    bucket.waiters.splice(bucket.waiters.indexOf(waiter), 1); lane.queued--; cancel(waiter.timer); waiter.signal?.removeEventListener('abort', waiter.stop); waiter.admitted = true;
    bucket.inflight++; lane.global++; lane.admitted++; bucket.served = ++order;
    const queuedMs = Math.max(0, now() - waiter.called); lane.waits.add(queuedMs);
    if (lane.name === 'bulk') { record.bytes += waiter.bytes; bytes.inflight += waiter.bytes; bytes.reserved += waiter.bytes; if (bytes.inflight > bytes.peak) bytes.peak = bytes.inflight; }
    const permit = { host: waiter.key, queuedMs, probe: how === 'probe', released: false, timer: null,
      // A download learns its size only from its header: the reservation is then corrected, and a transfer already running is never cut off for it.
      setBytes(amount) { if (permit.released || lane.name !== 'bulk') return; const next = Math.max(0, Number(amount) || 0); if (next === waiter.bytes) return; record.bytes += next - waiter.bytes; bytes.inflight += next - waiter.bytes; waiter.bytes = next; if (bytes.inflight > bytes.peak) bytes.peak = bytes.inflight; } };
    const hold = waiter.maxHoldMs ?? lane.def.maxHoldMs;
    // A permit held past its lane's limit is given up where it stands; the holder's own release is then nothing.
    permit.release = () => {
      if (permit.released) return; permit.released = true; cancel(permit.timer);
      bucket.inflight--; lane.global--; if (lane.name === 'bulk') { record.bytes -= waiter.bytes; bytes.inflight -= waiter.bytes; }
      if (permit.probe && record.breaker.probe === permit) record.breaker.probe = null;
      pump();
    };
    if (hold > 0) permit.timer = later(() => permit.release(), hold);
    if (how === 'probe') { record.breaker.probe = permit; record.breaker.reported = false; }
    waiter.resolve(permit);
  }
  function drop(waiter, error) {
    const bucket = waiter.lane.hosts.get(waiter.key), index = bucket.waiters.indexOf(waiter);
    if (index < 0) return false;
    bucket.waiters.splice(index, 1); waiter.lane.queued--; waiter.lane.rejected++; cancel(waiter.timer); waiter.signal?.removeEventListener('abort', waiter.stop); waiter.reject(error); return true;
  }
  // The next waiter of a lane that may start now: the lowest priority number first, and among equals the host that has
  // waited longest since it was last served. With `only`, the choice is among that host's waiters alone.
  function pick(lane, only) {
    let best = null;
    for (const [key, bucket] of lane.hosts) {
      if (only !== undefined && key !== only) continue;
      if (!bucket.waiters.length || bucket.inflight >= lane.def.host || lane.global >= lane.def.global) continue;
      const how = allows(key); if (how === 'no') continue;
      const record = host(key); let chosen = null;
      for (const waiter of bucket.waiters) {
        if (lane.name === 'bulk' && (record.bytes + waiter.bytes > limits.bytes.host || bytes.inflight + waiter.bytes > limits.bytes.global)) continue;
        if (!chosen || waiter.priority < chosen.priority) chosen = waiter;
      }
      if (chosen && (!best || chosen.priority < best.waiter.priority || (chosen.priority === best.waiter.priority && bucket.served < best.bucket.served))) best = { waiter: chosen, bucket, how };
    }
    return best;
  }
  function pump() {
    if (disposed) return;
    // A half-open circuit's one probe goes to the waiter that ranks first across all of the host's lanes — a
    // foreground attach before a reconnect, a reconnect before background work — provided its lane can start it now.
    for (const key of hosts.keys()) {
      const record = host(key); if (breakerState(key) !== 'half-open' || record.breaker.probe) continue;
      let best = null;
      for (const lane of lanes.values()) { const next = pick(lane, key); if (next && (!best || next.waiter.priority < best.waiter.priority || (next.waiter.priority === best.waiter.priority && next.waiter.seq < best.waiter.seq))) best = next; }
      if (best) admit(best.waiter, 'probe');
    }
    for (const lane of lanes.values()) for (;;) { const next = pick(lane); if (!next) break; admit(next.waiter, next.how); }
    for (const key of hosts.keys()) wake(key);
  }
  function acquire(profileOrKey, laneName, options = {}) {
    const lane = lanes.get(laneName);
    if (!lane) return Promise.reject(failure('invalid_lane', 'Unknown SSH lane ' + laneName));
    let key; try { key = keyOf(profileOrKey); } catch (e) { return Promise.reject(e); }
    const { signal } = options, wanted = Math.max(0, Number(options.bytes) || 0), priority = priorityOf(options.priority);
    return new Promise((resolve, reject) => {
      if (disposed || signal?.aborted) return reject(failure('ssh_cancelled', 'SSH operation cancelled'));
      // A transfer larger than the whole budget can never be admitted, so it is not made to wait for its timeout.
      if (lane.name === 'bulk' && (wanted > limits.bytes.host || wanted > limits.bytes.global)) { lane.rejected++; return reject(failure('ssh_queue_full', 'The transfer is larger than the SSH byte budget')); }
      if (breakerState(key) === 'open' && !waitsForBreaker({ lane, priority, waitOnBreaker: options.waitOnBreaker })) { lane.rejected++; return reject(failure('remote_host_circuit_open', CIRCUIT_OPEN)); }
      if (lane.queued >= lane.def.queue) { lane.rejected++; return reject(failure('ssh_queue_full', 'Too many SSH operations are waiting to start')); }
      host(key, true);
      let bucket = lane.hosts.get(key); if (!bucket) { bucket = { inflight: 0, waiters: [], served: ++order }; lane.hosts.set(key, bucket); }
      const waiter = { key, lane, priority, seq: ++order, bytes: wanted, maxHoldMs: options.maxHoldMs, waitOnBreaker: options.waitOnBreaker === true, signal, called: now(), resolve, reject, stop: null, timer: null };
      waiter.stop = () => { drop(waiter, failure('ssh_cancelled', 'SSH operation cancelled')); };
      bucket.waiters.push(waiter); lane.queued++;
      signal?.addEventListener('abort', waiter.stop, { once: true });
      if (limits.queueTimeoutMs > 0) waiter.timer = later(() => drop(waiter, failure('ssh_queue_timeout', 'SSH operation was not admitted within ' + limits.queueTimeoutMs + ' ms')), limits.queueTimeoutMs);
      pump();
    });
  }
  // Only a connection-phase failure is recorded: `ssh_timeout`, `ssh_connection_failed` or `ssh_authentication_failed`.
  function reportFailure(profileOrKey, code) {
    if (!CONNECTION_FAILURES.has(code)) return false;
    const key = keyOf(profileOrKey), state = host(key, true).breaker, time = now();
    prune(state, time); state.failures.push(time); if (state.probe) state.reported = true;
    if (state.state === 'half-open' || (state.state === 'closed' && state.failures.length >= limits.breaker.failures)) trip(key, time);
    return true;
  }
  // A connection was established: the breaker closes and the count of failures starts again.
  function reportSuccess(profileOrKey) {
    const record = host(keyOf(profileOrKey)); if (!record) return;
    const state = record.breaker; state.failures = []; state.openings = 0; if (state.probe) state.reported = true;
    if (state.state !== 'closed') { state.state = 'closed'; state.coolDownUntil = 0; cancel(record.timer); record.timer = null; logger?.info?.('SSH circuit closed for %s: a connection was established', record.key); pump(); }
  }
  // Every waiter is refused; what has started goes on, and its release still counts.
  function shutdown() {
    if (disposed) return; disposed = true;
    for (const lane of lanes.values()) for (const bucket of lane.hosts.values()) for (const waiter of [...bucket.waiters]) drop(waiter, failure('ssh_cancelled', 'SSH scheduler has shut down'));
    for (const timer of timers) clearTimeout(timer); timers.clear(); for (const record of hosts.values()) record.timer = null;
  }
  function metrics() {
    const out = { ssh: { ...counts }, lanes: {}, bytes: { inflight: bytes.inflight, peak: bytes.peak, reserved: bytes.reserved }, hosts: {} };
    for (const lane of lanes.values()) out.lanes[lane.name] = { admitted: lane.admitted, rejected: lane.rejected, inflight: lane.global, queued: lane.queued, queueMs: lane.waits.summary() };
    for (const [key, record] of hosts) { prune(record.breaker, now()); const state = breakerState(key); out.hosts[key] = { breaker: state, failures: record.breaker.failures.length, coolDownMs: state === 'open' ? Math.max(0, record.breaker.coolDownUntil - now()) : 0 }; }
    return out;
  }
  // What one lane holds and waits for, per host: the reconnect gate reports its own shape from this.
  function laneUsage(laneName) {
    const lane = lanes.get(laneName), hostsOut = {};
    if (lane) for (const [key, bucket] of lane.hosts) hostsOut[key] = { inflight: bucket.inflight, queued: bucket.waiters.length };
    return { inflight: lane?.global ?? 0, queued: lane?.queued ?? 0, hosts: hostsOut };
  }
  return { acquire, failure: reportFailure, success: reportSuccess, state: breakerState, metrics, laneUsage, shutdown,
    count(name) { if (SSH_COUNTS.includes(name)) counts[name]++; } };
}
