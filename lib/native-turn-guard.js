/** Keep a remote conversation's native transcript free of native Agent turns.
 *
 * A remote conversation's DSH Session log is a transcript the plugin records from the remote Agent's journal: a
 * `turn/start`, the user's messages, a `turn/end`. Its work belongs to the remote Agent; no native Agent turn may
 * run in it. This is not a preference: DSH's v4 format allows a `system/message` only as the first surface record
 * (the protected head) or as a replacement of that head, and the native Agent appends its system prompt at the first
 * step of its first turn. The remote transcript's surface begins with a `user/message`, so any native step writes a
 * log the reader refuses: "system/message requires a protected first surface head". An unclean Host stop on
 * 2026-12-15 let `session-auto-resume` do exactly that; rc.156's guard stopped only that one source.
 *
 * The invariant is therefore: no native Agent turn in a remote conversation, whoever asks for it — the
 * application's auto-resume service, a scheduled task, a native client, another plugin. A native turn is refused
 * when the Agent wakes (an `agent/status` transition to `running`, before the loop opens its turn) and, as a
 * fallback, when its `turn/start` is published. The guard cancels it with a `hook` cause, keeping the inbox until
 * the append boundary has closed, and then removes the waiting native input from the inbox: no step, model call or
 * tool runs. The Agent's own turn boundary cannot be used for the refusal: its next turn number is fixed when the
 * Agent is created, and the plugin records remote turns while that Agent sits idle, so the loop would append a
 * `turn/start` that repeats a remote turn number. The guard therefore records the refused turn itself, as the
 * Session's next turn, before the loop does: an empty turn `aborted` by a hook, never `interrupted` or `disposed`,
 * which keeps the numbering and tells the auto-resume service (its own `turn/end` observer) to clear its marker.
 * A turn already running when the plugin loads is ended by the install sweep, and `sweep()` runs again once the
 * binding store has loaded: a conversation bound to a remote Agent with no message recorded yet is remote too.
 */
import { parseRemoteMessageId } from './remote-turn-recorder.js';

export const NATIVE_TURN_CANCEL_REASON = 'remote turn: this conversation belongs to its remote Agent';

/** Native input waiting in the agent's inbox for its first step (auto-resume, a schedule, a person, another plugin). */
export function pendingNativeInput(agent) {
  const inbox = agent?.inbox;
  if (!inbox) return [];
  return [...(inbox.nextTurn || []), ...(inbox.nextStep || [])];
}

/**
 * Whether this native Session is a remote conversation: its recorded remote messages (the recorder's projection or,
 * before the projection is registered, the remote message ids in its own log), or a remote binding that has not
 * recorded a message yet.
 * @param session the Session to judge.
 * @param recorder current RemoteTurnRecorder, when its projection is ready.
 * @param isBound whether a Session id is bound to a remote conversation in the loaded binding store.
 */
export function remoteConversation(session, recorder, isBound = () => false) {
  if (!session) return false;
  if (isBound(String(session.id))) return true;
  if (recorder) return Object.keys(recorder.stateOf(session).messages).length > 0;
  return session.snapshotEvents().some(event => event.type === 'user/message' && parseRemoteMessageId(event.data?.id) !== null);
}

/**
 * The turn a refused native turn would have opened: the Session's next turn number, or undefined while a turn is
 * open (a remote turn in flight owns the open turn; no empty turn may be inserted before its closer).
 */
export function nextTurnOf(session) {
  const events = session.snapshotEvents();
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index];
    if (event.type === 'turn/end') return event.data.turn + 1;
    if (event.type === 'turn/start') return undefined;
  }
  return 1;
}

/**
 * Install the guard on this Host context.
 * @param ctx a Cordis context with `agents`, `agent/status` and `session/event`.
 * @param options.getRecorder current RemoteTurnRecorder, when its projection is ready; undefined during early startup.
 * @param options.isBound whether a Session id is bound to a remote conversation in the loaded binding store.
 * @param options.agents the application's AgentRegistry; read from ctx when omitted.
 * @param options.logger logger for a cancellation failure.
 * @returns its disposer, and `sweep()`, which ends native turns already running on remote conversations.
 */
