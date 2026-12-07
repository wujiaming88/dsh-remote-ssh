// What has changed in the Session's remote workspace, read from Git on the host. Read-only: nothing here stages or commits.
import React from 'react';
import { h, ui, api, useT, formatError, FileGlyph, NativeIcon } from './shared.js';
import { gitEntryView, gitDiffView } from './workspace-views-model.js';

export const messages = {
  zh: { 'git.title': 'Git 改动', 'git.refresh': '刷新', 'git.unstaged': '未暂存', 'git.staged': '已暂存', 'git.none': '这个列表没有改动', 'git.branch': '分支 {branch}',
    'git.notRepository': '此工作区不在 Git 仓库中', 'git.failed': '无法读取 Git 状态', 'git.readOnly': '只读视图：不暂存、不提交', 'git.loading': '正在读取 Git 状态…', 'git.openFailed': '无法读取这个文件的改动', 'git.openFile': '在编辑器中打开',
    'git.binary': '二进制文件', 'git.tooLarge': '文件超过 1 MiB，不显示差异', 'git.same': '与之前的内容相同',
    'git.renamedFrom': '原为 {from}', 'git.additions': '+{count}', 'git.deletions': '−{count}',
    'git.status.added': '新增', 'git.status.modified': '修改', 'git.status.deleted': '删除', 'git.status.renamed': '重命名', 'git.status.copied': '复制', 'git.status.typeChange': '类型变化', 'git.status.conflict': '冲突', 'git.status.untracked': '未跟踪' },
  en: { 'git.title': 'Git changes', 'git.refresh': 'Refresh', 'git.unstaged': 'Not staged', 'git.staged': 'Staged', 'git.none': 'Nothing differs in this list', 'git.branch': 'Branch {branch}',
    'git.notRepository': 'This workspace is not inside a Git repository', 'git.failed': 'Could not read the Git status', 'git.readOnly': 'Read-only: nothing is staged or committed here', 'git.loading': 'Reading the Git status…', 'git.openFailed': 'Could not read the changes of this file', 'git.openFile': 'Open in the editor',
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
.rssh-ws-diff{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-top:.5px solid var(--dsw-alias-border-l3)}
`;

export function WorkspaceGit(props) {
  const t = useT();
  const sid = String(props.sessionId || '');
  const [state, setState] = React.useState({ status: 'loading' });
  const [list, setList] = React.useState('unstaged');
  const [selected, setSelected] = React.useState(null);
  const [file, setFile] = React.useState(null);
  const generation = React.useRef(0), fileGeneration = React.useRef(0);
  async function load() {
    const current = ++generation.current;
    setState({ status: 'loading' }); setSelected(null); setFile(null);
    const result = await api('gitStatus', { sessionId: sid });
    if (current !== generation.current) return;
    if (result.ok) setState({ status: 'ready', report: result });
    else if (result.code === 'not_git_repository') setState({ status: 'notRepository' });
    else setState({ status: 'failed', error: formatError(result) });
  }
  React.useEffect(() => { void load(); return () => { generation.current++; fileGeneration.current++; }; }, [sid]);
  async function open(path) {
    const staged = list === 'staged';
    setSelected(path); setFile({ status: 'loading' });
    const current = ++fileGeneration.current;
    const result = await api('gitFile', { sessionId: sid, path, staged });
    if (current !== fileGeneration.current) return;
    setFile(result.ok ? { status: 'ready', file: result } : { status: 'failed', error: formatError(result) });
  }
  function switchList(value) { if (value === list) return; setList(value); setSelected(null); setFile(null); }
  const refresh = () => h(ui.Button, { size: 'sm', variant: 'ghost', title: t('git.refresh'), 'aria-label': t('git.refresh'), onClick: load }, h(NativeIcon, { name: 'refresh', size: 14 }));
  if (state.status === 'loading') return h('div', { className: 'rssh-ws', 'aria-busy': true }, h('p', { className: 'rssh-ws-note', role: 'status' }, h(ui.StateDot, { state: 'ongoing' }), ' ', t('git.loading')));
  if (state.status === 'notRepository') return h('div', { className: 'rssh-ws' }, h('div', { className: 'rssh-ws-bar' }, h('div', { className: 'rssh-ws-options' }, h('span', { className: 'rssh-ws-summary', role: 'status' }, t('git.notRepository')), refresh())));
  if (state.status === 'failed') return h('div', { className: 'rssh-ws' }, h('div', { className: 'rssh-ws-bar' }, h('div', { className: 'rssh-ws-options' }, h('span', { className: 'rssh-ws-summary', role: 'alert' }, t('git.failed'), '：', state.error), refresh())));
  const entries = state.report[list];
  const diff = file?.status === 'ready' ? gitDiffView(file.file) : null;
  const toggle = (value, label, count) => h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-ws-toggle', role: 'tab', 'aria-selected': list === value, onClick: () => switchList(value) }, label, ' ', h('span', { className: 'rssh-ws-count' }, count));
  return h('div', { className: 'rssh-ws', 'aria-label': t('git.title') },
    h('div', { className: 'rssh-ws-bar' },
      h('div', { className: 'rssh-ws-options' }, toggle('unstaged', t('git.unstaged'), state.report.unstaged.length), toggle('staged', t('git.staged'), state.report.staged.length),
        h('span', { className: 'rssh-ws-summary' }, state.report.branch ? t('git.branch', { branch: state.report.branch }) : ''), refresh()),
      h('p', { className: 'rssh-ws-note' }, t('git.readOnly'))),
    entries.length === 0 ? h('p', { className: 'rssh-ws-note' }, t('git.none')) : null,
    h('div', { className: 'rssh-ws-results', role: 'listbox', 'aria-label': t('git.title') }, entries.map(entry => { const view = gitEntryView(entry, t); return h(ui.Button, { key: view.key, variant: 'ghost', className: 'rssh-files-row', title: entry.path,
      'data-selected': selected === entry.path, onClick: () => open(entry.path) },
      h(FileGlyph, { name: entry.path }), h('span', { className: 'rssh-files-name' }, entry.path),
      view.detail ? h('span', { className: 'rssh-ws-detail' }, view.detail) : null,
      view.additions !== undefined ? h('span', { className: 'rssh-ws-counts' }, h('span', { className: 'rssh-ws-added' }, t('git.additions', { count: view.additions })), h('span', { className: 'rssh-ws-deleted' }, t('git.deletions', { count: view.deletions }))) : null,
      h('span', { className: 'rssh-ws-state' }, view.label)); })),
    selected === null ? null : file.status === 'loading' ? h('p', { className: 'rssh-ws-note', role: 'status' }, h(ui.StateDot, { state: 'ongoing' }))
      : file.status === 'failed' ? h('p', { className: 'rssh-ws-error', role: 'alert' }, t('git.openFailed'), '：', file.error)
      : h('div', { className: 'rssh-ws-diff' }, diff.kind === 'diff' ? h(ui.DiffBlock, { diffs: diff.diffs }) : h('p', { className: 'rssh-ws-note' }, t(diff.reason === 'binary' ? 'git.binary' : diff.reason === 'tooLarge' ? 'git.tooLarge' : 'git.same')),
        props.onOpen ? h('div', null, h(ui.Button, { size: 'sm', variant: 'ghost', onClick: () => props.onOpen({ path: selected }) }, t('git.openFile'))) : null));
}
