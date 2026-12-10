// What has changed in the Session's remote workspace, read from Git on the host. Read-only: nothing here stages or commits.
//
// What was read is kept with the tab, one level up (src/client/workspace-views-store.js), not with this view: going to the
// editor and coming back shows the lists, the file selected in them and its diff as they were left. The status is read here.
import React from 'react';
import { h, ui, api, useT, formatError, FileGlyph, NativeIcon } from './shared.js';
import { gitEntryView, gitDiffView, withReason } from './workspace-views-model.js';
import { moment } from './conversation-header-model.js';
import { statusUnread, statusRead, statusReadAt } from './workspace-views-store.js';

export const messages = {
  zh: { 'git.title': 'Git 改动', 'git.refresh': '刷新', 'git.unstaged': '未暂存', 'git.staged': '已暂存', 'git.none': '这个列表没有改动', 'git.branch': '分支 {branch}',
    'git.notRepository': '此工作区不在 Git 仓库中', 'git.failed': '无法读取 Git 状态', 'git.readOnly': '只读视图：不暂存、不提交', 'git.loading': '正在读取 Git 状态…', 'git.openFailed': '无法读取这个文件的改动', 'git.openFile': '在编辑器中打开',
    'git.retry': '重试', 'git.truncated': '改动较多，这里只列出其中一部分。',
    'git.readAt': '上次读取：{ago}', 'git.readAtFull': '上次读取：{time}',
    'git.binary': '二进制文件', 'git.tooLarge': '文件超过 1 MiB，不显示差异', 'git.same': '与之前的内容相同',
    'git.renamedFrom': '原为 {from}', 'git.additions': '+{count}', 'git.deletions': '−{count}',
    'git.status.added': '新增', 'git.status.modified': '修改', 'git.status.deleted': '删除', 'git.status.renamed': '重命名', 'git.status.copied': '复制', 'git.status.typeChange': '类型变化', 'git.status.conflict': '冲突', 'git.status.untracked': '未跟踪' },
  en: { 'git.title': 'Git changes', 'git.refresh': 'Refresh', 'git.unstaged': 'Not staged', 'git.staged': 'Staged', 'git.none': 'Nothing differs in this list', 'git.branch': 'Branch {branch}',
    'git.notRepository': 'This workspace is not inside a Git repository', 'git.failed': 'Could not read the Git status', 'git.readOnly': 'Read-only: nothing is staged or committed here', 'git.loading': 'Reading the Git status…', 'git.openFailed': 'Could not read the changes of this file', 'git.openFile': 'Open in the editor',
    'git.retry': 'Retry', 'git.truncated': 'There are many changes; only some of them are listed here.',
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
.rssh-ws-diff{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-top:.5px solid var(--dsw-alias-border-l3)}
`;

// `view` is what the Git view keeps with the tab, `onView` is given its next state, and `handle` is given the way to read the
// status again, for the app's own refresh.
export function WorkspaceGit(props) {
  const t = useT();
  const sid = String(props.sessionId || '');
  const view = props.view, onView = props.onView;
  const { read, list, selected, file } = view;
  // A read of the status is under way from the moment it is asked for until its answer is on hand.
  const [reading, setReading] = React.useState(false);
  const generation = React.useRef(0), fileGeneration = React.useRef(0);
  // When the report was read is said in words of how long ago; the heading looks again every quarter minute, so that the words keep up, as the conversation's header does.
  const [, look] = React.useState(0);
  React.useEffect(() => { const timer = setInterval(() => look(value => value + 1), 15000); return () => clearInterval(timer); }, []);
  const now = Date.now();
  async function load() {
    const current = ++generation.current;
    setReading(true);
    const result = await api('gitStatus', { sessionId: sid });
    if (current !== generation.current) return;
    setReading(false);
    // What was read before is replaced, and with it what was selected in it and its diff: they were read against that report.
    onView(view => ({ ...view, selected: null, file: null, read: statusRead(result, Date.now()) }));
  }
  React.useEffect(() => {
    // The status is read when the person first comes here. A report on hand is shown as it was, and is read again only when
    // asked. A diff whose answer had not come when the person left is asked for again.
    if (statusUnread(read)) void load();
    else if (selected !== null && file?.status === 'loading') void open(selected);
    return () => { generation.current++; fileGeneration.current++; };
  }, [sid]);
  React.useEffect(function () { props.handle.current = load; return function () { props.handle.current = null; }; });
  async function open(path) {
    const staged = list === 'staged';
    const current = ++fileGeneration.current;
    onView(view => ({ ...view, selected: path, file: { status: 'loading' } }));
    const result = await api('gitFile', { sessionId: sid, path, staged });
    if (current !== fileGeneration.current) return;
    // The person may have moved to the other list, or asked for the status again, while this was read: the answer is kept only for the file still selected.
    onView(view => view.selected === path ? { ...view, file: result.ok ? { status: 'ready', file: result } : { status: 'failed', error: formatError(result) } } : view);
  }
  function switchList(value) { if (value === list) return; onView(view => ({ ...view, list: value, selected: null, file: null })); }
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
  const report = read.report;
  const entries = report[list];
  const diff = file?.status === 'ready' ? gitDiffView(file.file) : null;
  const toggle = (value, label, count) => h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-ws-toggle', role: 'tab', 'aria-selected': list === value, onClick: () => switchList(value) }, label, ' ', h('span', { className: 'rssh-ws-count' }, count));
  // When the report on hand was read: said over a report, and over nothing else.
  const readAt = statusReadAt(read, now, t);
  return h('div', { className: 'rssh-ws', 'aria-label': t('git.title'), ...busy },
    // The heading of the lists. That nothing here stages or commits is said to whoever rests on the heading, not on a line of its own.
    h('div', { className: 'rssh-ws-bar', title: t('git.readOnly') },
      h('div', { className: 'rssh-ws-options' }, toggle('unstaged', t('git.unstaged'), report.unstaged.length), toggle('staged', t('git.staged'), report.staged.length),
        h('span', { className: 'rssh-ws-summary' }, report.branch ? t('git.branch', { branch: report.branch }) : ''),
        h('span', { className: 'rssh-ws-when', title: t('git.readAtFull', { time: moment(read.at, now) }) }, readAt),
        reading ? readingDot() : null, refresh())),
    // While the status is read again, what was read before stays in its place, and the list says that it is being read.
    h('div', { className: 'rssh-ws-results', role: 'listbox', 'aria-label': t('git.title') },
      reading ? h('p', { className: 'rssh-ws-note', role: 'status' }, readingDot(), ' ', t('git.loading')) : null,
      entries.length === 0 ? h('p', { className: 'rssh-ws-note' }, t('git.none')) : null,
      entries.map(entry => { const shown = gitEntryView(entry, t); return h(ui.Button, { key: shown.key, variant: 'ghost', className: 'rssh-files-row', title: entry.path,
        'data-selected': selected === entry.path, onClick: () => open(entry.path) },
        h(FileGlyph, { name: entry.path }), h('span', { className: 'rssh-files-name' }, entry.path),
        shown.detail ? h('span', { className: 'rssh-ws-detail' }, shown.detail) : null,
        shown.additions !== undefined ? h('span', { className: 'rssh-ws-counts' }, h('span', { className: 'rssh-ws-added' }, t('git.additions', { count: shown.additions })), h('span', { className: 'rssh-ws-deleted' }, t('git.deletions', { count: shown.deletions }))) : null,
        h('span', { className: 'rssh-ws-state' }, shown.label)); }),
      // That the Host could not list every change is said where the list ends.
      report.truncated ? h('p', { className: 'rssh-ws-note' }, t('git.truncated')) : null),
    selected === null ? null : file.status === 'loading' ? h('p', { className: 'rssh-ws-note', role: 'status' }, readingDot())
      : file.status === 'failed' ? h('div', { className: 'rssh-ws-error', role: 'alert' }, h('span', null, withReason(t('git.openFailed'), file.error)), again(() => open(selected)))
      : h('div', { className: 'rssh-ws-diff' }, diff.kind === 'diff' ? h(ui.DiffBlock, { diffs: diff.diffs }) : h('p', { className: 'rssh-ws-note' }, t(diff.reason === 'binary' ? 'git.binary' : diff.reason === 'tooLarge' ? 'git.tooLarge' : 'git.same')),
        h('div', null, h(ui.Button, { size: 'sm', variant: 'ghost', onClick: () => props.onOpen({ path: selected }) }, t('git.openFile')))));
}
