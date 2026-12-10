/** Once the Host is ready, attach in the background the conversations used most recently. */

// How many of the most recently used conversations are attached in advance. Each one attached in advance holds a link
// to its host and a helper process there for as long as the Host runs, whether or not it is ever opened. The Host's
// own records of one working day showed at most four conversations opened within a minute of the Host loading, so
// four is where the cost stops being paid for conversations nobody comes back to.
export const PREATTACH_LIMIT = 4;

/**
 * `candidates()` lists the conversations to consider, most recent first; `place(record)` says which host a
 * conversation is on (`{ host }`), or null when there is nothing to attach; `attach(record)` attaches it;
 * `signal` ends the work; `warn(record, error)` is told of what was not attached. At most `limit`
 * conversations are attached, the first ones in the list that have something to attach.
 */
export function createPreAttach({ candidates, place, attach, signal, warn, limit = PREATTACH_LIMIT }) {
  // The last piece of work queued for each host; everything queued before it has finished when it has.
  const queues = new Map();
  let started = null, placed = 0;
  // Says whether the conversation counts towards the limit: one passed over does not.
  async function prepare(record) {
    if (signal.aborted) return false;
    let where;
    try { where = await place(record); }
    catch (error) { warn(record, error); return false; }
    if (!where || signal.aborted) return false;
    // One new link at a time on a host; another host does not wait for it.
    const turn = (queues.get(where.host) || Promise.resolve()).then(async () => {
      if (signal.aborted) return;
      try { await attach(record); }
      catch (error) { if (!signal.aborted) warn(record, error); }
    });
    queues.set(where.host, turn);
    return true;
  }
  return {
    start() {
      if (!started) started = (async () => {
        for (const record of candidates()) { if (await prepare(record) && ++placed >= limit) return; }
      })().catch(error => warn(null, error));
      return started;
    },
    // Resolves once nothing more will be attached and what was in progress has ended.
    async stop() {
      await started;
      await Promise.allSettled([...queues.values()]);
    },
  };
}
