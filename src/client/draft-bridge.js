// Where the composer of each conversation on screen is, for the plugin's other parts.
//
// The draft of a conversation is held by its ComposerSession (src/client/composer-session.js), which lives on whether or not a
// page draws it. A part of the plugin other than the conversation's own page — the menu of a file in its workspace
// (src/client/workspace-path-menu.js) — puts text into that draft only while the conversation's page shows its composer: text
// written where the person cannot see it and edit it is not the person's to send.

const showing = new Map();

/** The page of a conversation shows the composer `composer` until the function this returns has been called. */
export function showComposer(sessionId, composer) {
  const key = String(sessionId);
  showing.set(key, composer);
  return () => { if (showing.get(key) === composer) showing.delete(key); };
}

/** How the composer of a conversation stands: `shown`, and able to take text; `sending`, so unable to; or `absent`, no page showing it. */
export function composerState(sessionId) {
  const composer = showing.get(String(sessionId));
  return composer === undefined ? 'absent' : composer.getSnapshot().sending ? 'sending' : 'shown';
}

/** What a draft holds with `text` after it: set apart by a space, unless the draft is empty or ends in a space or a line break. */
export function draftWithText(draft, text) {
  const value = String(draft ?? '');
  return !value || /\s$/.test(value) ? value + text : value + ' ' + text;
}

/**
 * Puts `text` after what the draft of the conversation holds.
 * @returns `added`; `sending`, while a message of the conversation is on its way and the draft cannot change; or `absent`, when no
 *   page shows the composer.
 */
export function insertIntoDraft(sessionId, text) {
  const state = composerState(sessionId);
  if (state !== 'shown') return state;
  showing.get(String(sessionId)).setDraft(draft => draftWithText(draft, text));
  return 'added';
}
