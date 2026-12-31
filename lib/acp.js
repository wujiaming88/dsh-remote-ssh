/** Remote-only ACP session orchestration and Host API. */
import { spawn as nodeSpawn } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { RequestError } from "@agentclientprotocol/sdk";

// Bound recovery projections independently from the full, never-truncated input.
const MAX_QUEUED_MESSAGES = 32;
// One 50 MiB image is about 66.7M characters once base64-encoded; keep room for it and the message around it.
const MAX_QUEUED_BYTES = 96 * 1024 * 1024;
const MAX_QUEUE_REQUESTS = 512;
const QUEUE_PREVIEW_TEXT = 4096;
// A block is measured serialized: 50 MiB of image bytes become about 66.7M base64 characters, plus JSON framing.
const MAX_ATTACHMENT_BLOCK_CHARS = 80 * 1024 * 1024;
// How much of a subscriber's backlog is read from the journal at once, and how much of that page is
// handed over before the Host gets a turn again (lib/acp.js subscribe).
const REPLAY_PAGE_EVENTS = 1000;
const REPLAY_SLICE_EVENTS = 64;
// What a subscriber is handed as the second argument for every event of the backlog.
const BACKLOG = Object.freeze({ historical: true });
// Work the Agent reports for the Session itself while no turn of the person's is in flight is a turn the Agent
// began: what the model says, thinks, calls or plans, or the Agent's own report that the foreground work of the
// Session is running or blocked on a person (ACP `state_update`). A result for a call, a notice, a reading of
// usage, a change of configuration and the output of a terminal are not work begun — ACP lets a background task
// go on reporting while the Session is idle — and a child Agent's records belong to the call they hang under.
const AGENT_TURN_OPENERS = new Set(["thought", "text", "tool_call", "plan"]);
const RUNNING_STATES = new Set(["running", "working", "requires_action", "requires-action"]);
// How the Agent itself said the work of its own ended: with the reason it gave, with `error` when it gave only
// the failure, and with `idle_unreported` when it gave neither. None of these is a completion unless the Agent's
// own reason says so.
function reportedIdleEnd(state) {
  const reason = typeof state.stopReason === "string" && state.stopReason ? state.stopReason : null;
  const failed = state.error !== undefined && state.error !== null;
  return { stopReason: reason || (failed ? "error" : "idle_unreported"), failed };
}
const retainedRequests = requests => [...requests.filter(r => r.kind === "queue" || r.kind === "steer"), ...requests.filter(r => r.kind !== "queue" && r.kind !== "steer").slice(-1000)];
// What makes a queued request the same as one asked for before: the prompt, its attachments, and — for a message that refers to other conversations — which
// conversations it refers to. Not the text read from them: it is read anew for each request, and what was admitted first is what stands.
const queueFingerprint = (prepared, references) => createHash("sha256").update(JSON.stringify({ prompt: prepared.prompt, attachments: prepared.attachments,
  ...(references ? { references: references.references.map(item => item.sessionId) } : {}) })).digest("hex");
import { AcpError, ACP_AGENTS, MAX_EVENTS, MAX_TOOL_TEXT, DEFAULT_START_TIMEOUT_MS, asObject, truncate, normalizeAgent, normalizePermission, newSessionId, deferred, withTimeout, readCursor } from "./acp-core.js";
import { summarizeRaw, summarizeContentBlock, mapSessionUpdate, mapPermissionRequest } from "./acp-events.js";
import { PermissionBroker, pickAutoPermissionOption, selectedOutcome, cancelledOutcome, elicitationSchemaSupport, validateElicitationContent, journalElicitationContent } from "./acp-requests.js";
import { normalizeSessionConfig, mergeConfigOptions, flattenSelectOptions, findConfigOption, PERMISSION_MODES, resolvePermissionMode, resolveAdvertisedModel, emptyConfig, initialConfigOptions } from "./acp-config.js";
import { AcpStore, ACP_EVENT_VERSION } from "./acp-store.js";
import { createForkActions } from "./acp-forks.js";
import { createSideChats } from "./side-chats.js";
import { prepareSteeringPrompt } from "./acp-steering.js";
import { REMOTE_ACP_RUNTIME_DIR, buildRemoteAcpLaunchSpec, remoteAcpPreparationPlan, probeRemoteAcp, prepareRemoteAcp, requestRemoteAcp, connectAcp, normalizeCapabilities, supportsSessionAction } from "./acp-transport.js";
import { watchAgentControl, normalizeAuth, normalizeLegacyAuth, normalizeQuota } from "./acp-watch.js";
import { createTurnLedger } from "./turn-ledger.js";
import { hostToolDecision, isHostToolExposed } from "./host-tool-policy.js";

export { AcpError, ACP_AGENTS, ACP_CLIENT_CAPABILITIES, ACP_SSH_HOST_KEY_POLICY, newSessionId } from "./acp-core.js";
export { summarizeRaw, summarizeContentBlock, parseTaskNotification, mapToolCall, mapAvailableCommands, mapSessionUpdate, mapPermissionRequest } from "./acp-events.js";
export { PermissionBroker, pickAutoPermissionOption, elicitationSchemaSupport, validateElicitationContent, journalElicitationContent } from "./acp-requests.js";
export { normalizeSessionConfig, mergeConfigOptions, resolvePermissionMode, resolveAdvertisedModel } from "./acp-config.js";
export { AcpStore, ACP_STORE_SCHEMA, ACP_STORE_VERSION, ACP_RECORD_VERSION, ACP_EVENT_VERSION } from "./acp-store.js";

// An agent often answers a failed call with no more than "Internal error". What
// it says about the failure is in the error's `data`, so both are kept.
export function agentErrorText(err) {
  const message = String(err && err.message ? err.message : err);
  const text = agentDetail(err);
  return text && text !== message ? message + " · " + text : message;
}
/**
 * What an Agent said of a failure besides its message: in `data` itself, in
 * `data.message`, or, as Hermes does, in `data.details`.
 */
function agentDetail(err) {
  const detail = err && err.data;
  if (typeof detail === "string") return detail;
  const part = detail && typeof detail === "object" ? [detail.message, detail.details].find(value => typeof value === "string" && value) : null;
  return part || "";
}

/**
 * What an Agent said of a failure besides its message, or null when it said
 * nothing more. Hermes answers "Internal error" and keeps its reason in
 * `data.details`; other Agents keep it in `data.message` or in `data` itself.
 */
export function agentFailureReason(err) {
  const message = String(err && err.message || err);
  const text = agentDetail(err);
  return text && text !== message && !message.includes(text) ? text : null;
}

/** Parent tool-call ids the page names but does not open: its window starts after them. */
export function missingParentToolCallIds(events) {
  const present = new Set();
  for (const event of events || []) if (event && event.toolCallId != null) present.add(String(event.toolCallId));
  const missing = new Set();
  for (const event of events || []) {
    const parent = event && event.parentToolCallId;
    if (parent != null && parent !== "" && !present.has(String(parent))) missing.add(String(parent));
  }
  return missing;
}

const parentContextKey = (id, generation, parent) => JSON.stringify([String(id), generation, parent]);

/**
 * The original tool-call events (opening call and its updates) for parents named by a history
 * page but outside it. They are context for the projection only: the page cursor, oldestSeq and
 * hasEarlier keep describing the page, and a parent that does not exist in the journal adds
 * nothing. The client then sees the same parent it would have seen had it loaded that page.
 * A found parent may be kept in the optional cache; a hit is only trusted for a page no newer
 * than the scanned range, and filtered to that page's beforeSeq.
 */
export async function readParentContextEvents(store, id, page, cache) {
  const missing = missingParentToolCallIds(page?.events);
  const beforeSeq = page?.oldestSeq;
  if (!missing.size || !Number.isSafeInteger(beforeSeq) || beforeSeq < 1) return [];
  const generation = page?.cursor?.generation || "";
  const context = [];
  const unresolved = new Set();
  for (const parent of missing) {
    const cached = cache?.get(parentContextKey(id, generation, parent));
    if (cached && cached.throughSeq >= beforeSeq) context.push(...cached.events.filter(event => event.seq < beforeSeq));
    else unresolved.add(parent);
  }
  if (!unresolved.size || typeof store?.streamEvents !== "function") return context.sort((a, b) => a.seq - b.seq);
  const found = new Map();
  for await (const event of store.streamEvents(String(id), { beforeSeq })) {
    if (generation && event.generation && event.generation !== generation) continue;
    if (event.toolCallId == null) continue;
    const parent = String(event.toolCallId);
    if (!unresolved.has(parent)) continue;
    context.push(event);
    if (cache) (found.get(parent) || found.set(parent, []).get(parent)).push(event);
  }
  if (cache) for (const [parent, events] of found) cache.set(parentContextKey(id, generation, parent), { events, throughSeq: beforeSeq });
  return context.sort((a, b) => a.seq - b.seq);
}

export { REMOTE_ACP_RUNTIME_DIR, REMOTE_ACP_PACKAGES, buildRemoteAcpLaunchSpec, remoteAcpPreparationPlan, probeRemoteAcp, prepareRemoteAcp } from "./acp-transport.js";

/** The prompt sent after a Host reconnect, never the original user message. */
export const HOST_RUNTIME_CONTINUE_PROMPT = "The local DSH Host reconnected and the previous turn was interrupted. Continue the unfinished work from where it stopped. Do not repeat actions or side effects that already completed. Use the current Host tools and permission mode. If anything is uncertain, ask the user instead of guessing.";

/**
 * Describe an unfinished Host Runtime turn from its journal. A turn with an
 * unresolved tool call, approval or elicitation may have had unknown side
 * effects, so it is never continued automatically.
 */
export function interruptedTurnInfo(events, activeTurn) {
  const info = { id: activeTurn?.id || null, requestId: activeTurn?.requestId || null, submitted: activeTurn?.submitted !== false, unsafe: false, reason: "host_interrupted", unresolvedTools: 0, pendingApprovals: 0, pendingElicitations: 0 };
  if (!activeTurn?.id) { info.unsafe = true; return info; }
  let inTurn = false, sawStart = false;
  const tools = new Map(), approvals = new Set(), elicitations = new Set();
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.type === "turn_start" && event.turnId === activeTurn.id) { inTurn = true; sawStart = true; continue; }
    if (!inTurn) continue;
    if (event?.type === "stop" && event.turnId === activeTurn.id) { inTurn = false; continue; }
    if (event?.type === "tool_call" && event.toolCallId) tools.set(String(event.toolCallId), String(event.status || "pending"));
    else if (event?.type === "tool_call_update" && event.toolCallId && tools.has(String(event.toolCallId))) tools.set(String(event.toolCallId), String(event.status || "pending"));
    else if (event?.type === "permission" && event.requestId) approvals.add(String(event.requestId));
    else if (event?.type === "permission_resolved" && event.requestId) approvals.delete(String(event.requestId));
    else if (event?.type === "permission_cancelled") approvals.clear();
    else if (event?.type === "elicitation" && event.requestId) elicitations.add(String(event.requestId));
    else if (event?.type === "elicitation_resolved" && event.requestId) elicitations.delete(String(event.requestId));
    else if (event?.type === "steering_result" && event.outcome === "unknown") info.unsafe = true;
  }
  if (!sawStart) info.unsafe = true;
  info.unresolvedTools = [...tools.values()].filter(status => !["completed", "failed"].includes(status)).length;
  info.pendingApprovals = approvals.size; info.pendingElicitations = elicitations.size;
  if (info.unresolvedTools || info.pendingApprovals || info.pendingElicitations || info.submitted === false) info.unsafe = true;
  return info;
}

export class AcpSession {
  constructor(opts) {
    const o = opts || {};
    this.opts = o;
    this.agent = normalizeAgent(o.agent || "claude");
    this.def = ACP_AGENTS[this.agent] || null;
    this.protocol = o.protocol === 1 || o.protocol === "v1" ? 1 : (o.protocol === 2 || o.protocol === "v2" ? 2 : null);
    this.id = String(o.id || newSessionId());
    this.profile = asObject(o.profile) || {};
    this.runtimeMode = o.runtimeMode === "host" ? "host" : "remote";
    this.hostMcp = o.hostMcp || null;
    this.hostInstruction = String(o.hostInstruction || "");
    this.autoContinue = o.autoContinue === true;
    this.interruptedTurn = o.interruptedTurn || null;
    this.restoredInterruption = o.interruptedTurn || null;
    this.cwd = String(o.cwd || "");
    this.remotePath = String(o.remotePath || "~");
    this.configuredRemotePath = String(o.configuredRemotePath || o.remotePath || "~");
    this.remoteRuntimeDir = String(o.remoteRuntimeDir || REMOTE_ACP_RUNTIME_DIR);
    this.agentPath = String(o.agentPath || "");
    this.requestedPermission = normalizePermission(o.permission);
    this.requestedReasoningEffort = String(o.reasoningEffort || "");
    this.requestedSystemPrompt = String(o.systemPrompt || "");
    this.requestedSystemPromptMode = o.systemPromptMode === "override" ? "override" : "append";
    this.requestedAdditionalDirectories = Array.isArray(o.additionalDirectories) ? [...o.additionalDirectories] : [];
    this.requestedMcpServers = Array.isArray(o.mcpServers) ? structuredClone(o.mcpServers) : [];
    this.permissionMode = "default";
    this.permissionStatus = { requested: this.requestedPermission, supported: false, applied: false };
    this.workspaceId = String(o.workspaceId || "");
    this.spawn = o.spawn || nodeSpawn;
    this.connectImpl = o.connectImpl || null;
    // How the rest of a backlog that takes more than one page waits for its next turn.
    this.scheduleReplay = o.scheduleReplay || (callback => setImmediate(callback));
    // An agent may declare how long its start takes; the others keep the default.
    this.startTimeoutMs = Number(o.startTimeoutMs) > 0 ? Number(o.startTimeoutMs) : (this.def?.startTimeoutMs || DEFAULT_START_TIMEOUT_MS);
    this.promptTimeoutMs = Number(o.promptTimeoutMs) > 0 ? Number(o.promptTimeoutMs) : 0;
    this.permissionTimeoutMs = Number(o.permissionTimeoutMs) > 0 ? Number(o.permissionTimeoutMs) : 0;
    this.maxEvents = Number(o.maxEvents) > 0 ? Number(o.maxEvents) : MAX_EVENTS;
    this.createdAt = Number(o.createdAt) || Date.now();
    this.startedAt = 0;
    this.sessionId = String(o.sessionId || "");
    this.resumeSessionId = String(o.resumeSessionId || "");
    // DSH 会话绑定：一个 DSH conversation 最多一个 active ACP 会话。
    this.dshSessionId = String(o.dshSessionId || "");
    this.reused = false;
    this.replacedId = "";
    this.status = "idle";
    this.lastError = null;
    this.lastErrorCode = null;
    this.lastErrorReason = null;
    this.lastStderr = "";
    this.fatalLogged = false;
    this.config = o.config || emptyConfig(this.sessionId);
    this.agentState = null;
    this.agentStateStopReason = null;
    this.agentStateBackground = null;
    this.capabilities = null;
    this.initialize = null;
    this.adapter = null;
    this.controller = null;
    this.events = (o.history && o.history.events) || [];
    this.eventSeq = Number(o.history && o.history.lastSeq) || Number(o.eventSeq) || 0;
    // Message and tool-call ids this Host's journal already holds (the retained history, and what a
    // waking Host passes from its own journal): an update naming one of them is history replayed.
    const replayed = [...((o.history && o.history.events) || []), ...(o.replayedIds?.toolCalls || []).map(toolCallId => ({ toolCallId })), ...(o.replayedIds?.messages || []).map(messageId => ({ messageId }))];
    this.replayedToolCalls = new Set(replayed.filter(event => event?.toolCallId).map(event => String(event.toolCallId)));
    this.replayedMessages = new Set(replayed.filter(event => event?.messageId).map(event => String(event.messageId)));
    if (this.def?.messageIdsPerTurn) this.replayedMessages.clear();
    // False until this owner submits its first turn of the person's; see _replayedUpdate.
    this.promptedSinceStart = false;
    // Tool calls the agent announced in this owner, most recent last.
    this.announcedToolCalls = new Set();
    this.generation = (o.history && o.history.generation) || o.generation || randomUUID();
    this.commands = o.commands || [];
    this.persistenceError = null;
    this.turnQueue = [];
    this.activeTurn = null;
    // The turn the Agent began while no turn of the person's was in flight (`_openAgentTurn`). It is kept apart
    // from `activeTurn`: nothing of the person's — steering, promotion, draining — reads it.
    this.agentTurn = null;
    this.turnSeq = 0;
    this.queuedPromotion = null;
    this.nativeQueueChain = Promise.resolve();
    this.runningTools = new Set();
    this.cancelling = false;
    // Set only by cancel() when the Agent's answer to it is unknown; false means known not to be.
    this.steeringUncertain = false;
    this.modeChanging = false;
    this.configChanging = 0;
    this.forking = false;
    this.title = o.title ?? null;
    this.titleStatus = o.titleStatus || { outcome: "unchanged" };
    this.titleBlocked = !!o.titleStatus?.timeout;
    this.titlePending = 0;
    this.titleQueue = Promise.resolve();
    this.forkOrigin = o.forkOrigin || null;
    this.forkOperation = o.forkOperation || null;
    // A side conversation belongs to a main conversation (docs/SIDE_CHAT.md); null for every other Session.
    this.side = o.side || null;
    this.requests = new Map(retainedRequests(o.requests || []).map(r => [r.requestId, r]));
    this.subscribers = new Set();
    this.turnLifecycleSubscribers = new Set();
    this.controlListeners = new Set();
    this.authStatus = null;
    this.quotaStatus = null;
    this.pendingElicitations = new Map();
    this.pendingTurns = 0;
    this.closed = false;
    this.broker = new PermissionBroker({
      timeoutMs: this.permissionTimeoutMs
    });
  }