export function installNativeTurnGuard(ctx, { getRecorder = () => undefined, isBound = () => false, agents = ctx.get?.('agents'), logger = ctx.logger } = {}) {
  const remote = session => remoteConversation(session, getRecorder(), isBound);
  let disposed = false;
  const cancel = (agent, options) => {
    try { agent.cancel({ kind: 'hook', reason: NATIVE_TURN_CANCEL_REASON }, options); return true; }
    catch (error) { logger?.warn?.('Native turn guard could not cancel the native turn of a remote conversation: %s', error?.message ?? error); return false; }
  };
  const clear = (agent, pending) => {
    if (pending.length === 0) return;
    queueMicrotask(() => {
      for (const message of pending) {
        try { agent.inbox?.remove?.(message.id); }
        catch (error) { logger?.warn?.('Native turn guard could not clear refused native input: %s', error?.message ?? error); }
      }
    });
  };
  const refusing = new WeakSet();
  const sources = pending => [...new Set(pending.map(message => String(message?.source?.kind ?? 'unknown')))].join(', ') || 'no pending input';
  const refuse = (agent, session) => {
    const pending = pendingNativeInput(agent);
    logger?.warn?.('Native turn guard refused a native turn in a remote conversation (%s)', sources(pending));
    // Cancel first: the wake is synchronous, and the loop would otherwise open its own turn with the turn number it
    // was created with (remote turns recorded since then are unknown to it). keepInbox: no inbox append may
    // re-enter a publication boundary, and the waiting input is removed just after, outside it.
    cancel(agent, { keepInbox: true });
    const turn = nextTurnOf(session);
    if (turn !== undefined) {
      refusing.add(agent);
      try {
        session.append([
          ['turn/start', { turn }],
          ['turn/end', { turn, reason: { kind: 'aborted', reason: { kind: 'hook', reason: NATIVE_TURN_CANCEL_REASON } } }],
        ]);
      } catch (error) { logger?.warn?.('Native turn guard could not record a refused native turn: %s', error?.message ?? error); }
      finally { refusing.delete(agent); }
    }
    clear(agent, pending);
  };
  // A wake enters `running` synchronously before the loop opens its turn: refusing here keeps the invalid native
  // turn (a repeated turn number, then a mid-log system/message) out of the log entirely.
  const offStatus = ctx.on('agent/status', payload => {
    if (payload?.status !== 'running') return;
    const agent = payload.agent, session = agent?.session;
    if (!session || !remote(session)) return;
    refuse(agent, session);
  });
  const off = ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/start') return;
    const agent = agents?.get?.(session.id);
    if (!agent || agent.session !== session || agent.status !== 'running') return;
    if (!remote(session)) return;
    // A native turn that opened without the wake above (a driver already running when the plugin loaded): abort
    // inside the append, then clear the waiting input after the boundary closes. The guard's own refused turn is
    // already cancelled and skipped here.
    if (refusing.has(agent)) return;
    const pending = pendingNativeInput(agent);
    logger?.warn?.('Native turn guard refused a native turn in a remote conversation (%s)', sources(pending));
    cancel(agent, { keepInbox: true });
    clear(agent, pending);
  });
  // A native turn already running before this plugin finished (re)loading is ended now: there is no wake left to
  // observe. No legitimate native turn runs in a remote conversation; remote work is recorded without an Agent.
  const sweep = () => {
    if (disposed) return;
    for (const agent of agents?.list?.() ?? []) {
      if (agent?.status !== 'running') continue;
      const session = agent.session;
      if (!session || !remote(session)) continue;
      // A wake caught before the loop opened its turn is refused like one seen by the status listener; a turn
      // already open is ended by the loop itself when it observes the cancel.
      if (nextTurnOf(session) !== undefined) refuse(agent, session);
      else cancel(agent);
    }
  };
  sweep();
  return { dispose: () => { disposed = true; off?.(); offStatus?.(); }, sweep };
}
