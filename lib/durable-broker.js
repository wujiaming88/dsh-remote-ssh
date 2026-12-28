/** Remote execution owner. Losing a socket never closes its ACP connection.
 * Persistence proves admission, not exactly-once execution across owner crashes.
 * Hibernation is the owner's own protocol: it is judged idle in one synchronous
 * turn, fences new work at once, and is sleeping only once its durable receipt
 * and `sleep.json` exist and the process has gone.
 */
import net from 'node:net';
import { constants, lstatSync, realpathSync, openSync, closeSync, writeSync, fsyncSync, fstatSync, renameSync, chmodSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve, isAbsolute, join } from 'node:path';
import { randomUUID, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { RollingNdjsonJournal, DEFAULT_ROLLING_BLOCK_BYTES } from './rolling-ndjson.js';
import { createOwnerIdleWindow } from './owner-idle-window.js';

const METHODS = new Set(['prompt', 'queue', 'updateQueued', 'promoteQueued', 'removeQueued', 'steer', 'command', 'cancel', 'stop', 'setConfig', 'setMode', 'permission', 'elicitation', 'setTitle', 'close', 'beginFork', 'endFork', 'hibernate']);
// Only destructive safety controls receive reserved capacity. In particular,
// permission/form answers and fork releases must never bypass admission limits.
// Hibernation is an optional action and is admitted like any other operation.
const CONTROLS = new Set(['cancel', 'stop', 'close']);
// Durable link sends a query at least every 15 seconds on a healthy link. Give
// a sleeping desktop or congested connection ample time before it loses its lease.
const DETACHED_PEER_LEASE_MS = 180_000;
// Resident memory of a process and everything descended from it, in bytes, read
// from a proc filesystem; null where there is none (macOS, Windows) or when the
// process is gone. Only ids from `/proc` are read; nothing is signalled.
export function processTreeRss(pid, procRoot = '/proc') {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    const parents = new Map(), resident = new Map();
    for (const name of readdirSync(procRoot)) {
      if (!/^\d+$/.test(name)) continue;
      // The comm field may hold spaces and parentheses: the fields are counted from its closing one.
      const stat = readFileSync(join(procRoot, name, 'stat'), 'utf8');
      parents.set(Number(name), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]));
      const status = /^VmRSS:\s+(\d+) kB$/m.exec(readFileSync(join(procRoot, name, 'status'), 'utf8'));
      if (status) resident.set(Number(name), Number(status[1]) * 1024);
    }
    const family = new Set([pid]);
    for (let grew = true; grew;) {
      grew = false;
      for (const [child, parent] of parents) if (family.has(parent) && !family.has(child)) { family.add(child); grew = true; }
    }
    let total = 0;
    for (const member of family) total += resident.get(member) || 0;
    return total;
  } catch { return null; }
}
// When a process started, from its stat line's 22nd field (clock ticks since boot): what tells a pid that was
// given to a new process apart from the owner that recorded it (lib/durable-launch.js `exited`). Null where there
// is no proc filesystem (macOS, Windows) or when the process is gone; the field is then left out of the records.
export function processStartTime(pid, procRoot = '/proc') {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    // The comm field may hold spaces and parentheses: the fields are counted from its closing one.
    const stat = readFileSync(join(procRoot, String(pid), 'stat'), 'utf8'), start = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
    return Number.isSafeInteger(start) && start > 0 ? start : null;
  } catch { return null; }
}
function invoke(session, method, args) {
  switch (method) {
    case 'prompt': case 'queue': case 'steer': return session[method](args.text, { attachments: args.attachments, requestId: args.requestId });
    case 'removeQueued': return session.removeQueued(args);
    case 'updateQueued': return session.updateQueued(args);
    case 'promoteQueued': return session.promoteQueued(args);
    case 'command': return session.command(args.name, args.input);
    case 'setConfig': return session.setConfig(args.configId, args.value);
    case 'setMode': return session.setMode(args.modeId);
    case 'setTitle': return session.setTitle(args.title);
    case 'permission': case 'elicitation': return session[method](args);
    case 'cancel': case 'stop': case 'close': return session[method]();
    default: throw fail('method_forbidden', 'Unsupported broker method');
  }
}
const fail = (code, message) => Object.assign(new Error(message), { code });
const json = value => JSON.parse(JSON.stringify(value, (key, item) => key === 'promise' ? undefined : item));
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' : JSON.stringify(value);
const publicError = error => ({ code: String(error?.code || 'broker_error').slice(0, 128), message: String(error?.message || 'Broker operation failed').slice(0, 1024) });
const activeTurnState = session => {
  const turn = session.activeTurn;
  if (!turn) return null;
  return { id: turn.id, requestId: turn.requestId ?? null, settled: turn.settled === true, completionReceived: turn.completionReceived === true };
};

function privateDirectory(directory) {
  if (!isAbsolute(directory)) throw fail('unsafe_directory', 'Broker directory must be absolute');
  const path = resolve(directory), stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== path || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) throw fail('unsafe_directory', 'Broker directory must be canonical, user-owned and mode 0700');
  return path;
}
function privateFile(path, flags) {
  const fd = openSync(path, flags | (constants.O_NOFOLLOW || 0), 0o600);
  const stat = fstatSync(fd);
  if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) {
    closeSync(fd); throw fail('unsafe_file', 'Broker files must be private regular files');
  }
  return fd;
}
function append(fd, value, syncFile = fsyncSync) {
  const bytes = Buffer.from(JSON.stringify(value) + '\n');
  for (let offset = 0; offset < bytes.length;) offset += writeSync(fd, bytes, offset, bytes.length - offset);
  syncFile(fd);
}
const recordBytes = value => Buffer.byteLength(JSON.stringify(value) + '\n');
// One segment of the event journal, already read into memory by the journal.
function* records(preloaded) {
  let rest = preloaded, end;
  while ((end = rest.indexOf(10)) >= 0) {
    const line = rest.subarray(0, end).toString('utf8'); rest = rest.subarray(end + 1);
    if (line) yield JSON.parse(line);
  }
  if (rest.length) throw fail('journal_corrupt', 'Incomplete journal record');
}

