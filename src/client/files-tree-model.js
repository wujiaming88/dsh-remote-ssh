// The directory tree of a conversation's remote workspace (src/client/files.js): what is kept of it, and the rows it is drawn as.
// Decided without React, the DOM or the network. The Host lists one folder at a time, as it always has; the tree asks for a
// folder when it is first opened and keeps what came, so a folder is listed once however often it is opened and closed again.
import { fileEntryPath } from './files-model.js';

/** The workspace's root folder, as the Host names it. It has no row of its own: its entries are the tree's first level. */
export const ROOT = '.';

/** Natural, case-insensitive name order — `file2` before `file10` — as the app's own tree keeps it. */
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** The entries of one folder in the order they are drawn: folders first, then everything else, each by name. */
export function sortedEntries(entries) {
  return [...entries].sort((a, b) => Number(b.type === 'directory') - Number(a.type === 'directory') || byName.compare(a.name, b.name));
}

/**
 * The folders on the way to a path, outside the root: the ones to open for the path to be seen. A path may come from outside as a
 * tool named it, absolute: it lies in the workspace only under `root`, where the Host said the workspace is; for one elsewhere
 * nothing is opened.
 */
export function foldersOf(path, root = '') {
  const base = root.replace(/\/$/, '');
  const inside = path.startsWith('/') ? base && path.startsWith(base + '/') ? path.slice(base.length + 1) : '' : path;
  const parts = String(inside).split('/').filter(Boolean);
  return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join('/'));
}

/** The tree with a folder opened or closed. What was read for it stays: opening it again lists nothing anew. */
export function toggled(tree, path) {
  return { ...tree, open: tree.open.includes(path) ? tree.open.filter(open => open !== path) : [...tree.open, path] };
}

/** The tree with the folders on the way to a path opened, for a file that is opened from elsewhere. */
export function revealed(tree, path, root) {
  const missing = foldersOf(path, root).filter(folder => !tree.open.includes(folder));
  return missing.length ? { ...tree, open: [...tree.open, ...missing] } : tree;
}

/**
 * What is kept for one folder. Nothing is kept for a folder that was never asked for.
 *
 * - `{ reading: true }` — its listing is under way, and nothing of it is on hand.
 * - `{ entries, truncated }` — what the Host listed.
 * - `{ error }` — it could not be read, and nothing of it is on hand.
 * - `{ entries, truncated, error }` — it could not be read again; what was listed before stays.
 * - `{ entries, truncated, reading: true }` — it is being read again; what was listed before stays meanwhile.
 */
export const beingRead = folder => !!folder?.reading;

/** A folder's listing is asked for. What was listed before stays, and says that it is being read again. */
export function folderReading(folder) {
  if (!folder) return { reading: true };
  const { error, ...onHand } = folder;
  return { ...onHand, reading: true };
}

/** What is kept for a folder once the Host answered: what it listed, or why it could not — over what was on hand, if anything. */
export function folderRead(folder, result, failed) {
  if (result?.ok && Array.isArray(result.entries)) return { entries: result.entries, truncated: result.truncated === true };
  // A listing that failed is not an empty folder: nothing is drawn as listed that the Host did not list.
  const { reading, ...onHand } = folder || {};
  return { ...onHand, error: failed };
}

/**
 * The rows the tree is drawn as, from the root down through the folders that are open: each entry in the order it is drawn,
 * and under an open folder a line saying how it stands — that its entries are being read, that it could not be read, that it is
 * empty, or, where its entries end, that the Host cut the listing short.
 *
 * Each row is `{ kind: 'entry', entry, path, name, depth }` — `entry` is `directory`, `file` or anything else the Host named,
 * and a directory says whether it is `expanded` — or `{ kind: 'note', note, path, depth, error }`.
 */
export function treeRows(tree) {
  const rows = [];
  function level(path, depth) {
    const folder = tree.folders[path];
    if (!folder || folder.entries === undefined && folder.error === undefined) { rows.push({ kind: 'note', note: 'loading', path, depth }); return; }
    if (folder.error !== undefined) rows.push({ kind: 'note', note: 'failed', path, depth, error: folder.error });
    if (folder.reading) rows.push({ kind: 'note', note: 'loading', path, depth });
    const entries = folder.entries === undefined ? [] : sortedEntries(folder.entries);
    if (folder.entries !== undefined && entries.length === 0) rows.push({ kind: 'note', note: 'empty', path, depth });
    for (const entry of entries) {
      const child = fileEntryPath(path, entry.name), directory = entry.type === 'directory';
      rows.push({ kind: 'entry', entry: entry.type, path: child, name: entry.name, depth, ...(directory ? { expanded: tree.open.includes(child) } : {}) });
      if (directory && tree.open.includes(child)) level(child, depth + 1);
    }
    if (folder.truncated) rows.push({ kind: 'note', note: 'truncated', path, depth });
  }
  level(ROOT, 0);
  return rows;
}