  get alive() {
    return this.status === "starting" || this.status === "ready" || this.status === "prompting";
  }

  get busy() {
    return this.pendingTurns > 0 || this.agentTurn !== null;
  }

  // The Agent reported work and no turn of the person's is in flight: nothing is being sent, none is waiting to
  // be sent and nothing is being stopped. The record says the Agent began the turn; no message is recorded for it.
  // A side conversation is left out on purpose: one that is not on screen is released as soon as it is idle
  // (docs/SIDE_CHAT.md), and a turn of the Agent's own that no report ends would hold its Agent for good.
  _openAgentTurn() {
    if (this.agentTurn || this.side || this.closed || this.cancelling || this.status !== "ready" || this.activeTurn || this.turnQueue.length || this.pendingTurns) return false;
    const turn = { id: this.generation + ":" + (++this.turnSeq) + ":" + randomUUID() };
    this.agentTurn = turn;
    this._emit({ type: "turn_start", turnId: turn.id, initiator: "agent", submitted: false });
    return true;
  }

  // History an Agent replays after `session/resume` is not new work. Hermes, for one, sends the previous
  // turn's user message, tool calls and answer again before it answers anything new, and without ids on the
  // messages. Two rules, each judged by what the update itself says: a message or tool-call id this Host's
  // journal already holds is a repeat, whenever it arrives; and after a resume, before the first turn this
  // owner submits, content of the Agent's own — a user message nobody here submitted, a tool call, text, a
  // thought, a plan — is replay, while what it reports about itself (modes, commands, usage, title) still
  // applies. None of it opens a turn or reaches the journal. The replay begins while `session/resume` is
  // still being answered — before this owner has adopted the Agent session's id — so what carries the id
  // being resumed counts as this Session's own for this judgement.
  _replayedUpdate(mapped, own, updateSessionId) {
    const fromResumed = !!this.resumeSessionId && String(updateSessionId || "") === this.resumeSessionId;
    if (!own && !fromResumed) return false;
    if (mapped.toolCallId && this.replayedToolCalls.has(String(mapped.toolCallId))) return true;
    if (mapped.messageId && this.replayedMessages.has(String(mapped.messageId))) return true;
    return !!this.resumeSessionId && !this.promptedSinceStart && (AGENT_TURN_OPENERS.has(mapped.type) || mapped.type === "user_message");
  }

  // One `stop` for the turn, saying how it ended. Nothing here is a completion unless the Agent's own reason is
  // the one recorded.
  _endAgentTurn(stopReason, { code, message } = {}) {
    const turn = this.agentTurn;
    if (!turn) return false;
    this.agentTurn = null;
    this._emit({ type: "stop", turnId: turn.id, initiator: "agent", stopReason, busy: this.pendingTurns > 0, pendingTurns: this.pendingTurns, submitted: false,
      ...(code ? { code } : {}), ...(message ? { message } : {}) });
    return true;
  }

  // The turn a record belongs to: the one it names, else the person's that is in flight, else the Agent's own
  // that is open. A message the Agent itself reports is never put into the Agent's turn: nobody here wrote it.
  _turnIdOf(payload) {
    if (payload.turnId) return payload.turnId;
    if (this.activeTurn) return this.activeTurn.id;
    if (this.agentTurn && payload.type !== "user_message") return this.agentTurn.id;
    return undefined;
  }

  decorate(payload) {
    const out = Object.assign({}, payload, {
      ts: Date.now(),
      eventVersion: ACP_EVENT_VERSION,
      generation: this.generation,
      turnId: this._turnIdOf(payload),
      requestId: payload.requestId || ((!payload.turnId || payload.turnId === this.activeTurn?.id) && this.activeTurn?.requestId) || undefined,
      agent: this.agent,
      agentLabel: this.def ? this.def.label : this.agent,
      sessionId: this.sessionId || "",
      dshSessionId: this.dshSessionId || "",
      model: this.config ? this.config.model : null,
      mode: this.config ? this.config.mode : null,
      reasoningEffort: this.config ? this.config.reasoningEffort : null
    });
    // 子 Agent / 子会话事件自带自己的 sessionId：保留它，并把根会话放到 rootSessionId。
    const own = payload && payload.sessionId;
    if (own !== undefined && own !== null && String(own) !== "") {
      out.sessionId = String(own);
      if (this.sessionId && String(own) !== String(this.sessionId)) out.rootSessionId = String(this.sessionId);
    }
    return out;
  }

  _emit(payload) {
    if (!payload || typeof payload !== "object") return null;
    const ev = Object.assign({}, payload);
    const rootUpdate = !ev.sessionId || String(ev.sessionId) === this.sessionId;
    if (rootUpdate && ev.type === "session_info" && Object.hasOwn(ev, "title") && !this.titlePending) {
      this.title = ev.title;
      this.titleStatus = { outcome: "confirmed", source: "session_info" };
      this.titleBlocked = false;
    }
    if (rootUpdate && ev.type === "config") {
      this.config = mergeConfigOptions(this.config, ev.configOptions, this.sessionId);
      // An agent that reports its modes twice keeps the ids it advertised in `modes`.
      const modeOption = this.def?.keepAdvertisedModes ? null : findConfigOption(ev.configOptions, "mode", ["mode", "permission_mode"]);
      if (modeOption) {
        this.config.mode = String(modeOption.currentValue || "");
        this.config.modes = { currentModeId: this.config.mode, availableModes: flattenSelectOptions(modeOption.options).map(o => ({ id: o.value, name: o.name })) };
        this._syncPermission(this.config.mode);
      }
      ev.config = this.config;
    } else if (rootUpdate && ev.type === "mode") {
      if (this.config.modes) this.config.modes.currentModeId = ev.currentModeId;
      else this.config.modes = { currentModeId: ev.currentModeId, availableModes: [] };
      this.config.mode = ev.currentModeId;
      this._syncPermission(ev.currentModeId);
    } else if ((rootUpdate || (!this.sessionId && ev.type === "commands")) && ev.type === "commands") {
      this.commands = ev.commands;
    }
    if (rootUpdate && ev.type === "state") {
      this.agentState = ev.state == null ? null : String(ev.state);
      this.agentStateStopReason = ev.stopReason == null ? null : String(ev.stopReason);
      this.agentStateBackground = Array.isArray(ev.background) ? ev.background : null;
    }
    ev.seq = ++this.eventSeq;
    const full = this.decorate(ev);
    if (full.config) full.config = JSON.parse(JSON.stringify(full.config));
    try { this.opts.onEvent?.(full, this); } catch (e) { this.persistenceError = String(e.message || e); }
    this.events.push(full);
    if (this.events.length > this.maxEvents) this.events.splice(0, this.events.length - this.maxEvents);
    this._observeToolBoundary(full);
    for (const fn of Array.from(this.subscribers)) {
      try { fn(full); } catch (e) {}
    }
    return full;
  }

  /** Connection-scoped auth/quota notifications; they are never journaled as transcript events. */
  _handleControlNotification(method, params) {
    if (this.closed) return;
    if (method === "auth/status_update" || method === "_auth/status_update") {
      const auth = method === "auth/status_update" ? normalizeAuth(params) : normalizeLegacyAuth(params);
      if (!auth) return;
      this.authStatus = auth;
      for (const fn of Array.from(this.controlListeners)) { try { fn({ type: "auth", auth }); } catch {} }
      return;
    }
    if (method === "quota/status_update") {
      const quota = normalizeQuota(params);
      if (!quota) return;
      this.quotaStatus = quota;
      for (const fn of Array.from(this.controlListeners)) { try { fn({ type: "quota", quota }); } catch {} }
    }
  }

  /** Subscribe to this Session connection's auth/quota pushes; returns the disposer. */
  watchControl(fn) {
    if (typeof fn !== "function") throw new AcpError("Control subscriber must be a function", "bad_request");
    this.controlListeners.add(fn);
    return () => { this.controlListeners.delete(fn); };
  }

  /** The latest connection-scoped auth/quota values, when the Agent pushed them. */
  controlSnapshot() {
    return { auth: this.authStatus, quota: this.quotaStatus };
  }

  _closeControlListeners() {
    for (const fn of Array.from(this.controlListeners)) { try { fn({ type: "control_closed" }); } catch {} }
    this.controlListeners.clear();
  }

  /**
   * A subscriber is given what the Session wrote after `opts.cursor`, then what it writes from then
   * on — each once, in the order it was written. The first page of that backlog is read and handed
   * over before this returns, as the whole backlog was while journals were small, so a cursor that
   * cannot be read or a journal that cannot be parsed is refused here, where the caller hears it.
   * A backlog of more than one page continues between turns of the Host: what the Session writes
   * meanwhile is kept and follows the backlog in order. The disposer ends the subscription, and
   * stops a backlog still being handed over. Its `replay` property is the promise that settles when
   * the backlog has been handed over (`true`), when it was stopped by the disposer or by the
    * Session's end (`false`), or when it could not be read (rejected with the reading error, the
    * subscriber having been let go, as one whose first page could not be read always was).
    * A subscriber is called as `fn(event, { historical: true })` for every event of the backlog and
    * as `fn(event)` for live output, so it never has to guess which is which from timing.
   */
  subscribe(fn, opts = {}) {
    if (typeof fn !== "function") throw new AcpError("Subscriber must be a function", "bad_request");
    if (opts.replay === false) {
      this.subscribers.add(fn);
      const unsubscribe = () => { this.subscribers.delete(fn); };
      unsubscribe.replay = Promise.resolve(true);
      return unsubscribe;
    }
    // What has been written so far is the backlog. What is written from here on is live output,
    // however long the backlog takes to hand over.
    const head = this.eventSeq;
    const first = this._replayRead(opts.cursor, head);
    for (const event of first.events) { try { fn(event, BACKLOG); } catch {} }
    if (!first.more) {
      this.subscribers.add(fn);
      const unsubscribe = () => { this.subscribers.delete(fn); };
      unsubscribe.replay = Promise.resolve(true);
      return unsubscribe;
    }
    return this._replayRest(fn, { generation: this.generation, seq: first.events.at(-1).seq }, head);
  }

  // One page of the backlog after `cursor`, as far as `head`. Nothing the Session wrote after its
  // subscriber asked is in it: that is live output, kept for the subscriber by _replayRest.
  _replayRead(cursor, head) {
    const page = this.eventsSince(cursor, { limit: REPLAY_PAGE_EVENTS });
    const events = [];
      for (const event of page.events) {
        if (event.seq > head) break;
        events.push(event);
      }
    // A page that ended at the head has handed over the backlog, whatever the journal holds beyond it.
    return { events, more: page.hasMore && events.length > 0 && events.at(-1).seq < head };
  }

  // The rest of a backlog of more than one page: a slice is handed over, then the Host gets a turn,
  // until the backlog is done; then what was written meanwhile follows it, in the order it was
  // written, and the subscriber is live.
  _replayRest(fn, cursor, head) {
    const replay = { fn, cursor, head, pending: [], more: false, buffer: [], live: false, closed: false, deliver: null, resolve: null, reject: null };
    const done = new Promise((resolve, reject) => { replay.resolve = resolve; replay.reject = reject; });
    // Whoever asks about the backlog hears that it could not be read; one who never asks is not crashed by it.
    done.catch(() => {});
    replay.deliver = event => {
      if (!replay.live) { replay.buffer.push(event); return; }
      try { fn(event); } catch {}
    };
    const unsubscribe = error => {
      if (replay.closed) return;
      replay.closed = true;
      this.subscribers.delete(replay.deliver);
      replay.buffer.length = 0;
      if (error) replay.reject(error); else replay.resolve(false);
    };
    const finish = () => {
      replay.live = true;
      for (const event of replay.buffer.splice(0)) {
        if (event.seq > replay.cursor.seq) { try { fn(event); } catch {} }
        if (replay.closed) return;
      }
      replay.resolve(true);
    };
    const step = () => {
      // Let go between turns, by the disposer or by the Session's end (which lets every subscriber
      // go): nothing more is read or handed over.
      if (replay.closed || !this.subscribers.has(replay.deliver)) return unsubscribe();
      if (!replay.pending.length) {
        let page;
        try { page = this._replayRead(replay.cursor, replay.head); }
        catch (error) { return unsubscribe(error); }
        replay.pending = page.events;
        replay.more = page.more;
      }
      for (const event of replay.pending.splice(0, REPLAY_SLICE_EVENTS)) {
        replay.cursor = { generation: this.generation, seq: event.seq };
        try { fn(event, BACKLOG); } catch {}
        if (replay.closed) return;
      }
      if (replay.pending.length || replay.more) return this.scheduleReplay(step);
      finish();
    };
    const stop = () => unsubscribe();
    stop.replay = done;
    this.subscribers.add(replay.deliver);
    this.scheduleReplay(step);
    return stop;
  }

  /** In-process admission observer; content is never persisted in the public lifecycle event. */
  subscribeTurnLifecycle(fn) {
    if (typeof fn !== "function") throw new AcpError("Turn observer must be a function", "bad_request");
    this.turnLifecycleSubscribers.add(fn);
    return () => this.turnLifecycleSubscribers.delete(fn);
  }

  eventsSince(cursor, opts = {}) {
    const c = readCursor(cursor);
    const reset = !!c.generation && c.generation !== this.generation;
    const sinceSeq = reset ? 0 : c.seq;
    let result;
    const limit = Math.max(1, Math.min(10000, opts.limit || 1000));
    const tail = !!opts.tail || opts.beforeSeq != null;
    // Hot attach normally asks for the suffix already retained in memory. Do
    // not synchronously parse a large journal just to discover an empty head or
    // a few recent events; older/uncovered pages still use the durable store.
    const memoryCovers = !tail && (this.events.length > 0 ? sinceSeq >= this.events[0].seq - 1 : sinceSeq >= this.eventSeq);
    if (memoryCovers || !this.opts.eventStore) {
      const matching = this.events.filter(event => event.seq > sinceSeq && (opts.beforeSeq == null || event.seq < opts.beforeSeq));
      result = { events: tail ? matching.slice(-limit) : matching.slice(0, limit), hasMore: !tail && matching.length > limit, hasEarlier: tail && matching.length > limit };
    } else {
      result = this.opts.eventStore.readEvents(this.id, { sinceSeq, limit, tail, beforeSeq: opts.beforeSeq, turnWindow: opts.turnWindow });
    }
    const events = result.events;
    return { events, cursor: { generation: this.generation, seq: events.at(-1)?.seq ?? sinceSeq }, reset, hasMore: result.hasMore, hasEarlier: result.hasEarlier || false, oldestSeq: events[0]?.seq || null };
  }

