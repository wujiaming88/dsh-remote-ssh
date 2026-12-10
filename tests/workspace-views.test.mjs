import test from 'node:test';
import assert from 'node:assert/strict';
import { GIT_STATUS, gitEntryView, gitFileChanges, gitDiffView, gitFiles, gitListsOf, isAttachment, groupSearchResults, searchLineParts, searchSteps, openRemoteTerminal, withReason } from '../src/client/workspace-views-model.js';
import { emptyWorkspaceViews, sameSearch, answerIsFor, statusUnread, statusRead, statusReadAt, statusReloaded, unsavedFiles, withShown, withoutKept } from '../src/client/workspace-views-store.js';
import { ROOT, beingRead, folderRead, folderReading, foldersOf, revealed, sortedEntries, toggled, treeRows } from '../src/client/files-tree-model.js';
import { headerMessages } from '../src/client/conversation-header-model.js';
import { gitChangeFacts } from '../src/client/workspace-views-model.js';
import { PATH_MENU_TARGET, MENU_ICON_PREFIX, pathMenuTarget, publishPathMenuPage, pathMenuPage, absolutePath, pathReference, pathMenuActions } from '../src/client/workspace-path-menu.js';
import { showComposer, composerState, draftWithText, insertIntoDraft } from '../src/client/draft-bridge.js';

const t = (key, args) => args ? key + ' ' + JSON.stringify(args) : key;
const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
// The header's own words for a moment, and the name of what was asked for otherwise.
const headerWords = (key, args) => args ? headerMessages.zh[key].replace(/\{(\w+)\}/g, (_, name) => args[name]) : headerMessages.zh[key];
const says = (key, args) => headerMessages.zh[key] ? headerWords(key, args) : key + (args ? ' ' + args.ago : '');

test('The search, the Git view and the tree start with nothing asked, answered or open, and an answer on hand belongs to the search it answers', () => {
  assert.deepEqual(emptyWorkspaceViews(), {
    search: { query: '', kind: 'content', caseSensitive: false, selected: 0, answer: { status: 'idle' } },
    tree: { open: [], folders: {} },
    git: { read: null, reading: false, filter: 'all', selected: null, basis: 'unstaged', file: null, attachments: true },
  });
  const search = { query: 'md', kind: 'names', caseSensitive: false };
  assert.equal(answerIsFor({ status: 'idle' }, search), false, 'nothing was ever answered');
  assert.equal(answerIsFor(undefined, search), false);
  assert.equal(answerIsFor({ status: 'done', search }, search), true);
  assert.equal(answerIsFor({ status: 'failed', search }, search), true, 'a failure is an answer too: it stays, with the way to try again, and is not asked for again on its own');
  for (const other of [{ ...search, query: 'MD' }, { ...search, kind: 'content' }, { ...search, caseSensitive: true }]) {
    assert.equal(sameSearch(search, other), false);
    assert.equal(answerIsFor({ status: 'done', search }, other), false, 'text typed on, or a choice changed: the answer on hand is for the search it answers, not for the one standing now');
  }
});

test('The Git status is read when the person comes to its view only when nothing has been read for the conversation; an answer is kept as what it was, dated the moment it came', () => {
  const at = Date.UTC(2026, 11, 10, 3, 0, 0);
  const report = { ok: true, unstaged: [], staged: [], branch: 'main' };
  const ready = statusRead(report, at), outside = statusRead({ ok: false, code: 'not_git_repository' }, at), failed = statusRead({ ok: false, code: 'git_failed', error: 'git exited with 128' }, at);
  assert.deepEqual(ready, { status: 'ready', report, at });
  assert.deepEqual(outside, { status: 'notRepository', at }, 'a workspace outside a repository is an answer, not a report');
  assert.deepEqual(failed, { status: 'failed', error: 'git exited with 128', at }, 'a failure keeps the reason the Host gave');
  assert.equal(statusRead({ ok: false }, at).error, 'Request failed', 'with no reason given, the usual words');
  // Nothing read: read. A report, or an answer that said there was none to have: kept, and read again only when asked.
  assert.deepEqual([null, ready, outside, failed].map(statusUnread), [true, false, false, false]);
});

test('A report of Git\u2019s that was read again replaces the one before; the file selected in it stays selected while Git still reports it, on a side it is still in, and its diff is to be read again — it was read against the report before. One Git no longer reports is no longer selected', () => {
  const at = Date.UTC(2026, 11, 10, 3, 0, 0);
  const report = { ok: true, unstaged: [{ path: 'a.js', status: 'modified' }, { path: 'both.js', status: 'modified' }], staged: [{ path: 'both.js', status: 'modified' }] };
  const before = { read: { status: 'ready', report, at }, reading: true, filter: 'unstaged', selected: 'a.js', basis: 'unstaged', file: { status: 'ready', file: { path: 'a.js' } }, attachments: true };
  // Still reported: it stays selected, and its diff — read against the report before — is said to be stale, so that the view reads it again.
  const fresh = statusRead({ ok: true, unstaged: [{ path: 'a.js', status: 'modified', additions: 2, deletions: 1 }], staged: [], branch: 'main' }, at + 1000);
  const again = statusReloaded(before, fresh);
  assert.deepEqual([again.selected, again.file, again.basis, again.reading, again.read, again.filter, again.attachments], ['a.js', { status: 'stale' }, 'unstaged', false, fresh, 'unstaged', true]);
  // A file shown as it is staged, which Git now reports only as not staged: read again on the side it is still in.
  const stagedSide = { ...before, selected: 'both.js', basis: 'staged', file: { status: 'ready', file: { path: 'both.js' } } };
  const onlyUnstaged = statusRead({ ok: true, unstaged: [{ path: 'both.js', status: 'modified' }], staged: [], branch: 'main' }, at + 1000);
  assert.deepEqual([statusReloaded(stagedSide, onlyUnstaged).basis, statusReloaded(stagedSide, onlyUnstaged).file, statusReloaded(stagedSide, onlyUnstaged).selected], ['unstaged', { status: 'stale' }, 'both.js']);
  const both = statusRead({ ...report, branch: 'main' }, at + 1000);
  assert.deepEqual([statusReloaded(stagedSide, both).basis, statusReloaded(stagedSide, both).file], ['staged', { status: 'stale' }], 'and on the same side while it is still in both lists');
  // No longer reported: nothing is selected, and nothing of its diff is kept.
  const none = statusRead({ ok: true, unstaged: [], staged: [], branch: 'main' }, at + 1000);
  assert.deepEqual([statusReloaded(before, none).selected, statusReloaded(before, none).file], [null, null]);
  // A read that failed leaves no report to select from, and keeps its reason.
  const failed = statusReloaded(before, statusRead({ ok: false }, at));
  assert.deepEqual([failed.selected, failed.file, failed.read.status, failed.read.error, failed.reading], [null, null, 'failed', 'Request failed', false]);
  assert.deepEqual([statusReloaded(before, statusRead({ ok: false, code: 'not_git_repository' }, at)).selected, statusReloaded(before, statusRead({ ok: false, code: 'not_git_repository' }, at)).read.status], [null, 'notRepository']);
  assert.equal(before.selected, 'a.js', 'the state given is not changed in place');
});

