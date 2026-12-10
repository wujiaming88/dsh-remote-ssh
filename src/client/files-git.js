// What has changed in the Session's remote workspace, read from Git on the host. Read-only: nothing here stages or commits.
//
// What was read is kept with the tab, one level up (src/client/workspace-views-store.js), not with this view: going to the
// editor and coming back shows the list, the file selected in it and its diff as they were left. The status is read by the
// page (useGitStatus, src/client/files.js), which hands this view the way to read it; the diff of a file is read here.
//
// One list shows every file Git reported — or only those not staged yet, or only those staged — each file once, with what Git
// said of it in each list it is in. The changes of the file selected in it are shown in an area of their own under the list, which
// takes a fixed share of the view's height and scrolls on its own, so that the way into the editor stays within reach.
import React from 'react';
import { h, ui, api, useT, formatError, FileGlyph, NativeIcon } from './shared.js';
import { gitDiffView, withReason, gitFileChanges, gitChangeFacts, gitFiles, gitListsOf, isAttachment, ATTACHMENTS } from './workspace-views-model.js';
import { moment } from './conversation-header-model.js';
import { statusUnread, statusReadAt } from './workspace-views-store.js';

export const messages = {
  zh: { 'git.title': 'Git 改动', 'git.refresh': '刷新', 'git.all': '全部', 'git.unstaged': '未暂存', 'git.staged': '已暂存', 'git.none': '这个列表没有改动', 'git.branch': '分支 {branch}',
    'git.notRepository': '此工作区不在 Git 仓库中', 'git.failed': '无法读取 Git 状态', 'git.readOnly': '只读视图：不暂存、不提交', 'git.loading': '正在读取 Git 状态…', 'git.diffLoading': '正在读取这个文件的改动…',
    'git.openFailed': '无法读取这个文件的改动', 'git.openFile': '在编辑器中打开', 'git.openLine': '打开第 {line} 行', 'git.whichChanges': '显示哪一处的改动',
    'git.retry': '重试', 'git.truncated': '改动较多，这里只列出其中一部分。', 'git.attachments': '上传的附件 · {count} 个文件',
    'git.readAt': '上次读取：{ago}', 'git.readAtFull': '上次读取：{time}',
    'git.binary': '二进制文件', 'git.tooLarge': '文件超过 1 MiB，不显示差异', 'git.same': '与之前的内容相同',
    'git.renamedFrom': '原为 {from}', 'git.additions': '+{count}', 'git.deletions': '−{count}',
    'git.status.added': '新增', 'git.status.modified': '修改', 'git.status.deleted': '删除', 'git.status.renamed': '重命名', 'git.status.copied': '复制', 'git.status.typeChange': '类型变化', 'git.status.conflict': '冲突', 'git.status.untracked': '未跟踪' },
  en: { 'git.title': 'Git changes', 'git.refresh': 'Refresh', 'git.all': 'All', 'git.unstaged': 'Not staged', 'git.staged': 'Staged', 'git.none': 'Nothing differs in this list', 'git.branch': 'Branch {branch}',
    'git.notRepository': 'This workspace is not inside a Git repository', 'git.failed': 'Could not read the Git status', 'git.readOnly': 'Read-only: nothing is staged or committed here', 'git.loading': 'Reading the Git status…', 'git.diffLoading': 'Reading the changes of this file…',
    'git.openFailed': 'Could not read the changes of this file', 'git.openFile': 'Open in the editor', 'git.openLine': 'Open line {line}', 'git.whichChanges': 'Which changes to show',
    'git.retry': 'Retry', 'git.truncated': 'There are many changes; only some of them are listed here.', 'git.attachments': 'Uploaded attachments · {count} files',
    'git.readAt': 'Last read {ago}', 'git.readAtFull': 'Last read: {time}',
    'git.binary': 'A binary file', 'git.tooLarge': 'The file is over 1 MiB; its changes are not shown', 'git.same': 'The same as before',
    'git.renamedFrom': 'was {from}', 'git.additions': '+{count}', 'git.deletions': '−{count}',
    'git.status.added': 'added', 'git.status.modified': 'modified', 'git.status.deleted': 'deleted', 'git.status.renamed': 'renamed', 'git.status.copied': 'copied', 'git.status.typeChange': 'type changed', 'git.status.conflict': 'conflict', 'git.status.untracked': 'untracked' },
};
export const css = `
.rssh-ws-counts{display:flex;flex:none;gap:6px;font-size:11px;font-variant-numeric:tabular-nums}
.rssh-ws-added{color:var(--dsw-alias-state-success-primary)}
.rssh-ws-deleted{color:var(--dsw-alias-state-error-primary)}
.rssh-ws-state{flex:none;font-size:11px;color:var(--dsw-alias-label-tertiary)}
.rssh-ws-detail{flex:none;max-width:45%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;color:var(--dsw-alias-label-tertiary)}
.rssh-ws-when{flex:none;font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.rssh-ws-toggle[aria-selected="true"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
/* What Git says of a file, where the file is listed — in the list here and in the tree (src/client/files.js): one group for each list it is in. */
.rssh-files-marks{flex:none;display:flex;align-items:center;gap:4px;min-width:0;overflow:hidden;font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.rssh-files-marks>.rssh-ws-detail{max-width:120px}
.rssh-ws-staged{flex:none;padding:0 4px;border:.5px solid var(--dsw-alias-border-l3);border-radius:4px;line-height:16px;color:var(--dsw-alias-label-secondary)}
/* The list and the changes of the file selected in it share the height of the view: the changes take a fixed share and scroll on their own,
   and the way into the editor stays at their foot, within reach whatever their length. */
.rssh-ws-split{display:flex;flex:1 1 0;flex-direction:column;min-height:0}
.rssh-ws-diff-area{flex:0 0 46%;display:flex;flex-direction:column;min-height:6rem;border-top:.5px solid var(--dsw-alias-border-l3)}
.rssh-ws-basis{display:flex;flex:none;align-items:center;gap:2px;padding:4px 10px 0;font-size:12px}
.rssh-ws-diff-scroll{flex:1 1 0;min-height:0;overflow:auto;overscroll-behavior:contain}
.rssh-ws-diff{display:flex;flex-direction:column;gap:6px;padding:8px 10px}
.rssh-ws-diff-foot{display:flex;flex:none;justify-content:flex-end;gap:6px;padding:6px 10px;border-top:.5px solid var(--dsw-alias-border-l3)}
`;