  /** Bounded in-memory diagnostics. Persistent history is read through eventsSince. */
  bufferedEvents() { return this.events.slice(); }

  _emitUpdate(rawUpdate, notification) {
    if (this.closed) return;
    // An update completes a call the agent announced with `tool_call`. An
    // agent may instead report the outcome of an internal step as an update
    // for a call it never announced: the reader was never told what that is,
    // so nothing is recorded for it.
    const update = asObject(rawUpdate);
    if (update && update.toolCallId != null) {
      const toolCallId = String(update.toolCallId);
      if (update.sessionUpdate === "tool_call") {
        this.announcedToolCalls.add(toolCallId);
        if (this.announcedToolCalls.size > 4096) this.announcedToolCalls.delete(this.announcedToolCalls.values().next().value);
      } else if (update.sessionUpdate === "tool_call_update" && !this.announcedToolCalls.has(toolCallId)) return;
    }
    const mapped = mapSessionUpdate(rawUpdate, { sessionId: notification && notification.sessionId });
    if (!mapped) return;
    // Work the Agent reports for this Session itself, arriving with no turn of the person's in flight, opens a
    // turn of the Agent's own: its `turn_start` is written first and the work is stamped with the turn's id.
    const own = (!notification?.sessionId || String(notification.sessionId) === this.sessionId) && !mapped.parentToolCallId;
    if (this._replayedUpdate(mapped, own, notification?.sessionId)) return;
    if (own && (AGENT_TURN_OPENERS.has(mapped.type) || mapped.type === "state" && RUNNING_STATES.has(String(mapped.state)))) this._openAgentTurn();
    // TTFT: the first non-empty streamed text or thought chunk of the person's active turn. A full message that
    // arrives only at the end is not a token arrival, and work an Agent opened for itself is not that turn.
    if (own && this.activeTurn?.startedAt != null && this.activeTurn.firstTokenAt == null && mapped.append === true
      && (mapped.type === "text" || mapped.type === "thought") && typeof mapped.text === "string" && mapped.text.length > 0
      && (mapped.turnId == null || mapped.turnId === this.activeTurn.id)) {
      this.activeTurn.firstTokenAt = Date.now();
    }
    this._emit(mapped);
    // The Agent's report that the work of the Session is idle ends the turn with the reason it gave. A report
    // that it cannot tell, or a state this Host does not know, ends nothing (ACP: neither is idle).
    if (this.agentTurn && own && mapped.type === "state" && mapped.state === "idle") {
      const end = reportedIdleEnd(mapped);
      if (end.failed) this._emit({ type: "error", turnId: this.agentTurn.id, code: "agent_error", message: mapped.errorMessage || "The Agent reported that its work failed", fatal: false });
      this._endAgentTurn(end.stopReason);
    }
  }

  async handlePermissionRequest(params, requestId, signal) {
    if (this.forking || this.closed || this.opts.forkSessionId && this.status === "starting") return cancelledOutcome();
    const mapped = mapPermissionRequest(params, requestId);
    if (this.permissionMode === "bypass" && !this.modeChanging) {
      const auto = pickAutoPermissionOption(mapped.options);
      this._emit(Object.assign({}, mapped, {
        autoResolved: true,
        resolvedOptionId: auto ? auto.optionId : ""
      }));
      return auto ? selectedOutcome(auto.optionId) : cancelledOutcome();
    }
    let hostApproval = null;
    if (this.runtimeMode === "host" && !this.modeChanging) {
      const toolCallId = String(mapped.tool?.toolCallId || "");
      const announced = toolCallId ? [...this.events].reverse().find(event => event?.type === "tool_call" && event.toolCallId === toolCallId) : null;
      const remoteName = String(mapped.tool?.name || announced?.name || announced?.title || mapped.tool?.title || "");
      const hostName = remoteName.startsWith("mcp__dsh__") ? remoteName.slice("mcp__dsh__".length) : remoteName.startsWith("dsh__") ? remoteName.slice(5) : remoteName.startsWith("dsh.") ? remoteName.slice(4) : remoteName.startsWith("dsh: ") ? remoteName.slice(5) : null;
      if (hostName) {
        const decision = hostToolDecision({ agent: this.agent, permission: this.permissionMode, name: hostName });
        // Claude's acceptEdits (and a mode that maps to no product policy) asks
        // the person for non-edit Host tools; plan stays a strict denial.
        if (decision.allowed || this.permissionMode === "plan" || !isHostToolExposed(hostName)) {
          const option = decision.allowed ? pickAutoPermissionOption(mapped.options) : mapped.options.find(value => value.kind === "reject_once") || mapped.options.find(value => value.kind === "reject");
          this._emit(Object.assign({}, mapped, { autoResolved: true, resolvedOptionId: option ? option.optionId : "" }));
          return option ? selectedOutcome(option.optionId) : cancelledOutcome();
        }
        hostApproval = { toolCallId, name: hostName, mode: this.permissionMode };
        mapped.hostTool = hostName;
      }
    }
    const gate = this.broker.enqueue(params, requestId, signal, id => {
      this._emit({ type: "permission_resolved", requestId: id, outcome: "cancelled" });
    });
    mapped.requestId = gate.id;
    this._emit(mapped);
    const answer = await gate.promise;
    if (hostApproval && answer?.outcome?.outcome === "selected") {
      const option = mapped.options.find(value => value.optionId === answer.outcome.optionId);
      if (option && (option.kind === "allow_once" || option.kind === "allow_always")) {
        this.hostMcp?.bridge?.noteApproval?.({ toolCallId: hostApproval.toolCallId, name: hostApproval.name, kind: option.kind, mode: hostApproval.mode });
      }
    }
    return answer;
  }

  async handleElicitationRequest(params, requestId, signal) {
    if (this.forking) return { action: "decline" };
    const id = requestId == null ? "elicit-" + randomUUID() : String(requestId);
    const reason = params?.mode !== "form" ? "Only form elicitation is supported; URL requests are never auto-approved" : elicitationSchemaSupport(params.requestedSchema);
    const event = { type: "elicitation", requestId: id, message: truncate(params?.message || "", MAX_TOOL_TEXT), requestedSchema: reason ? summarizeRaw(params?.requestedSchema || null, 65536) : params.requestedSchema, sessionId: params?.sessionId || this.sessionId, ...(params?.toolCallId ? { toolCallId: params.toolCallId } : {}), ...(params?.requestId != null ? { scopeRequestId: params.requestId } : {}), supported: !reason };
    if (reason || this.closed || signal?.aborted) {
      this._emit({ ...event, supported: false, reason: reason || "Session closed" });
      this._emit({ type: "elicitation_resolved", requestId: id, action: "decline", reason: reason || "Session closed" });
      return { action: "decline" };
    }
    const gate = deferred();
    const onAbort = () => this._resolveElicitation(id, { action: "cancel" }, "Request aborted");
    const entry = { ...gate, event, schema: params.requestedSchema, cleanup: () => signal?.removeEventListener("abort", onAbort) };
    if (this.pendingElicitations.has(id)) throw new AcpError("Duplicate elicitation id", "elicitation_conflict");
    this.pendingElicitations.set(id, entry);
    signal?.addEventListener("abort", onAbort, { once: true });
    this._emit(event);
    return await gate.promise;
  }

  _resolveElicitation(id, response, reason) {
    const entry = this.pendingElicitations.get(String(id));
    if (!entry) return false;
    this.pendingElicitations.delete(String(id));
    entry.cleanup();
    // The journal keeps an accepted answer's fields by journalElicitationContent (acp-requests.js): never a password field, never a field of
    // unknown type. Until 3.0.0-rc.151 nothing of an answer was kept, and the page could draw the answer's bubble only while it stayed on screen.
    const content = response.action === "accept" ? journalElicitationContent(entry.schema, response.content) : undefined;
    this._emit({ type: "elicitation_resolved", requestId: String(id), action: response.action, ...(content ? { content } : {}), ...(reason ? { reason } : {}) });
    entry.resolve(response);
    return true;
  }

  _cancelElicitations(reason = "Cancelled") {
    const ids = [...this.pendingElicitations.keys()];
    for (const id of ids) this._resolveElicitation(id, { action: "cancel" }, reason);
    return ids.length;
  }

  async elicitation(args = {}) {
    const id = String(args.requestId || "");
    const entry = this.pendingElicitations.get(id);
    if (!entry) throw new AcpError("Elicitation not pending", "elicitation_not_found");
    const action = String(args.action || "");
    if (!["accept", "decline", "cancel"].includes(action)) throw new AcpError("Invalid elicitation action", "bad_request");
    const response = action === "accept" ? { action, content: validateElicitationContent(entry.schema, args.content ?? {}) } : { action };
    this._resolveElicitation(id, response);
    return { ok: true, requestId: id, action };
  }

  async start() {
    if (this.status !== "idle") throw new AcpError("会话已启动或已关闭（status=" + this.status + "）", "bad_state");
    if (!this.def) throw new AcpError("不支持的 ACP agent: " + this.agent, "unsupported_agent");
    this.status = "starting";
    this.fatalLogged = false;
    let modelNotice = null;
    try {
      const launchSpec = buildRemoteAcpLaunchSpec({ profile: this.profile, agent: this.agent, remotePath: this.remotePath, remoteRuntimeDir: this.remoteRuntimeDir, agentPath: this.agentPath, sshPath: this.opts.sshPath, hostMcp: Boolean(this.hostMcp) });
      const env = Object.assign({}, process.env, this.opts.env || {});

      const connectionOptions = {
        sdk: this.opts.sdk,
        launchSpec,
        profile: this.profile,
        beforeSsh: this.opts.beforeSsh,
        signal: this.opts.signal,
        mcpServers: this.requestedMcpServers,
        hostMcp: this.hostMcp ? { ...this.hostMcp, getPermissionMode: () => ({ permission: this.permissionMode, agent: this.agent }) } : undefined,
        additionalDirectories: this.requestedAdditionalDirectories,
        systemPrompt: [this.hostInstruction, this.requestedSystemPrompt].filter(Boolean).join("\n\n"),
        systemPromptMode: this.requestedSystemPromptMode,
        initialConfigOptions: initialConfigOptions(this.agent, {
          model: this.opts.model,
          reasoningEffort: this.requestedReasoningEffort,
          modeId: this.opts.modeId,
          permission: this.requestedPermission
        }),
        protocol: this.opts.protocol ?? this.protocol,
        spawn: this.spawn,
        env,
        resumeSessionId: this.resumeSessionId,
        forkSessionId: this.opts.forkSessionId,
        onForkSubmitted: this.opts.onForkSubmitted,
        onForkResponse: this.opts.onForkResponse,
        connectImpl: this.connectImpl,
        clientCapabilities: this.opts.clientCapabilities,
        debug: !!(this.opts.debug || process.env.DSH_ACP_DEBUG === "1"),
        onClientRequest: this.opts.onClientRequest,
        onStderr: (chunk) => { this.lastStderr = (this.lastStderr + chunk).slice(-8192); },
        onUpdate: (update, notification) => this._emitUpdate(update, notification),
        onControlNotification: (method, params) => this._handleControlNotification(method, params),
        onPermission: (params, requestId, signal) => this.handlePermissionRequest(params, requestId, signal),
        onElicitation: (params, requestId, signal) => this.handleElicitationRequest(params, requestId, signal),
        onFatal: (err) => {
          if (this.closed) return;
          try {
            if (!this.fatalLogged) {
              this.fatalLogged = true;
              const code = (err && err.code) || "acp_error";
              const message = agentErrorText(err).replace(/\s+/g, " ").trim().slice(0, 300);
              const tail = this.lastStderr ? this.lastStderr.replace(/\s+/g, " ").trim().slice(-500) : "";
              this.opts.logger?.warn?.("Remote ACP connection ended (%s): %s%s", code, message, tail ? " | stderr: " + tail : "");
            }
          } catch {}
          this._captureHostInterruption("connection_lost");
          this._clearQueued("Adapter disconnected before submission");
          if (this.activeTurn) this._finishTurn(this.activeTurn, null, err);
          this._endAgentTurn("error", { code: (err && err.code) || "acp_error", message: agentErrorText(err) });
          this.lastError = agentErrorText(err);
          if (this.status !== "closed") this.status = "error";
          this.broker.cancelAll();
          this._cancelElicitations();
          this._closeControlListeners();
          this._emit({ type: "error", message: this.lastError, code: (err && err.code) || "acp_error", fatal: true });
        }
      };
      const startError = err => {
        const extra = this.lastStderr ? " | adapter stderr: " + this.lastStderr.slice(-1600) : "";
        // The Agent's own reason, when it gave one beside its message, is kept as a field of its own.
        const reason = agentFailureReason(err);
        return Object.assign(new AcpError(agentErrorText(err) + extra, (err && err.code) || "start_failed"), reason ? { reason } : {});
      };
      let controller = await connectAcp(connectionOptions);
      this.controller = controller;
      const awaitReady = () => withTimeout(controller.ready, this.startTimeoutMs, "ACP initialize/session/new", () => {
        // Fork failures are disposed once, and awaited, by the outer catch.
        try { if (!this.opts.forkSessionId) controller.close()?.catch?.(() => {}); } catch (e) {}
      });
      let ready;
      try {
        ready = await awaitReady();
      } catch (err) {
        // Pinned adapters speak ACP v2, but a locally installed older adapter or
        // a test fixture may still answer v1. Retry once on a fresh connection
        // only when initialize itself failed; session/fork errors never retry.
        if (err?.code === "initialize_failed" && ACP_AGENTS[this.agent]?.acpVersion === 2 && !this.opts.protocol) {
          try { await controller.close(); } catch {}
          this.lastStderr = "";
          controller = await connectAcp({ ...connectionOptions, protocol: 1 });
          this.controller = controller;
          try { ready = await awaitReady(); }
          catch (retryError) { throw startError(retryError); }
        } else throw startError(err);
      }
      this.protocol = ready.initialize?.protocolVersion === 1 ? 1 : (ready.initialize?.protocolVersion === 2 ? 2 : this.protocol);

      if (this.opts.forkSessionId && (typeof ready.sessionId !== "string" || !ready.sessionId || ready.sessionId === this.opts.forkSessionId)) throw new AcpError("Fork must return a distinct real remote sessionId", "fork_invalid_response");
      this.sessionId = ready.sessionId;
      if (Array.isArray(ready.sessionResponse?.availableCommands)) this.commands = ready.sessionResponse.availableCommands;
      else if (this.agent === "pi" && Array.isArray(ready.sessionResponse?._meta?.pi?.commands)) this.commands = ready.sessionResponse._meta.pi.commands;
      if (ready.protocolCwd) this.remotePath = ready.protocolCwd;
      this.initialize = ready.initialize;
      this.capabilities = ready.capabilities || normalizeCapabilities(ready.initialize);
      this.config = normalizeSessionConfig(ready.sessionResponse);
      this.config.sessionId = this.sessionId;
      this.adapter = controller.adapter || null;
      this.startedAt = Date.now();
      if (this.opts.forkSessionId) await withTimeout(this._confirmForkConfig(this.opts.forkConfig), this.startTimeoutMs, "ACP fork config confirmation");
      else if (this._keepsOwnPolicy()) {
        // The agent keeps its own approval policy: no mode is set for it, and
        // no Host permission mode is claimed to have been applied.
        this.permissionMode = "default";
        this.permissionStatus = { requested: this.requestedPermission, supported: false, applied: false, effective: "default" };
      } else await this.setMode(this.opts.modeId || this.requestedPermission);
      if (!this.opts.forkSessionId && this.opts.model) {
        const resolved = resolveAdvertisedModel(this.opts.model, this.config.models);
        if (resolved) {
          if (resolved.set) await this.setConfig(this.config.models.configId, resolved.value);
        } else modelNotice = { requested: String(this.opts.model), current: this.config.model || null };
      }
      if (!this.opts.forkSessionId && this.requestedReasoningEffort && this.config.reasoning) {
        if (String(this.config.reasoning.currentValue ?? "") !== this.requestedReasoningEffort) {
          await this.setConfig(this.config.reasoning.configId, this.requestedReasoningEffort);
        }
      }
      this.status = "ready";
      // The Session's own entry is a journal append and a durable record: it takes a turn of the event loop when the runtime
      // gives one, as the lifecycle entry of a Session let go does, so that Sessions started together do not write in a row.
      await (this.opts.inTurn || (work => work()))(() => this._emit({
        type: "session",
        session: {
          id: this.id,
          sessionId: this.sessionId,
          agent: this.agent,
          agentLabel: this.def.label,
          cwd: this.cwd,
          remotePath: this.remotePath,
            remoteRuntimeDir: this.remoteRuntimeDir,
          permission: this.permissionMode,
          dshSessionId: this.dshSessionId,
          resumed: !!this.resumeSessionId
        },
        config: this.config,
        capabilities: this.capabilities
      }));
      if (modelNotice) await (this.opts.inTurn || (work => work()))(() => this._emit({
        type: "notice", severity: "warning", title: "Model unavailable",
        description: modelNotice.current
          ? 'The requested model "' + modelNotice.requested + '" is not offered by the Agent; this session is using "' + modelNotice.current + '" instead.'
          : 'The requested model "' + modelNotice.requested + '" is not offered by the Agent; this session is using the Agent default.'
      }));
      this._maybeAutoContinue();
      return this;
    } catch (err) {
      this.lastError = agentErrorText(err);
      const reason = agentFailureReason(err) || (typeof err?.reason === "string" && err.reason ? err.reason : null);
      if (reason) this.lastErrorReason = reason;
      this.lastErrorCode = (err && err.code) || "start_failed";
      this.status = "error";
      this.broker.cancelAll();
      this._cancelElicitations();
      try { if (this.controller) await (this.opts.forkSessionId ? this.controller.dispose() : this.controller.close()); } catch (e) {}
      // The Agent's own reason travels beside the message here too, as it does on a failed turn.
      const failed = err instanceof AcpError ? err : new AcpError(this.lastError, (err && err.code) || "start_failed");
      if (reason && typeof failed.reason !== "string") failed.reason = reason;
      throw failed;
    }
  }

