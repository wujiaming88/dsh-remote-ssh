// The menu of a path in the workspace of a conversation — a file or a folder of the tree, a file the search found, a file Git
// reported as changed — shown by the app's own context-menu service. The plugin's entry registers the kind of target with the
// service once (src/client/index.js) and, each time a menu opens, is asked for the items; this decides them. What an item does is
// the page's, where the file is downloaded, opened and named: the page (src/client/files.js) gives its ways to this module while
// it is on screen, and the items are given those of the conversation and the tab whose row was right-clicked.
//
// An item is offered only where it applies. A folder is not downloaded, referenced or asked about. The absolute path is offered
// only where the Host has said where the workspace is. A change Git reports as deleted is not opened in the editor, as the button
// under its diff is not. Referencing is offered wherever the file is, and says so when the conversation is not showing its
// composer. A question to the side chat is offered only where the conversation is showing its chat, which is where the plugin
// offers its side chat for text selected in the conversation.
//
// Nothing here creates, renames, moves or deletes a file, and nothing stages or commits.
import { gitStatusKey } from './workspace-views-model.js';
import { insertIntoDraft } from './draft-bridge.js';

/** The kind of menu target this plugin registers with the app's service: its own, for a path on the remote host. The app's own `file` and `directory` kinds are not reused: their items read the local disk. */
export const PATH_MENU_TARGET = 'remote-workspace-path';

/** The keys under which the plugin registers the glyphs of its menu items with the app (src/client/index.js), and the glyph of each. */
export const MENU_ICON_PREFIX = 'remote-ssh.menu.';
export const MENU_ICONS = Object.freeze({ download: 'download', copy: 'copy', reference: 'message', 'sideChat': 'branch', open: 'edit' });

/**
 * What the row that was right-clicked is. The service keeps it as it is when the gesture is made, so it is plain data.
 *
 * - `sessionId`, `tab` — the conversation and the tab that show the row.
 * - `path` — the path as the tree, the search or Git reported it: below the root of the workspace.
 * - `entry` — `file`, `directory`, or `change` for a file Git reported as changed.
 * - `changes` — for a change, what Git said of it in each list it is in (gitChangeFacts); nothing otherwise.
 */
export function pathMenuTarget(sessionId, tab, { path, entry, changes = [] }) {
  return { kind: PATH_MENU_TARGET, value: { sessionId: String(sessionId), tab: String(tab ?? ''), path, entry, changes } };
}

const pages = new Map();
const pageKey = value => JSON.stringify([value.sessionId, value.tab]);

/**
 * The page of a conversation's files gives the ways it has while it is on screen, and takes them back with the function this
 * returns. `ways` is a holder (`current`) whose content is the page's as it stands each time it is drawn.
 */
export function publishPathMenuPage(sessionId, tab, ways) {
  const key = JSON.stringify([String(sessionId), String(tab ?? '')]);
  pages.set(key, ways);
  return () => { if (pages.get(key) === ways) pages.delete(key); };
}

/**
 * The ways of the page that shows the row that was right-clicked: where the Host said the workspace is (`root`), whether a
 * transfer or a read is under way (`busy`), and `download(path)`, `open(path)` and `say(text)`.
 */
export const pathMenuPage = target => pages.get(pageKey(target.value))?.current;

/**
 * Where a path is on the remote host: where the Host said the root of the workspace is, then the path as it was reported below
 * it — the way the Host itself names a folder of the workspace. Nothing when the Host has not said where the workspace is.
 */
export function absolutePath(root, path) {
  return root ? root.replace(/\/+$/, '') + '/' + String(path).replace(/^\/+/, '') : '';
}

/**
 * The words by which a path is referenced — put into the draft of a conversation, or asked about in its side chat. The path as it
 * was reported, in back ticks as the Agents themselves write paths; for a change, what Git said of it in each list it is in:
 * the list, what happened to the file, and how much of it where Git counted — and no number where Git counted none.
 */
export function pathReference({ path, entry, changes }, t) {
  const said = entry === 'change' ? changes.map(fact => t(fact.list === 'staged' ? 'git.staged' : 'git.unstaged') + '：' + t(gitStatusKey(fact.status))
    + (Number.isSafeInteger(fact.additions) ? ' ' + t('git.additions', { count: fact.additions }) : '')
    + (Number.isSafeInteger(fact.deletions) ? ' ' + t('git.deletions', { count: fact.deletions }) : '')) : [];
  return '`' + path + '`' + (said.length ? '（' + said.join('；') + '）' : '');
}

/**
 * The items of the menu of one row, in the order they are shown, each only where it applies.
 * @param target  what the row is (pathMenuTarget)
 * @param t       the words of the interface
 * @param page    the ways of the page that shows the row (pathMenuPage)
 * @param ask     the way to offer text to the side chat of the conversation, where its chat is showing; `undefined` where it is not
 * @param notify  the app's own notice, shown briefly; its second argument says whether all went well
 */
export function pathMenuActions(target, { t, page, ask, notify }) {
  // The page that shows the row is where every item acts. A menu that outlives it — the row's page went while it was open — offers nothing.
  if (!page) return [];
  const { sessionId, path, entry, changes } = target.value;
  const icon = name => ({ key: MENU_ICON_PREFIX + name });
  // A change Git reports as deleted in a list is gone from the workspace as that list sees it, as the button under its diff knows.
  const deleted = changes.some(fact => fact.status === 'deleted');
  const opening = entry === 'file'
    ? [{ id: 'download', label: t('pathMenu.download'), icon: icon('download'), disabled: page.busy, run: () => page.download(path) }]
    : entry === 'change' && !deleted ? [{ id: 'open', label: t('git.openFile'), icon: icon('open'), run: () => page.open(path) }] : [];
  // The absolute path is copied only where the Host said where the workspace is: it is not made up.
  const absolute = absolutePath(page.root, path);
  const copy = async text => {
    try { await navigator.clipboard.writeText(text); notify(t('pathMenu.copied'), true); }
    // The browser did not let the page copy: the path is said where it can be read and copied by hand.
    catch { page.say(t('pathMenu.copyRefused', { path: text })); }
  };
  const copying = [
    ...(absolute ? [{ id: 'copyPath', label: t('pathMenu.copyPath'), icon: icon('copy'), run: () => copy(absolute) }] : []),
    { id: 'copyRelativePath', label: t('pathMenu.copyRelativePath'), icon: icon('copy'), run: () => copy(path) },
  ];
  const reference = pathReference(target.value, t);
  const asking = entry === 'directory' ? [] : [
    { id: 'reference', label: t('pathMenu.reference'), icon: icon('reference'), run: () => {
      // The text is put into the draft of the conversation; it sends nothing and attaches nothing. Where the draft cannot take
      // it — no page shows the composer, or a message is on its way — that is said, and nothing is done quietly.
      const outcome = insertIntoDraft(sessionId, reference);
      if (outcome !== 'added') notify(t(outcome === 'sending' ? 'pathMenu.sending' : 'pathMenu.noComposer'), false);
    } },
    // The path, and for a change what Git said of it, is the question's context: offered to the side chat as selected text is.
    ...(ask ? [{ id: 'sideChat', label: t('acp.askInSideChat'), icon: icon('sideChat'), run: () => { ask(reference); } }] : []),
  ];
  // Each group that follows another is set apart from it.
  const items = [];
  for (const group of [opening, copying, asking]) {
    if (!group.length) continue;
    if (items.length) group[0] = { ...group[0], separatorBefore: true };
    items.push(...group);
  }
  return items;
}
