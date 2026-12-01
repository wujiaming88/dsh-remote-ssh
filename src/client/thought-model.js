import {visibleTranscriptItem} from './transcript-model.js';

// Match the native reasoning preview cadence: update only after a paragraph's
// first line completes, avoiding a continually reflowing half-written summary.
export function thoughtSummary(rawText, running = false) {
  const text = String(rawText || '').replace(/\r\n?/g, '\n');
  // Completion uses the same last completed paragraph as streaming; do not
  // jump back to the first paragraph when the activity marker disappears.
  // A separator itself completes the first line of the preceding paragraph.
  const paragraphs = text.split(/\n(?:[\t ]*\n)+/);
  for (let i = paragraphs.length - 1; i >= 0; i--) {
    const newline = paragraphs[i].indexOf('\n');
    if (newline !== -1 || i < paragraphs.length - 1) {
      const line = paragraphs[i].split('\n', 1)[0].replaceAll('**', '').trim();
      if (line) return line;
    }
  }
  return running ? '' : text.split('\n', 1)[0].replaceAll('**', '').trim();
}
export function thoughtIsStreaming(item, items, running) {
  // Pi can append a non-rendered state record after Thought. Tail identity is
  // the last visible transcript item, never an invisible protocol receipt.
  const tail=items.findLast(candidate=>visibleTranscriptItem(candidate));
  return !!running && item?.type === 'thought' && item.streaming !== false && item.inherited !== true && tail?.key === item.key;
}
// RunningTail already owns the live activity state. Suppress only a label-only
// streaming tail; a completed-paragraph preview is content, not a duplicate.
export function isRedundantThoughtTail(item, items, running) {
  return thoughtIsStreaming(item, items, running) && thoughtSummary(item?.text, true) === '';
}
export function visibleThoughtItems(items, running, allItems = items) {
  return items.filter(item => !isRedundantThoughtTail(item, allItems, running));
}
