// What the search and the Git view show, decided without React or the network.
export const GIT_STATUS = Object.freeze({
  added: { key: 'git.status.added', tone: 'added' }, modified: { key: 'git.status.modified', tone: 'changed' }, deleted: { key: 'git.status.deleted', tone: 'deleted' },
  renamed: { key: 'git.status.renamed', tone: 'changed' }, copied: { key: 'git.status.copied', tone: 'changed' }, 'type-change': { key: 'git.status.typeChange', tone: 'changed' },
  conflict: { key: 'git.status.conflict', tone: 'warning' }, untracked: { key: 'git.status.untracked', tone: 'added' },
});

// What is said of a status Git reported that this plugin has no word for: as a modification, as the list always showed it.
const UNNAMED_STATUS = Object.freeze({ key: 'git.status.modified', tone: 'changed' });
const statusOf = status => (Object.hasOwn(GIT_STATUS, status) ? GIT_STATUS[status] : UNNAMED_STATUS);
/** The word of the interface for what Git said happened to a file. */
export const gitStatusKey = status => statusOf(status).key;

/** What one line of a status list says: what happened to the file, and how much of it where Git could count. */
export function gitEntryView(entry, t) {
  const status = statusOf(entry.status);
  const counted = Number.isSafeInteger(entry.additions) || Number.isSafeInteger(entry.deletions);
  return { key: entry.path, path: entry.path, label: t(status.key), tone: status.tone,
    ...(entry.from ? { detail: t('git.renamedFrom', { from: entry.from }) } : {}),
    ...(counted ? { additions: entry.additions ?? 0, deletions: entry.deletions ?? 0 } : entry.binary ? { detail: t('git.binary') } : {}) };
}

/**
 * What Git reported of one file, for each list it is in — the one not staged yet, then the one staged — and nothing for a file
 * Git did not report, each as Git reported it and in Git's own terms: the list, the status, and each count where Git counted
 * it. A count Git did not give is not there at all: nothing stands in for it.
 */
export function gitChangeFacts(report, path) {
  const facts = [];
  for (const list of ['unstaged', 'staged']) {
    const entry = report?.[list]?.find(entry => entry.path === path);
    if (!entry) continue;
    const counted = name => Number.isSafeInteger(entry[name]) ? { [name]: entry[name] } : {};
    facts.push({ list, status: entry.status, ...counted('additions'), ...counted('deletions') });
  }
  return facts;
}

/**
 * What Git reported of one file, for each list it is in — the one not staged yet, then the one staged — and nothing for a file
 * Git did not report. Each says what happened to the file (`label`) and how much of it where Git could count.
 */
export function gitFileChanges(report, path, t) {
  const changes = [];
  for (const list of ['unstaged', 'staged']) {
    const entry = report?.[list]?.find(entry => entry.path === path);
    if (entry) changes.push({ list, ...gitEntryView(entry, t) });
  }
  return changes;
}

/** Where what was uploaded to a conversation is kept in its workspace, as Git reports it: the folder, and what lies under it. */
export const ATTACHMENTS = '.dsh-attachments/';
// Git names an untracked folder with the slash after it, and what lies under it with the path whole; either way it is that folder.
export const isAttachment = path => { const name = String(path); return name === ATTACHMENTS || name === ATTACHMENTS.slice(0, -1) || name.startsWith(ATTACHMENTS); };

/**
 * The files Git reported, each once, for the list shown: `unstaged` or `staged` — that list alone — or `all`, where a file in
 * both lists is one row, with what Git said of it in each. Not staged yet comes first, in Git's order; then what is only staged.
 */
export function gitFiles(report, filter) {
  const unstaged = Array.isArray(report?.unstaged) ? report.unstaged : [], staged = Array.isArray(report?.staged) ? report.staged : [];
  if (filter === 'unstaged') return unstaged.map(entry => entry.path);
  if (filter === 'staged') return staged.map(entry => entry.path);
  return [...unstaged, ...staged.filter(entry => !unstaged.some(other => other.path === entry.path))].map(entry => entry.path);
}

/**
 * The lists a file is in, by what Git reported: the one not staged yet, the one staged, or both. What decides which of a file's two
 * diffs is shown, and whether the choice between them is offered.
 */
export function gitListsOf(report, path) {
  return ['unstaged', 'staged'].filter(list => Array.isArray(report?.[list]) && report[list].some(entry => entry.path === path));
}

/** What the diff of one file can be shown as, from what the host said about its two texts. */
export function gitDiffView(file) {
  if (file.oldTooLarge || file.newTooLarge) return { kind: 'unsized', reason: 'tooLarge' };
  if (file.oldBinary && file.newBinary) return { kind: 'unsized', reason: 'binary' };
  if (file.oldBinary || file.newBinary) return { kind: 'unsized', reason: 'binary' };
  if (file.old === file.new) return { kind: 'unsized', reason: 'same' };
  return { kind: 'diff', diffs: [{ path: file.path, oldText: file.old, newText: file.new }] };
}

export const LINE_WINDOW = 120;

/** Results as the reader walks them: one group per file, its matching lines in the order the host found them. */
export function groupSearchResults(results) {
  const groups = [];
  for (const result of results) {
    const last = groups[groups.length - 1];
    if (last && last.path === result.path) last.lines.push({ line: result.line, text: result.text });
    else groups.push({ path: result.path, lines: result.line === undefined ? [] : [{ line: result.line, text: result.text }] });
  }
  return groups;
}

