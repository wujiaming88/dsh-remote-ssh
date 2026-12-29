/**
 * Side conversations: a second Agent that knows a main conversation and cannot
 * interrupt it. What a side conversation is, and the rules that always hold for
 * one, are written down in docs/SIDE_CHAT.md; each rule is enforced here, in
 * the Session (`preamble`), or in the routes that recognize one.
 */
import { AcpError, newSessionId } from "./acp-core.js";
import { supportsSessionAction } from "./acp-transport.js";

/** The standing instructions of every side conversation. Sent ahead of its first message, and of no other. */
export const SIDE_CHAT_RULES = "You are in a side conversation attached to a main conversation. " +
  "The history before this message belongs to that main conversation: treat it as reference material only. " +
  "It is not your current task. Do not continue, resume or finish any work described there. " +
  "Do not create, modify or delete files, and do not run commands that change anything, " +
  "unless the user explicitly asks for that here. Answer the user's question in this conversation.";
/** Changed when the words above change. A journal records which wording its side conversation was given. */
export const SIDE_CHAT_RULES_VERSION = 1;

/**
 * Whether a conversation has a message of its own is read at the start of its
 * journal, not at its end: the first message is the first thing written after
 * the conversation opened, while its end is whatever was answered last. A long
 * answer is many events, and would push that first message out of any tail.
 * @param readEvents(id, { sinceSeq, limit }) the journal reader of the Session's store
 * @returns the standing instructions when the conversation has no message yet, else "".
 */
export function sideChatPreamble(readEvents, id) {
  const { events } = readEvents(String(id), { sinceSeq: 0, limit: 64 });
  return events.some(event => event?.type === "user_message") ? "" : SIDE_CHAT_RULES;
}

/**
 * What a side conversation starts with, shown in its composer before it has an
 * Agent of its own to report anything: the modes and models its main
 * conversation's Agent reported, with that conversation's current ones chosen.
 * A fork takes them over — measured with Codex, Claude Code, TRAE and Pi — and
 * the side conversation's own report replaces them once it runs. Only what was
 * reported is passed on; a part the Agent did not report is null.
 * @param config the configuration a main conversation's Agent reported
 */
export function sideChatInherits(config) {
  if (!config) return null;
  const list = value => value?.options?.length ? { configId: value.configId, currentValue: value.currentValue, options: value.options } : null;
  const modes = config.modes?.availableModes?.length ? { currentModeId: config.modes.currentModeId, availableModes: config.modes.availableModes } : null;
  // The remaining advertised options (for example Claude's ultracode or Codex's
  // collaboration_mode) travel with the same shape the session reports, so the
  // side chat's composer can show them before its own Agent has reported.
  const configOptions = Array.isArray(config.configOptions)
    ? config.configOptions.filter(option => option && !['model', 'thought_level', 'mode'].includes(option.category)
      && !['model', 'effort', 'thought_level', 'reasoning_effort', 'mode', 'permission_mode'].includes(String(option.id ?? option.configId ?? ''))).map(option => JSON.parse(JSON.stringify(option)))
    : [];
  return { models: list(config.models), reasoning: list(config.reasoning), modes, ...(configOptions.length ? { configOptions } : {}) };
}

