// View adaptations of DSH 0.3.0-rc.1's own source, NOT native component imports.
// Read from the installed app (dsh-client-ui-primitives/src/client/, nothing executed):
// ReadBlock.tsx + ReadBlock.module.css, DiffBlock.tsx + DiffBlock.module.css,
// TerminalBlock.tsx + TerminalBlock.module.css, CodeToolbar.tsx + CodeCard.module.css,
// FoldToggle.tsx, head-tail-cap.ts, CommandText.tsx + CommandText.module.css,
// Pill.tsx + Pill.module.css, and markdown/CodeBlock.tsx + CodeBlock.module.css,
// markdown/MarkdownText.module.css, markdown/render.tsx (renderTable). The SHA-256 of
// each file is in docs/NATIVE_UI.md. DOM/CSS are copied/adapted under the plugin's
// class prefix; the app's local custom properties are the plugin's --rssh-native-* ones.
// Not copied: shiki highlighting, the `diff` package, ansi.ts, KaTeX, the Portal
// tooltips and the compact Markdown variant (no seat of the plugin's draws one).
// Keep the plugin safe parser, complete diffLines, terminal stripping, localized
// labels and robust CopyButton. No private highlighting/provider state, raw HTML,
// ANSI colors, native Markdown extensions, copy interception or native services.
// Intentional differences: diff keeps both line-number gutters/new-text copy; the
// terminal's run-state dot is drawn for a running command and for an exit the Agent
// reported (red or green), never for an exit it did not report (the app draws green
// then); the terminal's output does not wrap, as the app's does not.
import {text, splitLines, stripTerminal, inlineTokens, parseMarkdown, diffLines, limitLines} from './ui-pure.js';

const classes = (...values) => values.filter(Boolean).join(' ');
export function textControlLabel(labels, key, fallback, value) {
  const result = labels?.[key];
  return typeof result === 'function' ? result(value) : result == null ? fallback : result;
}

// Native read/diff/terminal previews retain head AND tail; expansion never loses
// a row. Hidden count stays stable while expanded so Collapse remains available.
export function textControlWindow(rows, maxLines, expanded) {
  const max = limitLines(maxLines), hidden = Math.max(0, rows.length - max);
  const head = Math.ceil(max / 2), tail = max - head;
  return {hidden, head: hidden && !expanded ? rows.slice(0, head) : rows,
    tail: hidden && !expanded && tail ? rows.slice(-tail) : []};
}
export function textControlStatus(window, totalLines, labels = {}, status) {
  if (status) return status;
  if (totalLines == null) return undefined;
  const visible = window.head.length + window.tail.length;
  return typeof labels.window === 'function' ? labels.window(visible, totalLines) : visible + ' / ' + totalLines;
}
export function readControlRows(props) {
  return Array.isArray(props.lines) ? props.lines.map((line, index) =>
    typeof line === 'object' && line ? {number: line.number == null ? index + 1 : line.number, text: text(line.text)}
      : {number: index + 1, text: text(line)})
    : splitLines(props.text).map((line, index) => ({number: index + 1, text: line}));
}
// TerminalBlock.tsx statusText, which the step row's badge repeats (terminal-card-model.ts terminalExitLabel): the words for a
// settled command that did not end well — a signal, an exit the Agent reported as settled without a code, or a non-zero code.
// A reported zero, a running command and an exit nothing was reported of have none: nothing is said of what did not arrive.
export function terminalStatusText(props, labels = props.labels) {
  if (props.running) return undefined;
  if (props.signal) return textControlLabel(labels, 'signal', 'Signal: ' + props.signal, props.signal);
  if (props.exitCode === null) return textControlLabel(labels, 'noExitCode', 'No exit code');
  if (props.exitCode != null && props.exitCode !== 0) return textControlLabel(labels, 'exitCode', 'Exit code: ' + props.exitCode, props.exitCode);
  return undefined;
}
// TerminalBlock.tsx runState: the dot at the head of the first command line — the app's turning loader while the command runs,
// red for a signal or a non-zero exit, green for a reported zero. The app draws green as well for a settled command whose exit
// never reached it; the plugin draws nothing then, an exit the Agent did not report being neither a success nor a failure.
export function terminalRunState(props) {
  if (props.running) return 'ongoing';
  if (terminalStatusText(props) !== undefined) return 'error';
  return props.exitCode === 0 ? 'done' : undefined;
}
export function terminalControlState(props) {
  const status = terminalStatusText(props);
  return {output: stripTerminal(props.output), command: stripTerminal(props.command), status,
    // terminal-card-model.ts terminalFailed: a settled command whose status has words is the one that failed.
    failed: status !== undefined};
}
// TerminalBlock.tsx promptLabel: the working directory's last segment, trailing separators ignored, `~` when the caller knows
// the directory to be the home one; a path with no segment to show is shown as it is.
export function terminalPromptLabel(cwd, home) {
  const value = String(cwd), trimmed = value.replace(/[/\\]+$/, '');
  if (home !== undefined && trimmed === String(home).replace(/[/\\]+$/, '')) return '~';
  const segment = trimmed.split(/[/\\]/).pop();
  return segment === undefined || segment === '' ? value : segment;
}

