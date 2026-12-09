// Search in the Session's remote workspace. The search runs on the remote host; this asks for it and shows what came back.
//
// One field, and the answers under it. Typing searches after a short pause, so there is no button to find;
// Enter opens the selected match. Results are grouped by file, each matching line shown with its number and
// the matched text emphasised. Nothing is shown before the host has answered.
import React from 'react';
import { h, ui, api, useT, formatError, NativeIcon, FileGlyph } from './shared.js';
import { groupSearchResults, searchLineParts, searchSteps } from './workspace-views-model.js';

export const messages = {
  zh: { 'search.title': '搜索', 'search.placeholder': '搜索远端工作区', 'search.clear': '清除', 'search.content': '内容', 'search.names': '文件名', 'search.case': '区分大小写',
    'search.running': '正在搜索…', 'search.summary': '{matches} 处匹配 · {files} 个文件', 'search.summaryNames': '{files} 个文件',
    'search.resultsTruncated': '结果较多，仅显示前 {count} 条。请缩小范围。', 'search.none': '没有匹配的结果', 'search.open': '打开选中的结果', 'search.search': '搜索',
    'search.rules': '在远端主机上用 ripgrep 搜索：遵守 .gitignore，跳过隐藏文件和二进制文件；按原样匹配文字。', 'search.failed': '搜索没有完成' },
  en: { 'search.title': 'Search', 'search.placeholder': 'Search the remote workspace', 'search.clear': 'Clear', 'search.content': 'Content', 'search.names': 'Names', 'search.case': 'Match case',
    'search.running': 'Searching…', 'search.summary': '{matches} matches · {files} files', 'search.summaryNames': '{files} files',
    'search.resultsTruncated': 'Many results; showing the first {count}. Narrow the search.', 'search.none': 'No matching results', 'search.open': 'Open the selected result', 'search.search': 'Search',
    'search.rules': 'Searched on the remote host with ripgrep: .gitignore is honoured, hidden and binary files are skipped; text is matched as written.', 'search.failed': 'The search did not finish' },
};
// The same measures and colours as the file list beside it: 12–13px text, half-pixel rules, quiet emphasis.
export const css = `
.rssh-ws{display:flex;flex-direction:column;flex:1 1 0;min-height:0;min-width:0}
.rssh-ws-bar{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-bottom:.5px solid var(--dsw-alias-border-l3)}
.rssh-ws-switch{flex-direction:row;flex-wrap:wrap;align-items:center;gap:2px;padding:5px 8px}
.rssh-ws-switch .rssh-ws-summary{flex:1}
.rssh-ws-terminal{margin-left:auto}
.rssh-files-notice{display:flex;align-items:center;gap:6px;padding:4px 6px 4px 10px;border-bottom:.5px solid var(--dsw-alias-border-l3);font-size:12px;color:var(--dsw-alias-state-error-primary)}
.rssh-files-notice>span{flex:1;min-width:0;overflow-wrap:anywhere}
.rssh-files-notice-close{flex:none;width:24px;height:24px;padding:0}
.rssh-files-line-target{background:var(--dsw-alias-interactive-bg-hover);box-shadow:inset 2px 0 0 var(--dsw-alias-state-business-primary)}
.rssh-ws-clear{width:22px;height:22px;padding:0}
.rssh-ws-options{display:flex;align-items:center;gap:2px;min-width:0;font-size:12px}
.rssh-ws-toggle{flex:none;height:24px;padding:0 8px;font-size:12px}
.rssh-ws-toggle[aria-pressed="true"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.rssh-ws-summary{flex:1;min-width:0;text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.rssh-ws-results{flex:1 1 0;min-height:0;overflow:auto;overscroll-behavior:contain;padding:6px 0 6px 6px}
.rssh-ws-count{flex:none;font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.rssh-ws-line{display:flex;align-items:baseline;gap:8px;width:100%;min-width:0;padding:2px 10px 2px 30px;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font-family:var(--dsh-font-mono,ui-monospace,monospace);font-size:12px;text-align:left;cursor:pointer}
.rssh-ws-line:hover,.rssh-ws-line[data-selected="true"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.rssh-ws-line:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
.rssh-ws-line-number{flex:none;min-width:28px;text-align:right;color:var(--dsw-alias-label-tertiary);user-select:none}
.rssh-ws-line-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:pre}
.rssh-ws-hit{font-weight:600;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover);border-radius:3px}
.rssh-ws-note{margin:0;padding:8px 12px;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.rssh-ws-error{margin:0;padding:8px 12px;font-size:12px;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}
`;
const PAUSE_MS = 400;
// The matched text stands out; a long line is cut to a window around its first match.
function emphasise(text, search) {
  const parts = searchLineParts(text, search.query, search.caseSensitive);
  return h(React.Fragment, null, parts.clipped ? h('span', { 'aria-hidden': true }, '…') : null,
    parts.parts.map((part, index) => part.hit ? h('span', { key: index, className: 'rssh-ws-hit' }, part.text) : part.text),
    parts.tail ? h('span', { 'aria-hidden': true }, '…') : null);
}

