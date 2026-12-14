import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parse} from 'acorn';
import {createNativeTextControls, textControlLabel, textControlWindow, textControlStatus, readControlRows, terminalControlState} from '../src/client/native-text-controls.js';
import {diffLines, parseMarkdown, inlineTokens} from '../src/client/ui-pure.js';

const source = await readFile(new URL('../src/client/native-text-controls.js', import.meta.url), 'utf8');
const css = await readFile(new URL('../src/client/native-text-controls.css', import.meta.url), 'utf8');
const ast = parse(source, {ecmaVersion: 'latest', sourceType: 'module'});
function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (node.type) visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach(child => walk(child, visit));
    else if (value && typeof value === 'object') walk(value, visit);
  }
}

test('native text factory imports only safe transforms, with explicit adaptation provenance', () => {
  assert.deepEqual(ast.body.filter(node => node.type === 'ImportDeclaration').map(node => node.source.value), ['./ui-pure.js']);
  let members;
  walk(ast, node => {
    if (node.type === 'ReturnStatement' && node.argument?.type === 'ObjectExpression' &&
      node.argument.properties.some(property => property.key?.name === 'TextBlock')) {
      members = node.argument.properties.map(property => property.key.name);
    }
  });
  assert.deepEqual(members, ['TextBlock', 'ReadBlock', 'DiffBlock', 'TerminalBlock', 'MarkdownText']);
  assert.doesNotMatch(source, /dangerouslySetInnerHTML|innerHTML|document\.|querySelector|ReactDOM|require\(/);
  // Read from DSH 0.3.0-rc.1's own source (dsh-client-ui-primitives/src/client/), no longer from the 0.2.2-rc.5 bundle.
  for (const symbol of ['ReadBlock.tsx', 'DiffBlock.tsx', 'TerminalBlock.tsx', 'CodeToolbar.tsx', 'CodeCard.module.css', 'FoldToggle.tsx', 'head-tail-cap.ts', 'CommandText.tsx', 'Pill.module.css', 'markdown/MarkdownText.module.css', 'render.tsx (renderTable)']) assert.ok(source.includes(symbol), symbol);
  assert.doesNotMatch(source, /index-Ciz7DZxv|0\.2\.2-rc\.5/);
});

test('head/tail preview is complete on expansion and never duplicates rows', () => {
  for (let length = 0; length < 70; length++) {
    for (let limit = 1; limit < 25; limit++) {
      const rows = Array.from({length}, (_, number) => ({number}));
      const collapsed = textControlWindow(rows, limit, false), expanded = textControlWindow(rows, limit, true);
      assert.equal(collapsed.hidden, Math.max(0, length - limit));
      assert.equal(collapsed.head.length + collapsed.tail.length, Math.min(length, limit));
      assert.equal(new Set([...collapsed.head, ...collapsed.tail]).size, Math.min(length, limit));
      assert.deepEqual(expanded.head, rows);
      assert.deepEqual(expanded.tail, []);
      assert.equal(expanded.hidden, collapsed.hidden);
      if (collapsed.tail.length) assert.equal(collapsed.tail.at(-1), rows.at(-1));
    }
  }
  assert.equal(textControlWindow(Array(25).fill('x'), NaN, false).hidden, 5);
});

test('window status counts visible head plus tail, then all rows after expansion', () => {
  const rows = Array.from({length: 100}, (_, number) => ({number}));
  const collapsed = textControlWindow(rows, 20, false), expanded = textControlWindow(rows, 20, true);
  const labels = {window: (shown, total) => `${shown} shown of ${total}`};
  assert.equal(textControlStatus(collapsed, 100, labels), '20 shown of 100');
  assert.equal(textControlStatus(expanded, 100, labels), '100 shown of 100');
  assert.equal(textControlStatus(collapsed, 500), '20 / 500');
  assert.equal(textControlStatus(expanded, 500), '100 / 500');
  assert.equal(textControlStatus(collapsed, 100, labels, '+1 / −1'), '+1 / −1');
  assert.equal(textControlStatus(collapsed, undefined), undefined);
  assert.equal(textControlStatus(textControlWindow([], 20, false), 0), '0 / 0');
  assert.match(source, /textControlStatus\(window, props\.totalLines, labels, props\.status\)/);
});

test('read rows retain explicit line numbers, whitespace, blanks and safe text coercion', () => {
  assert.deepEqual(readControlRows({lines: [{number: 40, text: '  x'}, {number: 41, text: ''}, 'last']}),
    [{number: 40, text: '  x'}, {number: 41, text: ''}, {number: 3, text: 'last'}]);
  assert.deepEqual(readControlRows({text: 'a\r\n\r\nb\n'}),
    [{number: 1, text: 'a'}, {number: 2, text: ''}, {number: 3, text: 'b'}, {number: 4, text: ''}]);
  assert.deepEqual(readControlRows({text: ''}), []);
  assert.match(source, /copyText: props\.copyText == null[\s\S]*\? props\.text : props\.copyText/);
});

test('terminal never infers successful exit from missing state or output text', () => {
  const labels = {noExitCode: 'Unknown exit', exitCode: value => `Exit ${value}`, running: 'Running', signal: value => `Signal ${value}`};
  assert.deepEqual(terminalControlState({output: '\u001b[31mexit code 0\u001b[0m', command: '\u001b[1mls\u001b[0m', labels}),
    {output: 'exit code 0', command: 'ls', status: 'Unknown exit', failed: false});
  assert.equal(terminalControlState({exitCode: null, labels}).status, 'Unknown exit');
  assert.equal(terminalControlState({exitCode: 0, labels}).status, 'Exit 0');
  assert.equal(terminalControlState({exitCode: 7, labels}).failed, true);
  assert.equal(terminalControlState({signal: 'SIGTERM', labels}).status, 'Signal SIGTERM');
  assert.equal(terminalControlState({running: true, exitCode: 7, labels}).status, 'Running');
  assert.equal(terminalControlState({running: true, exitCode: 7, labels}).failed, false);
});

test('native diff view preserves full old/new alignment and copies complete new text', () => {
  const rows = diffLines('same\nold\nlast', 'same\nnew\nlast');
  assert.deepEqual(rows.map(row => row.kind), ['context', 'remove', 'add', 'context']);
  assert.equal(rows[1].oldNumber, 2);
  assert.equal(rows[2].number, 2);
  assert.match(source, /diffLines\(diff\.oldText, diff\.newText\)/);
  assert.match(source, /copyText: text\(diff\.newText\)/);
  assert.match(source, /row\.oldNumber \?\? ''/);
  assert.match(source, /row\.number \?\? ''/);
});

test('Markdown remains driven by the safe parser with native element layout', () => {
  const blocks = parseMarkdown('# title\n\n<script>bad()</script>\n\n```js\nconst a = 1;\n```');
  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks.find(block => block.type === 'code').text, 'const a = 1;');
  assert.equal(inlineTokens('[x](javascript:alert(1))').some(token => token.type === 'link'), false);
  assert.match(source, /parseMarkdown\(props\.text\)/);
  assert.match(source, /rel: .*'noopener noreferrer'/);
  // render.tsx renderTable: four columns or more, outside a blockquote, is the wide table that scrolls and is a tab stop; any other fills the column and is no stop.
  assert.match(source, /const wide = block\.headers\.length >= 4 && !inQuote/);
  assert.match(source, /wide \? 'rssh-native-markdown-table-wide' : 'rssh-native-markdown-table-fill'/);
  assert.match(source, /tabIndex: wide \? 0 : undefined/);
  assert.match(source, /renderBlocks\(block\.children, labels, renderImage, renderCode, true\)/);
  assert.match(source, /type: 'checkbox', checked: item\.checked, disabled: true/);
});

