import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('ui-primitives-page.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// The app's own interface primitives — `@deepseek-ai/dsh-client-ui-primitives/client` — as the real package, drawn by the real React
// into a real DOM: the MarkdownText and CodeBlock the plugin's page is to draw its bodies and code blocks with. tests/helpers/ui-primitives.mjs
// gives the specifier the package's real exports, read from the installation (DSH_INSTALL_DIR) as the app's module table gives them to a
// bundle. What is checked is what the page can rely on: the structure a document comes out with — a table with its head and body, a code
// block with its banner and content, inline code, a formula — that the package's style sheets can be put into the page as the app's
// renderer puts them, and that the page's own way of asking for the package (src/client/ui-primitives.js) is answered with the real one.
// What is not real here is the app itself: its window, its layout and its styles are the test's.
//
// Opt in with two variables, as tests/coverage-client-views-r.test.mjs does. DSH_UI_DEPS names a directory whose node_modules
// hold react, react-dom and jsdom; DSH_NODE_EXECUTABLE names the DSH's own Electron, whose Node runs them.

const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
const uiDeps = process.env.DSH_UI_DEPS ? realpathSync(process.env.DSH_UI_DEPS) : '';
if (installed && uiDeps) registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('.css')) return next(specifier, context);
    if (/^(react|react-dom|scheduler)(\/|$)/.test(specifier)) return next(specifier, { ...context, parentURL: pathToFileURL(join(uiDeps, 'package.json')).href });
    return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
  },
  load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default "";', shortCircuit: true } : next(url, context); },
});
// After the hooks above, so that it answers the package first. It does nothing until a module asks for the package; it is asked for
// here, under the runtime that can read the installation, and not where the file only says it must be skipped.
let installUiPrimitives, installUiPrimitivesStyles, UI_PRIMITIVES, createClientStoreStandIn;
if (installed && uiDeps) ({ installUiPrimitives, installUiPrimitivesStyles, UI_PRIMITIVES, createClientStoreStandIn } = await import('./helpers/ui-primitives.mjs')), installUiPrimitives();

