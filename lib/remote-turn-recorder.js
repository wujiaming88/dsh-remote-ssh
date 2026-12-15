/** Record real external turns through DSH's public Session/projection contracts.
 * No native Agent is created or invoked. Only standard turn and user-message
 * events are appended; correlation lives in the standard stable message id.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { REMOTE_SESSION_PROJECTION_KEY } from './protocol.js';

const REMOTE_VIEW = Object.freeze({ remote: true });
const NATIVE_VIEW = Object.freeze({ remote: false });
const PREFIX = 'remote-acp-turn:';
const HOST_STOP_REASON = 'remote turn: cut off by the stop of this Host';
const MessageState = z.object({ turn: z.number().int().positive(), ended: z.boolean(), seq: z.number().int().nonnegative() }).strict();
// `unattributed`: native steps were seen in a turn that holds no message yet; they wait for that turn's first message.
// `application`: the application's own session-auto-resume service started this turn; it is nobody's native conversation.
const OpenTurn = z.object({
  turn: z.number().int().positive(), messageId: z.string().nullable(),
  unattributed: z.literal(true).optional(), application: z.literal(true).optional()
}).strict();
const ProjectionState = z.object({
  sessionId: z.string(),
  seeded: z.boolean(),
  lastTurn: z.number().int().nonnegative(),
  open: OpenTurn.nullable(),
  messages: z.record(z.string(), MessageState),
  foreign: z.boolean(),
}).strict();

function fail(code, message) {
  const error = new Error(message);
  error.name = 'RemoteTurnRecorderError';
  error.code = code;
  throw error;
}

/**
 * Why a remote turn ended without the recorder seeing its end, or was cut off by the Host's shutdown.
 * The application resumes, with its own native Agent, every Session whose latest turn ended `interrupted`
 * or was cancelled by Agent disposal (`aborted` + `disposed`): on DSH 0.3.0 those two markers mean "the
 * Harness stopped this turn" and are therefore never written for a remote turn. A hook cancellation that
 * names what happened is true of the native record and leaves the conversation to this plugin's own recovery.
 */
function unobservedEnd(detail) {
  return { kind: 'aborted', reason: { kind: 'hook', reason: `remote turn: ${detail}` } };
}

function hostStoppedTurns(session) {
  const turns = new Set();
  for (const event of session.snapshotEvents()) {
    const reason = event.type === 'turn/end' ? event.data?.reason : null;
    if (reason?.kind === 'aborted' && reason.reason?.kind === 'hook' && reason.reason.reason === HOST_STOP_REASON) turns.add(event.data.turn);
  }
  return turns;
}

function steeringIdentity(id, sessionId, acpId, turnId) {
  const identity = parseRemoteMessageId(id);
  return identity && identity[0] === sessionId && identity[1] === acpId && identity[2] === turnId && identity[3].startsWith('steer:') ? identity : null;
}

function remoteTurnActive(acp, turnId) {
  const turn = acp.activeTurn;
  return !!turn && turn.id === turnId && !turn.settled && !turn.completionReceived;
}

export function remoteMessageId(sessionId, acpId, turnId, suffix = '') {
  return PREFIX + Buffer.from(JSON.stringify([sessionId, acpId, turnId, suffix])).toString('base64url');
}

export function parseRemoteMessageId(id) {
  if (typeof id !== 'string' || !id.startsWith(PREFIX)) return null;
  try {
    const parts = JSON.parse(Buffer.from(id.slice(PREFIX.length), 'base64url').toString('utf8'));
    if (!Array.isArray(parts) || parts.length !== 4 || parts.some(value => typeof value !== 'string') || !parts[0] || !parts[1] || !parts[2]) return null;
    return parts;
  } catch { return null; }
}

