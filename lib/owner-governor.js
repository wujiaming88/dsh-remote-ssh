/** Resident owner/Agent governance for the Host: which idle owners are asked to sleep, the resident quotas, the
 * wake permits and the retry jitter (design: notes/remote-architecture-impl/03-sleeping.md §4.5, §6).
 *
 * Sleeping is a protocol. An owner ends itself only after it has proved that it is idle and has persisted
 * `sleep.json` (lib/durable-broker.js `hibernate`); nothing here ends a process, by age or by quota. This decides
 * whom to ask and when, and asks through the injected `hibernate(record, session)`, which resolves with `ok`,
 * `not_idle` or `unsupported` (or an object carrying either as `result` or `code`) and rejects for a failure; an
 * owner that answered `method_forbidden` has no protocol and is not asked again until its epoch changes.
 *
 * Residents. A record whose owner locator exists (`remoteExecution.epoch`) and that is neither sleeping, closed,
 * in error nor lost has, as far as the Host knows, a process on its host. One the runtime holds a facade for is
 * attached; one it does not hold is unverified — the Host has not looked. Both count towards the quotas; only an
 * attached one can be asked, because asking is a call over its link.
 *
 * Looking. After a Host restarts every owner is unverified, and none would ever be asked until someone opened it.
 * So a sweep also looks at a few of them per host: through the injected `attach(record)` (the runtime resumes the
 * record without waking a sleeping owner), judged as any attached one is, asked to sleep when it may be let go and
 * otherwise let go at once through the injected `release(record, session)`, so that looking never leaves a facade
 * attached — except one someone holds, which is theirs. Nothing here ends an owner or wakes a sleeping one.
 *
 * A sweep asks the least recently used candidates first (by the record's `updatedAt`, refreshed by every
 * persistence): an attached facade that is safe to let go (`idleState().safe`, lib/durable-session.js), whose Agent
 * is on the allow-list, that has completed `minPromptedTurns` prompted turns (`countTurns(record)`), that has been
 * idle for `idleMs` and that holds no fork reservation. An unverified record is looked at under the same conditions
 * once it has been idle for a sweep interval more, so that the sweep past its idle time had its chance to find it
 * attached first. On one host the asks and the looks take turns, `hibernateSpacingMs` apart at least; the sweep's own
 * period is jittered by a fifth so that Hosts do not sweep in step. A quota over its limit only asks for a sweep
 * (soft) or refuses a new remote Session (hard); either way every resident owner is left alone until it is idle.
 */
import { error } from './ssh.js';
import { normalizeOwnerSleep, ownerSleepDefaults } from './config.js';

export const OWNER_SLEEP_SWEEP_JITTER = 0.2;
// A sweep looks at this many resident records, then gives the event loop a turn before the next group: every look reads
// a record's ledger from disk, and a Host with hundreds of records is not held up for all of them in a row.
export const OWNER_SLEEP_SWEEP_GROUP = 16;
export const WAKE_PERMIT_MAX_HOLD_MS = 120_000;
export const VERIFY_PER_SWEEP_PER_HOST = 2;
export const HIBERNATION_RESULTS = Object.freeze(['ok', 'not_idle', 'failed', 'unsupported']);
const SLEEPING = 'sleeping', CLOSED = 'closed', ERROR = 'error', LOST = 'lost', ATTACHED = 'attached', UNVERIFIED = 'unverified';
const zeroed = () => Object.fromEntries(HIBERNATION_RESULTS.map(result => [result, 0]));
const resultOf = value => HIBERNATION_RESULTS.includes(value) ? value : HIBERNATION_RESULTS.includes(value?.result) ? value.result : HIBERNATION_RESULTS.includes(value?.code) ? value.code : 'ok';
const abortReason = signal => signal?.reason ?? Object.assign(new Error('Wake wait aborted'), { code: 'aborted' });
const stoppedReason = () => error('owner_governor_stopped', 'The owner governor is stopped');
const byAge = (left, right) => (Number(left.record.updatedAt) || 0) - (Number(right.record.updatedAt) || 0);

/** What a record is to the Host right now; null when no owner was ever started for it. */
function classify(record, session) {
  const remote = session?.remoteExecution ?? record.remoteExecution;
  if (!remote?.epoch) return null;
  // The old receipt does not prove that a replacement launched later is also asleep.
  if (Object.hasOwn(remote, 'wakeIntent')) return null;
  if (remote.sleeping === true) return SLEEPING;
  const status = session?.status ?? record.status;
  if (record.closedAt || remote.taskStatus === 'closed' || status === 'closed') return CLOSED;
  if (remote.taskStatus === 'error' || status === 'error') return ERROR;
  if (remote.persistenceError || remote.outcome === 'unknown') return LOST;
  return session ? ATTACHED : UNVERIFIED;
}

