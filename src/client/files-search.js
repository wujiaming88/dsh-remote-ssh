// Search in the Session's remote workspace. The search runs on the remote host; this asks for it and shows what came back.
//
// One field, and the answers under it. Typing searches after a short pause, so there is no button to find;
// Enter opens the selected match. Results are grouped by file, each matching line shown with its number and
// the matched text in another colour. Nothing is shown before the host has answered.
//
// What was asked and answered is kept with the tab, one level up (src/client/workspace-views-store.js), not with this
// view: opening a result and coming back shows the search as it was left. A search is asked for here, and ends with this view.
import React from 'react';
import { h, ui, api, useT, formatError, NativeIcon, FileGlyph } from './shared.js';
import { groupSearchResults, searchLineParts, searchSteps, withReason } from './workspace-views-model.js';
import { answerIsFor, sameSearch } from './workspace-views-store.js';

export const messages = {
  zh: { 'search.title': '搜索', 'search.placeholder': '搜索远端工作区', 'search.clear': '清除', 'search.content': '内容', 'search.names': '文件名', 'search.case': '区分大小写',
    'search.running': '正在搜索…', 'search.summary': '{matches} 处匹配 · {files} 个文件', 'search.summaryNames': '{files} 个文件',
    'search.resultsTruncated': '结果较多，仅显示前 {count} 条。请缩小范围。', 'search.none': '没有匹配的结果', 'search.open': '打开选中的结果', 'search.search': '搜索',
    'search.rules': '在远端主机上用 ripgrep 搜索：遵守 .gitignore，跳过隐藏文件和二进制文件；按原样匹配文字。', 'search.failed': '搜索没有完成', 'search.retry': '重试' },
  en: { 'search.title': 'Search', 'search.placeholder': 'Search the remote workspace', 'search.clear': 'Clear', 'search.content': 'Content', 'search.names': 'Names', 'search.case': 'Match case',
    'search.running': 'Searching…', 'search.summary': '{matches} matches · {files} files', 'search.summaryNames': '{files} files',
    'search.resultsTruncated': 'Many results; showing the first {count}. Narrow the search.', 'search.none': 'No matching results', 'search.open': 'Open the selected result', 'search.search': 'Search',
    'search.rules': 'Searched on the remote host with ripgrep: .gitignore is honoured, hidden and binary files are skipped; text is matched as written.', 'search.failed': 'The search did not finish', 'search.retry': 'Retry' },
};
// The same measures and colours as the file list beside it: 12–13px text, half-pixel rules, quiet emphasis.
export const css = `
.rssh-ws{display:flex;flex-direction:column;flex:1 1 0;min-height:0;min-width:0}
.rssh-ws-bar{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-bottom:.5px solid var(--dsw-alias-border-l3)}
.rssh-ws-switch{flex-direction:row;flex-wrap:wrap;align-items:center;gap:2px;padding:5px 8px}
.rssh-ws-switch .rssh-ws-summary{flex:1}
/* A word about the page itself, such as that a transfer was stopped: an ordinary notice, in the ordinary colour of one. */
.rssh-files-notice{display:flex;align-items:center;gap:6px;padding:4px 6px 4px 10px;border-bottom:.5px solid var(--dsw-alias-border-l3);font-size:12px;color:var(--dsw-alias-label-secondary)}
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
/* The app's code font, as the app names it (dsh-client-ui-theme/src/styles/base.css); --dsh-font-mono is defined by no 0.3.0 sheet. */
.rssh-ws-line{display:flex;align-items:baseline;gap:8px;width:100%;min-width:0;padding:2px 10px 2px 30px;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font-family:var(--ds-font-family-code,var(--dsh-font-family-code,var(--dsh-font-family-code-default,monospace)));font-size:12px;text-align:left;cursor:pointer}
.rssh-ws-line:hover,.rssh-ws-line[data-selected="true"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.rssh-ws-line:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
.rssh-ws-line-number{flex:none;min-width:28px;text-align:right;color:var(--dsw-alias-label-tertiary);user-select:none}
.rssh-ws-line-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:pre}
/* The matched text stands out by its colour alone. Nothing is drawn around a part of a path or a word, so neither is cut in two where it was matched. */
.rssh-ws-hit{color:var(--dsw-alias-state-business-primary)}
.rssh-ws-note{margin:0;padding:8px 12px;font-size:12px;color:var(--dsw-alias-label-tertiary)}
/* What failed and why, with the way to try again beside it. The Git view draws its failures the same way. */
.rssh-ws-error{display:flex;align-items:center;gap:8px;margin:0;padding:8px 12px;font-size:12px;color:var(--dsw-alias-state-error-primary)}
.rssh-ws-error>span{flex:1;min-width:0;overflow-wrap:anywhere}
`;
const PAUSE_MS = 400;
// The matched text is found where it was matched; a long line is cut to a window around its first match.
function emphasise(text, search) {
  const parts = searchLineParts(text, search.query, search.caseSensitive);
  return h(React.Fragment, null, parts.clipped ? h('span', { 'aria-hidden': true }, '…') : null,
    parts.parts.map((part, index) => part.hit ? h('span', { key: index, className: 'rssh-ws-hit' }, part.text) : part.text),
    parts.tail ? h('span', { 'aria-hidden': true }, '…') : null);
}

