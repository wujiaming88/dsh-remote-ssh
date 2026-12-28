/** Host facade for a remote-owned ACP session. SSH is only a replaceable link. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { AcpSession } from './acp.js';
import { AcpError, deferred, withTimeout } from './acp-core.js';
import { prepareSteeringPrompt } from './acp-steering.js';
import { ACP_EVENT_VERSION } from './acp-store.js';
import { createDurableLink } from './durable-link.js';
import { buildDurableLaunchSpec } from './durable-launch.js';
import { classifyCommit, evictableAdmission } from './metadata-store.js';

export const DURABLE_PROTOCOL = 'dsh-acp-broker/1';
const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
const FORK_RESERVATION_TIMEOUT_MS = 20000;
const SESSION_FIELDS = ['id', 'agent', 'cwd', 'remotePath', 'configuredRemotePath', 'remoteRuntimeDir', 'agentPath', 'workspaceId', 'dshSessionId', 'generation', 'eventSeq', 'createdAt', 'resumeSessionId'];
// What the owner locator says about a hibernated owner. `sleeping` is written only from the helper's sleeping
// attach, which it serves once `sleep.json` is durable and the owner's process is gone, and cleared when a new
// owner has been adopted. The epoch and head sequence are what a wake must match.
const SLEEPING_FIELDS = ['sleeping', 'sleepingEpoch', 'sleepHeadSeq', 'sleptAt'];
const WAKE_EPOCH = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const wakeUnconfirmed = () => new AcpError('The expected replacement owner could not be confirmed; wake was not resent', 'remote_wake_unconfirmed');

/** Locator credentials never belong in browser snapshots or public event journals. */
export function publicRemoteExecution(value) {
  if (!value) return undefined;
  // `persistenceError` and `outcome` are diagnostic only (a code and a word) and
  // carry no locator material. Without them the reader only ever saw a generic
  // "persistence unavailable" and could not tell a full disk from a lost owner.
  // `sleeping` and `sleptAt` are what the page renders a hibernated owner from; the sleeping epoch and
  // head sequence stay with the locator.
  const sleepFields = Object.hasOwn(value, 'wakeIntent') ? [] : ['sleeping', 'sleptAt'];
  return Object.fromEntries(['protocol', 'id', 'epoch', 'taskStatus', 'busy', 'pendingTurns', 'lastRemoteSeq', 'persistenceError', 'outcome', ...sleepFields].filter(key => value[key] !== undefined).map(key => [key, value[key]]));
}

function durableActiveTurn(value) {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      typeof value.id !== 'string' || !value.id ||
      !(value.requestId === null || typeof value.requestId === 'string' && value.requestId) ||
      typeof value.settled !== 'boolean' || typeof value.completionReceived !== 'boolean') throw new AcpError('Invalid remote active turn', 'durable_event_invalid');
  return { id: value.id, requestId: value.requestId, settled: value.settled, completionReceived: value.completionReceived };
}

function identityBinding(session) {
  const profile = session.profile;
  return {
    profileId: String(profile.id || session.opts.profileId || ''),
    host: String(profile.host || ''), user: String(profile.user || ''), port: Number(profile.port || 22), proxyJump: String(profile.proxyJump || ''),
    workspaceId: session.workspaceId, dshSessionId: session.dshSessionId,
    agent: session.agent, cwd: session.cwd, remotePath: session.remotePath, configuredRemotePath: session.configuredRemotePath,
    remoteRuntimeDir: session.remoteRuntimeDir, agentPath: session.agentPath, generation: session.generation,
  };
}