// One long line is cut to a window around its first match; what comes before and after is said by an ellipsis.
export function searchLineParts(text, query, caseSensitive) {
  const shown = String(text ?? '').replace(/^\s+/, '');
  const hay = caseSensitive ? shown : shown.toLowerCase(), needle = caseSensitive ? query : query.toLowerCase();
  const first = hay.indexOf(needle);
  if (first < 0) return { parts: [{ text: shown, hit: false }], clipped: false };
  let start = 0, end = shown.length, clipped = false;
  if (shown.length > LINE_WINDOW) {
    const half = Math.max(0, Math.floor((LINE_WINDOW - query.length) / 2));
    start = Math.max(0, first - half); end = Math.min(shown.length, start + LINE_WINDOW); start = Math.max(0, end - LINE_WINDOW); clipped = true;
  }
  const parts = [];
  for (let at = start; at < end;) {
    const hit = hay.indexOf(needle, at);
    if (hit < 0 || hit >= end) { parts.push({ text: shown.slice(at, end), hit: false }); break; }
    if (hit > at) parts.push({ text: shown.slice(at, hit), hit: false });
    parts.push({ text: shown.slice(hit, hit + query.length), hit: true }); at = hit + query.length;
  }
  return { parts, clipped: clipped && start > 0, tail: clipped && end < shown.length };
}

/** Every row a reader can step through with the keyboard: a file found by name, or one matching line. */
export function searchSteps(groups) {
  return groups.flatMap(group => group.lines.length ? group.lines.map(line => ({ path: group.path, line: line.line, text: line.text })) : [{ path: group.path }]);
}

// Why something failed, as the Host said it, after the words naming what failed. A reason that begins with a Latin letter or a
// digit is set apart by a space after the colon: a full-width colon alone leaves it looking glued to the words before it. One that
// begins with a Chinese character, or with a mark of its own such as a quote, is set apart already.
export function withReason(words, reason) {
  return words + '：' + (/^(?:[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]|\p{P})/u.test(reason) ? '' : ' ') + reason;
}

/**
 * Open a terminal on the host of a Session's workspace, in DSH's own terminal panel.
 *
 * A new terminal tab starts with the shell DSH remembers for new terminals. So that shell is set to the
 * launcher for this one tab, and what was remembered before is put back once the tab has started its
 * terminal — which the terminal service reports with the shell it used. Nothing is guessed: the service is
 * first asked which shells it really offers, and when the launcher is not among them that is the answer.
 */
export const TERMINAL_OPEN_LIMIT_MS = 10000;
export async function openRemoteTerminal({ webTerminals, sidebarRight, sessionId, launcher, limitMs = TERMINAL_OPEN_LIMIT_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
  if (!webTerminals || !sidebarRight) return { ok: false, code: 'terminal_unavailable' };
  let choices;
  try { choices = await webTerminals.launchShells(sessionId); } catch (error) { return { ok: false, code: 'terminal_service_failed', error: error?.message || String(error) }; }
  if (!choices?.shells?.some(shell => shell.path === launcher)) return { ok: false, code: 'launcher_not_offered' };
  const before = new Set(terminalIds(await knownTerminals(webTerminals, sessionId)));
  const previous = choices.selectedShell;
  return new Promise(resolve => {
    let release = () => {}, done = false;
    const finish = value => { if (done) return; done = true; clearTimer(timer);
      // Housekeeping of the service — the watcher released, the remembered shell put back — must not keep the answer from being given.
      try { release(); } catch {}
      try { if (previous !== undefined) webTerminals.selectShell(previous); } catch {}
      resolve(value); };
    const timer = setTimer(() => finish({ ok: false, code: 'terminal_not_started' }), limitMs);
    try { release = webTerminals.watch(sessionId, list => { const fresh = terminalIds(list).find(id => !before.has(id)); if (fresh !== undefined && terminalWith(list, fresh)?.shell?.path === launcher) finish({ ok: true, id: fresh }); }) || (() => {}); }
    catch { release = () => {}; }
    // Choosing the launcher may be refused by the service: that is an answer too, and the remembered shell is put back.
    try { webTerminals.selectShell(launcher); }
    catch (error) { finish({ ok: false, code: 'terminal_service_failed', error: error?.message || String(error) }); return; }
    // The tab is asked for this Session alone, not for whichever Session is on screen; an older sidebar without that way is asked as its own start page asks.
    // Opening may fail at once or later; either way that is the answer, and the remembered shell is put back.
    try {
      const opened = typeof sidebarRight.openTabIn === 'function' ? sidebarRight.openTabIn(sessionId, 'terminal') : sidebarRight.openTab('terminal');
      if (opened && typeof opened.then === 'function') opened.catch(error => finish({ ok: false, code: 'terminal_tab_failed', error: error?.message || String(error) }));
    } catch (error) { finish({ ok: false, code: 'terminal_tab_failed', error: error?.message || String(error) }); }
  });
}
// The terminal service keeps a Session's known terminals as a map keyed by their identity (`inventory(…).read()`),
// and hands every roster it receives to a watcher as the array of the same records.
const terminalIds = list => list instanceof Map ? [...list.keys()] : Array.isArray(list) ? list.map(item => item.id) : [];
const terminalWith = (list, id) => list instanceof Map ? list.get(id) : Array.isArray(list) ? list.find(item => item.id === id) : undefined;
async function knownTerminals(webTerminals, sessionId) {
  try { return await webTerminals.inventory(sessionId).read(); } catch { return []; }
}
