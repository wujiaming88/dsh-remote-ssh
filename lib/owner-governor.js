/** Resident owner/Agent governance for the Host: which idle owners are asked to sleep, the resident quotas, the
 * wake permits and the retry jitter (design: notes/remote-architecture-impl/03-sleeping.md §4.5, §6).
 *
 * Sleeping is a protocol. An owner ends itself only after it has proved that it is idle and has persisted
 * `sleep.json` (lib/durable-broker.js `hibernate`); nothing here ends a process, by age or by quota. This decides
 * whom to ask and when, and asks through the injected `hibernate(record, session)`, which resolves with `ok`,
 * `not_idle` or `unsupported` (or an object carrying either as `result` or `code`) and rejects for a failure; an
 * owner that answers `method_forbidden` has no protocol and is not asked again until its epoch changes.
 *
 * Residents. A record whose owner locator exists (`remoteExecution.epoch`) and that is neither sleeping, closed,
 * in error nor lost has, as far as the Host knows, a process on its host. One the runtime holds a facade for is
 * attached; one it does not hold is unverified — the Host has not looked, and never attaches just to look. Both
 * count towards the quotas; only an attached one can be asked, because asking is a call over its link.
 *
 * A sweep asks the least recently used candidates first (by the record's `updatedAt`, refreshed by every
 * persistence): an attached facade that is safe to let go (`idleState().safe`, lib/durable-session.js), whose Agent
 * is on the allow-list, that has completed `minPromptedTurns` prompted turns (`countTurns(record)`), that has been
 * idle for `idleMs` and that holds no fork reservation. On one host the asks take turns, `hibernateSpacingMs` apart
 * at least; the sweep's own period is jittered by a fifth so that Hosts do not sweep in step. A quota over its
 * limit only asks for a sweep (soft) or refuses a new remote Session (hard); either way every resident owner is
 * left alone until it is idle.
 */
import { error } from './ssh.js';
import { normalizeOwnerSleep, ownerSleepDefaults } from './config.js';

export const OWNER_SLEEP_SWEEP_JITTER = 0.2;
export const WAKE_PERMIT_MAX_HOLD_MS = 120_000;
export const HIBERNATION_RESULTS = Object.freeze(['ok', 'not_idle', 'failed', 'unsupported']);
const SLEEPING = 'sleeping', CLOSED = 'closed', ERROR = 'error', LOST = 'lost', ATTACHED = 'attached', UNVERIFIED = 'unverified';
const zeroed = () => Object.fromEntries(HIBERNATION_RESULTS.map(result => [result, 0]));
const resultOf = value => HIBERNATION_RESULTS.includes(value) ? value : HIBERNATION_RESULTS.includes(value?.result) ? value.result : HIBERNATION_RESULTS.includes(value?.code) ? value.code : 'ok';
const abortReason = signal => signal?.reason ?? Object.assign(new Error('Wake wait aborted'), { code: 'aborted' });
const stoppedReason = () => error('owner_governor_stopped', 'The owner governor is stopped');

/** What a record is to the Host right now; null when no owner was ever started for it. */
function classify(record, session) {
  const remote = session?.remoteExecution ?? record.remoteExecution;
  if (!remote?.epoch) return null;
  if (remote.sleeping === true) return SLEEPING;
  const status = session?.status ?? record.status;
  if (record.closedAt || remote.taskStatus === 'closed' || status === 'closed') return CLOSED;
  if (remote.taskStatus === 'error' || status === 'error') return ERROR;
  if (remote.persistenceError || remote.outcome === 'unknown') return LOST;
  return session ? ATTACHED : UNVERIFIED;
}

/**
 * @param runtime the ACP runtime: `get(id)` answers the attached facade or null, `store.list()` every record.
 * @param configuration answers `snapshot().ownerSleep`; a missing or unreadable one means the defaults.
 * @param sessionBackend(dshSessionId, { capture }) places a record that does not name its host, as pre-attach does.
 * @param hibernate(record, session) asks the attached owner to sleep; see the header for what it answers.
 * @param countTurns(record) answers the prompted turns the journal of a record shows as completed.
 * @param now the wall clock in milliseconds (a record's `updatedAt` is wall clock too).
 */
