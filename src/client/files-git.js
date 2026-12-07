// What has changed in the Session's remote workspace, read from Git on the host. Read-only: nothing here stages or commits.
import React from 'react';
import { h, ui, api, useT, formatError } from './shared.js';
import { gitEntryView, gitDiffView } from './workspace-views-model.js';

export const messages = {
  zh: { 'git.title': 'Git 改动', 'git.refresh': '刷新', 'git.unstaged': '未暂存', 'git.staged': '已暂存', 'git.none': '没有改动', 'git.branch': '分支 {branch}',
    'git.notRepository': '此工作区不在 Git 仓库中', 'git.failed': '无法读取 Git 状态', 'git.readOnly': '只读视图：不暂存、不提交', 'git.loading': '正在读取 Git 状态…', 'git.openFailed': '无法读取这个文件的改动', 'git.openFile': '在编辑器中打开',
    'git.binary': '二进制文件，不显示差异', 'git.tooLarge': '文件超过 1 MiB，不显示差异', 'git.same': '与之前的内容相同',
    'git.renamedFrom': '原为 {from}', 'git.counts': '+{additions} −{deletions}',
    'git.status.added': '新增', 'git.status.modified': '修改', 'git.status.deleted': '删除', 'git.status.renamed': '重命名', 'git.status.copied': '复制', 'git.status.typeChange': '类型变化', 'git.status.conflict': '冲突', 'git.status.untracked': '未跟踪' },
  en: { 'git.title': 'Git changes', 'git.refresh': 'Refresh', 'git.unstaged': 'Not staged', 'git.staged': 'Staged', 'git.none': 'No changes', 'git.branch': 'Branch {branch}',
    'git.notRepository': 'This workspace is not inside a Git repository', 'git.failed': 'Could not read the Git status', 'git.readOnly': 'Read-only: nothing is staged or committed here', 'git.loading': 'Reading the Git status…', 'git.openFailed': 'Could not read the changes of this file', 'git.openFile': 'Open in the editor',
    'git.binary': 'A binary file; its changes are not shown', 'git.tooLarge': 'The file is over 1 MiB; its changes are not shown', 'git.same': 'The same as before',
    'git.renamedFrom': 'was {from}', 'git.counts': '+{additions} −{deletions}',
    'git.status.added': 'added', 'git.status.modified': 'modified', 'git.status.deleted': 'deleted', 'git.status.renamed': 'renamed', 'git.status.copied': 'copied', 'git.status.typeChange': 'type changed', 'git.status.conflict': 'conflict', 'git.status.untracked': 'untracked' },
};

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
  function switchList(value) { setList(value); setSelected(null); setFile(null); }
  if (state.status === 'loading') return h('div', { className: 'rssh-ws', 'aria-busy': true }, h('p', { className: 'rssh-ws-note', role: 'status' }, h(ui.StateDot, { state: 'ongoing' }), ' ', t('git.loading')));
  if (state.status === 'notRepository') return h('div', { className: 'rssh-ws' }, h('p', { className: 'rssh-ws-note', role: 'status' }, t('git.notRepository')), refresh());
  if (state.status === 'failed') return h('div', { className: 'rssh-ws' }, h('p', { className: 'rssh-flow-error', role: 'alert' }, t('git.failed'), '：', state.error), refresh());
  const entries = state.report[list];
  const diff = file?.status === 'ready' ? gitDiffView(file.file) : null;
  return h('div', { className: 'rssh-ws', 'aria-label': t('git.title') },
    h('div', { className: 'rssh-ws-options' },
      state.report.branch ? h('span', { className: 'rssh-ws-note' }, t('git.branch', { branch: state.report.branch })) : null,
      h(ui.Button, { size: 'sm', variant: 'ghost', onClick: load }, t('git.refresh'))),
    h('p', { className: 'rssh-ws-note' }, t('git.readOnly')),
    h('div', { className: 'rssh-ws-kind', role: 'tablist' },
      h(ui.Button, { size: 'sm', role: 'tab', 'aria-selected': list === 'unstaged', variant: list === 'unstaged' ? 'primary' : 'ghost', onClick: () => switchList('unstaged') }, t('git.unstaged'), ' ', state.report.unstaged.length),
      h(ui.Button, { size: 'sm', role: 'tab', 'aria-selected': list === 'staged', variant: list === 'staged' ? 'primary' : 'ghost', onClick: () => switchList('staged') }, t('git.staged'), ' ', state.report.staged.length)),
    entries.length === 0 ? h('p', { className: 'rssh-ws-note' }, t('git.none')) : null,
    h('div', { className: 'rssh-ws-results' }, entries.map(entry => { const view = gitEntryView(entry, t); return h(ui.Button, { key: view.key, variant: 'ghost', className: 'rssh-ws-result', 'aria-pressed': selected === entry.path, onClick: () => open(entry.path) },
      h('span', { className: 'rssh-ws-result-path' }, view.label, '  ', entry.path), view.detail ? h('span', { className: 'rssh-ws-result-line' }, view.detail) : null); })),
    selected === null ? null : file.status === 'loading' ? h('p', { className: 'rssh-ws-note', role: 'status' }, h(ui.StateDot, { state: 'ongoing' }))
      : file.status === 'failed' ? h('p', { className: 'rssh-flow-error', role: 'alert' }, t('git.openFailed'), '：', file.error)
      : diff.kind === 'diff' ? h(React.Fragment, null, h(ui.DiffBlock, { diffs: diff.diffs }), openFile())
      : h('p', { className: 'rssh-ws-note' }, t(diff.reason === 'binary' ? 'git.binary' : diff.reason === 'tooLarge' ? 'git.tooLarge' : 'git.same')));
  function openFile() { return props.onOpen ? h(ui.Button, { size: 'sm', variant: 'ghost', onClick: () => props.onOpen({ path: selected }) }, t('git.openFile')) : null; }
  function refresh() { return h(ui.Button, { size: 'sm', variant: 'ghost', onClick: load }, t('git.refresh')); }
}
