/**
 * Slash commands are read at the caret, as the app's own input trigger reads them (ADAPT:
 * dsh-client-ui-input-trigger/src/core/detect.ts): a slash opens at the start, after whitespace or
 * after punctuation, but not after a word character (`你好/` is not a command). Slashes in a URL
 * stay dead: after a non-whitespace `:` and directly after another `/`. The scan runs left from the
 * caret to the first whitespace, so a slash in the middle of a draft opens like one at its start.
 */
const WORD_CHAR = /[\p{L}\p{N}_]/u;
const WHITESPACE = /\s/u;

// Up to where the caret is — the text's end when no usable caret was given.
const upToCaret = (value, caret) => value.slice(0, Number.isInteger(caret) && caret >= 0 ? Math.min(caret, value.length) : value.length);

function boundaryOk(draft, index) {
  if (index === 0) return true;
  const prev = draft.charAt(index - 1);
  if (WHITESPACE.test(prev)) return true;
  if (WORD_CHAR.test(prev)) return false;
  if (prev === '/') return false;
  return !(prev === ':' && index >= 2 && !WHITESPACE.test(draft.charAt(index - 2)));
}

/** The slash token at the caret (query included), or null when no `/` opens a command there. */
export function slashCommandAt(value, caret) {
  if (typeof value !== 'string') return null;
  const before = upToCaret(value, caret);
  for (let i = before.length - 1; i >= 0; i--) {
    const ch = before.charAt(i);
    if (WHITESPACE.test(ch)) return null;
    if (ch !== '/' || !boundaryOk(before, i)) continue;
    return { start: i, query: before.slice(i + 1) };
  }
  return null;
}

/**
 * The draft with its current slash token (up to the caret) replaced by `text`, and the caret that
 * follows that text. Text after the caret stays as it is, as `replaceMention` does for `@`.
 */
export function pickSlashCommand(value, caret, text = '') {
  if (typeof value !== 'string') return null;
  const before = upToCaret(value, caret), found = slashCommandAt(value, caret);
  if (!found) return null;
  return { value: before.slice(0, found.start) + text + value.slice(before.length), caret: found.start + text.length };
}