  _guardFork() {
    if (this.forking) throw new AcpError("Session fork is in progress", "fork_busy");
  }

  // Recorded per agent: Pi has no ACP session mode and its built-in tools are
  // autonomous. TRAE CLI asks before a change only while no client has
  // selected one of its modes, which is what its `default` permission means.
  _keepsOwnPolicy() {
    const own = this.def?.ownPolicy;
    return own === "always" || (own === "default" && this.requestedPermission === "default");
  }

  async _confirmForkConfig(source) {
    if (this._keepsOwnPolicy()) {
      this.permissionMode = "default";
      this.permissionStatus = { requested: this.requestedPermission, supported: false, applied: false, effective: "default" };
      return;
    }
    if (!source?.mode) throw new AcpError("Source mode is unconfirmed", "fork_config_unconfirmed");
    // Never send options to session/fork: Codex does not advertise options.
    // Use only individually advertised settings, retaining the source permission.
    if (this.config.mode !== source.mode) await this.setMode(source.mode);
    else this._syncPermission(this.config.mode);
    for (const [field, descriptor] of [["model", "models"], ["reasoningEffort", "reasoning"]]) {
      if (this.closed || this.status === "error") throw new AcpError("Fork configuration confirmation interrupted", "fork_config_unconfirmed");
      if (source[field] == null) continue;
      if (this.config[field] !== source[field]) {
        const option = this.config[descriptor];
        if (!option) throw new AcpError("Fork did not advertise " + field, "fork_config_unconfirmed");
        await this.setConfig(option.configId, source[field]);
      }
    }
    if (["mode", "model", "reasoningEffort"].some(field => source[field] != null && this.config[field] !== source[field])) throw new AcpError("Fork configuration was not confirmed", "fork_config_unconfirmed");
  }

  setTitle(title) {
    try {
      this._guardFork();
      if (this.closed || this.status !== "ready" && this.status !== "prompting") throw new AcpError("Session is not ready", "not_ready");
      if (!supportsSessionAction(this.capabilities, "title") || typeof this.controller?.setTitle !== "function") throw new AcpError("Adapter does not advertise session title", "title_unsupported");
      if (typeof title !== "string" || !title.trim()) throw new AcpError("Title must be a non-empty string", "bad_title");
      if (this.titleBlocked) throw Object.assign(new AcpError("Previous title request timed out; reconcile before renaming", "title_outcome_unknown"), { titleStatus: this.titleStatus });
    } catch (error) { return Promise.reject(error); }
    this.titlePending++;
    const operation = this.titleQueue.catch(() => {}).then(async () => {
      if (this.titleBlocked) {
        this.titlePending--;
        throw Object.assign(new AcpError("Previous title request timed out; queued rename not sent", "title_outcome_unknown"), { titleStatus: this.titleStatus });
      }
      const previous = this.title;
      let confirmed = false, submitted = false;
      try {
        if (this.closed) throw new AcpError("Session closed before title submission", "closed");
        submitted = true;
        const response = await withTimeout(this.controller.setTitle(title), this.startTimeoutMs, "ACP session/set_title");
        if (typeof response?.title !== "string" || !response.title.trim()) throw new AcpError("Adapter did not confirm title", "title_unconfirmed");
        confirmed = true;
        this.title = response.title;
        this.titleStatus = { outcome: "confirmed", previous, requested: title };
        this.opts.persistMetadata?.(this);
        this._emit({ type: "title", title: this.title, titleStatus: this.titleStatus });
        return { title: this.title, previous, titleStatus: this.titleStatus };
      } catch (error) {
        const remoteTitle = this.title;
        this.title = previous;
        if (error.code === "timeout") this.titleBlocked = true;
        // Even RPC errors can follow partial transcript writes. Only local
        // pre-submission failure proves that nothing was changed remotely.
        this.titleStatus = { outcome: submitted ? "unknown" : "failed", previous, requested: title, ...(confirmed ? { remoteTitle, persistenceFailed: true } : {}), ...(this.titleBlocked ? { timeout: true } : {}), error: String(error.message || error) };
        try { this.opts.persistMetadata?.(this); } catch (persistError) { this.persistenceError = String(persistError.message || persistError); }
        this._emit({ type: "title", title: previous, titleStatus: this.titleStatus });
        error.titleStatus = this.titleStatus;
        throw error;
      } finally { this.titlePending--; }
    });
    this.titleQueue = operation;
    return operation;
  }

  preparePrompt(text, opts = {}) {
    const value = String(text == null ? "" : text);
    const attachments = opts.attachments || [];
    if (!Array.isArray(attachments)) throw new AcpError("attachments must be an array", "bad_attachment");
    if (!value.trim() && !attachments.length) throw new AcpError("消息不能为空", "empty_prompt");
    const capabilities = this.capabilities?.agentCapabilities?.promptCapabilities || {};
    const blocks = value ? [{ type: "text", text: value }] : [];
    for (const attachment of attachments) {
      const a = asObject(attachment);
      if (!a) throw new AcpError("Invalid attachment", "bad_attachment");
      let block = a;
      if (a.type === "text") {
        if (typeof a.text !== "string") throw new AcpError("Text attachment requires text", "bad_attachment");
        block = { type: "text", text: a.text };
      } else if (!a.type && typeof a.text === "string") {
        block = { type: "resource", resource: { uri: a.uri || "attachment:" + encodeURIComponent(a.name || "text"), mimeType: a.mimeType || "text/plain", text: a.text } };
      } else if (!a.type && a.uri) {
        block = { type: "resource_link", uri: String(a.uri), name: String(a.name || a.uri), mimeType: a.mimeType };
      }
      const supported = block.type === "text" ? true : block.type === "image" ? capabilities.image : block.type === "audio" ? capabilities.audio
        : (block.type === "resource" || block.type === "resource_link") ? capabilities.embeddedContext : false;
      if (!supported) throw new AcpError("Adapter does not support attachment type: " + (block.type || "path"), "attachment_unsupported");
      if ((block.type === "image" || block.type === "audio") && (!block.mimeType || typeof block.data !== "string")) throw new AcpError("Attachment requires mimeType/data", "bad_attachment");
      if (block.type === "resource" && (!block.resource?.uri || (typeof block.resource.text !== "string" && typeof block.resource.blob !== "string"))) throw new AcpError("Invalid embedded resource", "bad_attachment");
      if (block.type === "resource_link" && !block.uri) throw new AcpError("Attachment requires uri", "bad_attachment");
      if (JSON.stringify(block).length > MAX_ATTACHMENT_BLOCK_CHARS) throw new AcpError("Attachment too large", "attachment_too_large");
      blocks.push(block);
    }
    return { value, prompt: attachments.length ? blocks : value, content: blocks.map(summarizeContentBlock), attachments: attachments.map((a, i) => ({ type: blocks[blocks.length - attachments.length + i].type, name: String(a.name || a.resource?.uri || a.uri || "attachment"), mimeType: String(a.mimeType || a.resource?.mimeType || ""), ...(typeof a.remotePath === "string" && Number.isSafeInteger(a.size) ? { remotePath: a.remotePath, size: a.size } : {}) })) };
  }

  queuedMessages() {
    return this.turnQueue.map(turn => ({
      requestId: turn.requestId, turnId: turn.id,
      text: turn.value.slice(0, QUEUE_PREVIEW_TEXT), textTruncated: turn.value.length > QUEUE_PREVIEW_TEXT,
      attachments: turn.attachments.slice(0, 16).map(attachment => ({
        type: attachment.type, name: attachment.name.slice(0, 256), mimeType: attachment.mimeType.slice(0, 128),
        ...(attachment.remotePath ? { remotePath: attachment.remotePath.slice(0, 1024), size: attachment.size } : {}),
      })),
      attachmentsTruncated: turn.attachments.length > 16 || turn.attachments.some(a => a.name.length > 256 || a.mimeType.length > 128 || a.remotePath?.length > 1024),
    }));
  }

  _queueChanged() {
    this._emit({ type: "queue_snapshot", queuedMessages: this.queuedMessages() });
  }

  _enqueueTurn(text, opts = {}) {
    if (this.cancelling) throw new AcpError("Cancellation is in progress", "turn_cancelling");
    if (this.steeringUncertain) throw new AcpError("Previous steering outcome is unknown; no new turn was submitted", "steering_unknown");
    const prepared = this.preparePrompt(text, opts);
    // What follows the person's message for the conversations it refers to (lib/session-reference.js): its text goes to the Agent after the
    // message, as a block of its own, and its record goes to the journal, so that the sent message can say what was sent.
    const references = opts.references || null;
    const bytes = Buffer.byteLength(JSON.stringify(prepared.prompt)) + (references ? Buffer.byteLength(references.text) : 0);
    if (this.turnQueue.length >= MAX_QUEUED_MESSAGES || bytes + this.turnQueue.reduce((sum, turn) => sum + turn.queueBytes, 0) > MAX_QUEUED_BYTES) throw new AcpError("Message queue capacity reached; no message was admitted", "queue_full");
    // A Session runs one turn at a time. The Agent's own turn, still open, ends here: the Agent had reported
    // no end, and the prompt is sent exactly as it is when nothing is in flight.
    this._endAgentTurn("superseded");
    if (this.runtimeMode === "host") this.interruptedTurn = null;
    const gate = deferred();
    // From here on, what the Agent sends is work for a turn of the person's, not history replayed.
    this.promptedSinceStart = true;
    const preamble = typeof opts.preamble === "string" && opts.preamble.trim() ? opts.preamble : "";
    const turn = { ...prepared, ...gate, preamble, references, sourceAttachments: JSON.parse(JSON.stringify(opts.attachments || [])), queueBytes: bytes,
      id: this.generation + ":" + (++this.turnSeq) + ":" + randomUUID(), requestId: opts.requestId ? String(opts.requestId) : undefined,
      idempotencyKey: typeof opts.idempotencyKey === "string" && opts.idempotencyKey ? opts.idempotencyKey : randomUUID(), settled: false };
    // Receipt callers do not await completion; errors still produce events.
    turn.promise.catch(() => {});
    const queued = !!this.activeTurn || this.turnQueue.length > 0;
    if (turn.requestId) this.requests.set(turn.requestId, {
      requestId: turn.requestId, kind: opts.requestKind || "prompt", turnId: turn.id, promise: turn.promise, status: "pending",
      ...(opts.requestKind === "queue" ? {
        fingerprint: queueFingerprint(prepared, references),
        receipt: { accepted: true, outcome: queued ? "queued" : "started", delivery: queued ? "queued" : "accepted", requestId: turn.requestId, turnId: turn.id },
      } : {}),
    });
    this.turnQueue.push(turn);
    this.pendingTurns++;
    this._emit({ type: "user_message", text: prepared.value, content: prepared.content, attachments: prepared.attachments, ...(references ? { references: references.references } : {}), turnId: turn.id, requestId: turn.requestId, delivery: queued ? "queued" : "accepted", steering: false, queued });
    this._queueChanged();
    this._drainTurns();
    return turn;
  }

  _autoQueueSteeringSupported() {
    return this.def?.nativeSteering === true && this.capabilities?.steering?.supported === true;
  }

  _autoQueuePriority() {
    return Array.isArray(this.capabilities?.steering?.priorities) && this.capabilities.steering.priorities.includes("later") ? "later" : "now";
  }

  // Claude Code's native queue waits for the running tool, then handles the
  // message in the same turn. The pinned ACP adapter's `next` priority is
  // exposed as our `later` after the exact source patch; without the marker we keep FIFO.
  _queueLaterSteer(turn) {
    this.nativeQueueChain = this.nativeQueueChain
      .then(() => this._injectQueuedLater(turn))
      .catch(() => {});
  }

  _observeToolBoundary(event) {
    if (event?.type !== "tool_call" && event?.type !== "tool_call_update") return;
    if (event.parentToolCallId || event.sessionId && this.sessionId && event.sessionId !== this.sessionId) return;
    const id = String(event.toolCallId || "");
    if (!id) return;
    if (event.status === "completed" || event.status === "failed") this.runningTools.delete(id);
    else if (event.status) this.runningTools.add(id);
    else if (event.type === "tool_call") this.runningTools.add(id);
    if (this.runningTools.size || !this._autoQueueSteeringSupported() || !this.activeTurn || this.queuedPromotion) return;
    // Every queued message waits behind the current foreground tool batch. At
    // this safe boundary use `later` when advertised, otherwise `now`; older
    // Claude adapters expose steering without a priorities list.
    for (const turn of [...this.turnQueue]) this._queueLaterSteer(turn);
  }

  async _injectQueuedLater(turn) {
    // A message that refers to other conversations is never injected into a running turn: it is sent as it is, as a message of its own.
    if (this.closed || this.cancelling || this.steeringUncertain || this.queuedPromotion || turn.references) return;
    const active = this.activeTurn;
    if (!active || active.settled || active.completionReceived || this.status !== "prompting" || !this.turnQueue.includes(turn)) return;
    let wire;
    try { wire = prepareSteeringPrompt(turn.prompt, this.capabilities, this.agent); }
    catch { return; }
    if (typeof this.controller?.steer !== "function") return;
    active.steerAbort ||= deferred();
    active.steerAbort.promise.catch(() => {});
    active.steers ||= new Set();
    try {
      const promise = this._steer(turn, wire, turn.requestId, active, { priority: this._autoQueuePriority() });
      this.queuedPromotion = { requestId: turn.requestId || turn.id, native: true, promise };
      active.steers.add(promise);
      promise.finally(() => active.steers.delete(promise)).catch(() => {});
      const result = await promise;
      if (result.outcome !== "injected") return;
      const current = this.turnQueue.indexOf(turn);
      if (current < 0) return;
      this.turnQueue.splice(current, 1);
      this.pendingTurns = Math.max(0, this.pendingTurns - 1);
      turn.settled = true; turn.completionReceived = true;
      turn.resolve({ turnId: active.id, requestId: turn.requestId, stopReason: "injected", outcome: "injected" });
      const prior = this.requests.get(turn.requestId);
      if (prior) { prior.status = "completed"; prior.submitted = true; prior.steeredResult = { outcome: "injected", steering: true, turnId: active.id, requestId: turn.requestId }; }
      this._queueChanged();
    } finally {
      this.queuedPromotion = null;
      this._drainTurns();
    }
  }

