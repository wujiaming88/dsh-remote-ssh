import test from 'node:test';
import assert from 'node:assert/strict';
import { GIT_STATUS, gitEntryView, gitDiffView, searchSummary, searchTarget } from '../src/client/workspace-views-model.js';

const t = (key, args) => args ? key + ' ' + JSON.stringify(args) : key;

test('A line of the Git lists says what happened to the file, and how much of it when Git could count', () => {
  assert.deepEqual(gitEntryView({ path: 'a.js', status: 'modified', additions: 3, deletions: 1 }, t), { key: 'a.js', path: 'a.js', label: 'git.status.modified', tone: 'changed', detail: 'git.counts {"additions":3,"deletions":1}' });
  assert.equal(gitEntryView({ path: 'b', status: 'untracked' }, t).detail, '', 'a file Git has not seen has nothing to count');
  assert.equal(gitEntryView({ path: 'c', status: 'renamed', from: 'old c' }, t).detail, 'git.renamedFrom {"from":"old c"}');
  assert.equal(gitEntryView({ path: 'd', status: 'modified', binary: true, additions: null }, t).detail, 'git.binary', 'a binary file is said to be one, not counted');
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

test('The search says how many results came back, and what opening one of them means', () => {
  assert.equal(searchSummary({ results: [1, 2], truncated: false }, t), 'search.results {"count":2}');
  assert.equal(searchSummary({ results: [1, 2], truncated: true }, t), 'search.resultsTruncated {"count":2}');
  assert.deepEqual(searchTarget({ path: 'names.txt' }), { path: 'names.txt', read: true, line: undefined }, 'a file found by name is opened as a file: a search by name lists files only');
  assert.deepEqual(searchTarget({ path: 'a.js', line: 12, text: 'x' }), { path: 'a.js', read: true, line: 12 });
});