test('The list of changes holds each file Git reported once, for the list shown — every file, those not staged yet, or those staged — and what was uploaded to the conversation is told apart by where Git says it is', () => {
  const report = { ok: true, unstaged: [{ path: 'a.js' }, { path: 'both.js' }, { path: '.dsh-attachments/one.png' }], staged: [{ path: 'both.js' }, { path: 'new.txt' }, { path: '.dsh-attachments/two.png' }] };
  assert.deepEqual(gitFiles(report, 'all'), ['a.js', 'both.js', '.dsh-attachments/one.png', 'new.txt', '.dsh-attachments/two.png'], 'not staged yet in Git\u2019s order, then what is only staged; a file in both lists is one row');
  assert.deepEqual(gitFiles(report, 'unstaged'), ['a.js', 'both.js', '.dsh-attachments/one.png']);
  assert.deepEqual(gitFiles(report, 'staged'), ['both.js', 'new.txt', '.dsh-attachments/two.png']);
  assert.deepEqual(gitFiles(report, 'all').map(path => gitListsOf(report, path)), [['unstaged'], ['unstaged', 'staged'], ['unstaged'], ['staged'], ['staged']], 'each file knows which lists it is in');
  assert.deepEqual(gitListsOf(report, 'gone.txt'), []); assert.deepEqual(gitListsOf(undefined, 'a.js'), []);
  assert.deepEqual([gitFiles(undefined, 'all'), gitFiles({ unstaged: 'x', staged: null }, 'all'), gitFiles(report, 'other')], [[], [], ['a.js', 'both.js', '.dsh-attachments/one.png', 'new.txt', '.dsh-attachments/two.png']], 'with no report, or a list Git did not give, nothing is listed; a list not named is every file');
  assert.deepEqual(['.dsh-attachments/one.png', '.dsh-attachments', 'src/.dsh-attachments/a.png', 'dsh-attachments/a.png', 'a.png'].map(isAttachment), [true, true, false, false, false], 'only what lies in that folder of the workspace');
});

test('What Git reported of one file is said for each list the file is in, and nothing for a file Git did not report', () => {
  const report = { unstaged: [{ path: 'a.js', status: 'modified', additions: 3, deletions: 1 }, { path: 'new', status: 'untracked' }], staged: [{ path: 'a.js', status: 'modified', additions: 2, deletions: 0 }] };
  const both = gitFileChanges(report, 'a.js', t);
  assert.deepEqual(both.map(change => [change.list, change.label, change.additions, change.deletions]), [['unstaged', 'git.status.modified', 3, 1], ['staged', 'git.status.modified', 2, 0]], 'a file in both lists: once for each');
  assert.deepEqual(gitFileChanges(report, 'new', t).map(change => [change.list, change.label, change.additions]), [['unstaged', 'git.status.untracked', undefined]], 'a file Git has not seen has nothing to count');
  assert.deepEqual(gitFileChanges(report, 'README.md', t), [], 'a file Git did not report: nothing is said of it');
  assert.deepEqual(gitFileChanges(undefined, 'a.js', t), [], 'nor is anything said while no report has been read');
  assert.deepEqual(gitFileChanges({ unstaged: [], staged: [] }, 'a.js', t), []);
});

test('The entries of a folder are drawn folders first and in natural order, wherever in the list the Host put them', () => {
  const entries = [{ name: 'file10', type: 'file' }, { name: 'src', type: 'directory' }, { name: 'file2', type: 'file' }, { name: 'B.md', type: 'file' }, { name: 'a.txt', type: 'file' }, { name: 'link', type: 'symlink' }];
  // `file2` before `file10`, and a name's case does not put it after the rest; a link is listed with the files.
  assert.deepEqual(sortedEntries(entries).map(entry => entry.name), ['src', 'a.txt', 'B.md', 'file2', 'file10', 'link']);
  assert.equal(entries[0].name, 'file10', 'what the Host listed is not changed in place');
  assert.deepEqual(sortedEntries([]), []);
});

