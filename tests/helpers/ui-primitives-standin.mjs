// The stand-in for `@deepseek-ai/dsh-client-ui-primitives/client` in a test run under plain node: client-standins.mjs answers that
// specifier (and the bare package name, which the app's table answers with the same exports) with this file. It is what
// the page asks for through src/client/ui-primitives.js — the Markdown body and its code blocks — for the tests that drive the real
// page modules with the hand-written React and never load the real package, which needs a window (tests/ui-primitives-page.test.mjs
// draws the real one).
//
// What it draws keeps the marks a test can look for in the real package's output as well: a table with its head and body, a code
// block with its banner and its content (the one stable class the real package adds, `md-code-block`, is kept), inline code, a
// formula's container. What it does not do is the real package's work: no grammar highlighting (so no `pre.shiki`), no KaTeX (a
// formula is its source in a `katex` span), no streaming cache, no styles. Its `react` is the hand-written React of
// client-standins.mjs, so the page and this stand-in share one React and mount() draws both.
//
// Two switches, read while the test runs from globalThis.__ecStandins.primitives (client-standins.mjs):
//   missing      — set it before the page asks, and the request for the module throws as the app's table does when it has no such
//                  module; src/client/ui-primitives.js gives the page nothing for it, and asks again next time.
//   renderError  — an error (or the text of one) that every component here throws when drawn; what keeps the page on its own
//                  renderer is the page's own boundary, which is what the test is of.
import { createElement as h, useState, useMemo, Fragment } from 'react';

// A component about to be drawn fails as the test asked.
function drawn() {
  const error = globalThis.__ecStandins.primitives.renderError;
  if (error) throw typeof error === 'string' ? new Error(error) : error;
}

// The capabilities of the nearest Markdown owner: the last provider drawn, for every component drawn after it. Kept on
// the stand-ins' global rather than in this module, because a test that both `import()`s this specifier and reaches it through
// the page's `require` gets two evaluations of this file under node, and both are to see the same owner.
export function MarkdownDelegateProvider({ children, ...capabilities }) { globalThis.__ecStandins.primitives.delegate = capabilities; return h(Fragment, null, children); }
export function useMarkdownDelegate() { return globalThis.__ecStandins.primitives.delegate; }

// One code block: `code`, the copy button's two words (`copyLabel`, `copiedLabel`) and, where given, the language word and the
// toolbar words. The copied state lasts until the component is drawn no more; the real package's returns by itself after a while.
export function CodeBlock({ code = '', lang, copyLabel, copiedLabel, toolbarLabels, className, lineNumbers = false, showHeader = true }) {
  drawn();
  const [copied, setCopied] = useState(false);
  const lines = useMemo(() => (code.endsWith('\n') ? code.slice(0, -1) : code).split('\n'), [code]);
  const copy = () => { if (!copied) setCopied(true); };
  return h('div', { className: ['md-code-block', lineNumbers && 'dsw-code-numbered', toolbarLabels !== undefined && 'dsw-code-card', className].filter(Boolean).join(' '),
    'data-line-numbers': lineNumbers || undefined },
    showHeader ? h('div', { className: 'dsw-code-banner-wrap' }, h('div', { 'data-code-block-banner': 'true' },
      h('div', { className: 'dsw-code-infostring', 'data-text-interaction-exclude': '' }, lang ?? ''),
      h('div', { className: 'dsw-code-action' },
        h('button', { type: 'button', className: 'dsw-code-copy-button', onClick: copy }, copied ? copiedLabel : copyLabel),
        toolbarLabels !== undefined ? h('button', { type: 'button', className: 'dsw-code-wrap-button' }, toolbarLabels.wrapLabel) : null))) : null,
    h('div', { 'data-code-block-content': 'true', className: 'dsw-code-content' },
      h('pre', { tabIndex: 0 }, h('code', null, ...lines.map((line, index) => h(Fragment, { key: index }, index > 0 ? '\n' : null, h('span', { className: 'line' }, line)))))));
}

// The two ways a Markdown document renders a fence: as a code block, or as a formula.
export function FenceCodeBlock({ lang, code, streaming, labels, diff }) {
  return h(CodeBlock, { code: `${code}\n`, lang, streaming, diff, copyLabel: labels?.copyLabel, copiedLabel: labels?.copiedLabel, toolbarLabels: labels?.toolbarLabels });
}
export function FenceMathBlock({ code }) {
  drawn();
  return h('div', { className: 'katex-display' }, h('span', { className: 'katex' }, `${code}\n`));
}

// A Markdown document: headings, paragraphs, lists, quotes, tables, fences and formulas, with the inline marks of a paragraph — code,
// strong, a formula, a link that keeps only a safe address. `renderCode` in the delegate, where given, draws a fence of final language
// in the owner's way, as the real package does; a span of code that `fileMentions` resolves is a button inside the code, named as the
// resolver says, as the real package draws it (the real one keeps the mention for a settled document alone). Images are not stood in for.
export function MarkdownText({ text = '', labels, className, variant, streaming = false, fileMentions }) {
  drawn();
  return h('div', { className: ['dsw-markdown', variant === 'compact' && 'dsw-markdown-compact', className].filter(Boolean).join(' '),
    'data-markdown-variant': variant === 'compact' ? variant : undefined, 'data-streaming': streaming ? 'true' : undefined }, ...blocks(text, labels, fileMentions));
}