export function WorkspaceSearch(props) {
  const t = useT();
  const sid = String(props.sessionId || '');
  const [query, setQuery] = React.useState('');
  const [kind, setKind] = React.useState('content');
  const [caseSensitive, setCaseSensitive] = React.useState(false);
  // The last answer stays on screen while the next one is looked for, so the list does not blink.
  const [state, setState] = React.useState({ status: 'idle' });
  const [selected, setSelected] = React.useState(0);
  const pending = React.useRef(null), controller = React.useRef(null), alive = React.useRef(true);
  const latest = React.useRef({ query, kind, caseSensitive }); latest.current = { query, kind, caseSensitive };
  React.useEffect(() => { alive.current = true; return () => { alive.current = false; controller.current?.abort(); clearTimeout(pending.current); }; }, []);
  // A search is waiting only until its pause has ended. Once it has run, none is: Enter then opens the selected result instead of searching again.
  const stopWaiting = () => { clearTimeout(pending.current); pending.current = null; };
  const searchAfter = ms => { pending.current = setTimeout(() => { pending.current = null; void run(); }, ms); };

  async function run() {
    const search = latest.current;
    controller.current?.abort();
    const current = new AbortController(); controller.current = current;
    // The last answer stays on screen while the next one is looked for, with the search it is an answer to.
    setState(previous => ({ status: 'running', result: previous.result, search: previous.search }));
    const result = await api('workspaceSearch', { sessionId: sid, ...search }, current.signal);
    if (!alive.current || current.signal.aborted || result.code === 'cancelled') return;
    if (latest.current.query !== search.query || latest.current.kind !== search.kind || latest.current.caseSensitive !== search.caseSensitive) return;
    setSelected(0);
    setState(result.ok ? { status: 'done', result, search } : { status: 'failed', result: undefined, error: formatError(result) });
  }
  // A pause in typing is the request to search; a cleared field only clears the list.
  function change(event) { const value = event.target.value; setQuery(value); stopWaiting(); if (!value.trim()) { controller.current?.abort(); setState({ status: 'idle' }); return; } searchAfter(PAUSE_MS); }
  function choose() { setSelected(0); stopWaiting(); if (query.trim()) searchAfter(0); }
  const groups = state.result?.ok ? groupSearchResults(state.result.results) : [];
  const steps = searchSteps(groups);
  function open(step) { if (step) props.onOpen({ path: step.path, line: step.line }); }
  function key(event) {
    if (event.key === 'Escape' && query) { event.stopPropagation(); change({ target: { value: '' } }); return; }
    if (event.key === 'Enter') { event.preventDefault(); if (pending.current) { stopWaiting(); void run(); } else if (state.status !== 'running') open(steps[selected]); return; }
    if (!steps.length) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); setSelected(index => Math.min(index + 1, steps.length - 1)); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setSelected(index => Math.max(index - 1, 0)); }
  }
  const toggle = (value, label) => h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-ws-toggle', 'aria-pressed': kind === value, onClick: () => { setKind(value); choose(); } }, label);
  const searching = state.status === 'running';
  const summary = () => {
    if (searching) return t('search.running');
    if (!state.result?.ok || !state.result.results.length) return '';
    const count = state.result.results.length, files = groups.length;
    return kind === 'names' ? t('search.summaryNames', { files }) : t('search.summary', { matches: count, files });
  };
  let row = -1;
  return h('div', { className: 'rssh-ws', 'aria-label': t('search.title'), 'aria-busy': searching },
    h('div', { className: 'rssh-ws-bar' },
      // The copied native Input carries its own leading icon and trailing slot: the search mark, and a way to clear.
      h(ui.Input, { value: query, placeholder: t('search.placeholder'), 'aria-label': t('search.title'), autoComplete: 'off', spellCheck: false,
        icon: h(NativeIcon, { name: 'search', size: 14 }),
        suffix: query ? h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-ws-clear', title: t('search.clear'), 'aria-label': t('search.clear'), onClick: () => change({ target: { value: '' } }) }, h(NativeIcon, { name: 'close', size: 14 })) : null,
        onChange: change, onKeyDown: key }),
      h('div', { className: 'rssh-ws-options' },
        h('div', { role: 'group', 'aria-label': t('search.title') }, toggle('content', t('search.content')), toggle('names', t('search.names'))),
        h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-ws-toggle', 'aria-pressed': caseSensitive, title: t('search.case'), onClick: () => { setCaseSensitive(!caseSensitive); choose(); } }, 'Aa'),
        h('span', { className: 'rssh-ws-summary', role: 'status' }, summary()))),
    state.status === 'failed' ? h('p', { className: 'rssh-ws-error', role: 'alert' }, t('search.failed'), '：', state.error) : null,
    state.status === 'done' && !groups.length ? h('p', { className: 'rssh-ws-note' }, t('search.none')) : null,
    groups.length ? h('div', { className: 'rssh-ws-results', role: 'listbox', 'aria-label': t('search.title') },
      state.result.truncated ? h('p', { className: 'rssh-ws-note' }, t('search.resultsTruncated', { count: state.result.results.length })) : null,
      groups.map(group => { if (!group.lines.length) row++;
        return h('div', { key: group.path },
          // A file found by its name is itself the result; a file found by its content heads its matching lines.
          group.lines.length === 0
            ? h(ui.Button, { variant: 'ghost', className: 'rssh-files-row', title: group.path, 'data-selected': row === selected, onClick: () => open({ path: group.path }) },
                h(FileGlyph, { name: group.path }), h('span', { className: 'rssh-files-name' }, emphasise(group.path, state.search)))
            : h('div', { className: 'rssh-files-row', title: group.path }, h(FileGlyph, { name: group.path }),
                h('span', { className: 'rssh-files-name' }, group.path), h('span', { className: 'rssh-ws-count' }, group.lines.length)),
          // Each line is given its own place here: the pointer entering a row selects that row, whatever place the rows after it have.
          group.lines.map(line => { const at = ++row;
            return h('button', { key: line.line, type: 'button', className: 'rssh-ws-line', role: 'option', 'aria-selected': at === selected, 'data-selected': at === selected, title: line.text,
              onClick: () => open({ path: group.path, line: line.line }), onMouseEnter: () => setSelected(at) },
              h('span', { className: 'rssh-ws-line-number' }, line.line),
              h('span', { className: 'rssh-ws-line-text' }, emphasise(line.text, state.search)));
          }));
      }),
      h('p', { className: 'rssh-ws-note' }, t('search.rules'))) : null);
}
