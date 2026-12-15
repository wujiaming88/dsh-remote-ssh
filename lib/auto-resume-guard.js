/** Stop DSH's session-auto-resume service from continuing a remote conversation with the native Agent.
 *
 * The application marks every Session whose Turn was open when a Host process stopped. After an unclean stop the
 * marker survives; the next Host loads the Session, appends an `interrupted` closer to the open turn, and asks
 * `session-auto-resume` to continue it with the native Agent. A remote-bound Session is only a transcript in the
 * native log: its work belongs to the remote Agent, so there is nothing for the native Agent to continue.
 *
 * The guard watches the application's own continuation message (source `session-auto-resume`) on a Session that
 * already recorded remote turns. When it would start a native turn, the turn is cancelled with a `hook` cause as
 * its `turn/start` is published (keeping the inbox until the append boundary closes): no step, model call, or tool
 * runs; the loop appends `turn/end` as `aborted` by a hook (never `interrupted` or `disposed`), so the next start
 * sees it ended and the auto-resume marker is removed by its own `turn/end` observer. The unclaimed continuation
 * then leaves the inbox. A turn already running before the plugin (re)loads is ended the same way.
 */
import { parseRemoteMessageId } from './remote-turn-recorder.js';

export const NATIVE_RESUME_CANCEL_REASON = 'remote turn: the conversation continues with its remote Agent';

/** The application's own auto-resume continuations waiting in the agent's inbox for their first step. */
export function pendingNativeResumeMessages(agent) {
  const inbox = agent?.inbox;
  if (!inbox) return [];
  return [...(inbox.nextTurn || []), ...(inbox.nextStep || [])].filter(message => message?.source?.kind === 'session-auto-resume');
}

/** Whether the agent's inbox holds the application's own auto-resume continuation. */
export function pendingNativeResume(agent) { return pendingNativeResumeMessages(agent).length > 0; }

/** Whether a running native turn is the continuation the application's auto-resume service followed up with. */
export function applicationResumedTurn(agent) {
  if (pendingNativeResume(agent)) return true;
  const session = agent?.session;
  if (!session) return false;
  // A turn can have run for a long time before this plugin loads (a plugin reload, or a slow first model response);
  // its first message is not necessarily near the end of the log, so the whole log decides.
  return session.snapshotEvents().some(event => event.type === 'user/message' && event.data?.source?.kind === 'session-auto-resume');
}

/** Whether this native Session already records remote turns, so its conversation is a remote Agent's, not native. */
export function remoteRecordedSession(session, recorder) {
  if (recorder) return Object.keys(recorder.stateOf(session).messages).length > 0;
  // Before the recorder's projection is registered (the plugin is still starting), the recorded remote message ids
  // in the Session's own event log are the same durable fact.
  return session.snapshotEvents().some(event => event.type === 'user/message' && parseRemoteMessageId(event.data?.id) !== null);
}

/**
 * Install the guard on this Host context. Returns its disposer.
 * @param ctx a Cordis context with `agents` and `session/event`.
 * @param options.getRecorder current RemoteTurnRecorder, when its projection is ready; undefined during early startup.
 * @param options.agents the application's AgentRegistry; read from ctx when omitted.
 * @param options.logger logger for a cancellation failure.
 */
export function installNativeAutoResumeGuard(ctx, { getRecorder = () => undefined, agents = ctx.get?.('agents'), logger = ctx.logger } = {}) {
  const cancel = (agent, options) => {
    try { agent.cancel({ kind: 'hook', reason: NATIVE_RESUME_CANCEL_REASON }, options); }
    catch (error) { logger?.warn?.('Native auto-resume guard could not cancel the native turn of a remote conversation: %s', error?.message ?? error); }
  };
  const off = ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/start') return;
    const agent = agents?.get?.(session.id);
    if (!agent || agent.session !== session || agent.status !== 'running') return;
    const pending = pendingNativeResumeMessages(agent);
    if (pending.length === 0) return;
    if (!remoteRecordedSession(session, getRecorder())) return;
    // Inside the turn/start append: abort with keepInbox (no inbox append may re-enter this publication boundary).
    // The loop sees the abort before its first step and appends turn/end aborted by hook as this append returns.
    // The waiting continuation is removed from the inbox just after, outside the append boundary.
    cancel(agent, { keepInbox: true });
    queueMicrotask(() => {
      for (const message of pending) {
        try { agent.inbox?.remove?.(message.id); }
        catch (error) { logger?.warn?.('Native auto-resume guard could not clear a cancelled continuation: %s', error?.message ?? error); }
      }
    });
  });
  // A turn the application resumed before this plugin finished (re)loading is already running: there is no
  // turn/start left to observe, so cancel its native activity now. At startup no legitimate native turn runs in a
  // Session with remote records; remote work is recorded by the plugin without a native Agent.
  for (const agent of agents?.list?.() ?? []) {
    if (agent?.status !== 'running') continue;
    const recorder = getRecorder();
    const state = recorder?.stateOf?.(agent.session);
    const remote = state ? Object.keys(state.messages).length > 0 : remoteRecordedSession(agent.session, undefined);
    // A long-running continuation can have moved its auto-resume message far behind the log tail; the whole log
    // (or an already open application turn in the recorder projection) decides, never a bounded window.
    if (remote && (applicationResumedTurn(agent) || state?.open?.application === true)) cancel(agent);
  }
  return { dispose: () => { off?.(); } };
}
