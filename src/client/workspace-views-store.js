// What the search, the Git view and the directory tree of a conversation's workspace keep while the person is elsewhere in the
// tab, and where an unsaved edit lives. Decided without React, the DOM or the network: the views ask, the page
// (src/client/files.js) keeps.
import { formatError } from './api.js';
import { timeAgo } from './conversation-header-model.js';
import { gitListsOf } from './workspace-views-model.js';

/** Nothing asked and nothing answered in any view, no folder open and none listed: what the tab starts with, and what a change of conversation leaves. */
export function emptyWorkspaceViews() {
  return {
    search: { query: '', kind: 'content', caseSensitive: false, selected: 0, answer: { status: 'idle' } },
    // The tree: which folders outside the root are open, and what was read for each folder (src/client/files-tree-model.js).
    tree: { open: [], folders: {} },
    // `reading` says a read of the Git status is under way, from the moment it is asked for until its answer is on hand.
    // `filter` is the list shown — every file, those not staged yet, or those staged; `selected` the file whose changes are open, on
    // which side (`basis`) its diff is read; `attachments` says whether what was uploaded is folded into one row.
    git: { read: null, reading: false, filter: 'all', selected: null, basis: 'unstaged', file: null, attachments: true },
  };
}

/** Whether two searches are one search: the same text, looked for in the same way. */
export function sameSearch(one, other) {
  return !!one && !!other && one.query === other.query && one.kind === other.kind && one.caseSensitive === other.caseSensitive;
}

/**
 * Whether the answer on hand is an answer to the search as it stands. One that is not — nothing was ever asked, or the
 * person left before the answer came — is still shown as the answer to the search it answers, and is no reason not to ask
 * for the one standing now.
 */
export function answerIsFor(answer, search) { return sameSearch(answer?.search, search); }

/**
 * Whether the Git status is read when the person comes to its view: only when nothing has been read for this conversation.
 * A report on hand stays as it was — with the file selected in it and its diff — until it is read again: when the person asks,
 * when the app does, or when a turn of the conversation has ended while a report is drawn.
 */
export const statusUnread = read => read === null;

/** What the Host's answer to a read of the status is kept as. `at` is the moment the answer came, by this page's clock. */
export function statusRead(result, at) {
  if (result.ok) return { status: 'ready', report: result, at };
  return result.code === 'not_git_repository' ? { status: 'notRepository', at } : { status: 'failed', error: formatError(result), at };
}

/**
 * What the Git view keeps once a report that was read again is on hand. The file selected in it stays selected when Git still
 * reports it, and its diff is said to be stale — it was read against the report before — so that the view reads it again, on the
 * side it is still in. One Git no longer reports, or a report that could not be read, leaves nothing selected.
 */
export const statusReloaded = (view, read) => {
  const kept = { ...view, read, reading: false };
  if (read.status !== 'ready' || view.selected === null) return { ...kept, selected: null, file: null };
  const lists = gitListsOf(read.report, view.selected);
  if (lists.length === 0) return { ...kept, selected: null, file: null };
  return { ...kept, basis: lists.includes(view.basis) ? view.basis : lists[0], file: { status: 'stale' } };
};

/** When the report on hand was read, in words of how long ago that was, as the conversation's header says its own moments; nothing when no report is kept. */
export function statusReadAt(read, now, t) {
  if (read?.status !== 'ready') return '';
  return t('git.readAt', { ago: timeAgo(read.at, now, t) });
}

/*
 * An unsaved edit belongs to its file. The file on the page (`shown`: what was read, what was typed, the way it was shown)
 * holds its own; one that left the page with unsaved edits is kept aside (`kept`, under its path) and comes back with them
 * when it is opened from elsewhere, without being read again. Nothing of a file is kept once its edits are saved or discarded.
 */
const edited = file => !!file?.preview && !file.preview.binary && file.content !== file.preview.content;

/** The files kept aside, with the one on the page among them when it leaves it with unsaved edits. */
export function withShown(kept, shown) { return edited(shown) ? { ...kept, [shown.preview.path]: shown } : kept; }
/** Every file with unsaved edits: those kept aside, and the one on the page when it has them. */
export function unsavedFiles(kept, shown) { return Object.keys(withShown(kept, shown)); }
/** The files kept aside, once `path` is back on the page. */
export function withoutKept(kept, path) {
  if (!Object.hasOwn(kept, path)) return kept;
  const next = { ...kept }; delete next[path]; return next;
}