export function createOwnerGovernor({ runtime, configuration, sessionBackend, logger, now = Date.now, setInterval: scheduleInterval = globalThis.setInterval, clearInterval: unschedule = globalThis.clearInterval,
  setTimeout: scheduleTimeout = globalThis.setTimeout, clearTimeout: unscheduleTimeout = globalThis.clearTimeout, hibernate, countTurns, rand = Math.random, maxHoldMs = WAKE_PERMIT_MAX_HOLD_MS } = {}) {
  if (typeof runtime?.get !== 'function' || typeof runtime?.store?.list !== 'function') throw new TypeError('An owner governor needs the runtime\'s records and facades');
  if (typeof hibernate !== 'function' || typeof countTurns !== 'function') throw new TypeError('An owner governor needs how to ask an owner to sleep and how to count its turns');
  const warn = (message, failure) => logger?.warn?.('[dsh-remote-ssh] %s: %s', message, failure?.message || failure);
  // The settings as saved, read at every use; an unreadable configuration never stops a wake or a sweep.
  const settings = () => { try { return normalizeOwnerSleep(configuration?.snapshot?.().ownerSleep); } catch { return ownerSleepDefaults(); } };
  const hostKeyOf = profile => typeof profile === 'string' ? profile : String(profile?.id ?? profile?.profileId ?? '');
  const counts = { sweeps: 0, quotaRejections: 0, hibernations: zeroed() };
  const wake = { acquired: 0, timedOut: 0 };
  // Each host's asks take turns in `queues`; `lastAsk` is when its last ask started, which the next one keeps away from.
  const queues = new Map(), lastAsk = new Map(), unsupported = new Set(), waiting = new Set();
  const waiters = [], held = new Map();
  let heldTotal = 0, timer = null, inflight = null, stopped = false, stopping = null;

  // Every resident record with its facade (or null) and its host as the record names it.
  function collect() {
    const resident = []; let sleeping = 0;
    for (const record of runtime.store.list()) {
      const session = runtime.get(record.id) || null, kind = classify(record, session);
      if (kind === SLEEPING) sleeping++;
      if (kind === ATTACHED || kind === UNVERIFIED) resident.push({ record, session, kind, host: String(record.profileId ?? '') });
    }
    return { resident, sleeping };
  }
  // A record that names no host is placed through its Session; one that cannot be placed is grouped with the others like it.
  async function place(entry) {
    if (entry.host || typeof sessionBackend !== 'function' || !entry.record.dshSessionId) return;
    try { entry.host = String((await sessionBackend(entry.record.dshSessionId, { capture: false }))?.workspace?.profileId ?? ''); }
    catch { /* not placed */ }
  }
  // Whether an attached owner may be asked now; answers the facade to ask, or null. Asked again right before the ask.
  async function eligible(entry, config, at) {
    const session = runtime.get(entry.record.id);
    if (!session || typeof session.idleState !== 'function') return null;
    const remote = session.remoteExecution ?? entry.record.remoteExecution;
    if (!config.autoAgents.includes(entry.record.agent) || session.forking || session.remoteForkReservation || unsupported.has(entry.record.id + ':' + remote?.epoch)) return null;
    let turns, state;
    try { turns = await countTurns(entry.record); state = session.idleState(); }
    catch { return null; }
    if (!(turns >= config.minPromptedTurns) || !(at - (Number(entry.record.updatedAt) || 0) >= config.idleMs) || state?.safe !== true) return null;
    return session;
  }
  async function ask(record, session) {
    try { return resultOf(await hibernate(record, session)); }
    catch (failure) {
      if (failure?.code === 'method_forbidden') return 'unsupported';
      warn('owner hibernation failed (' + record.id + ')', failure);
      return 'failed';
    }
  }
  // Waits until the host's spacing since its last ask has passed; ends at once when the governor stops.
  function spacing(host, ms) {
    const remaining = ms - (now() - (lastAsk.get(host) ?? -Infinity));
    if (!(remaining > 0)) return Promise.resolve();
    return new Promise(resolve => {
      const done = () => { waiting.delete(done); unscheduleTimeout(handle); resolve(); };
      const handle = scheduleTimeout(done, remaining);
      waiting.add(done);
    });
  }
  function onHost(host, task) {
    const run = (queues.get(host) || Promise.resolve()).catch(() => {}).then(task);
    queues.set(host, run);
    run.finally(() => { if (queues.get(host) === run) queues.delete(host); }).catch(() => {});
    return run;
  }
  async function askLater(entry, config) {
    if (stopped) return 'stopped';
    await spacing(entry.host, config.hibernateSpacingMs);
    if (stopped) return 'stopped';
    const session = await eligible(entry, config, now());
    if (!session) return 'skipped';
    lastAsk.set(entry.host, now());
    const result = await ask(entry.record, session);
    counts.hibernations[result]++;
    if (result === 'unsupported') unsupported.add(entry.record.id + ':' + (session.remoteExecution?.epoch ?? entry.record.remoteExecution?.epoch));
    return result;
  }
  async function sweep() {
    if (stopped) return { residents: 0, candidates: 0, hibernated: [], results: {}, stopped: true };
    if (inflight) return inflight;
    const run = async () => {
      const config = settings(), summary = { residents: 0, candidates: 0, hibernated: [], results: { ...zeroed(), skipped: 0, stopped: 0 } };
      if (!config.enabled) return { ...summary, disabled: true };
      counts.sweeps++;
      const { resident } = collect();
      await Promise.all(resident.map(place));
      summary.residents = resident.length;
      const at = now(), candidates = [];
      for (const entry of resident) if (entry.kind === ATTACHED && await eligible(entry, config, at)) candidates.push(entry);
      candidates.sort((left, right) => (Number(left.record.updatedAt) || 0) - (Number(right.record.updatedAt) || 0));
      summary.candidates = candidates.length;
      // Each host's asks take their turns in its own queue; one host does not wait for another.
      const outcomes = await Promise.all(candidates.map(entry => onHost(entry.host, () => askLater(entry, config))));
      outcomes.forEach((result, index) => { summary.results[result]++; if (result === 'ok') summary.hibernated.push(candidates[index].record.id); });
      return summary;
    };
    const pending = inflight = run();
    try { return await pending; }
    finally { if (inflight === pending) inflight = null; }
  }
  function take(waiter) {
    const index = waiters.indexOf(waiter);
    if (index < 0) return false;
    waiters.splice(index, 1); waiter.signal?.removeEventListener('abort', waiter.stop);
    return true;
  }
  function grant(waiter) {
    let released = false;
    heldTotal++; held.set(waiter.host, (held.get(waiter.host) || 0) + 1); wake.acquired++;
    const release = () => {
      if (released) return;
      released = true; unscheduleTimeout(handle);
      heldTotal--; const left = (held.get(waiter.host) || 1) - 1; if (left) held.set(waiter.host, left); else held.delete(waiter.host);
      admitWaiters();
    };
    // A wake that never reports back must not keep the host's lane closed for good.
    const handle = scheduleTimeout(() => { wake.timedOut++; release(); }, maxHoldMs);
    waiter.resolve(release);
  }
  // The first waiting wakes whose host and the whole Host have a free permit go, in the order they asked.
  function admitWaiters() {
    const { wakeConcurrencyPerHost: perHost, wakeConcurrencyGlobal: total } = settings();
    for (const waiter of [...waiters]) {
      if (perHost > 0 && (held.get(waiter.host) || 0) >= perHost || total > 0 && heldTotal >= total) continue;
      take(waiter); grant(waiter);
    }
  }
  // Resolves release() once the host and the Host have a wake free; rejects when the signal aborts or the governor stops.
  function wakePermit(profile, { signal } = {}) {
    if (stopped) return Promise.reject(stoppedReason());
    if (signal?.aborted) return Promise.reject(abortReason(signal));
    return new Promise((resolve, reject) => {
      const waiter = { host: hostKeyOf(profile), resolve, reject, signal, stop: null };
      waiter.stop = () => { if (take(waiter)) reject(abortReason(signal)); };
      signal?.addEventListener('abort', waiter.stop, { once: true });
      waiters.push(waiter);
      admitWaiters();
    });
  }
  // A new remote Session on a host. Over a quota: a hard one refuses it, a soft one asks for a sweep; nothing is ended.
  async function admit(profile) {
    const host = hostKeyOf(profile);
    if (!host) throw new TypeError('A remote Session is admitted on a host: pass its profile');
    const config = settings();
    if (!config.enabled) return { ok: true, host, disabled: true };
    const { resident } = collect();
    await Promise.all(resident.map(place));
    const perHost = resident.filter(entry => entry.host === host).length, global = resident.length;
    const overHost = config.residentOwnersPerHost > 0 && perHost >= config.residentOwnersPerHost, overGlobal = config.residentOwnersGlobal > 0 && global >= config.residentOwnersGlobal;
    if (!overHost && !overGlobal) return { ok: true, host, perHost, global };
    if (!config.hardQuota) {
      sweep().catch(failure => warn('owner sweep failed', failure));
      return { ok: true, host, perHost, global, soft: true };
    }
    counts.quotaRejections++;
    throw Object.assign(error('resident_quota_exceeded', 'Too many remote owners are resident on ' + host + ': ' + perHost + ' of ' + config.residentOwnersPerHost + ' per host, ' + global + ' of ' + config.residentOwnersGlobal + ' in all. Close a conversation, or let an idle one fall asleep.'), { host, perHost, global });
  }
  // A retry or reconnect delay spread around its base by the configured jitter (0.25: three quarters to one and a quarter).
  function jitteredDelay(ms, jitter = settings().wakeRetryJitter) {
    const base = Number(ms), spread = Math.min(1, Math.max(0, Number(jitter) || 0));
    if (!(base > 0)) return 0;
    const unit = Math.min(1, Math.max(0, Number(rand()) || 0));
    return Math.round(base * (1 + (unit * 2 - 1) * spread));
  }
  function schedule() {
    if (stopped) { timer = null; return; }
    const period = jitteredDelay(settings().sweepIntervalMs, OWNER_SLEEP_SWEEP_JITTER);
    if (!(period > 0)) { timer = null; return; }
    timer = scheduleInterval(() => {
      // Every period is drawn again, so the sweeps of one Host keep no fixed rhythm.
      unschedule(timer); schedule();
      sweep().catch(failure => warn('owner sweep failed', failure));
    }, period);
    timer?.unref?.();
  }
  function metrics() {
    const attached = {}; let sleeping = 0, unverified = 0;
    for (const record of runtime.store.list()) {
      const session = runtime.get(record.id), kind = classify(record, session);
      if (session) { const state = session.status || 'unknown'; attached[state] = (attached[state] || 0) + 1; }
      if (kind === SLEEPING) sleeping++;
      else if (kind === UNVERIFIED) unverified++;
    }
    // Real counts only: what is attached (by the facade's status), sleeping or unverified now, and what was asked, swept, refused and permitted so far.
    return { attached, sleeping, resident_unverified: unverified, hibernations_total: { ...counts.hibernations }, sweeps: counts.sweeps, quota_rejections: counts.quotaRejections,
      wake_permits: { acquired: wake.acquired, held: heldTotal, waiting: waiters.length, timedOut: wake.timedOut } };
  }
  // Stops the sweeps and lets an ask still in flight finish before the runtime's links go.
  function stop() {
    if (stopping) return stopping;
    stopped = true;
    stopping = (async () => {
      if (timer !== null) { unschedule(timer); timer = null; }
      for (const done of [...waiting]) done();
      const reason = stoppedReason();
      for (const waiter of [...waiters]) if (take(waiter)) waiter.reject(reason);
      if (inflight) await inflight.catch(() => {});
      await Promise.allSettled([...queues.values()]);
    })();
    return stopping;
  }
  return {
    start() { if (stopped || timer !== null) return; schedule(); },
    sweep, admit, wakePermit, jitteredDelay, metrics, stop,
  };
}