test('A folder is opened and closed without losing what was read for it, and the folders on the way to a file are opened for it', () => {
  assert.equal(ROOT, '.');
  assert.deepEqual(foldersOf('a.txt'), [], 'a file at the root has no folder to open but the root, which is always shown');
  assert.deepEqual(foldersOf('src/app/main.js'), ['src', 'src/app']);
  const shut = { open: [], folders: { src: { entries: [{ name: 'a', type: 'file' }], truncated: false } } };
  const open = toggled(shut, 'src');
  assert.deepEqual(open, { open: ['src'], folders: shut.folders }, 'opening a folder keeps what was listed for it');
  assert.deepEqual(toggled(open, 'src'), shut, 'and closing it keeps it too, so that nothing is listed anew when it is opened again');
  assert.equal(toggled(open, 'src') === shut, false, 'a new state each time');
  const shown = revealed(open, 'src/app/main.js');
  assert.deepEqual(shown.open, ['src', 'src/app'], 'the folders on the way are opened');
  assert.equal(revealed(shown, 'src/app/main.js'), shown, 'and a tree that already has them open is the tree itself');
});

test('What is kept for a folder: read again over what was on hand, failed over what was on hand, and never an empty folder for a listing that could not be read', () => {
  const listed = { entries: [{ name: 'a', type: 'file' }], truncated: false };
  assert.deepEqual(folderReading(undefined), { reading: true }, 'asked for the first time: nothing of it is on hand');
  assert.deepEqual(folderReading(listed), { ...listed, reading: true }, 'asked for again: what was listed stays meanwhile');
  assert.deepEqual(folderReading({ ...listed, error: 'offline' }), { ...listed, reading: true }, 'and a failure said before gives way to its being read');
  assert.equal(beingRead(undefined), false); assert.equal(beingRead({ reading: true }), true); assert.equal(beingRead(listed), false);
  assert.deepEqual(folderRead(undefined, { ok: true, entries: [{ name: 'a', type: 'file' }], truncated: true }, 'why'), { entries: [{ name: 'a', type: 'file' }], truncated: true });
  assert.deepEqual(folderRead({ ...listed, reading: true }, { ok: true, entries: [], truncated: false }, 'why'), { entries: [], truncated: false }, 'what was listed before gives way to what is listed now');
  assert.deepEqual(folderRead(undefined, { ok: false, error: 'offline' }, 'offline'), { error: 'offline' }, 'a folder that could not be read is not an empty one');
  assert.deepEqual(folderRead({ ...listed, reading: true }, { ok: false }, 'offline'), { ...listed, error: 'offline' }, 'read again and failed: what was listed before stays, with the reason');
  assert.deepEqual(folderRead(undefined, { ok: true, entries: null }, 'unreadable'), { error: 'unreadable' }, 'an answer that lists nothing that can be read is a failure, not an empty folder');
});

test('The rows of the tree are the root\u2019s entries and, under the folders that are open, theirs — each with its depth — and a line under a folder for how it stands', () => {
  const file = name => ({ name, type: 'file' }), folder = name => ({ name, type: 'directory' });
  const entries = [file('file10'), folder('src'), file('file2'), folder('docs'), folder('empty'), folder('broken'), folder('cut'), folder('waiting'), folder('shut')];
  const tree = { open: ['src', 'docs', 'empty', 'broken', 'cut', 'waiting', 'src/app'], folders: {
    [ROOT]: { entries, truncated: false },
    src: { entries: [file('a.txt'), folder('app')], truncated: false },
    'src/app': { entries: [], truncated: false },
    docs: { reading: true },
    empty: { entries: [], truncated: false },
    broken: { error: 'No such directory' },
    cut: { entries: [file('one.txt')], truncated: true, error: 'offline' },
  } };
  // The root does not say that it is being read again on a line of its own...
  // Each row as what it is, its path, its depth, `open` for a folder that is open, and the reason of a failure.
  const words = row => [row.kind === 'note' ? row.note : row.entry, row.path, row.depth, row.expanded === true ? 'open' : '', row.error ?? ''].join(' ').replace(/ +/g, ' ').trim();
  assert.deepEqual(treeRows(tree).map(words), [
    'directory broken 0 open', 'failed broken 1 No such directory',
    'directory cut 0 open', 'failed cut 1 offline', 'file cut/one.txt 1', 'truncated cut 1',
    'directory docs 0 open', 'loading docs 1',
    'directory empty 0 open', 'empty empty 1',
    'directory shut 0',
    'directory src 0 open', 'directory src/app 1 open', 'empty src/app 2', 'file src/a.txt 1',
    'directory waiting 0 open', 'loading waiting 1',
    'file file2 0', 'file file10 0',
  ], 'folders first and in natural order at every level; a folder never asked for and one being read each say so; a failed one says why; what was listed before a failure or a reading stays; a cut listing says so where it ends');
  assert.deepEqual(treeRows({ open: [], folders: {} }), [{ kind: 'note', note: 'loading', path: ROOT, depth: 0 }], 'nothing read for the root: one line says it is being read');
  const again = { open: [], folders: { [ROOT]: { entries, truncated: true, reading: true } } };
  assert.deepEqual(treeRows(again).filter(row => row.depth === 0).map(words), ['loading . 0', 'directory broken 0', 'directory cut 0', 'directory docs 0', 'directory empty 0', 'directory shut 0', 'directory src 0', 'directory waiting 0', 'file file2 0', 'file file10 0', 'truncated . 0'],
    'a root being read again keeps its rows and says so over them, and says at the end that the Host cut its listing');
});