export function createSideChats({ sessions, store, build, locked, recordOf, getProfile, runtime }) {
  function sideOf(id) {
    const key = String(id);
    return sessions.get(key)?.side || store.get(key)?.side || null;
  }
  function running() { return [...sessions.values()].filter(session => session.side); }
  function ofSource(sourceId) { return store.list().find(record => record.side?.sourceId === String(sourceId)) || null; }
  // Rule 4: one side conversation is running at a time. One of another main conversation should not be running
  // when a new one is asked for — a side conversation ends as soon as it leaves the screen (rule 5) — so this
  // is what holds the rule when, for any reason, one still is.
  async function endOthers(keepId) {
    for (const session of running()) if (session.id !== String(keepId)) await runtime().close(session.id).catch(() => runtime().detach(session.id, "side-chat-replaced"));
  }

  return {
    isSide(id) { return !!sideOf(id); },
    /** The side conversation of a main conversation, if it has one. Starts nothing. */
    lookup(sourceId) {
      const record = ofSource(sourceId);
      if (!record || record.closedAt) return null;
      return { id: record.id, running: !!sessions.get(record.id)?.alive, sourceId: record.side.sourceId };
    },
    /** What a side conversation of a main conversation starts with: what that conversation's Agent reported. Nothing is started. */
    inherited(sourceId) { return sideChatInherits(sessions.get(String(sourceId))?.config); },
    /** A main conversation's side conversation, running. Created by forking the main conversation when it has none. */
    async open({ sourceId }) {
      return locked("side:" + String(sourceId), async () => {
        const key = String(sourceId), source = sessions.get(key) || store.get(key);
        if (!source) throw new AcpError("Side conversation needs its main conversation", "session_not_found");
        // Rule 2: there is nothing to fork until the main conversation has an adapter session of its own, and a message in
        // it. Measured on one host: Pi and Codex both refuse to fork a conversation that has no message yet, and whatever
        // is asked beside one would have nothing to be beside. The reason is given here, in words, instead of the adapter's.
        if (!source.sessionId) throw new AcpError("The main conversation has not started", "side_chat_unstarted");
        if (!store.readEvents(key, { sinceSeq: 0, limit: 64 }).events.some(event => event?.type === "user_message")) throw new AcpError("The main conversation has not started", "side_chat_unstarted");
        if (!supportsSessionAction(source.capabilities, "fork")) throw new AcpError("Adapter does not advertise session fork", "side_chat_unsupported");
        // One that ended for good is not brought back: the next one is a new conversation.
        const existing = ofSource(key);
        if (existing && !existing.closedAt) return await this.ensure(existing.id);
        await endOthers();
        const profile = source.profile || await getProfile(source.profileId);
        if (!profile) throw new AcpError("Connection profile is unavailable", "profile_missing");
        const id = "side-" + newSessionId();
        // Rule 1: the fork is asked for from a new connection by the main conversation's adapter session
        // identifier. Nothing is sent to the main conversation, whether it is idle or in a turn.
        const session = build({ id, profile, agent: source.agent, cwd: source.cwd, remotePath: source.remotePath,
          configuredRemotePath: source.configuredRemotePath, remoteRuntimeDir: source.remoteRuntimeDir, agentPath: source.agentPath,
          permission: source.requestedPermission, modeId: source.config?.mode, model: source.config?.model,
          forkSessionId: source.sessionId, forkConfig: structuredClone(source.config || {}),
          side: { sourceId: key, sourceSessionId: source.sessionId, sourceDshSessionId: source.dshSessionId || "", rules: SIDE_CHAT_RULES_VERSION, createdAt: Date.now() } });
        sessions.set(id, session);
        try { await session.start(); }
        catch (error) {
          sessions.delete(id);
          try { store.remove(id); } catch {}
          throw error;
        }
        store.upsert(recordOf(session));
        return session;
      });
    },
    /** The running side conversation with this identifier, resuming its record when its process has ended. */
    async ensure(id) {
      const key = String(id), record = store.get(key);
      if (!record?.side) throw new AcpError("Side conversation not found", "session_not_found");
      // Asked for again while it is running: it stays, even if it was to be released when its answer was done.
      const live = sessions.get(key);
      if (live?.alive) { delete live.sideEndWhenIdle; return live; }
      await endOthers(key);
      return await runtime().resume(key, {});
    },
    /** Rule 3: the standing instructions go with the first message of a side conversation. */
    preamble(session) { return sideChatPreamble(store.readEvents.bind(store), session.id); },
    /**
     * Rule 5: a side conversation that is not on screen holds no Agent. One that
     * is answering is left to finish — the answer is kept for when its panel
     * returns — and is released when that turn is over; an idle one is released
     * at once. What was said stays, and nothing else does.
     */
    async release(id) {
      const session = sessions.get(String(id));
      if (!session?.side) return { ok: true, id: String(id), running: false };
      if (session.busy) {
        session.sideEndWhenIdle = true;
        session.subscribe(event => {
          if (!session.sideEndWhenIdle || event?.type !== "stop" || session.busy) return;
          delete session.sideEndWhenIdle;
          void runtime().detach(session.id, "side-chat-hidden").catch(() => {});
        });
        return { ok: true, id: session.id, running: true, releasesWhenIdle: true };
      }
      await runtime().detach(session.id, "side-chat-hidden");
      return { ok: true, id: session.id, running: false };
    },
    /**
     * A side conversation ends when it is closed — its tab — or with the main
     * conversation it belongs to. A turn being written is cancelled, its process
     * is released at once, and nothing of it is kept: no record, no journal. It
     * is the same end a conversation has when it is deleted.
     */
    async end(id) {
      const key = String(id), record = store.get(key);
      if (!record?.side) {
        if (sessions.has(key)) await runtime().detach(key, "side-chat-ended");
        return { ok: true, id: key, ended: false };
      }
      // A fork still being made holds the main conversation's side lock: the end
      // waits for it, and then takes what it made as well.
      const take = async () => {
        try { await runtime().close(key); }
        catch (error) {
          if (error?.code !== "fork_busy") throw error;
          await locked("side:" + String(record.side.sourceId), async () => {});
          await runtime().close(key);
        }
      };
      await take();
      return { ok: true, id: key, ended: true };
    },
    /** Rule 7: a side conversation ends with the main conversation it belongs to, and nothing of it is kept. */
    async endOfSource(sourceId) {
      const ended = [];
      for (const record of store.list().filter(item => item.side?.sourceId === String(sourceId))) {
        await this.end(record.id);
        ended.push(record.id);
      }
      return ended;
    },
  };
}