  _finishTurn(turn, result, error) {
    if (turn.settled) return;
    turn.settled = true;
    turn.completionReceived = true;
    this.runningTools.clear();
    turn.steerAbort?.reject(new AcpError("Turn ended before steering acknowledgement", "steering_unknown"));
    this.pendingTurns = Math.max(0, this.pendingTurns - 1);
    const stopReason = error ? (error.code === "cancelled" ? "cancelled" : "error") : (result?.stopReason || "unknown");
    const resultValue = { turnId: turn.id, requestId: turn.requestId, stopReason, response: result?.response || null };
    const request = this.requests.get(turn.requestId);
    if (request?.kind === "queue") {
      const { promise, ...retained } = request;
      this.requests.set(turn.requestId, { ...retained, status: request.status === "removed" ? "removed" : error && error.code !== "cancelled" ? "unknown" : "completed", submitted: !!turn.submitted });
    } else if (turn.requestId && request?.kind !== "steer") this.requests.set(turn.requestId, { requestId: turn.requestId, kind: "prompt", turnId: turn.id, status: error && error.code !== "cancelled" ? "unknown" : "completed", result: summarizeRaw(resultValue), ...(request?.removalResult ? { removalResult: request.removalResult } : {}) });
    // The message is the Agent's, as it gave it. What it said of the failure besides that travels beside it, for the page to show.
    const reason = error ? agentFailureReason(error) : null;
    if (error) this._emit({ type: "error", turnId: turn.id, requestId: turn.requestId, code: error.code || "prompt_failed", message: String(error.message || error), ...(reason ? { reason } : {}), fatal: false });
    for (const [id, request] of this.requests) {
      if (this.requests.size <= 1000) break;
      // Queue identities are bounded at admission, never forgotten and resent.
      if (request.kind !== "queue" && request.kind !== "steer" && request.status !== "pending") this.requests.delete(id);
    }
    const ttftMs = Number.isFinite(turn.startedAt) && Number.isFinite(turn.firstTokenAt) && turn.firstTokenAt >= turn.startedAt ? turn.firstTokenAt - turn.startedAt : null;
    this._emit({ type: "stop", turnId: turn.id, requestId: turn.requestId, stopReason, busy: this.pendingTurns > 0, pendingTurns: this.pendingTurns, submitted: !!turn.submitted, response: result?.response ? summarizeRaw(result.response) : null,
      ...(ttftMs !== null ? { ttftMs } : {}) });
    if (error && error.code !== "cancelled") turn.reject(error);
    else turn.resolve(resultValue);
  }

  /** Close a turn restored from a previous Host as interrupted, without replaying it. */
  markInterrupted(reason = new AcpError("The local DSH Host disconnected before the turn finished", "host_interrupted")) {
    if (!this.activeTurn) return null;
    const turn = this.activeTurn;
    this.activeTurn = null;
    if (typeof turn.reject !== "function") turn.reject = () => {};
    if (typeof turn.resolve !== "function") turn.resolve = () => {};
    this._finishTurn(turn, null, reason);
    if (this.status === "starting") this.status = "idle";
    return this.interruptedTurn;
  }

  /** Record that a live Host Runtime turn lost its Host, before its stop is journaled. */
  _captureHostInterruption(reason = "host_interrupted") {
    if (this.runtimeMode !== "host" || !this.activeTurn || this.interruptedTurn) return;
    const pendingApprovals = typeof this.broker.list === "function" ? this.broker.list().length : 0;
    this.interruptedTurn = { id: this.activeTurn.id, requestId: this.activeTurn.requestId || null, submitted: this.activeTurn.submitted !== false, unsafe: this.runningTools.size > 0 || pendingApprovals > 0 || this.pendingElicitations.size > 0, reason, unresolvedTools: this.runningTools.size, pendingApprovals, pendingElicitations: this.pendingElicitations.size };
    this.restoredInterruption = this.interruptedTurn;
  }

  /** After a successful resume, send one continuation prompt only when it is safe. */
  _maybeAutoContinue() {
    const info = this.restoredInterruption;
    this.restoredInterruption = null;
    if (!this.autoContinue || !info || info.unsafe || info.submitted === false || this.closed || this.status !== "ready") return;
    this.interruptedTurn = null;
    const requestId = "host-auto-continue:" + String(info.id || "turn");
    queueMicrotask(() => {
      if (this.closed || this.status !== "ready") return;
      this.prompt(HOST_RUNTIME_CONTINUE_PROMPT, { requestId }).catch(() => {});
    });
  }

  /** Manually continue an interrupted Host Runtime turn, even if it was unsafe to do automatically. */
  async continueInterrupted() {
    if (this.runtimeMode !== "host" || !this.interruptedTurn) return { continued: false };
    const info = this.interruptedTurn;
    this.interruptedTurn = null;
    try {
      const receipt = await this.queue(HOST_RUNTIME_CONTINUE_PROMPT, { requestId: "host-manual-continue:" + String(info.id || "turn") });
      return { continued: true, receipt };
    } catch (error) { this.interruptedTurn = info; throw error; }
  }

  _clearQueued(reason = "Cancelled before submission") {
    const queued = this.turnQueue.splice(0);
    for (const turn of queued) this._finishTurn(turn, null, new AcpError(reason, "cancelled"));
    if (queued.length) this._queueChanged();
    return queued.length;
  }

  _drainTurns() {
    if (this.queuedPromotion || this.activeTurn || this.cancelling || this.closed || this.status === "error" || this.steeringUncertain) return;
    const turn = this.turnQueue.shift();
    if (!turn) { if (this.status === "prompting") this.status = "ready"; return; }
    this.activeTurn = turn;
    this.status = "prompting";
    this.runningTools.clear();
    this._queueChanged();
    (async () => {
      try {
        // Display names belong to native history, not the ACP image wire block.
        let prompt = Array.isArray(turn.prompt) ? turn.prompt.map(block => {
          if (block.type !== 'image' || !Object.hasOwn(block, 'name')) return block;
          const { name, ...wire } = block; return wire;
        }) : turn.prompt;
        // A side conversation's standing instructions go ahead of the user's
        // message as a block of their own. The message itself is sent, and was
        // recorded, unchanged.
        if (turn.preamble) prompt = [{ type: "text", text: turn.preamble }, ...(Array.isArray(prompt) ? prompt : [{ type: "text", text: String(prompt) }])];
        // What was read from the conversations the message refers to follows it, as it does in the app: one text block of its own, after the
        // message and its attachments. Nothing is added for a reference that could not be read.
        if (turn.references?.text) prompt = [...(Array.isArray(prompt) ? prompt : [{ type: "text", text: String(prompt) }]), { type: "text", text: turn.references.text }];
        const pending = this.controller.prompt(prompt, { idempotencyKey: turn.idempotencyKey });
        turn.submitted = true;
        const started = this._emit({ type: "turn_start", turnId: turn.id, requestId: turn.requestId, submitted: true });
        turn.startedAt = started.ts;
        for (const observer of this.turnLifecycleSubscribers) {
          try { observer({ ...started, content: typeof turn.prompt === "string" ? [{ type: "text", text: turn.prompt }] : turn.prompt }); } catch {}
        }
        const result = await withTimeout(pending, this.promptTimeoutMs, "ACP prompt");
        turn.completionReceived = true;
        // The adapter may finish prompt before its steering ACK arrives. Keep the
        // accepted input in this turn's native history and never bind it to next.
        await Promise.allSettled([...(turn.steers || [])]);
        this._finishTurn(turn, result);
        if (turn.steeringUnknown && !this.closed) {
          this.lastError = "Steering outcome unknown; queued work was not submitted. Explicitly close this Session before starting another execution.";
          this.status = "error";
          this._clearQueued("Previous steering outcome unknown");
          this._emit({ type: "error", code: "steering_unknown", message: this.lastError, fatal: false, turnId: turn.id });
        }
      } catch (error) {
        const requestCancelled = error?.code === -32800;
        turn.completionReceived = true;
        await Promise.allSettled([...(turn.steers || [])]);
        if (requestCancelled) this._finishTurn(turn, { stopReason: "cancelled", response: null });
        else this._finishTurn(turn, null, error);
        // A JSON-RPC error response is a definitive terminal Turn result, so
        // the healthy Session can accept the user's next prompt directly. ACP v2
        // also reports a normal Turn failure (a provider 429, for one) as an idle
        // state with stopReason error; the transport rejects that prompt with
        // `agent_error`, which likewise ends only the Turn. SDK malformed-response
        // (-32600) and steering uncertainty are not proof. Transport/timeout
        // ambiguity requires disposal and runtime recovery.
        const agentReportedFailure = error?.code === 'agent_error' && !this.steeringUncertain;
        const terminalResponse = requestCancelled || agentReportedFailure || error instanceof RequestError && error.code !== -32600 && !this.steeringUncertain;
        this.lastError = requestCancelled ? "" : String(error.message || error);
        if (!this.closed) this.status = terminalResponse ? "ready" : "error";
        this._clearQueued(requestCancelled ? "Request cancelled" : terminalResponse ? "Previous turn failed" : "Previous turn outcome unknown");
        this.broker.cancelAll();
        this._cancelElicitations();
        if (!terminalResponse) try { await this.controller.dispose?.(); } catch {}
      } finally {
        if (this.activeTurn === turn) this.activeTurn = null;
        this._drainTurns();
      }
    })();
  }

  _requestReplay(requestId, kind) {
    if (!requestId) return null;
    const prior = this.requests.get(String(requestId));
    if (!prior) return null;
    if (prior.kind !== kind) throw new AcpError("requestId already used for another operation", "request_conflict");
    if (prior.promise) return prior.promise;
    if (prior.status === "completed") return Promise.resolve(prior.result);
    throw new AcpError("Previous request outcome unknown; not resent", "request_outcome_unknown");
  }

  async prompt(text, opts = {}) {
    this._guardFork();
    const replay = this._requestReplay(opts.requestId, "prompt");
    if (replay) {
      const result = await replay;
      this._emit({ type: "request_ack", requestId: String(opts.requestId), turnId: result.turnId, delivery: "accepted", deduplicated: true });
      return { ...result, deduplicated: true };
    }
    if (this.closed) throw new AcpError("ACP 会话已关闭", "closed");
    if (this.status !== "ready" && this.status !== "prompting") throw new AcpError(this.lastError || "ACP 会话尚未就绪", this.status === "error" ? "session_error" : "not_ready");
    return await this._enqueueTurn(text, opts).promise;
  }

  /** Accept remotely owned FIFO work without waiting for model completion. */
  async queue(text, opts = {}) {
    this._guardFork();
    const requestId = String(opts.requestId || randomUUID());
    if (requestId.length > 200) throw new AcpError("requestId is too long", "bad_request");
    // Copy wire content now: subsequent caller mutation cannot change admitted work.
    const attachments = JSON.parse(JSON.stringify(opts.attachments || []));
    const prepared = this.preparePrompt(text, { attachments });
    const prior = this.requests.get(requestId);
    if (prior) {
      if (prior.kind !== "queue" || prior.fingerprint !== queueFingerprint(prepared, opts.references)) throw new AcpError("requestId already used with different input or operation", "request_conflict");
      if (!prior.receipt) throw new AcpError("Previous queue admission outcome unknown; not resent", "request_outcome_unknown");
      return { ...prior.receipt, deduplicated: true };
    }
    if (this.closed) throw new AcpError("ACP 会话已关闭", "closed");
    if (this.status !== "ready" && this.status !== "prompting") throw new AcpError(this.lastError || "ACP 会话尚未就绪", this.status === "error" ? "session_error" : "not_ready");
    if ([...this.requests.values()].filter(r => r.kind === "queue").length >= MAX_QUEUE_REQUESTS) throw new AcpError("Queue request deduplication capacity reached; use a new Session", "queue_request_limit");
    this._enqueueTurn(text, { attachments, requestId, requestKind: "queue", references: opts.references });
    return { ...this.requests.get(requestId).receipt };
  }

  /** Removal is synchronous with dequeue; it can never cancel an active turn. */
  async removeQueued(target) {
    this._guardFork();
    const requestId = String(typeof target === "string" ? target : target?.targetRequestId || "");
    if (!requestId) throw new AcpError("targetRequestId is required", "bad_request");
    if (this.queuedPromotion?.requestId === requestId) throw new AcpError("This queued message is already being injected", "queue_promotion_in_progress");
    const prior = this.requests.get(requestId);
    if (prior?.removalResult) return { ...prior.removalResult, deduplicated: true };
    const index = this.turnQueue.findIndex(turn => turn.requestId === requestId);
    if (index < 0) {
      if (this.activeTurn?.requestId === requestId || prior?.submitted || prior && prior.status !== "pending") throw new AcpError("Message has already started or settled; active work was not cancelled", "queue_already_started");
      throw new AcpError("Queued message not found", "queue_not_found");
    }
    const [turn] = this.turnQueue.splice(index, 1);
    const result = { removed: true, outcome: "removed", targetRequestId: requestId, requestId, turnId: turn.id };
    if (prior) { prior.status = "removed"; prior.removalResult = result; }
    this._finishTurn(turn, { stopReason: "cancelled" });
    this._queueChanged();
    return result;
  }

  /** Rewrite one still-queued turn in place; identity and FIFO position never change. */
  async updateQueued(target) {
    this._guardFork();
    const targetRequestId = String(typeof target === "string" ? target : target?.targetRequestId || "");
    if (!targetRequestId) throw new AcpError("targetRequestId is required", "bad_request");
    if (this.queuedPromotion?.requestId === targetRequestId) throw new AcpError("This queued message is already being injected", "queue_promotion_in_progress");
    const prior = this.requests.get(targetRequestId);
    const value = String(target?.text ?? "");
    const valueDigest = createHash("sha256").update(value).digest("hex");
    if (prior?.updateResult && prior.updateDigest === valueDigest) return { ...prior.updateResult, deduplicated: true };
    const index = this.turnQueue.findIndex(turn => turn.requestId === targetRequestId);
    if (index < 0) {
      if (this.activeTurn?.requestId === targetRequestId || prior?.submitted || prior && prior.status !== "pending") throw new AcpError("Message has already started or settled; active work was not changed", "queue_already_started");
      throw new AcpError("Queued message not found", "queue_not_found");
    }
    const turn = this.turnQueue[index];
    const prepared = this.preparePrompt(value, { attachments: turn.sourceAttachments || [] });
    const bytes = Buffer.byteLength(JSON.stringify(prepared.prompt));
    const otherBytes = this.turnQueue.reduce((sum, item) => sum + (item === turn ? 0 : item.queueBytes), 0);
    if (bytes + otherBytes > MAX_QUEUED_BYTES) throw new AcpError("Message queue capacity reached; the queued message was not changed", "queue_full");
    Object.assign(turn, { value: prepared.value, prompt: prepared.prompt, content: prepared.content, attachments: prepared.attachments, queueBytes: bytes });
    const result = { updated: true, targetRequestId, requestId: targetRequestId, turnId: turn.id };
    if (prior) { prior.updateResult = result; prior.updateDigest = valueDigest; }
    this._emit({ type: "user_message", text: prepared.value, content: prepared.content, attachments: prepared.attachments, turnId: turn.id, requestId: turn.requestId, delivery: "queued", steering: false, queued: true });
    this._queueChanged();
    return result;
  }

