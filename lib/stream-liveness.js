import { readCursor } from './acp-core.js';

export const HEARTBEAT_INTERVAL_MS = 15_000;
/** How often a standby looks whether something else woke the owner: far apart from the heartbeat, so the page is told of a wake in about a second. */
export const WAKE_POLL_INTERVAL_MS = 1_000;
// Match the durable transport's pending ceiling; legal 16 MiB records must fit.
export const MAX_PENDING_BYTES = 64 * 1024 * 1024;
// The same bound over every stream of the Host at once: the frames waiting in
// the streams' own queues plus the bytes Node has accepted for their responses
// and not yet written. Twice the ceiling of one stream, so a single stream can
// still reach its own ceiling beside another on its way there, while a third
// slow reader is detached rather than growing the Host's delivery memory
// further. A healthy stream holds well under 64 KiB (Node's socket
// highWaterMark), so a hundred open conversations stay below a tenth of this.
export const MAX_GLOBAL_PENDING_BYTES = 128 * 1024 * 1024;
export const DRAIN_TIMEOUT_MS = 10_000;

/** HTTP subscription only: never emit to the ACP journal or alter Agent lifetime.
 *
 * `standby` is for a subscription whose owner is asleep (lib/durable-session.js hibernate): attaching it must not
 * wake the owner. Such a stream sends the same attach frames as any other, then nothing but its heartbeats. It asks
 * nothing of the owner and subscribes to no events, only to the facade's state, and it ends cleanly — never with an
 * error frame, so the client reattaches as after any end of its stream and is answered by the facade that replaced
 * the sleeping one — at the first heartbeat after `awake()` reports that something else woke the owner, or as ever
 * when the response closes or the Host is disposed. A prompt never stands by: it wakes the owner as before.
 */
