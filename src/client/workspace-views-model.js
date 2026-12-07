// What the search and the Git view show, decided without React or the network.
export const GIT_STATUS = Object.freeze({
  added: { key: 'git.status.added', tone: 'added' }, modified: { key: 'git.status.modified', tone: 'changed' }, deleted: { key: 'git.status.deleted', tone: 'deleted' },
  renamed: { key: 'git.status.renamed', tone: 'changed' }, copied: { key: 'git.status.copied', tone: 'changed' }, 'type-change': { key: 'git.status.typeChange', tone: 'changed' },
  conflict: { key: 'git.status.conflict', tone: 'warning' }, untracked: { key: 'git.status.untracked', tone: 'added' },
});

/** The words for one line of a status list: what happened to the file, and how much of it when Git could count. */
export function gitEntryView(entry, t) {
  const status = GIT_STATUS[entry.status] || { key: 'git.status.modified', tone: 'changed' };
  let detail = '';
  if (entry.from) detail = t('git.renamedFrom', { from: entry.from });
  else if (entry.binary) detail = t('git.binary');
  else if (entry.additions !== undefined || entry.deletions !== undefined) detail = t('git.counts', { additions: entry.additions ?? 0, deletions: entry.deletions ?? 0 });
  return { key: entry.path, path: entry.path, label: t(status.key), tone: status.tone, detail };
}

/** What the diff of one file can be shown as, from what the host said about its two texts. */
export function gitDiffView(file) {
  if (file.oldTooLarge || file.newTooLarge) return { kind: 'unsized', reason: 'tooLarge' };
  if (file.oldBinary && file.newBinary) return { kind: 'unsized', reason: 'binary' };
  if (file.oldBinary || file.newBinary) return { kind: 'unsized', reason: 'binary' };
  if (file.old === file.new) return { kind: 'unsized', reason: 'same' };
  return { kind: 'diff', diffs: [{ path: file.path, oldText: file.old, newText: file.new }] };
}

/** Group nothing, sort nothing: the host already ordered the results; this only says how many and what is left out. */
export function searchSummary(result, t) {
  if (!result.truncated) return t('search.results', { count: result.results.length });
  return t('search.resultsTruncated', { count: result.results.length });
}

/** Every result is a file — a search by name lists files only — and one found by its content is opened at its line. */
export function searchTarget(result) {
  return { path: result.path, read: true, line: result.line };
}