  /** Inject a queued turn into the active turn. Never cancels or starts a new turn. */
  async promoteQueued(target) {
    this._guardFork();
    const targetRequestId = String(typeof target === "string" ? target : target?.targetRequestId || "");
    if (!targetRequestId) throw new AcpError("targetRequestId is required", "bad_request");
    const prior = this.requests.get(targetRequestId);
    if (prior?.promotionResult) return { ...prior.promotionResult, deduplicated: true };
    if (this.queuedPromotion) {
      if (this.queuedPromotion.requestId === targetRequestId && this.queuedPromotion.promise) {
        // Claude's automatic later injection may already be steering this exact
        // message. Join it instead of reporting a duplicate promotion failure.
        const joined = await this.queuedPromotion.promise;
        if (joined?.outcome === "injected") {
          this._emit({ type: "steering_result", requestId: targetRequestId, ...joined });
          return { promoted: true, outcome: "injected", steering: true,
            targetRequestId, requestId: targetRequestId, turnId: joined.turnId, deduplicated: true };
        }
        throw new AcpError("Queued message was not injected; it remains queued", joined?.outcome === "promptRequired" ? "queue_awaiting_turn" : "queue_not_injected");
      }
      throw new AcpError("A queued message promotion is already in progress", "queue_promotion_in_progress");
    }
    const index = this.turnQueue.findIndex(turn => turn.requestId === targetRequestId);
    if (index < 0) {
      if (this.activeTurn?.requestId === targetRequestId || prior?.submitted || prior && prior.status !== "pending") throw new AcpError("Message has already started or settled", "queue_already_started");
      throw new AcpError("Queued message not found", "queue_not_found");
    }
    const turn = this.turnQueue[index];
    if (turn.references) throw new AcpError("A message that refers to other conversations is not injected into the running turn; it is sent as a message of its own after this turn", "reference_not_steered");
    const active = this.activeTurn;
    if (!active || active.settled || active.completionReceived || this.status !== "prompting" || this.cancelling || this.closed) throw new AcpError("No active turn is available for immediate steering; the message remains queued", "queue_awaiting_turn");
    // Validation is pure and happens before any mutation or identity retention.
    const wire = prepareSteeringPrompt(turn.prompt, this.capabilities, this.agent);
    if (typeof this.controller?.steer !== "function") throw new AcpError("Adapter does not support native steering; the message remains queued", "steering_unsupported");
    this.queuedPromotion = { requestId: targetRequestId };
    active.steerAbort ||= deferred();
    active.steerAbort.promise.catch(() => {});
    active.steers ||= new Set();
    try {
      const promise = this._steer(turn, wire, targetRequestId, active);
      active.steers.add(promise);
      promise.finally(() => active.steers.delete(promise)).catch(() => {});
      const result = await promise;
      if (result.outcome !== "injected") return result;
      // Drain was blocked while awaiting the ACK, so the target cannot have
      // started independently. Another explicit Remove may still win.
      const current = this.turnQueue.findIndex(item => item.requestId === targetRequestId);
      if (current >= 0) {
        this.turnQueue.splice(current, 1);
        this.pendingTurns = Math.max(0, this.pendingTurns - 1);
        turn.settled = true; turn.completionReceived = true;
        turn.resolve({ turnId: active.id, requestId: targetRequestId, stopReason: "injected", outcome: "injected" });
        this._queueChanged();
      }
      const promoted = { promoted: true, outcome: "injected", steering: true, targetRequestId, requestId: targetRequestId, turnId: active.id };
      if (prior) { prior.status = "completed"; prior.submitted = true; prior.promotionResult = promoted; }
      this._emit({ type: "steering_result", requestId: targetRequestId, ...result });
      return promoted;
    } finally {
      this.queuedPromotion = null;
      this._drainTurns();
    }
  }