test('a table fills the column unless it is wide, and a wide one keeps its bar hidden until it is hovered or focused', () => {
  // MarkdownText.module.css .tableFill table, and the .md-table-wide rules under the plugin's own class.
  assert.match(css, /\.rssh-native-markdown-table-fill table \{\s*width: 100%;\s*max-width: none;/);
  assert.match(css, /\.rssh-native-markdown-table-scroll\.rssh-native-markdown-table-wide:focus-visible \{\s*overflow-x: scroll;/);
  assert.match(css, /@media \(hover: hover\) \{\s*\.rssh-native-markdown-table-scroll\.rssh-native-markdown-table-wide:not\(:hover, :focus-visible\) \{\s*overflow-x: hidden;\s*padding-bottom: var\(--dsh-scrollbar-width, 5px\);/);
  assert.match(css, /\.rssh-native-markdown-table-scroll\.rssh-native-markdown-table-wide:hover \{\s*overflow-x: scroll;/);
});

test('the terminal\u2019s status is the app\u2019s pill, red for a failure', () => {
  // Pill.module.css .pill with TerminalBlock.module.css .status over it.
  const pill = css.slice(css.indexOf('.rssh-native-terminal-pill {'), css.indexOf('.rssh-native-terminal-copy {'));
  for (const rule of ['display: inline-flex;', 'align-items: center;', 'gap: 4px;', 'height: var(--rssh-native-terminal-line-height);', 'padding: 0 8px;', 'border: none;',
    'border-radius: 999px;', 'corner-shape: round;', 'font-size: 12px;', 'line-height: 18px;', 'white-space: nowrap;', 'color: var(--dsw-alias-label-secondary);',
    'background: var(--dsw-alias-bg-layer-2);', 'position: sticky;', 'top: 0;', 'flex: none;']) assert.ok(pill.includes(rule), rule);
  assert.match(css, /\.rssh-native-terminal-status \{\s*color: var\(--dsw-alias-state-error-primary\);/);
  assert.match(source, /className: classes\('rssh-native-terminal-pill', failed && 'rssh-native-terminal-status'\), role: 'status'/);
  assert.match(source, /'data-terminal-banner': ''/); assert.match(source, /'data-terminal-prompt': ''/); assert.match(source, /'data-terminal-output': ''/);
  assert.match(source, /'data-command-text': ''/);
});

test('localization functions, copy feedback labels and disclosure ARIA stay intact', () => {
  assert.equal(textControlLabel({expand: count => `${count} more`}, 'expand', '', 8), '8 more');
  assert.equal(textControlLabel({}, 'copy', 'Copy'), 'Copy');
  assert.equal(textControlLabel({copy: ''}, 'copy', 'Copy'), '');
  assert.match(source, /'aria-expanded': expanded, 'aria-controls': id/);
  assert.match(source, /copyFailed: codeLabels\.copyFailedLabel/);
  assert.match(source, /h\(CopyButton, \{text: copyText, labels/);
  assert.match(source, /h\(CopyButton, \{text: output, labels/);
});

test('native typography/card/terminal CSS is copied, scoped and uses no hashed selectors', () => {
  assert.doesNotMatch(css, /\._[a-zA-Z]+_[a-z0-9]+_\d+|--dsl-|#[0-9a-f]{3,8}\b|rgba?\(/i);
  for (const token of css.matchAll(/var\((--[\w-]+)/g)) {
    // --dsh-scrollbar-width is the theme's own (scrollbar.css), as the app's wide-table rule reads it; the rest are the aliases, the plugin's locals and the Host font axes.
    assert.match(token[1], /^(?:--dsw-|--rssh-native-|--ds-font-family-code$|--ds-transition-duration$|--ds-ease-in-out$|--dsh-scrollbar-width$|--dsh-(?:content-font-(?:size(?:-secondary)?|delta)|code-font-(?:size|delta)|font-family-code(?:-default)?)$)/);
  }
  assert.match(css, /font: var\(--dsw-font-markdown-base\)/);
  assert.match(css, /font: var\(--dsw-font-markdown-h1\)/);
  assert.match(css, /padding: 10px 18px 8px 22px/);
  assert.match(css, /padding: 6px 22px 20px/);
  assert.match(css, /--rssh-native-terminal-gutter: 30px/);
  assert.match(css, /background: var\(--dsw-alias-code-diff-added\)/);
  assert.match(css, /\.rssh-native-read-block\[data-code-wrap=true\]/);
});

test('named text and terminal blocks remain semantic sections', () => {
  const roots = [];
  walk(ast, node => {
    if (node.type !== 'CallExpression' || node.callee.name !== 'h') return;
    const props = node.arguments[1];
    if (props?.type !== 'ObjectExpression') return;
    const property = name => props.properties.find(value => (value.key?.name || value.key?.value) === name);
    if (property('data-read') || property('data-terminal')) roots.push(node);
  });
  assert.equal(roots.length, 2);
  for (const root of roots) {
    assert.equal(root.arguments[0].value, 'section');
    assert.ok(root.arguments[1].properties.some(value => value.key?.value === 'aria-label'));
  }
});

test('native baseline keeps independent Host body and code font preferences', () => {
  assert.match(css, /font: var\(--dsw-font-markdown-base\)/);
  assert.match(css, /font: var\(--dsw-font-markdown-code-block\)/);
  assert.match(css, /font-size: var\(--dsh-content-font-size, 14px\)/);
  assert.match(css, /line-height: calc\(24px \+ var\(--dsh-content-font-delta, 0px\)\)/);
  assert.match(css, /font-size: var\(--dsh-code-font-size, 11px\)/);
  assert.match(css, /line-height: calc\(19px \+ var\(--dsh-code-font-delta, 0px\)\)/);
  assert.match(css, /--rssh-native-terminal-font: var\(--dsh-code-font-size, 11px\)/);
  assert.match(css, /--dsh-font-family-code-default, monospace/);
  const capped = [...css.matchAll(/([^{}]+)\{([^{}]*max-height:[^{}]*)\}/g)].filter(match => /max-height:\s*\d+(?:px|vh|rem)/.test(match[2]));
  assert.equal(capped.length, 1);
  assert.match(capped[0][1], /rssh-native-terminal-header/);
  assert.match(css, /\.rssh-native-terminal-output\s*\{\s*max-height: none;/);
});

test('diff keeps native plus/minus markers as well as semantic colors', () => {
  assert.match(css, /\.rssh-native-diff-add:before\s*\{\s*content: "\+ "/);
  assert.match(css, /\.rssh-native-diff-del:before\s*\{\s*content: "- "/);
  assert.match(css, /\.rssh-native-diff-add\s*\{\s*color: var\(--dsw-alias-state-success-primary\)/);
  assert.match(css, /\.rssh-native-diff-del\s*\{\s*color: var\(--dsw-alias-state-error-primary\)/);
  assert.match(source, /style: diff \? \{color: 'inherit'\}/);
});

test('where a way to go to a line is given, the number of each line of a diff that the file has now is that way; a line only the text before had is not, and nothing else changes', () => {
  // Drawn with just enough of React to hold the tree: what is looked at is what the block puts on the page for each row.
  // A component is drawn at once, as React draws it, down to the elements it is made of.
  const React = { Fragment: 'Fragment', createElement: (type, props, ...children) => { const drawn = { ...(props || {}), children: children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false) }; return typeof type === 'function' ? type(drawn) : { type, props: drawn }; },
    useState: initial => [initial, () => {}], useId: () => 'block' };
  const { DiffBlock, ReadBlock } = createNativeTextControls(React, { Button: 'Button', Icon: 'Icon', CopyButton: 'CopyButton' });
  const flat = node => typeof node !== 'object' || !node ? [] : [node, ...(node.props.children || []).flatMap(flat)];
  const rows = block => flat(block).filter(node => typeof node.type === 'string' && node.props.className?.split(' ').includes('rssh-native-diff-line'));
  const numbers = line => line.props.children.filter(node => node.props.className?.split(' ').includes('rssh-native-read-gutter'));
  const diffs = [{ path: 'a.js', oldText: 'same\nold\nlast', newText: 'same\nnew\nmore\nlast' }];
  // Without the way, every number is only a number.
  const plain = rows(DiffBlock({ diffs }));
  assert.deepEqual(plain.map(line => [line.props['data-kind'], numbers(line).map(node => node.type)]), [['context', ['span', 'span']], ['remove', ['span', 'span']], ['add', ['span', 'span']], ['add', ['span', 'span']], ['context', ['span', 'span']]]);
  assert.equal(flat(DiffBlock({ diffs })).some(node => node.type === 'button' && node.props.className?.includes('rssh-native-diff-goto')), false);
  // With it: the number the file has now takes the person to that line; the number the text before had stays as it was.
  const opened = [];
  const gone = rows(DiffBlock({ diffs, onLine: line => opened.push(line), labels: { openLine: line => 'Go to ' + line } }));
  const [beforeNumber, afterNumber] = numbers(gone[2]);
  assert.deepEqual([gone[2].props['data-kind'], beforeNumber.type, beforeNumber.props['aria-hidden'], afterNumber.type, afterNumber.props['aria-label'], afterNumber.props.title, afterNumber.props.children], ['add', 'span', true, 'button', 'Go to 2', 'Go to 2', [2]], 'a line added: its number in the file as it is now is the way to that line, named for it');
  const [removedBefore, removedAfter] = numbers(gone[1]);
  assert.deepEqual([gone[1].props['data-kind'], removedBefore.type, removedBefore.props.children, removedAfter.type, removedAfter.props['aria-hidden'], removedAfter.props.children], ['remove', 'span', [2], 'span', true, ['']], 'a line removed: the number it had in the text before is shown, and it is no way anywhere');
  const kinds = gone.map(line => numbers(line).map(node => node.type));
  assert.deepEqual(kinds, [['span', 'button'], ['span', 'span'], ['span', 'button'], ['span', 'button'], ['span', 'button']], 'every other line has the way, on the side of the file as it is now');
  for (const line of gone) for (const node of numbers(line)) if (node.type === 'button') { assert.equal(node.props.type, 'button'); assert.equal(node.props['aria-hidden'], undefined); node.props.onClick(); }
  assert.deepEqual(opened, [1, 2, 3, 4], 'each goes to the line it names, and to no other');
  // Where no label is given, the words are the block's own.
  assert.equal(numbers(rows(DiffBlock({ diffs, onLine: () => {} }))[2])[1].props['aria-label'], 'Open line 2');
  // A text that is not a diff has no such way, whatever it is handed.
  const read = flat(ReadBlock({ text: 'one\ntwo', onLine: () => {} })).filter(node => node.type === 'button' && node.props.className?.includes('rssh-native-diff-goto'));
  assert.deepEqual(read, []);
  assert.match(css, /button\.rssh-native-read-gutter\.rssh-native-diff-goto \{/, 'and the control is drawn as the number it is');
});

// ---- A span of code that is a way to something ----
// What a reply holds in back ticks is code; where the conversation reported exactly that path, the text is still code and a way to
// the file (src/client/path-mentions.js). The renderer of markdown is given a way to draw such a span, and uses it only where it
// draws something.
test('a span of code in back ticks is drawn by the renderCode given for it where it draws something, and as code where it draws nothing or none is given; the way reaches code in a paragraph, a list item and a table cell, and is not offered the code inside a link', () => {
  // Drawn with just enough of React to hold the tree, as the blocks above are.
  const React = { Fragment: 'Fragment', createElement: (type, props, ...children) => { const drawn = { ...(props || {}), children: children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false) }; return typeof type === 'function' ? type(drawn) : { type, props: drawn }; },
    useState: initial => [initial, () => {}], useId: () => 'text', useMemo: make => make() };
  const h = React.createElement;
  const { MarkdownText } = createNativeTextControls(React, { Button: 'Button', Icon: 'Icon', CopyButton: 'CopyButton' });
  const seen = [];
  const renderCode = (token, index) => { seen.push([token.type, token.text, index]); return token.text.startsWith('/') ? h('mark', { key: index }, token.text) : undefined; };
  const flat = node => typeof node !== 'object' || !node ? [] : [node, ...(node.props?.children || []).flatMap(flat)];
  const drawn = tree => flat(tree).filter(node => node.type === 'code' || node.type === 'mark').map(node => [node.type, node.props.children[0]]);
  const text = 'See `/work/app/a.js` and `b.js`.\n\n- item `c.js`\n\n| head |\n|---|\n| `d.js` |\n';
  assert.deepEqual(drawn(MarkdownText({ text, renderCode })), [['mark', '/work/app/a.js'], ['code', 'b.js'], ['code', 'c.js'], ['code', 'd.js']]);
  assert.deepEqual(seen.map(([type, path]) => [type, path]), [['code', '/work/app/a.js'], ['code', 'b.js'], ['code', 'c.js'], ['code', 'd.js']], 'each span of code is offered to the way, with its place');
  assert.deepEqual(drawn(MarkdownText({ text })), [['code', '/work/app/a.js'], ['code', 'b.js'], ['code', 'c.js'], ['code', 'd.js']], 'with no way given, every span is code, as it was');
  // A link whose own text is code is a link still.
  seen.length = 0;
  const link = flat(MarkdownText({ text: '[`/work/app/a.js`](https://example.test)', renderCode })).filter(node => node.type === 'a');
  assert.deepEqual([link.length, link[0].props.href, flat(link[0]).filter(node => node.type === 'code').map(node => node.props.children[0]), seen.map(([type, path]) => path)],
    [1, 'https://example.test', ['/work/app/a.js'], []], 'the link is drawn as the app draws links, and the code in it stays code: a way drawn there would be a control inside the link');
});
test('a reported path in the text of a reply is drawn as the app draws a file mention: link-blue, no underline at rest, a dotted one under the pointer and when focused, a ring from the keyboard, and its note in the secondary colour', () => {
  // MarkdownText.module.css .fileMention (DSH 0.3.0-rc.1): "An underline at rest reads badly inside the code chip". Until 3.0.0-rc.146 the plugin's
  // own way kept the colour of the code and was underlined at rest; it now takes the app's look, so the fallback renderer draws what the app's
  // component draws in the same seat. The app's leading category glyph is not drawn.
  const link = css.slice(css.indexOf('.rssh-path-mention-link {'), css.indexOf('.rssh-path-mention-note {'));
  for (const rule of ['font: inherit;', 'font-weight: 500;', 'color: var(--dsw-alias-link);', 'text-decoration: none;', 'cursor: pointer;', 'overflow-wrap: anywhere;']) assert.ok(link.includes(rule), rule);
  const rest = link.slice(0, link.indexOf('}'));
  assert.ok(rest.includes('text-decoration: none;') && !rest.includes('underline'), 'not underlined at rest');
  assert.match(css, /\.rssh-path-mention-link:focus \{\s*outline: none;\s*text-decoration: underline dotted var\(--dsw-alias-link\);/);
  assert.match(css, /@media \(hover: hover\) \{\s*\.rssh-path-mention-link:hover \{\s*outline: none;\s*text-decoration: underline dotted var\(--dsw-alias-link\);/);
  assert.match(css, /\.rssh-path-mention-link:focus-visible \{\s*box-shadow: 0 0 0 2px var\(--dsw-focus-ring-color, var\(--dsw-alias-state-business-primary\)\);/);
  assert.match(css, /\.rssh-path-mention-note \{\s*color: var\(--dsw-alias-label-secondary\);/);
  assert.doesNotMatch(source, /rssh-native-markdown-link-icon/, 'the plugin\u2019s renderer draws no link glyph');
});