// The gutter the card keeps when it draws no run-state dot: the inset the app's one seat without the dot gives its terminal
// (JobActivityViews.module.css, `--dsl-terminal-gutter: 12px`), where the dot's 30px column would otherwise stay empty.
const RECLAIMED_TERMINAL_GUTTER = '12px';

export function createNativeTextControls(React, {Button, Icon, CopyButton, StateDot}) {
  const h = React.createElement;
  function Expansion({window, expanded, setExpanded, labels, className, id}) {
    if (!window.hidden) return null;
    const caption = expanded ? textControlLabel(labels, 'collapse', 'Collapse')
      : textControlLabel(labels, 'expand', 'Show ' + window.hidden + ' more lines', window.hidden);
    return h('button', {type: 'button', className, 'aria-expanded': expanded, 'aria-controls': id,
      'aria-label': textControlLabel(labels, expanded ? 'collapseAria' : 'expandAria', text(caption), window.hidden),
      onClick: () => setExpanded(value => !value)}, caption);
  }
  // Rp toolbar structure, with the plugin copy lifecycle instead of private Mp.
  function Header({lang, title, status, labels, copyText, wrapped, onWrap, id}) {
    const wrapLabel = textControlLabel(labels, wrapped ? 'unwrapLabel' : 'wrapLabel', wrapped ? 'Unwrap' : 'Wrap');
    return h('div', {className: 'rssh-native-text-header', 'data-code-block-banner': true},
      h('div', {className: 'rssh-native-text-heading'},
        h('span', {className: 'rssh-native-text-language'}, lang || textControlLabel(labels, 'codeLabel', 'Code')),
        title != null ? h('span', {className: 'rssh-native-text-title', title}, title) : null),
      h('div', {className: 'rssh-native-text-actions'},
        status ? h('span', {className: 'rssh-native-text-status', role: 'status'}, status) : null,
        onWrap ? h('button', {type: 'button', className: 'rssh-native-text-action', title: wrapLabel,
          'aria-label': wrapLabel, 'aria-pressed': wrapped, 'aria-controls': id, onClick: onWrap},
          h(Icon, {name: wrapped ? 'wrap' : 'nowrap', size: 14})) : null,
        h(CopyButton, {text: copyText, labels, iconOnly: true, className: 'rssh-native-text-action'})));
  }
  function TextBlock(props) {
    const [expanded, setExpanded] = React.useState(false);
    const [wrapped, setWrapped] = React.useState(!!props.wrap);
    const id = React.useId(), rows = props.rows || [], labels = props.labels || {};
    const window = textControlWindow(rows, props.maxLines, expanded);
    const read = !!props.numbers, diff = !!props.diff;
    const copyText = props.copyText == null ? rows.map(row => row.text).join('\n') : props.copyText;
    const status = textControlStatus(window, props.totalLines, labels, props.status);
    const gutter = `${rows.reduce((max, row) => Math.max(max, String(row.number ?? '').length, String(row.oldNumber ?? '').length), 3)}ch`;
    // Where a way is given to go to a line of the file as it is now, the number of that line is the way: a control named for
    // the line it goes to. A line that only the text before had has no number in the file now, so it is none.
    const goLabel = number => textControlLabel(labels, 'openLine', 'Open line ' + number, number);
    function rowView(row, index) {
      if (!read) return text(row.text);
      const go = diff && props.onLine && row.number != null;
      return h('div', {key: index, className: classes('rssh-native-read-line', diff && 'rssh-native-diff-line',
        diff && 'rssh-native-diff-' + (row.kind === 'remove' ? 'del' : row.kind || 'context')), 'data-kind': row.kind},
        diff ? h('span', {className: 'rssh-native-read-gutter', 'aria-hidden': true}, row.oldNumber ?? '') : null,
        go ? h('button', {type: 'button', className: 'rssh-native-read-gutter rssh-native-diff-goto', title: goLabel(row.number),
          'aria-label': goLabel(row.number), onClick: () => props.onLine(row.number)}, row.number)
          : h('span', {className: 'rssh-native-read-gutter', 'aria-hidden': true}, row.number ?? ''),
        h('span', {className: 'rssh-native-read-content', style: diff ? {color: 'inherit'} : undefined}, text(row.text)));
    }
    const expand = h(Expansion, {window, expanded, setExpanded, labels, id,
      className: diff ? 'rssh-native-diff-expand' : 'rssh-native-read-expand'});
    const header = h(Header, {lang: props.lang, title: props.label, status, labels, copyText, wrapped, id,
      onWrap: props.allowWrap === false ? undefined : () => setWrapped(value => !value)});
    // Numbered data uses GB's card/body/line/gutter/content; ordinary code uses
    // Zb's banner/content/pre/code. Only the parser/highlighter pipeline differs.
    return h('section', {className: classes(read ? 'rssh-native-text-card rssh-native-read-block' : 'rssh-native-code-block rssh-native-code-card',
      diff && 'rssh-native-diff-block', props.className), 'aria-label': text(props.label) || textControlLabel(labels, 'codeLabel', 'Code'),
      'data-read': read && !diff ? '' : undefined, 'data-diff': diff ? '' : undefined,
      'data-code-wrap': wrapped, style: {'--rssh-native-read-gutter': read ? gutter : '0ch'}},
      read ? header : h('div', {className: 'rssh-native-code-banner-wrap'}, header), props.before,
      read ? h('div', {id, tabIndex: 0, className: diff ? 'rssh-native-diff-body' : 'rssh-native-text-body'},
        window.head.map(rowView), expand, window.tail.map((row, index) => rowView(row, window.head.length + window.hidden + index)))
        : h('div', {id, className: 'rssh-native-code-content', 'data-code-block-content': true},
          h('pre', {className: 'rssh-native-code-plain', tabIndex: 0}, h('code', null, window.head.map(row => text(row.text)).join('\n'))),
          expand,
          window.tail.length ? h('pre', {className: 'rssh-native-code-plain', tabIndex: 0}, h('code', null, window.tail.map(row => text(row.text)).join('\n'))) : null),
      props.after);
  }
  function ReadBlock(props) {
    const rows = readControlRows(props);
    return h(TextBlock, {...props, rows, numbers: true,
      copyText: props.copyText == null && !Array.isArray(props.lines) && typeof props.text === 'string' ? props.text : props.copyText,
      totalLines: props.totalLines == null ? rows.length : props.totalLines});
  }
  function DiffBlock(props) {
    return h(React.Fragment, null, (Array.isArray(props.diffs) ? props.diffs : []).map((diff, index) => {
      const rows = diffLines(diff.oldText, diff.newText);
      const added = rows.filter(row => row.kind === 'add').length, removed = rows.filter(row => row.kind === 'remove').length;
      return h(TextBlock, {key: text(diff.path) + ':' + index, className: props.className,
        label: diff.path || textControlLabel(props.labels, 'codeLabel', 'Code'), labels: props.labels, onLine: props.onLine,
        maxLines: props.maxLines, rows, numbers: true, diff: true, copyText: text(diff.newText), status: '+' + added + ' / −' + removed});
    }));
  }
  // CommandText.tsx: a command line is a scrollport that becomes a tab stop, named for its line, only while it overflows.
  function CommandText({text, label, className}) {
    const ref = React.useRef(null), [overflow, setOverflow] = React.useState(false);
    React.useLayoutEffect(() => {
      const element = ref.current;
      if (element === null) return undefined;
      const measure = () => setOverflow(element.scrollWidth > element.clientWidth);
      measure();
      const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
      observer?.observe(element);
      const fonts = 'fonts' in element.ownerDocument ? element.ownerDocument.fonts : undefined;
      fonts?.addEventListener('loadingdone', measure);
      return () => { observer?.disconnect(); fonts?.removeEventListener('loadingdone', measure); };
    }, [text]);
    return h('span', {ref, className, 'data-command-text': '', tabIndex: overflow ? 0 : undefined,
      role: overflow ? 'group' : undefined, 'aria-label': overflow ? label : undefined}, text);
  }
  function TerminalBlock(props) {
    const [expanded, setExpanded] = React.useState(false), id = React.useId();
    const {output, command, status} = terminalControlState(props), labels = props.labels || {};
    const run = terminalRunState(props);
    // The dot is aria-hidden; these are its words for assistive technology, as the app's runStateLabel is.
    const stateWords = {ongoing: labels.running, error: labels.failed, done: labels.done};
    const rows = splitLines(output), window = textControlWindow(rows, props.maxLines, expanded);
    const commands = splitLines(command);
    function outputRows(values, start = 0) { return values.map((line, index) => h('div', {key: start + index, className: 'rssh-native-terminal-line'}, line)); }
    // The status is the app's pill (Pill.module.css) capped to the prompt line (TerminalBlock.module.css .status), drawn for a
    // failure only, as the app draws it; a reported zero is the green dot's to say. One dot for the card, on the first command
    // line (TerminalBlock.tsx: the exit status is the whole call's). The prompt names the directory the call was reported to run
    // in, by its last segment; a later line keeps a bare `$`. The output is the app's `pre` — aligned as the command printed it
    // and scrolling sideways, not wrapping (TerminalBlock.module.css .line); the copy control is the app's word alone.
    return h('section', {className: classes('rssh-native-terminal-block', props.className), 'data-terminal': '',
      'data-running': props.running ? '' : undefined, 'data-body': '', 'aria-label': props.label || textControlLabel(labels, 'commandLine', 'Terminal', 1),
      // TerminalBlock.tsx `runStateDot`: a card that draws no dot gives its gutter back.
      style: run ? undefined : {'--rssh-native-terminal-gutter': RECLAIMED_TERMINAL_GUTTER}},
      h('div', {className: 'rssh-native-terminal-header', 'data-terminal-banner': ''},
        run ? h('span', {className: 'rssh-native-terminal-run-state-label'}, stateWords[run]) : null,
        h('div', {className: 'rssh-native-terminal-prompt'},
          (commands.length ? commands : ['']).map((line, index) => h('div', {key: index, className: 'rssh-native-terminal-prompt-line'},
            index === 0 && run ? h(StateDot, {state: run, className: 'rssh-native-terminal-run-state'}) : null,
            h('span', {className: 'rssh-native-terminal-cwd', 'data-terminal-prompt': ''}, index === 0 && props.cwd ? terminalPromptLabel(props.cwd, props.home) : '$'),
            h(CommandText, {text: line, className: 'rssh-native-terminal-command rssh-native-command-text',
              label: textControlLabel(labels, 'commandLine', 'Command line ' + (index + 1), index + 1)})))),
        status ? h('span', {className: 'rssh-native-terminal-pill rssh-native-terminal-status', role: 'status'}, status) : null,
        h(CopyButton, {text: output, labels, plain: true, className: 'rssh-native-terminal-copy'})),
      rows.length ? h('div', {id, tabIndex: 0, className: 'rssh-native-terminal-output', 'data-terminal-output': ''},
        outputRows(window.head), h(Expansion, {window, expanded, setExpanded, labels, id, className: 'rssh-native-terminal-expand'}),
        outputRows(window.tail, window.head.length + window.hidden))
        : h('div', {className: 'rssh-native-terminal-empty'}, textControlLabel(labels, 'noOutput', 'No output')));
  }
  // `renderCode`, where one is given, draws a span of code in back ticks that is a way to something — a path the conversation
  // reported (src/client/path-mentions.js) — and returns nothing for any other.
  function renderInline(tokens, renderImage, renderCode) {
    return tokens.map((token, index) => {
      if (token.type === 'text') return token.text;
      if (token.type === 'code') {
        const opened = typeof renderCode === 'function' ? renderCode(token, index) : undefined;
        return opened === undefined ? h('code', {key: index}, token.text) : opened;
      }
      // Images are never navigation targets, even when no scoped renderer is supplied.
      if (token.image) return typeof renderImage === 'function' ? renderImage(token, index)
        : h('span', {key: index, className: 'rssh-markdown-image-unavailable'}, renderInline(token.children, renderImage, renderCode));
      // The text of a link is not offered to renderCode: a way drawn in it would be a control inside the link's own.
      if (token.type === 'link') return h('a', {key: index, href: token.href, title: token.title,
        target: /^https?:/i.test(token.href) ? '_blank' : undefined,
        rel: /^https?:/i.test(token.href) ? 'noopener noreferrer' : undefined}, renderInline(token.children, renderImage));
      return h(token.type, {key: index}, renderInline(token.children, renderImage, renderCode));
    });
  }
  // `inQuote`: the blocks are inside a blockquote, where render.tsx lays every table out as one that fills the quote.
  function renderBlocks(blocks, labels, renderImage, renderCode, inQuote = false) {
    return blocks.map((block, index) => {
      if (block.type === 'paragraph') return h('p', {key: index}, renderInline(inlineTokens(block.text), renderImage, renderCode));
      if (block.type === 'heading') return h('h' + block.level, {key: index}, renderInline(inlineTokens(block.text), renderImage, renderCode));
      if (block.type === 'hr') return h('hr', {key: index});
      if (block.type === 'quote') return h('blockquote', {key: index}, renderBlocks(block.children, labels, renderImage, renderCode, true));
      if (block.type === 'code') {
        const codeLabels = labels?.code || {}, toolbar = codeLabels.toolbarLabels || {};
        return h(TextBlock, {key: index, lang: block.language, copyText: block.text,
          rows: splitLines(block.text).map(line => ({text: line})), maxLines: Number.MAX_SAFE_INTEGER,
          labels: {...toolbar, copy: codeLabels.copyLabel, copied: codeLabels.copiedLabel, copyFailed: codeLabels.copyFailedLabel}});
      }
      if (block.type === 'list') return h(block.ordered ? 'ol' : 'ul', {key: index, start: block.ordered ? block.start : undefined, 'data-loose': !!block.loose},
        block.items.map((item, n) => h('li', {key: n}, item.checked == null ? null
          : h('input', {type: 'checkbox', checked: item.checked, disabled: true, 'aria-label': item.children[0]?.text || undefined}), renderBlocks(item.children, labels, renderImage, renderCode))));
      if (block.type === 'table') {
        // render.tsx renderTable: a table of four columns or more keeps its own width and scrolls, a tab stop so that its bar can be reached
        // from the keyboard (MarkdownText.module.css .tableScroll); a narrower one, and any table inside a blockquote, fills the column
        // instead (.tableFill) and never scrolls, so it is no stop.
        const wide = block.headers.length >= 4 && !inQuote;
        return h('div', {key: index, className: classes('rssh-native-markdown-table-scroll', wide ? 'rssh-native-markdown-table-wide' : 'rssh-native-markdown-table-fill'),
          tabIndex: wide ? 0 : undefined}, h('table', null,
          h('thead', null, h('tr', null, block.headers.map((cell, n) => h('th', {key: n, scope: 'col', style: {textAlign: block.align[n] || 'left'}}, renderInline(inlineTokens(cell), renderImage, renderCode))))),
          h('tbody', null, block.rows.map((row, n) => h('tr', {key: n}, block.headers.map((_, column) => h('td', {key: column, style: {textAlign: block.align[column] || 'left'}}, renderInline(inlineTokens(row[column] || ''), renderImage, renderCode))))))));
      }
      return null;
    });
  }
  function MarkdownText(props) {
    const blocks = React.useMemo(() => parseMarkdown(props.text), [props.text]);
    return h('div', {className: classes('rssh-native-markdown', props.className), style: props.style}, renderBlocks(blocks, props.labels, props.renderImage, props.renderCode));
  }
  return {TextBlock, ReadBlock, DiffBlock, TerminalBlock, MarkdownText};
}