test('When the report on hand was read is said in words of how long ago, in the form the conversation\u2019s header uses; nothing is said while no report is kept', () => {
  const at = Date.UTC(2026, 11, 10, 3, 0, 0);
  const ready = statusRead({ ok: true, unstaged: [], staged: [] }, at);
  assert.deepEqual([at, at + 3 * MINUTE, at + 2 * HOUR, at + 29 * DAY].map(now => statusReadAt(ready, now, says)),
    ['git.readAt 刚刚', 'git.readAt 3 分钟前', 'git.readAt 2 小时前', 'git.readAt 29 天前'], 'when it was read, in words of how long ago, with what the header would say');
  // Further back than that, the header gives the moment itself as a short local date and time.
  const monthLater = statusReadAt(ready, at + 40 * DAY, says);
  assert.ok(monthLater.startsWith('git.readAt ') && !/刚刚|分钟前|小时前|天前|\{/.test(monthLater), monthLater);
  // Not while nothing has been read, nor over an answer that kept no report: the first read is still under way, or the report was cleared with the conversation.
  for (const read of [null, statusRead({ ok: false, code: 'not_git_repository' }, at), statusRead({ ok: false }, at)]) assert.equal(statusReadAt(read, at, headerWords), '');
});

test('An unsaved edit belongs to its file: the file on the page holds its own, one that left is kept aside, and each is named among the files with unsaved edits', () => {
  const read = path => ({ preview: { path, binary: false, content: 'read', version: 'v1' }, content: 'read', sourceMode: false });
  const a = read('a.txt'), b = read('b.txt'), typed = { ...a, content: 'typed' };
  assert.deepEqual(unsavedFiles({}, a), [], 'a file as it was read has none');
  assert.deepEqual(unsavedFiles({}, typed), ['a.txt'], 'the file on the page, once its text differs from what was read');
  assert.deepEqual(unsavedFiles({ 'a.txt': typed }, b), ['a.txt'], 'a file kept aside');
  assert.deepEqual(unsavedFiles({ 'a.txt': typed }, { ...b, content: 'typed too' }), ['a.txt', 'b.txt'], 'and both at once');
  assert.deepEqual(unsavedFiles({}, { preview: { path: 'logo.png', binary: true }, content: '' }), [], 'a file that cannot be edited here has none');
  assert.deepEqual(unsavedFiles({ 'a.txt': typed }, null), ['a.txt'], 'with no file on the page');
  // A file that leaves the page with unsaved edits is kept; one without them is not.
  const kept = withShown({ 'b.txt': { ...b, content: 'kept' } }, typed);
  assert.deepEqual(Object.keys(kept), ['b.txt', 'a.txt']); assert.equal(kept['a.txt'], typed, 'with what was read, what was typed and the way it was shown');
  assert.equal(withShown(kept, a), kept, 'as it was read: not kept'); assert.equal(withShown(kept, null), kept, 'no file on the page: nothing kept');
  // And taken back out when the file returns to the page.
  const back = withoutKept(kept, 'a.txt');
  assert.deepEqual(Object.keys(back), ['b.txt']); assert.equal(kept['a.txt'], typed, 'the files given are not changed in place');
  assert.equal(withoutKept(kept, 'c.txt'), kept, 'a file that was not kept is nothing to take out');
});

test('A line of the Git lists says what happened to the file, and how much of it when Git could count', () => {
  const changed = gitEntryView({ path: 'a.js', status: 'modified', additions: 3, deletions: 1 }, t);
  assert.deepEqual([changed.label, changed.tone, changed.detail, changed.additions, changed.deletions], ['git.status.modified', 'changed', undefined, 3, 1]);
  const untracked = gitEntryView({ path: 'b', status: 'untracked' }, t);
  assert.deepEqual([untracked.detail, untracked.additions], [undefined, undefined], 'a file Git has not seen has nothing to count');
  assert.equal(gitEntryView({ path: 'c', status: 'renamed', from: 'old c' }, t).detail, 'git.renamedFrom {"from":"old c"}');
  assert.deepEqual([gitEntryView({ path: 'd', status: 'modified', binary: true, additions: null }, t).detail, gitEntryView({ path: 'd', status: 'modified', binary: true }, t).detail], ['git.binary', 'git.binary'], 'a binary file is said to be one, not counted');
  assert.equal(gitEntryView({ path: 'e', status: 'conflict' }, t).tone, 'warning');
  assert.equal(gitEntryView({ path: 'f', status: 'something-new' }, t).label, 'git.status.modified', 'a status this does not know is shown as a change, not invented');
  assert.deepEqual(Object.keys(GIT_STATUS).sort(), ['added', 'conflict', 'copied', 'deleted', 'modified', 'renamed', 'type-change', 'untracked']);
});

test('The diff of one file is shown only when both of its texts could be read and differ', () => {
  assert.deepEqual(gitDiffView({ path: 'a', old: 'x\n', new: 'y\n' }), { kind: 'diff', diffs: [{ path: 'a', oldText: 'x\n', newText: 'y\n' }] });
  assert.deepEqual(gitDiffView({ path: 'a', old: '', new: 'y\n' }), { kind: 'diff', diffs: [{ path: 'a', oldText: '', newText: 'y\n' }] }, 'an added file differs from nothing');
  assert.deepEqual(gitDiffView({ path: 'a', old: 'x\n', new: '' }), { kind: 'diff', diffs: [{ path: 'a', oldText: 'x\n', newText: '' }] }, 'a deleted file differs to nothing');
  assert.deepEqual(gitDiffView({ path: 'a', old: 'x\n', new: 'x\n' }), { kind: 'unsized', reason: 'same' });
  assert.deepEqual(gitDiffView({ path: 'a', old: '', new: '', oldBinary: true, newBinary: true }), { kind: 'unsized', reason: 'binary' });
  assert.deepEqual(gitDiffView({ path: 'a', old: '', new: 'y', oldBinary: true }), { kind: 'unsized', reason: 'binary' }, 'a file that became binary is not shown as text');
  assert.deepEqual(gitDiffView({ path: 'a', old: '', new: '', newTooLarge: true }), { kind: 'unsized', reason: 'tooLarge' });
});

test('Results are walked file by file, and every file or line is one step for the keyboard', () => {
  const results = [{ path: 'a.js', line: 3, text: 'x' }, { path: 'a.js', line: 9, text: 'y' }, { path: 'b.txt', line: 1, text: 'z' }];
  assert.deepEqual(groupSearchResults(results), [{ path: 'a.js', lines: [{ line: 3, text: 'x' }, { line: 9, text: 'y' }] }, { path: 'b.txt', lines: [{ line: 1, text: 'z' }] }]);
  assert.deepEqual(searchSteps(groupSearchResults(results)), results);
  assert.deepEqual(groupSearchResults([{ path: 'names.txt' }, { path: 'other.md' }]), [{ path: 'names.txt', lines: [] }, { path: 'other.md', lines: [] }]);
  assert.deepEqual(searchSteps(groupSearchResults([{ path: 'names.txt' }, { path: 'other.md' }])), [{ path: 'names.txt' }, { path: 'other.md' }], 'a file found by its name is itself a step');
  assert.deepEqual(groupSearchResults([]), []);
});

test('The matched text is told apart from the rest, as written or whatever its case, and a long line is cut around its first match', () => {
  const parts = value => value.parts.map(part => (part.hit ? '[' : '') + part.text + (part.hit ? ']' : '')).join('');
  let line = searchLineParts('  return needle(input); // needle again', 'needle', true);
  assert.equal(parts(line), 'return [needle](input); // [needle] again', 'leading indentation is not shown'); assert.equal(line.clipped, false);
  assert.equal(parts(searchLineParts('NEEDLE upper', 'needle', false)), '[NEEDLE] upper');
  assert.deepEqual(searchLineParts('NEEDLE upper', 'needle', true).parts, [{ text: 'NEEDLE upper', hit: false }], 'with the case mattering, NEEDLE is not a match');
  line = searchLineParts('x'.repeat(400) + 'needle' + 'y'.repeat(400), 'needle', true);
  // What is shown is a window around the match, with an ellipsis on each side saying that there is more.
  assert.deepEqual([parts(line).startsWith('x'), parts(line).includes('[needle]'), parts(line).endsWith('y')], [true, true, true]);
  assert.equal(line.parts.map(part => part.text).join('').length, 120, 'the window holds the line\'s limit of characters, the match among them'); assert.deepEqual([line.clipped, line.tail], [true, true]);
  assert.deepEqual(searchLineParts('a needle b', 'a', true).parts, [{ text: 'a', hit: true }, { text: ' needle b', hit: false }], 'a match at the start has no text before it');
  assert.deepEqual(searchLineParts(undefined, 'a', true).parts, [{ text: '', hit: false }], 'a line the host did not give shows nothing');
});

test('A remote terminal is opened in DSH\'s own panel: the shell DSH remembers is set for that one tab and put back once the terminal has started', async () => {
  const launcher = '/data/terminal/remote-ssh';
  // The service tells shells as { path, name } and terminals as { id, shell: { path, name }, … }.
  const fresh = { id: 't2', shell: { path: launcher, name: 'remote-ssh' } }, old = { id: 't1', shell: { path: '/bin/zsh', name: 'zsh' } };
  function service({ shells = [{ path: '/bin/zsh', name: 'zsh' }, { path: launcher, name: 'remote-ssh' }], selectedShell = '/bin/zsh', known = [old] } = {}) {
    const calls = { select: [], open: 0, openIn: [], release: 0, timers: [], listeners: [] };
    const webTerminals = {
      launchShells: async () => ({ shells, selectedShell }),
      inventory: () => ({ read: async () => new Map(known.map(item => [item.id, item])) }),
      watch: (sessionId, listener) => { calls.listeners.push(listener); return () => { calls.release++; }; },
      selectShell: path => calls.select.push(path),
    };
    const sidebarRight = { openTabIn: (sessionId, kind) => { calls.openIn.push([sessionId, kind]); }, openTab: kind => { assert.equal(kind, 'terminal'); calls.open++; } };
    const options = { webTerminals, sidebarRight, sessionId: 's', launcher, setTimer: (fn, ms) => { calls.timers.push({ fn, ms }); return 1; }, clearTimer: () => { calls.cleared = true; } };
    return { calls, options, listeners: calls.listeners };
  }
  assert.deepEqual(await openRemoteTerminal({ webTerminals: undefined, sidebarRight: {}, sessionId: 's', launcher }), { ok: false, code: 'terminal_unavailable' });
  // Nothing is assumed: the service is asked which shells it offers, and when the launcher is not among them that is the answer.
  const missing = service({ shells: [{ path: '/bin/zsh', name: 'zsh' }] });
  assert.deepEqual(await openRemoteTerminal(missing.options), { ok: false, code: 'launcher_not_offered' });
  assert.deepEqual([missing.calls.select, missing.calls.openIn], [[], []]);
  const broken = service(); broken.options.webTerminals.launchShells = async () => { throw new Error('offline'); };
  assert.deepEqual(await openRemoteTerminal(broken.options), { ok: false, code: 'terminal_service_failed', error: 'offline' }, 'what the service said is kept, to be passed on');
  const stranded = service(); stranded.options.sidebarRight.openTabIn = () => { throw new Error('sidebarRight: no session surface is mounted'); };
  assert.deepEqual(await openRemoteTerminal(stranded.options), { ok: false, code: 'terminal_tab_failed', error: 'sidebarRight: no session surface is mounted' });
  assert.deepEqual(stranded.calls.select, [launcher, '/bin/zsh'], 'the remembered shell is put back when no tab could be opened');

  const live = service();
  const opening = openRemoteTerminal(live.options);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual([live.calls.select, live.calls.openIn], [[launcher], [['s', 'terminal']]], 'the launcher is what the new tab starts with, and the tab is asked for this Session alone');
  assert.deepEqual(live.calls.timers.map(timer => timer.ms), [10000]);
  live.listeners[0]([old, fresh]);
  assert.deepEqual(await opening, { ok: true, id: 't2' });
  assert.deepEqual(live.calls.select, [launcher, '/bin/zsh'], 'what DSH remembered before is put back, so other Sessions are not changed');
  assert.deepEqual([live.calls.release, live.calls.cleared], [1, true]);

  // A sidebar without the per-Session way is asked as its own start page asks.
  const older = service(); delete older.options.sidebarRight.openTabIn;
  const byKind = openRemoteTerminal(older.options);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(older.calls.open, 1);
  older.calls.timers[0].fn();
  assert.deepEqual(await byKind, { ok: false, code: 'terminal_not_started' });

  // A terminal of the launcher that was already open does not count as the new one having started.
  const existing = service({ known: [old, fresh] });
  const again = openRemoteTerminal(existing.options);
  await new Promise(resolve => setTimeout(resolve, 0));
  existing.listeners[0]([old, fresh]);
  assert.deepEqual(existing.calls.select, [launcher], 'the remembered shell is not put back yet');
  existing.listeners[0]([old, fresh, { id: 't3', shell: { path: launcher } }]);
  assert.deepEqual(await again, { ok: true, id: 't3' });

  // When no terminal reports the launcher in time, the remembered shell is still put back and that is the answer.
  const stalled = service();
  const waiting = openRemoteTerminal(stalled.options);
  await new Promise(resolve => setTimeout(resolve, 0));
  stalled.calls.timers[0].fn();
  assert.deepEqual(await waiting, { ok: false, code: 'terminal_not_started' });
  assert.deepEqual(stalled.calls.select, [launcher, '/bin/zsh']);
});

test('why something failed is shown after a colon, and a reason written in English is set apart from the words before it by a space',()=>{
  // A full-width colon leaves a Latin-letter or digit-led reason looking glued to the words before it.
  assert.equal(withReason('搜索没有完成','ripgrep is not installed on the host'),'搜索没有完成： ripgrep is not installed on the host');
  assert.equal(withReason('无法读取 Git 状态','git exited with 128'),'无法读取 Git 状态： git exited with 128');
  assert.equal(withReason('无法读取远端文件','HTTP 500'),'无法读取远端文件： HTTP 500');
  // A reason in Chinese, or opening with a full-width mark, is set apart by the colon alone: no space is put before it.
  assert.equal(withReason('搜索没有完成','远端主机没有安装 ripgrep'),'搜索没有完成：远端主机没有安装 ripgrep');
  assert.equal(withReason('搜索没有完成','“ripgrep” 没有找到'),'搜索没有完成：“ripgrep” 没有找到');
  // The reason is passed on as the Host gave it, with nothing added to it and nothing taken away.
  assert.equal(withReason('Could not read','offline — ssh: connect to host example.test port 22: Connection refused'),'Could not read： offline — ssh: connect to host example.test port 22: Connection refused');
});

// ---- The menu of a path (src/client/workspace-path-menu.js) ----

test('what Git said of a change is kept list by list, in Git\u2019s own terms — the list, the status — with each count only where Git gave a whole number for it', () => {
  const report = { unstaged: [{ path: 'src/a.js', status: 'modified', additions: 3, deletions: 1 }, { path: 'notes/new.txt', status: 'untracked' },
    { path: 'odd.js', status: 'modified', additions: '3', deletions: 2.5 }, { path: 'bin.dat', status: 'modified', binary: true }],
  staged: [{ path: 'src/a.js', status: 'added', additions: 12 }, { path: 'both.txt', status: 'renamed', from: 'old.txt', additions: 4, deletions: 2 }] };
  assert.deepEqual(gitChangeFacts(report, 'src/a.js'), [{ list: 'unstaged', status: 'modified', additions: 3, deletions: 1 }, { list: 'staged', status: 'added', additions: 12 }], 'the list not staged yet, then the staged one');
  assert.deepEqual(gitChangeFacts(report, 'notes/new.txt'), [{ list: 'unstaged', status: 'untracked' }], 'a file Git counted nothing of has no count');
  assert.deepEqual(gitChangeFacts(report, 'odd.js'), [{ list: 'unstaged', status: 'modified' }], 'a count that is not a whole number is not a count');
  assert.deepEqual(gitChangeFacts(report, 'bin.dat'), [{ list: 'unstaged', status: 'modified' }], 'nor is a binary file given numbers');
  assert.deepEqual(gitChangeFacts(report, 'both.txt'), [{ list: 'staged', status: 'renamed', additions: 4, deletions: 2 }]);
  assert.deepEqual([gitChangeFacts(report, 'elsewhere.js'), gitChangeFacts(report, 'src/A.js'), gitChangeFacts({ ok: false, error: 'git failed' }, 'src/a.js'), gitChangeFacts(undefined, 'src/a.js')],
    [[], [], [], []], 'a file Git did not report has nothing said of it, as a report that did not come');
});

test('a row\u2019s menu target is plain data naming the conversation, the tab, the path as reported and what the row is; the page that shows the row gives its ways under the same names, and takes them back', () => {
  assert.equal(PATH_MENU_TARGET, 'remote-workspace-path');
  assert.deepEqual(pathMenuTarget('s1', 'files', { path: 'src/a.js', entry: 'file' }), { kind: 'remote-workspace-path', value: { sessionId: 's1', tab: 'files', path: 'src/a.js', entry: 'file', changes: [] } });
  assert.deepEqual(pathMenuTarget(7, null, { path: 'a', entry: 'change', changes: [{ list: 'staged', status: 'added' }] }).value,
    { sessionId: '7', tab: '', path: 'a', entry: 'change', changes: [{ list: 'staged', status: 'added' }] }, 'as plain data: the conversation and the tab by name, a tab that is none by an empty name');
  // The page's ways are found by the conversation and the tab together, and only while the page gives them.
  const ways = { current: { root: '/work/app', busy: false } }, target = pathMenuTarget('s1', 'files', { path: 'a.txt', entry: 'file' });
  assert.equal(pathMenuPage(target), undefined, 'no page shows it yet');
  const takeBack = publishPathMenuPage('s1', 'files', ways);
  assert.equal(pathMenuPage(target), ways.current);
  assert.equal(pathMenuPage(pathMenuTarget('s2', 'files', { path: 'a.txt', entry: 'file' })), undefined, 'another conversation\u2019s page is not this one');
  assert.equal(pathMenuPage(pathMenuTarget('s1', 'other', { path: 'a.txt', entry: 'file' })), undefined, 'nor another tab\u2019s');
  // The page drawn again gives its ways as they stand now.
  ways.current = { root: '/work/app', busy: true };
  assert.equal(pathMenuPage(target).busy, true);
  // A page that gives its ways again replaces the old giving, and the old one\u2019s taking back takes away nothing of the new.
  const again = { current: { root: '/somewhere/else', busy: false } }, takeBackAgain = publishPathMenuPage('s1', 'files', again);
  assert.equal(pathMenuPage(target), again.current);
  takeBack();
  assert.equal(pathMenuPage(target), again.current, 'the earlier giving\u2019s taking back does not take the later one');
  takeBackAgain();
  assert.equal(pathMenuPage(target), undefined, 'nothing of the page is left once it takes its ways back');
});

test('where a path is on the host is where the Host said the workspace is, then the path as reported below it; nothing is made up where the Host has not said', () => {
  assert.equal(absolutePath('/work/app', 'src/a.js'), '/work/app/src/a.js');
  assert.equal(absolutePath('/work/app/', 'src/a.js'), '/work/app/src/a.js', 'one separator, however the root was named');
  assert.equal(absolutePath('/work/app/', '/src/a.js'), '/work/app/src/a.js');
  assert.equal(absolutePath('/work/app', '.'), '/work/app/.'); // as the Host itself names the root
  assert.deepEqual([absolutePath('', 'a.js'), absolutePath(undefined, 'a.js'), absolutePath(null, 'a.js')], ['', '', '']);
});

test('the items of the menu of a path are offered only where they apply, and each does on the page what it says', async () => {
  const calls = [], notices = [], written = [];
  const page = { root: '/work/app', busy: false, download: path => { calls.push(['download', path]); }, open: path => { calls.push(['open', path]); }, say: text => { calls.push(['say', text]); } };
  const ask = text => { calls.push(['ask', text]); };
  const items = (value, { ways = page, toSideChat } = {}) => pathMenuActions(pathMenuTarget('s1', 'files', value), { t, page: ways, ask: toSideChat, notify: (...notice) => { notices.push(notice); } });
  const ids = list => list.map(item => item.id);
  // A menu that outlives the page whose row opened it offers nothing: there is nowhere left for an item to act.
  assert.deepEqual(pathMenuActions(pathMenuTarget('s1', 'files', { path: 'a.txt', entry: 'file' }), { t, page: pathMenuPage(pathMenuTarget('s1', 'files', { path: 'a.txt', entry: 'file' })), notify() { assert.fail('nothing is said'); } }), []);
  const change = { path: 'src/a.js', entry: 'change', changes: [{ list: 'unstaged', status: 'modified', additions: 3, deletions: 1 }] };
  const file = items({ path: 'src/a.js', entry: 'file' });
  // A file: its download, its two paths, and a reference; the side chat only where the conversation shows its chat.
  assert.deepEqual(ids(file), ['download', 'copyPath', 'copyRelativePath', 'reference']);
  assert.deepEqual(file.map(item => [item.label, item.icon, !!item.failureLabel]), [['pathMenu.download', { key: MENU_ICON_PREFIX + 'download' }, false], ['pathMenu.copyPath', { key: MENU_ICON_PREFIX + 'copy' }, false],
    ['pathMenu.copyRelativePath', { key: MENU_ICON_PREFIX + 'copy' }, false], ['pathMenu.reference', { key: MENU_ICON_PREFIX + 'reference' }, false]]);
  assert.deepEqual(file.map(item => !!item.separatorBefore), [false, true, false, true], 'each group of items is set apart from the one before it');
  assert.deepEqual(ids(items({ path: 'src/a.js', entry: 'file' }, { toSideChat: ask })), ['download', 'copyPath', 'copyRelativePath', 'reference', 'sideChat'], 'the question stands with the reference');
  assert.equal(items({ path: 'src/a.js', entry: 'file' }, { toSideChat: ask }).at(-1).label, 'acp.askInSideChat', 'named as the conversation names its way to the side chat');
  // A folder has only its two paths.
  assert.deepEqual(ids(items({ path: 'docs', entry: 'directory' }, { toSideChat: ask })), ['copyPath', 'copyRelativePath']);
  assert.equal(items({ path: 'docs', entry: 'directory' }).some(item => item.separatorBefore), false);
  // A change has the way into the editor in place of the download; one Git reports as deleted has none.
  assert.deepEqual(ids(items(change)), ['open', 'copyPath', 'copyRelativePath', 'reference']);
  assert.deepEqual(ids(items({ ...change, changes: [{ list: 'staged', status: 'deleted' }] })), ['copyPath', 'copyRelativePath', 'reference']);
  // Where the Host has not said where the workspace is, the absolute path is not offered; while a transfer or a read is under way, the download is offered and not available.
  assert.deepEqual(ids(items({ path: 'a.txt', entry: 'file' }, { ways: { ...page, root: '' } })), ['download', 'copyRelativePath', 'reference']);
  assert.deepEqual(items({ path: 'a.txt', entry: 'file' }, { ways: { ...page, busy: true } }).map(item => item.disabled ?? null), [true, null, null, null]);
  // Nothing here creates, renames, moves, deletes, stages or commits: the items are these, and no others.
  assert.deepEqual(new Set([...file, ...items(change), ...items({ path: 'a.txt', entry: 'file' }, { toSideChat: ask })].map(item => item.id)), new Set(['download', 'open', 'copyPath', 'copyRelativePath', 'reference', 'sideChat']));
  // What the items do, on the page that shows the path.
  await file[0].run(); await items(change)[0].run();
  assert.deepEqual(calls, [['download', 'src/a.js'], ['open', 'src/a.js']], 'the page\u2019s own download and opening, for the path as reported');
  // Copying: each path as it stands goes to the clipboard, and that it was copied is said briefly.
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async text => { written.push(text); } } } });
  try {
    await file[1].run(); await file[2].run();
    assert.deepEqual([written, notices], [['/work/app/src/a.js', 'src/a.js'], [['pathMenu.copied', true], ['pathMenu.copied', true]]]);
    // The browser does not let the page copy: the path is said on the page, to be copied by hand, and nothing says it was copied.
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async () => { throw new Error('Document is not focused.'); } } } });
    await file[1].run(); await file[2].run();
    assert.deepEqual([calls.slice(2), notices.length, written.length], [[['say', 'pathMenu.copyRefused {"path":"/work/app/src/a.js"}'], ['say', 'pathMenu.copyRefused {"path":"src/a.js"}']], 2, 2]);
    delete globalThis.navigator;
    await file[2].run();
    assert.equal(calls.at(-1)[0], 'say', 'a browser with no clipboard to offer is refused all the same');
  } finally { if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor); else delete globalThis.navigator; }
  // A reference: the path as reported — for a change, with what Git said of it — goes into the draft of the conversation, and nothing is sent.
  assert.equal(pathReference({ path: 'src/a.js', entry: 'file' }, t), '`src/a.js`');
  assert.equal(pathReference(change, t), '`src/a.js`（git.unstaged：git.status.modified git.additions {"count":3} git.deletions {"count":1}）');
  const reference = pathReference(change, t);
  await items(change)[3].run();
  assert.deepEqual([calls.at(-1), notices.at(-1)], [['say', 'pathMenu.copyRefused {"path":"src/a.js"}'], ['pathMenu.noComposer', false]], 'no page of the conversation shows its composer: said, and nothing written anywhere');
  const held = { sending: false, draft: 'look at' }, writes = [];
  const composer = { getSnapshot: () => ({ sending: held.sending, draft: held.draft }), setDraft: update => { writes.push(1); held.draft = update(held.draft); } };
  const shown = showComposer('s1', composer);
  try {
    await items(change)[3].run();
    assert.deepEqual([held, notices.length], [{ sending: false, draft: 'look at ' + reference }, 3], 'set apart from what the draft holds; nothing is said, for it is on screen');
    // A question to the side chat carries the same words, and writes nothing into the draft.
    const withChat = items(change, { toSideChat: ask });
    await withChat[4].run();
    assert.deepEqual([calls.at(-1), writes.length], [['ask', reference], 1]);
    // While a message is on its way the draft cannot change: said, and nothing written.
    held.sending = true;
    await items(change)[3].run();
    assert.deepEqual([notices.at(-1), writes.length, held.draft], [['pathMenu.sending', false], 1, 'look at ' + reference]);
  } finally { shown(); }
  assert.equal(composerState('s1'), 'absent');
});

