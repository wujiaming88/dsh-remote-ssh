// Search in the Session's remote workspace. The search runs on the remote host; this asks for it and shows what came back.
import React from 'react';
import { h, ui, api, useT, formatError } from './shared.js';
import { searchSummary } from './workspace-views-model.js';

export const messages = {
  zh: { 'search.title': '搜索', 'search.placeholder': '在远端工作区中搜索', 'search.run': '搜索', 'search.content': '内容', 'search.names': '文件名', 'search.case': '区分大小写',
    'search.running': '正在远端主机上搜索…', 'search.results': '{count} 条结果', 'search.resultsTruncated': '结果较多，仅显示前 {count} 条；请缩小范围。',
    'search.none': '没有匹配的结果', 'search.rules': '在远端主机上用 ripgrep 搜索：遵守 .gitignore，跳过隐藏文件和二进制文件；按原样匹配文字。', 'search.failed': '搜索没有完成', 'search.hint': '输入文字后按回车' },
  en: { 'search.title': 'Search', 'search.placeholder': 'Search the remote workspace', 'search.run': 'Search', 'search.content': 'Content', 'search.names': 'Names', 'search.case': 'Match case',
    'search.running': 'Searching on the remote host…', 'search.results': '{count} results', 'search.resultsTruncated': 'Many results; showing the first {count}. Narrow the search.',
    'search.none': 'No matching results', 'search.rules': 'Searched on the remote host with ripgrep: .gitignore is honoured, hidden and binary files are skipped; text is matched as written.', 'search.failed': 'The search did not finish', 'search.hint': 'Type text and press Enter' },
};
export const css = `
.rssh-ws{display:flex;flex-direction:column;gap:8px;padding:8px;min-height:0;flex:1;overflow:auto}
.rssh-ws-form{display:flex;gap:6px;align-items:center}
.rssh-ws-options{display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:12px}
.rssh-ws-kind{display:flex;gap:2px}
.rssh-ws-results{display:flex;flex-direction:column;gap:2px}
.rssh-ws-result{display:flex;flex-direction:column;align-items:flex-start;text-align:left;max-width:100%}
.rssh-ws-result-path{font-family:var(--dsh-font-mono,monospace);font-size:12px;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rssh-ws-result-line{font-family:var(--dsh-font-mono,monospace);font-size:11px;opacity:.75;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rssh-ws-note{font-size:12px;opacity:.75;margin:0}
`;

export function WorkspaceSearch(props) {
  const t = useT();
  const sid = String(props.sessionId || '');
  const [query, setQuery] = React.useState('');
  const [kind, setKind] = React.useState('content');
  const [caseSensitive, setCaseSensitive] = React.useState(false);
  const [state, setState] = React.useState({ status: 'idle' });
  const pending = React.useRef(null);
  // A search left behind by a closed view is stopped, and its answer is not shown.
  React.useEffect(() => () => { pending.current?.abort(); }, []);
  async function run(event) {
    event?.preventDefault();
    if (!query) return;
    pending.current?.abort();
    const controller = new AbortController(); pending.current = controller;
    setState({ status: 'running' });
    const result = await api('workspaceSearch', { sessionId: sid, query, kind, caseSensitive }, controller.signal);
    if (result.code === 'cancelled') return;
    setState(result.ok ? { status: 'done', result } : { status: 'failed', error: formatError(result) });
  }
  const kindButton = (value, label) => h(ui.Button, { size: 'sm', variant: kind === value ? 'primary' : 'ghost', 'aria-pressed': kind === value, disabled: state.status === 'running', onClick: () => { setKind(value); if (state.status === 'done') setState({ status: 'idle' }); } }, label);
  return h('div', { className: 'rssh-ws', 'aria-label': t('search.title'), 'aria-busy': state.status === 'running' },
    h('form', { className: 'rssh-ws-form', onSubmit: run },
      h(ui.Input, { value: query, placeholder: t('search.placeholder'), 'aria-label': t('search.title'), disabled: state.status === 'running', onChange: event => setQuery(event.target.value) }),
      h(ui.Button, { type: 'submit', size: 'sm', variant: 'primary', disabled: !query || state.status === 'running', loading: state.status === 'running' }, t('search.run'))),
    h('div', { className: 'rssh-ws-options' },
      h('div', { className: 'rssh-ws-kind', role: 'group', 'aria-label': t('search.title') }, kindButton('content', t('search.content')), kindButton('names', t('search.names'))),
      h(ui.Checkbox, { checked: caseSensitive, disabled: state.status === 'running', onChange: setCaseSensitive, label: t('search.case') })),
    state.status === 'failed' ? h('p', { className: 'rssh-flow-error', role: 'alert' }, t('search.failed'), '：', state.error) : null,
    state.status === 'done' ? h(React.Fragment, null,
      h('p', { className: 'rssh-ws-note', role: 'status' }, searchSummary(state.result, t)),
      state.result.results.length === 0 ? h('p', { className: 'rssh-ws-note' }, t('search.none')) : null,
      h('div', { className: 'rssh-ws-results' }, state.result.results.map(result => h(ui.Button, { key: result.path + ':' + (result.line ?? ''), variant: 'ghost', className: 'rssh-ws-result',
        title: result.path, onClick: () => props.onOpen(result) },
        h('span', { className: 'rssh-ws-result-path' }, result.path),
        result.line !== undefined ? h('span', { className: 'rssh-ws-result-line' }, result.line, '  ', result.text) : null))),
      h('p', { className: 'rssh-ws-note' }, t('search.rules'))) : null,
    state.status === 'idle' ? h('p', { className: 'rssh-ws-note' }, t('search.hint')) : null);
}
