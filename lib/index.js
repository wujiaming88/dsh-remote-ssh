import { spawn } from 'node:child_process';
import { join, isAbsolute, relative, posix } from 'node:path';
import { ACP_AGENT_IDS, ACP_AGENTS, HOST_RUNTIME_AGENT_IDS, isAcpAgent } from "./acp-core.js";
import { randomUUID, createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { once } from 'node:events';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { ToolExecutionPipeline, executeToolBatch } from '@deepseek-ai/dsh-tools/pipeline';
import { Config, createConfiguration, normalizeBackend, normalizeHostRuntime, normalizeOwnerSleep, normalizeRemoteSubagents, publicProfile, validateSessionBackendSelection, validateWorkspace } from './config.js';
import { connectionKey, createSshExecutor, error, listSshConfigHosts, quote, validateProfile } from './ssh.js';
import { AcpSession, createAcpRuntime } from './acp.js';
import { createHostToolBridge } from './host-tool-bridge.js';
import { createHostMcp } from './host-mcp-provider.js';
import { selectSubagentReadFrames } from './acp-events.js';
import { createDurableSession } from './durable-session.js';
import { BackendBindings } from './bindings.js';
import { resolveSessionBackend, runtimeOptions, normalizeAttachments } from './workspace-backend.js';
import { createFiles, TRANSFER_LIMIT, inside } from './files.js';
import { createHostMetrics } from './host-metrics.js';
import { createResumeHandler } from './wake-tracing.js';
import { createWakeLogFile } from './wake-log-file.js';
import { createActivityLedger } from './activity-ledger.js';
import { createStepLedger, lastStopSequence } from './step-ledger.js';
import { createFurnace } from './furnace.js';
import { sessionPerformance, summarizeStepPerformance } from './furnace-model.js';
import { createSearch } from './search.js';
import { createGit } from './git.js';
import { createForwards } from './forwards.js';
import { createRemoteTerminal } from './remote-terminal.js';
import { BATCH_ATTACHMENT_LIMIT, IMAGE_ATTACHMENT_LIMIT } from './file-attachments.js';
import { createWorkspaces, requireBypassConfirmation } from './workspaces.js';
import { RemoteTurnRecorder } from './remote-turn-recorder.js';
import { installNativeTurnGuard } from './native-turn-guard.js';
import { HTTP_BASE, REMOTE_SESSION_PROJECTION_KEY, TRANSFER_RECEIPT_BYTES } from './protocol.js';
import { nativeContentConverter } from './native-content.js';
import { prepareSteeringPrompt } from './acp-steering.js';
import { createSessionActions } from './session-actions.js';
import { streamAcpSubscription } from './stream-liveness.js';
import { createScheduler } from './scheduler.js';
import { createSshMux } from './ssh-mux.js';
import { createIdleLru } from './idle-lru.js';
import { createOwnerGovernor } from './owner-governor.js';
import { inspectRemoteOwner } from './owner-inspection.js';
import { createLatencyMetrics, createTimedImageRead } from './latency-metrics.js';
import { createMessageAttachments, messageImageHandler } from './message-attachments.js';
import { createOutputImages, outputImageHandler, createToolImages, toolImageHandler } from './output-images.js';
import { createImageCache } from './image-cache.js';
import { createTurnLedger, validateTurnBoundaryArgs } from './turn-ledger.js';
import { createSessionActivity, createSessionActivityEventStream } from './session-activity.js';
import { createSleepInhibitor } from './sleep-inhibitor.js';
import { createKerberosCredentialManager } from './kerberos.js';
import { createPreAttach, PREATTACH_LIMIT } from './pre-attach.js';
import { homedir } from 'node:os';
import { createSessionReferences, localConversations, MAX_REFERENCE_BYTES } from './session-reference.js';
import { remoteConversations } from './session-reference-remote.js';
import { createRemoteSubagents, createRemoteSubagentRegistrations } from './remote-subagent.js';
import { createReconnectGate } from './reconnect-gate.js';

export { Config };
export const name = '@wujiaming88/dsh-remote-ssh';
// Cordis 4.3 requires the associated service used by connection.admit to be injected by its canonical key.
export const inject = ['webServer', 'connection', 'connection:authentication', 'remoteAccess', 'sessions', 'sessionProjections', 'workspaceRegistry', 'configEditor', 'profileContext', 'tools', 'sessionController', 'sessionTitle', 'sessionQuery', 'agents', 'attachments'];
const API_PREFIX = HTTP_BASE + '/api/';

export function failure(value) {
  const details = value?.details || {};
  const code = value?.code || 'remote_ssh_error';
  // What the Agent said of the failure besides its message, when it said something: the page shows it in place of guessing.
  const reason = typeof value?.reason === 'string' && value.reason ? { reason: value.reason } : {};
  return { ok: false, error: { code, message: String(value?.message || value), ...reason, ...details,
    ...(code === 'remote_prepare_required' ? { needsPrepare: true, nodeRequirement: '>=22' } : {}) } };
}
function ensureResult(result) {
  if (result?.ok === false) {
    const { ok, error: message, code, ...details } = result;
    throw Object.assign(error(code || 'operation_failed', typeof message === 'string' ? message : message?.message || 'Remote operation failed'), { details });
  }
  return result;
}
function json(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(value));
}
async function body(req, limit) {
  const chunks = []; let bytes = 0;
  for await (const chunk of req) { bytes += chunk.length; if (bytes > limit) throw error('request_too_large', 'Request body exceeds its limit'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
// What the page reads after a download it asked a receipt for: a fixed number of bytes, so that its end is known to be the end.
const receipt = value => JSON.stringify(value.ok ? { ok: true, version: value.version } : { ok: false, code: value.code, error: String(value.error || '').slice(0, 240) }).padEnd(TRANSFER_RECEIPT_BYTES - 1) + '\n';
async function jsonBody(req) {
  try { const data = JSON.parse((await body(req, 4 * 1024 * 1024)).toString('utf8') || '{}'); if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('object required'); return data; }
  catch (e) { if (e.code) throw e; throw error('invalid_json', 'A JSON object is required'); }
}

/** Owner-only business metadata, independent of ACP/native Agent lifetimes. */
export function createSessionActionEventStream({ sessionActions, activeStreams, isDisposed = () => false }) {
  const streams = new Set();
  return function sessionActionEvents(req, res, permitted) {
    if (isDisposed()) throw error('host_stopped', 'Remote Session actions are stopped');
    if (!permitted()) throw error('remote_access_denied', 'Access was revoked before the metadata stream was admitted');
    if (streams.size >= 8) throw Object.assign(error('too_many_streams', 'Too many Session action metadata streams'), { status: 429 });
    let ended = false, unsubscribeTitle = () => {}, unsubscribeFork = () => {};
    function close() {
      if (ended) return; ended = true;
      unsubscribeTitle(); unsubscribeFork(); streams.delete(close); activeStreams.delete(close);
      res.removeListener('close', close); res.removeListener('error', close); req.removeListener('aborted', close);
      if (!res.writableEnded) res.end();
    }
    function write(event) {
      if (ended) return;
      try {
        if (isDisposed() || !permitted(event.sessionId)) { close(); return; }
        // A slow or disconnected consumer must not retain an unbounded queue.
        if (res.write(JSON.stringify(event) + '\n') === false) close();
      } catch { close(); }
    }
    streams.add(close); activeStreams.add(close);
    res.on('close', close); res.on('error', close); req.on('aborted', close);
    try {
      res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' });
      // Snapshot and subscription share one synchronous stack: no lost updates
      // can fit between them. Only already-persisted plugin metadata is read.
      // Subscribe before the synchronous snapshots: no transition can be lost,
      // and a reconnecting controller resumes from persisted Host state.
      if (!ended) unsubscribeTitle = sessionActions.subscribeTitleSync(write);
      if (!ended) unsubscribeFork = sessionActions.subscribeFork(write);
      for (const event of [...sessionActions.titleSyncSnapshot(), ...sessionActions.forkSnapshot()]) write(event);
      if (ended) { unsubscribeTitle(); unsubscribeFork(); } else res.flushHeaders?.();
      return close;
    } catch (e) { close(); throw e; }
  };
}

/** Live Agent metadata (sign-in, quota, remote session list) for one setup surface. */
export function createAcpControlEventStream({ resolve, watch, activeStreams, isDisposed = () => false }) {
  const streams = new Set();
  return async function acpControlEvents(req, res, permitted, args) {
    if (isDisposed()) throw error('host_stopped', 'Remote Session actions are stopped');
    if (!permitted()) throw error('remote_access_denied', 'Access was revoked before the metadata stream was admitted');
    if (streams.size >= 8) throw Object.assign(error('too_many_streams', 'Too many Agent metadata streams'), { status: 429 });
    const topics = Array.isArray(args?.topics) ? [...new Set(args.topics.map(String))] : [];
    if (!topics.length || topics.some(topic => topic !== 'status' && topic !== 'sessions')) throw error('bad_request', 'Choose status or sessions for the Agent metadata stream');
    const resolved = await resolve(args);
    const controller = new AbortController();
    let ended = false;
    const close = () => {
      if (ended) return; ended = true; controller.abort(); streams.delete(close); activeStreams.delete(close);
      res.removeListener('close', close); res.removeListener('error', close); req.removeListener('aborted', close);
      if (!res.writableEnded) res.end();
    };
    const write = event => {
      if (ended) return;
      try {
        if (isDisposed() || !permitted()) { close(); return; }
        if (res.write(JSON.stringify(event) + '\n') === false) close();
      } catch { close(); }
    };
    streams.add(close); activeStreams.add(close); close.sessionId = resolved.sessionId || '';
    res.on('close', close); res.on('error', close); req.on('aborted', close);
    try {
      res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' });
      res.flushHeaders?.();
      Promise.resolve().then(() => watch({ ...resolved.options, ...(resolved.activeSession ? { activeSession: resolved.activeSession } : {}), signal: controller.signal, topics }, write)).catch(failure => {
        write({ type: 'error', code: failure?.code || 'control_stream_failed', error: String(failure?.message || failure) });
      }).finally(close);
    } catch (e) { close(); throw e; }
  };
}

/** Follow one live Session connection's auth/quota pushes without opening a second Agent process. */
function watchActiveSessionControl(session, write, signal) {
  const snapshot = typeof session.controlSnapshot === 'function' ? session.controlSnapshot() : {};
  write({ type: 'status', supported: true, ...(snapshot.auth ? { auth: snapshot.auth } : {}), ...(snapshot.quota ? { quota: snapshot.quota } : {}) });
  return new Promise(resolve => {
    let done = false, off = null;
    const finish = () => {
      if (done) return; done = true;
      if (typeof off === 'function') off();
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    off = session.watchControl(event => {
      if (event?.type === 'control_closed') finish();
      else write(event);
    });
    signal?.addEventListener('abort', finish, { once: true });
    if (signal?.aborted) finish();
  });
}

/** Business operations share one Host implementation; no global service is patched. */
export async function createHost(ctx, config, { runtimeFactory = createAcpRuntime, sshFactory = createSshExecutor,
  sleepInhibitorFactory = options => createSleepInhibitor(options),
  kerberosManagerFactory = options => createKerberosCredentialManager(options), forwardSpawn = spawn } = {}) {
  if (!isAbsolute(ctx.profileContext.dir)) throw error('profile_directory_unavailable', 'Modern DSH profileContext.dir is required');
  // Installed before any await: the application's session-auto-resume service may already be resuming a remote
  // conversation by the time this plugin loads (it is listed before this bundle in the profile), and no native
  // Agent turn may run in a remote conversation whatever asked for it (lib/native-turn-guard.js).
  let recorder, bindings;
  const nativeTurnGuard = installNativeTurnGuard(ctx, { getRecorder: () => recorder, isBound: id => bindings?.peek(id) != null, agents: ctx.get('agents'), logger: ctx.logger });
  const startedAt = performance.now(), timings = {};
  const stateDir = join(await realpath(ctx.profileContext.dir), 'data', 'remote-acp', 'v3');
  const writeWakeLine = createWakeLogFile(stateDir);
  const configuration = createConfiguration(ctx, config);
  const kerberos = kerberosManagerFactory({ logger: ctx.logger });
  const beforeSsh = (profile, signal) => kerberos.beforeSsh(profile, signal);
  const syncKerberos = async () => {
    const snapshot = configuration.snapshot();
    try { await kerberos.update({ enabled: snapshot.kerberosAutoRefresh, managed: snapshot.profiles.some(profile => profile.authMethod === 'kerberos') }); }
    catch (e) { ctx.logger?.warn?.('Kerberos preference synchronization failed: %s', e.code || 'kerberos_refresh_failed'); }
    return kerberos.state();
  };
  // Startup reconciliation is asynchronous; Host activation is never blocked by KDC I/O.
  void syncKerberos();
  // Every SSH process the Host starts is admitted by one scheduler (lib/scheduler.js): per-host and
  // global lanes, control and attach ahead of bulk, and a circuit breaker per host. Short RPCs share
  // one ControlMaster per host (lib/ssh-mux.js); the durable link, terminals, forwards and raw
  // transfers never do.
  const scheduler = createScheduler({ logger: ctx.logger });
  const mux = createSshMux({ beforeSsh, socketDir: join(stateDir, 'ctl'), scheduler, logger: ctx.logger });
  const ssh = sshFactory({ beforeSsh, scheduler, mux });
  // Reconnects to one host take turns with full jitter (lib/reconnect-gate.js): a Host that
  // resumes after a stall does not reconnect every Session on that host at once.
  const reconnectGate = createReconnectGate({ scheduler });
  let sessionActivity, sleepInhibitor;
  // The probe and the preparation each open a connection of their own: they take a `connect` place as the executor's own connections do.
  const hostToolBridges = new Map();
  let hostToolPipeline = null;
  const hostToolBridgeFor = (sessionId, agent) => {
    let bridge = hostToolBridges.get(sessionId);
    if (!bridge) {
      const tools = ctx.tools;
      // A PTC-root Agent's model-visible root lists only run_code; execute its
      // registered tools through the shared invocation pipeline directly.
      if (!hostToolPipeline && typeof tools?.getRegistration === 'function' && typeof tools?.execute === 'function') {
        hostToolPipeline = new ToolExecutionPipeline(ctx, { get: (name, scope) => tools.getRegistration(name, scope) });
      }
      bridge = createHostToolBridge({ tools, resolveAgent: id => ctx.sessionController.resolveAgent(id), dshSessionId: sessionId, agent, readImage: (ref, signal) => ctx.attachments?.readImage?.(ref, signal), ...(hostToolPipeline ? { executeBatch: input => executeToolBatch(input, hostToolPipeline) } : {}) });
      hostToolBridges.set(sessionId, bridge);
    }
    return bridge;
  };
  const runtime = runtimeFactory({ connectGate: (profile, signal) => scheduler.acquire(profile, 'connect', { signal }), storePath: join(stateDir, 'sessions.json'), createSession: args => args.runtimeMode === 'host' ? new AcpSession(args) : createDurableSession(args), getProfile: id => configuration.profile(id), logger: ctx.logger, beforeSsh, reconnectGate,
      acquireWakePermit: (profile, options) => ownerGovernor.wakePermit(profile, options),
      resolveDetachedIdleMs: agent => {
        const sleep = configuration.ownerSleep();
        return sleep.enabled && sleep.autoAgents.includes(agent) ? sleep.detachedIdleMs : 0;
      },
      // Before an owner is marked asleep its native record is settled (lib/durable-session.js hibernate); a failure there is
      // recorded as every recording failure is and leaves the owner awake.
      settleRecording: async session => { await recorder.waitForSession?.(session.dshSessionId); await recorder.flush(session.dshSessionId); },
      onRecordingError: (session, failure) => recorderErrors.set(session.dshSessionId, nativeRecordingDiagnostic(failure)),
      // The owner is asleep: the pages open on it are told so by their streams ending, and each attaches again into a standby.
      onHibernated: session => { for (const close of [...activeStreams]) if (close.sessionId === session.id) close(); runtime.detach(session.id, 'hibernated'); },
      onReconnected: ms => latency.sample('link.reconnect', ms),
    onEvent: (event, session) => sessionActivity?.onEvent(event, session), onActivity: () => sessionActivity?.changed() });
  // Side conversations are a capability of the Session runtime (lib/side-chats.js). A runtime
  // without that module has none: nothing is a side conversation, and none can be opened.
  const sideChats = runtime.sideChats || {
    isSide: () => false, lookup: () => null, preamble: () => '', endOfSource: async () => [],
    end: async id => ({ ok: true, id: String(id), ended: false }),
    release: async id => ({ ok: true, id: String(id), running: false }),
    inherited: () => null,
    open: async () => { throw error('side_chat_unsupported', 'This Session runtime has no side conversations'); },
  };
  bindings = new BackendBindings(join(stateDir, 'bindings.json'));
  // What a message of a remote conversation may refer to, and the text of what it refers to (lib/session-reference.js): the app's own conversations,
  // read as the app's own picker reads them; and the remote conversations this plugin keeps itself (lib/session-reference-remote.js), each read
  // from its journal when it is referred to. A host is named in a candidate only as the owner named its connection profile in the configuration.
  const sessionReferences = createSessionReferences({ sources: [
    localConversations({ query: ctx.sessionQuery, sessions: ctx.sessions, projections: ctx.sessionProjections }),
    remoteConversations({ store: runtime.store, maxBytes: MAX_REFERENCE_BYTES,
      // A profile the owner removed leaves its conversations without a host label: none is invented for them.
      hostLabelOf: profileId => { try { return configuration.profile(profileId)?.name; } catch { return undefined; } } }),
  ] });
  const home = homedir();
  const recorderErrors = new Map(); const recorderAttachments = new Map();
  const stoppingSessions = new Map();
  // Attached facades are bounded (lib/idle-lru.js): one that nothing keeps — no turn, operation, fork
  // or attach in flight, nothing waiting for the person, no journal write settling and no open client
  // stream — is let go once it has been idle for its idle time, and the least recently used ones
  // sooner while more than the bound are attached. Letting go is the runtime's own detach: the link
  // closes and the facade's memory goes, while its record and its remote owner stay, and the next
  // access resumes it as any detached Session is resumed.
  const ownerSleep = configuration.snapshot().ownerSleep;
  const idleLru = createIdleLru({
    sessions: () => runtime.sessions,
    // The owner governor acts at ownerSleep.idleMs; a facade is let go only once a sweep past that had its chance.
    idleMs: ownerSleep.idleMs + ownerSleep.sweepIntervalMs,
    detach: async (id, reason) => {
      const session = runtime.get(id);
      // The recorder's binding is the last thing that would hold the facade's memory; the next attach binds the new facade.
      const held = session && recorderAttachments.get(session.dshSessionId);
      if (held && held.session === session) {
        recorderAttachments.delete(session.dshSessionId);
        try { await held.detach(); } catch (failure) { recorderErrors.set(session.dshSessionId, nativeRecordingDiagnostic(failure)); }
      }
      await runtime.detach(id, reason);
    },
    logger: ctx.logger,
  });
  // One turn-boundary ledger per Host: the runtime's own, so the recorder's
  // durable stop ordering and the API read the same hot cache (a runtime
  // without one, as in tests, keeps its own).
  const turnLedger = runtime.turnLedger || createTurnLedger({ store: runtime.store });
  // What the person waits for, timed where it happens (lib/latency-metrics.js) and reported by hostMetrics.
  const latency = createLatencyMetrics();
  // Resident owners are governed (lib/owner-governor.js): the least recently used idle ones whose Agent can resume
  // are asked to sleep, never made to; a host or the Host over its soft quota only brings the next sweep forward,
  // and a hard quota refuses a new remote Session instead of touching one that runs.
  // A runtime that keeps no record list (a stand-in in a test) governs nothing: it is given an empty one.
  const governedRuntime = typeof runtime?.store?.list === 'function' ? runtime : Object.assign(Object.create(runtime), { store: { ...runtime.store, list: () => [] } });
  const ownerGovernor = createOwnerGovernor({
    runtime: governedRuntime, configuration, sessionBackend, logger: ctx.logger,
    hibernate: async record => { const facade = runtime.get(record.id); return typeof facade?.hibernate === 'function' ? facade.hibernate() : 'unsupported'; },
    // The turns a person started and that ended: what tells a Session the Agent may be asked to sleep.
    countTurns: async record => { const { events } = await turnLedger.boundaries(record.id);
      const prompted = new Set(events.filter(event => event.type === 'turn_start' && event.initiator !== 'agent' && event.submitted !== false).map(event => event.turnId));
      return events.filter(event => event.type === 'stop' && prompted.has(event.turnId)).length; },
    // An owner the Host holds no facade for (after a restart) is looked at, a few per host per sweep, without waking a
    // sleeping one, and let go again unless it was asked to sleep (lib/owner-governor.js).
    attach: record => runtime.resume(record.id, { wake: false }),
    release: (record, session) => runtime.detach(record.id, 'verify'),
    // This path is background-only. It never acquires controller authority or wakes a Session.
    inspectDetached: async record => {
      if (ctx.workspaceRegistry.archivedSessionIds.includes(record.dshSessionId) || runtime.get(record.id)) return 'skipped';
      const profile = configuration.profile(record.profileId);
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(6500)]);
      const permit = await scheduler.acquire(profile, 'connect', { priority: 'background', signal, maxHoldMs: 6500 });
      try {
        const evidence = await inspectRemoteOwner({ locator: record.remoteExecution, profile, beforeSsh, signal });
        if (evidence.kind === 'unknown') return 'verify_failed';
        if (evidence.kind === 'sleeping' && !signal.aborted && !ctx.workspaceRegistry.archivedSessionIds.includes(record.dshSessionId)) {
          await runtime.reconcileDetachedSleep?.(record, evidence);
        }
        // Attached and terminal observations are diagnostic; they cannot rewrite a recovery locator.
        return 'verified';
      } finally { permit.release(); }
    },
    verifyPerSweepPerHost: ownerSleep.verifyPerSweepPerHost,
  });
  let sessionActions;
  let recorderMark = performance.now();
  recorder = await RemoteTurnRecorder.create({ sessions: ctx.sessions, sessionProjections: ctx.sessionProjections, agents: ctx.get('agents'),
    toNativeContent: nativeContentConverter(ctx.get('attachments')),
    // The bounded replay tail cannot see a stop older than itself; the ledger
    // supplies each turn's earliest durable stop before any steered record.
    turnBoundaries: id => turnLedger.boundaries(id),
    onError: (failure, identity) => { recorderErrors.set(identity.dshSessionId, { code: failure.code, message: failure.message }); ctx.logger.error('Native remote-turn recording failed: %s', failure.message); }
  });
  timings.recorderMs = Math.round(performance.now() - recorderMark);
  function nativeRecordingDiagnostic(failure) {
    return { code: String(failure?.code || 'native_recording_failed'),
      message: String(failure?.message || failure || 'Native recording failed'), recoverable: true };
  }
 async function attachRecorder(session) {
   let native = ctx.sessions.get(session.dshSessionId);
    if (!native) {
      const resolved = await ctx.sessionController.resolveAgent(session.dshSessionId);
      // The application's own reason for not loading the history is the whole answer: the remote Agent is not started,
      // and nothing is said about the Session being blank, for this plugin has not seen that history.
      if (resolved.error) throw error('native_session_unreadable', `The application could not load this conversation's history, so its remote Agent was not started: ${String(resolved.error.message).split('\n')[0]}`);
      native = ctx.sessions.get(session.dshSessionId);
    }
    if (!native) throw error('native_session_unavailable', 'The native DSH Session writer is unavailable');
    const existing = recorderAttachments.get(session.dshSessionId);
    if (existing?.native === native && existing.session === session && !recorderErrors.has(session.dshSessionId)) return;
    if (existing) {
      try { await existing.detach(); }
      catch (failure) {
        // A sticky old binding must not require a second recovery attempt. Keep
        // its diagnosis, then let the fresh bounded replay decide admission.
        recorderErrors.set(session.dshSessionId, nativeRecordingDiagnostic(failure));
        ctx.logger.warn("Previous recorder attachment failed: %s", failure.message);
      }
    }
    const detach = recorder.attach(session, native, { forkOrigin: sessionActions?.approvedFork(native.id) });
    recorderAttachments.set(session.dshSessionId, { native, session, detach });
    try { await recorder.flush(session.dshSessionId); recorderErrors.delete(session.dshSessionId); }
    catch (failure) { recorderErrors.set(session.dshSessionId, nativeRecordingDiagnostic(failure)); throw failure; }
  }
  function stateOf(session) { return { ...session.state(), nativeRecordingError: recorderErrors.get(session.dshSessionId) || null }; }
  const selections = new Map();
  const canonicalRoots = new Map();
  const preparations = new Map();
  const preflights = new Map();
  const activeStreams = new Set();
  const lifecycle = new Set();
  let disposed = false;
  const lifetime = new AbortController();

  async function sessionValues(sessionId) {
    const session = ctx.sessions.get(sessionId);
    if (session) return ctx.sessionProjections.getProjections(session).values;
    const query = ctx.get('sessionQuery');
    // A closed Session is observed, not prepared (dsh-session-query observeSession): its projection values are computed to the end of
    // its log without attaching or resuming it. With none reported there is nothing to classify by, and the caller refuses.
    if (!query?.observeSession) throw error('session_state_unavailable', 'Cold Session classification requires the public SessionQuery service');
    const observation = await query.observeSession(sessionId);
    try { return observation.projections?.values ?? {}; } finally { observation[Symbol.dispose](); }
  }
  // The working directory of a Session's header, as the app's own picker ranks by it: from the Session while it is open, else from its record.
  async function sessionCwd(sessionId) {
    const live = ctx.sessions.get(sessionId);
    if (live) return live.header?.cwd;
    // Only the header is read, so no projection is computed for the observation.
    const observation = await ctx.sessionQuery.observeSession(sessionId, { projectionMode: 'none' });
    try { return observation.header?.cwd; } finally { observation[Symbol.dispose](); }
  }
  async function selectBackend(sessionId) {
    const values = await sessionValues(sessionId);
    if (values[REMOTE_SESSION_PROJECTION_KEY]?.remote === true) throw error('backend_binding_missing', 'This Session has recorded remote execution but its backend snapshot is missing; native DSH will not be substituted');
    const metadata = values.sessionListMetadata;
    if (typeof metadata?.blank !== 'boolean') throw error('session_state_unavailable', 'Session blank-state projection is unavailable');
    return metadata.blank ? null : normalizeBackend();
  }
  async function sessionBackend(sessionId, { capture = true } = {}) {
    const resolve = () => {
      const registry = ctx.workspaceRegistry, owner = registry.resolveBySession(sessionId);
      const records = owner ? configuration.snapshot().workspaces.filter(ws => ws.shellWorkspaceId === owner.id) : [];
      return resolveSessionBackend({ sessionId, sessions: ctx.sessions, persistence: ctx.get('sessionPersistence'), workspaces: records,
        ownerDirectory: records.length ? registry.environments.mainDirectory(owner.defaultEnvironmentId) : undefined, runtime, bindings, selectBackend, capture });
    };
    let value = await resolve();
    // The configuration lists no workspace for this folder. One that the plugin's own store still knows is taken up again as the
    // workspace it is, and only a folder nobody knows is one that was unregistered.
    if (!value.remote && inside(join(stateDir, 'workspaces'), value.cwd) && await workspaces.adopt(value.cwd)) value = await resolve();
    if (!value.remote && inside(join(stateDir, 'workspaces'), value.cwd) && !configuration.snapshot().workspaces.some(ws => inside(ws.mirrorPath, value.cwd))) throw error('workspace_removed', 'This managed remote workspace was unregistered; it is not a local workspace');
    if (!value.remote && bindings.peek(sessionId)) throw error('binding_mismatch', 'The Session no longer belongs to its bound remote workspace');
    if (value.workspace) workspaces.assertAvailable(value.workspace.id);
    if (value.workspace && !(value.hostRuntime && value.selectionRequired) && !configuration.snapshot().profiles.some(profile => profile.id === value.workspace.profileId)) throw error('workspace_profile_missing', `This remote workspace (${value.workspace.title}) is known to this plugin, but the SSH profile it ran with is no longer configured; its conversations are kept. Add the profile again and create a new workspace on it for new conversations`);
    value.archived = ctx.workspaceRegistry.archivedSessionIds.includes(sessionId);
    value.canonicalRemotePath ||= value.workspace ? canonicalRoots.get(value.workspace.id) || null : null;
    return value;
  }
  function selectSessionBackend(args) {
    const { sessionId, backend: input } = args;
    if (typeof sessionId !== 'string' || !sessionId) throw error('session_required', 'DSH sessionId is required');
    const backend = validateSessionBackendSelection(input);
    requireBypassConfirmation(args, backend);
    const task = (selections.get(sessionId) || Promise.resolve()).catch(() => {}).then(async () => {
      if (disposed) throw error('host_stopped', 'Remote Session selection is stopped');
      const resolved = await sessionBackend(sessionId, { capture: false });
      if (!resolved.remote) throw error('not_remote_workspace', 'Only a remote workspace Session can select a remote Agent');
      if (resolved.archived) throw error('session_archived', 'Unarchive the Session before choosing its Agent');
      const existing = await bindings.get(sessionId);
      if (resolved.hostRuntime) {
        const runtimeProfileId = typeof backend.runtimeProfileId === 'string' ? backend.runtimeProfileId : '';
        if (!runtimeProfileId) throw error('runtime_profile_required', 'Choose a remote Runtime host for this Session');
        if (!HOST_RUNTIME_AGENT_IDS.includes(backend.type)) throw error('invalid_remote_backend', 'Host Runtime supports Claude Code and Codex only');
        configuration.profile(runtimeProfileId);
        if (existing && (existing.backend.type !== backend.type || existing.backend.permission !== backend.permission || existing.profileId !== runtimeProfileId)) throw error('binding_conflict', 'This Session already selected a different Agent, permission or Runtime host; create another Session');
        const values = await sessionValues(sessionId);
        if (values.sessionListMetadata?.blank !== true) throw error('session_not_blank', 'Only a blank Session can choose an Agent');
        if (values[REMOTE_SESSION_PROJECTION_KEY]?.remote === true) throw error('backend_binding_missing', 'Recorded remote history cannot acquire a new binding');
        const requested = { sessionId, workspaceId: resolved.workspace.id, profileId: runtimeProfileId, cwd: resolved.cwd, configuredRemotePath: resolved.cwd, runtimeMode: 'host', backend };
        workspaces.assertAvailable(requested.workspaceId);
        const selected = existing || await bindings.bind(requested);
        if (['workspaceId', 'profileId', 'cwd', 'configuredRemotePath'].some(key => selected[key] !== requested[key]) || selected.backend.type !== backend.type || selected.backend.permission !== backend.permission) throw error('binding_conflict', 'Another request selected a different Session binding');
        sessionActivity?.changed();
        return { ...await sessionBackend(sessionId), capabilities: capabilities() };
      }
      if (existing && (existing.backend.type !== backend.type || existing.backend.permission !== backend.permission)) throw error('binding_conflict', 'This Session already selected a different Agent or permission; create another Session');
      const values = await sessionValues(sessionId);
      if (values.sessionListMetadata?.blank !== true) throw error('session_not_blank', 'Only a blank Session can choose an Agent');
      if (values[REMOTE_SESSION_PROJECTION_KEY]?.remote === true) throw error('backend_binding_missing', 'Recorded remote history cannot acquire a new binding');
      const requested = { sessionId, workspaceId: resolved.workspace.id, profileId: resolved.workspace.profileId, cwd: resolved.cwd, configuredRemotePath: resolved.remoteCwd, backend };
      workspaces.assertAvailable(requested.workspaceId);
      if (ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) throw error('session_archived', 'Unarchive the Session before choosing its Agent');
      const selected = existing || await bindings.bind(requested);
      // bind() may return a winner from another writer (for example a fork).
      // Never silently acknowledge a different selection in a racing request.
      if (['workspaceId', 'profileId', 'cwd', 'configuredRemotePath'].some(key => selected[key] !== requested[key])
          || selected.backend.type !== backend.type || selected.backend.permission !== backend.permission) throw error('binding_conflict', 'Another request selected a different Session binding');
      sessionActivity?.changed();
      return { ...await sessionBackend(sessionId), capabilities: capabilities() };
    });
    selections.set(sessionId, task);
    task.finally(() => { if (selections.get(sessionId) === task) selections.delete(sessionId); }).catch(() => {});
    return task;
  }
  const workspaces = createWorkspaces({ configuration, registry: ctx.workspaceRegistry, runtime, ssh, stateDir, bindings, store: runtime.store });
  // A workspace the plugin still knows is the plugin's again before anything is asked of this Host.
  await workspaces.adoptKnown();
  // Give plugin workspaces their mode glyph and remove the old Host Runtime suffix; clean legacy empty siblings.
  await workspaces.normalizeWorkspaceTitles();
  const files = createFiles({ ssh, configuration, resolveSession: sessionBackend });
  // Image reads are joined by their full proof key and kept in a small byte LRU (lib/image-cache.js);
  // every request is still authorized on its own and rechecked once the bytes are in. Transfers are
  // admitted by the SSH executor's own bulk permit, so no second permit is asked for here.
  const imageCache = createImageCache();
  // What the host of a Session is doing, for its header: read over ssh only while the Session is looked at, and no
  // more often than the cache allows for one host. A part the host could not name is left out of the reading; the
  // reason it gave is written here, once for each, where a missing part can be traced from.
  const hostMetrics = createHostMetrics({ ssh, profiles: () => configuration.snapshot().profiles, resolveSession: sessionId => sessionBackend(sessionId, { capture: false }),
    warn: message => ctx.logger.warn("[dsh-remote-ssh] host metrics: %s", message) });
  // The overview page (lib/furnace.js) gathers what the Host already holds — each Session's activity file
  // (lib/activity-ledger.js), what is known of each Session and of each host's connection — and asks nothing of a
  // host, except one reading of an idle one through the reader above, under its own rules.
  const activity = createActivityLedger({ store: runtime.store });
  const stepLedger = createStepLedger({ store: runtime.store });
  const furnace = createFurnace({ profiles: () => configuration.snapshot().profiles, sessions: () => runtime.list(), activity, stepLedger, hostMetrics,
    breakerOf: profile => scheduler.state(connectionKey(profile)), standingOf: profile => mux.metrics().hosts[connectionKey(profile)]?.live === true });
  // The person's own reach to the Session's host. Each of these is its own module and knows one thing;
  // this file only creates them, exposes them and ends them.
  const search = createSearch({ ssh, configuration, resolveSession: sessionBackend });
  const git = createGit({ ssh, configuration, resolveSession: sessionBackend });
  const forwards = createForwards({ stateFile: join(stateDir, 'forwards.json'), profileOf: id => configuration.profile(id), spawnFn: forwardSpawn });
  const terminal = createRemoteTerminal({ stateDir });
  // The files the terminal launcher reads follow the configuration from now on.
  configuration.subscribe(snapshot => { void terminal.sync(snapshot).catch(() => {}); void mux.enabled(snapshot.connectionReuse !== false).catch(() => {}); });
  await Promise.allSettled([terminal.sync(configuration.snapshot()), forwards.load()]);
  // Offered where DSH has a terminal to offer it to; nothing else of DSH is touched.
  if (typeof ctx.inject === 'function') ctx.inject(['terminalController'], inner => { terminal.install(inner.get('terminalController')); });
  const actionsMark = performance.now();
  sessionActions = await createSessionActions({ ctx, stateDir, runtime, bindings, configuration, workspaces, sessionBackend, recorder, attachRecorder, files, ssh, signal: lifetime.signal, stopRemoteSession });
  // The binding store is loaded now: a conversation bound to a remote Agent with no message recorded yet is remote too.
  nativeTurnGuard.sweep();
  timings.actionsMs = Math.round(performance.now() - actionsMark);
  const remoteSubagents = createRemoteSubagents({ configuration, beforeSsh, logger: ctx.logger });
  let remoteRegistrations = null;
  if (typeof ctx.inject === 'function') ctx.inject(['subagents'], inner => {
    if (disposed) return;
    const service = inner.get('subagents');
    if (!service) return;
    const registrations = createRemoteSubagentRegistrations({ service, remote: remoteSubagents, configuration, logger: ctx.logger });
    remoteRegistrations = registrations;
    inner.effect(() => () => {
      if (remoteRegistrations === registrations) remoteRegistrations = null;
      registrations.dispose();
    }, 'remote-ssh: remote subagent providers');
  });
  sessionActivity = createSessionActivity({ runtime, getBindings: () => [...(bindings.records?.values() || [])],
    workspaceIds: () => new Set(configuration.snapshot().workspaces.map(workspace => workspace.id)) });
  function hostSleepInhibit() {
    const current = configuration.snapshot();
    return current.preventHostSleep || (current.hostRuntime?.keepAwake !== false && current.workspaces.some(workspace => workspace.mode === 'host-runtime'));
  }
  try {
    sleepInhibitor = sleepInhibitorFactory({ logger: ctx.logger });
    // The switch is intentionally not turn-gated: while it is on, the Host
    // holds the assertion even when every remote turn is idle.
    sleepInhibitor.update(hostSleepInhibit());
  } catch (error) { ctx.logger?.warn?.('Remote sleep inhibition is unavailable: %s', error.message); }
  function capabilities() {
    return { sessionBinding: 'host-session-header', backendSnapshots: true, deferredBackendSelection: true, runtime: 'remote-adapter-and-agent',
      files: { sessionScoped: true, read: true, write: true, upload: true, download: true, maxTextBytes: 4194304 },
      attachments: { text: true, image: true, workspacePath: true, remoteFile: true, maxFileBytes: TRANSFER_LIMIT, maxBatchFileBytes: BATCH_ATTACHMENT_LIMIT, maxTextBytes: 1048576, maxImageBytes: IMAGE_ATTACHMENT_LIMIT, maxCount: 16, adapterCapabilityRequired: true },
      worktrees: { create: true, removeOwned: true, autoPerSession: false },
      nativeFilesystemPatched: false, nativeFileReferencesPatched: false,
      lifecycle: { archive: true, nativeWorkspaceDeletionNotification: false }, sharing: 'owner-only',
      ownerSleep: { protocol: 1, autoAgents: [...configuration.snapshot().ownerSleep.autoAgents] },
      authentication: { loginStatus: 'not-checked', modelAccess: 'not-checked' } };
  }
  function optionsFor(resolved) {
    if (resolved.selectionRequired) throw error('backend_selection_required', 'Choose ' + ACP_AGENT_IDS.map(id => ACP_AGENTS[id].label).join(', ') + ' and permissions for this Session first');
    if (!resolved.remote || !resolved.backend || resolved.backend.type === 'dsh') throw error('backend_not_acp', 'This Session uses the native DSH backend');
    const options = runtimeOptions(resolved, configuration.profile(resolved.workspace.profileId));
    if (resolved.hostRuntime) { options.hostMcp = { bridge: hostToolBridgeFor(resolved.sessionId, resolved.backend.type), dshSessionId: resolved.sessionId, createHostMcp }; options.autoContinue = configuration.hostRuntime().autoContinue === true; }
    return options;
  }
  function preparation(resolved) {
    const plan = runtime.preparationPlan(optionsFor(resolved));
    return { requiresConfirmation: true, nodeRequirement: plan.nodeRequirement, packages: plan.packages,
      runtimeDir: plan.payload.runtimeDir, installScripts: false, changesUserShell: false, sudo: false, description: plan.description };
  }
  function preflightKey(options) {
    const profile = options.profile;
    return JSON.stringify([profile.id, profile.host, profile.user, profile.port, profile.proxyJump, profile.authMethod, profile.keyPath,
      options.agent, options.remotePath, options.remoteRuntimeDir || '', options.agentPath || '']);
  }
  function controlOptionsFor(resolved, agent, runtimeProfileId) {
    if (!resolved.remote || !resolved.workspace) throw error('backend_not_acp', 'This Session is not in a remote workspace');
    if (!isAcpAgent(agent)) throw error('invalid_remote_backend', 'Choose an Agent for this remote workspace');
    if (resolved.hostRuntime) {
      if (!HOST_RUNTIME_AGENT_IDS.includes(agent)) throw error('invalid_remote_backend', 'Host Runtime supports Claude Code and Codex only');
      const profileId = runtimeProfileId || resolved.workspace.profileId || configuration.snapshot().hostRuntime?.defaultProfileId || configuration.snapshot().profiles[0]?.id;
      if (!profileId) throw error('runtime_profile_required', 'Choose a remote Runtime host');
      const profile = configuration.profile(profileId);
      return { profile, profileId: profile.id, workspaceId: resolved.workspace.id, agent, cwd: resolved.cwd,
        remotePath: profile.remoteRoot || '~', configuredRemotePath: resolved.cwd, dshSessionId: resolved.sessionId,
        runtimeMode: 'host', ...(resolved.backend?.remoteRuntimeDir ? { remoteRuntimeDir: resolved.backend.remoteRuntimeDir } : {}),
        ...(resolved.agentPath || resolved.binding?.agentPath ? { agentPath: resolved.agentPath || resolved.binding.agentPath } : {}) };
    }
    const profile = configuration.profile(resolved.workspace.profileId);
    return { profile, profileId: profile.id, workspaceId: resolved.workspace.id, agent, cwd: resolved.cwd,
      remotePath: resolved.remoteCwd, configuredRemotePath: resolved.remoteCwd, dshSessionId: resolved.sessionId,
      ...(resolved.backend?.remoteRuntimeDir ? { remoteRuntimeDir: resolved.backend.remoteRuntimeDir } : {}),
      ...(resolved.agentPath || resolved.binding?.agentPath ? { agentPath: resolved.agentPath || resolved.binding.agentPath } : {}) };
  }
  function controlAgentFor(resolved, requested) {
    const agent = requested || resolved.backend?.type;
    if (!isAcpAgent(agent)) throw error('invalid_remote_backend', 'Choose an Agent for this remote workspace');
    return agent;
  }
  function featuresOf(agent, capabilities) {
    const def = ACP_AGENTS[agent];
    if (def?.acpVersion !== 2) {
      const v = def?.v1Capabilities || {};
      return { additionalDirectories: !!v.additionalDirectories, systemPrompt: !!v.systemPrompt, systemPromptOverride: false,
        mcp: !!v.mcpHttp, mcpHttp: !!v.mcpHttp, mcpStdio: false, mcpAcp: false, list: !!v.list, resume: !!v.resume, delete: false, status: false, options: false,
        providers: false, authStatus: false, quota: false, sessionRead: false, subagents: false, listSubscribe: false };
    }
    const ac = capabilities?.agentCapabilities || {};
    const sc = ac.sessionCapabilities || {};
    return { additionalDirectories: !!sc.additionalDirectories, systemPrompt: !!sc.systemPrompt,
      systemPromptOverride: !!sc.systemPrompt?.mode?.override, mcp: !!sc.mcp, mcpHttp: !!sc.mcp?.http, mcpStdio: !!sc.mcp?.stdio, mcpAcp: !!sc.mcp?.acp,
      list: !!sc.list, resume: !!sc.resume, delete: !!sc.delete, status: !!sc.status, options: !!sc.options,
      providers: !!ac.providers, authStatus: !!ac.auth?.status, quota: !!ac.quota,
      sessionRead: !!capabilities?.meta?.sessionRead?.supported, subagents: !!capabilities?.meta?.sessionRead?.subagents,
      listSubscribe: Array.isArray(capabilities?.meta?.jetbrains?.air?.capabilities) && capabilities.meta.jetbrains.air.capabilities.includes('sessionListSubscribe') };
  }
  function noteCanonicalRoot(resolved, cwd) {
    if (typeof cwd !== 'string' || !cwd.startsWith('/')) return;
    const suffix = relative(resolved.workspace.mirrorPath, resolved.cwd).split(/[\\/]/).filter(Boolean);
    canonicalRoots.set(resolved.workspace.id, posix.resolve(cwd, ...suffix.map(() => '..')));
  }
  function startError(resolved, e) {
    e.details = { ...(e.details || {}), preparation: preparation(resolved), nodeRequirement: '>=22', needsPrepare: e.code === 'remote_prepare_required' };
    return e;
  }
  function invalidatePreflights(profileId) { for (const [key, entry] of preflights) if (entry.profileId === profileId) preflights.delete(key); }
  async function ensureHostRuntimeScratch(options) {
    if (typeof ssh.run !== 'function') return;
    // A quoted `~` is not expanded by the remote shell; let the shell expand
    // the home directory before quoting only the path below it.
    const path = options.remotePath === '~' ? '"$HOME"' : options.remotePath.startsWith('~/') ? '"$HOME"/' + quote(options.remotePath.slice(2)) : quote(options.remotePath);
    const result = await ssh.run(options.profile, 'mkdir -p -- ' + path, { timeoutMs: 15000 });
    if (!result?.ok) throw error('remote_scratch_failed', 'Could not create the remote Runtime scratch directory: ' + (result?.error || 'unknown'));
  }
  async function preflight(resolved, { fresh = false } = {}) {
    const options = optionsFor(resolved), key = preflightKey(options);
    if (resolved.hostRuntime) await ensureHostRuntimeScratch(options);
    if (fresh) preflights.delete(key);
    let entry = preflights.get(key);
    if (!entry) {
      // A successful runtime check is reusable for this exact Host-lifetime
      // launch identity. Concurrent cold Sessions also share the same SSH probe.
      const promise = runtime.probeRemote(options).then(checked => {
        noteCanonicalRoot(resolved, checked.cwd);
        return { ok: true, installed: true, startEligible: true, ready: false, authenticated: null, loginStatus: 'not-checked', modelAccess: 'not-checked', runtime: checked };
      });
      entry = { profileId: options.profile.id, promise }; preflights.set(key, entry);
    }
    try { return await entry.promise; }
    catch (e) { if (preflights.get(key) === entry) preflights.delete(key); throw startError(resolved, e); }
  }
  // A side conversation (docs/SIDE_CHAT.md) is resolved by its own identifier and
  // authorized by the DSH Session of the main conversation it belongs to. That is
  // the one thing the routes know about it.
  async function sideRecord(args, { writable = false, live = false } = {}) {
    const running = runtime.get(args.id);
    if (running) idleLru.touch(args.id);
    const value = running ? stateOf(running) : runtime.store.get(args.id);
    if (!value?.side) throw error('acp_not_found', 'Side conversation not found in the current versioned store');
    const parent = await sessionBackend(value.side.sourceDshSessionId);
    if (!parent || value.side.sourceDshSessionId && args.dshSessionId && args.dshSessionId !== value.side.sourceDshSessionId) throw error('binding_mismatch', 'Request belongs to another DSH Session');
    if (writable && parent.archived) throw error('session_archived', 'Unarchive the Session before changing it');
    if (writable && (value.status === 'closed' || value.closedAt)) throw error('session_closed', 'This side conversation has ended and is read-only');
    if (live && !running?.alive) throw error('acp_not_running', 'Resume the side conversation first');
    return { session: running, state: running ? value : runtime.list({ side: true }).find(s => s.id === args.id) || value, resolved: parent, stored: running ? null : value };
  }
  async function record(args, { writable = false, live = false } = {}) {
    if (sideChats.isSide(args.id)) return await sideRecord(args, { writable, live });
    const running = runtime.get(args.id);
    if (running) idleLru.touch(args.id);
    const value = running ? stateOf(running) : runtime.store.get(args.id);
    if (!value) throw error('acp_not_found', 'ACP Session not found in the current versioned store');
    if (args.dshSessionId && args.dshSessionId !== value.dshSessionId) throw error('binding_mismatch', 'Request belongs to another DSH Session');
    const resolved = await sessionBackend(value.dshSessionId);
    if (!resolved.remote || resolved.backend?.type !== value.agent || resolved.binding?.id !== value.id) throw error('binding_mismatch', 'ACP Session is not the selected Host binding');
    if (writable && (value.status === 'closed' || value.closedAt || value.remoteExecution?.taskStatus === 'closed')) throw error('session_closed', 'This remote Session is ended and read-only');
    if (writable && resolved.archived) throw error('session_archived', 'Unarchive the Session before changing it');
    if (live && !running?.alive) throw error('acp_not_running', 'Resume the ACP Session first');
    const state = running ? stateOf(running) : runtime.list({ dshSessionId: value.dshSessionId }).find(s => s.id === args.id);
    // `stored` is the record itself. `state` is the browser-facing projection of
    // it when nothing is running, which leaves out why an owner was lost.
    return { session: running, state, resolved, stored: running ? null : value };
  }
  // The main conversation of a side conversation is named by its DSH Session, as the browser knows it.
  async function mainOf(dshSessionId, writable) {
    const resolved = await sessionBackend(String(dshSessionId || ''));
    const id = resolved?.binding?.id;
    if (!id) throw error('binding_mismatch', 'This Session has no remote conversation');
    return { ...await record({ id, dshSessionId: String(dshSessionId) }, { writable }), id };
  }
  // Which side chat of a main conversation a request about one is for: the one the Host looks up for that
  // conversation, or the one the request names if it belongs to that conversation — and no other.
  async function sideChatOf(args) {
    const found = await mainOf(args.dshSessionId, false).then(main => sideChats.lookup(main.id), () => null);
    return found && (!args.id || args.id === found.id) ? found.id
      : args.id && runtime.store.get(args.id)?.side?.sourceDshSessionId === args.dshSessionId ? args.id : null;
  }
  async function changed(args, callback) {
    const { session } = await record(args, { writable: true, live: true });
    const result = ensureResult(await callback(session));
    const nativeRecordingError = await flushNativeRecording(session);
    return { ok: true, ...result, ...(nativeRecordingError ? { nativeRecordingError } : {}), session: stateOf(session) };
  }
  // A completed remote operation keeps its receipt when only the native mirror
  // cannot be flushed. The next successful flush clears the retained diagnosis.
  async function flushNativeRecording(session) {
    try {
      await recorder.flush(session.dshSessionId);
      recorderErrors.delete(session.dshSessionId);
      // The native mirror now holds these turns, so their admitted content can give way to
      // a tombstone that keeps the same retry semantics with far fewer bytes (lib/metadata-store.js).
      session.settleNativeAdmissions?.((turnId, requestId, kind) => recorder.recordedTurn(session.dshSessionId, session.id, turnId, requestId, kind));
      return null;
    } catch (failure) {
      const nativeRecordingError = nativeRecordingDiagnostic(failure);
      recorderErrors.set(session.dshSessionId, nativeRecordingError);
      return nativeRecordingError;
    }
  }
  function terminalRecovery(state, events) {
    const stop=events.at(-1),failure=events.at(-2);
    const failed=state?.status==='error'||state?.remoteTaskStatus==='error'||state?.remoteExecution?.taskStatus==='error';
    if(!failed||!state?.remoteExecution?.id||state?.busy||state?.pendingTurns||state?.activeTurn||state?.cancelling||state?.steeringUncertain||state?.pendingPermissions?.length||state?.pendingElicitations?.length||state?.remoteExecution?.busy||state?.remoteExecution?.pendingTurns)return null;
    if(stop?.type!=='stop'||stop.stopReason!=='error'||stop.busy!==false||stop.pendingTurns!==0||stop.submitted!==true||typeof stop.turnId!=='string'||!stop.turnId||typeof stop.requestId!=='string'||!stop.requestId)return null;
    const code=failure?.code;
    // ACP v1 reports a JSON-RPC error number; ACP v2 reports a normal failed
    // Turn as an idle `agent_error` with a string code. Both are definitive
    // terminal Turn results old owners may have marked as Session errors.
    const terminalCode=code==='agent_error'||(Number.isInteger(code)&&code!==-32600);
    if(failure?.type!=='error'||failure.seq!==stop.seq-1||failure.turnId!==stop.turnId||failure.requestId!==stop.requestId||failure.fatal!==false||!terminalCode||state?.cursor?.seq!==stop.seq)return null;
    return {seq:stop.seq,turnId:stop.turnId,requestId:stop.requestId,code,closeOpId:`terminal-recovery-close:${state.remoteExecution.id}:${stop.seq}`};
  }
  // `recreate` is the explicit "give up on the lost owner" action. It is only
  // legitimate for an owner that can never be attached again: one lost to a
  // persistence failure, or one the remote host reported gone without a record
  // of how it ended (the host restarted, the process was killed). Any other
  // record is resumed the normal way.
  // `wake: false` attaches a sleeping owner without waking it: refused afterwards when attaching in advance or closing,
  // or — with `standby` — held for a subscription that waits for something else to wake it (a page left open on it).
  async function ensureRunning(args, { recreate = false, resumeSession = false, wake = true, standby = false, observe } = {}) {
    if (wake === false && !standby && runtime.store.get(args.id)?.remoteExecution?.sleeping === true) throw error('owner_hibernated', 'The remote owner is asleep; ask for the conversation to wake it');
    // A sleeping facade the Host already holds on its helper serves every standby for that Session: a second one would
    // replace it and leave the first page's stream on a facade that was let go.
    if (standby && !recreate) {
      const held = runtime.get(args.id);
      if (held?.remoteExecution?.sleeping === true && held.transportState === 'connected') return { ...await record(args), session: held, state: stateOf(held) };
    }
    if (sideChats.isSide(args.id)) {
      observe?.('side-session');
      const found = await record(args, { writable: true });
      const side = await sideChats.ensure(args.id);
      return { ...found, session: side, state: stateOf(side), stored: null };
    }
    const found = await record(args);
    observe?.('record-ready');
    const recovery=terminalRecovery(found.state,runtime.store.readEvents(args.id,{tail:true,limit:2}).events);
    const remote = found.stored?.remoteExecution || found.state?.remoteExecution;
    if (recreate && !(remote?.persistenceError || remote?.outcome === 'unknown')) {
      // Not a persistence failure. Refuse rather than silently degrade: the
      // reader asked to discard remote state, and doing so on a healthy
      // Session would discard a recoverable owner.
      throw error('recreate_not_needed', 'This Session has a recoverable remote owner; use retry instead of recreate');
    }
    // Only an automatic recovery of an owner the remote host reported gone without a record
    // may try the old Agent session. A persistence failure is not evidence the session is
    // intact, and an explicit rebuild discards the lost state as the reader confirmed.
    const resumeLost = recreate && resumeSession === true && !remote?.persistenceError && remote?.outcome === 'unknown';
    if (found.state?.status === 'closed' || found.state?.remoteExecution?.taskStatus === 'closed') { observe?.('closed'); return found; }
    if (found.resolved.archived) throw error('session_archived', 'Unarchive the Session before resuming it');
    // A facade still attached to the failed owner must be dropped first, or the
    // "alive, reuse it" shortcut below would hand back the very owner being
    // discarded. The launcher is the real fence (it refuses a live process);
    // this only clears the Host-side reference before a new one is acquired.
    if (recreate && found.session) await runtime.detach(args.id, 'owner-recreate');
    // An in-flight attach may still discover a sleeping owner. Let the runtime's per-binding lock
    // await that attach or wake rather than return its unready facade as a successful resume.
    if (found.session?.alive && found.session.status !== 'starting' && !recovery && !recreate) {
      observe?.('reuse-live');
      await attachRecorder(found.session);
      return { ...found, state: stateOf(found.session) };
    }
    if (!found.state?.remoteExecution) await preflight(found.resolved);
    workspaces.assertAvailable(found.resolved.workspace.id);
    const options = optionsFor(found.resolved);
    if (typeof args.autoContinue === 'boolean') options.autoContinue = args.autoContinue;
    const wakeOption = wake === false ? { wake: false } : {};
    async function resume(options, onPhase = observe) {
      onPhase?.('resume-start');
      const session = await runtime.resume(args.id, { ...options, ...wakeOption }, onPhase);
      onPhase?.('resume-returned');
      return session;
    }
    if(recovery){
      // Legacy RequestError handling disposed only the ACP controller. Close the
      // broker with a recovery-specific identity to fence every other writer;
      // an earlier user close wins and must never be reopened by this flow.
      try{
        let owner=found.session;
        if(owner&&(!owner.alive&&['detached','closed'].includes(owner.status)||owner.transportState==='disconnected')){
          await runtime.detach(args.id,'terminal-error-recovery-retry');owner=null;
        }
        owner=owner||await resume(options);
        // The attach may have reached a replacement that already advanced past
        // this proof. Never close it using the legacy Session's stale evidence.
        const current=stateOf(owner),currentProof=terminalRecovery(current,runtime.store.readEvents(args.id,{tail:true,limit:2}).events);
        if(!currentProof||currentProof.seq!==recovery.seq||currentProof.closeOpId!==recovery.closeOpId){
          await attachRecorder(owner);return {...found,session:owner,state:current};
        }
        await owner.close({opId:recovery.closeOpId,recover:recovery});
        await runtime.detach(args.id,'terminal-error-recovery');
        const closed=runtime.store.get(args.id);
        if(!closed)throw error('acp_not_found','Closed owner record is missing');
        runtime.store.upsert({...closed,status:'detached',closedAt:0,resumable:true,detachedReason:'terminal-error-recovery',
          remoteExecution:{...closed.remoteExecution,taskStatus:'error',busy:false,pendingTurns:0}});
      }catch(e){throw startError(found.resolved,e);}
    }
    let session;
    // The facade knows whether this was a wake, including when a normal attach found it asleep.
    const opened = performance.now();
    let woke = false;
    try {
      session = await resume({ ...options, ...(recovery ? { recover: recovery } : {}), ...(recreate ? { recreate: true, ...(resumeLost ? { resumeSession: true } : {}) } : {}) }, (phase, remoteMs) => {
        if (phase === 'permit-wait') woke = true;
        observe?.(phase, remoteMs);
      });
    }
    catch (e) {
      preflights.delete(preflightKey(options));
      // The remote owner is gone and left no record of how it ended, so this
      // resume was refused and every retry of it will be. The record says so
      // now: that is what allows the explicit rebuild above.
      if (e?.code === 'remote_broker_lost') {
        const current = runtime.store.get(args.id);
        if (current?.remoteExecution) runtime.store.upsert({ ...current, remoteExecution: { ...current.remoteExecution, outcome: 'unknown' } });
        // A Session the Host still holds writes its own state over the record, so it keeps the refusal too.
        const held = runtime.get(args.id);
        if (held?.remoteExecution) held.remoteExecution = { ...held.remoteExecution, outcome: 'unknown' };
      }
      throw startError(found.resolved, e);
    } finally { latency.sample(woke ? 'open.wake' : 'open.attach', performance.now() - opened); }
    noteCanonicalRoot(found.resolved, session.remotePath);
    await attachRecorder(session);
    // Return the acquired capability itself. A second live lookup here would
    // reintroduce the disconnect window between successful resume and attach.
    return { ...found, session, state: stateOf(session) };
  }
  const messageImages = createMessageAttachments({ record, query: ctx.get('sessionQuery'), recorder,
    approvedFork: id => sessionActions.approvedFork(id), attachments: ctx.get('attachments') });
  const outputImages = createOutputImages({ record, runtime, configuration, ssh, cache: imageCache });
  const toolImages = createToolImages({ record, runtime, configuration, ssh, cache: imageCache });
  // Journals kept before a ledger existed are read once, now, in the
  // background — most recently used first, so the first Session opened is
  // rarely one still waiting on its read.
  // The pass ends with the journal it is reading when the Host lets go; it opens no other (lib/remote-turn-recorder.js).
  ctx.effect(() => recorder.prewarm(typeof runtime.store.list === 'function'
    ? runtime.store.list().sort((a, b) => b.updatedAt - a.updatedAt).map(session => session.id) : [], lifetime.signal));
  const api = {
    ...sessionActions.api,
    messageAttachments: args => messageImages.list(args),
    backendCapabilities: async () => ({ ok: true, capabilities: capabilities() }),
    // The turn boundaries of a whole journal (turn-ledger.js): read-only, and
    // bound to the selected binding like every other read of a Session.
    acpTurnBoundaries: async args => {
      validateTurnBoundaryArgs(args);
      await record(args);
      const ledger = await turnLedger.boundaries(args.id);
      return { ok: true, boundaries: ledger.events, lastSeq: ledger.tailSeq };
    },
    // Whole-Session step-level TTFT/TPS for the composer's statistics dialog. The activity ledger says which
    // stop is the newest; the step ledger has to have reached it, or the answer is pending, never partial numbers.
    acpSessionMetrics: async args => {
      validateTurnBoundaryArgs(args);
      await record(args);
      const held = activity.peek(args.id);
      if (held.unavailable) return { ok: true, state: 'unavailable' };
      if (!held.complete) { activity.ensure(args.id); return { ok: true, state: 'pending' }; }
      const lastStop = lastStopSequence(held.events);
      const steps = stepLedger.peek(args.id, lastStop);
      if (steps.unavailable) return { ok: true, state: 'unavailable' };
      if (!steps.complete) { stepLedger.ensure(args.id, lastStop); return { ok: true, state: 'pending' }; }
      return { ok: true, state: 'ready', metrics: sessionPerformance(summarizeStepPerformance(steps.records, { since: 0, until: Date.now() })) };
    },
    sessionBackend: async args => ({ ...await sessionBackend(args.sessionId), capabilities: capabilities() }),
    selectSessionBackend,
    listProfiles: async () => ({ ok: true, profiles: configuration.snapshot().profiles.map(publicProfile) }),
    getHostPreferences: async () => ({ ok: true, preventHostSleep: configuration.snapshot().preventHostSleep,
      kerberosAutoRefresh: configuration.snapshot().kerberosAutoRefresh, kerberos: kerberos.state(), remoteSubagents: configuration.snapshot().remoteSubagents, ownerSleep: configuration.snapshot().ownerSleep, hostRuntime: configuration.snapshot().hostRuntime, connectionReuse: configuration.snapshot().connectionReuse, connectionMetrics: { ...scheduler.metrics(), imageCache: imageCache.metrics() } }),
    saveHostPreferences: async args => {
      const input = args || {}, keys = Object.keys(input);
      if (!keys.length || keys.some(key => !['preventHostSleep', 'kerberosAutoRefresh', 'connectionReuse', 'ownerSleep', 'hostRuntime'].includes(key))
          || keys.some(key => !['ownerSleep', 'hostRuntime'].includes(key) && typeof input[key] !== 'boolean')
          || (Object.hasOwn(input, 'ownerSleep') && (!input.ownerSleep || typeof input.ownerSleep !== 'object'))
          || (Object.hasOwn(input, 'hostRuntime') && (!input.hostRuntime || typeof input.hostRuntime !== 'object'))) throw error('invalid_preference', 'Host preferences require boolean preventHostSleep and/or kerberosAutoRefresh and/or connectionReuse, and objects ownerSleep/hostRuntime');
      const saved = await configuration.update(snapshot => ({ ...snapshot,
        ...(Object.hasOwn(input, 'preventHostSleep') ? { preventHostSleep: input.preventHostSleep } : {}),
        ...(Object.hasOwn(input, 'kerberosAutoRefresh') ? { kerberosAutoRefresh: input.kerberosAutoRefresh } : {}),
        ...(Object.hasOwn(input, 'connectionReuse') ? { connectionReuse: input.connectionReuse } : {}),
        ...(Object.hasOwn(input, 'ownerSleep') ? { ownerSleep: normalizeOwnerSleep({ ...snapshot.ownerSleep, ...input.ownerSleep }) } : {}),
        ...(Object.hasOwn(input, 'hostRuntime') ? { hostRuntime: normalizeHostRuntime({ ...snapshot.hostRuntime, ...input.hostRuntime }) } : {}) }));
      sleepInhibitor?.update(hostSleepInhibit());
      const kerberosState = await syncKerberos();
      // Saving the preference and refreshing the credential are separate outcomes.
      return { ok: true, preventHostSleep: saved.preventHostSleep, kerberosAutoRefresh: saved.kerberosAutoRefresh, kerberos: kerberosState, hostRuntime: saved.hostRuntime };
    },
    saveRemoteSubagents: async args => {
      const input = args || {};
      if (typeof input !== 'object' || Array.isArray(input)) throw error('invalid_remote_subagents', 'Remote subagent settings must be an object');
      if (input.confirmBypass !== undefined && typeof input.confirmBypass !== 'boolean') throw error('invalid_remote_subagents', 'confirmBypass must be a boolean');
      const { confirmBypass, ...values } = input;
      const before = configuration.snapshot().remoteSubagents;
      const next = normalizeRemoteSubagents(values);
      const bypass = ['claude', 'codex'].some(agent => next[agent].permission === 'bypass' && before[agent].permission !== 'bypass');
      if (bypass && confirmBypass !== true) throw error('confirmation_required', 'Enabling bypass permissions requires explicit user confirmation');
      if (next.defaultWorkspaceId && !configuration.snapshot().workspaces.some(workspace => workspace.id === next.defaultWorkspaceId)) throw error('workspace_not_found', 'The default remote workspace is not registered');
      const saved = await configuration.update(snapshot => ({ ...snapshot, remoteSubagents: next }));
      return { ok: true, remoteSubagents: saved.remoteSubagents };
    },
    saveProfile: async args => {
      let profile;
      const saved = await configuration.update(snapshot => {
        const identified = Object.hasOwn(args, 'id');
        const previous = identified ? snapshot.profiles.find(p => p.id === args.id) : null;
        if (identified && !previous) throw error('profile_not_found', 'An existing profile id is required for updates; omit id to create a new connection');
        profile = validateProfile({ ...previous, ...args, id: previous?.id || randomUUID(), authMethod: args.authMethod || previous?.authMethod || 'key' });
        if (previous) {
          const target = validateProfile(previous);
          if (['host', 'user', 'port', 'proxyJump'].some(key => profile[key] !== target[key])) throw error('profile_target_immutable', 'Host, user, port and proxy jump are immutable for this connection id; create a new connection instead');
        }
        return { ...snapshot, profiles: [...snapshot.profiles.filter(p => p.id !== profile.id), profile] };
      });
      invalidatePreflights(profile.id);
      await syncKerberos();
      return { ok: true, id: profile.id, profiles: saved.profiles.map(publicProfile) };
    },
    deleteProfile: async args => { const result = await workspaces.removeProfile(args); invalidatePreflights(args.id); await syncKerberos(); return result; },
    listSshConfigHosts: async () => listSshConfigHosts(),
    testConnection: async args => ensureResult(await ssh.run(configuration.profile(args.id), "printf '%s\\n' 'DSH_SSH_READY'")),
    listWorkspaces: async () => ({ ok: true, workspaces: configuration.snapshot().workspaces.map(validateWorkspace) }),
    createRemoteWorkspace: workspaces.create,
    createHostRuntimeWorkspace: async args => {
      try { const result = await workspaces.createHostRuntime(args); sleepInhibitor?.update(hostSleepInhibit()); return result; }
      catch (e) {
        // Validation failures are the caller's to show; anything else means the
        // Host failed while making the workspace and belongs in its log.
        if (!['invalid_workspace', 'profile_not_found'].includes(e?.code)) {
          try { ctx.logger?.warn?.('Host Runtime workspace creation failed (%s): %s', e?.code || 'error', e?.message || String(e)); } catch {}
        }
        throw e;
      }
    },
    updateWorkspace: workspaces.update,
    deleteWorkspace: async args => { const result = await workspaces.remove(args); sleepInhibitor?.update(hostSleepInhibit()); return result; },
    removeRemoteWorktree: workspaces.removeWorktree,
    listDir: files.listDir,
    workspaceSearch: search.search,
    gitStatus: git.status,
    gitFile: git.file,
    listForwards: async () => forwards.list(),
    setForward: async args => forwards.set(args),
    removeForward: async args => forwards.remove(args),
    startForward: async args => forwards.start(args),
    stopForward: async args => forwards.stop(args),
    remoteTerminal: async () => terminal.status(),
    // A file read for display (images and text take the same raw path, lib/file-stream.js): its wait is sampled too.
    sessionFiles: async args => {
      const read = args.action === 'read' ? latency.start('file.read') : () => {};
      try { return await files.sessionFiles(args); } finally { read(); }
    },
    // A text preview an in-conversation file path opened; the workspace tree and its writes keep using sessionFiles.
    sessionFileText: async args => {
      const read = latency.start('file.read');
      try { return await files.sessionFileText(args); } finally { read(); }
    },
    // A bounded image preview for the same read-only dialog (GIF and the other raster formats).
    sessionFileMedia: async args => {
      const read = latency.start('file.read');
      try { return await files.sessionFileMedia(args); } finally { read(); }
    },
    sessionAttachmentText: files.readAttachmentText,
    directoryPicker: async args => {
      const capability = ctx.get('directoryPicker')?.capability();
      if (!capability) throw error('directory_picker_unavailable', 'No directory picker backend is available');
      if (args.action === 'capability') return { ok: true, kind: capability.kind };
      if (args.action === 'pick') {
        if (capability.kind !== 'native') throw error('directory_picker_browse_required', 'Use the native DSH workspace directory browser');
        return { ok: true, path: await capability.pick(lifetime.signal) };
      }
      throw error('unsupported_operation', 'Only the official directory-picker capability/pick operations are exposed here');
    },
    acpAgents: async args => {
      const profile = configuration.profile(args.profileId); const agents = [];
      for (const agent of ACP_AGENT_IDS) {
        try { const checked = await runtime.probeRemote({ profile, agent, remotePath: profile.remoteRoot }); agents.push({ id: agent, label: ACP_AGENTS[agent].label, installed: true, runtime: checked }); }
        catch (e) { agents.push({ id: agent, installed: false, code: e.code, error: e.message, needsPrepare: e.code === 'remote_prepare_required' }); }
      }
      return { ok: true, agents, authenticated: null, loginStatus: 'not-checked' };
    },
    // ACP v2 options preview and remote-session management are metadata-only
    // connections: they never bind, create, resume or close a DSH Session.
    acpSessionOptions: async args => {
      if (typeof args?.sessionId !== 'string' || !args.sessionId) throw error('session_required', 'DSH sessionId is required');
      const resolved = await sessionBackend(args.sessionId, { capture: false });
      const agent = controlAgentFor(resolved, args.agent);
      if (ACP_AGENTS[agent].acpVersion !== 2) return { ok: true, supported: false, agent, reason: 'acp_v1', configOptions: [], availableCommands: [], features: featuresOf(agent) };
      const result = await runtime.sessionOptions(controlOptionsFor(resolved, agent, args.runtimeProfileId));
      return { ok: true, supported: true, agent, ...result, features: featuresOf(agent, result.capabilities) };
    },
    acpRemoteSessions: async args => {
      if (typeof args?.sessionId !== 'string' || !args.sessionId) throw error('session_required', 'DSH sessionId is required');
      const resolved = await sessionBackend(args.sessionId, { capture: false });
      const agent = controlAgentFor(resolved, args.agent);
      try {
        const result = await runtime.sessionList(controlOptionsFor(resolved, agent, args.runtimeProfileId));
        return { ok: true, supported: true, agent, ...result, features: featuresOf(agent, result.capabilities) };
      } catch (failure) {
        if (failure?.code === 'acp_v2_required' || failure?.code === 'list_unsupported') return { ok: true, supported: false, agent, reason: failure.code, sessions: [], features: featuresOf(agent) };
        throw failure;
      }
    },
    acpDeleteRemoteSession: async args => {
      if (typeof args?.sessionId !== 'string' || !args.sessionId) throw error('session_required', 'DSH sessionId is required');
      if (typeof args.remoteSessionId !== 'string' || !args.remoteSessionId) throw error('bad_request', 'Remote session id is required');
      const resolved = await sessionBackend(args.sessionId, { capture: false });
      const agent = controlAgentFor(resolved, args.agent);
      if (ACP_AGENTS[agent].acpVersion !== 2) throw error('acp_v2_required', ACP_AGENTS[agent].label + ' uses ACP v1 and cannot delete remote sessions');
      await runtime.sessionDelete({ ...controlOptionsFor(resolved, agent), sessionId: args.remoteSessionId });
      return { ok: true };
    },
    acpSessionStatus: async args => {
      if (typeof args?.sessionId !== 'string' || !args.sessionId) throw error('session_required', 'DSH sessionId is required');
      if (typeof args.remoteSessionId !== 'string' || !args.remoteSessionId) throw error('bad_request', 'Remote session id is required');
      const resolved = await sessionBackend(args.sessionId, { capture: false });
      const agent = controlAgentFor(resolved, args.agent);
      if (ACP_AGENTS[agent].acpVersion !== 2) throw error('acp_v2_required', ACP_AGENTS[agent].label + ' uses ACP v1 and does not support session status');
      const result = await runtime.sessionStatus({ ...controlOptionsFor(resolved, agent), sessionId: args.remoteSessionId });
      return { ok: true, agent, ...result };
    },
    acpAgentStatus: async args => {
      if (typeof args?.sessionId !== 'string' || !args.sessionId) throw error('session_required', 'DSH sessionId is required');
      const resolved = await sessionBackend(args.sessionId, { capture: false });
      const agent = controlAgentFor(resolved, args.agent);
      if (ACP_AGENTS[agent].acpVersion !== 2) return { ok: true, supported: false, agent, reason: 'acp_v1', features: featuresOf(agent) };
      const base = controlOptionsFor(resolved, agent, args.runtimeProfileId);
      const caps = await runtime.agentCapabilities(base);
      const features = featuresOf(agent, caps.capabilities);
      if (!features.providers && !features.authStatus && !features.quota) return { ok: true, supported: false, agent, reason: 'unsupported', features };
      const entries = [];
      if (features.providers) entries.push(['providers', runtime.providers(base)]);
      if (features.authStatus) entries.push(['auth', runtime.authStatus(base)]);
      if (features.quota) entries.push(['quota', runtime.quotaStatus(base)]);
      const settled = await Promise.allSettled(entries.map(entry => entry[1]));
      const out = { ok: true, supported: true, agent, features, providers: null, auth: null, quota: null, errors: {} };
      entries.forEach((entry, index) => {
        const result = settled[index];
        if (result.status === 'fulfilled') out[entry[0]] = result.value;
        else out.errors[entry[0]] = result.reason?.code || result.reason?.message || 'failed';
      });
      return out;
    },
    acpReadSession: async args => {
      if (typeof args?.sessionId !== 'string' || !args.sessionId) throw error('session_required', 'DSH sessionId is required');
      if (typeof args.remoteSessionId !== 'string' || !args.remoteSessionId) throw error('bad_request', 'Remote session id is required');
      const resolved = await sessionBackend(args.sessionId, { capture: false });
      const agent = controlAgentFor(resolved, args.agent);
      if (ACP_AGENTS[agent].acpVersion !== 2) throw error('acp_v2_required', ACP_AGENTS[agent].label + ' uses ACP v1 and does not support session read');
      const subagentSessionId = typeof args.subagentSessionId === 'string' && args.subagentSessionId.trim() ? args.subagentSessionId : undefined;
      const result = await runtime.readSession({ ...controlOptionsFor(resolved, agent), sessionId: args.remoteSessionId,
        ...(args.filters && typeof args.filters === 'object' ? { filters: args.filters } : {}),
        ...(subagentSessionId ? { subagentSessionId } : {}) });
      // Codex's adapter reads the root tree and reports each child under its own session id; Claude already scopes
      // a child read itself. Selecting here keeps one response shape and one transcript viewer for both Agents.
      return { ok: true, agent, ...result,
        ...(subagentSessionId ? { frames: selectSubagentReadFrames(result.frames, args.remoteSessionId, subagentSessionId) } : {}) };
    },
    acpPreflight: async args => preflight(await sessionBackend(args.sessionId), { fresh: true }),
    acpPrepareRuntime: async args => {
      const resolved = await sessionBackend(args.sessionId);
      if (resolved.archived) throw error('session_archived', 'Unarchive before preparing the remote runtime');
      const plan = preparation(resolved);
      if (args.confirm !== true) return { ok: true, prepared: false, confirmationRequired: true, preparation: plan };
      const key = resolved.workspace.profileId + '|' + plan.runtimeDir;
      if (preparations.has(key)) return preparations.get(key);
      const task = runtime.prepareRemote(optionsFor(resolved), { confirmed: true })
        .then(value => ({ ok: true, prepared: true, preparation: plan, runtime: value, authenticated: null, loginStatus: 'not-checked' }));
      preparations.set(key, task);
      try { return await task; } catch (e) { e.details = { preparation: plan, nodeRequirement: '>=22' }; throw e; }
      finally { preparations.delete(key); invalidatePreflights(resolved.workspace.profileId); }
    },
    acpStart: async args => {
      // A conversation's first owner: bootstrap, launcher and Agent start on the host, all of it the person's wait.
      const opened = latency.start('open.cold');
      try {
      const resolved = await sessionBackend(args.dshSessionId);
      if (resolved.binding?.status === 'closed' || resolved.binding?.remoteExecution?.taskStatus === 'closed') return { ok: true, session: resolved.binding };
      if (resolved.archived) throw error('session_archived', 'Unarchive the Session before starting ACP');
      const options = optionsFor(resolved);
      const existing = runtime.findActive(resolved.sessionId);
      if (existing) { await attachRecorder(existing); return { ok: true, session: stateOf(existing) }; }
      // Attaching an existing owner does not re-run adapter initialization or
      // require its installed packages to match a newer local plugin version.
      if (!resolved.binding?.remoteExecution) await preflight(resolved);
      workspaces.assertAvailable(resolved.workspace.id);
      // A new remote Session is refused only under a hard quota (lib/owner-governor.js); a soft one brings the next sweep forward.
      await ownerGovernor.admit(configuration.profile(resolved.workspace.profileId));
      let session;
      try { session = await runtime.create(options); }
      catch (e) { preflights.delete(preflightKey(options)); throw startError(resolved, e); }
      noteCanonicalRoot(resolved, session.remotePath);
      await attachRecorder(session);
      return { ok: true, session: stateOf(session) };
      } finally { opened(); }
    },
    acpResume: createResumeHandler(ensureRunning, ctx.logger, writeWakeLine),
    acpContinue: async args => {
      if (typeof args?.dshSessionId !== 'string' || !args.dshSessionId) throw error('session_required', 'DSH sessionId is required');
      const found = await ensureRunning({ id: args.id, dshSessionId: args.dshSessionId });
      const session = found.session;
      if (!session || session.runtimeMode !== 'host') throw error('not_host_runtime', 'Only a Host Runtime Session can continue an interrupted turn');
      const result = await session.continueInterrupted();
      return { ok: true, ...result, session: stateOf(session) };
    },
    // Explicit recovery for an owner lost to a persistence failure. Requires the
    // same explicit confirmation as a close: it discards remote state that
    // cannot be verified, and the reader must have asked for exactly that.
    acpRecreate: async args => {
      if (args.confirm !== true) throw error('confirmation_required', 'Explicit confirmation is required to discard the lost remote owner and recreate it');
      if (typeof args.dshSessionId !== 'string' || !args.dshSessionId) throw error('binding_mismatch', 'The original DSH Session identity is required');
      return { ok: true, recreated: true, session: (await ensureRunning(args, { recreate: true, resumeSession: args.resumeSession === true })).state };
    },
    acpState: async args => ({ ok: true, session: (await record(args)).state }),
    hostMetrics: async args => ({ ok: true, metrics: await hostMetrics.read(args?.sessionId), owners: ownerGovernor.metrics(), latency: latency.snapshot() }),
    // The overview page's two reads: the whole picture at one moment, and one host's resources when it may be asked.
    overviewSnapshot: async args => ({ ok: true, ...(await furnace.snapshot({ range: args?.range })) }),
    overviewHostMetrics: async args => ({ ok: true, ...(await furnace.resources({ profileId: args?.profileId })) }),
    acpEvents: async args => {
      const session = (await record(args)).state;
      const opts = { limit: args.limit, tail: args.tail === true, beforeSeq: args.beforeSeq, turnWindow: args.turnWindow };
      // Older/fake runtimes only have events(). A live runtime also names the missing
      // parent tool calls of this page so a window that starts mid-subagent still links them.
      const page = typeof runtime.eventsWithContext === "function"
        ? await runtime.eventsWithContext(args.id, args.cursor, opts)
        : runtime.events(args.id, args.cursor, opts);
      return { ok: true, session, ...page };
    },
    acpList: async args => {
      const resolved = await sessionBackend(args.dshSessionId);
      return { ok: true, sessions: resolved.remote && resolved.backend && resolved.backend.type !== 'dsh' ? runtime.list({ dshSessionId: args.dshSessionId }) : [] };
    },
    acpSetConfig: args => changed(args, s => s.setConfig(args.configId, args.value)),
    acpSetMode: args => changed(args, s => s.setMode(args.modeId)),
    acpPermission: args => changed(args, s => s.permission({ requestId: args.requestId, optionId: args.optionId, cancelled: args.cancelled === true })),
    acpElicitation: args => changed(args, s => s.elicitation({ requestId: args.requestId, action: args.action, content: args.content })),
    acpCancel: args => changed(args, s => s.cancel()),
    acpCancelRequest: args => changed(args, s => s.cancelRequest()),
    acpQueue: (args, permitted) => queue(args, permitted),
    acpRemoveQueued: (args, permitted = () => true) => changed(args, s => {
      if (!permitted()) throw Object.assign(error('remote_access_denied', 'Access was revoked before queue removal'), { status: 403 });
      return s.removeQueued({ targetRequestId: args.targetRequestId, opId: args.opId });
    }),
    acpUpdateQueued: (args, permitted = () => true) => changed(args, s => {
      if (typeof args.text !== 'string') throw error('bad_request', 'Queued message text is required');
      if (!permitted()) throw Object.assign(error('remote_access_denied', 'Access was revoked before queue edit'), { status: 403 });
      return s.updateQueued({ targetRequestId: args.targetRequestId, text: args.text, opId: args.opId });
    }),
    acpPromoteQueued: (args, permitted = () => true) => changed(args, s => {
      if (!permitted()) throw Object.assign(error('remote_access_denied', 'Access was revoked before queue promotion'), { status: 403 });
      return latency.measure('steer.injected', () => s.promoteQueued({ targetRequestId: args.targetRequestId, opId: args.opId }));
    }),
    acpClose: async args => {
      if (args.confirm !== true) throw error('confirmation_required', 'Explicit confirmation is required to end this remote Session');
      if (typeof args.dshSessionId !== 'string' || !args.dshSessionId || args.sessionId && args.sessionId !== args.dshSessionId) throw error('binding_mismatch', 'The original DSH Session identity is required');
      const found = await record(args);
      if (found.state?.status !== 'closed' && found.state?.remoteExecution?.taskStatus !== 'closed') {
        // Reconcile native lifecycle before terminating a cold active turn. An
        // unavailable owner fails closed without discarding its recovery locator.
        // A sleeping owner is closed through its helper without being woken: nothing is started to end it.
        const session = found.session?.alive ? found.session : await runtime.resume(args.id, { wake: found.state?.remoteExecution?.sleeping !== true });
        await attachRecorder(session);
      }
      const result = await runtime.close(args.id, { preserveHistory: true });
      // A side conversation ends for good with the main conversation it belongs to.
      await sideChats.endOfSource(args.id);
      await recorder.flush(args.dshSessionId);
      sessionActivity.changed();
      return { ...result, session: runtime.list({ dshSessionId: args.dshSessionId }).find(value => value.id === args.id) };
    },
    acpSteer: (args, permitted) => queue(args, permitted, 'steer'),
    // The app's own conversations a message of this one may refer to (lib/session-reference.js): all but this one and the remote conversations
    // this plugin keeps, those whose id, working directory or title holds what was typed, at most fifty. A failure to list them is a failure.
    sessionReferenceCandidates: async args => {
      if (typeof args.sessionId !== 'string' || !args.sessionId) throw error('session_required', 'DSH sessionId is required');
      const query = typeof args.query === 'string' ? args.query : '';
      let candidates;
      try {
        // The conversation being written in is left out under the plugin's own id for it too: the page knows a remote conversation by that one.
        const open = runtime.list({ dshSessionId: args.sessionId })[0];
        candidates = await sessionReferences.list({ exclude: [...(await bindings.load()).keys(), args.sessionId, ...(open ? [open.id] : [])], targetCwd: await sessionCwd(args.sessionId), query });
      } catch (failure) {
        // Whatever of the app's services failed, the page is told in one code and one sentence; it shows nothing for it.
        if (failure?.code === 'session_reference_list_failed') throw failure;
        throw Object.assign(error('session_reference_list_failed', `The conversations of this app could not be listed: ${String(failure?.message || failure)}. Nothing is shown; try again.`), { details: { reason: 'list_failed' } });
      }
      // The answer says which conversation and what was typed it answers: one that arrives after the person moved on, or changed what they
      // typed, is not that conversation's list, and the page shows it only where it still belongs.
      return { ok: true, sessionId: args.sessionId, query, home, candidates };
    },
    // Looking for a side chat runs nothing on any host. What one would start with comes with the answer, so that
    // its composer can show the permission mode and the model of the first message before there is an Agent to ask.
    sideChatLookup: async args => {
      const { id } = await mainOf(args.dshSessionId, false);
      return { ok: true, sideChat: sideChats.lookup(id), inherited: sideChats.inherited(id) };
    },
    sideChatOpen: async args => {
      const { id } = await mainOf(args.dshSessionId, true);
      return { ok: true, session: stateOf(await sideChats.open({ sourceId: id })) };
    },
    // The panel released its side chat as it left the screen. What was said stays; no Agent is held for it.
    sideChatRelease: async args => {
      const side = await sideChatOf(args);
      if (side) await sideChats.release(side);
      return { ok: true };
    },
    // The tab of the side chat was closed, or the side chat is to end for another reason: it ends, and nothing is kept.
    sideChatEnd: async args => {
      const side = await sideChatOf(args);
      if (side) await sideChats.end(side);
      return { ok: true, sideChat: null };
    },
  };
  async function preparePrompt(args, { steering = false, permitted = () => true } = {}) {
    if (sideChats.isSide(args.id)) {
      // A side conversation takes one text message at a time, and its standing
      // instructions go with its first one (docs/SIDE_CHAT.md, rule 3).
      const { session } = await record(args, { writable: true, live: true });
      if ((args.attachments || []).length) throw error('bad_attachment', 'A side conversation takes a text message');
      return { session, resolved: null, attachments: [], requestId: String(args.requestId || randomUUID()), preamble: sideChats.preamble(session) };
    }
    // A message that refers to other conversations is not steered into a running turn: its text is read as the message is admitted — the moment
    // the app reads it, before its model step — and goes with it only as a message of its own.
    if (args.references !== undefined && !Array.isArray(args.references)) throw error('bad_request', 'references must be a list of conversations');
    if (args.references?.length && steering) throw error('reference_not_steered', 'A message that refers to other conversations cannot be steered into a running turn; queue it as a message of its own');
    const { session, resolved } = await record(args, { writable: true, live: true });
    const input = args.attachments || [];
    if (!Array.isArray(input) || input.length > 16) throw error('bad_attachment', 'At most 16 attachments are accepted');
    // Reject an oversized batch before any remote hashing. Malformed individual
    // sizes still fail closed in referenceAttachment's descriptor validation.
    const fileBytes = input.reduce((sum, item) => sum + (item?.type === 'remote_file' && Number.isSafeInteger(item.size) && item.size >= 0 ? item.size : 0), 0);
    if (fileBytes > BATCH_ATTACHMENT_LIMIT) throw error('attachment_too_large', 'File attachments exceed 256 MiB per message');
    const snapshots = [];
    for (const item of input) snapshots.push(item?.type === 'remote_file'
      ? await files.referenceAttachment({ ...item, sessionId: resolved.sessionId })
      : typeof item?.path === 'string' ? await files.snapshotAttachment({ sessionId: resolved.sessionId, path: item.path }) : item);
    const normalized = normalizeAttachments(snapshots, resolved);
    const attachments = typeof sessionActions==='undefined' ? normalized : await sessionActions.promptAttachments({ session, resolved, args, attachments: normalized, permitted });
    if (steering) prepareSteeringPrompt(session.preparePrompt(args.text, { attachments }).prompt, session.capabilities, session.agent);
    // Read once the message is known to be this conversation's to send, so that a request that is refused reads nothing. A message asked for
    // again under an identity this conversation already admitted is answered from what was admitted first: its conversations are not read
    // again for it.
    const beforehand = args.requestId ? session.requests?.get(String(args.requestId)) : undefined;
    // A remote conversation is named to the page by the plugin's own id for it, which is not its Session's: the open one is refused under either.
    const alsoOpen = [session.id];
    const references = !args.references?.length ? null : beforehand?.kind === 'queue'
      ? { references: await sessionReferences.identify({ open: args.dshSessionId, references: args.references, alsoOpen }) }
      : await sessionReferences.prepare({ open: args.dshSessionId, references: args.references, alsoOpen });
    await attachRecorder(session);
    const requestId = String(args.requestId || randomUUID());
    const fingerprint = session.validateNativeContentInput ? createHash('sha256').update(JSON.stringify({ text: String(args.text || ''), attachments })).digest('hex') : undefined;
    if (fingerprint) session.validateNativeContentInput(requestId, fingerprint);
    const admission = session.nativeAdmissionState?.(requestId)
      ?? (session.nativeContentFor?.({ requestId, generation: session.generation }) !== undefined ? 'admitted' : 'none');
    // A settled admission keeps its tombstone: the owner's own request dedup answers the retry,
    // so neither the content nor a second native mirror is produced for it again.
    const admitted = admission === 'settled' ? null
      : session.nativeContentFor?.({ requestId, generation: session.generation })
      ?? await recorder.prepare(session, String(args.text || ""), { attachments });
    // Persist actual Host-admitted asset references before remote submission.
    // Replay must never reconstruct an image/user message from display summaries.
    if (admission !== 'settled') session.registerNativeContent?.(requestId, admitted, fingerprint);
    return { session, resolved, attachments, requestId, references };
  }
  async function queue(args, permitted = () => true, method = 'queue') {
    if (sideChats.isSide(args.id)) throw error('bad_request', 'A side conversation takes one message at a time');
    const { session, attachments, requestId, references } = await preparePrompt(args, { steering: method === 'steer', permitted });
    // Attachment IO and native admission may await: recheck the binding and policy
    // at submission, just as streaming prompt does after its preparation.
    const current = await record(args, { writable: true, live: true });
    if (current.session !== session) throw error('binding_mismatch', 'ACP binding changed during queue preparation');
    // The same refusal the route gives before a request is read, with the same status.
    if (!permitted()) throw Object.assign(error('remote_access_denied', 'Access was revoked before the request was admitted'), { status: 403 });
    let result;
    const inject = () => session[method](String(args.text || ''), { attachments, requestId, ...(references ? { references } : {}) });
    try { result = ensureResult(await (method === 'steer' ? latency.measure('steer.injected', inject) : inject())); }
    catch (failure) { await flushNativeRecording(session); throw failure; }
    const nativeRecordingError = await flushNativeRecording(session);
    return { ok: true, ...result, ...(nativeRecordingError ? { nativeRecordingError } : {}), session: stateOf(session) };
  }
  async function prompt(args, prepared) {
    const { session, attachments, requestId, references } = prepared || await preparePrompt(args);
    let result;
    const turn = session.prompt(String(args.text || ''), { attachments, requestId, ...(prepared?.preamble ? { preamble: prepared.preamble } : {}), ...(references ? { references } : {}) });
    firstEventOf(session, turn);
    try { result = await turn; }
    catch (failure) { await flushNativeRecording(session); throw failure; }
    const nativeRecordingError = await flushNativeRecording(session);
    return nativeRecordingError ? { ...result, nativeRecordingError } : result;
  }
  // The wait a person watches after sending: until the first event of the turn, or until the turn is refused without one.
  function firstEventOf(session, turn) {
    const done = latency.start('prompt.firstEvent');
    let off = () => {};
    try {
      const head = session.eventSeq;
      off = session.subscribe(event => { if (event.seq > head) { off(); done(); } }, { replay: false });
    } catch { done(); return turn; }
    turn.then(() => { off(); done(); }, () => { off(); done(); });
    return turn;
  }
  async function stream(args, req, res, isPrompt, permitted) {
    // Subscription recovery is a Host capability, but revoked callers must not
    // acquire a new owner while that recovery is being authorized.
    if (!isPrompt && !permitted()) throw Object.assign(error('remote_access_denied', 'Access was revoked before the request was admitted'), { status: 403 });
    // A page left open on a sleeping conversation is answered by a standby: nothing is woken for it (lib/stream-liveness.js).
    const asleep = !isPrompt && runtime.store.get(args.id)?.remoteExecution?.sleeping === true;
    const prepared = isPrompt ? await preparePrompt(args, { permitted }) : asleep ? await ensureRunning(args, { wake: false, standby: true }) : await ensureRunning(args);
    const { session } = prepared;
    if (!session || prepared.state?.status === 'closed' || prepared.state?.remoteExecution?.taskStatus === 'closed') throw error('acp_not_running', 'Resume the ACP Session first');
    if (!permitted()) throw Object.assign(error('remote_access_denied', 'Access was revoked before the request was admitted'), { status: 403 });
    return streamAcpSubscription({ session, req, res, cursor: args.cursor, permitted, activeStreams,
      isDisposed: () => disposed, prompt: isPrompt ? () => prompt(args, prepared) : undefined,
      // Woken by a message from any page: this stream ends and the page attaches again, to the owner that woke.
      standby: !isPrompt && session.remoteExecution?.sleeping === true ? { awake: () => runtime.get(args.id)?.remoteExecution?.sleeping !== true } : undefined });
  }
  ctx.on('workspace/session-activity', async ({ sessionId }, next) => {
    const others = await next(); const active = runtime.findActive(sessionId); const state = active?.state();
    return state && (state.status === 'starting' || state.busy || state.pendingTurns > 0 || state.pendingPermissions?.length || state.pendingElicitations?.length)
      ? [{ kind: 'remote-acp', items: [{ id: state.id, label: state.agent }] }, ...others] : others;
  });
  function stopRemoteSession(sessionId) {
    if (stoppingSessions.has(sessionId)) return stoppingSessions.get(sessionId);
    const task = (async () => {
      let active = runtime.findActive(sessionId);
      const record = active || runtime.list({ dshSessionId: sessionId }).find(row => !row.side && row.dshSessionId === sessionId);
      try {
        // Reconnect only to stop an already-running durable task; never wake a sleeping owner.
        const owner = record?.remoteExecution;
        if (!active && owner && !owner.sleeping && owner.taskStatus !== 'closed' &&
            (owner.busy || owner.pendingTurns > 0 || ['starting', 'prompting'].includes(owner.taskStatus) || record.pendingPermissions?.length || record.pendingElicitations?.length)) {
          active = await runtime.resume(record.id, { wake: false });
        }
        if (active) { try { await active.cancel(); } finally { await runtime.shutdownSession(active.id, { reason: 'session stopped' }); } }
      } finally {
        const held = recorderAttachments.get(sessionId);
        if (held) { recorderAttachments.delete(sessionId); await held.detach(); }
        if (record) await sideChats.endOfSource(record.id);
      }
    })().finally(() => stoppingSessions.delete(sessionId));
    stoppingSessions.set(sessionId, task); return task;
  }
  // A root-owned copy may outlive this plugin. Its own stop listener waits for the
  // currently installed Host (if any) to drain its recorder before releasing the writer.
  ctx.on('remote-ssh/before-copy-release', stopRemoteSession);
  ctx.on('workspace/session-archived', ({ sessionId }) => {
    // Archiving a main conversation ends its side conversation for good as well.
    const main = runtime.findActive(sessionId)?.id || runtime.list({ dshSessionId: sessionId })[0]?.id;
    if (main) sideChats.endOfSource(main).catch(e => ctx.logger.warn('Side conversation archive cleanup failed: %s', e.message));
    const active = runtime.findActive(sessionId);
    const coldHost = active ? null : runtime.list({ dshSessionId: sessionId }).find(value => value.runtimeMode === 'host' && value.status !== 'closed');
    if (!active && !coldHost) return;
    const task = (async () => {
      if (active?.runtimeMode === 'host' || coldHost) {
        const id = active?.id || coldHost.id;
        // Host Runtime Sessions release their remote Runtime on archive. A cold
        // record is connected only to send session/close, then marked closed.
        if (!active) {
          try { await runtime.resume(id); } catch (e) { ctx.logger.warn('Host Runtime archive resume failed: %s', e.message); }
        }
        await runtime.close(id, { preserveHistory: true });
        return;
      }
      await runtime.shutdownSession(active.id, { reason: 'archived' });
    })().catch(e => ctx.logger.warn('ACP archive cleanup failed: %s', e.message));
    lifecycle.add(task); task.finally(() => lifecycle.delete(task));
  });
  async function dispose() {
    const disposeStarted = performance.now();
    if (disposed) return; disposed = true;
    // No sweep begins after this moment, and one still letting go of a facade finishes before the runtime is shut down.
    await idleLru.dispose();
    await ownerGovernor.stop();
    nativeTurnGuard.dispose();
    // First, while every Session is still retained: a remote turn left open would be continued by the application with its native Agent.
    recorder.closeOpenTurns();
    lifetime.abort(); preflights.clear();
    kerberos.dispose();
    try { sleepInhibitor?.dispose(); } catch {}
    sessionActivity.dispose();
    for (const close of [...activeStreams]) close();
    // A port forward is a process of this plugin; it does not outlive it. The launcher is withdrawn with it.
    try { await forwards.shutdown(); } catch {}
    try { await terminal.uninstall(); } catch {}
    remoteRegistrations?.dispose(); remoteRegistrations = null;
    await remoteSubagents.dispose();
    ssh.shutdown();
    await mux.shutdown(); scheduler.shutdown();
    imageCache.clear();
    try {
      await runtime.detachTransports?.();
      await Promise.allSettled([...selections.values()]);
      let mark = performance.now();
      await sessionActions.stop(); timings.stopActionsMs = Math.round(performance.now() - mark);
      mark = performance.now(); await runtime.shutdown(); timings.shutdownRuntimeMs = Math.round(performance.now() - mark);
      // Derived state frames coalesced until now are written before the Host lets go of its store.
      mark = performance.now(); await runtime.store.flush?.(); timings.flushStoreMs = Math.round(performance.now() - mark);
      // What was attached in advance is let go with the other links; what was still queued is not begun.
      await preAttach.stop();
      mark = performance.now(); await recorder.flush(); timings.flushRecorderMs = Math.round(performance.now() - mark);
    }
    finally {
      try { await recorder.dispose(); }
      finally {
        await sessionActions.dispose(); await Promise.allSettled([...lifecycle, ...preparations.values()]);
        try { await writeWakeLine.flush(); } catch {}
        timings.disposeMs = Math.round(performance.now() - disposeStarted);
        ctx.logger.info('Remote Host disposed: %s', JSON.stringify({ ...timings, ssh: scheduler.metrics(), idleLru: idleLru.metrics(), imageCache: imageCache.metrics(), metadata: runtime.store.metrics }));
      }
    }
  }
  const sessionActionEvents = createSessionActionEventStream({ sessionActions, activeStreams, isDisposed: () => disposed });
  const acpControlEvents = createAcpControlEventStream({
    resolve: async args => {
      if (typeof args?.sessionId !== 'string' || !args.sessionId) throw error('session_required', 'DSH sessionId is required');
      const resolved = await sessionBackend(args.sessionId, { capture: false });
      const agent = controlAgentFor(resolved, args.agent);
      if (ACP_AGENTS[agent].acpVersion !== 2) throw error('acp_v2_required', ACP_AGENTS[agent].label + ' uses ACP v1 and does not support live control updates');
      const active = typeof runtime.findActive === 'function' ? runtime.findActive(args.sessionId) : null;
      return { sessionId: resolved.binding?.id || active?.sessionId || '', options: controlOptionsFor(resolved, agent, args.runtimeProfileId),
        activeSession: active && active.agent === agent && active.alive !== false ? active : null };
    },
    watch: (args, write) => {
      const active = args.activeSession;
      const status = args.topics.includes('status'), sessions = args.topics.includes('sessions');
      const live = active && typeof active.watchControl === 'function' ? active : null;
      if (status && live) {
        return Promise.all([watchActiveSessionControl(live, write, args.signal),
          ...(sessions ? [runtime.watchControl({ ...args, topics: ['sessions'] }, write)] : [])]).then(() => undefined);
      }
      if (typeof runtime.watchControl !== 'function') return Promise.reject(error('control_watch_unsupported', 'This runtime does not support live Agent metadata'));
      return runtime.watchControl(args, write);
    },
    activeStreams, isDisposed: () => disposed
  });
  const sessionActivityEvents = createSessionActivityEventStream({ activity: sessionActivity, activeStreams, isDisposed: () => disposed });
  // The conversations used most recently are attached in the background once the Host is ready (pre-attach.js), so
  // that opening one of them is a local round trip instead of a new link to its host. Only a conversation whose
  // owner was started is considered: attaching never starts an Agent. One that was archived, closed, replaced as its
  // Session's conversation, or whose owner is known to be gone is left as it is, and nothing is told to the page.
  const preAttach = createPreAttach({
    signal: lifetime.signal,
    // Attaching in advance is background work: it queues behind a resume the person asked for.
    acquire: where => scheduler.acquire(configuration.profile(where.host), 'attach', { priority: 'background', signal: lifetime.signal }),
    // Most recently used first. Which of them can be attached is not all known here — a Session may have been
    // archived since — so the list is not cut here: those passed over do not use up the limit.
    candidates: () => runtime.store.list().filter(record => !record.side && record.dshSessionId && record.remoteExecution?.epoch
      && record.status !== 'error' && !record.closedAt && !['closed', 'error'].includes(record.remoteExecution.taskStatus)
      && !record.remoteExecution.persistenceError && record.remoteExecution.outcome !== 'unknown' && record.remoteExecution.sleeping !== true)
      .sort((a, b) => b.updatedAt - a.updatedAt),
    place: async record => {
      const resolved = await sessionBackend(record.dshSessionId, { capture: false });
      return resolved.remote && !resolved.archived && resolved.binding?.id === record.id ? { host: resolved.workspace.profileId } : null;
    },
    attach: record => ensureRunning({ id: record.id, dshSessionId: record.dshSessionId }, { wake: false }),
    warn: (record, error) => ctx.logger.warn('Recent conversation not attached in advance (%s): %s', record?.id || 'list', error.message),
  });
  timings.totalMs = Math.round(performance.now() - startedAt);
  ctx.logger.info('Remote Host initialized: %s', JSON.stringify({ ...timings, ssh: scheduler.metrics(), idleLru: idleLru.metrics(), imageCache: imageCache.metrics(), metadata: runtime.store.metrics }));
  return { api, files, search, git, forwards, terminal, scheduler, mux, idleLru, ownerGovernor, imageCache, latency, stream, sessionActionEvents, sessionActivityEvents, acpControlEvents, preAttach, refreshSessionActivity: () => sessionActivity.changed(), messageImages, outputImages, toolImages, prompt, runtime, configuration, sessionBackend, sessionStatus: id => sessionBackend(id, { capture: false }), approvedFork: sessionActions.approvedFork, dispose, stateDir, remoteSubagents, get performanceTimings() { return { ...timings }; } };
}

export async function apply(ctx, config, replacements = {}) {
  // `replacements` is what createHost takes to stand in for what it starts — for a test that uses the real routes.
  const host = await createHost(ctx, config, replacements);
  // An image read for display is timed (lib/latency-metrics.js): one served from the Host's cache is told apart from one read from the host.
  // The timer is composed here, where the routes are: createHost's locals are not in this function's scope.
  const timedImageRead = createTimedImageRead(host.latency, host.imageCache);
  function authorize(req, method, args) {
    const admission = ctx.connection.admit(req);
    if ('rejection' in admission) throw Object.assign(error(admission.rejection === 401 ? 'unauthenticated' : 'request_forbidden', 'DSH request admission failed'), { status: admission.rejection });
    // New actions have no guest grants. Use the official policy engine; never infer roles from HTTP headers.
    const action = 'remoteSsh/' + method; const principal = admission.peer.principal;
    const global = ctx.remoteAccess.decide({ principal, action, resources: [{ kind: 'global' }], args });
    if (global.kind !== 'allow') throw Object.assign(error('remote_access_denied', 'This plugin action is not granted to this Peer'), { status: 403 });
    // A side conversation has no DSH Session of its own: the right to see it is the right to see the main conversation it belongs to.
    const sid = method === 'messageAttachments' ? args.dshSessionId : args.sessionId || args.dshSessionId || (args.id && method.startsWith('acp') ? host.runtime.get(args.id)?.dshSessionId || host.runtime.store.get(args.id)?.dshSessionId || host.runtime.store.get(args.id)?.side?.sourceDshSessionId : undefined);
    const permitted = (frameSessionId = sid) => {
      const resources = frameSessionId ? [{ kind: 'session', id: frameSessionId }] : [{ kind: 'global' }];
      return ctx.remoteAccess.decide({ principal, action, resources: [{ kind: 'global' }], args }).kind === 'allow'
        && ctx.remoteAccess.decide({ principal, action, resources, args }).kind === 'allow';
    };
    if (!permitted()) throw Object.assign(error('remote_access_denied', 'Session access is not granted to this Peer'), { status: 403 });
    return permitted;
  }
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: HTTP_BASE + '/api', handler: async (req, res) => {
    try {
      if (req.method !== 'POST') throw Object.assign(error('method_not_allowed', 'POST required'), { status: 405 });
      if (req.headers['x-requested-with'] !== 'XMLHttpRequest') throw Object.assign(error('csrf', 'X-Requested-With: XMLHttpRequest is required'), { status: 403 });
      const pathname = new URL(req.url, 'http://dsh.invalid').pathname;
      if (!pathname.startsWith(API_PREFIX)) throw Object.assign(error('api_not_found', 'Unknown remote SSH API'), { status: 404 });
      const method = pathname.slice(API_PREFIX.length);
      authorize(req, method, {}); // Reject unauthenticated/non-owner callers before reading their body.
      const args = await jsonBody(req);
      if (method === 'sessionActivityEvents' && Object.keys(args).length) throw error('invalid_activity_request', 'Session activity stream requires an empty request');
      const permitted = authorize(req, method, args);
      if (method === 'sessionActivityEvents') { host.sessionActivityEvents(req, res, permitted); return; }
      if (method === 'sessionActionEvents') { host.sessionActionEvents(req, res, permitted); return; }
      if (method === 'acpControlEvents') { await host.acpControlEvents(req, res, permitted, args); return; }
      if (method === 'acpPrompt' || method === 'acpAttach') { await host.stream(args, req, res, method === 'acpPrompt', permitted); return; }
      if (!Object.hasOwn(host.api, method)) throw Object.assign(error('api_not_found', 'Unknown remote SSH API'), { status: 404 });
      const result = await host.api[method](args, permitted);
      host.refreshSessionActivity();
      if (method === 'messageAttachments' && !permitted()) throw Object.assign(error('remote_access_denied', 'Session access was revoked'), { status: 403 });
      json(res, 200, ensureResult(result));
    } catch (e) { if (!res.headersSent) json(res, e.status || 400, failure(e)); else res.end(); }
  } }), 'remote-ssh: modern API');
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: HTTP_BASE + '/message-image',
    handler: messageImageHandler({ authorize, images: { read: (args, signal) => timedImageRead(host.messageImages, args, signal) } }) }), 'remote-ssh: message images');
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: HTTP_BASE + '/output-image',
    handler: outputImageHandler({ authorize, images: { read: (args, signal) => timedImageRead(host.outputImages, args, signal) } }) }), 'remote-ssh: assistant output images');
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: HTTP_BASE + '/tool-image',
    handler: toolImageHandler({ authorize, images: { read: (args, signal) => timedImageRead(host.toolImages, args, signal) } }) }), 'remote-ssh: images an agent read');
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: HTTP_BASE + '/session-attachment-upload', handler: async (req, res) => {
    try {
      if (req.method !== 'POST') throw Object.assign(error('method_not_allowed', 'POST required'), { status: 405 });
      const url = new URL(req.url, 'http://dsh.invalid');
      const args = { sessionId: url.searchParams.get('sessionId'), uploadId: url.searchParams.get('uploadId'), name: url.searchParams.get('name') };
      const permitted = authorize(req, 'sessionUpload', args);
      const assertPermitted = () => {
        if (req.aborted || res.destroyed) throw error('upload_cancelled', 'Attachment upload was cancelled');
        if (!permitted()) throw Object.assign(error('remote_access_denied', 'Session upload access was revoked'), { status: 403 });
      };
      const bytes = await body(req, TRANSFER_LIMIT);
      assertPermitted();
      const result = await host.files.uploadAttachment(args, bytes, { beforeWrite: assertPermitted });
      assertPermitted();
      json(res, 200, ensureResult(result));
    } catch (e) { if (!res.headersSent) json(res, e.status || (/file_conflict|file_exists/.test(e.code) ? 409 : 400), failure(e)); }
  } }), 'remote-ssh: chat attachment upload');
  for (const upload of [false, true]) ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: HTTP_BASE + '/session-' + (upload ? 'upload' : 'download'), handler: async (req, res) => {
    // A page that goes away while a file moves ends the transfer: ssh is stopped, and nothing half done is kept.
    const transfer = new AbortController(); res.on('close', () => transfer.abort()); res.on('error', () => transfer.abort());
    try {
      if (req.method !== (upload ? 'POST' : 'GET')) throw Object.assign(error('method_not_allowed', 'Unsupported transfer method'), { status: 405 });
      const url = new URL(req.url, 'http://dsh.invalid');
      const args = { sessionId: url.searchParams.get('sessionId'), path: url.searchParams.get('path'), overwrite: url.searchParams.get('overwrite') === 'true', expectedVersion: url.searchParams.get('expectedVersion') || undefined, inline: url.searchParams.get('inline') === '1', size: /^\d{1,15}$/.test(url.searchParams.get('size') || '') ? Number(url.searchParams.get('size')) : NaN };
      authorize(req, upload ? 'sessionUpload' : 'sessionDownload', args);
      if (upload) { json(res, 200, ensureResult(await host.files.upload(args, req, { signal: transfer.signal }))); return; }
      // The body a page reads itself ends with a receipt of the Host's check; a link or an image gets the file and nothing else.
      const receipted = url.searchParams.get('receipt') === '1'; let size = 0, sent = 0;
      try {
        for await (const part of host.files.download(args, { signal: transfer.signal, receipt: receipted })) {
          if (!Buffer.isBuffer(part)) {
            if (part.version) { if (receipted) res.write(receipt({ ok: true, version: part.version })); continue; }
            size = part.size;
            res.writeHead(200, { 'content-type': part.mime, 'content-length': size + (receipted ? TRANSFER_RECEIPT_BYTES : 0), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'content-disposition': (part.inline ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(part.name) });
          } else { sent += part.length; if (!res.write(part)) await once(res, 'drain', { signal: transfer.signal }); }
        }
        res.end();
      } catch (e) {
        // Not the whole file: the response is cut, so that nothing takes what came for it. All of it, but not the file: the reason follows, where the page reads it.
        if (!res.headersSent) throw e;
        if (!receipted || sent < size) res.destroy(); else res.end(receipt({ ok: false, code: e.code, error: e.message }));
      }
    } catch (e) { if (!res.headersSent) json(res, e.status || (/file_conflict|file_exists/.test(e.code) ? 409 : 400), failure(e)); else res.end(); }
  } }), 'remote-ssh: session transfer');
  ctx.tools.register(defineTool({
    name: 'remote_session_status',
    description: 'Read this executing Session’s Host-resolved backend, workspace and active remote binding. Does not enumerate other Sessions, change configuration, create bindings, or connect to SSH.',
    parameters: {},
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute: async (_args, execution) => host.sessionStatus(execution.agent.session.id)
  }));
  ctx.effect(() => () => host.dispose(), 'remote-ssh: shutdown');
  // The Host is ready once everything it registers is; the conversations used most recently are attached after
  // that and never before, so that none of it is waited for while the app loads.
  ctx.effect(() => {
    const timer = setImmediate(() => { void host.preAttach.start(); host.ownerGovernor.start(); });
    return () => clearImmediate(timer);
  }, 'remote-ssh: attach recent conversations');
}
