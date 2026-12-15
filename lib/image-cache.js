/** One read per image in progress, and a small remembrance of what was read, for the images the Host fetches from a
 * remote workspace (lib/output-images.js).
 *
 * Two things are kept apart on purpose. A read in progress is shared by every request that proves the same image —
 * the same profile, binding, Session, generation, turn, proof and path — so a page asking for one image many times at
 * once costs one connection, not many. What was read is kept in a small cache of bytes: a byte budget and a bound on
 * the number of entries, the least recently used gone first, and only for a short while.
 *
 * What this module never decides is whether a request may see an image. Each request authorizes on its own, proves
 * the image on its own and re-checks the Session binding after the read; this module only shares the bytes read under
 * exactly one proof. An entry is never served past its age without asking the remote file whether it is still the
 * version that was read: the loader is called with the version read before (`known`) and may answer that the file is
 * unchanged instead of reading it again. A request that goes away stops waiting; the read is stopped only when it was
 * the last one waiting. Nothing that failed, or that is larger than the whole budget, is kept.
 *
 * Entries are forgotten by `invalidate` (the keys a predicate accepts) and by `clear`. Whatever was forgotten while a read
 * was in progress is not stored when that read ends; the requests waiting for it still receive what they asked for, each
 * having re-checked its own access. Every number `metrics()` reports was counted as it happened.
 */
const FIELDS = ['profile', 'binding', 'session', 'generation', 'turn', 'proof', 'path'];
const failure = (code, message) => Object.assign(new Error(message), { code });

/**
 * @param maxAgeMs   how long an entry is served without asking the remote file
 * @param maxBytes   the bytes all entries may hold together; an image larger than this alone is never kept
 * @param maxEntries the most entries kept, whatever their size
 */
export function createImageCache({ maxAgeMs = 30 * 1000, maxBytes = 16 * 1024 * 1024, maxEntries = 64, now = Date.now } = {}) {
  const entries = new Map();   // key → { key, value, version, bytes, time }, the least recently used first
  const inflight = new Map();  // key → the read in progress
  const counts = { hits: 0, misses: 0, loads: 0, joined: 0, unchanged: 0, failures: 0, aborted: 0, evicted: 0, tooLarge: 0, invalidations: 0 };
  let bytes = 0, epoch = 0;     // every invalidation raises the epoch: a read begun before one stores nothing after it
  /** The seven parts of a proof, each required: a key missing one could share an image across Sessions, hosts or proofs. */
  function keyOf(key) {
    if (!key || typeof key !== 'object') throw failure('invalid_cache_key', 'An image cache key is required');
    for (const field of FIELDS) if (typeof key[field] !== 'string' || !key[field]) throw failure('invalid_cache_key', 'An image cache key must name its ' + FIELDS.join(', '));
    return JSON.stringify(FIELDS.map(field => key[field]));
  }
  function store(id, key, { value, version, bytes: size }) {
    const existing = entries.get(id);
    if (existing) { entries.delete(id); bytes -= existing.bytes; }
    if (size > maxBytes) { counts.tooLarge++; return; }
    entries.set(id, { key, value, version, bytes: size, time: now() }); bytes += size;
    while (entries.size > maxEntries || bytes > maxBytes) {
      const [oldest, evicted] = entries.entries().next().value; entries.delete(oldest); bytes -= evicted.bytes; counts.evicted++;
    }
  }
  function start(id, key, stale, loader) {
    const born = epoch;
    const controller = new AbortController(), waiters = new Set();
    const flight = { controller, join(signal) {
      return new Promise((resolve, reject) => {
        const waiter = { resolve, reject, drop: null };
        const leave = () => { waiter.drop(); waiters.delete(waiter); waiter.reject(failure('ssh_cancelled', 'Image read cancelled')); if (!waiters.size) { controller.abort(); if (inflight.get(id) === flight) inflight.delete(id); } };
        waiter.drop = () => signal?.removeEventListener('abort', leave);
        waiters.add(waiter); signal?.addEventListener('abort', leave, { once: true });
      });
    } };
    const settle = (answer, value) => { for (const waiter of [...waiters]) { waiter.drop(); answer(waiter, value); } waiters.clear(); };
    counts.loads++;
    Promise.resolve().then(() => loader({ known: stale?.version, signal: controller.signal })).then(
      result => {
        if (inflight.get(id) === flight) inflight.delete(id);
        if (result?.unchanged === true) {
          if (!stale) return settle((waiter, e) => waiter.reject(e), failure('remote_protocol_error', 'The remote file was asked about a version that was never read'));
          counts.unchanged++;
          // Kept again only when nothing forgot it while the remote file was being asked about.
          if (born === epoch && entries.get(id) === stale) { entries.delete(id); entries.set(id, stale); stale.time = now(); }
          return settle((waiter, v) => waiter.resolve(v), stale.value);
        }
        if (!result || !('value' in result) || typeof result.version !== 'string' || !result.version) return settle((waiter, e) => waiter.reject(e), failure('remote_protocol_error', 'The image read did not report its file version'));
        if (born === epoch) store(id, key, result);
        settle((waiter, v) => waiter.resolve(v), result.value);
      },
      e => {
        if (inflight.get(id) === flight) inflight.delete(id);
        if (controller.signal.aborted) counts.aborted++; else counts.failures++;
        settle((waiter, err) => waiter.reject(err), e);
      });
    return flight;
  }
  return {
    /** The image under `key`, read by `loader` ({ known, signal }) → { value, version, bytes } or { unchanged: true }, shared with every request proving the same one. */
    load(key, { loader, signal } = {}) {
      const id = keyOf(key);
      // A request that is already over starts nothing and waits for nothing.
      if (signal?.aborted) return Promise.reject(failure('ssh_cancelled', 'Image read cancelled'));
      const stale = entries.get(id);
      if (stale && now() - stale.time < maxAgeMs) { entries.delete(id); entries.set(id, stale); counts.hits++; return Promise.resolve(stale.value); }
      counts.misses++;
      let flight = inflight.get(id);
      if (flight) counts.joined++; else { flight = start(id, key, stale, loader); inflight.set(id, flight); }
      return flight.join(signal);
    },
    /** Forgets every entry whose key `predicate` accepts; returns how many. A binding that changed, or access that was revoked, is forgotten this way. */
    invalidate(predicate) {
      epoch++;
      let removed = 0;
      for (const [id, entry] of [...entries]) if (predicate(entry.key)) { entries.delete(id); bytes -= entry.bytes; removed++; }
      counts.invalidations += removed;
      return removed;
    },
    /** Forgets everything and stops every read in progress; returns how many entries were forgotten. */
    clear() {
      epoch++;
      for (const flight of inflight.values()) flight.controller.abort();
      inflight.clear();
      const removed = entries.size; entries.clear(); bytes = 0; counts.invalidations += removed;
      return removed;
    },
    /** What happened, counted as it happened; nothing here is estimated. */
    metrics() { return { ...counts, entries: entries.size, bytes, inflight: inflight.size }; },
  };
}