/** Composition, rather than inheritance, keeps the worker's AcpSession independent. */
export function createDurableSession({ acquireWakePermit, resolveDetachedIdleMs, ...options } = {}) {
  const session = new AcpSession(options);
  // Runtime supplies this only from canonical user-turn boundaries for an old
  // owner. Undefined means no evidence was supplied; null means proven absent.
  if (options.activeTurn !== undefined) session.activeTurn = durableActiveTurn(options.activeTurn);
  const baseState = session.state.bind(session);
  const baseSubscribe = session.subscribe.bind(session);
  let link = null, starting = null, remoteState = null;
  let wakePermitController = null;
  let hibernation = null;
  // How long the facade keeps re-attaching, with this pause between attempts, while an owner that has begun to
  // hibernate is still exiting (the worker waits for its last client, for at most two seconds, then exits).
  const EXIT_RETRY_MS = options.exitRetryMs ?? 250, EXIT_RETRIES = options.exitRetries ?? 6;
  // True while a launch that replaces the owner (recreate, wake) is in flight: the first frame then names a new epoch.
  let adopting = false;
  // The journal writes still in flight when the journal batches them; the cursor and a snapshot's head wait for them.
  let journalWrites = null, pendingSeq = 0;
  // Display-only projection. Executable queued content belongs exclusively to the owner.
  let queuedMessages = clone(options.queuedMessages || []);
  let disposed = false, attached = false, interrupted = false;
  const interruption = deferred(); interruption.promise.catch(() => {});
  const waitLocal = promise => Promise.race([promise, interruption.promise]);
  const operations = new Map(), stateSubscribers = new Set();
  // What keeps this facade attached for its own sake: an open client stream (lib/stream-liveness.js) holds it, and the
  // Host's idle LRU (lib/idle-lru.js) lets go only of a facade nothing holds.
  let holds = 0;
  const admissionEntries = options.nativeAdmissions || [];
  // An admission whose content was given up keeps its fingerprint and turn only: a retry under the same identity is
  // answered by the owner's deduplication and must not be admitted, or recorded, a second time.
  session.nativeAdmissions = new Map(admissionEntries.filter(entry => entry && entry.content !== undefined).map(entry => [entry.requestId, clone(entry.content)]));
  session.nativeAdmissionTombstones = new Map(admissionEntries.filter(entry => entry && entry.content === undefined).map(entry => [entry.requestId, { fingerprint: entry.fingerprint, turnId: entry.turnId, settledAt: entry.settledAt }]));
  session.nativeAdmissionFingerprints = new Map(admissionEntries.filter(entry => entry.fingerprint).map(entry => [entry.requestId, entry.fingerprint]));
  session.remoteExecution = options.remoteExecution ? clone(options.remoteExecution) : null;
  session.transportState = 'detached';
  session.lastTransportError = null;
  Object.defineProperty(session, 'alive', { get: () => !disposed && !interrupted && !wakePermitController && !['error', 'disconnected'].includes(session.transportState) && ['starting', 'ready', 'prompting'].includes(session.status) });
  // These are projections only. The actual permission deferreds live remotely.
  let permissions = [];
  session.broker.list = () => clone(permissions);

  // A critical change is committed before the caller goes on. A frame that changed nothing the next attach cannot rebuild
  // is checkpointed, which the store coalesces with the frames that follow.
  function persist({ critical = true } = {}) { options.persistMetadata?.(session, { critical }); }
  // What the store keeps of this Session that the next attach cannot rebuild, as recordOf writes it. Against the stored
  // record it says whether a frame changed anything critical.
  const CRITICAL_FIELDS = ['requests', 'remoteExecution', 'side', 'dshSessionId', 'generation', 'sessionId'];
  function frameIsCritical() {
    const stored = options.eventStore?.get?.(session.id), requests = [...session.requests.values()];
    const next = { requests: [...requests.filter(r => r.kind === 'queue' || r.kind === 'steer'), ...requests.filter(r => r.kind !== 'queue' && r.kind !== 'steer').slice(-1000)].map(({ promise, ...request }) => request),
      remoteExecution: session.remoteExecution, side: session.side, dshSessionId: session.dshSessionId, generation: session.generation, sessionId: session.sessionId };
    return classifyCommit(stored ? Object.fromEntries(CRITICAL_FIELDS.map(key => [key, stored[key]])) : null, next) === 'critical';
  }
  function rememberTask() {
    if (!session.remoteExecution) return;
    session.remoteExecution = { ...session.remoteExecution,
      taskStatus: remoteState?.status || session.status,
      busy: remoteState?.busy ?? session.busy,
      pendingTurns: remoteState?.pendingTurns ?? session.pendingTurns,
      lastRemoteSeq: session.eventSeq,
      // Carry the persistence diagnosis forward so it survives a Host restart;
      // it is what lets the reader (and the recreate action) tell why the
      // owner stopped. Cleared together with the error once a new owner runs.
      ...(remoteState?.persistenceError ? { persistenceError: remoteState.persistenceError, outcome: remoteState.outcome ?? 'unknown' } : {}),
    };
  }
  function notifyActivity() {
    for (const observer of [...stateSubscribers]) { try { observer(session.state()); } catch {} }
    try { options.onActivity?.(); } catch {}
  }
  session.subscribeState = (observer, { replay = true } = {}) => {
    stateSubscribers.add(observer);
    if (replay) observer(session.state());
    return () => stateSubscribers.delete(observer);
  };
  session.retain = () => {
    holds++;
    let released = false;
    return () => { if (released) return; released = true; holds = Math.max(0, holds - 1); };
  };
  // Whether the facade may be let go without losing anything a later attach cannot rebuild: no attach, turn, operation or
  // fork in flight, nothing waiting for the person, no journal write still settling and nothing holding it. `reasons`
  // names everything that keeps it, for the counts of whoever asks.
  session.idleState = () => {
    const reasons = [];
    if (disposed || interrupted) reasons.push('detached');
    if (starting) reasons.push('starting');
    if (!attached) reasons.push('unattached');
    if (journalWrites) reasons.push('journal');
    if (operations.size) reasons.push('operation');
    if (session.pendingTurns > 0 || session.activeTurn || session.agentTurn || session.cancelling) reasons.push('turn');
    if (permissions.length || session.pendingElicitations.size) reasons.push('input');
    if (session.forking || session.remoteForkReservation) reasons.push('fork');
    if (holds > 0) reasons.push('held');
    return { safe: reasons.length === 0, reasons };
  };
  function applyState(frame, { critical } = {}) {
    if (disposed) return;
    const snapshot = frame?.state || frame;
    if (!snapshot || typeof snapshot !== 'object') return;
    if (frame?.epoch && session.remoteExecution?.epoch && frame.epoch !== session.remoteExecution.epoch) throw new AcpError('Remote owner epoch changed', 'broker_epoch_mismatch');
    if (frame?.generation && frame.generation !== session.generation || snapshot.generation && snapshot.generation !== session.generation) throw new AcpError('Remote snapshot generation changed', 'durable_event_invalid');
    // The journal never lags the cursor the head is checked against: a batch still waiting goes out first, and an
    // event whose journal write is still in flight finishes before the head is compared with the cursor.
    options.eventStore?.flush?.(session.id);
    if (journalWrites) return journalWrites.then(() => applyState(frame, { critical }));
    const head = frame?.headSeq ?? snapshot.cursor?.seq;
    if (Number.isSafeInteger(head) && head > session.eventSeq) throw new AcpError('Remote snapshot arrived before its durable events', 'durable_event_gap');
    const hasActiveTurn = Object.hasOwn(snapshot, 'activeTurn');
    const activeTurn = hasActiveTurn ? durableActiveTurn(snapshot.activeTurn) : undefined;
    remoteState = clone(snapshot);
    if (Array.isArray(snapshot.queuedMessages)) queuedMessages = clone(snapshot.queuedMessages);
    if (Object.hasOwn(frame || {}, 'forkReservation')) session.remoteForkReservation = clone(frame.forkReservation);
    for (const key of ['sessionId', 'status', 'config', 'commands', 'capabilities', 'title', 'titleStatus', 'lastError', 'lastErrorCode', 'lastErrorReason', 'startedAt', 'permissionStatus', 'pendingTurns', 'steeringUncertain']) {
      if (snapshot[key] === undefined) continue;
      // A failed start reports an empty sessionId. Never let that erase the Agent
      // session the Host remembers and may try to resume on the next rebuild.
      if (key === 'sessionId' && !snapshot[key]) continue;
      session[key] = clone(snapshot[key]);
    }
    // A healthy owner reports neither field. Only clear them when the frame is
    // a real state (not a liveness-only frame), so a stale diagnosis cannot
    // outlive the failure that produced it.
    if (snapshot.status !== undefined) {
      for (const key of ['persistenceError', 'outcome']) {
        if (snapshot[key] !== undefined) session[key] = clone(snapshot[key]);
        else delete session[key];
      }
    }
    if (typeof snapshot.remotePath === 'string') session.remotePath = snapshot.remotePath;
    if (typeof snapshot.permission === 'string') session.permissionMode = snapshot.permission;
    if (snapshot.permissionStatus?.requested) session.requestedPermission = snapshot.permissionStatus.requested;
    // Old owners omit this field: only canonical replay may then supply the
    // identity. A new owner's explicit null is authoritative even while busy.
    if (hasActiveTurn) session.activeTurn = clone(activeTurn);
    if (snapshot.busy === true && !session.pendingTurns) session.pendingTurns = 1;
    permissions = clone(snapshot.pendingPermissions || []);
    session.pendingElicitations = new Map((snapshot.pendingElicitations || []).map(event => [String(event.requestId), { event: clone(event) }]));
    const requests = frame?.requests || snapshot.requests;
    if (Array.isArray(requests)) session.requests = new Map(requests.map(request => [request.requestId, clone(request)]));
    rememberTask();
    // A forced commit (the snapshot after an operation) is durable before the caller goes on.
    persist({ critical: critical ?? frameIsCritical() });
    notifyActivity();
  }
  function receive(event) {
    if (disposed) return;
    if (!event || event.eventVersion !== ACP_EVENT_VERSION || event.generation !== session.generation || !Number.isSafeInteger(event.seq) || event.seq < 1) throw new AcpError('Invalid canonical remote event', 'durable_event_invalid');
    // Events may arrive in a synchronous burst while an earlier one is still being written to a
    // batching journal: each is accepted in order behind the last one accepted, and the cursor
    // itself still moves only once its own write is on disk.
    const accepted = Math.max(session.eventSeq, pendingSeq);
    if (event.seq <= accepted) return;
    if (event.seq !== accepted + 1) throw new AcpError('Remote event sequence has a gap', 'durable_event_gap');
    pendingSeq = event.seq;
    return record(event); // a batching journal settles once the event is on disk
  }
  function record(event) {
    // Remote data cannot inject locally admitted asset references or raw content
    // into the native writer. Native admission is read through nativeContentFor.
    const canonical = clone(event);
    delete canonical.nativeContent;
    if (canonical.type === 'turn_start') delete canonical.content;
    // Do not advance the replay cursor unless the journal append succeeded.
    const advance = () => published(canonical);
    const written = options.persistCanonicalEvent ? options.persistCanonicalEvent(canonical, session) : options.onEvent?.(canonical, session);
    // A journal that batches its writes answers with a promise; the cursor waits for it.
    if (written && typeof written.then === 'function') {
      const settled = journalWrites = (journalWrites || Promise.resolve()).catch(() => {}).then(() => written).then(advance);
      const done = () => { if (journalWrites === settled) { journalWrites = null; pendingSeq = session.eventSeq; } };
      settled.then(done, done);
      return settled;
    }
    advance();
  }
  function published(canonical) {
    if (canonical.seq !== session.eventSeq + 1) throw new AcpError('Remote event sequence has a gap', 'durable_event_gap');
    session.eventSeq = canonical.seq;
    session.events.push(canonical);
    if (session.events.length > session.maxEvents) session.events.splice(0, session.events.length - session.maxEvents);
    if (canonical.type === 'queue_snapshot' && Array.isArray(canonical.queuedMessages)) queuedMessages = clone(canonical.queuedMessages);
    if (canonical.type === 'turn_start') {
      const userPrompt = canonical.initiator !== 'agent' && canonical.submitted !== false;
      session.activeTurn = userPrompt ? { id: canonical.turnId, requestId: canonical.requestId } : null;
      session.status = 'prompting';
      session.pendingTurns = Math.max(1, session.pendingTurns);
      for (const observer of [...session.turnLifecycleSubscribers]) { try { observer(canonical); } catch {} }
    } else if (canonical.type === 'stop') {
      if (session.activeTurn?.id === canonical.turnId) session.activeTurn = null;
      session.pendingTurns = Number(canonical.pendingTurns) || 0;
      if (!session.pendingTurns && session.status === 'prompting') session.status = 'ready';
    }
    rememberTask();
    // The canonical journal is already durable before the cursor advances.
    // State frames, attach completion and Host detach persist this metadata;
    // rewriting the whole sessions snapshot for every event only stalls the
    // shared Host and does not add another recovery guarantee; the frame after it is coalesced by the store.
    for (const observer of [...session.subscribers]) { try { observer(canonical); } catch {} }
    options.onCanonicalEvent?.(canonical, session);
  }
  function onIdentity(identity) {
    if (!identity || !identity.id || !identity.token || !identity.binding) throw new AcpError('Invalid durable owner identity', 'durable_identity_invalid');
    const previous = session.remoteExecution;
    if (previous && (identity.id !== previous.id || identity.token !== previous.token || JSON.stringify(identity.binding) !== JSON.stringify(previous.binding) || previous.epoch && identity.epoch && previous.epoch !== identity.epoch && !adopting)) throw new AcpError('Remote owner identity changed', 'broker_epoch_mismatch');
    session.remoteExecution = { ...previous, ...clone(identity), protocol: DURABLE_PROTOCOL, lastRemoteSeq: session.eventSeq };
    if (previous?.epoch && previous.epoch !== session.remoteExecution.epoch) delete session.remoteExecution.hibernateAttempt;
    try { persist(); } catch (error) { session.remoteExecution = previous; throw error; }
  }
  function onConnection(value) {
    if (disposed) return;
    const status = typeof value === 'string' ? value : value?.state || value?.status;
    session.transportState = status || 'reconnecting';
    session.lastTransportError = typeof value === 'object' ? value.error?.message || value.message || null : null;
    // The remote host reports the original owner gone without a record of how
    // it ended, so every later attach is refused the same way. The Session keeps
    // that where its own state is written from: it is what lets the explicit
    // rebuild be allowed, and a new owner clears it.
    if (value?.code === 'remote_broker_lost' && session.remoteExecution && !session.remoteExecution.wakeIntent) session.remoteExecution = { ...session.remoteExecution, outcome: 'unknown' };
    // A dropped SSH link never settles a turn, cancels a gate or changes status.
    notifyActivity();
  }
  // Which Node.js the interactive shell last resolved on the owner's host. It
  // is kept with the owner's record and is all a later attach needs to run
  // (durable-launch.js): an attach starts nothing. The Agent runs in the owner
  // the creating launch started, with that shell's environment, and keeps it.
  // A note that cannot be written is not worth keeping only in memory.
  function rememberNode(nodePath) {
    if (disposed || typeof nodePath !== 'string' || !nodePath.startsWith('/') || /[\0\r\n]/.test(nodePath)) return;
    if (session.remoteExecution.nodePath === nodePath) return;
    const previous = session.remoteExecution;
    session.remoteExecution = { ...previous, nodePath };
    try { persist(); } catch (error) { session.remoteExecution = previous; }
  }

  session._guardFork = () => {
    if (session.forking || session.remoteForkReservation) throw new AcpError('Session fork is in progress', 'fork_busy');
  };
  session.reserveFork = async operation => {
    if (disposed || interrupted || !link) throw new AcpError('Durable source is detached', 'remote_detached');
    const value = { operationId: operation.operationId, childId: operation.childId };
    await withTimeout(waitLocal(link.call('beginFork', value, { opId: 'fork-reserve:' + operation.operationId })),
      FORK_RESERVATION_TIMEOUT_MS, 'Remote fork reservation');
    session.remoteForkReservation = value;
  };
  session.releaseFork = async operation => {
    if (disposed || interrupted || !link) throw new AcpError('Durable source is detached', 'remote_detached');
    await withTimeout(waitLocal(link.call('endFork', { operationId: operation.operationId, childId: operation.childId }, { opId: 'fork-release:' + operation.operationId })),
      FORK_RESERVATION_TIMEOUT_MS, 'Remote fork release');
    session.remoteForkReservation = null;
  };

  session.validateNativeContentInput = (requestId, fingerprint) => {
    const id = String(requestId), previous = session.nativeAdmissionFingerprints.get(id);
    // A settled admission answers the same identity from its fingerprint, and refuses a different input like a live one.
    if (session.nativeAdmissionTombstones.has(id)) {
      if (!previous) throw new AcpError('Previous native admission has no input proof; do not resend with this requestId', 'request_outcome_unknown');
      if (previous !== fingerprint) throw new AcpError('Request input differs from its durable native admission', 'request_conflict');
      return;
    }
    if (!session.nativeAdmissions.has(id)) return;
    if (!previous) throw new AcpError('Previous native admission has no input proof; do not resend with this requestId', 'request_outcome_unknown');
    if (previous !== fingerprint) throw new AcpError('Request input differs from its durable native admission', 'request_conflict');
  };
  session.registerNativeContent = (requestId, content, fingerprint) => {
    const id = String(requestId || '');
    if (!id || !Array.isArray(content)) throw new AcpError('Native admission requires a requestId and content', 'native_content_admission_required');
    // Settled: the owner deduplicates the retry, so nothing is admitted or persisted again.
    if (session.nativeAdmissionTombstones.has(id)) return;
    if (fingerprint) session.validateNativeContentInput(id, fingerprint);
    const previous = session.nativeAdmissions.get(id), previousFingerprint = session.nativeAdmissionFingerprints.get(id), next = clone(content);
    if (previous && JSON.stringify(previous) !== JSON.stringify(next)) throw new AcpError('Request content differs from its durable admission', 'request_conflict');
    session.nativeAdmissions.set(id, next);
    if (fingerprint) session.nativeAdmissionFingerprints.set(id, fingerprint);
    try { persist(); } catch (error) {
      if (previous) session.nativeAdmissions.set(id, previous); else session.nativeAdmissions.delete(id);
      if (previousFingerprint) session.nativeAdmissionFingerprints.set(id, previousFingerprint); else session.nativeAdmissionFingerprints.delete(id);
      throw error;
    }
  };
  session.nativeContentFor = event => {
    if (!event?.requestId || event.generation !== session.generation) return undefined;
    return clone(session.nativeAdmissions.get(String(event.requestId)));
  };
  session.nativeAdmissionState = requestId => session.nativeAdmissionTombstones.has(String(requestId)) ? 'settled' : session.nativeAdmissions.has(String(requestId)) ? 'admitted' : 'none';
  // Gives up the content of every admission the owner finished or removed and whose native mirror the recorder confirms
  // (lib/metadata-store.js evictableAdmission). What is left is a tombstone; the write that follows is a checkpoint.
  session.settleNativeAdmissions = recordedTurnIds => {
    if (typeof recordedTurnIds !== 'function') return 0;
    let settled = 0;
    for (const [id] of [...session.nativeAdmissions]) {
      const request = session.requests.get(id);
      if (!evictableAdmission(request, recordedTurnIds)) continue;
      const tombstone = { fingerprint: session.nativeAdmissionFingerprints.get(id), turnId: request?.turnId, settledAt: Date.now() };
      // The store writes the tombstone over the content first; a Session it does not hold keeps the content.
      const store = options.eventStore;
      if (store?.settleAdmission && !store.settleAdmission(session.id, id, tombstone)) continue;
      session.nativeAdmissions.delete(id);
      session.nativeAdmissionTombstones.set(id, tombstone);
      settled++;
    }
    if (settled) persist({ critical: false });
    return settled;
  };
  // Editing a still-queued message changes only its text. Attachment blocks and
  // the request identity stay intact, so no asset is re-read or re-admitted.
  function replaceAdmittedText(content, value) {
    if (!Array.isArray(content)) return content;
    const blocks = clone(content), index = blocks.findIndex(block => block?.type === 'text');
    if (index >= 0) {
      if (value) blocks[index] = { ...blocks[index], text: value };
      else blocks.splice(index, 1);
    } else if (value) blocks.unshift({ type: 'text', text: value });
    return blocks;
  }
  session.subscribe = (observer, opts) => baseSubscribe(observer, opts);
  session.state = () => ({ ...baseState(),
    queuedMessages: clone(queuedMessages),
    transportState: session.transportState,
    lastTransportError: session.lastTransportError,
    remoteTaskStatus: remoteState?.status || session.remoteExecution?.taskStatus || session.status,
    forking: session.forking || !!session.remoteForkReservation,
    remoteExecution: publicRemoteExecution(session.remoteExecution),
    resumable: !!session.remoteExecution && session.remoteExecution.taskStatus !== 'closed',
  });

  // What the owner is launched with: the Session's retained options, the deduplicated requests and the configuration
  // a new owner must apply. An automatic reboot rebuild first tries the Agent session the lost owner was using; a
  // wake resumes the Agent session the record names. Both are told which message and tool-call ids the Host's
  // journal already holds, so history the Agent replays after `session/resume` is not written again (lib/acp.js
  // _replayedUpdate). If the rebuild's resume fails, the worker starts a fresh Agent session in the same owner
  // (lib/durable-broker.js).
  function ownerOptions(wake, resumeRecreate = false) {
    const value = Object.fromEntries(SESSION_FIELDS.map(key => [key, session[key]]));
    Object.assign(value, { requests: [...session.requests.values()].map(({ promise, ...request }) => clone(request)), permission: session.requestedPermission, modeId: options.modeId, model: options.model,
      forkSessionId: options.forkSessionId, forkConfig: options.forkConfig, forkOrigin: session.forkOrigin,
      title: session.title, titleStatus: session.titleStatus,
    });
    if (options.recreate === true) value.resumeSessionId = '';
    if (wake) {
      value.resumeSessionId = session.sessionId || value.resumeSessionId;
      if (!value.resumeSessionId) throw new AcpError('The sleeping owner left no Agent session to resume', 'session_not_resumable');
    } else if (resumeRecreate) {
      value.resumeSessionId = session.sessionId;
    }
    if (wake || resumeRecreate) {
      value.replayedIds = { toolCalls: [...new Set(session.events.filter(event => event?.toolCallId).map(event => String(event.toolCallId)))], messages: [...new Set(session.events.filter(event => event?.messageId).map(event => String(event.messageId)))] };
    }
    return value;
  }
  function launchSpec({ create, wake, ownerIdentity, nodePath, detachedIdleMs, resumeRecreate = false }) {
    return waitLocal((options.buildDurableLaunchSpec || buildDurableLaunchSpec)({ ...options,
      detachedIdleMs,
      traceWake: !!wake && detachedIdleMs > 0,
      agent: session.agent, remotePath: session.remotePath, remoteRuntimeDir: session.remoteRuntimeDir,
      identity: ownerIdentity, nodePath, create, sessionOptions: ownerOptions(wake, resumeRecreate), ...(options.recover ? { recover: options.recover } : {}), ...(options.recreate === true ? { recreate: true } : {}), ...(resumeRecreate ? { resumeFallback: true } : {}), ...(wake ? { wake } : {}),
    }));
  }
  function makeLink(spec, ownerIdentity, create, beforeWakeCommit, persistWakeCommit, prepareWakeOffer) {
    return (options.createDurableLink || createDurableLink)({ launchSpec: spec, spawn: session.spawn,
      profile: session.profile, beforeSsh: options.beforeSsh,
      ...(beforeWakeCommit ? { beforeWakeCommit } : {}),
      ...(persistWakeCommit ? { persistWakeCommit } : {}),
      ...(prepareWakeOffer ? { prepareWakeOffer } : {}),
      env: { ...process.env, ...options.env }, identity: ownerIdentity, create, afterSeq: session.eventSeq,
      getCursor: () => session.eventSeq, onEvent: receive, onState: applyState, onConnection, onIdentity, onLauncher: rememberNode,
      onReconnected: options.onReconnected,
      reconnectGate: options.reconnectGate, reconnectKey: session.profile ? [session.profile.host, session.profile.user, session.profile.port || 22].join('|') : undefined,
      // The launcher waits for an Agent's declared start; this first attach must not give up before it.
      ...(Number.isSafeInteger(session.def?.startTimeoutMs) ? { firstAttachTimeoutMs: session.def.startTimeoutMs } : {}),
    });
  }
  // The owner identity without the fields a replacement owner must not inherit: a dead epoch (the link fences on
  // `identity.epoch` and would reject the new owner's first frame as an epoch change) and a stale diagnosis (it
  // must not travel with the identity, or the new owner's first frame would write it back over the Session).
  function retainedIdentity() {
    const { epoch: _droppedEpoch, persistenceError: _lostError, outcome: _lostOutcome, ...retained } = clone(session.remoteExecution);
    return retained;
  }
  function updateLocator(change) {
    const previous = session.remoteExecution;
    session.remoteExecution = change({ ...previous });
    try { persist(); } catch (error) { session.remoteExecution = previous; throw error; }
  }
  // The helper's sleeping attach is served only once `sleep.json` is durable; with `ownerAlive` false the process
  // that wrote it is gone. That, and nothing earlier, is what lets the record say the owner sleeps.
  function markSleeping(frame) {
    updateLocator(value => ({ ...value, sleeping: true, sleepingEpoch: frame.epoch, sleepHeadSeq: frame.headSeq, sleptAt: frame.sleptAt ?? value.sleptAt ?? Date.now() }));
  }
  function clearSleeping(extra = {}) {
    updateLocator(value => { const next = { ...value, ...extra }; for (const key of SLEEPING_FIELDS) delete next[key]; delete next.wakeIntent; return next; });
  }
  const sleepingWake = () => {
    const { sleeping, sleepingEpoch, sleepHeadSeq } = session.remoteExecution || {};
    return sleeping === true && options.wake !== false && typeof sleepingEpoch === 'string' && sleepingEpoch && Number.isSafeInteger(sleepHeadSeq) ? { epoch: sleepingEpoch, headSeq: sleepHeadSeq } : null;
  };
  const ownerAlive = () => new AcpError('The remote owner has not finished hibernating; retry in a moment', 'remote_owner_alive');
  function persistWake(target) {
    updateLocator(value => ({ ...value, wakeIntent: target }));
    return () => {
      if (session.remoteExecution.wakeIntent?.nextEpoch !== target.nextEpoch) return;
      updateLocator(value => { delete value.wakeIntent; return value; });
    };
  }
  // Attaches once. Resolves to the attached frame once its state is applied; the link is `link`.
  async function attachOnce({ create, wake, expectedEpoch, allowContinuation = false, resumeRecreate = false }, observe) {
    // The remembered node belongs to the Host's record of the owner, not to the
    // owner's identity: an attach frame must not write an older one back.
    const { nodePath, hibernateAttempt: _localAttempt, wakeIntent: _localWake, wakeContinuable, ...ownerIdentity } = wake || options.recreate === true ? retainedIdentity() : clone(session.remoteExecution);
    if (expectedEpoch) ownerIdentity.epoch = expectedEpoch;
    // Only a new worker reads the idle policy. Target reservation is pilot-only.
    const startsWorker = create || wake || options.recreate === true || options.recover;
    const detachedIdleMs = startsWorker ? resolveDetachedIdleMs?.(session.agent) ?? options.detachedIdleMs : undefined;
    if (startsWorker && detachedIdleMs > 0 && !wakeContinuable) updateLocator(value => ({ ...value, wakeContinuable: true }));
    if (wake && detachedIdleMs > 0) wake = { ...wake, nextEpoch: randomUUID() };
    // Only launching a replacement for a confirmed sleeping owner takes a wake slot, regardless of
    // whether the receipt was already in the Host store or returned by the preceding attach.
    let controller = wake && acquireWakePermit ? (wakePermitController = new AbortController()) : null;
    let release;
    try {
      const spec = await launchSpec({ create, wake, ownerIdentity, nodePath, detachedIdleMs, resumeRecreate });
      if (controller) {
        observe?.('permit-wait');
        release = await acquireWakePermit(session.profile, { signal: controller.signal });
        controller.signal.throwIfAborted();
        observe?.('permit-acquired');
      }
      const beforeWakeCommit = controller ? () => {
        controller.signal.throwIfAborted();
        release?.assertUsable?.();
      } : undefined;
      const continuable = allowContinuation && !startsWorker && !expectedEpoch && options.wake !== false && wakeContinuable && spec.bootstrap;
      if (continuable) spec.bootstrap.wakeContinuation = 1;
      const prepareWakeOffer = continuable ? async (offer, { signal, observe: phase }) => {
        signal.throwIfAborted();
        const target = { epoch: offer.epoch, headSeq: offer.headSeq, nextEpoch: randomUUID() };
        markSleeping(offer);
        const { nodePath: _node, wakeIntent: _intent, wakeContinuable: _pilot, hibernateAttempt: _attempt, ...retained } = retainedIdentity();
        const idle = resolveDetachedIdleMs?.(session.agent) ?? options.detachedIdleMs;
        const next = await launchSpec({ create: false, wake: target, ownerIdentity: retained, detachedIdleMs: idle });
        signal.throwIfAborted();
        if (acquireWakePermit) {
          controller = wakePermitController = new AbortController();
          phase('permit-wait');
          const permit = await acquireWakePermit(session.profile, { signal: AbortSignal.any([signal, controller.signal]) });
          if (signal.aborted || controller.signal.aborted) { permit?.(); signal.throwIfAborted(); controller.signal.throwIfAborted(); }
          release = permit;
          phase('permit-acquired');
        }
        adopting = true;
        return { bootstrap: next.bootstrap, persist: () => persistWake(target), beforeCommit() {
          signal.throwIfAborted(); controller?.signal.throwIfAborted(); release?.assertUsable?.();
        } };
      } : undefined;
      link = makeLink(spec, ownerIdentity, create, beforeWakeCommit, wake?.nextEpoch ? () => persistWake(wake) : undefined, prepareWakeOffer);
      // Fork intent remains durable before the remote may observe the request.
      if (options.forkSessionId) options.onForkSubmitted?.();
      const frame = await waitLocal(link.start(observe));
      applyState(frame);
      return frame;
    } finally {
      if (controller) wakePermitController = null;
      release?.();
    }
  }
  // Lets the hibernating owner exit (it waits for its last client) and attaches again, until the helper confirms
  // that `sleep.json` is durable and the process is gone. Nothing is marked before that.
  async function confirmExited() {
    const previous = link; link = null; await previous.close();
    for (let attempt = 0; ; attempt++) {
      const frame = await attachOnce({ create: false, wake: null });
      if (frame?.sleeping === true && frame.terminal === false && frame.ownerAlive !== true) return frame;
      await link.close(); link = null;
      if (attempt >= EXIT_RETRIES) throw ownerAlive();
      await new Promise(resolve => setTimeout(resolve, EXIT_RETRY_MS));
    }
  }

  session.start = async observe => {
    if (starting) return starting;
    if (disposed || interrupted) throw new AcpError('Durable facade is detached', 'remote_detached');
    if (attached) return session;
    starting = (async () => {
      const create = !session.remoteExecution?.epoch;
      // Recreate keeps the owner identity (id/token/binding) but minting a new
      // epoch is the launcher's job. The dead epoch must NOT travel with the
      // identity: the link fences on `identity.epoch` and would reject the new
      // owner's first frame as an epoch change. Dropping it here is what lets
      // the launcher's fresh epoch be adopted on the first frame.
      const recreate = options.recreate === true;
      // The Agent's session log belongs to the Agent on the remote host, not to the socket
      // directory a restart clears. An automatic rebuild of a rebooted host therefore first
      // tries the Agent session the lost owner was using; the worker falls back to a fresh
      // session if that resume fails. An explicit rebuild keeps its fresh-Agent meaning.
      const previousSessionId = recreate ? session.sessionId || '' : '';
      const resumeRecreate = recreate && options.resumeSession === true && !!previousSessionId && !options.forkSessionId;
      if (!session.remoteExecution) {
        // Durable intent precedes launching SSH; retries attach the same owner.
        onIdentity({ id: randomUUID(), token: randomBytes(32).toString('hex'), binding: identityBinding(session) });
      } else if (session.remoteExecution.protocol !== DURABLE_PROTOCOL) throw new AcpError('Unsupported durable owner protocol', 'durable_protocol_unsupported');
      session.status = 'starting';
      const hasReserved = Object.hasOwn(session.remoteExecution, 'wakeIntent');
      const reserved = session.remoteExecution.wakeIntent;
      if (hasReserved && (!reserved || options.wake === false || options.recover || recreate || create ||
          !session.remoteExecution.sleeping || reserved.epoch !== session.remoteExecution.sleepingEpoch ||
          !Number.isSafeInteger(reserved.headSeq) || reserved.headSeq < 0 || reserved.headSeq !== session.remoteExecution.sleepHeadSeq ||
          typeof reserved.nextEpoch !== 'string' || !WAKE_EPOCH.test(reserved.nextEpoch) || reserved.nextEpoch === reserved.epoch ||
          ![reserved.epoch, reserved.nextEpoch].includes(session.remoteExecution.epoch))) throw wakeUnconfirmed();
      if (recreate) {
        // Clear the stale diagnosis too: a new owner has not failed yet, and a
        // leftover persistenceError would keep offering recreate after recovery.
        delete session.remoteExecution.epoch; delete session.remoteExecution.persistenceError; delete session.remoteExecution.outcome;
      }
      // The owner that knew the Agent's session ended without a record. Whether
      // that session still exists on the Agent's side is not known — TRAE CLI
      // answers "Resource not found" for one whose process was killed — and no
      // Agent reports alike why a resume fails. So a rebuild starts the Agent
      // afresh, and the reader is told below what that means. A wake is the
      // opposite: the owner put itself to sleep while idle and its Agent session
      // resumes; the record names the sleeping owner that the launcher replaces.
      let wake = sleepingWake(), frame, exiting = 0;
      if (hasReserved) {
        // An explicit foreground reopen may join the exact target. No launch or fallback to the old owner.
        wake = null; adopting = true;
        try { frame = await attachOnce({ create: false, wake: null, expectedEpoch: reserved.nextEpoch }, observe); }
        catch (error) {
          if (['remote_binding_mismatch', 'remote_broker_lost', 'remote_owner_starting'].includes(error?.code)) throw wakeUnconfirmed();
          throw error;
        } finally { adopting = false; }
        if (frame?.epoch !== reserved.nextEpoch || frame.sleeping === true || frame.terminal === true || session.status === 'error') throw wakeUnconfirmed();
        clearSleeping({ outcome: undefined });
      }
      for (; !hasReserved;) {
        adopting = !!wake || recreate;
        try { frame = await attachOnce({ create: create && !wake, wake, allowContinuation: true, resumeRecreate }, observe); }
        finally { adopting = false; }
        if (frame?.sleeping !== true) break;
        if (frame.terminal === false) {
          // The standalone helper serves the sleeping owner's durable record: nothing is running behind it once
          // its process is gone (`ownerAlive` false). A facade asked not to wake stays on this helper, where a
          // query or an explicit close is answered; otherwise the sleeping owner is replaced by a wake.
          if (wake) throw new AcpError('The remote launcher did not replace the sleeping owner', 'remote_wake_failed');
          if (frame.ownerAlive !== true) markSleeping(frame);
          if (options.wake === false) break;
          if (frame.ownerAlive === true) throw ownerAlive();
          wake = { epoch: frame.epoch, headSeq: frame.headSeq };
          await link.close(); link = null; continue;
        }
        // A live owner that has begun to hibernate: it is not sleeping yet. It exits once its last client leaves, so
        // the link is let go and the attach is repeated until the helper confirms it.
        if (options.wake === false) break;
        await link.close(); link = null;
        if (exiting++ >= EXIT_RETRIES) throw ownerAlive();
        await new Promise(resolve => setTimeout(resolve, EXIT_RETRY_MS));
      }
      if (wake || frame?.epoch && session.remoteExecution.wakeIntent?.nextEpoch === frame.epoch) {
        if (session.status === 'error') {
          // The Agent could not resume its session, so this owner is empty. Nothing is rebuilt or retried: the
          // record says the outcome is unknown, which is what lets the person recreate explicitly, and the empty
          // owner is closed under its stable identity so that it ends.
          clearSleeping({ outcome: 'unknown' });
          await waitLocal(link.call('close', {}, { opId: 'close:' + session.remoteExecution.id }));
          throw Object.assign(new AcpError(session.lastError || 'The remote Agent could not resume its session', session.lastErrorCode ?? 'session_error'), session.lastErrorReason ? { reason: session.lastErrorReason } : {});
        }
        clearSleeping();
      }
      if (recreate && session.status === 'error') {
        const failed = new AcpError(session.lastError || 'The rebuilt remote Agent could not start', session.lastErrorCode ?? 'session_error');
        if (session.lastErrorReason) failed.reason = session.lastErrorReason;
        throw failed;
      }
      // The notice is durable history before the rebuilt Session is handed over. It is only
      // true when the Agent session could not be resumed and a fresh one started instead.
      const agentResumed = recreate && resumeRecreate && session.sessionId === previousSessionId;
      if (recreate && !agentResumed) await record({ type: 'notice', severity: 'warning', title: 'A new Agent session',
        description: resumeRecreate
          ? 'The remote execution was rebuilt, but the Agent could not resume its previous session, so it started a new one. It does not remember what came before; the conversation above is the record kept here.'
          : 'The remote execution was rebuilt and the Agent started a new session. It does not remember what came before; the conversation above is the record kept here.',
        seq: session.eventSeq + 1, ts: Date.now(), eventVersion: ACP_EVENT_VERSION, generation: session.generation });
      if (frame?.epoch) onIdentity({ ...session.remoteExecution, epoch: frame.epoch });
      if (options.forkSessionId) {
        // The owner's Agent may refuse the fork, as Hermes does beside a conversation that is in a turn. Its refusal, in its
        // words and with its code and reason, is the failure; "no distinct session" would say something else.
        if (session.status === 'error' && !session.sessionId?.length && session.lastError) {
          throw Object.assign(new AcpError(session.lastError, session.lastErrorCode ?? 'session_error'), session.lastErrorReason ? { reason: session.lastErrorReason } : {});
        }
        if (!session.sessionId || session.sessionId === options.forkSessionId) throw new AcpError('Fork must return a distinct remote session', 'fork_invalid_response');
        options.onForkResponse?.({ sessionId: session.sessionId });
      }
      attached = true;
      session.transportState = 'connected';
      rememberTask(); persist();
      return session;
    })();
    try { return await starting; }
    catch (error) {
      // A wake whose owner left no sleeping record is an owner lost without a receipt: not sleeping, outcome unknown.
      if (error?.code === 'remote_broker_lost' && session.remoteExecution?.sleeping === true && !session.remoteExecution.wakeIntent) { try { clearSleeping({ outcome: 'unknown' }); } catch {} }
      session.lastTransportError = String(error.message || error);
      session.transportState = 'disconnected';
      session.status = 'detached';
      // Leave the owner locator and remote outcome intact; never session/close.
      try { await link?.close(); } catch {}
      throw error;
    } finally { starting = null; }
  };

  // Puts the owner to sleep (lib/durable-broker.js hibernate): an optional action the owner judges and performs
  // itself, admitted like any other operation and answered by the link directly — the post-operation snapshot of
  // call() would meet an owner that has stopped. The record says the owner sleeps only in this order: the owner's
  // receipt, the helper's confirmation that `sleep.json` is durable and the process gone, the native record
  // completed (recorder), then `sleeping` persisted, then the Host lets go of the facade.
  session.hibernate = () => hibernation ??= hibernateOnce().finally(() => { hibernation = null; });
  async function hibernateOnce() {
    session._guardFork();
    if (disposed || interrupted || !link) throw new AcpError('Durable session is detached', 'remote_detached');
    if (!session.remoteExecution?.epoch) throw new AcpError('Attach the durable owner before hibernating it', 'not_ready');
    const { id, epoch, hibernateAttempt } = session.remoteExecution;
    const prefix = 'hibernate:' + id + ':' + epoch;
    const opId = hibernateAttempt?.epoch === epoch ? prefix + ':' + hibernateAttempt.id : prefix;
    let result;
    try { result = await waitLocal(link.call('hibernate', {}, { opId })); }
    catch (error) {
      // Only a definitive refusal opens a new attempt. Persist its identity before it
      // is used, so losing the Host or SSH reply cannot create an unrelated retry.
      if (error?.code === 'not_idle') updateLocator(value => ({ ...value, hibernateAttempt: { epoch, id: randomUUID() } }));
      throw error;
    }
    let frame;
    try { frame = await confirmExited(); }
    catch (error) {
      // An owner that left neither `sleep.json` nor `terminal.json` is lost without a receipt: not sleeping, outcome unknown.
      if (error?.code === 'remote_broker_lost') { try { clearSleeping({ outcome: 'unknown' }); } catch {} }
      throw error;
    }
    // A recorder failure keeps its own diagnosis and leaves `sleeping` unwritten: the next attach finds the sleeping
    // owner through the helper, marks it then and wakes it, and the recorder's replay completes the native record.
    let recordingError = null;
    try { await options.settleRecording?.(session); } catch (error) { recordingError = error; options.onRecordingError?.(session, error); }
    if (!recordingError) markSleeping(frame);
    await options.onHibernated?.(session);
    return { ok: true, sleeping: !recordingError, hibernated: true, headSeq: result.headSeq, sessionId: result.sessionId,
      ...(recordingError ? { recordingError: { code: String(recordingError?.code || 'native_recording_failed'), message: String(recordingError?.message || recordingError) } } : {}) };
  }


  async function call(method, args = {}, opId) {
    if (method !== 'close') session._guardFork();
    if (disposed || interrupted || !link) throw new AcpError('Durable session is detached', 'remote_detached');
    if (session.status === 'closed' || session.remoteExecution?.taskStatus === 'closed') throw new AcpError('Remote session is closed', 'session_closed');
    const id = String(opId || randomUUID());
    const previous = operations.get(id);
    if (previous) {
      if (previous.method !== method || JSON.stringify(previous.args) !== JSON.stringify(args)) throw new AcpError('Operation identity was reused with different input', 'request_conflict');
      return previous.promise;
    }
    // Cache the full reconciliation gate, not merely the broker's receipt. A
    // concurrent HTTP retry must not return an older projection while the first
    // caller is still waiting for its authoritative post-operation snapshot.
    const promise = (async () => {
      const result = await waitLocal(link.call(method, args, { opId: id }));
      // The operation result can precede the broker's coalesced state frame.
      // Fetch an authoritative snapshot before an HTTP response can overwrite a
      // newer event projection with stale Host state.
      const snapshot = await waitLocal(link.call('status', {}, { opId: 'status:' + randomUUID() }));
      // The reconciliation snapshot is committed before the result is returned.
      await applyState(snapshot, { critical: true });
      return result;
    })();
    operations.set(id, { method, args: clone(args), promise });
    // The broker owns results and request deduplication across Host restarts.
    try { return await promise; }
    finally { if (operations.get(id)?.promise === promise) operations.delete(id); }
  }
  session.prompt = async (text, opts = {}) => {
    session.preparePrompt(text, opts); // local capability/admission validation only
    const requestId = String(opts.requestId || randomUUID());
    return call('prompt', { text: String(text ?? ''), attachments: opts.attachments || [], requestId }, requestId);
  };
  session.queue = async (text, opts = {}) => {
    if (session.transportState !== 'connected') throw new AcpError('Remote owner is disconnected; message was not queued locally', 'remote_disconnected');
    session.preparePrompt(text, opts); // same capability validation as prompt
    const requestId = String(opts.requestId || randomUUID());
    return call('queue', { text: String(text ?? ''), attachments: opts.attachments || [], requestId }, requestId);
  };
  session.removeQueued = target => {
    const args = typeof target === 'string' ? { targetRequestId: target } : target || {};
    const targetRequestId = String(args.targetRequestId || '');
    if (!targetRequestId) return Promise.reject(new AcpError('targetRequestId is required', 'bad_request'));
    // Deterministic even when the original HTTP response or Host process is lost.
    return call('removeQueued', { targetRequestId }, args.opId || 'removeQueued:' + targetRequestId);
  };
  session.updateQueued = async target => {
    const args = typeof target === 'string' ? { targetRequestId: target } : target || {};
    const targetRequestId = String(args.targetRequestId || ''), text = String(args.text ?? '');
    if (!targetRequestId) throw new AcpError('targetRequestId is required', 'bad_request');
    const opId = args.opId || 'updateQueued:' + targetRequestId + ':' + createHash('sha256').update(text).digest('hex');
    const previous = session.nativeAdmissions.get(targetRequestId), hadPrevious = session.nativeAdmissions.has(targetRequestId);
    // Apply the trusted text admission before the remote ACK. If the active turn
    // completes while the ACK is in flight, native history must already see the
    // edited text; roll back only when the remote authoritatively rejects it.
    if (hadPrevious) {
      session.nativeAdmissions.set(targetRequestId, replaceAdmittedText(previous, text));
      try { persist(); }
      catch (error) { session.nativeAdmissions.set(targetRequestId, previous); throw error; }
    }
    try { return await call('updateQueued', { targetRequestId, text }, opId); }
    catch (error) {
      if (hadPrevious) {
        session.nativeAdmissions.set(targetRequestId, previous);
        try { persist(); } catch {}
      }
      throw error;
    }
  };
  session.promoteQueued = target => {
    const args = typeof target === 'string' ? { targetRequestId: target } : target || {};
    const targetRequestId = String(args.targetRequestId || '');
    if (!targetRequestId) return Promise.reject(new AcpError('targetRequestId is required', 'bad_request'));
    // One-shot per queued identity: a retry after a lost response must not inject twice.
    return call('promoteQueued', { targetRequestId }, args.opId || 'promoteQueued:' + targetRequestId);
  };
  session.steer = async (text, opts = {}) => {
    const requestId = String(opts.requestId || randomUUID()), value = String(text ?? '');
    const prepared = session.preparePrompt(value, opts);
    prepareSteeringPrompt(prepared.prompt, session.capabilities, session.agent);
    if (!session.nativeAdmissions.has(requestId) && !opts.attachments?.length) session.registerNativeContent(requestId, [{ type: 'text', text: value }]);
    return call('steer', { text: value, attachments: opts.attachments || [], requestId }, requestId);
  };
  session.command = (name, input = '') => call('command', { name, input });
  session.permission = args => call('permission', args);
  session.elicitation = args => call('elicitation', args);
  session.cancel = () => call('cancel');
  session.stop = () => call('stop');
  session.setConfig = (configId, value) => call('setConfig', { configId, value });
  session.setMode = modeId => call('setMode', { modeId });
  session.setTitle = title => call('setTitle', { title });
  // Shutdown must unblock local metadata/fork locks before awaiting them. This
  // gate rejects local waiters only; no cancel/close reaches the remote owner.
  session.interruptLocalWaits = async () => {
    if (interrupted) return;
    interrupted = true;
    session.transportState = 'detached';
    const reason = new AcpError('Host detached; remote operation outcome is retained for recovery', 'remote_detached');
    wakePermitController?.abort(reason);
    interruption.reject(reason);
    notifyActivity();
    await link?.close();
  };
  session.dispose = async () => {
    if (session.forking) throw new AcpError('Session fork is in progress', 'fork_busy');
    if (disposed) return;
    // A state frame that waited for a journal batch still in flight is applied first: the record
    // the Host keeps is the one the owner last reported, not the one before it.
    if (journalWrites) { try { await journalWrites; } catch {} }
    rememberTask();
    disposed = true; session.closed = true; session.status = session.remoteExecution?.taskStatus === 'closed' ? 'closed' : 'detached'; session.transportState = 'detached';
    wakePermitController?.abort(new AcpError('Durable facade is detached', 'remote_detached'));
    holds = 0;
    notifyActivity();
    try { await link?.close(); }
    finally { session.subscribers.clear(); session.turnLifecycleSubscribers.clear(); stateSubscribers.clear(); }
  };
  session.close = async (options = {}) => {
    if (session.remoteExecution?.taskStatus === 'closed') { if (!disposed) await session.dispose(); return; }
    if (disposed) throw new AcpError('Attach the durable owner before terminating it', 'not_ready');
    // A close receipt makes the remote owner terminal and starts broker reclamation.
    // Do not use call(), whose post-operation status query races that reclamation.
    // The stable close identity still deduplicates retries inside the durable link.
    if (disposed || interrupted || !link) throw new AcpError('Durable session is detached', 'remote_detached');
    await waitLocal(link.call('close', {}, { opId: options.opId || 'close:' + session.remoteExecution.id, recover: options.recover }));
    remoteState = { ...remoteState, status: 'closed', busy: false, pendingTurns: 0 };
    // A closed record is no longer a sleeping one, whatever put it to sleep.
    for (const key of SLEEPING_FIELDS) delete session.remoteExecution[key];
    session.status = 'closed'; session.pendingTurns = 0; rememberTask(); persist();
    await session.dispose();
    session.status = 'closed';
  };
  return session;
}