  async command(name, input = "") {
    const key = String(name || "").replace(/^\//, "");
    const command = this.commands.find(c => c.name.replace(/^\//, "") === key);
    if (!command) throw new AcpError("Command not advertised: " + key, "command_unsupported");
    if (/\r|\n/.test(key)) throw new AcpError("Invalid command", "bad_request");
    return await this.prompt("/" + key + (input ? " " + String(input) : ""));
  }

  async steer(text, opts = {}) {
    this._guardFork();
    if (opts.references) throw new AcpError("A message that refers to other conversations cannot be steered into a running turn; queue it as a message of its own", "reference_not_steered");
    const requestId = String(opts.requestId || randomUUID());
    if (requestId.length > 200) throw new AcpError("requestId is too long", "bad_request");
    const prepared = this.preparePrompt(text, { attachments: JSON.parse(JSON.stringify(opts.attachments || [])) });
    const fingerprint = queueFingerprint(prepared);
    const prior = this.requests.get(requestId);
    if (prior && (prior.kind !== "steer" || prior.fingerprint !== fingerprint)) throw new AcpError("requestId already used with different input or operation", "request_conflict");
    const replay = this._requestReplay(requestId, "steer");
    if (replay) {
      const result = await replay;
      if (result.outcome === "injected") this._emit({ type: "request_ack", requestId, turnId: result.turnId, delivery: "steered", deduplicated: true });
      return { ...result, deduplicated: true };
    }
    const turn = this.activeTurn;
    if (this.steeringUncertain) throw new AcpError("Previous steering outcome is unknown; not resent", "steering_unknown");
    if (!turn || turn.settled || turn.completionReceived || this.status !== "prompting" || this.cancelling || this.closed) throw new AcpError("当前没有进行中的 turn", "no_active_turn");
    // Pure validation must happen before retaining an operation identity.
    const wire = prepareSteeringPrompt(prepared.prompt, this.capabilities, this.agent);
    if (typeof this.controller?.steer !== "function") throw new AcpError("Adapter does not support native steering", "steering_unsupported");
    if ([...this.requests.values()].filter(r => r.kind === "steer").length >= MAX_QUEUE_REQUESTS) throw new AcpError("Steering request deduplication capacity reached; use a new Session", "steering_request_limit");
    turn.steerAbort ||= deferred();
    turn.steerAbort.promise.catch(() => {});
    turn.steers ||= new Set();
    const promise = this._steer(prepared, wire, requestId, turn);
    turn.steers.add(promise);
    promise.finally(() => turn.steers.delete(promise)).catch(() => {});
    this.requests.set(requestId, { requestId, kind: "steer", fingerprint, turnId: turn.id, status: "pending", promise });
    promise.then(result => {
      this.requests.set(requestId, { requestId, kind: "steer", fingerprint, turnId: turn.id, status: "completed", result });
      this._emit({ type: "steering_result", requestId, ...result });
    }, error => {
      this.requests.set(requestId, { requestId, kind: "steer", fingerprint, turnId: turn.id, status: "unknown" });
      this._emit({ type: "steering_result", requestId, turnId: turn.id, outcome: "unknown", message: String(error.message || error) });
    });
    return await promise;
  }

  async _steer(prepared, wire, requestId, turn, options = {}) {
    const turnId = turn.id;
    let result;
    try {
      result = await withTimeout(Promise.race([this.controller.steer(wire, { priority: options.priority || "now", ...(this.agent === "claude" ? { idempotencyKey: requestId || randomUUID() } : {}) }), turn.steerAbort.promise]), Number(this.opts.steerTimeoutMs) > 0 ? Number(this.opts.steerTimeoutMs) : 30000, "ACP steering");
    } catch (error) {
      turn.steeringUnknown = this.steeringUncertain = true;
      throw new AcpError("Steering outcome unknown; not resent: " + String(error.message || error), "steering_unknown");
    }
    if (turn.settled) {
      turn.steeringUnknown = this.steeringUncertain = true;
      throw new AcpError("Turn ended before steering acknowledgement; not resent", "steering_unknown");
    }
    if (result?.outcome === "injected") {
      this._emit({ type: "user_message", text: prepared.value, content: prepared.content, attachments: prepared.attachments, turnId, requestId, delivery: "steered", steering: true });
      return { outcome: "injected", steering: true, turnId, requestId };
    }
    // A known non-injection is not permission to execute a new turn. The caller
    // retains its draft and may explicitly choose queue with a new requestId.
    if (result?.outcome === "promptRequired") return { outcome: "promptRequired", steering: false, turnId, requestId };
    // The adapter answered definitively that it did not inject the message. Keep it queued, but do not freeze the
    // Session as if the outcome were unknown: a later turn can still send it, and the person can try again.
    if (result?.outcome === "failed") return { outcome: "failed", steering: false, turnId, requestId };
    turn.steeringUnknown = this.steeringUncertain = true;
    throw new AcpError("Steering outcome unknown; not resent", "steering_unknown");
  }

  async permission(args) {
    const a = args || {};
    const requestId = String(a.requestId == null ? "" : a.requestId);
    if (!requestId) throw new AcpError("缺少 requestId", "bad_request");
    const entry = this.broker.get(requestId);
    if (!entry) throw new AcpError("权限请求不存在或已处理: " + requestId, "permission_not_found");
    if (a.cancelled === true || a.optionId == null || a.optionId === "") {
      const ok = this.broker.cancel(requestId);
      if (ok) this._emit({ type: "permission_resolved", requestId, outcome: "cancelled" });
      return { requestId, outcome: "cancelled", ok };
    }
    const ok = this.broker.respond(requestId, String(a.optionId));
    if (!ok) throw new AcpError("optionId 不在该权限请求的可选列表中: " + String(a.optionId), "bad_option");
    this._emit({ type: "permission_resolved", requestId, optionId: String(a.optionId), outcome: "selected" });
    return { requestId, optionId: String(a.optionId), outcome: "selected", ok: true };
  }

  async cancel() {
    this._guardFork();
    if (this.closed) return { ok: false, error: "会话已关闭" };
    this.cancelling = true;
    if (this.activeTurn?.steers?.size) this.activeTurn.steeringUnknown = this.steeringUncertain = true;
    this.activeTurn?.steerAbort?.reject(new AcpError("Cancelled while awaiting steering acknowledgement", "steering_unknown"));
    const cancelledQueued = this._clearQueued();
    const cancelled = this.broker.cancelAll();
    this._cancelElicitations();
    if (cancelled) this._emit({ type: "permission_cancelled", count: cancelled });
    // Stopping a turn of the Agent's own sends the same `session/cancel` as for any turn. No prompt of this Host's
    // is in flight, so no answer is owed: the turn ends once the Agent was told, and should it go on anyway, its
    // next work opens a turn of its own again. A cancel that could not be sent cancelled nothing, and is not
    // recorded as one.
    const agentTurn = !this.activeTurn && this.agentTurn;
    try {
      const sent = this.activeTurn || agentTurn ? await this.controller.cancel() : false;
      if (agentTurn) this._endAgentTurn("cancelled");
      return { ok: true, sent, cancelledPermissions: cancelled, cancelledQueued };
    } catch (err) {
      if (agentTurn) this._endAgentTurn("error", { code: (err && err.code) || "acp_error", message: agentErrorText(err) });
      return { ok: false, error: agentErrorText(err), sent: false, cancelledPermissions: cancelled, cancelledQueued };
    } finally { this.cancelling = false; this._drainTurns(); }
  }

  // Withdraw the in-flight `session/prompt` request itself (ACP `$/cancel_request`)
  // without sending `session/cancel`. Only ACP v2 adapters expose this; an
  // inserted prompt is answered normally and its work continues.
  async cancelRequest() {
    this._guardFork();
    if (this.closed) return { ok: false, error: "会话已关闭" };
    if (typeof this.controller?.cancelPromptRequest !== "function") return { ok: true, sent: false };
    return { ok: true, sent: this.controller.cancelPromptRequest() };
  }

  async setConfig(configId, value) {
    this._guardFork();
    if (!this.controller || this.closed) throw new AcpError("会话尚未启动或已关闭", "not_ready");
    const id = String(configId || "");
    const option = this.config.configOptions.find(o => o.id === id);
    if (!option) throw new AcpError("Config option not advertised: " + id, "config_unsupported");
    if (option.type === "boolean" ? typeof value !== "boolean" : !flattenSelectOptions(option.options).some(o => o.value === String(value))) throw new AcpError("Config value not advertised", "bad_option");
    const modeOption = option.category === "mode" || ["mode", "permission_mode"].includes(id);
    if (modeOption && this.modeChanging) throw new AcpError("Mode change in progress", "mode_busy");
    if (modeOption) { this.modeChanging = true; this.permissionMode = "default"; }
    this.configChanging++;
    try {
      const response = await this.controller.setConfig(id, value);
      if (!Array.isArray(response?.configOptions)) throw new AcpError("Adapter did not confirm config change", "config_unconfirmed");
      this._emit({ type: "config", configId: id, value, configOptions: response.configOptions });
      return { configId: id, value, config: this.config, configOptions: this.config.configOptions, response: summarizeRaw(response) };
    } catch (error) {
      if (modeOption) this.permissionMode = "default";
      throw error;
    } finally { this.configChanging--; if (modeOption) this.modeChanging = false; }
  }

  _syncPermission(modeId) {
    const permission = Object.keys(PERMISSION_MODES).find(key => PERMISSION_MODES[key].includes(modeId)) || "default";
    this.permissionMode = permission;
    this.permissionStatus = { requested: this.requestedPermission, supported: true, applied: true, modeId, effective: permission };
  }

  async setMode(modeId) {
    this._guardFork();
    if (!this.controller || this.closed) throw new AcpError("会话尚未启动或已关闭", "not_ready");
    if (this.modeChanging) throw new AcpError("Mode change in progress", "mode_busy");
    const requested = String(modeId || "");
    const id = resolvePermissionMode(requested, this.config.modes);
    if (!id || typeof this.controller.setMode !== "function") {
      this.permissionMode = "default"; // unsupported exit requests still revoke Host bypass
      this.permissionStatus = { requested, supported: false, applied: false, effective: this.permissionMode };
      throw new AcpError("Adapter does not advertise mode: " + requested, "mode_unsupported");
    }
    this.modeChanging = true; // disable Host auto-approval immediately, including while leaving bypass
    const prior = this.permissionMode;
    this.permissionMode = "default";
    try {
      const response = await this.controller.setMode(id);
      this.requestedPermission = PERMISSION_MODES[requested] ? requested : (Object.keys(PERMISSION_MODES).find(key => PERMISSION_MODES[key].includes(id)) || "default");
      // The mode entry is a journal append and a durable record, like the Session's own entry: one turn when the runtime gives one.
      await (this.opts.inTurn || (work => work()))(() => this._emit({ type: "mode", currentModeId: id, config: this.config }));
      return { modeId: id, permission: this.permissionMode, permissionStatus: this.permissionStatus, config: this.config, response: summarizeRaw(response) };
    } catch (error) {
      // An ambiguous failure must not restore bypass auto-approval.
      this.permissionMode = "default";
      this.permissionStatus = { requested, supported: true, applied: false, effective: "default", previous: prior };
      throw error;
    } finally { this.modeChanging = false; }
  }

  state() {
    const lifecycle = this.alive ? "active" : (this.status === "error" ? "error" : (this.status === "closed" ? "closed" : (this.status === "detached" ? "detached" : "idle")));
    return {
      id: this.id,
      sessionId: this.sessionId,
      dshSessionId: this.dshSessionId,
      agent: this.agent,
      agentLabel: this.def ? this.def.label : this.agent,
      profileId: String(this.profile.id || this.opts.profileId || ""),
      cwd: this.cwd,
      remotePath: this.remotePath,
      runtimeTransport: "remote",
      configuredRemotePath: this.configuredRemotePath,
      remoteRuntimeDir: this.remoteRuntimeDir,
      executionBoundary: "remote-adapter-and-agent",
      permission: this.permissionMode,
      permissionStatus: this.permissionStatus,
      workspaceId: this.workspaceId,
      runtimeMode: this.runtimeMode,
      ...(this.runtimeMode === "host" ? { interruptedTurn: this.interruptedTurn || null } : {}),
      generation: this.generation,
      cursor: { generation: this.generation, seq: this.eventSeq },
      commands: this.commands,
      persistenceError: this.persistenceError,
      status: this.status,
      lifecycle,
      detached: this.status === "detached",
      resumable: !this.alive && !!this.sessionId && this.status !== "closed",
      alive: this.alive,
      busy: this.busy,
      pendingTurns: this.pendingTurns,
      queuedMessages: this.queuedMessages(),
      steeringUncertain: !!this.steeringUncertain,
      forking: this.forking,
      title: this.title, titleStatus: this.titleStatus,
      forkOrigin: this.forkOrigin, forkOperation: this.forkOperation,
      side: this.side,
      config: this.config,
      agentState: this.agentState,
      agentStateStopReason: this.agentStateStopReason,
      agentStateBackground: this.agentStateBackground,
      capabilities: this.capabilities,
      pendingPermissions: this.broker.list(),
      pendingElicitations: [...this.pendingElicitations.values()].map(entry => entry.event),
      bufferedEvents: this.events.length,
      lastError: this.lastError,
      lastErrorCode: this.lastErrorCode ?? null,
      lastErrorReason: this.lastErrorReason || null,
      createdAt: this.createdAt,
      startedAt: this.startedAt
    };
  }

  /** 只停当前 turn（session/cancel），不关闭会话、不移除绑定。 */
  async stop() {
    const r = await this.cancel();
    return Object.assign({}, r, {
      stopped: true,
      closed: false,
      id: this.id,
      dshSessionId: this.dshSessionId,
      status: this.status
    });
  }

  async dispose() {
    this._guardFork();
    if (this.closed) return;
    this.closed = true;
    this.status = "detached";
    this._captureHostInterruption("host_disposed");
    this.broker.cancelAll();
    this._cancelElicitations();
    this._clearQueued("Runtime shutdown");
    this._closeControlListeners();
    if (this.activeTurn) this._finishTurn(this.activeTurn, null, new AcpError("Runtime shutdown; remote outcome unknown", "runtime_shutdown"));
    this._endAgentTurn("detached");
    if (this.controller) {
      await this.controller.dispose();
    }
    // The lifecycle entry is a journal append and a durable record written in full: several milliseconds of synchronous
    // file work. Sessions let go together — a Host stopping with twenty attached, or as many released at once — each write
    // theirs in a turn of the event loop of its own (the runtime gives that turn as `inTurn`), so that the loop is held
    // for one Session's writing and never for all of them in a row.
    await (this.opts.inTurn || (work => work()))(() => this._emit({ type: "lifecycle", status: "detached" }));
    this.subscribers.clear();
    this.turnLifecycleSubscribers.clear();
  }

  async close() {
    this._guardFork();
    if (this.closed) return;
    this.closed = true;
    this.status = "closed";
    this.broker.cancelAll();
    this._cancelElicitations();
    this._clearQueued("Session closed");
    this._closeControlListeners();
    if (this.activeTurn) this._finishTurn(this.activeTurn, null, new AcpError("Session closed", "cancelled"));
    this._endAgentTurn("closed");
    try { if (this.controller) await this.controller.close(); } finally { this.subscribers.clear(); this.turnLifecycleSubscribers.clear(); }
  }
}

/**
 * createAcpRuntime({ getProfile, storePath, ... })
 *   getProfile(profileId) 由 Host 提供（用于 resume 时取连接配置）。
 *   createSession 可注入（测试用）；默认 new AcpSession()。
 */
// A release emits only this payload plus the normal, scalar event envelope.
// An observer must never turn arbitrary remote content into local history.
const DETACHED_EVENT_FIELDS = new Set(["type", "status", "seq", "eventVersion", "generation", "ts",
  "agent", "agentLabel", "sessionId", "dshSessionId", "model", "mode", "reasoningEffort"]);
function isDetachedEvent(event, record, headSeq) {
  return event?.type === "lifecycle" && event.status === "detached" && event.eventVersion === ACP_EVENT_VERSION &&
    event.generation === record.generation && event.seq === headSeq && Number.isFinite(event.ts) && event.ts > 0 &&
    Object.keys(event).every(key => DETACHED_EVENT_FIELDS.has(key)) &&
    ["agentLabel", "model", "mode", "reasoningEffort"].every(key => event[key] == null || typeof event[key] === "string") &&
    (event.agent === undefined || event.agent === record.agent) &&
    (event.sessionId === undefined || event.sessionId === record.sessionId) &&
    // The owner envelope predates a local bind, or uses the current Session on wake.
    (event.dshSessionId === undefined || event.dshSessionId === record.dshSessionId ||
      event.dshSessionId === record.remoteExecution.binding.dshSessionId);
}

export function createAcpRuntime(options) {
  const o = options || {};
  const sessions = new Map();
  const store = o.store || new AcpStore({ storePath: o.storePath, ...o.metadata });
  const turnLedger = createTurnLedger({ store });
  const locks = new Map();
  const parentContext = new Map();
  const remoteActions = new Map();
  let shuttingDown = false;
  const makeSession = o.createSession || (args => new AcpSession(args));
  // A Session's journal and record are written and read synchronously, many milliseconds of file work a Session: the
  // lifecycle entry and the record when it is let go, the record once more with the reason, its journal tail and ledger when
  // it is resumed, its own entry and the record when it starts. Sessions are let go, resumed and started together — a Host
  // stopping with twenty attached, as many released or opened at once — and each of these steps then takes a turn of the
  // event loop of its own, one Session at a time, so the loop (every page, stream and timer of the Host) waits for one
  // Session's file work and never for all of it in a row. What waits on a transport is not in a turn and stays as it was.
  let turn = Promise.resolve();
  function inTurn(work) {
    const result = turn.then(async () => { await new Promise(resolve => setImmediate(resolve)); return work(); });
    turn = result.catch(() => {});
    return result;
  }

  function locked(key, operation) {
    if (shuttingDown) return Promise.reject(new AcpError("Runtime is shutting down", "runtime_shutdown"));
    const before = locks.get(key) || Promise.resolve();
    const result = before.catch(() => {}).then(() => {
      if (shuttingDown) throw new AcpError("ACP runtime is shutting down", "runtime_shutdown");
      return operation();
    });
    locks.set(key, result);
    result.finally(() => {
      if (locks.get(key) === result) locks.delete(key);
      // Metadata observers cannot change operation outcomes or Agent lifetime.
      try { o.onActivity?.(); } catch {}
    }).catch(() => {});
    return result;
  }
  function remoteAction(fn, args = {}, approval) {
    if (shuttingDown) return Promise.reject(new AcpError("Runtime is shutting down", "runtime_shutdown"));
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    args.signal?.addEventListener("abort", onAbort, { once: true });
    if (args.signal?.aborted) controller.abort();
    const promise = Promise.resolve().then(() => fn({ ...o, ...args, signal: controller.signal }, approval));
    remoteActions.set(controller, promise);
    promise.finally(() => { remoteActions.delete(controller); args.signal?.removeEventListener("abort", onAbort); }).catch(() => {});
    return promise;
  }
  function lockKey(id, args = {}) {
    const bound = args.dshSessionId || sessions.get(String(id))?.dshSessionId || store.get(id)?.dshSessionId;
    return bound ? "binding:" + bound : "session:" + String(id);
  }
  function recordOf(session) {
    return {
      id: session.id, profileId: String(session.profile?.id || session.opts?.profileId || ""),
      workspaceId: session.workspaceId,
      runtimeMode: session.runtimeMode || "remote",
      recordVersion: 3, agent: session.agent, cwd: session.cwd,
      remotePath: session.remotePath, agentPath: session.agentPath || "",
      remoteRuntimeDir: session.remoteRuntimeDir, configuredRemotePath: session.configuredRemotePath,
      sessionId: session.sessionId, dshSessionId: session.dshSessionId || "",
      permission: session.permissionMode,
      requestedPermission: session.requestedPermission, permissionStatus: session.permissionStatus,
      config: session.config, commands: session.commands, capabilities: session.capabilities,
      title: session.title, titleStatus: session.titleStatus,
      forkOrigin: session.forkOrigin, forkOperation: session.forkOperation,
      side: session.side,
      generation: session.generation, eventSeq: session.eventSeq, protocol: session.protocol,
      ...(session.remoteExecution ? { remoteExecution: session.remoteExecution, queuedMessages: session.state().queuedMessages } : {}),
      ...(session.runtimeMode === "host" && session.interruptedTurn ? { interruptedTurn: session.interruptedTurn } : {}),
      ...(session.nativeAdmissions ? { nativeAdmissions: [...session.nativeAdmissions].map(([requestId, content]) => ({ requestId, content, ...(session.nativeAdmissionFingerprints?.has(requestId) ? { fingerprint: session.nativeAdmissionFingerprints.get(requestId) } : {}) })) } : {}),
      requests: retainedRequests([...session.requests.values()]).map(({ promise, ...request }) => request),
      createdAt: session.createdAt, updatedAt: Date.now()
    };
  }
  function activeByDsh(id) {
    return [...sessions.values()].find(s => s.alive && s.dshSessionId === String(id)) || null;
  }
  function sameBinding(session, args) {
    const profileId = String(session.profile?.id || session.profileId || "");
    return profileId === String(args.profile?.id || args.profileId || "") &&
      normalizeAgent(session.agent) === normalizeAgent(args.agent || "claude") &&
      (!args.remoteRuntimeDir || session.remoteRuntimeDir === args.remoteRuntimeDir) &&
      String(session.cwd || "") === String(args.cwd || "") &&
      (!args.remotePath || session.remotePath === args.remotePath || session.configuredRemotePath === args.remotePath) &&
      (!args.agentPath || session.agentPath === args.agentPath) &&
      (!args.workspaceId || session.workspaceId === args.workspaceId) &&
      (!args.permission || session.requestedPermission === args.permission) &&
      (!args.modeId || session.config?.mode === args.modeId) &&
      (!args.model || session.config?.model === args.model);
  }
  function conflict(existing) {
    const err = new AcpError("Binding configuration differs; explicitly replace or resume existing history", "binding_conflict");
    err.activeId = existing.id;
    return err;
  }
  function build(args) {
    if (shuttingDown) throw new AcpError("ACP runtime is shutting down", "runtime_shutdown");
    const session = makeSession({ ...o, ...args, eventStore: store,
      // A derived state frame may be coalesced by the store (checkpoint); every other
      // persistence is a commit that returns only once the record is durable.
      persistMetadata(session, opts) {
        const persist = opts?.critical === false && store.checkpoint ? store.checkpoint : store.upsert;
        persist.call(store, recordOf(session));
      },
      // Canonical broker events keep their original sequence. The facade advances
      // its replay cursor only after this append has succeeded.
      // Canonical events take the store's small batch; the promise resolves once the batch is on disk.
      persistCanonicalEvent(event, session) { return store.appendEvents(session.id, [event]); },
      onCanonicalEvent(event, session) { o.onEvent?.(event, session); },
      onEvent(event, session) {
        store.appendEvent(session.id, event);
        if (!store.get(session.id) || ["session", "config", "mode", "commands", "lifecycle", "user_message", "queue_snapshot", "stop", "steering_result", "title", "session_info"].includes(event.type)) store.upsert(recordOf(session));
        o.onEvent?.(event, session);
      },
      inTurn,
    });
    return session;
  }
  async function detach(id, reason) {
    const session = sessions.get(String(id));
    if (!session) return { ok: !!store.get(id), detached: !!store.get(id), id: String(id) };
    // The Session's own letting go writes synchronously too — a durable facade persists its record before its link closes —
    // so Sessions let go together each start in a turn of their own; what they then wait for is not in the turn.
    await inTurn(() => {});
    await session.dispose();
    await inTurn(() => store.upsert({ ...recordOf(session), detachedReason: String(reason || "shutdown") }));
    sessions.delete(String(id));
    return { ok: true, detached: true, closed: false, id: String(id), dshSessionId: session.dshSessionId || "" };
  }
  async function resumeUnlocked(id, args = {}, observe) {
    const key = String(id);
    const live = sessions.get(key);
    if (live?.alive) return live;
    if (live) await detach(key, "resume");
    const record = store.get(key);
    if (!record) throw new AcpError("未找到可 resume 的 ACP 会话: " + key, "session_not_found");
    if (record.closedAt || record.remoteExecution?.taskStatus === "closed") throw new AcpError("Remote session is permanently closed; its history remains readable", "session_closed");
    if (!record.sessionId && !record.remoteExecution) throw new AcpError("ACP record has no remote session to resume", "session_not_resumable");
    const active = record.dshSessionId && activeByDsh(record.dshSessionId);
    if (active && active.id !== key) throw conflict(active);
    const profile = args.profile || (o.getProfile ? await o.getProfile(record.profileId) : null);
    if (!profile) throw new AcpError("连接配置已删除，无法 resume: " + record.profileId, "profile_missing");
    // Oversized pre-compression journals become immutable on their first new
    // append. Compact that base in the background while resume and new events
    // continue through the independent hot tail; failure never blocks recovery.
    if (typeof store.compactBase === "function") void store.compactBase(key).catch(error => {
      try { o.logger?.warn?.("Legacy ACP journal compaction failed: %s", error.message); } catch {}
    });
    // The journal tail and the ledger are read from disk before the Session is built: synchronous reads of several
    // milliseconds each, taken in a turn of the event loop when Sessions are resumed together, as their writes are.
    const history = await inTurn(() => store.readEvents(key, { tail: true, limit: o.maxEvents || MAX_EVENTS }));
    // A legacy durable owner cannot tell the replacement facade which turn is
    // active. Recover that identity from canonical boundaries, not from busy:
    // the ledger is indexed by turns, so a long turn does not force a replay of
    // all its output. A new owner's explicit snapshot still wins below.
    const hostRuntime = record.runtimeMode === "host";
    let activeTurn = null;
    if (record.remoteExecution || hostRuntime) {
      const { events } = await inTurn(() => turnLedger.boundaries(key));
      for (const event of events) {
        if (event.type === "turn_start" && event.initiator !== "agent" && event.submitted !== false && typeof event.turnId === "string" && event.turnId) {
          activeTurn = { id: event.turnId, requestId: typeof event.requestId === "string" && event.requestId ? event.requestId : null, submitted: event.submitted !== false, settled: false, completionReceived: false };
        } else if (event.type === "stop" && activeTurn?.id === event.turnId) activeTurn = null;
      }
    }
    const session = build({ ...record, ...args, id: key, profile,
      permission: record.requestedPermission,
      modeId: args.modeId || record.config?.mode,
      model: args.model || record.config?.model,
      resumeSessionId: record.sessionId, history,
      ...(record.remoteExecution ? { activeTurn } : {}) });
    sessions.set(key, session);
    if (hostRuntime && activeTurn) {
      const info = interruptedTurnInfo(history.events, activeTurn);
      session.activeTurn = { ...activeTurn, reject() {}, resolve() {} };
      session.interruptedTurn = info;
      session.restoredInterruption = info;
      session.markInterrupted();
    }
    // Request-local observer, deliberately not part of build args or the remote bootstrap.
    await session.start(observe);
    await inTurn(() => store.upsert(recordOf(session)));
    return session;
  }
  const runtime = {
    store, sessions, turnLedger,
    ...createForkActions({ sessions, store, build, recordOf, locked, lockKey }),
    sideChats: createSideChats({ sessions, store, build, locked, recordOf, getProfile: id => (o.getProfile ? o.getProfile(id) : null), runtime: () => runtime }),
    async reconcileDetachedSleep(record, evidence) {
      if (!record?.id || evidence?.kind !== "sleeping") return false;
      const { id } = record, { id: ownerId, epoch, generation, headSeq, sleptAt } = evidence;
      const event = evidence.detachment === undefined ? undefined : { ...evidence.detachment };
      try {
        return await locked(lockKey(id), async () => {
          const current = store.get(id), locator = current?.remoteExecution, cursor = current?.eventSeq;
          const hasFacade = () => sessions.has(id) || record.dshSessionId && activeByDsh(record.dshSessionId);
          if (!locator || hasFacade() || !isDeepStrictEqual(current, record) || current.closedAt ||
              ["closing", "closed"].includes(current.status) ||
              !current.sessionId || !["ready", "detached"].includes(locator.taskStatus) || locator.sleeping === true ||
              locator.outcome === "unknown" || locator.persistenceError || locator.busy || locator.pendingTurns ||
              current.queuedMessages?.length || current.nativeAdmissions?.some(admission => admission.content !== undefined) ||
              current.requests.some(request => !["completed", "removed"].includes(request?.status))) return false;
          if (locator.protocol !== "dsh-acp-broker/1" || !locator.id || !locator.token || !locator.epoch ||
              locator.binding?.generation !== current.generation || generation !== current.generation ||
              ownerId !== locator.id || epoch !== locator.epoch || locator.lastRemoteSeq !== cursor ||
              !Number.isSafeInteger(headSeq) || headSeq < 0 ||
              sleptAt !== undefined && (!Number.isSafeInteger(sleptAt) || sleptAt < 0)) return false;
          if (event === undefined ? headSeq !== cursor : headSeq !== cursor + 1 || !isDetachedEvent(event, current, headSeq)) return false;

          // Metadata may lag a successful append (crash or failed upsert). Read
          // the physical tail, not a forward page or the metadata cursor, and
          // recognize exactly the same event before finishing such a write.
          const stillCurrent = () => !shuttingDown && !hasFacade() && isDeepStrictEqual(store.get(id), current);
          const readTail = () => store.readEvents(id, { tail: true, limit: 2 });
          const atHead = (tail, seq) => tail.lastSeq === seq && (seq === 0 ? tail.events.length === 0 :
            tail.generation === current.generation && tail.events.at(-1)?.seq === seq &&
            tail.events.at(-1)?.generation === current.generation &&
            (tail.events.length === 1 || tail.events.at(-2).seq === seq - 1 && tail.events.at(-2).generation === current.generation));
          const hasDetachment = tail => atHead(tail, headSeq) && isDeepStrictEqual(tail.events.at(-1), event) &&
            tail.events.length === (cursor === 0 ? 1 : 2);
          if (event) {
            const tail = await inTurn(readTail);
            if (!stillCurrent()) return false;
            if (atHead(tail, cursor)) await store.appendEvents(id, [event]);
            else if (!hasDetachment(tail)) return false;
          }
          return await inTurn(() => {
            if (!stillCurrent()) return false;
            const tail = readTail();
            if (!(event ? hasDetachment(tail) : atHead(tail, cursor))) return false;
            store.upsert({ ...current, eventSeq: headSeq, updatedAt: Date.now(), remoteExecution: {
              ...locator, taskStatus: "detached", busy: false, pendingTurns: 0, lastRemoteSeq: headSeq,
              sleeping: true, sleepingEpoch: locator.epoch, sleepHeadSeq: headSeq,
              ...(sleptAt === undefined ? {} : { sleptAt }),
            } });
            return true;
          });
        });
      } catch {
        // Publication is best-effort. A later observation can retry against the
        // durable tail without appending an event that is already present.
        return false;
      }
    },
    async setTitle(id, title) {
      const live = sessions.get(String(id));
      if (live?.alive) return await live.setTitle(title);
      return locked(lockKey(id), async () => {
        const current = sessions.get(String(id));
        if (current?.alive) return await current.setTitle(title);
        const record = store.get(id);
        if (!record) throw new AcpError("Session not found", "session_not_found");
        if (record.closedAt || record.remoteExecution?.taskStatus === "closed") throw new AcpError("Remote session is closed", "session_closed");
        // A durable owner is the sole ACP client, including cold/archive rename.
        // Never initialize a second adapter for the same live remote task.
        if (record.remoteExecution) {
          const owner = await resumeUnlocked(id);
          return await owner.setTitle(title);
        }
        let controller, metadata;
        try {
          if (typeof title !== "string" || !title.trim()) throw new AcpError("Title must be a non-empty string", "bad_title");
          if (!record.sessionId) throw new AcpError("Record has no remote session identity", "session_not_resumable");
          if (!record.remotePath.startsWith("/") || /[\0\r\n]/.test(record.remotePath)) throw new AcpError("Stored remotePath must be absolute", "bad_remote_path");
          const profile = o.getProfile ? await o.getProfile(record.profileId) : null;
          if (!profile) throw new AcpError("Connection profile is unavailable", "profile_missing");
          // A metadata-only facade deliberately keeps its events out of the
          // conversation journal and never becomes an active runtime session.
          metadata = new AcpSession({ ...record, profile, permission: record.requestedPermission,
            startTimeoutMs: o.startTimeoutMs,
            persistMetadata(session) {
              store.upsert({ ...record, title: session.title, titleStatus: session.titleStatus, updatedAt: Date.now() });
            }
          });
          const launchSpec = buildRemoteAcpLaunchSpec({ profile, agent: record.agent, remotePath: record.remotePath, remoteRuntimeDir: record.remoteRuntimeDir, agentPath: record.agentPath, sshPath: o.sshPath });
          controller = await connectAcp({ sdk: o.sdk, spawn: o.spawn || nodeSpawn, protocol: record.protocol,
            env: { ...process.env, ...o.env }, launchSpec, profile, beforeSsh: o.beforeSsh,
            connectImpl: o.connectImpl, clientCapabilities: o.clientCapabilities,
            titleSessionId: record.sessionId,
            onPermission: async () => cancelledOutcome(),
            onElicitation: async () => ({ action: "decline" })
          });
          const ready = await withTimeout(controller.ready, metadata.startTimeoutMs, "ACP title initialize");
          metadata.controller = controller;
          metadata.capabilities = ready.capabilities || normalizeCapabilities(ready.initialize);
          metadata.status = "ready";
          return await metadata.setTitle(title);
        } catch (error) {
          const titleStatus = error.titleStatus || { outcome: "failed", previous: record.title ?? null, requested: title, error: String(error.message || error) };
          try { store.upsert({ ...record, title: record.title ?? null, titleStatus, updatedAt: Date.now() }); }
          catch (persistError) { titleStatus.persistenceError = String(persistError.message || persistError); }
          error.titleStatus = titleStatus;
          throw error;
        } finally {
          // Never session/close a cold/archived target, even after failure.
          try { await controller?.dispose(); } catch {}
          const latest = store.get(id);
          if (current && latest) { current.title = latest.title ?? null; current.titleStatus = latest.titleStatus; }
        }
      });
    },
    bindDshSession(id, dshSessionId) {
      return locked("binding:" + String(dshSessionId), async () => {
        const session = sessions.get(String(id));
        if (!session) throw new AcpError("Session not found", "session_not_found");
        session._guardFork();
        const binding = String(dshSessionId || "");
        if (!binding || session.dshSessionId && session.dshSessionId !== binding || [...sessions.values(), ...store.list()].some(s => s.id !== session.id && s.dshSessionId === binding)) throw new AcpError("DSH binding conflicts", "binding_conflict");
        const previous = session.dshSessionId;
        session.dshSessionId = binding;
        try { store.upsert(recordOf(session)); } catch (error) { session.dshSessionId = previous; throw error; }
        return session;
      });
    },
    probeRemote(args) { return remoteAction(probeRemoteAcp, args); },
    sessionOptions(args) { return remoteAction(opts => requestRemoteAcp(opts, { method: "session/options", useCwd: true }), args); },
    sessionList(args) { return remoteAction(opts => requestRemoteAcp(opts, { method: "session/list", params: protocolCwd => ({ cwd: protocolCwd, ...(args?.cursor ? { cursor: args.cursor } : {}) }) }), args); },
    sessionStatus(args) {
      if (typeof args?.sessionId !== "string" || !args.sessionId) return Promise.reject(new AcpError("sessionId is required", "bad_request"));
      return remoteAction(opts => requestRemoteAcp(opts, { method: "session/status", params: { sessionId: args.sessionId } }), args);
    },
    providers(args) { return remoteAction(opts => requestRemoteAcp(opts, { method: "providers/list", params: {} }), args); },
    authStatus(args) { return remoteAction(opts => requestRemoteAcp(opts, { method: "auth/status", params: {} }), args); },
    quotaStatus(args) { return remoteAction(opts => requestRemoteAcp(opts, { method: "quota/status", params: {} }), args); },
    agentCapabilities(args) { return remoteAction(opts => requestRemoteAcp(opts, { method: "capabilities" }), args); },
    watchControl(args, onEvent) { return remoteAction(opts => watchAgentControl(opts, { topics: args?.topics, onEvent }), args); },
    readSession(args) {
      if (typeof args?.sessionId !== "string" || !args.sessionId) return Promise.reject(new AcpError("sessionId is required", "bad_request"));
      const params = { sessionId: args.sessionId };
      if (args.filters && typeof args.filters === "object") params.filters = args.filters;
      if (typeof args.subagentSessionId === "string" && args.subagentSessionId) params.subagentSessionId = args.subagentSessionId;
      return remoteAction(opts => requestRemoteAcp(opts, { method: "_session/read", params }), args);
    },
    sessionDelete(args) {
      if (typeof args?.sessionId !== "string" || !args.sessionId) return Promise.reject(new AcpError("sessionId is required", "bad_request"));
      if ([...sessions.values()].some(session => session.alive && session.sessionId === args.sessionId)) {
        return Promise.reject(new AcpError("This remote session is active; close it before deleting", "session_active"));
      }
      return remoteAction(opts => requestRemoteAcp(opts, { method: "session/delete", params: { sessionId: args.sessionId } }), args);
    },
    preparationPlan(args) { return remoteAcpPreparationPlan({ ...o, ...args }); },
    prepareRemote(args, approval) { return remoteAction(prepareRemoteAcp, args, approval); },
    create(args = {}) {
      const id = args.id || newSessionId();
      return locked(lockKey(id, args), async () => {
        const a = { ...args, id, agent: normalizeAgent(args.agent || "claude") };
        let replacedId = "";
        if (a.dshSessionId) {
          const existing = activeByDsh(a.dshSessionId) || store.list().filter(r => r.dshSessionId === a.dshSessionId).sort((x, y) => y.createdAt - x.createdAt)[0];
          if (existing) {
            if (a.replace !== true) {
              if (!sameBinding(existing, a)) throw conflict(existing);
              const reused = existing.alive ? existing : await resumeUnlocked(existing.id, { profile: a.profile });
              reused.reused = true;
              reused.replacedId = "";
              return reused;
            }
            replacedId = existing.id;
            await detach(existing.id, "replaced"); // retain historical record + journal
          }
        }
        if (sessions.has(id) || store.get(id)) throw new AcpError("Session id already exists", "session_exists");
        const session = build(a);
        session.reused = false;
        session.replacedId = replacedId;
        sessions.set(session.id, session);
        await session.start();
        await inTurn(() => store.upsert(recordOf(session)));
        return session;
      });
    },
    resume(id, args = {}, observe) { return locked(lockKey(id), () => resumeUnlocked(id, args, observe)); },
    get(id) { return sessions.get(String(id || "")) || null; },
    findActive(id) { return activeByDsh(String(id || "")); },
    list(args) {
      const out = new Map();
      for (const record of store.list()) {
        // A side conversation is reached only through its main conversation, never by listing Sessions.
        if (record.side && args?.side !== true) continue;
        const live = sessions.get(String(record.id));
        // Private owner credentials and admitted native content never enter the
        // browser-facing cold record projection.
        const { remoteExecution, nativeAdmissions, ...publicRecord } = record;
        // The same public fields as publicRemoteExecution (lib/durable-session.js), for a cold record.
        const sleepFields = remoteExecution && !Object.hasOwn(remoteExecution, "wakeIntent") ? ["sleeping", "sleptAt"] : [];
        const publicExecution = remoteExecution ? Object.fromEntries(["protocol", "id", "epoch", "taskStatus", "busy", "pendingTurns", "lastRemoteSeq", ...sleepFields].filter(key => remoteExecution[key] !== undefined).map(key => [key, remoteExecution[key]])) : undefined;
        out.set(String(record.id), live ? { ...live.state(), persisted: true } : {
          ...publicRecord, ...(publicExecution ? { remoteExecution: publicExecution, transportState: "detached", remoteTaskStatus: publicExecution.taskStatus || "unknown" } : {}),
          runtimeTransport: "remote", agentLabel: ACP_AGENTS[record.agent].label,
          status: record.closedAt || remoteExecution?.taskStatus === "closed" ? "closed" : "detached",
          lifecycle: record.closedAt || remoteExecution?.taskStatus === "closed" ? "closed" : "detached", detached: true,
          resumable: !(record.closedAt || remoteExecution?.taskStatus === "closed") && (!!record.sessionId || !!remoteExecution), alive: false, busy: remoteExecution?.busy === true,
          ...(remoteExecution ? { pendingTurns: remoteExecution.pendingTurns || 0 } : {}), persisted: true,
          cursor: { generation: record.generation, seq: record.eventSeq || 0 }
        });
      }
      for (const [id, session] of sessions) if (!out.has(id) && !(session.side && args?.side !== true)) out.set(id, session.state());
      return [...out.values()].filter(s => args?.dshSessionId == null || s.dshSessionId === String(args.dshSessionId)).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    },
    events(id, cursor, opts = {}) {
      const live = sessions.get(String(id));
      if (live?.eventsSince) return live.eventsSince(cursor, opts);
      const record = store.get(id);
      if (!record) throw new AcpError("Session not found", "session_not_found");
      const c = readCursor(cursor);
      const reset = !!c.generation && c.generation !== record.generation;
      const page = store.readEvents(id, { sinceSeq: reset ? 0 : Number(c.seq) || 0, limit: opts.limit, tail: !!opts.tail || opts.beforeSeq != null, beforeSeq: opts.beforeSeq, turnWindow: opts.turnWindow });
      return { events: page.events, reset, hasMore: page.hasMore, hasEarlier: page.hasEarlier, oldestSeq: page.oldestSeq, cursor: { generation: page.generation || record.generation, seq: page.events.at(-1)?.seq || (reset ? 0 : Number(c.seq) || 0) } };
    },
    async eventsWithContext(id, cursor, opts = {}) {
      const page = runtime.events(id, cursor, opts);
      const contextEvents = await readParentContextEvents(store, id, page, parentContext);
      return contextEvents.length ? { ...page, contextEvents } : page;
    },
    async elicitation(id, args) {
      const session = sessions.get(String(id));
      if (!session) throw new AcpError("Session not found", "session_not_found");
      return await session.elicitation(args);
    },
    async stop(id) {
      const session = sessions.get(String(id));
      if (!session) throw new AcpError("未找到 ACP 会话", "session_not_found");
      return await session.stop();
    },
    shutdownSession(id, args = {}) {
      if (sessions.get(String(id))?.forking) return Promise.reject(new AcpError("Session fork is in progress", "fork_busy"));
      return locked(lockKey(id), () => detach(id, args.reason));
    },
    // The Host lets go of a Session for a stated reason, as before a rebuild,
    // without ending its remote task. This is the name the Host calls it by.
    detach(id, reason) {
      if (sessions.get(String(id))?.forking) return Promise.reject(new AcpError("Session fork is in progress", "fork_busy"));
      return locked(lockKey(id), () => detach(id, reason));
    },
    close(id, args = {}) {
      if (sessions.get(String(id))?.forking) return Promise.reject(new AcpError("Session fork is in progress", "fork_busy"));
      return locked(lockKey(id), async () => {
        const key = String(id), record = store.get(key);
        let session = sessions.get(key);
        const dshSessionId = session?.dshSessionId || record?.dshSessionId || "";
        const confirmed = !!(record?.closedAt || record?.remoteExecution?.taskStatus === "closed");
        // Deleting a cold locator is not proof that its remote owner stopped.
        if (!confirmed && record?.remoteExecution && (!session || !session.alive)) {
          const sleeping = record.remoteExecution;
          // A durable record without an epoch cannot safely resume: wake:false may otherwise start an owner.
          const durable = sleeping.protocol === 'dsh-acp-broker/1' || Object.hasOwn(sleeping, 'sleeping') || Object.hasOwn(sleeping, 'sleepingEpoch') || Object.hasOwn(sleeping, 'sleepHeadSeq');
          if (!sleeping.epoch && durable) {
            throw new AcpError("Remote closure cannot be confirmed without an owner epoch", "remote_close_unconfirmed");
          }
          session = await resumeUnlocked(key, { wake: false });
        }
        if (!confirmed && session) await session.close();
        if (!confirmed && !session && args.preserveHistory) throw new AcpError("Remote closure cannot be confirmed", "remote_close_unconfirmed");
        if (args.preserveHistory && (session || record)) {
          const closed = session ? recordOf(session) : record;
          store.upsert({ ...closed, closedAt: record?.closedAt || Date.now(), detachedReason: "explicit-close" });
          sessions.delete(key);
          return { ok: true, closed: true, removed: false, historyPreserved: true, dshSessionId };
        }
        sessions.delete(key);
        const removed = store.remove(key);
        return { ok: !!session || removed, closed: !!session || confirmed, removed, dshSessionId };
      });
    },
    async detachTransports() {
      shuttingDown = true;
      for (const controller of remoteActions.keys()) controller.abort();
      runtime.interruptForks?.();
      // Reject local waits before waiting on metadata/fork locks. This is not a
      // remote cancellation and keeps unknown operation identities recoverable.
      await Promise.allSettled([...sessions.values()].map(session => session.interruptLocalWaits?.()));
    },
    async shutdown() {
      await runtime.detachTransports();
      await Promise.allSettled([...remoteActions.values()]);
      await Promise.allSettled([...locks.values()]);
      const ids = [...sessions.keys()];
      const results = await Promise.allSettled(ids.map(id => detach(id, "runtime_shutdown")));
      const failed = results.find(r => r.status === "rejected");
      if (failed) throw failed.reason;
      // State frames coalesced until now are written before the runtime lets go of its store.
      await store.flush?.();
      return ids.length;
    },
    dispose() { return runtime.shutdown(); }
  };
  return runtime;
}