/** Pure fold. The registry owns replay and checkpoint restoration. */
export const remoteTurnProjectionDefinition = {
  key: REMOTE_SESSION_PROJECTION_KEY,
  // 4: a turn that began and ended without a step or message (the refused step of an application auto-resume) no
  // longer makes the Session foreign. 3: a turn the application started by itself no longer does either.
  stateVersion: 4,
  stateSchema: ProjectionState,
  wire: {
    viewSchema: z.object({ remote: z.boolean() }).strict(),
    // Expose only the durable fact; counters, identities and content stay private.
    // Shared values preserve Object.is across later internal-only transitions.
    view: state => Object.keys(state.messages).some(id => parseRemoteMessageId(id)?.[3] === '') ? REMOTE_VIEW : NATIVE_VIEW,
  },
  init: header => ({ sessionId: String(header.id), seeded: header.isSeeded === true, lastTurn: 0, open: null, messages: {}, foreign: false }),
  apply(state, event) {
    const open = state.open;
    if (event.type === 'step/start') {
      if (open?.application || state.foreign) return state;
      // The application's session-auto-resume turn opens a step before it writes its first message: steps in a turn
      // that holds no message yet wait for that message to say whose turn this is.
      if (open?.messageId === null) return open.unattributed ? state : { ...state, open: { ...open, unattributed: true } };
      return { ...state, foreign: true };
    }
    if (event.type === 'turn/start') {
      const turn = event.data.turn;
      if (!Number.isSafeInteger(turn) || turn <= state.lastTurn) return { ...state, foreign: true };
      return { ...state, lastTurn: turn, open: { turn, messageId: null }, foreign: state.foreign || state.open !== null };
    }
    if (open?.application) {
      // Records of a turn the application started by itself are neither remote messages nor a native history of
      // the person's; the turn still counts, and it ends like any other.
      return event.type === 'turn/end' && event.data.turn === open.turn ? { ...state, open: null } : state;
    }
    if (event.type === 'user/message') {
      if (open?.messageId === null && event.data.source?.kind === 'session-auto-resume') return { ...state, open: { turn: open.turn, messageId: null, application: true } };
      const id = event.data.id;
      const identity = parseRemoteMessageId(id);
      if (!identity || (identity[0] !== state.sessionId && !state.seeded) || event.data.source.kind !== 'user') return { ...state, foreign: true };
      if (state.messages[id]) return state;
      if (!open || (identity[3] === '' && open.messageId !== null)) return { ...state, foreign: true };
      // A continuation after a Host-stop close starts with a steered message,
      // not a duplicate of the original base prompt. It remains remote-owned
      // and open for later steering and the eventual ACP stop.
      const attributed = open.messageId === null ? { turn: open.turn, messageId: id } : open;
      return { ...state, open: attributed, messages: { ...state.messages, [id]: { turn: open.turn, ended: false, seq: event.seq } } };
    }
    if (event.type === 'turn/end') {
      if (!open || open.turn !== event.data.turn) return { ...state, open: null, foreign: true };
      if (!open.messageId) {
        // A turn that holds no step and no message carries no conversation: the application's auto-resume was
        // cancelled before its first step. It ends the turn without making the Session foreign.
        return open.unattributed ? { ...state, open: null, foreign: true } : { ...state, open: null };
      }
      const messages = { ...state.messages };
      for (const [id, value] of Object.entries(messages)) if (value.turn === open.turn) messages[id] = { ...value, ended: true };
      return { ...state, open: null, messages };
    }
    return state;
  },
};

function promptBlocks(prompt) {
  const content = typeof prompt === 'string' ? [{ type: 'text', text: prompt }] : prompt;
  if (!Array.isArray(content)) fail('invalid_remote_content', 'Remote prompt content must be an array');
  return content;
}