function eventBlockIndex(raw) {
  let firstSeq = null, lastSeq = null, firstTs = null, lastTs = null, eventCount = 0;
  for (const line of raw.toString('utf8').split('\n')) {
    if (!line) continue;
    const event = JSON.parse(line);
    if (!Number.isSafeInteger(event.seq)) continue;
    if (firstSeq === null) firstSeq = event.seq;
    lastSeq = event.seq; eventCount++;
    if (Number.isFinite(event.ts)) { if (firstTs === null) firstTs = event.ts; lastTs = event.ts; }
  }
  return { ...(firstSeq === null ? {} : { firstSeq, lastSeq, eventCount }), ...(firstTs === null ? {} : { firstTs, lastTs }) };
}

export function createDurableBroker({ directory, identity, createSession,
  maxFrameBytes = 16 * 1024 * 1024, maxOperations = 10000,
  maxJournalBytes = 256 * 1024 * 1024, maxPendingBytes = 64 * 1024 * 1024,
  maxResultBytes = 64 * 1024 * 1024, maxControlOperations = 64,
  maxControlJournalBytes = 1024 * 1024, syncFile = fsyncSync,
  eventBlockBytes = DEFAULT_ROLLING_BLOCK_BYTES, eventMaxSealBytes,
  detachedIdleMs, monotonicNow = () => performance.now(), waitForAdapterExit, fallbackOnResumeFailure = false,
}) {
  const idleWindow = detachedIdleMs === undefined ? null : createOwnerIdleWindow({ idleMs: detachedIdleMs, now: monotonicNow });
  directory = privateDirectory(directory);
  if (!identity || typeof identity.id !== 'string' || !identity.id || typeof identity.epoch !== 'string' || !identity.epoch || typeof identity.token !== 'string' || Buffer.byteLength(identity.token) < 32 || !identity.binding || typeof identity.binding !== 'object') throw fail('bad_identity', 'Broker identity, epoch, binding and 256-bit token are required');
  if (!Number.isSafeInteger(maxFrameBytes) || maxFrameBytes < 256 ||
      ![maxOperations, maxJournalBytes, maxPendingBytes, maxResultBytes, maxControlOperations, maxControlJournalBytes].every(value => Number.isSafeInteger(value) && value > 0) || typeof syncFile !== 'function') throw fail('bad_limits', 'Invalid broker limits');
  const id = identity.id, epoch = identity.epoch, binding = json(identity.binding);
  const tokenHash = createHash('sha256').update(identity.token).digest();
  const digestKey = createHmac('sha256', identity.token).update('dsh-acp-broker/1 operation digest').digest();
  const ownerPath = join(directory, 'broker-owner.json');
  let ownerFd;
  try { ownerFd = privateFile(ownerPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY); }
  catch (error) { if (error.code === 'EEXIST') throw fail('broker_already_initialized', 'Existing execution owner directory cannot be restarted; attach or explicitly recover history'); throw error; }
  // This process's own start time, when the host tells: the recreate branch of the helper tells a reused pid by it.
  const pidStart = processStartTime(process.pid);
  const ownerRecord = { v: 1, id, epoch, binding, pid: process.pid, ...(pidStart === null ? {} : { pidStart }), createdAt: Date.now() };
  let journalBytes = recordBytes(ownerRecord), controlJournalBytes = 0, stateBytes = 0;
  try {
    if (journalBytes > maxJournalBytes) throw fail('journal_limit', 'Owner metadata exceeds the journal budget');
    append(ownerFd, ownerRecord, syncFile);
  } finally { closeSync(ownerFd); }
  const eventPath = join(directory, 'broker-events.ndjson');
  const operationPath = join(directory, 'broker-operations.ndjson');
  const eventJournal = new RollingNdjsonJournal({ path: eventPath, blockBytes: eventBlockBytes,
    ...(eventMaxSealBytes ? { maxSealBytes: eventMaxSealBytes } : {}), durable: true, syncFile, inspectBlock: eventBlockIndex });
  // Preserve the legacy empty-journal contract: a start failure followed by a
  // durable close still has a readable terminal file even when headSeq is zero.
  closeSync(privateFile(eventPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_APPEND));
  let eventJournalBytes = 0;
  function syncEventJournalBytes() {
    const actual = eventJournal.retainedBytes();
    journalBytes += actual - eventJournalBytes;
    eventJournalBytes = actual;
  }
  function* eventRecords() {
    // Freeze raw hot bytes before attach can await socket drain. Sealed blocks
    // are immutable; an atomic hot replacement can therefore never truncate a
    // replay that is still behind replayHead.
    const segments = eventJournal.segments().map(segment => ({ ...segment,
      raw: segment.compressed ? null : eventJournal.readSegment(segment) }));
    for (const segment of segments) yield* records(segment.compressed ? eventJournal.readSegment(segment) : segment.raw);
  }
  const operationFd = privateFile(operationPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_APPEND);
  const forkFd = privateFile(join(directory, 'broker-fork.ndjson'), constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_APPEND);
  const dirFd = openSync(directory, constants.O_RDONLY); syncFile(dirFd);
  const clients = new Set(), operations = new Map();
  const maxBufferedBytes = Math.max(1024 * 1024, maxFrameBytes * 2);
  let fence = 0, writerConsumer = null, writerPeer = null, headSeq = 0, firstSeq = null, generation = null, session;
  let started, listening = false, shuttingDown = false, persistenceFailure = null, stateScheduled = false, closed = false, shutdownPromise;
  // Events an Agent reports while starting are buffered until its start succeeds or fails. A
  // failed resume attempt can then be discarded without leaving its error in the owner's journal.
  let bufferingStartup = true, sessionHooks;
  const startupEvents = [];
  let forkReservation = null, ownerClosePromise = null, ownerClosed = false, terminalReady = false;
  // `hibernating` is the fence raised in the same synchronous turn as the idle
  // judgement; `sleepingReady` is true only once the hibernate receipt is durable.
  let hibernating = false, sleepingReady = false, sleptAt = 0, memory = null, memoryAt = 0;
  let pendingBytes = 0, resultBytes = 0, ordinaryOperations = 0, controlOperations = 0, closeOperation = null;
  const pendingSizes = new WeakMap();

  function appendJournal(fd, value, control = false) {
    const bytes = recordBytes(value);
    if (control ? controlJournalBytes + bytes > maxControlJournalBytes : journalBytes + stateBytes + bytes > maxJournalBytes) throw fail('journal_limit', 'Broker journal byte budget exhausted');
    // Charge before writing: a failed/partial append still consumes disk space.
    if (control) controlJournalBytes += bytes; else journalBytes += bytes;
    append(fd, value, syncFile);
  }
  function snapshot() {
    // A rejected event may already have advanced AcpSession's private sequence.
    // Never advertise that unpersisted suffix as replayable or invent a stop.
    //
    // A persistence failure is an error, never a user close. Reporting `closed`
    // here made the Host treat the Session as permanently ended and read-only
    // (resume refuses closed records), so a full disk or an exhausted journal
    // budget locked the conversation with no way back. The owner still closes
    // and the task outcome is still unknown; only the reported status differs.
    const state = persistenceFailure ? {
      status: 'error',
      cursor: { generation, seq: headSeq }, outcome: 'unknown',
      activeTurn: null,
      ...(ownerClosed ? { busy: false, pendingTurns: 0, pendingPermissions: [], pendingElicitations: [] } : {}),
      lastError: 'Broker persistence unavailable; task outcome is unknown',
      persistenceError: persistenceFailure.code,
    } : { ...json(session.state()), activeTurn: activeTurnState(session) };
    // AcpSession sets its local closed flag before adapter teardown finishes.
    // That flag alone is not permission to discard the recovery locator.
    if (state.status === 'closed' && !ownerClosed) state.status = 'closing';
    return { state, requests: persistenceFailure ? [] : json([...session.requests?.values?.() || []]), headSeq, generation,
      // Present only while hibernating, so every other snapshot keeps its exact bytes.
      ...(hibernating && !persistenceFailure ? { sleeping: true } : {}),
      forkReservation: forkReservation && { ...forkReservation },
      ...(persistenceFailure ? { persistenceFailure: { ...persistenceFailure }, outcome: 'unknown' } : {}) };
  }
  // What the Host is told on the wire: the snapshot with the resident memory of
  // this owner and of the adapter's process tree, sampled at most once a second.
  // It is telemetry for the attached Host only and is never persisted, so it
  // cannot consume the journal budget.
  function liveSnapshot() {
    if (!memory || Date.now() - memoryAt >= 1000) {
      memory = { rss: process.memoryUsage().rss, adapterRss: processTreeRss(session?.controller?.adapter?.pid) }; memoryAt = Date.now();
    }
    return { ...snapshot(), resourceUsage: memory };
  }
  // Why the owner cannot hibernate, judged synchronously from the AcpSession's
  // own fields: nothing in flight, nothing waiting for the person, no fork and
  // no other operation still pending (admitted or invoked, not yet returned).
  function notIdleReasons() {
    const reasons = [], state = session.state();
    if (session.status !== 'ready' || !session.sessionId) reasons.push('status');
    if (session.busy || session.activeTurn || session.agentTurn || session.pendingTurns !== 0 || session.turnQueue.length || session.queuedPromotion) reasons.push('turn');
    if (session.cancelling || session.steeringUncertain || session.modeChanging || session.configChanging !== 0 || session.titlePending !== 0 || session.titleBlocked) reasons.push('pending');
    if (session.runningTools.size) reasons.push('tools');
    if (session.forking || forkReservation) reasons.push('fork');
    if (state.pendingPermissions?.length || session.pendingElicitations.size) reasons.push('input');
    if (persistenceFailure || ownerClosePromise || ownerClosed) reasons.push('closing');
    return reasons;
  }
  // The owner's own hibernation. The judgement and the fence share one
  // synchronous turn, so no call can be admitted in between; the Agent session
  // is released first (one `lifecycle` event), then the final state and the
  // sealed journal are durable before the receipt is written.
  async function hibernate(operation) {
    const reasons = notIdleReasons();
    if ([...operations.values()].some(other => other !== operation && other.status !== 'completed')) reasons.push('operation');
    if (reasons.length) throw fail('not_idle', 'Execution is not idle: ' + reasons.join(', '));
    hibernating = true;
    // A dispose whose own event could not be persisted has already made the
    // operation unknown (storageFailed); nothing more is written for it.
    try {
      await session.dispose();
      if (waitForAdapterExit) await waitForAdapterExit(session);
      if (!persistenceFailure) { persistState(); eventJournal.seal(); syncEventJournalBytes(); }
    }
    catch (error) { storageFailed(error); throw error; }
    return { ok: true, headSeq, sessionId: session.sessionId, pid: process.pid };
  }
  function closeOwner() {
    if (ownerClosePromise) return ownerClosePromise;
    ownerClosePromise = Promise.resolve().then(async () => {
      // Explicit/fail-closed termination is safe even with an unresolved fork.
      // Preserve the reservation; never release it to permit further work and
      // never touch any child execution. AcpSession's close guard is local only.
      const forking = session.forking;
      session.forking = false;
      try {
        await session.close();
        if (waitForAdapterExit) await waitForAdapterExit(session);
        ownerClosed = true;
      } finally { session.forking = forking; stateSoon(); }
      return { closed: true, ...(persistenceFailure ? { durable: false, outcome: 'unknown' } : {}) };
    });
    ownerClosePromise.catch(() => {});
    return ownerClosePromise;
  }
  function invokeOwner(method, args, operation) {
    if (method === 'close') return closeOwner();
    if (!CONTROLS.has(method) && (persistenceFailure || ownerClosePromise)) throw fail('remote_outcome_unknown', 'Execution is terminating; no new work was submitted');
    if (method === 'hibernate') return hibernate(operation);
    if (method === 'beginFork' || method === 'endFork') {
      if (typeof args.operationId !== 'string' || !args.operationId || args.operationId.length > 256 || typeof args.childId !== 'string' || !args.childId || args.childId.length > 256) throw fail('bad_fork_reservation', 'Fork operation and child identities are required');
      const same = forkReservation?.operationId === args.operationId && forkReservation?.childId === args.childId;
      if (method === 'endFork') {
        if (!same) throw fail('fork_reservation_conflict', 'Fork reservation identity differs or no reservation exists');
        try { appendJournal(forkFd, { type: 'released', ...forkReservation, releasedAt: Date.now() }); } catch (error) { storageFailed(error); throw error; }
        forkReservation = null; session.forking = false; stateSoon();
        return { operationId: args.operationId, childId: args.childId, released: true };
      }
      if (same) return { ...forkReservation };
      const state = session.state();
      if (forkReservation || session.forking || session.status !== 'ready' || session.busy || state.busy || session.activeTurn || session.pendingTurns || session.cancelling || session.modeChanging || session.configChanging || session.titlePending || state.pendingPermissions?.length || state.pendingElicitations?.length) throw fail('fork_busy', 'Source execution must be idle with no pending interaction or configuration change');
      const reservation = { operationId: args.operationId, childId: args.childId };
      try { appendJournal(forkFd, { type: 'reserved', ...reservation, reservedAt: Date.now() }); } catch (error) { storageFailed(error); throw error; }
      forkReservation = reservation; session.forking = true; stateSoon();
      return { ...reservation };
    }
    // This check runs immediately before invocation, including calls admitted in
    // the same socket chunk as beginFork. Socket loss never releases this lock.
    if (forkReservation) throw fail('fork_busy', 'Source execution has an unresolved fork reservation');
    return invoke(session, method, args);
  }
  function send(peer, message) {
    if (peer.socket.destroyed || peer.fatal) return false;
    const bytes = JSON.stringify({ v: 1, ...message }) + '\n';
    if (Buffer.byteLength(bytes) > maxFrameBytes) {
      // A deterministic oversized response cannot be fixed by reconnecting.
      // Always send a bounded diagnostic, including during replay/attach.
      peer.fatal = true;
      peer.socket.end(JSON.stringify({ v: 1, type: 'error', error: {
        code: 'remote_frame_too_large', message: 'Broker response exceeds the protocol frame limit; request a smaller query',
      } }) + '\n');
      return false;
    }
    if (peer.socket.writableLength + Buffer.byteLength(bytes) > maxBufferedBytes) { peer.socket.destroy(); return false; }
    return peer.socket.write(bytes);
  }
  async function sendReplay(peer, message) {
    if (send(peer, message) || peer.socket.destroyed || peer.fatal) return;
    await new Promise(resolve => {
      const done = () => { peer.socket.off('drain', done); peer.socket.off('close', done); resolve(); };
      peer.socket.once('drain', done); peer.socket.once('close', done);
    });
  }
  function broadcast(message) {
    for (const peer of clients) {
      if (!peer.authenticated || peer.fatal) continue;
      if (peer.replaying) {
        const bytes = Buffer.byteLength(JSON.stringify(message));
        if (peer.queuedBytes + bytes > maxBufferedBytes) { peer.socket.destroy(); continue; }
        peer.queue.push(message); peer.queuedBytes += bytes;
      } else send(peer, message);
    }
  }
  function persistState() {
    if (!session || closed || persistenceFailure) return;
    const value = { v: 1, id, epoch, ...snapshot() }, bytes = recordBytes(value);
    if (recordBytes({ v: 1, type: 'attached', id, epoch, fence, binding, ...snapshot() }) > maxFrameBytes) throw fail('remote_frame_too_large', 'Owner snapshot exceeds the protocol frame limit');
    // Count both old state and the new temporary file at peak usage.
    if (journalBytes + stateBytes + bytes > maxJournalBytes) throw fail('journal_limit', 'Owner snapshot exceeds the remaining journal budget');
    const tmp = join(directory, 'broker-state-' + randomUUID() + '.tmp');
    const fd = privateFile(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY);
    try { append(fd, value, syncFile); } finally { closeSync(fd); }
    // Both names are fixed within the verified private owner directory.
    const target = join(directory, 'broker-state.json');
    if (dirname(tmp) !== directory || dirname(target) !== directory) throw fail('unsafe_file', 'Invalid state path');
    renameSync(tmp, target); stateBytes = bytes; syncFile(dirFd);
    terminalReady = ownerClosed && session.status === 'closed' && closeOperation?.status === 'completed' && closeOperation.durable &&
      ![...operations.values()].some(operation => operation.status === 'pending');
    // A terminal owner is read through the standalone remote recovery helper.
    // Seal its final hot suffix before advertising the terminal snapshot.
    if (terminalReady) { eventJournal.seal(); syncEventJournalBytes(); }
  }
  function unknownResult(operation) {
    return { type: 'result', opId: operation.opId, digest: operation.digest, ok: false, durable: false,
      error: { code: 'remote_outcome_unknown', message: 'Persistence failed after possible admission; outcome unknown and operation must not be resent' } };
  }
  function storageFailed(error) {
    if (persistenceFailure) return;
    persistenceFailure = publicError(error);
    // Freeze admission/drain synchronously. AcpSession intentionally catches its
    // event-hook exception; an asynchronous close alone leaves a microtask gap
    // in which a queued prompt could start after its predecessor's stop failed
    // fsync (or after the new prompt's admission event failed persistence).
    if (session && session.status !== 'closed') session.status = 'error';
    for (const operation of operations.values()) {
      if (operation.status !== 'pending' || CONTROLS.has(operation.method)) continue;
      operation.status = 'unknown'; operation.durable = false;
      // Keep a bounded digest tombstone, not an unbounded retained error/result.
      broadcast(unknownResult(operation));
    }
    // AcpSession catches event-hook exceptions. Merely throwing here would let
    // the SDK continue a task whose history can no longer be recovered.
    void closeOwner().catch(() => {});
    stateSoon();
  }
  function stateSoon() {
    if (stateScheduled || closed) return;
    stateScheduled = true;
    // AcpSession updates activeTurn/status in promise continuations after stop.
    setImmediate(() => {
      stateScheduled = false;
      if (closed) return;
      try { persistState(); broadcast({ type: 'state', epoch, ...liveSnapshot() }); } catch (error) { storageFailed(error); }
    });
  }
  function appendEvent(_id, event) {
    if (persistenceFailure) throw fail('persistence_failed', 'Broker journal unavailable');
    try {
      if (!event || event.eventVersion !== 1 || !Number.isSafeInteger(event.seq) || event.seq < 1 || !event.generation || typeof event.generation !== 'string' || typeof event.type !== 'string' || (generation && event.generation !== generation) || event.seq !== headSeq + 1) throw fail('event_sequence_invalid', 'Invalid canonical event sequence');
      if (recordBytes({ v: 1, type: 'event', event }) > maxFrameBytes) throw fail('remote_frame_too_large', 'Canonical event exceeds the protocol frame limit');
      const bytes = recordBytes(event);
      if (journalBytes + stateBytes + bytes > maxJournalBytes) throw fail('journal_limit', 'Broker journal byte budget exhausted');
      // Charge before writing, then reconcile successful appends with the actual
      // compressed/raw size. Failures retain the charge for partial/orphan IO.
      journalBytes += bytes; eventJournalBytes += bytes;
      eventJournal.append(Buffer.from(JSON.stringify(event) + '\n'));
      syncEventJournalBytes();
      firstSeq ??= event.seq; headSeq = event.seq; generation = event.generation;
    } catch (error) { storageFailed(error); throw error; }
  }
  const eventStore = {
    appendEvent,
    readEvents(_id, { sinceSeq = 0, limit = 1000, tail = false, beforeSeq, turnWindow } = {}) {
      const events = []; let count = 0;
      limit = Math.max(1, Math.min(10000, Number(limit) || 1000));
      if (headSeq > baseSeq) {
        // Turn-aligned tail pages: scan the retained window backwards and stop
        // on a `turn_start` once `minTurns` whole turns are covered. Mirrors the
        // durable journal store so live and resumed sessions page identically.
        if (tail && turnWindow) {
          // `eventRecords()` is a forward generator over the retained window, so
          // materialise the confirmed prefix once, then walk it backwards and
          // stop on a `turn_start` once `minTurns` whole turns are covered, or
          // at the hard ceiling. Mirrors the journal store exactly.
          const records = [];
          for (const event of eventRecords()) { if (event.seq > headSeq) break; records.push(event); }
          const inPage = event => event.seq > sinceSeq && (beforeSeq == null || event.seq < beforeSeq);
          let turns = 0, scanned = 0, cut = records.length;
          for (let index = records.length - 1; index >= 0; index--) {
            if (!inPage(records[index])) continue;
            if (records[index].type === "turn_start") turns++;
            scanned++; cut = index;
            if (turns >= turnWindow.minTurns || scanned >= limit) break;
          }
          const page = records.slice(cut).filter(inPage);
          return { events: page, lastSeq: headSeq, generation, hasMore: false, hasEarlier: cut > 0, oldestSeq: page[0]?.seq ?? null };
        }
        for (const event of eventRecords()) {
          if (event.seq > headSeq) break;
          if (event.seq > sinceSeq && (beforeSeq == null || event.seq < beforeSeq)) {
            count++;
            if (tail || events.length < limit) events.push(event);
            if (tail && events.length > limit) events.shift();
          }
          // Do not parse a possibly partial, unconfirmed suffix after failed IO.
          if (event.seq === headSeq) break;
        }
      }
      return { events, lastSeq: headSeq, generation, hasMore: !tail && count > events.length, hasEarlier: tail && count > events.length, oldestSeq: events[0]?.seq ?? null };
    }
  };
  sessionHooks = {
    eventStore,
    onEvent(event) {
      idleWindow?.reset();
      if (bufferingStartup) { startupEvents.push(event); return; }
      appendEvent(id, event); broadcast({ type: 'event', event: json(event) }); stateSoon();
    },
    persistMetadata() {
      if (bufferingStartup) return;
      try { persistState(); } catch (error) { storageFailed(error); throw error; }
    }
  };
  session = createSession(sessionHooks);
  // Fork owners may inherit an event sequence without replaying their parent.
  headSeq = Number.isSafeInteger(session.eventSeq) ? session.eventSeq : 0;
  generation = session.generation || null;
  const baseSeq = headSeq;

  async function attach(peer, frame) {
    const supplied = createHash('sha256').update(typeof frame.token === 'string' ? frame.token : '').digest();
    if (frame.v !== 1 || frame.type !== 'attach' || frame.id !== id || !timingSafeEqual(tokenHash, supplied)) throw fail('authentication_failed', 'Broker authentication failed');
    if (frame.epoch != null && frame.epoch !== epoch) throw fail('epoch_mismatch', 'Execution owner epoch changed; no automatic resubmission');
    if (!['control', 'observe'].includes(frame.mode) || typeof frame.consumerId !== 'string' || !frame.consumerId || frame.consumerId.length > 256 || !Number.isSafeInteger(frame.afterSeq) || frame.afterSeq < 0 || frame.afterSeq > headSeq) throw fail('bad_attach', 'Invalid attach cursor or mode');
    if (frame.afterSeq < baseSeq) throw fail('cursor_gap', 'Cursor precedes the inherited event prefix; retain the local prefix before attaching');
    if (shuttingDown) throw fail('broker_closed', 'Broker is shutting down');
    if (frame.mode === 'control' && frame.expectedFence != null && (!Number.isSafeInteger(frame.expectedFence) || frame.expectedFence !== fence)) throw fail('writer_fenced', 'Another controller replaced this disconnected writer');
    peer.authenticated = true; clearTimeout(peer.authTimer);
    if (idleWindow) peer.lastReceived = monotonicNow();
    peer.replaying = true; peer.mode = frame.mode; peer.consumerId = frame.consumerId;
    if (frame.mode === 'control') {
      idleWindow?.reset();
      if (writerConsumer !== frame.consumerId) {
        if (writerConsumer && frame.reconnect && frame.expectedFence == null) throw fail('writer_fenced', 'Unconfirmed reconnect cannot replace another controller');
        if (!Number.isSafeInteger(fence + 1)) throw fail('fence_exhausted', 'Writer fence exhausted');
        ++fence; writerConsumer = frame.consumerId;
      }
      // Reattaching this same consumer is idempotent even if attached ACK was
      // lost. Only the newest socket may mutate; its older sibling is fenced.
      peer.fence = fence; writerPeer = peer;
    }
    const replayHead = headSeq;
    if (replayHead > baseSeq) for (const event of eventRecords()) {
      if (peer.socket.destroyed || peer.fatal) return;
      if (event.seq > replayHead) break;
      if (event.seq > frame.afterSeq) await sendReplay(peer, { type: 'event', event });
      if (event.seq === replayHead) break;
    }
    while (peer.queue.length && !peer.socket.destroyed && !peer.fatal) {
      const message = peer.queue.shift(); peer.queuedBytes -= Buffer.byteLength(JSON.stringify(message));
      await sendReplay(peer, message);
    }
    if (peer.socket.destroyed || peer.fatal) return;
    peer.replaying = false;
    send(peer, { type: 'attached', id, epoch, fence: peer.fence || null, binding, retainedFromSeq: firstSeq, ...liveSnapshot() });
  }
  function operationReply(peer, operation) {
    if (operation.result) send(peer, operation.result);
    else if (operation.status === 'unknown') send(peer, unknownResult(operation));
    else send(peer, { type: 'accepted', opId: operation.opId, status: operation.status, digest: operation.digest, durable: operation.durable });
  }
  function call(peer, frame) {
    if (frame.epoch !== epoch) throw fail('epoch_mismatch', 'Execution owner epoch changed');
    if (frame.method === 'status') { send(peer, { type: 'result', opId: frame.opId, ok: true, value: liveSnapshot() }); return; }
    if (!METHODS.has(frame.method)) throw fail('method_forbidden', 'Unsupported broker method');
    if (peer.mode !== 'control' || peer !== writerPeer || peer.fence !== fence || frame.fence !== fence) throw fail('writer_fenced', 'A newer controller owns this execution');
    if (typeof frame.opId !== 'string' || !frame.opId || frame.opId.length > 256 || !frame.args || typeof frame.args !== 'object' || Array.isArray(frame.args)) throw fail('bad_call', 'Invalid operation id or arguments');
    const control = CONTROLS.has(frame.method);
    const canonicalCall = canonical({ method: frame.method, args: frame.args });
    const digest = createHmac('sha256', digestKey).update(canonicalCall).digest('hex');
    const previous = operations.get(frame.opId);
    if (previous) {
      if (previous.digest !== digest) throw fail('operation_conflict', 'Operation id was already used with different arguments');
      operationReply(peer, previous); return;
    }
    if (control && Object.keys(frame.args).length) throw fail('bad_call', 'Safety controls do not accept arguments');
    if (terminalReady) throw fail('broker_closed', 'Execution is durably closed; only queries remain available');
    if (frame.method === 'close' && frame.recover) {
      // Legacy owners ignore this argument. A recovered owner must reject a
      // stale conditional close queued by an old facade before its reconnect.
      const recovery = frame.recover, current = session.state();
      let stop, failure;
      for (const event of eventRecords()) { if (event.seq === recovery.seq) stop = event; if (event.seq === recovery.seq - 1) failure = event; }
      const matchesJournal = baseSeq === recovery.seq || (stop?.type === 'stop' && stop.stopReason === 'error' && stop.turnId === recovery.turnId && stop.requestId === recovery.requestId && stop.busy === false && stop.pendingTurns === 0 && stop.submitted === true && failure?.type === 'error' && failure.turnId === stop.turnId && failure.requestId === stop.requestId && failure.code === recovery.code && failure.fatal === false);
      if (current.status !== 'error' || current.busy || current.pendingTurns || current.activeTurn || current.cancelling || current.steeringUncertain || current.pendingPermissions?.length || current.pendingElicitations?.length || headSeq !== recovery.seq || frame.opId !== recovery.closeOpId || !matchesJournal) throw fail('remote_recovery_not_terminal', 'Refusing to close an owner that no longer matches terminal recovery evidence');
    }
    // The hibernation fence: once the owner has judged itself idle and begun
    // to hibernate, nothing is admitted. A retried operation still reads its
    // own receipt above; explicit close stays available to end a stuck owner.
    if (hibernating && frame.method !== 'close') throw fail('owner_hibernating', 'Execution is hibernating; no new work was submitted');
    if (!control && (persistenceFailure || ownerClosePromise)) throw fail('persistence_failed', 'Execution is terminating; operation not submitted');
    if (!control && (!started || session.status === 'idle' || session.status === 'starting')) throw fail('not_ready', 'Execution owner is not ready');
    const bytes = Buffer.byteLength(canonicalCall);
    if (!control && ordinaryOperations >= maxOperations) throw fail('operation_limit', 'Operation deduplication capacity reached; safety close remains available');
    if (!control && pendingBytes + bytes > maxPendingBytes) throw fail('pending_limit', 'Pending operation byte budget reached; operation not submitted');
    // One extra close slot remains available even after every reserved stop slot
    // has been used. Its original opId remains queryable for lost-ACK recovery.
    if (frame.method === 'close' ? closeOperation !== null : control && controlOperations >= maxControlOperations) throw fail('control_limit', 'Safety control capacity reached; query the existing close receipt or submit explicit close');
    const operation = { opId: frame.opId, method: frame.method, digest, status: 'pending', acceptedAt: Date.now(), durable: true };
    if (control) {
      try {
        if (persistenceFailure) throw fail('persistence_failed', 'Journal is unavailable');
        appendJournal(operationFd, operation, true);
      } catch (error) {
        // Safety termination is the only permitted volatile mutation. Never
        // claim that this admission/result survives an owner crash.
        operation.durable = false;
        if (error.code !== 'journal_limit') storageFailed(error);
      }
      if (frame.method === 'close') closeOperation = operation; else controlOperations++;
    } else {
      try { appendJournal(operationFd, operation); }
      catch (error) { storageFailed(error); throw fail('persistence_failed', 'Operation was not submitted; previous task outcome may be unknown'); }
      ordinaryOperations++; pendingBytes += bytes; pendingSizes.set(operation, bytes);
    }
    operations.set(operation.opId, operation); terminalReady = false;
    send(peer, { type: 'accepted', opId: operation.opId, status: operation.status, digest: operation.digest, durable: operation.durable });
    // Only admission is serialized. Waiting for prompt completion would deadlock
    // its reverse permission/form calls and prevent cancellation.
    Promise.resolve().then(() => {
      const args = frame.args; frame.args = null;
      return invokeOwner(frame.method, args, operation);
    }).then(value => complete(operation, true, value), error => complete(operation, false, error)).catch(error => {
      storageFailed(error);
      if (operation.status !== 'unknown') {
        operation.status = 'unknown'; operation.durable = false; broadcast(unknownResult(operation));
      }
    }).finally(() => {
      pendingBytes -= pendingSizes.get(operation) || 0; pendingSizes.delete(operation);
      // The worker may publish `sleep.json` only after the hibernate receipt
      // is durable. A receipt that could not be written leaves the owner awake.
      if (operation.method === 'hibernate' && operation.status === 'completed' && operation.result?.ok === true && !persistenceFailure) { sleptAt = Date.now(); sleepingReady = true; }
    });
  }
  function complete(operation, ok, value) {
    if (closed || operation.status === 'unknown') return;
    const control = CONTROLS.has(operation.method);
    const result = { type: 'result', opId: operation.opId, digest: operation.digest, ok, durable: operation.durable };
    if (ok) result.value = operation.method === 'elicitation' ? { ok: value?.ok, requestId: value?.requestId, action: value?.action } : json(value ?? null);
    else result.error = operation.method === 'elicitation' ? { code: String(value?.code || 'elicitation_failed'), message: 'Form response failed' } : publicError(value);
    const bytes = recordBytes(result);
    // Reserve the actual single-operation query envelope, not just the result
    // frame. The small extra margin also covers a later non-durable control
    // receipt annotation if fsync fails. Reconnect queries must fit in one frame.
    const queryBytes = recordBytes({ v: 1, type: 'operations', operations: [{
      opId: operation.opId, method: operation.method, digest: operation.digest, status: 'completed', result,
    }] });
    if (queryBytes + 128 > maxFrameBytes || recordBytes({ v: 1, ...result }) > maxFrameBytes || (!control && resultBytes + bytes > maxResultBytes) || (control && bytes > 4096)) {
      storageFailed(fail('result_limit', 'Operation ran but its result exceeds the retained result budget; outcome unknown'));
      if (!control) return;
      // Safety receipts themselves are bounded independently of arbitrary SDK
      // return values. Do not claim success when a control result is ambiguous.
      delete result.value; result.ok = false;
      result.error = { code: 'remote_outcome_unknown', message: 'Safety control result was too large; outcome unknown' };
    }
    const final = { ...operation, status: 'completed', completedAt: Date.now(), result };
    if (control) {
      try {
        if (persistenceFailure || !operation.durable) throw fail('persistence_failed', 'Safety receipt is not durable');
        appendJournal(operationFd, final, true);
      } catch (error) {
        final.durable = result.durable = false;
        if (ok && result.value && typeof result.value === 'object') result.value = { ...result.value, durable: false, outcome: 'unknown' };
        if (error.code !== 'journal_limit' && error.code !== 'persistence_failed') storageFailed(error);
      }
      Object.assign(operation, final);
    } else {
      try { appendJournal(operationFd, final); }
      catch (error) { storageFailed(error); return; }
      resultBytes += bytes; Object.assign(operation, final);
    }
    broadcast(result); stateSoon();
  }
  function handle(peer, frame) {
    if (peer.fatal) return;
    if (!peer.authenticated) {
      if (peer.attaching) throw fail('attach_pending', 'Wait for attach acknowledgement');
      peer.attaching = true;
      attach(peer, frame).catch(error => { send(peer, { type: 'error', error: publicError(error) }); peer.socket.end(); });
      return;
    }
    if (peer.replaying) throw fail('attach_pending', 'Wait for attach acknowledgement');
    if (frame.v !== 1) throw fail('protocol_version', 'Unsupported broker protocol');
    if (idleWindow) peer.lastReceived = monotonicNow();
    if (frame.type === 'call') return call(peer, frame);
    if (frame.type === 'query') {
      if (frame.epoch != null && frame.epoch !== epoch) throw fail('epoch_mismatch', 'Execution owner epoch changed');
      if (!Array.isArray(frame.opIds) || frame.opIds.length > 256 || frame.opIds.some(id => typeof id !== 'string' || id.length > 256)) throw fail('bad_query', 'Invalid operation query');
      send(peer, { type: 'operations', operations: frame.opIds.map(opId => { const op = operations.get(opId); return op ? { opId, method: op.method, digest: op.digest, status: op.status, ...(op.result ? { result: op.result } : {}) } : { opId, status: 'not_found' }; }) });
      return;
    }
    if (frame.type === 'ack') {
      if (frame.epoch !== epoch || !Number.isSafeInteger(frame.throughSeq) || frame.throughSeq < (peer.ack || 0) || frame.throughSeq > headSeq) throw fail('bad_ack', 'Invalid contiguous event acknowledgement');
      peer.ack = frame.throughSeq; return; // Retention is not trimmed by client ACK.
    }
    if (frame.type === 'detach') { peer.socket.end(); return; }
    throw fail('bad_message', 'Unknown broker message');
  }
  const server = net.createServer(socket => {
    const peer = { socket, authenticated: false, attaching: false, replaying: false, queue: [], queuedBytes: 0, input: Buffer.alloc(0) };
    clients.add(peer);
    peer.authTimer = setTimeout(() => socket.destroy(), 10000); peer.authTimer.unref();
    socket.on('error', () => {});
    socket.on('close', () => { clearTimeout(peer.authTimer); clients.delete(peer); });
    socket.on('data', chunk => {
      peer.input = Buffer.concat([peer.input, chunk]);
      let end;
      while ((end = peer.input.indexOf(10)) >= 0) {
        if (end > maxFrameBytes) { socket.destroy(); return; }
        const line = peer.input.subarray(0, end); peer.input = peer.input.subarray(end + 1);
        if (!line.length) continue;
        let frame;
        try {
          try { frame = JSON.parse(line.toString('utf8')); } catch { throw fail('bad_json', 'Malformed broker JSON frame'); }
          if (!frame || typeof frame !== 'object' || Array.isArray(frame)) throw fail('bad_message', 'Expected a protocol object');
          handle(peer, frame);
        } catch (error) {
          send(peer, { type: 'error', opId: typeof frame?.opId === 'string' ? frame.opId : undefined, error: publicError(error) });
          if (!peer.authenticated) { socket.end(); return; }
        }
      }
      if (peer.input.length > maxFrameBytes) socket.destroy();
    });
  });
  server.on('error', () => {});
  const api = {
    session,
    get identity() { return { id, epoch, binding }; },
    get headSeq() { return headSeq; },
    get terminalSnapshot() { return terminalReady && !persistenceFailure ? { id, epoch, binding: json(binding), baseSeq, ...snapshot() } : null; },
    // Available only once the hibernate receipt is durable and no persistence
    // failure followed it: what the worker writes as `sleep.json`.
    get sleepingSnapshot() {
      if (!sleepingReady || persistenceFailure) return null;
      const { state, requests } = snapshot();
      return { v: 1, id, epoch, binding: json(binding), pid: process.pid, ...(pidStart === null ? {} : { pidStart }), baseSeq, headSeq, generation, sessionId: session.sessionId, sleptAt, state, requests, forkReservation: null };
    },
    get clients() { return clients.size; },
    // An internal check, never an RPC. Only the worker may call this, and only
    // after it is ready to publish the resulting durable sleep receipt.
    async pollDetachedSleep() {
      if (!idleWindow || !listening || shuttingDown || hibernating) return false;
      const at = monotonicNow();
      for (const peer of clients) {
        if (peer.authenticated && !peer.replaying && at - peer.lastReceived >= DETACHED_PEER_LEASE_MS) peer.socket.destroy();
      }
      // An observation may temporarily delay the transition while replaying, but
      // does not restart the user-idle window. An authenticated control attach does.
      const controlled = [...clients].some(peer => peer.authenticated && peer.mode === 'control');
      const quiet = !controlled && notIdleReasons().length === 0 &&
        ![...operations.values()].some(operation => operation.status !== 'completed');
      if (!idleWindow.ready(quiet) || clients.size !== 0) return false;
      await hibernate(); // Synchronously fences new work before releasing the Agent.
      if (persistenceFailure) return false;
      sleptAt = Date.now(); sleepingReady = true;
      return true;
    },
    get resourceUsage() { return { journalBytes, stateBytes, controlJournalBytes, pendingBytes, resultBytes, ordinaryOperations, controlOperations }; },
    get operations() { return new Map([...operations].map(([id, op]) => [id, json(op)])); },
    async listen(socketPath) {
      if (listening || shuttingDown || !isAbsolute(socketPath) || resolve(socketPath) !== socketPath) throw fail('unsafe_socket', 'Socket must use a canonical absolute path');
      privateDirectory(dirname(socketPath));
      await new Promise((resolveListen, reject) => {
        const error = value => { server.off('listening', ready); reject(value); };
        const ready = () => { server.off('error', error); resolveListen(); };
        server.once('error', error); server.once('listening', ready); server.listen(socketPath);
      });
      chmodSync(socketPath, 0o600); listening = true; return api;
    },
    // Stops accepting attaches while the sockets of the clients already served
    // stay open: a helper that connects afterwards falls back to `sleep.json`.
    stopListening() {
      if (!listening) return;
      listening = false; server.close(() => {});
    },
    start() {
      if (!listening || shuttingDown) return Promise.reject(fail('not_listening', 'Listen before starting the execution owner'));
      if (!started) started = (async () => {
        const resumeId = typeof session.resumeSessionId === 'string' ? session.resumeSessionId : '';
        const settleStartup = ({ failed = false } = {}) => {
          bufferingStartup = false;
          for (const event of startupEvents) {
            try { appendEvent(id, event); } catch (error) { if (!failed) throw error; }
          }
          startupEvents.length = 0;
          if (failed) stateSoon();
        };
        try {
          await session.start();
        } catch (error) {
          if (!fallbackOnResumeFailure || !resumeId) {
            settleStartup({ failed: true });
            throw error;
          }
          // The resume failed before the owner published any state. Discard that trial
          // and start a fresh Agent session in the same owner.
          const failedSession = session;
          if (failedSession.opts) { failedSession.opts.onEvent = undefined; failedSession.opts.persistMetadata = undefined; }
          try {
            await failedSession.dispose();
            // On a managed host the trial's Agent must be gone before the fresh one starts,
            // or its process group would outlive the attempt that was discarded.
            if (waitForAdapterExit) await waitForAdapterExit(failedSession);
          } catch {}
          startupEvents.length = 0;
          session = createSession(sessionHooks);
          session.resumeSessionId = '';
          if (session.opts) session.opts.resumeSessionId = '';
          session.replayedToolCalls?.clear?.();
          session.replayedMessages?.clear?.();
          try {
            await session.start();
          } catch (fallbackError) {
            settleStartup({ failed: true });
            throw fallbackError;
          }
        }
        settleStartup();
        try { persistState(); } catch (error) { storageFailed(error); throw error; }
        stateSoon(); return session;
      })();
      return started;
    },
    dispose() { return shutdown(false); },
    close() { return shutdown(true); }
  };
  function shutdown(closeSession) {
    if (shutdownPromise) return shutdownPromise;
    shuttingDown = true;
    shutdownPromise = (async () => {
      try { if (closeSession) await closeOwner(); else await session.dispose(); }
      finally {
        for (const peer of clients) peer.socket.destroy();
        if (listening) await new Promise(resolve => server.close(resolve));
        closed = true; closeSync(operationFd); closeSync(forkFd); closeSync(dirFd);
      }
    })();
    return shutdownPromise;
  }
  return api;
}