function blocks(text, labels, fileMentions) {
  const out = [], lines = text.split('\n');
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    const fence = /^\s*(`{3,}|~{3,})\s*([^\s`~]*)/.exec(line);
    if (fence) {
      const body = [];
      for (i += 1; i < lines.length && !lines[i].startsWith(fence[1]); i += 1) body.push(lines[i]);
      i += 1;
      const code = body.join('\n'), own = globalThis.__ecStandins.primitives.delegate.renderCode?.({ lang: fence[2].toLowerCase(), code, streaming: false });
      out.push(h(Fragment, { key: out.length }, own ?? (fence[2].toLowerCase() === 'math' ? h(FenceMathBlock, { code }) : h(FenceCodeBlock, { lang: fence[2] || undefined, code, streaming: false, labels: labels?.code }))));
      continue;
    }
    if (/^\s*\$\$\s*$/.test(line)) {
      const body = [];
      for (i += 1; i < lines.length && !/^\s*\$\$\s*$/.test(lines[i]); i += 1) body.push(lines[i]);
      i += 1;
      out.push(h(FenceMathBlock, { key: out.length, code: body.join('\n') }));
      continue;
    }
    if (!line.trim()) { i += 1; continue; }
    const heading = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line);
      if (heading) { out.push(h(`h${heading[1].length}`, { key: out.length }, ...inline(heading[2], fileMentions))); i += 1; continue; }
      if (/^\s*[-*+]\s+/.test(line)) {
        const items = [];
        for (; i < lines.length && /^\s*[-*+]\s+/.test(lines[i]); i += 1) items.push(h('li', { key: items.length }, ...inline(lines[i].replace(/^\s*[-*+]\s+/, ''), fileMentions)));
      out.push(h('ul', { key: out.length }, ...items));
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const quoted = [];
      for (; i < lines.length && /^\s*>\s?/.test(lines[i]); i += 1) quoted.push(lines[i].replace(/^\s*>\s?/, ''));
      out.push(h('blockquote', { key: out.length }, ...blocks(quoted.join('\n'), labels, fileMentions)));
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1])) {
      const cells = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim());
      const align = cells(lines[i + 1]).map((cell) => /:-+$/.test(cell) && /^-+:$/.test(cell) ? 'center' : /^-+:$/.test(cell) ? 'right' : 'left');
      const head = cells(line), rows = [];
      for (i += 2; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i += 1) rows.push(cells(lines[i]));
        out.push(h('table', { key: out.length },
        h('thead', null, h('tr', null, ...head.map((cell, index) => h('th', { key: index, scope: 'col', style: { textAlign: align[index] } }, ...inline(cell, fileMentions))))),
        h('tbody', null, ...rows.map((row, index) => h('tr', { key: index }, ...row.map((cell, at) => h('td', { key: at, style: { textAlign: align[at] } }, ...inline(cell, fileMentions))))))));
      continue;
    }
    const paragraph = [];
    for (; i < lines.length && lines[i].trim() && !/^\s*(`{3,}|~{3,}|\$\$\s*$)/.test(lines[i]); i += 1) paragraph.push(lines[i]);
    out.push(h('p', { key: out.length }, ...inline(paragraph.join('\n'), fileMentions)));
  }
  return out;
}

function inline(text, fileMentions) {
  const out = [], pattern = /(`[^`\n]+`)|\*\*[^*\n]+\*\*|\$[^$\n]+\$|\[([^\]\n]+)\]\(([^)\s]+)\)/g;
  let last = 0, match;
  while ((match = pattern.exec(text))) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const [token, , label, href] = match;
    if (token.startsWith('`')) {
      const value = token.slice(1, -1), mention = fileMentions?.resolve(value);
      out.push(h('code', { key: out.length }, mention ? h('button', { type: 'button', className: 'dsw-markdown-file-mention', title: mention.title, 'aria-label': mention.label, onClick: mention.open }, value) : value));
    }
    else if (token.startsWith('**')) out.push(h('strong', { key: out.length }, token.slice(2, -2)));
    else if (token.startsWith('$')) out.push(h('span', { key: out.length, className: 'katex' }, token.slice(1, -1)));
    else out.push(safe(href) ? h('a', { key: out.length, href: safe(href) }, label) : h('span', { key: out.length }, label));
    last = match.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
// A link keeps its address only when the page can follow it: not a script, not data.
function safe(href) { return /^(javascript|vbscript|data|blob):/i.test(href) ? undefined : href; }

// The real package's plugin body, which registers nothing (it is the table that gives the package to bundles).
export function apply() {}
