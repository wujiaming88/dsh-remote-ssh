/**
 * The parts of a side chat panel that need no DOM (docs/SIDE_CHAT.md), so each
 * can be checked on its own.
 */

/**
 * Text offered by a main conversation's selection toolbar, waiting for the side
 * chat panel of that conversation to take it. A panel may already be open when
 * the text is offered, or may be opened for it: both read the same queue.
 */
export function createSideChatBridge() {
  const offered = new Map(), listeners = new Set();
  return {
    offer(dshSessionId, text) {
      const key = String(dshSessionId);
      if (!key || typeof text !== 'string' || !text.trim()) return false;
      offered.set(key, [...(offered.get(key) || []), text]);
      for (const listener of listeners) listener(key);
      return true;
    },
    /** Everything offered for a conversation since it was last taken. */
    take(dshSessionId) {
      const key = String(dshSessionId), text = offered.get(key) || [];
      offered.delete(key);
      return text;
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}

/**
 * What the Agent said of a failure besides its message, as the failure reaches the page: its own report under `reason`
 * where the Host passes one, else — for a failure the Host writes as the Agent's message, a middle dot, and what the
 * Agent said besides it — that second part. Nothing when the Agent said nothing more. Either way it is the Agent's
 * report that is read, never the name of the Agent.
 * @param failure the failure as the Host answered it
 */
export function agentFailureReasonOf(failure) {
  const own = failure?.reason;
  if (typeof own === 'string' && own.trim()) return own.trim();
  // The message as the page's own request function gives a failed answer (`error`, a string), or as the Host wrote it.
  const message = String(typeof failure?.error === 'string' ? failure.error : failure?.message || ''), at = message.indexOf(' · ');
  return at < 0 ? '' : message.slice(at + 3).split(' | ')[0].trim();
}

/**
 * Why a side chat could not be opened, in words of the interface. The one the Agent itself reports — that the
 * conversation to fork is still answering — is said by what it reported, never by which Agent reported it. Anything else
 * keeps what the Host said.
 * @param failure the failure as the Host answered it, when its answer failed
 */
export function sideChatFailureText(code, t, fallback, failure) {
  if (agentFailureReasonOf(failure) === 'session_busy') return t('side.failed.busy');
  const known = {
    side_chat_unstarted: 'side.failed.unstarted',
    side_chat_unsupported: 'side.failed.unsupported',
    fork_unsupported: 'side.failed.unsupported',
    fork_config_unconfirmed: 'side.failed.unconfirmed',
    session_archived: 'side.failed.archived',
    session_closed: 'side.failed.ended',
    // Ended and discarded — it is not in the store any more.
    acp_not_found: 'side.failed.ended',
    // The conversation on screen has no remote conversation to be beside.
    binding_mismatch: 'side.failed.notRemote',
  }[code];
  return known ? t(known) : String(fallback || t('side.failed.other'));
}

/** Whether a transcript that scrolled stays with its newest content: only while its reader is at the end. */
export function followsTail(viewport, threshold = 48) {
  if (!viewport) return true;
  return viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= threshold;
}

/**
 * The configuration a side chat's composer shows before the side chat has an
 * Agent of its own: what it starts with — its main conversation's reported
 * modes and models — with whatever the person chose in place of that.
 * @param inherited what the Host said a side chat starts with, or null
 * @param choice    what was chosen before the side chat started, by `mode` and by config identifier
 */
export function startConfiguration(inherited, choice) {
  if (!inherited) return null;
  const chosen = choice || {};
  const withChoice = (value, key) => value && chosen[key] !== undefined ? { ...value, currentValue: chosen[key] } : value;
  const configOptions = Array.isArray(inherited.configOptions) ? inherited.configOptions.map(option => {
    const id = String(option?.id ?? option?.configId ?? '');
    return id && chosen[id] !== undefined ? { ...option, currentValue: chosen[id] } : option;
  }) : undefined;
  return {
    models: withChoice(inherited.models, inherited.models?.configId),
    reasoning: withChoice(inherited.reasoning, inherited.reasoning?.configId),
    modes: inherited.modes && chosen.mode !== undefined ? { ...inherited.modes, currentModeId: chosen.mode } : inherited.modes,
    ...(configOptions?.length ? { configOptions } : {}),
  };
}

/**
 * What a person chose in the composer before the side chat had an Agent to
 * apply it to. Kept here, shown in place of the inherited value, and applied
 * the moment the side chat starts — before its first message is sent.
 */
export function createStartChoice() {
  let choice = {}, listener = null;
  const changed = () => { if (listener) listener(); };
  return {
    get: () => choice,
    subscribe(fn) { listener = fn; return () => { if (listener === fn) listener = null; }; },
    /** Records one change made in the composer: `acpSetMode` with a mode, `acpSetConfig` with a config identifier. */
    choose(method, payload) {
      choice = { ...choice, [method === 'acpSetMode' ? 'mode' : payload.configId]: method === 'acpSetMode' ? payload.modeId : payload.value };
      changed();
    },
    /** Applies it to a side chat that is running. The mode goes first, so that the rest is set in an Agent already in the mode it is to answer in. */
    async apply(action) {
      if (choice.mode !== undefined) await action('acpSetMode', { modeId: choice.mode });
      for (const [configId, value] of Object.entries(choice)) if (configId !== 'mode') await action('acpSetConfig', { configId, value });
    },
    clear() { if (Object.keys(choice).length) { choice = {}; changed(); } },
  };
}

/**
 * Questions a person can start a side chat with, in words of the interface:
 * about the main conversation, or — when text was offered to the side chat —
 * about that text. They are the interface's own: nothing is read from anywhere
 * to write them.
 * @param t      the interface's words
 * @param quoted whether text was offered to the side chat
 */
export function sideChatStarters(t, quoted) {
  return (quoted ? ['meaning', 'problem', 'relate'] : ['progress', 'why', 'risks']).map(key => ({ key, text: t('side.suggest.' + key) }));
}