function contentKey(content) {
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

function textContent(content) {
  return content.map(block => {
    if (block?.type !== 'text' || typeof block.text !== 'string') fail('native_content_admission_required', 'Non-text remote input requires native attachment admission before submission');
    return { type: 'text', text: block.text };
  });
}

function nativeContent(content) {
  if (!Array.isArray(content) || content.some(block => !block || !['text', 'image', 'file'].includes(block.type))) fail('invalid_native_content', 'Native content must contain admitted text/image/file blocks');
  if (content.some(block => block.type === 'text' ? typeof block.text !== 'string' : !block.attachment || typeof block.attachment !== 'object')) fail('invalid_native_content', 'Native image/file blocks require durable attachment references');
  return JSON.parse(JSON.stringify(content));
}

function endReason(event, error) {
  if (error?.code === 'runtime_shutdown') return unobservedEnd('cut off by the shutdown of the remote runtime');
  if (event.stopReason === 'cancelled') return { kind: 'aborted', reason: { kind: 'user' } };
  if (event.stopReason === 'end_turn' || event.stopReason === 'completed') return { kind: 'completed' };
  if (event.stopReason === 'max_tokens') return { kind: 'max-tokens' };
  if (event.stopReason === 'refusal') return { kind: 'blocked' };
  return { kind: 'error', error: { code: 'UNKNOWN', message: String(error?.message || `Remote turn ended: ${event.stopReason || 'unknown'}`) } };
}

export class RemoteTurnRecorder {
  static async create(options = {}) {
    if (typeof options.sessionProjections?.register !== 'function') fail('projection_required', 'RemoteTurnRecorder requires the public SessionProjectionRegistry');
    if (typeof options.sessions?.get !== 'function' || typeof options.sessions?.flush !== 'function') fail('session_store_required', 'RemoteTurnRecorder requires the public SessionStore for membership and durability');
    const handle = await options.sessionProjections.register(remoteTurnProjectionDefinition);
    return new RemoteTurnRecorder(handle, options);
  }

  constructor(handle, options = {}) {
    this.handle = handle;
    this.options = options;
    this.bindings = new Map();
    this.prepared = new WeakMap();
    this.passes = new Set();
    this.disposed = false;
  }

  /**
   * Reads the turn boundaries of the given journals in the background, in the order given, through the
   * recorder's own boundary source, so the first Session opened rarely waits on its read. The pass belongs
   * to the Host's lifetime: once `signal` aborts, `stop()` is called, or the recorder is disposed, the
   * read in flight finishes and no further journal is opened. One journal that cannot be read is not the
   * others. Returns the pass as the ledger's own prewarm does: a `stop()` whose `done` promise settles
   * once the pass has ended, either way.
   */
  prewarm(ids, signal) {
    let stopped = false;
    const boundaries = this.options.turnBoundaries;
    const run = (async () => {
      if (typeof boundaries !== 'function') return;
      for (const id of ids || []) {
        if (stopped || this.disposed || signal?.aborted) return;
        try { await boundaries(id); } catch { /* one journal is not the others */ }
        await new Promise(resolve => setImmediate(resolve));
      }
    })();
    const stop = () => { stopped = true; };
    stop.done = run;
    this.passes.add(run); run.then(() => this.passes.delete(run));
    return stop;
  }

  /** Admit immutable native content before the Host calls acpSession.prompt(). */
  async prepare(acpSession, text, options = {}) {
    if (this.disposed) fail('recorder_disposed', 'Recorder is disposed');
    if (typeof acpSession.preparePrompt !== 'function') fail('runtime_contract_missing', 'ACP runtime must expose preparePrompt');
    const content = promptBlocks(acpSession.preparePrompt(text, options).prompt);
    if (typeof acpSession.registerNativeContent === 'function') {
      return nativeContent(await (this.options.toNativeContent || textContent)(content));
    }
    const key = contentKey(content);
    let cache = this.prepared.get(acpSession);
    if (!cache) this.prepared.set(acpSession, cache = new Map());
    let entry = cache.get(key);
    if (!entry) {
      entry = { uses: 0, promise: Promise.resolve().then(() => (this.options.toNativeContent || textContent)(content)).then(nativeContent) };
      cache.set(key, entry);
    }
    entry.uses++;
    try { return JSON.parse(JSON.stringify(await entry.promise)); }
    catch (error) { if (cache.get(key) === entry) cache.delete(key); throw error; }
  }

  stateOf(dshSession) { return this.handle.stateOf(dshSession); }

  /** Whether the native mirror of a remote input is recorded, which is what lets its admission give up its content: the base
   * prompt of `turnId` for a prompt, the steered message `steer:requestId` of that turn for a steer, and either for a queued
   * message that was injected into a running turn. A Session the store no longer retains has no mirror. */
  recordedTurn(dshSessionId, acpId, turnId, requestId, kind = 'prompt') {
    const session = this.options.sessions.get(String(dshSessionId));
    if (!session) return false;
    const messages = this.stateOf(session).messages, owner = String(dshSessionId), acp = String(acpId);
    if (kind !== 'steer' && Object.hasOwn(messages, remoteMessageId(owner, acp, turnId))) return true;
    return kind !== 'prompt' && Object.hasOwn(messages, remoteMessageId(owner, acp, turnId, `steer:${requestId}`));
  }

  inspect(dshSession) {
    const state = this.stateOf(dshSession);
    const entries = Object.entries(state.messages).map(([id, value]) => {
      const [ownerSessionId, acpId, turnId] = parseRemoteMessageId(id);
      return { ownerSessionId, acpId, turnId, ...value };
    });
    return { seeded: state.seeded, inheritedEventCount: Number(dshSession.inheritedEventCount),
      lastTurn: state.lastTurn, open: state.open, foreign: state.foreign,
      hasRemote: entries.length > 0, hasOwnRemote: entries.some(value => value.ownerSessionId === String(dshSession.id)),
      inherited: entries.filter(value => value.ownerSessionId !== String(dshSession.id)) };
  }

  _assertForkHistory(acpSession, dshSession, proof) {
    if (!dshSession.header.isSeeded) return;
    const info = this.inspect(dshSession);
    if (!info.inherited.length) return;
    const origin = acpSession.forkOrigin;
    if (!info.seeded || !proof || proof.childDshSessionId !== String(dshSession.id) || proof.childId !== String(acpSession.id) ||
        !origin || proof.sourceId !== origin.sourceId || proof.sourceDshSessionId !== origin.sourceDshSessionId ||
        !Number.isSafeInteger(proof.nativeBoundary) || proof.nativeBoundary + 1 !== info.inheritedEventCount) {
      fail('native_fork_unbound', 'Inherited remote context requires an explicit, committed remote fork binding');
    }
    const lineage = [{ sourceId: proof.sourceId, sourceDshSessionId: proof.sourceDshSessionId, nativeBoundary: proof.nativeBoundary }, ...(proof.ancestors || [])];
    if (info.inherited.some(value => value.seq >= info.inheritedEventCount || !lineage.some(parent =>
      parent.sourceId === value.acpId && parent.sourceDshSessionId === value.ownerSessionId && value.seq <= parent.nativeBoundary))) {
      fail('native_fork_history_mismatch', 'Inherited remote records do not match the approved fork prefix');
    }
  }

  /** Attach before any prompt is submitted. Returns a subscription disposer. */
  attach(acpSession, dshSession, { forkOrigin } = {}) {
    if (this.disposed) fail('recorder_disposed', 'Recorder is disposed');
    if (!acpSession?.id || !dshSession?.id || typeof acpSession.subscribe !== 'function' || typeof acpSession.subscribeTurnLifecycle !== 'function' || typeof dshSession.append !== 'function') fail('invalid_binding', 'ACP and DSH sessions are required');
    if (String(acpSession.dshSessionId || '') !== String(dshSession.id)) fail('binding_mismatch', 'ACP binding does not match the native Session');
    const existing = this.bindings.get(String(dshSession.id));
    if (existing) {
      if (existing.acp === acpSession && existing.dsh === dshSession) return existing.detach;
      fail('recorder_binding_conflict', 'Another recorder attachment owns this native Session');
    }
    this._assertLive(dshSession);
    const state = this.stateOf(dshSession);
    this._assertForkHistory(acpSession, dshSession, forkOrigin);
    const ownHistory = Object.keys(state.messages).some(id => parseRemoteMessageId(id)?.[0] === String(dshSession.id) && parseRemoteMessageId(id)?.[1] === String(acpSession.id));
    const inheritedHistory = !!forkOrigin && this.inspect(dshSession).inherited.length > 0;
    if (state.foreign || (state.lastTurn > 0 && !ownHistory && !inheritedHistory)) fail('native_session_not_blank', 'A new remote binding requires a blank native Session; existing native history is preserved');
    if (state.open && !state.open.messageId) {
      if (!state.open.application) fail('incomplete_native_turn', 'Native turn ownership is incomplete; refusing to synthesize a user message');
      // The application's own session-auto-resume turn is not native history and has nothing to continue: cancel
      // its native activity by hook, so the remote conversation can be opened while it would otherwise still run.
      this._cancelApplicationTurn(dshSession, 'the remote conversation was attached');
    }
    const binding = { acp: acpSession, dsh: dshSession, forkOrigin, chain: Promise.resolve(), errors: new Map(), skippedTurns: new Set(), stoppedTurns: new Set(), stopSeqByTurn: new Map(), turnBoundariesFailed: false, hostStoppedTurns: hostStoppedTurns(dshSession), unsubscribe: null, detached: false, failure: null };
    binding.detach = async () => {
      if (binding.detached) {
        await this._settled(binding);
        return;
      }
      binding.detached = true;
      binding.unsubscribe?.();
      // Detach drains later independent records even after an earlier failure,
      // but never hides that failure from the caller.
      try {
        await this._settled(binding);
      } finally { if (this.bindings.get(String(dshSession.id)) === binding) this.bindings.delete(String(dshSession.id)); }
    };
    this.bindings.set(String(dshSession.id), binding);
    const offStart = acpSession.subscribeTurnLifecycle(event => this._schedule(binding, () => this._record(binding, event)));
    // The bounded event tail cannot prove that an old turn has not stopped.
    // Load its durable boundaries before any historical or live record.
    if (this.options.turnBoundaries) this._schedule(binding, () => this._loadTurnBoundaries(binding));
    // Existing native history is already durable. Reconcile only the bounded
    // recent suffix on every resume; replaying a multi-hundred-megabyte ACP
    // journal here blocks acpResume and every other Session on the Host. A blank
    // native Session still needs the complete one-time backfill.
    const recent = (ownHistory || inheritedHistory) && typeof acpSession.eventsSince === 'function'
      ? acpSession.eventsSince(null, { tail: true, limit: acpSession.maxEvents || 1000 }).events : null;
    if (recent) for (const event of recent) this._schedule(binding, () => this._record(binding, event, true));
    const offEvents = acpSession.subscribe((event, meta) => {
      // The Session says which events are backlog; a live turn_start is left to the
      // turn-lifecycle observer alone, so it is never recorded twice.
      const historical = meta?.historical === true;
      if (event.type === "turn_start" && !historical) return;
      this._schedule(binding, () => this._record(binding, event, historical));
    }, { replay: recent === null });
    // A blank native Session backfills the whole journal, page by page: no orphan is closed
    // until that backlog has been handed over completely, and a page that cannot be read is a
    // recorder failure, reported by flush() and detach().
    const backlog = offEvents.replay || Promise.resolve(true);
    binding.unsubscribe = () => { offStart(); offEvents(); };
    // If the replay contains no later start or matching stop, an idle adapter's
    // retained native open is an orphan from the lost recorder process. Later pages
    // arrive in later turns and are recorded as they arrive, so the orphan is looked
    // for only once the whole backlog has been handed over and recorded; a page that
    // cannot be read is a recorder failure, reported by flush() and detach().
    this._schedule(binding, async () => {
      try { await backlog; } catch (error) { throw error; }
      this._schedule(binding, () => this._closeIdleOrphan(binding));
    });
    return binding.detach;
  }

  // Waits until no operation was scheduled while waiting: a backlog handed over in
  // later turns keeps appending records, and a caller that stops at the chain it saw
  // would return before they are written.
  async _settled(binding) {
    let tail;
    do { tail = binding.chain; await tail; } while (tail !== binding.chain);
    if (binding.failure) throw binding.failure;
  }

  _assertLive(session) {
    if (this.options.sessions.get(session.id) !== session) fail("native_session_unavailable", "Native Session is no longer retained by its SessionStore; remote work is not cancelled");
  }

  _schedule(binding, operation) {
    // Recover the serial tail after every operation so one bad record cannot
    // permanently suppress a later stop. The first failure remains sticky and
    // is reported by waitForSession(), flush() and detach().
    binding.chain = binding.chain.then(operation).catch(error => {
      if (binding.failure) return;
      binding.failure = error;
      // Error reporting is observational; a throwing observer cannot poison
      // the serial tail or replace the recorder failure retained above.
      try { this.options.onError?.(error, { acpSessionId: binding.acp.id, dshSessionId: binding.dsh.id }); } catch {}
    });
  }

  async _loadTurnBoundaries(binding) {
    try {
      const ledger = await this.options.turnBoundaries(String(binding.acp.id));
      if (!ledger || !Array.isArray(ledger.events)) fail('invalid_turn_boundaries', 'Turn boundaries must contain an events array');
      for (const event of ledger.events) {
        if (event?.type !== 'stop' || event.inherited === true) continue;
        if (typeof event.turnId !== 'string' || !Number.isSafeInteger(event.seq)) fail('invalid_turn_boundaries', 'Every stop boundary requires a turnId and sequence');
        const previous = binding.stopSeqByTurn.get(event.turnId);
        if (previous === undefined || event.seq < previous) binding.stopSeqByTurn.set(event.turnId, event.seq);
      }
    } catch (error) {
      // Later stops still run, but no steered record can be admitted without
      // the durable ordering proof. flush()/detach() retain the loading error.
      binding.turnBoundariesFailed = true;
      throw error;
    }
  }

  _closeIdleOrphan(binding) {
    const current = this.stateOf(binding.dsh);
    if (!current.open?.messageId || current.foreign || binding.acp.status !== 'ready' || binding.acp.busy) return false;
    this._end(binding, current.open.messageId, unobservedEnd('closed without an observed end'));
    return true;
  }

  _cancelApplicationTurn(dshSession, detail) {
    const agent = this.options.agents?.get?.(String(dshSession.id));
    if (agent?.session === dshSession && agent.status === 'running') {
      agent.cancel({ kind: 'hook', reason: `remote turn: ${detail}` });
    }
  }

  async _settleApplicationTurn(binding) {
    const agent = this.options.agents?.get?.(String(binding.dsh.id));
    if (agent?.session !== binding.dsh || agent.status !== 'running') fail('native_turn_conflict', "The application's own turn in this native Session cannot be cancelled for remote input");
    agent.cancel({ kind: 'hook', reason: 'remote turn: superseded by the remote Agent' });
    await agent.whenIdle();
    const state = this.stateOf(binding.dsh);
    if (state.open?.application) fail('native_turn_conflict', "The application's own turn did not end for remote input");
    return state;
  }

  async _record(binding, event, historical = false) {
    if (!event || event.inherited === true || typeof event.turnId !== 'string') return;
    if (event.type === 'turn_start' || event.type === 'stop' || (event.type === 'user_message' && event.delivery === 'steered')) this._assertForkHistory(binding.acp, binding.dsh, binding.forkOrigin);
    if (event.rootSessionId && event.sessionId !== binding.acp.sessionId) return;
    const id = remoteMessageId(String(binding.dsh.id), String(binding.acp.id), event.turnId);
    // This is canonical journal order, not the adapter's final live status.
    // Remember a stop even when ending its native record fails, so a later
    // steered event can never reopen or append to that ACP turn.
    if (event.type === 'stop') binding.stoppedTurns.add(event.turnId);
    if (binding.skippedTurns.has(event.turnId)) {
      if (event.type === 'stop') { binding.skippedTurns.delete(event.turnId); binding.errors.delete(event.turnId); }
      return;
    }
    if (event.type === 'error') { binding.errors.set(event.turnId, event); return; }
    if (event.type === 'turn_start') {
      // A turn the Agent began by itself has no message to record, and this native log records messages: it is left
      // out of it, here and until its stop, as a turn whose prompt admission was lost is. The ACP journal keeps it.
      if (event.initiator === 'agent') { binding.skippedTurns.add(event.turnId); return; }
      if (event.submitted !== true) fail('invalid_turn_start', 'Execution start must confirm submission');
      let state = this.stateOf(binding.dsh);
      if (state.messages[id]) return;
      // Only a Host-owned admission map may supply durable native asset refs.
      // Never trust an identically named field supplied by the remote event.
      const admitted = binding.acp.nativeContentFor?.(event);
      // ACP owns the canonical remote history; this native log is derived. An
      // old turn without durable prompt admission cannot be reconstructed, so
      // omit it before conflict checks: this no-op cannot mutate another open
      // native turn during recorder reattachment. Live turns still fail closed.
      if (admitted === undefined && !event.content && historical) { binding.skippedTurns.add(event.turnId); return; }
      const recoverableIdleOrphan = historical && !!state.open?.messageId && !state.foreign && binding.acp.status === 'ready' && !binding.acp.busy;
      if (state.foreign || (state.open && !recoverableIdleOrphan && !state.open.application)) fail('native_turn_conflict', 'Native Session has another open or foreign turn');
      let content;
      if (admitted !== undefined) content = nativeContent(admitted);
      else {
        if (!event.content) fail("native_turn_history_gap", "Live remote execution has no durable native prompt admission");
        const raw = promptBlocks(event.content);
        const cache = this.prepared.get(binding.acp);
        const key = contentKey(raw);
        const cached = cache?.get(key);
        content = cached ? await cached.promise : textContent(raw);
        if (cached && --cached.uses === 0) cache.delete(key);
      }
      state = this.stateOf(binding.dsh);
      // An application auto-resume turn still running (an older recorder, or one that started before this one
      // attached) is ended by hook before the remote turn takes over the native record: aborted by hook, not
      // interrupted or disposed.
      if (state.open?.application) state = await this._settleApplicationTurn(binding);
      // Replay preceding steered input and a retained genuine stop first. Only
      // a later admitted start with the old stop outside the bounded page needs
      // a synthetic interrupted close, and only while the ACP owner is idle.
      if (historical && this._closeIdleOrphan(binding)) state = this.stateOf(binding.dsh);
      if (state.foreign || state.open) fail('native_turn_conflict', 'Native Session changed during content admission');
      const turn = state.lastTurn + 1;
      this._assertLive(binding.dsh);
      binding.dsh.append([
        ['turn/start', { turn }],
        ['user/message', { id, role: 'user', source: { kind: 'user' }, content }, { surfaceOp: 'append' }],
      ]);
      return;
    }
    if (event.type === 'user_message' && event.delivery === 'steered') {
      const state = this.stateOf(binding.dsh);
      const suffix = `steer:${event.requestId || `${event.generation}:${event.seq}`}`;
      const steeredId = remoteMessageId(String(binding.dsh.id), String(binding.acp.id), event.turnId, suffix);
      if (state.messages[steeredId]) return;
      // Bounded replay can begin after the original turn_start, and that ACP-
      // only turn may still be active. Without its derived native base there is
      // never a valid message to append to, for replay or later live steering.
      const base = state.messages[id];
      if (!base) return;
      const stopSeq = binding.stopSeqByTurn.get(event.turnId);
      if (binding.turnBoundariesFailed || binding.stoppedTurns.has(event.turnId) ||
          (stopSeq !== undefined && (!Number.isSafeInteger(event.seq) || stopSeq < event.seq))) {
        fail('native_turn_conflict', 'Steered input arrived after its ACP turn stopped or without durable turn boundaries');
      }
      const admitted = binding.acp.nativeContentFor?.(event);
      if (admitted === undefined && event.attachments?.length) fail('native_content_admission_required', 'Steered attachments require Host-admitted native content');
      const content = admitted === undefined ? textContent([{ type: 'text', text: event.text }]) : nativeContent(admitted);
      if (state.open?.messageId === id) {
        this._assertLive(binding.dsh);
        binding.dsh.append('user/message', { id: steeredId, role: 'user', source: { kind: 'user' }, content }, { surfaceOp: 'append' });
        return;
      }
      // Host shutdown deliberately closes the native base turn while durable
      // ACP execution continues. A later steering message cannot be appended
      // to that closed turn; give it a new native continuation turn, keyed by
      // the same ACP turn and stable steered message id. Never do this for a
      // genuinely completed turn or while another native turn is active.
      // Live continuation requires this exact unsettled ACP turn. Historical
      // replay instead uses canonical order: a steered event is valid here
      // until this recorder has replayed that turn's stop, even if the remote
      // turn has already ended by the time the Host reconnects.
      const remoteActive = historical || remoteTurnActive(binding.acp, event.turnId);
      const detachedBase = base.ended && binding.hostStoppedTurns.has(base.turn);
      const continuation = remoteActive && detachedBase ? this._continuationFor(binding, state, event.turnId) : null;
      if (continuation) {
        this._assertLive(binding.dsh);
        binding.dsh.append('user/message', { id: steeredId, role: 'user', source: { kind: 'user' }, content }, { surfaceOp: 'append' });
        return;
      }
      if (!state.open && detachedBase && remoteActive) {
        this._assertLive(binding.dsh);
        binding.dsh.append([
          ['turn/start', { turn: state.lastTurn + 1 }],
          ['user/message', { id: steeredId, role: 'user', source: { kind: 'user' }, content }, { surfaceOp: 'append' }],
        ]);
        return;
      }
      fail('native_turn_conflict', 'Steered input has no matching active native turn');
    }
    if (event.type === 'stop') {
      if (event.submitted === true) this._end(binding, id, endReason(event, binding.errors.get(event.turnId)));
      binding.errors.delete(event.turnId);
    }
  }

  _end(binding, id, reason) {
    const state = this.stateOf(binding.dsh);
    const recorded = state.messages[id];
    if (!recorded) return;
    if (recorded.ended) {
      const identity = parseRemoteMessageId(id);
      const continuation = identity ? this._continuationFor(binding, state, identity[2]) : null;
      if (!continuation) return;
      this._assertLive(binding.dsh);
      binding.dsh.append('turn/end', { turn: continuation.turn, reason });
      return;
    }
    if (!state.open || state.open.messageId !== id || state.open.turn !== recorded.turn) fail('native_turn_conflict', 'End does not match the recorded native turn');
    this._assertLive(binding.dsh);
    binding.dsh.append('turn/end', { turn: recorded.turn, reason });
  }

  _continuationFor(binding, state, turnId) {
    if (state.open?.messageId && steeringIdentity(state.open.messageId, String(binding.dsh.id), String(binding.acp.id), turnId)) {
      return { turn: state.open.turn, messageId: state.open.messageId };
    }
    for (const [messageId, value] of Object.entries(state.messages)) {
      if (!value.ended && steeringIdentity(messageId, String(binding.dsh.id), String(binding.acp.id), turnId)) return { turn: value.turn, messageId };
    }
    return null;
  }

  /** Wait only for already scheduled native records; no Agent execution or persistence write. */
  async waitForSession(sessionId) {
    const binding = this.bindings.get(String(sessionId));
    if (binding) await this._settled(binding);
  }

  async flush(dshSessionId) {
    const bindings = dshSessionId === undefined ? [...this.bindings.values()] : [this.bindings.get(String(dshSessionId))].filter(Boolean);
    // Every binding settles before anything is written: one binding's sticky failure
    // must not keep the others' valid records from being persisted below.
    await Promise.allSettled(bindings.map(binding => this._settled(binding)));
    // Persist all valid records, including stops processed after an earlier
    // error, then report the sticky recorder failure rather than pretending
    // the recovered queue was complete. Observe every persistence result too.
    const writes = await Promise.allSettled(bindings.map(binding => Promise.resolve().then(() => {
      this._assertLive(binding.dsh);
      return this.options.flushSession ? this.options.flushSession(binding.dsh) : this.options.sessions.flush(binding.dsh);
    })));
    const failed = bindings.find(binding => binding.failure);
    if (failed) throw failed.failure;
    const rejected = writes.find(result => result.status === 'rejected');
    if (rejected) throw rejected.reason;
  }

  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    // A prewarm pass ends with the journal it is reading; the Host lets go of nothing while that read is in flight.
    await Promise.allSettled([...this.passes]);
    const bindings = [...this.bindings.values()];
    for (const binding of bindings) binding.unsubscribe?.();
    this.closeOpenTurns();
    try { await this.flush(); }
    finally { this.bindings.clear(); this.prepared = new WeakMap(); await this.handle.dispose(); }
  }

  /**
   * Ends, in the stored record, every remote turn still open. Called as the first act of this Host's stop, while its
   * Sessions are still retained: left open, the turn is, to the application's session-auto-resume service, a native turn
   * the Harness stopped, and the next start continues the conversation with the native Agent. The end names what
   * happened; a genuine stop that arrives later finds the turn already ended.
   */
  closeOpenTurns() {
    for (const binding of this.bindings.values()) {
      const retained = this.options.sessions.get(binding.dsh.id) === binding.dsh;
      const state = retained ? this.stateOf(binding.dsh) : null;
      if (state?.open?.messageId && !state.foreign) this._end(binding, state.open.messageId, unobservedEnd('cut off by the stop of this Host'));
    }
  }
}