/** What Git says of one file where the file is listed: for each list it is in, what happened to it, how much of it where Git counted, and — where `detail` is asked for — what else Git named. */
export function GitMarks({ changes, detail = false }) {
  const t = useT();
  return h(React.Fragment, null, changes.map(change => h('span', { key: change.list, className: 'rssh-files-marks', 'data-list': change.list },
    change.list === 'staged' ? h('span', { className: 'rssh-ws-staged' }, t('git.staged')) : null,
    h('span', { className: 'rssh-ws-state' }, change.label),
    change.additions !== undefined ? h('span', { className: 'rssh-ws-counts' }, h('span', { className: 'rssh-ws-added' }, t('git.additions', { count: change.additions })), h('span', { className: 'rssh-ws-deleted' }, t('git.deletions', { count: change.deletions }))) : null,
    detail && change.detail ? h('span', { className: 'rssh-ws-detail' }, change.detail) : null)));
}

// `view` is what the Git view keeps with the tab, `onView` is given its next state, `onRead` reads the status again, `onOpen` shows a
// file in the editor — at a line, where one is named — and `handle` is given the way to read the status, for the app's own refresh.
export function WorkspaceGit(props) {
  const t = useT();
  const sid = String(props.sessionId || '');
  const view = props.view, onView = props.onView, load = props.onRead;
  const { read, reading, filter, selected, basis, file, attachments } = view;
  const report = read?.status === 'ready' ? read.report : null;
  const fileGeneration = React.useRef(0);
  // When the report was read is said in words of how long ago; the heading looks again every quarter minute, so that the words keep up, as the conversation's header does.
  const [, look] = React.useState(0);
  React.useEffect(() => { const timer = setInterval(() => look(value => value + 1), 15000); return () => clearInterval(timer); }, []);
  const now = Date.now();
  // A diff read against a report that has been replaced is stale: it is read again, on the side still reported.
  const stale = selected !== null && file?.status === 'stale';
  React.useEffect(() => {
    // The status is read when the person first comes here. A report on hand is shown as it was, and is read again only when
    // asked — by the person, by the app, or because a turn of the conversation has ended (src/client/files.js). A diff whose answer
    // had not come when the person left is asked for again. An answer that comes after the view has gone is not kept.
    if (statusUnread(read) && !reading) void load();
    else if (selected !== null && (stale || file?.status === 'loading')) void open(selected);
    return () => { fileGeneration.current++; };
  }, [sid]);
  // Once the view is shown: a report read again leaves the diff of the file still selected stale, and it is read again where it is.
  React.useEffect(() => { if (stale) void open(selected); }, [sid, stale]);
  React.useEffect(function () { props.handle.current = load; return function () { props.handle.current = null; }; });
  async function open(path) {
    // The changes of a file in both lists are read for the list shown, or for the one it is in when that one does not have it.
    const lists = gitListsOf(report, path);
    const side = lists.includes(basis) ? basis : lists[0] || 'unstaged';
    const current = ++fileGeneration.current;
    onView(view => ({ ...view, selected: path, basis: side, file: { status: 'loading' } }));
    const result = await api('gitFile', { sessionId: sid, path, staged: side === 'staged' });
    if (current !== fileGeneration.current) return;
    // The person may have moved to another file or another side, or asked for the status again, while this was read: the answer is kept only for the file and the side still shown.
    onView(view => view.selected === path && view.basis === side ? { ...view, file: result.ok ? { status: 'ready', file: result } : { status: 'failed', error: formatError(result) } } : view);
  }
  // Another list is shown: the file selected stays selected only while the list shown has it.
  function showList(value) {
    if (value === filter) return;
    const kept = selected !== null && gitFiles(report, value).includes(selected);
    onView(view => ({ ...view, filter: value, ...(kept ? {} : { selected: null, file: null }) }));
  }
  // What was uploaded is folded into one row, or shown as the files Git reported; a file of it that was selected is not selected once it is folded away.
  function foldAttachments() {
    onView(view => ({ ...view, attachments: !view.attachments, ...(view.attachments || !isAttachment(view.selected) ? {} : { selected: null, file: null }) }));
  }
  // A file in both lists has two diffs; which one is shown is the person's choice, and the other is read when it is chosen.
  const showSide = value => { if (value === basis) return; onView(view => ({ ...view, basis: value, file: { status: 'stale' } })); };
  const refresh = () => h(ui.Button, { size: 'sm', variant: 'ghost', title: t('git.refresh'), 'aria-label': t('git.refresh'), onClick: load }, h(NativeIcon, { name: 'refresh', size: 14 }));
  const readingDot = () => h(ui.StateDot, { state: 'ongoing' });
  // While a read is under way the view says so; when none is, it says nothing of the kind, as it did not before.
  const busy = reading ? { 'aria-busy': true } : {};
  // A failure offers the way to try again, drawn as the search draws its own (src/client/files-search.js).
  const again = what => h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-ws-retry', onClick: what }, t('git.retry'));
  // Nothing has been read for this conversation yet: that is all there is to show.
  if (read === null) return h('div', { className: 'rssh-ws', 'aria-busy': true }, h('p', { className: 'rssh-ws-note', role: 'status' }, readingDot(), ' ', t('git.loading')));
  if (read.status !== 'ready') {
    const failed = read.status === 'failed';
    // What was read before stays while it is read again, and says that it is being read.
    return h('div', { className: 'rssh-ws', ...busy },
      h('div', { className: 'rssh-ws-bar' },
        h('div', { className: 'rssh-ws-options' },
          h('span', { className: 'rssh-ws-summary', role: failed ? 'alert' : 'status' }, failed ? withReason(t('git.failed'), read.error) : t('git.notRepository')),
          failed ? again(load) : null, reading ? readingDot() : null, refresh())));
  }
  const toggle = (value, label, count) => h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-ws-toggle', role: 'tab', 'aria-selected': filter === value, onClick: () => showList(value) }, label, ' ', h('span', { className: 'rssh-ws-count' }, count));
  // When the report on hand was read: said over a report, and over nothing else.
  const readAt = statusReadAt(read, now, t);
  // Every file once, in Git's order: those not staged yet, then those only staged; what was uploaded is kept apart.
  const paths = gitFiles(report, filter), uploaded = paths.filter(isAttachment), others = paths.filter(path => !isAttachment(path));
  // A row has the menu of a file Git reported as changed, with what Git said of it (src/client/workspace-path-menu.js); the row
  // that stands for what was uploaded has the menu of the folder it is.
  const row = path => h(ui.Button, { key: path, variant: 'ghost', className: 'rssh-files-row', title: path, role: 'option', 'aria-selected': selected === path,
    'data-selected': selected === path, ...props.contextMenu(path, 'change', gitChangeFacts(report, path)), onClick: () => open(path) },
    h(FileGlyph, { name: path }), h('span', { className: 'rssh-files-name' }, path), h(GitMarks, { changes: gitFileChanges(report, path, t), detail: true }));
  // Where Git lists what was uploaded, which is first of all: the row that stands for it, which opens to show the files Git reported.
  const uploadedRow = h(ui.Button, { key: ATTACHMENTS, variant: 'ghost', className: 'rssh-files-row', title: ATTACHMENTS, 'aria-expanded': !attachments, ...props.contextMenu(ATTACHMENTS, 'directory'), onClick: foldAttachments },
    h(FileGlyph, { directory: true, name: ATTACHMENTS, open: !attachments }), h('span', { className: 'rssh-files-name' }, t('git.attachments', { count: uploaded.length })));
  const rows = uploaded.length === 0 ? others.map(row) : [uploadedRow, ...(attachments ? [] : uploaded.map(row)), ...others.map(row)];
  // The changes of the file selected: read for one of the lists it is in, whichever is shown.
  const lists = selected === null ? [] : gitListsOf(report, selected);
  const shown = file?.status === 'ready' ? gitDiffView(file.file) : null;
  // A file that is gone on the side shown has nothing to open in the editor.
  const openable = lists.includes(basis) && report[basis].some(entry => entry.path === selected && entry.status !== 'deleted');
  const side = (value, label) => h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-ws-toggle', role: 'tab', 'aria-selected': basis === value, onClick: () => showSide(value) }, label);
  const changes = selected === null ? null : h('div', { className: 'rssh-ws-diff-area', 'data-file': selected },
    // A file in both lists: which of its two diffs is shown is chosen here.
    lists.length > 1 ? h('div', { className: 'rssh-ws-basis', role: 'tablist', 'aria-label': t('git.whichChanges') }, side('unstaged', t('git.unstaged')), side('staged', t('git.staged'))) : null,
    h('div', { className: 'rssh-ws-diff-scroll' },
      file?.status === 'failed' ? h('div', { className: 'rssh-ws-error', role: 'alert' }, h('span', null, withReason(t('git.openFailed'), file.error)), again(() => open(selected)))
        // Nothing is drawn as the changes of a file before the Host has read them.
        : shown === null ? h('p', { className: 'rssh-ws-note', role: 'status' }, readingDot(), ' ', t('git.diffLoading'))
        : h('div', { className: 'rssh-ws-diff' }, shown.kind === 'diff'
          // The number of a line of the file as it is now goes to that line in the editor.
          ? h(ui.DiffBlock, { diffs: shown.diffs, labels: { openLine: line => t('git.openLine', { line }) }, onLine: line => props.onOpen({ path: selected, line }) })
          : h('p', { className: 'rssh-ws-note' }, t(shown.reason === 'binary' ? 'git.binary' : shown.reason === 'tooLarge' ? 'git.tooLarge' : 'git.same')))),
    h('div', { className: 'rssh-ws-diff-foot' }, openable ? h(ui.Button, { size: 'sm', variant: 'ghost', onClick: () => props.onOpen({ path: selected }) }, t('git.openFile')) : null));
  return h('div', { className: 'rssh-ws', 'aria-label': t('git.title'), ...busy },
    // The heading of the list. That nothing here stages or commits is said to whoever rests on the heading, not on a line of its own.
    h('div', { className: 'rssh-ws-bar', title: t('git.readOnly') },
      h('div', { className: 'rssh-ws-options' }, toggle('all', t('git.all'), gitFiles(report, 'all').length), toggle('unstaged', t('git.unstaged'), report.unstaged.length), toggle('staged', t('git.staged'), report.staged.length),
        h('span', { className: 'rssh-ws-summary' }, report.branch ? t('git.branch', { branch: report.branch }) : ''),
        h('span', { className: 'rssh-ws-when', title: t('git.readAtFull', { time: moment(read.at, now) }) }, readAt),
        reading ? readingDot() : null, refresh())),
    // While the status is read again, what was read before stays in its place, and the list says that it is being read.
    h('div', { className: 'rssh-ws-split' },
      h('div', { className: 'rssh-ws-results', role: 'listbox', 'aria-label': t('git.title') },
        reading ? h('p', { className: 'rssh-ws-note', role: 'status' }, readingDot(), ' ', t('git.loading')) : null,
        paths.length === 0 ? h('p', { className: 'rssh-ws-note' }, t('git.none')) : null,
        rows,
        // That the Host could not list every change is said where the list ends.
        report.truncated ? h('p', { className: 'rssh-ws-note' }, t('git.truncated')) : null),
      changes));
}
