/** The Host's global idle LRU for the facades it keeps attached (lib/durable-session.js).
 *
 * A facade holds an SSH link, its recent events and its subscriptions for as long as the Host keeps it, and until now
 * only the person closing a Session, a side conversation being hidden, or the Host stopping let one go. A conversation
 * whose tab was closed kept its link for good; a hundred of them kept a hundred SSH processes and a hundred event
 * buffers, however few were being looked at.
 *
 * This keeps them under a bound. Every sweep looks at each facade the runtime still holds and asks it `idleState()`.
 * One that is safe to let go — no attach, turn, operation or fork in flight, nothing waiting for the person, no journal
 * write still settling and no open client stream holding it — and has been so since an earlier sweep counts as idle.
 * The least recently used idle facades are let go while there are more than `maxEntries`, and every idle facade once it
 * has been idle for `idleMs`. Letting go is the runtime's own `detach`: the link closes, the facade's memory is released
 * and its record says why it was let go; nothing is removed and the remote owner is not touched. The next access resumes
 * the Session through the path every detached Session already takes.
 *
 * A facade that is never safe — busy, held by an open stream, or one without an `idleState` — is never let go, so
 * `maxEntries` bounds what can be reclaimed, not the number of facades itself.
 */
export const IDLE_LRU_MAX_ENTRIES = 64;
export const IDLE_LRU_IDLE_MS = 30 * 60_000;
export const IDLE_LRU_SWEEP_MS = 60_000;
export const IDLE_LRU_REASON = 'idle-lru';

// A facade that cannot say (one that is not a durable facade) is never let go.
const stateOf = (isSafeIdle, session) => {
  try {
    const state = isSafeIdle(session);
    return state && typeof state === 'object' ? { safe: state.safe === true, reasons: Array.isArray(state.reasons) ? state.reasons : [] } : { safe: false, reasons: ['unknown'] };
  } catch { return { safe: false, reasons: ['error'] }; }
};
const positive = (value, fallback, integer) => integer ? Number.isSafeInteger(value) && value > 0 ? value : fallback : Number.isFinite(value) && value >= 0 ? value : fallback;

/**
 * @param sessions() the runtime's attached facades as a Map of id to facade; read at every sweep, never kept.
 * @param detach(id, reason) the runtime's detach of one facade; what letting go is.
 * @param isSafeIdle(session) answers `{ safe, reasons }` for a facade; the default is the facade's own `idleState()`.
 * @param maxEntries facades kept attached before the least recently used idle ones are let go.
 * @param idleMs how long a facade must have been idle before it is let go, however few are attached.
 * @param sweepMs how often to look; 0 for a LRU the caller sweeps itself.
 */
export function createIdleLru({ sessions, detach, isSafeIdle = session => typeof session?.idleState === 'function' ? session.idleState() : null, maxEntries = IDLE_LRU_MAX_ENTRIES, idleMs = IDLE_LRU_IDLE_MS,
  sweepMs = IDLE_LRU_SWEEP_MS, now = () => performance.now(), setInterval: schedule = globalThis.setInterval, clearInterval: unschedule = globalThis.clearInterval, logger } = {}) {
  if (typeof sessions !== 'function' || typeof detach !== 'function' || typeof isSafeIdle !== 'function') throw new TypeError('An idle LRU needs the runtime\'s sessions, its detach and an idle test');
  const limit = positive(maxEntries, IDLE_LRU_MAX_ENTRIES, true), idleFor = positive(idleMs, IDLE_LRU_IDLE_MS, false), every = positive(sweepMs, 0, false);
  // Every facade the runtime held at the last sweep: when it was last busy or touched, and since which sweep it has been idle.
  const entries = new Map();
  const counts = { sweeps: 0, touched: 0, evictions: 0, capacityEvictions: 0, idleEvictions: 0, evictionFailures: 0, sweepFailures: 0 };
  let blocked = {}, timer = null, disposed = false, inflight = null;

  // What the runtime holds now: a facade seen for the first time starts as recently used and not yet idle; one it no
  // longer holds, whoever let go of it, is forgotten.
  function reconcile() {
    const live = sessions();
    let added = 0, removed = 0;
    for (const id of live.keys()) if (!entries.has(id)) { entries.set(id, { lastUsed: now(), idleSince: null, safe: false }); added++; }
    for (const id of [...entries.keys()]) if (!live.has(id)) { entries.delete(id); removed++; }
    return { added, removed };
  }

  // The Host is using this facade right now: it counts as used at this moment and is not idle until a later sweep says so.
  function touch(id) {
    const entry = entries.get(String(id));
    if (disposed || !entry) return false;
    counts.touched++;
    entry.lastUsed = now(); entry.idleSince = null; entry.safe = false;
    return true;
  }

  async function sweep() {
    if (disposed) return { evicted: [], failed: 0, entries: 0, added: 0, removed: 0 };
    if (inflight) return inflight;
    const run = async () => {
      const { added, removed } = reconcile(), at = now(), held = {}, live = sessions();
      for (const [id, entry] of entries) {
        const state = stateOf(isSafeIdle, live.get(id));
        entry.safe = state.safe;
        if (state.safe) { if (entry.idleSince === null) entry.idleSince = at; }
        else {
          // Busy now: used now, and its idle time starts over once it is safe again.
          entry.idleSince = null; entry.lastUsed = at;
          for (const reason of state.reasons) held[reason] = (held[reason] || 0) + 1;
        }
      }
      blocked = held;
      counts.sweeps++;
      // Least recently used first.
      const idle = [...entries].filter(([, entry]) => entry.safe).sort((left, right) => left[1].lastUsed - right[1].lastUsed);
      const victims = new Map();
      for (const [id] of idle) if (entries.size - victims.size > limit) victims.set(id, 'capacity');
      for (const [id, entry] of idle) if (!victims.has(id) && at - entry.idleSince >= idleFor) victims.set(id, 'idle');
      const evicted = [];
      const results = await Promise.allSettled([...victims].map(([id, why]) => {
        entries.delete(id); // let go of once, whatever comes of it; the next sweep sees what the runtime still holds
        return Promise.resolve().then(() => detach(id, IDLE_LRU_REASON)).then(() => {
          counts.evictions++; counts[why === 'capacity' ? 'capacityEvictions' : 'idleEvictions']++;
          evicted.push(id);
        });
      }));
      for (const result of results) if (result.status === 'rejected') {
        counts.evictionFailures++;
        logger?.warn?.('[dsh-remote-ssh] idle LRU could not let go of a facade: %s', result.reason?.message || result.reason);
      }
      return { evicted, failed: results.filter(result => result.status === 'rejected').length, entries: entries.size, added, removed };
    };
    const pending = inflight = run();
    try { return await pending; }
    catch (error) { counts.sweepFailures++; throw error; }
    finally { if (inflight === pending) inflight = null; }
  }

  if (every > 0) {
    timer = schedule(() => { sweep().catch(error => logger?.warn?.('[dsh-remote-ssh] idle LRU sweep failed: %s', error?.message || error)); }, every);
    timer?.unref?.();
  }

  return {
    touch, reconcile, sweep,
    // Real counts only: what was seen, touched and let go, and what kept the other facades at the last sweep.
    metrics() { return { entries: entries.size, maxEntries: limit, idleMs: idleFor, ...counts, blocked: { ...blocked }, disposed }; },
    // Stops the sweeps, forgets every facade and lets a sweep still letting go of facades finish first.
    async dispose() {
      if (disposed) return;
      disposed = true;
      if (timer !== null) { unschedule(timer); timer = null; }
      entries.clear();
      if (inflight) await inflight.catch(() => {});
    },
  };
}