if (!installed || !uiDeps) {
  test('the app\u2019s own interface primitives are drawn into a page as the page will draw with them', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs DSH_NODE_EXECUTABLE (the DSH\'s Electron) and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 300000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  const requireDeps = createRequire(join(uiDeps, 'package.json'));
  const { JSDOM } = requireDeps('jsdom');
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/' });
  // The globals a page gives its modules, as the other page tests give them, and DOMParser with them: the package's formula rendering
  // calls `new DOMParser()` directly.
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDialogElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'CustomEvent', 'MutationObserver', 'getComputedStyle', 'DOMParser']) {
    if (dom.window[key] !== undefined) Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  dom.window.HTMLDialogElement.prototype.showModal = dom.window.HTMLDialogElement.prototype.close = function () {};
  dom.window.HTMLElement.prototype.focus = function () { if (this.disabled) return; Object.defineProperty(this, 'isConnected', { configurable: true, get: () => true }); dom.window.document._focused = this; };
  dom.window.document.hasFocus = () => true;
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () { return { top: 0, bottom: 0, left: 0, right: 100, width: 100, height: 0, x: 0, y: 0 }; };
  const frames = [];
  globalThis.requestAnimationFrame = callback => { frames.push(callback); return frames.length; };
  globalThis.cancelAnimationFrame = callback => { const index = frames.indexOf(callback); if (index >= 0) frames.splice(index, 1); };
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

  const React = await import('react');
  const { act } = React;
  const { createRoot } = await import('react-dom/client');
  const primitives = await import('@deepseek-ai/dsh-client-ui-primitives/client');
  const { uiPrimitives } = await import('../src/client/ui-primitives.js');

  const labels = { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' };
  const markdown = [
    '# 标题',
    '',
    '一段带 **粗体**、行内代码 `const x = 1` 与公式 $E = mc^2$ 的文字。',
    '',
    '| 列 A | 列 B |',
    '| --- | ---: |',
    '| 甲 | 1 |',
    '| 乙 | 2 |',
    '',
    '```ts',
    'export function greet(name: string): string {',
    '  return `你好，${name}`;',
    '}',
    '```',
    '',
    '```python',
    'def greet(name: str) -> str:',
    '    return f"你好，{name}"',
    '```',
    '',
    '$$',
    '\\int_0^1 x^2 \\, dx = \\frac{1}{3}',
    '$$',
  ].join('\n');
  // Draws what `draw` renders and gives the page a turn of the event loop for the package's timers and lazy chunks.
  const draw = async (draw) => { await act(async () => { draw(); await new Promise((resolve) => setImmediate(resolve)); }); for (const callback of frames.splice(0)) callback(); };
  const count = (selector, within = document) => within.querySelectorAll(selector).length;
  const page = document.getElementById('root');
  let root;

  test.beforeEach(async () => { root = createRoot(page); });
  test.afterEach(async () => { await act(() => root.unmount()); assert.equal(page.childNodes.length, 0, 'the page is left empty for the next drawing'); });

  test('a Markdown document comes out with its table, its code blocks and its inline code, and its formulas', async () => {
    await draw(() => root.render(React.createElement(primitives.MarkdownText, { text: markdown, labels })));
    const body = page.querySelector('.md-code-block')?.parentElement;
    assert.ok(body, 'the document is drawn');
    assert.equal(count('h1', body), 1); assert.equal(body.querySelector('h1').textContent, '标题');
    assert.equal(count('strong', body), 1); assert.equal(count('a', body), 0);
    assert.equal(count('table', body), 1, 'one table');
    assert.deepEqual([...body.querySelectorAll('th')].map((cell) => cell.textContent), ['列 A', '列 B']);
    assert.deepEqual([...body.querySelectorAll('tbody td')].map((cell) => cell.textContent), ['甲', '1', '乙', '2']);
    assert.equal(body.querySelector('th:nth-child(2)').style.textAlign, 'right', 'a column\u2019s alignment is kept');
    assert.deepEqual([...body.querySelectorAll('p code')].map((code) => code.textContent), ['const x = 1'], 'inline code is a code element of its own');
    assert.equal(count('.md-code-block', body), 2, 'one code block for each fence');
    for (const block of body.querySelectorAll('.md-code-block')) {
      assert.ok(block.querySelector('[data-code-block-banner="true"]'), 'with its banner');
      assert.ok(block.querySelector('[data-code-block-content="true"] pre code'), 'and its content');
    }
    assert.deepEqual([...body.querySelectorAll('.md-code-block [data-code-block-banner]')].map((banner) => banner.textContent), ['ts复制', 'python复制'], 'each fence is named by its language, with the copy word of the labels');
    assert.equal(body.querySelector('pre').textContent, 'export function greet(name: string): string {\n  return `你好，${name}`;\n}');
    // Highlighting: TypeScript comes with the package, Python is a chunk that arrives through `require.async` — a turn of the event loop.
    assert.equal(count('pre.shiki', body), 2, 'both fences are highlighted once the turn has passed');
    assert.equal(count('pre:not(.shiki)', body), 0);
    assert.ok(count('pre.shiki span[style]', body) > 0, 'with the tokens of the grammar');
    assert.ok(body.querySelector('p .katex'), 'an inline formula is typeset');
    const display = body.querySelector('.katex-display');
    assert.ok(display && count('.katex-html', display) === 1, 'and a display formula is typeset as its own block');
    assert.equal(count('.md-code-block + .katex-display', body), 1, 'the formula follows the last fence');
  });

  test('a code block on its own shows its language and its copy button, which says it has copied', async () => {
    let written = null;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { written = text; } } });
    await draw(() => root.render(React.createElement(primitives.CodeBlock, { code: '{"ok":true}\n', lang: 'json', copyLabel: labels.code.copyLabel, copiedLabel: labels.code.copiedLabel })));
    const block = page.querySelector('.md-code-block');
    assert.ok(block, 'drawn with the one class the package adds to a code block');
    assert.equal(block.querySelector('[data-code-block-banner]').textContent, 'json复制');
    const button = block.querySelector('button');
    assert.equal(button.textContent, '复制');
    await draw(() => button.click());
    assert.equal(written, '{"ok":true}', 'the fence as it was written, without its closing newline');
    assert.equal(page.querySelector('.md-code-block button').textContent, '已复制');
    assert.equal(page.querySelector('pre').textContent, '{"ok":true}');
  });

  test('the package\u2019s style sheets are put into the page as the app\u2019s renderer puts them, and are rules a page can read', async () => {
    await draw(() => root.render(React.createElement(primitives.MarkdownText, { text: markdown, labels })));
    assert.equal(count('style'), 0, 'the package does not insert its own styles');
    const sheets = installUiPrimitivesStyles(document);
    assert.ok(sheets.length > 0, 'the package declares its styles');
    assert.deepEqual([...new Set(sheets.map(({ element }) => element.getAttribute('data-plugin')))], [UI_PRIMITIVES], 'each marked with the package that owns it');
    assert.equal(new Set(sheets.map(({ path }) => path)).size, sheets.length, 'each named by its own path');
    assert.equal(count(`head > style[data-plugin="${UI_PRIMITIVES}"]`), sheets.length, 'and all in the head');
    assert.ok(sheets.some(({ path, css }) => path.endsWith('katex.min.css') && css.includes('KaTeX')), 'among them KaTeX\u2019s, with its fonts');
    assert.ok(sheets.some(({ path, css }) => path === 'src/client/markdown/CodeBlock.module.css' && css.includes('--dsl-code-block-')), 'and the code block\u2019s, written on the package\u2019s own tokens');
    let rules = 0;
    for (const sheet of document.styleSheets) { assert.ok(sheet.cssRules.length > 0, 'a sheet the page parses'); rules += sheet.cssRules.length; }
    assert.ok(rules > 900, `as rules (${rules})`);
    await draw(() => root.render(React.createElement(primitives.CodeBlock, { code: 'a', copyLabel: '复制', copiedLabel: '已复制' })));
    assert.equal(count(`head > style[data-plugin="${UI_PRIMITIVES}"]`), sheets.length, 'drawing again adds none');
  });

  test('the client-store row the real package is given keeps a snapshot and tells its subscribers when it changes by more than a shallow comparison', () => {
    // The row of the shell's static table, as the helper stands in for it; the package's settings form is what calls it.
    const row = createClientStoreStandIn(), store = row.createSnapshotStore({ a: 1 }), told = [];
    const stop = store.subscribe(() => told.push(store.getSnapshot()));
    store.set({ a: 1 });
    assert.deepEqual(told, [], 'a snapshot equal to the last is no change');
    store.set({ a: 2 });
    assert.deepEqual(told, [{ a: 2 }], 'a change reaches every subscriber with the new snapshot');
    stop(); store.set({ a: 3 });
    assert.deepEqual(told, [{ a: 2 }], 'and a subscriber that stopped is told no more');
    assert.equal(store.getSnapshot().a, 3, 'while the snapshot itself moves on');
    assert.equal(row.shallowEqual('a', 'a'), true); assert.equal(row.shallowEqual('a', 1), false); assert.equal(row.shallowEqual(null, {}), false);
    assert.equal(row.shallowEqual({ a: 1 }, { a: 1, b: undefined }), false, 'a key more is a difference');
    assert.equal(row.shallowEqual([1], [1]), true);
    const heard = [];
    row.notifySubscribers([() => heard.push('first'), () => heard.push('second')]);
    assert.deepEqual(heard, ['first', 'second']);
    assert.equal(row.defineStore(row.shallowEqual), row.shallowEqual, 'defineStore gives back the definition it is given');
  });

  test('the page\u2019s own request for the package is answered with the real one', async () => {
    const asked = uiPrimitives();
    assert.ok(asked, 'the table of this test answers the name');
    assert.equal(typeof asked.MarkdownText, 'object', 'MarkdownText is a memo');
    assert.equal(asked.MarkdownText, primitives.MarkdownText, 'the same component the test imports');
    assert.equal(asked.CodeBlock, primitives.CodeBlock);
    for (const name of ['MarkdownDelegateProvider', 'FenceCodeBlock', 'FenceMathBlock']) assert.equal(typeof asked[name], 'function', name);
    await draw(() => root.render(React.createElement(asked.MarkdownText, { text: '| a |\n| --- |\n| b |\n', labels })));
    assert.equal(count('table td'), 1, 'and it draws');
  });

  test('the table refuses, as the app\u2019s table does, a module it has not: a package\u2019s factory that asks for one is thrown the table\u2019s own words, not a silent undefined', () => {
    const record = globalThis.__dshUiPrimitives.records[UI_PRIMITIVES];
    assert.throws(() => record.require('@deepseek-ai/dsh-client-ui-primitives/nothing-here'), /missed the module table/, 'a name nothing registered');
    assert.throws(() => record.require('./client.NOT-A-CHUNK.js'), /invalid relative chunk request/, 'a relative request that is not a chunk file of the package');
    assert.equal(record.require('react'), React.default, 'and gives the React the page is drawn with, which is the test\u2019s: the one module of the test\u2019s node_modules, as the table gives the one of the app');
  });
}
