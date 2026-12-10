import test from 'node:test';
import assert from 'node:assert/strict';
import { GIT_STATUS, gitEntryView, gitDiffView, groupSearchResults, searchLineParts, searchSteps, openRemoteTerminal, withReason } from '../src/client/workspace-views-model.js';
import { emptyWorkspaceViews, sameSearch, answerIsFor, statusUnread, statusRead, statusReadAt, unsavedFiles, withShown, withoutKept } from '../src/client/workspace-views-store.js';
import { headerMessages } from '../src/client/conversation-header-model.js';

const t = (key, args) => args ? key + ' ' + JSON.stringify(args) : key;
const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
// The header's own words for a moment, and the name of what was asked for otherwise.
const headerWords = (key, args) => args ? headerMessages.zh[key].replace(/\{(\w+)\}/g, (_, name) => args[name]) : headerMessages.zh[key];
const says = (key, args) => headerMessages.zh[key] ? headerWords(key, args) : key + (args ? ' ' + args.ago : '');

test('The search and the Git view start with nothing asked or answered, and an answer on hand belongs to the search it answers', () => {
  assert.deepEqual(emptyWorkspaceViews(), {
    search: { query: '', kind: 'content', caseSensitive: false, selected: 0, answer: { status: 'idle' } },
    git: { read: null, list: 'unstaged', selected: null, file: null },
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