// `view` is the search as it is kept with the tab, `onView` is given its next state, `scroll` is where its results were left,
// and `handle` is given the way to search again, for the app's own refresh.
export function WorkspaceSearch(props) {
  const t = useT();
  const sid = String(props.sessionId || '');
  const view = props.view, onView = props.onView;
  const { query, kind, caseSensitive, answer, selected } = view;
  // A search is under way from the moment it is asked for until its answer is on hand. The answer on hand stays on screen
  // meanwhile, so the list does not blink.
  const [running, setRunning] = React.useState(false);
  const pending = React.useRef(null), controller = React.useRef(null), alive = React.useRef(true);
  const results = React.useRef(null);
  const latest = React.useRef({ query, kind, caseSensitive }); latest.current = { query, kind, caseSensitive };
  // The results are where the person left them.
  React.useLayoutEffect(function () { if (results.current) results.current.scrollTop = props.scroll.current; }, []);
  React.useEffect(() => {
    alive.current = true;
    // Coming back to the search: what was asked and answered is shown as it was. It is asked for again only when the answer
    // on hand is not an answer to the search as it stands — a search that was still waiting when the person left.
    if (query.trim() && !answerIsFor(answer, latest.current)) void run();
    return () => { alive.current = false; controller.current?.abort(); clearTimeout(pending.current); };
  }, []);
  // The row moved to with the arrow keys is brought into view. A row is not selected by the pointer resting on it.
  const stepped = React.useRef(selected);
  React.useEffect(function () {
    if (stepped.current === selected) return;
    stepped.current = selected;
    const row = results.current && results.current.querySelector('[data-selected="true"]');
    if (row) row.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  React.useEffect(function () { props.handle.current = refresh; return function () { props.handle.current = null; }; });

  // A search is waiting only until its pause has ended. Once it has run, none is: Enter then opens the selected result instead of searching again.
  const stopWaiting = () => { clearTimeout(pending.current); pending.current = null; };
  const searchAfter = ms => { pending.current = setTimeout(() => { pending.current = null; void run(); }, ms); };

  async function run() {
    const search = { ...latest.current };
    controller.current?.abort();
    const current = new AbortController(); controller.current = current;
    setRunning(true);
    const result = await api('workspaceSearch', { sessionId: sid, ...search }, current.signal);
    if (!alive.current || current.signal.aborted || result.code === 'cancelled') return;
    if (!sameSearch(latest.current, search)) return;
    setRunning(false);
    // The answer is kept with the search it answers: while a later one is looked for, it is still shown as what was found for that one.
    onView(view => ({ ...view, selected: 0, answer: result.ok ? { status: 'done', result, search } : { status: 'failed', error: formatError(result), search } }));
  }
  // A pause in typing is the request to search; a cleared field only clears the list.
  function change(event) {
    const value = event.target.value;
    onView(view => ({ ...view, query: value, ...(value.trim() ? {} : { answer: { status: 'idle' } }) }));
    stopWaiting();
    if (!value.trim()) { controller.current?.abort(); setRunning(false); return; }
    searchAfter(PAUSE_MS);
  }
  function choose() { onView(view => ({ ...view, selected: 0 })); stopWaiting(); if (query.trim()) searchAfter(0); }
  // To search again, for the search as it stands: asked for over a failure, or by the app's refresh.
  function refresh() { stopWaiting(); if (latest.current.query.trim()) void run(); }
  const groups = answer.status === 'done' ? groupSearchResults(answer.result.results) : [];
  const steps = searchSteps(groups);
  function open(step) { if (step) props.onOpen({ path: step.path, line: step.line }); }
  function key(event) {
    if (event.key === 'Escape' && query) { event.stopPropagation(); change({ target: { value: '' } }); return; }
    if (event.key === 'Enter') { event.preventDefault(); if (pending.current) { stopWaiting(); void run(); } else if (!running) open(steps[selected]); return; }
    if (!steps.length) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); onView(view => ({ ...view, selected: Math.min(view.selected + 1, steps.length - 1) })); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); onView(view => ({ ...view, selected: Math.max(view.selected - 1, 0) })); }
  }
  const toggle = (value, label) => h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-ws-toggle', 'aria-pressed': kind === value, onClick: () => { onView(view => ({ ...view, kind: value })); choose(); } }, label);
  const summary = () => {
    if (running) return t('search.running');
    if (answer.status !== 'done' || !answer.result.results.length) return '';
    const count = answer.result.results.length, files = groups.length;
    return kind === 'names' ? t('search.summaryNames', { files }) : t('search.summary', { matches: count, files });
  };
  // Each result — a file found by its name, a file found by its content, and each of its matching lines — has the menu of its file
  // (src/client/workspace-path-menu.js): the file is what is downloaded, copied, referenced and asked about, never a line.
  const menu = path => props.contextMenu(path, 'file');
  let row = -1;
  return h('div', { className: 'rssh-ws', 'aria-label': t('search.title'), 'aria-busy': running },
    h('div', { className: 'rssh-ws-bar' },
      // The copied native Input carries its own leading icon and trailing slot: the search mark, and a way to clear.
      // How the search works is said to whoever rests on the field, not on a line of the results.
      h(ui.Input, { value: query, placeholder: t('search.placeholder'), 'aria-label': t('search.title'), title: t('search.rules'), autoComplete: 'off', spellCheck: false,
        icon: h(NativeIcon, { name: 'search', size: 14 }),
        suffix: query ? h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-ws-clear', title: t('search.clear'), 'aria-label': t('search.clear'), onClick: () => change({ target: { value: '' } }) }, h(NativeIcon, { name: 'close', size: 14 })) : null,
        onChange: change, onKeyDown: key }),
      h('div', { className: 'rssh-ws-options' },
        h('div', { role: 'group', 'aria-label': t('search.title') }, toggle('content', t('search.content')), toggle('names', t('search.names'))),
        h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-ws-toggle', 'aria-pressed': caseSensitive, title: t('search.case'), onClick: () => { onView(view => ({ ...view, caseSensitive: !view.caseSensitive })); choose(); } }, 'Aa'),
        h('span', { className: 'rssh-ws-summary', role: 'status' }, summary()))),
    answer.status === 'failed' ? h('div', { className: 'rssh-ws-error', role: 'alert' }, h('span', null, withReason(t('search.failed'), answer.error)), h(ui.Button, { size: 'sm', variant: 'ghost', className: 'rssh-ws-retry', onClick: refresh }, t('search.retry'))) : null,
    answer.status === 'done' && !groups.length ? h('p', { className: 'rssh-ws-note' }, t('search.none')) : null,
    groups.length ? h('div', { ref: results, className: 'rssh-ws-results', role: 'listbox', 'aria-label': t('search.title'),
      onScroll: event => { props.scroll.current = event.currentTarget.scrollTop; } },
      groups.map(group => { const named = group.lines.length === 0; if (named) row++;
        return h('div', { key: group.path },
          // A file found by its name is itself the result, with the matched part of its name in another colour.
          // A file found by its content heads its matching lines: named whole, since nothing in it was matched, and opened at a click.
          named
            ? h(ui.Button, { variant: 'ghost', className: 'rssh-files-row', title: group.path, 'data-selected': row === selected, ...menu(group.path), onClick: () => { onView(view => ({ ...view, selected: row })); open({ path: group.path }); } },
                h(FileGlyph, { name: group.path }), h('span', { className: 'rssh-files-name' }, emphasise(group.path, answer.search)))
            : h(ui.Button, { variant: 'ghost', className: 'rssh-files-row', title: group.path, ...menu(group.path), onClick: () => open({ path: group.path }) },
                h(FileGlyph, { name: group.path }), h('span', { className: 'rssh-files-name' }, group.path), h('span', { className: 'rssh-ws-count' }, group.lines.length)),
          group.lines.map(line => { const at = ++row;
            return h('button', { key: line.line, type: 'button', className: 'rssh-ws-line', role: 'option', 'aria-selected': at === selected, 'data-selected': at === selected, title: line.text, ...menu(group.path),
              onClick: () => { onView(view => ({ ...view, selected: at })); open({ path: group.path, line: line.line }); } },
              h('span', { className: 'rssh-ws-line-number' }, line.line),
              h('span', { className: 'rssh-ws-line-text' }, emphasise(line.text, answer.search)));
          }));
      }),
      // What could not all be shown is said after the results, where the list ends.
      answer.result.truncated ? h('p', { className: 'rssh-ws-note' }, t('search.resultsTruncated', { count: answer.result.results.length })) : null) : null);
}