export async function streamAcpSubscription({
  session, req, res, cursor, permitted, activeStreams, isDisposed = () => false, prompt,
  setInterval: schedule = globalThis.setInterval, clearInterval: unschedule = globalThis.clearInterval,
  setTimeout: scheduleDrain = globalThis.setTimeout, clearTimeout: unscheduleDrain = globalThis.clearTimeout,
  maxGlobalPendingBytes = MAX_GLOBAL_PENDING_BYTES,
  standby = null,
}) {
  const sleeping = typeof standby?.awake === 'function' && typeof prompt !== 'function';
  // A check that fails says nothing: the stream stands on until one answers or the response closes.
  const awake = () => { try { return standby.awake() === true; } catch { return false; } };
  let ended = false, finishing = false, revoked = false, unsubscribe = () => {}, unsubscribeState = () => {}, heartbeat, wroteError = false, wakePoll;
  // The backlog of more than one page is handed over asynchronously; until it is done the
  // subscriber is not live and the client has not reached the Session's cursor.
  let backlog = null;
  let waitingDrain = false, drainTimer, queuedBytes = 0, queueHead = 0;
  const queue = [];
  // An open stream keeps its facade attached: the Host's idle LRU (lib/idle-lru.js) lets go only of what nothing holds.
  let release = typeof session.retain === 'function' ? session.retain() : null;
  const responseClosed = () => res.destroyed || res.closed || res.writableEnded || res.writableFinished;
  function detachProducers() {
    if (heartbeat !== undefined) { unschedule(heartbeat); heartbeat = undefined; }
    if (wakePoll !== undefined) { unschedule(wakePoll); wakePoll = undefined; }
    const off = unsubscribe, offState = unsubscribeState;
    unsubscribe = unsubscribeState = () => {};
    try { off(); } catch { /* A failed observer cleanup cannot retain the timer. */ }
    try { offState(); } catch { /* State observations never own the task. */ }
  }
  function clearDrain() {
    waitingDrain = false;
    if (drainTimer !== undefined) { unscheduleDrain(drainTimer); drainTimer = undefined; }
    res.removeListener('drain', drain);
  }
  function close(destroy = false) {
    if (ended) return;
    ended = true;
    detachProducers();
    clearDrain();
    queue.length = 0; queuedBytes = 0; queueHead = 0;
    activeStreams.delete(close);
    release?.(); release = null;
    res.removeListener('close', close); res.removeListener('error', close); req.removeListener('aborted', close);
    // Slow consumers must release Node's accepted write buffer too, not wait in end().
    if (destroy === true) { res.destroy?.(); return; }
    if (!responseClosed()) {
      try { res.end(); } catch { res.destroy?.(); }
    }
  }
  // What this stream holds back from the socket right now, for the bound over every stream at once. A standby holds
  // no backlog: its few bytes of control traffic are neither judged by that bound nor counted toward it, so no other
  // stream's overflow can turn it into a reattach loop.
  if (!sleeping) close.pendingBytes = () => queuedBytes + (res.writableLength || 0);
  function globalPendingBytes() {
    let total = 0;
    for (const other of activeStreams) total += other.pendingBytes?.() || 0;
    return total;
  }
  function waitForDrain() {
    if (ended || waitingDrain) return;
    waitingDrain = true;
    res.once('drain', drain);
    // Independent of heartbeat: an idle or finished prompt can still stall delivery.
    drainTimer = scheduleDrain(() => close(true), DRAIN_TIMEOUT_MS);
    drainTimer?.unref?.();
  }
  function send(line) {
    try {
      // false means accepted, not dropped: never write this line a second time.
      if (res.write(line) === false && !ended) waitForDrain();
      return !ended;
    } catch { close(); return false; }
  }
  function drain() {
    clearDrain();
    if (!authorized()) return;
    while (queueHead < queue.length && !ended && !waitingDrain) {
      const { line, bytes } = queue[queueHead];
      queue[queueHead++] = null; queuedBytes -= bytes;
      // Release sent strings immediately, and amortize compaction for tiny records.
      if (queueHead === queue.length) { queue.length = 0; queueHead = 0; }
      else if (queueHead >= 1024 && queueHead * 2 >= queue.length) { queue.splice(0, queueHead); queueHead = 0; }
      if (!send(line)) return;
    }
    if (finishing && !ended && !waitingDrain && !queue.length) close();
  }
  function writeFrame(frame) {
    if (ended) return false;
    if (responseClosed() || res.writable === false) { close(); return false; }
    try {
      const line = JSON.stringify(frame) + '\n', bytes = Buffer.byteLength(line);
      if (!sleeping) {
        // Bound both our queue and the bytes already accepted by Node. Oversized
        // frames/bursts reconnect using the durable cursor, without cancelling work.
        if (bytes + queuedBytes + (res.writableLength || 0) > MAX_PENDING_BYTES) { close(true); return false; }
        // The same over every stream of the Host at once, judged as it is written. A frame that would push the Host past
        // it is handled exactly like one that overflows its own stream: this stream is detached and reconnects from its
        // durable cursor, and nothing journaled is dropped.
        if (bytes + globalPendingBytes() > maxGlobalPendingBytes) { close(true); return false; }
      }
      if (waitingDrain || res.writableNeedDrain) {
        queue.push({ line, bytes }); queuedBytes += bytes;
        waitForDrain();
        return true;
      }
      return send(line);
    } catch { close(); return false; }
  }
  function requestPermitted() {
    // Request authorization is independent of the HTTP subscriber's lifetime.
    if (revoked || isDisposed()) { close(); return false; }
    let allowed = false;
    try { allowed = permitted(); } catch { /* Fail closed if policy reevaluation fails. */ }
    if (allowed) return true;
    revoked = true;
    // Control frames are unsequenced and never enter session.emit/the replay journal.
    writeFrame({ type: 'error', code: 'remote_access_denied', message: 'Access to this remote Session was revoked' });
    close();
    return false;
  }
  function authorized() {
    if (ended) return false;
    if (responseClosed() || req.aborted) { close(); return false; }
    return requestPermitted();
  }
  function write(event) {
    if (finishing || !authorized()) return;
    if (event.type === 'error') wroteError = true;
    writeFrame(event);
  }
  function finish() {
    if (ended) return;
    // A prompt that settles while a multi-page backlog is still being handed over must not cut
    // that backlog, or the live output buffered behind it, short: the stream ends once it is done.
    if (backlog) { const pending = backlog; pending.then(settle, settle); return; }
    settle();
    function settle() { if (!ended && !backlog) { finishing = true; detachProducers(); if (!waitingDrain && !queue.length) close(); } }
  }
  close.sessionId = session.id;
  activeStreams.add(close);
  res.on('close', close); res.on('error', close); req.on('aborted', close);
  try {
    // The Host has authorized the request. A response closed before this admission
    // boundary cannot start work; detaching after it must not discard that work.
    if (responseClosed() || req.aborted || isDisposed()) { close(); return close; }
    res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' });
    // Reset is cursor metadata, not a history query. A limit=1 forward read used
    // to synchronously parse the whole journal before every attach.
    const page = typeof session.generation === 'string' && session.generation
      ? { reset: !!readCursor(cursor).generation && readCursor(cursor).generation !== session.generation }
      : session.eventsSince(cursor, { limit: 1 });
    writeFrame({ type: 'replay', reset: page.reset, cursor: cursor || null });
    // A sleeping owner has no events to subscribe to: a standby only holds its facade (retain, above).
    if (!ended && !sleeping) {
      unsubscribe = session.subscribe(write, { cursor, replay: true });
      // subscribe() can replay synchronously and close before returning its disposer.
      if (ended) detachProducers();
      // A later page that cannot be read ends the stream with that error, as a first page that
      // could not be read always did before the subscription existed.
      else if (unsubscribe.replay) {
        backlog = unsubscribe.replay;
        backlog.then(() => { backlog = null; }, error => {
          backlog = null;
          if (ended) return;
          write({ type: 'error', code: error.code || 'stream_error', message: error.message });
          finish();
        });
      }
    }
    if (!ended && typeof session.subscribeState === 'function') {
      // These are unsequenced, public snapshots, not synthetic ACP journal events.
      const state = value => { if (!finishing && authorized()) writeFrame({ type: 'snapshot', state: value }); };
      unsubscribeState = session.subscribeState(state, { replay: false });
      if (ended) detachProducers();
      // The client keeps a snapshot only at the cursor it has reached: the first one is sent once
      // the backlog has brought it there, or it would be dropped and never replaced.
      else if (backlog) backlog.then(() => { if (!ended && !finishing) state(session.state()); }, () => {});
      else state(session.state());
    }
    if (!ended) {
      heartbeat = schedule(() => {
        // Woken by something else: the stream ends like any other, and the client's reattach finds the new facade.
        if (sleeping && awake()) { close(); return; }
        if (authorized()) writeFrame({ type: 'heartbeat' });
      }, HEARTBEAT_INTERVAL_MS);
      heartbeat?.unref?.();
      // A standby does not wait for its next heartbeat to learn of a wake.
      if (sleeping) { wakePoll = schedule(() => { if (!ended && awake()) close(); }, WAKE_POLL_INTERVAL_MS); wakePoll?.unref?.(); }
    }
    // Replay backpressure/browser detach only ends delivery, not an admitted prompt.
    // Recheck policy even when HTTP ended, and never revive observed revocation.
    if (prompt && requestPermitted()) {
      try { await prompt(); }
      catch (e) { if (!wroteError) write({ type: 'error', code: e.code || 'prompt_failed', message: e.message }); }
      finally { finish(); }
    }
    return close;
  } catch (e) { close(); throw e; }
}
