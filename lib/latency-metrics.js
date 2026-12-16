/**
 * How long the things a person waits for took, measured by the Host itself.
 *
 * Five waits decide whether a remote conversation feels quick: opening it (attaching to an owner that is awake, or
 * waking one that is asleep), the time between sending a message and the first event of its turn, a steering message
 * being injected, an image being read for display, and a durable link coming back after it dropped. Each is sampled
 * by name where it happens; nothing here estimates a value that was not measured, and a wait that never ended is
 * not a sample.
 *
 * Each name keeps the last `reservoir` samples; a snapshot reports their count, median, 95th and 99th percentile and
 * maximum in milliseconds. The numbers are measurements of the Host's own clocks, so they include the network and the
 * remote host but not the browser's rendering.
 */
export const LATENCY_RESERVOIR = 256;

/** The waits that are sampled, by name. A name not in this list is refused rather than counted under a typo. */
export const LATENCY_ACTIONS = Object.freeze(['open.cold', 'open.attach', 'open.wake', 'prompt.firstEvent', 'steer.injected', 'image.read', 'image.cached', 'file.read', 'link.reconnect']);

const percentile = (sorted, fraction) => {
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * fraction, lower = Math.floor(position), upper = Math.ceil(position);
  // A tenth of a millisecond is the finest a person could tell apart; it also keeps the numbers plain.
  return Math.round((sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower)) * 10) / 10;
};

/**
 * `sample(name, ms)` records one finished wait; `start(name)` returns the function that records it when the wait ends;
 * `measure(name, work)` calls `work` and records how long the promise it returned took, settling as that promise did (a
 * rejection is timed too, because the person waited for it). The clock starts before `work` runs, so pass a function,
 * not a promise already begun. `snapshot()` is what `hostMetrics` reports.
 */
/**
 * An image read for display, timed: `store.read(args, signal)` as it was, with one sample — `image.cached` when the Host's
 * cache served a hit meanwhile, `image.read` when the bytes came from the host. A read that fails is timed too.
 */
export function createTimedImageRead(latency, cache, now = Date.now) {
  return async function timedImageRead(store, args, signal) {
    const hits = cache.metrics().hits, begun = now();
    try { return await store.read(args, signal); }
    finally { latency.sample(cache.metrics().hits > hits ? 'image.cached' : 'image.read', now() - begun); }
  };
}

export function createLatencyMetrics({ now = Date.now, reservoir = LATENCY_RESERVOIR } = {}) {
  const samples = new Map();
  function sample(name, ms) {
    if (!LATENCY_ACTIONS.includes(name)) throw new RangeError('Unknown latency action: ' + name);
    if (!Number.isFinite(ms) || ms < 0) return false;
    const list = samples.get(name) || [];
    list.push(ms);
    if (list.length > reservoir) list.splice(0, list.length - reservoir);
    samples.set(name, list);
    return true;
  }
  function start(name) {
    if (!LATENCY_ACTIONS.includes(name)) throw new RangeError('Unknown latency action: ' + name);
    const begun = now();
    let ended = false;
    return () => { if (ended) return false; ended = true; return sample(name, now() - begun); };
  }
  async function measure(name, work) {
    const done = start(name);
    try { return await (typeof work === 'function' ? work() : work); } finally { done(); }
  }
  /** The measured waits by name; a name with no sample is left out, never reported as zeros. */
  function snapshot() {
    const result = {};
    for (const [name, list] of samples) {
      if (!list.length) continue;
      const sorted = [...list].sort((a, b) => a - b);
      result[name] = { count: sorted.length, lastMs: list.at(-1), p50Ms: percentile(sorted, 0.5), p95Ms: percentile(sorted, 0.95), p99Ms: percentile(sorted, 0.99), maxMs: sorted.at(-1) };
    }
    return result;
  }
  return { sample, start, measure, snapshot, reset: () => samples.clear() };
}
