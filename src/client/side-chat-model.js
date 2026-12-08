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

/** Why a side chat could not be opened, in words of the interface. Anything else keeps what the Host said. */
export function sideChatFailureText(code, t, fallback) {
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