// ---- The composer of the conversation, for the plugin's other parts (src/client/draft-bridge.js) ----

test('text is put after what the draft of a conversation holds, set apart from it by a space unless the draft is empty or already ends in a space; and only while the conversation\u2019s page shows its composer and no message is on its way', () => {
  assert.deepEqual([draftWithText('', '`a.js`'), draftWithText(undefined, '`a.js`'), draftWithText(null, '`a.js`'), draftWithText('see', '`a.js`'), draftWithText('see ', '`a.js`'), draftWithText('see\n', '`a.js`')],
    ['`a.js`', '`a.js`', '`a.js`', 'see `a.js`', 'see `a.js`', 'see\n`a.js`']);
  assert.deepEqual([composerState('s1'), insertIntoDraft('s1', '`a.js`')], ['absent', 'absent'], 'no page shows the composer: nothing is written');
  const held = { sending: false, draft: '' };
  const composer = { getSnapshot: () => held, setDraft: update => { held.draft = typeof update === 'function' ? update(held.draft) : update; } };
  const unshow = showComposer('s1', composer);
  assert.deepEqual([composerState('s1'), composerState(1), insertIntoDraft('s1', '`a.js`'), held.draft, insertIntoDraft('s1', '`b.js`'), held.draft], ['shown', 'absent', 'added', '`a.js`', 'added', '`a.js` `b.js`'], 'the conversation is named as it was given: 1 and "s1" are not the same');
  held.sending = true;
  assert.deepEqual([composerState('s1'), insertIntoDraft('s1', '`c.js`'), held.draft], ['sending', 'sending', '`a.js` `b.js`']);
  unshow();
  assert.equal(composerState('s1'), 'absent');
  // A page that shows the composer again replaces the showing before it; the taking back of the one replaced takes away nothing of
  // the one that stands, and takes back itself only.
  const second = showComposer('s1', composer);
  const standing = showComposer('s1', { getSnapshot: () => ({ sending: true, draft: 'other' }), setDraft() { assert.fail('a composer whose page stopped showing it is not written to'); } });
  second();
  assert.equal(composerState('s1'), 'sending', 'the showing that stands is kept');
  assert.equal(insertIntoDraft('s1', '`c.js`'), 'sending');
  assert.equal(held.draft, '`a.js` `b.js`', 'and the composer it replaced is not written to');
  standing();
  assert.equal(composerState('s1'), 'absent');
  const again = showComposer('s1', composer);
  held.sending = false;
  assert.deepEqual([insertIntoDraft('s1', '`d.js`'), held.draft], ['added', '`a.js` `b.js` `d.js`']);
  again();
  assert.equal(composerState('s1'), 'absent');
});