/**
 * @param runtime the ACP runtime: `get(id)` answers the attached facade or null, `store.list()` every record.
 * @param configuration answers `ownerSleep()` or the older `snapshot().ownerSleep`; an unreadable one means the defaults.
 * @param sessionBackend(dshSessionId, { capture }) places a record that does not name its host, as pre-attach does.
 * @param hibernate(record, session) asks the attached owner to sleep; see the header for what it answers.
 * @param countTurns(record) answers the prompted turns the journal of a record shows as completed.
 * @param attach(record) attaches an unverified record without waking a sleeping owner (the runtime's resume with
 *   `wake: false`) and answers its facade; `release(record, session)` lets go of it again (the runtime's detach).
 *   A Host that gives neither never looks; at most `verifyPerSweepPerHost` records per host are looked at per sweep.
 * @param now the wall clock in milliseconds (a record's `updatedAt` is wall clock too).
 * @param monotonicNow the monotonic clock in milliseconds for wake permit deadlines.
 */
export function createOwnerGovernor({ runtime, configuration, sessionBackend, logger, now = Date.now, setInterval: scheduleInterval = globalThis.setInterval, clearInterval: unschedule = globalThis.clearInterval,
  setTimeout: scheduleTimeout = globalThis.setTimeout, clearTimeout: unscheduleTimeout = globalThis.clearTimeout, setImmediate: yieldTurn = globalThis.setImmediate, hibernate, countTurns, attach, release, inspectDetached,
  verifyPerSweepPerHost = VERIFY_PER_SWEEP_PER_HOST, rand = Math.random, maxHoldMs = WAKE_PERMIT_MAX_HOLD_MS, monotonicNow = () => performance.now() } = {}) {
  if (typeof runtime?.get !== 'function' || typeof runtime?.store?.list !== 'function') throw new TypeError('An owner governor needs the runtime\'s records and facades');
  if (typeof hibernate !== 'function' || typeof countTurns !== 'function') throw new TypeError('An owner governor needs how to ask an owner to sleep and how to count its turns');
  // Looking needs both how to attach a record and how to let it go again: one without the other would leave facades attached.
  const looking = typeof attach === 'function' && typeof release === 'function';
  const inspecting = typeof inspectDetached === 'function';
  if (!looking && (attach !== undefined || release !== undefined)) throw new TypeError('An owner governor looks at an unverified owner through both attach and release');
  if (!Number.isSafeInteger(verifyPerSweepPerHost) || verifyPerSweepPerHost < 0) throw new TypeError('The looks per host and sweep are a count of zero or more');
  const warn = (message, failure) => logger?.warn?.('[dsh-remote-ssh] %s: %s', message, failure?.message || failure);
  // The settings as saved, read at every use; an unreadable configuration never stops a wake or a sweep.
  const settings = () => { try { return normalizeOwnerSleep(configuration?.ownerSleep?.() ?? configuration?.snapshot?.().ownerSleep); } catch { return ownerSleepDefaults(); } };
  const hostKeyOf = profile => typeof profile === 'string' ? profile : String(profile?.id ?? profile?.profileId ?? '');
  const counts = { sweeps: 0, quotaRejections: 0, hibernations: zeroed(), verify: { verified: 0, verifyFailed: 0, hibernatedAfterVerify: 0 } };
  const wake = { acquired: 0, timedOut: 0 };
  // Each host's asks take turns in `queues`; `lastAsk` is when its last ask started, which the next one keeps away from.
  const queues = new Map(), lastAsk = new Map(), unsupported = new Set(), waiting = new Set();
  const verificationOrder = new Map(); let verificationSequence = 0;
  const waiters = [], held = new Map();
  let heldTotal = 0, timer = null, inflight = null, stopped = false, stopping = null;

  // Every resident record with its facade (or null) and its host as the record names it.
  function collect() {
    const resident = [], unresolved = []; let sleeping = 0;
    for (const record of runtime.store.list()) {
      const session = runtime.get(record.id) || null, kind = classify(record, session);
      if (kind === SLEEPING) sleeping++;
      if (kind === ATTACHED || kind === UNVERIFIED) resident.push({ record, session, kind, host: String(record.profileId ?? '') });
      else if (!session && kind === LOST) unresolved.push({ record, session, kind, host: String(record.profileId ?? '') });
    }
    return { resident, sleeping, unresolved };
  }
  // A record that names no host is placed through its Session; one that cannot be placed is grouped with the others like it.
  async function place(entry) {
    if (entry.host || typeof sessionBackend !== 'function' || !entry.record.dshSessionId) return;
    try { entry.host = String((await sessionBackend(entry.record.dshSessionId, { capture: false }))?.workspace?.profileId ?? ''); }
    catch { /* not placed */ }
  }
  // Whether a record may be asked to sleep on its own account: its Agent is on the allow-list, its owner has not answered
  // that it has no protocol (not until its epoch changes), it has completed `minPromptedTurns` prompted turns and it has
  // been idle for `idle` by its `updatedAt`. A turn count that cannot be read is no count.
  async function rested(entry, config, at, idle, session) {
    const record = entry.record;
    if (!config.autoAgents.includes(record.agent) || unsupported.has(record.id + ':' + (session?.remoteExecution ?? record.remoteExecution)?.epoch)) return false;
    let turns;
    try { turns = await countTurns(record); } catch { return false; }
    return turns >= config.minPromptedTurns && at - (Number(record.updatedAt) || 0) >= idle;
  }
  // The facade's idle state, or null when it has none to read or reading it fails.
  function idleStateOf(session) {
    if (typeof session?.idleState !== 'function') return null;
    try { return session.idleState(); } catch { return null; }
  }
  // Whether an attached owner may be asked now; answers the facade to ask, or null. Asked again right before the ask.
  async function eligible(entry, config, at) {
    const session = runtime.get(entry.record.id);
    if (typeof session?.idleState !== 'function' || session.forking || session.remoteForkReservation || !await rested(entry, config, at, config.idleMs, session)) return null;
    return idleStateOf(session)?.safe === true ? session : null;
  }
  // Whether an unverified record is looked at: awake and recoverable as `collect` classified it (a sleeping owner is
  // never looked at, for looking must not wake it), and otherwise an owner that may be asked — idle for a sweep
  // interval beyond `idleMs`, so that the sweep past its idle time had its chance to find it attached first.
  async function verifiable(entry, config, at) {
    return rested(entry, config, at, config.idleMs + config.sweepIntervalMs);
  }
  // Whether a facade a look attached may be asked: its owner awake and recoverable as the facade now tells it (one
  // found sleeping is let go, never asked), no fork on it or reserved for it, and safe to let go by its own account.
  function mayAsk(entry, session) {
    return classify(entry.record, session) === ATTACHED && !session.forking && !session.remoteForkReservation && idleStateOf(session)?.safe === true;
  }
  async function ask(record, session) {
    try { return resultOf(await hibernate(record, session)); }
    catch (failure) {
      if (failure?.code === 'method_forbidden') return 'unsupported';
      if (failure?.code === 'not_idle') return 'not_idle';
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
  // Lets go of the facade a look attached, with whatever the runtime holds for the record; one that cannot be let go is reported, never forced.
  async function letGoOf(entry, session) {
    try { await release(entry.record, session); }
    catch (failure) { warn('owner release failed (' + entry.record.id + ')', failure); }
  }
  // Looks at an unverified record on its host's turn. An attach that fails is counted, and whatever it left behind is let
  // go too; nothing is looked at twice in one sweep. A facade someone holds is left with them.
  async function verifyLater(entry, config) {
    if (stopped) return 'stopped';
    await spacing(entry.host, config.hibernateSpacingMs);
    if (stopped) return 'stopped';
    // Attached by someone else meanwhile (the person opened it): the next sweep asks for it as for any attached one.
    if (runtime.get(entry.record.id)) return 'skipped';
    verificationOrder.set(entry.record.id, ++verificationSequence);
    lastAsk.set(entry.host, now());
    if (inspecting && config.detachedIdleMs > 0) {
      try {
        const result = await inspectDetached(entry.record);
        if (result === 'skipped') return result;
        if (result === 'verified') { counts.verify.verified++; return result; }
      } catch (failure) { warn('owner observation failed (' + entry.record.id + ')', failure); }
      counts.verify.verifyFailed++; return 'verify_failed';
    }
    let session;
    try { session = await attach(entry.record); }
    catch (failure) { session = null; warn('owner verification failed (' + entry.record.id + ')', failure); }
    if (!session) { counts.verify.verifyFailed++; await letGoOf(entry, runtime.get(entry.record.id)); return 'verify_failed'; }
    counts.verify.verified++;
    let result = null;
    if (!stopped && mayAsk(entry, session)) { lastAsk.set(entry.host, now()); result = await ask(entry.record, session); counts.hibernations[result]++; }
    if (result === 'unsupported') unsupported.add(entry.record.id + ':' + (session.remoteExecution?.epoch ?? entry.record.remoteExecution?.epoch));
    // A hibernation lets go of the facade itself (the Host lets go once the owner sleeps); any other answer leaves that
    // to the look — unless someone holds the facade.
    if (result === 'ok') counts.verify.hibernatedAfterVerify++;
    else if (!idleStateOf(session)?.reasons?.includes('held')) await letGoOf(entry, session);
    return result ?? (stopped ? 'stopped' : 'verified');
  }
  async function sweep() {
    if (stopped) return { residents: 0, candidates: 0, verifying: 0, hibernated: [], results: {}, stopped: true };
    if (inflight) return inflight;
    const run = async () => {
      const config = settings(), summary = { residents: 0, candidates: 0, verifying: 0, hibernated: [], results: { ...zeroed(), skipped: 0, stopped: 0, verified: 0, verify_failed: 0 } };
      if (!config.enabled) return { ...summary, disabled: true };
      counts.sweeps++;
      const { resident, unresolved } = collect();
      const entries = inspecting && config.detachedIdleMs > 0 ? [...resident, ...unresolved] : resident;
      await Promise.all(entries.map(place));
      summary.residents = resident.length;
      const at = now(), candidates = [], unverified = [];
      for (const [index, entry] of entries.entries()) {
        if (entry.kind === ATTACHED) { if (await eligible(entry, config, at)) candidates.push(entry); }
        else if ((inspecting && config.detachedIdleMs > 0 || looking) && await verifiable(entry, config, at)) unverified.push(entry);
        if (index % OWNER_SLEEP_SWEEP_GROUP === OWNER_SLEEP_SWEEP_GROUP - 1) await new Promise(resolve => yieldTurn(resolve));
      }
      // Verification progress is not conversation activity. A failed oldest record must not monopolize a slot.
      const eligibleIds = new Set(unverified.map(entry => entry.record.id));
      for (const id of verificationOrder.keys()) if (!eligibleIds.has(id)) verificationOrder.delete(id);
      const looks = new Map();
      candidates.sort(byAge);
      unverified.sort((a, b) => (verificationOrder.get(a.record.id) || 0) - (verificationOrder.get(b.record.id) || 0) || byAge(a, b));
      const verifying = unverified.filter(entry => { const taken = looks.get(entry.host) || 0; if (taken >= verifyPerSweepPerHost) return false; looks.set(entry.host, taken + 1); return true; });
      summary.candidates = candidates.length; summary.verifying = verifying.length;
      // Each host's asks and looks take their turns in its own queue; one host does not wait for another.
      const outcomes = await Promise.all([...candidates.map(entry => onHost(entry.host, () => askLater(entry, config))), ...verifying.map(entry => onHost(entry.host, () => verifyLater(entry, config)))]);
      outcomes.forEach((result, index) => { summary.results[result]++; if (result === 'ok') summary.hibernated.push([...candidates, ...verifying][index].record.id); });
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
    const deadline = monotonicNow() + maxHoldMs;
    let ended;
    heldTotal++; held.set(waiter.host, (held.get(waiter.host) || 0) + 1); wake.acquired++;
    const finish = reason => {
      if (ended) return;
      ended = reason; unscheduleTimeout(handle);
      if (reason === 'expired') wake.timedOut++;
      heldTotal--; const left = (held.get(waiter.host) || 1) - 1; if (left) held.set(waiter.host, left); else held.delete(waiter.host);
      admitWaiters();
    };
    const release = () => finish('released');
    // Check synchronously at commit, even if the event loop has not yet run the expiry timer. This never interrupts a committed wake.
    release.assertUsable = () => {
      if (!ended && monotonicNow() >= deadline) finish('expired');
      if (ended === 'expired') throw error('wake_permit_expired', 'The wake permit has expired');
      if (ended) throw error('wake_permit_released', 'The wake permit has been released');
      if (stopped) throw stoppedReason();
      if (waiter.signal?.aborted) throw abortReason(waiter.signal);
    };
    // A wake that never reports back must not keep the host's lane closed for good.
    const handle = scheduleTimeout(() => finish('expired'), maxHoldMs);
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
    // Real counts only: what is attached (by the facade's status), sleeping or unverified now, and what was asked, swept,
    // refused and permitted so far — and what was looked at: attached to be judged, failed to attach, and put to sleep after a look.
    return { attached, sleeping, resident_unverified: unverified, hibernations_total: { ...counts.hibernations }, sweeps: counts.sweeps, quota_rejections: counts.quotaRejections,
      verifications: { ...counts.verify }, wake_permits: { acquired: wake.acquired, held: heldTotal, waiting: waiters.length, timedOut: wake.timedOut } };
  }
  // Stops the sweeps and lets an ask or a look still in flight finish before the runtime's links go.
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
