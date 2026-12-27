import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('markdown-body-page.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// The text of an assistant's reply and its code blocks as the conversation page draws them (src/client/native-body.js), in a real DOM,
// with the real React and the real package of the app — `@deepseek-ai/dsh-client-ui-primitives/client`, given through the module table as
// the app's table gives it to a bundle (tests/helpers/ui-primitives.mjs) and with its style sheets put into the page as the app's
// renderer puts them. What is checked is what a person can see: a reply comes out as the app's own Markdown draws it — a table, a code
// block with its language and its copy button, highlighted code, a formula — and not as the plugin's own renderer does; while a reply
// streams, a code block already drawn stays the same element; and where the app gives no Markdown, or its component throws as it is
// drawn, the reply comes out as the plugin's own renderer draws it, as before, with nothing of the failure on the page. What is not real
// here is the app itself: its window, its layout and its theme are the test's.
//
// Opt in with two variables, as tests/ui-primitives-page.test.mjs does. DSH_UI_DEPS names a directory whose node_modules hold react,
// react-dom and jsdom; DSH_NODE_EXECUTABLE names the DSH's own Electron, whose Node runs them.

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
// After the hooks above, so that it answers the package first. Nothing happens until a module asks for the package.
let installUiPrimitives, installUiPrimitivesStyles, UI_PRIMITIVES;
if (installed && uiDeps) ({ installUiPrimitives, installUiPrimitivesStyles, UI_PRIMITIVES } = await import('./helpers/ui-primitives.mjs')), installUiPrimitives();

if (!installed || !uiDeps) {
  test('the text of a reply is drawn by the app\u2019s own Markdown where the app gives it, and by the plugin\u2019s own otherwise', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs DSH_NODE_EXECUTABLE (the DSH\'s Electron) and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 300000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  const requireDeps = createRequire(join(uiDeps, 'package.json'));
  const { JSDOM } = requireDeps('jsdom');
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://127.0.0.1/' });
  // The globals a page gives its modules, as the other page tests give them, and DOMParser with them: the package's formula rendering
  // calls `new DOMParser()` directly. `location` is the page's own address, which the images of a reply are resolved against.
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDialogElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'CustomEvent', 'MutationObserver', 'getComputedStyle', 'DOMParser', 'location']) {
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
  const { ui, locale } = await import('../src/client/shared.js');
  const { MarkdownBody, createMarkdownBody } = await import('../src/client/native-body.js');
  const { Transcript } = await import('../src/client/transcript.js');
  const { messages: flowMessages } = await import('../src/client/transcript.js');
  const { acpBlockLabels } = await import('../src/client/presentation.js');
  const { replay } = await import('../src/client/events.js');
  const { OutputImage } = await import('../src/client/output-image.js');
  const { PathMention } = await import('../src/client/path-mentions.js');
  const { markdownImageAlt } = await import('../src/client/output-image-model.js');
  const { reportedPath } = await import('../src/client/path-mentions.js');
  const { uiPrimitives } = await import('../src/client/ui-primitives.js');
  const { default: base } = await import('../src/client/zh.js');
  // The words as the page shows them in Chinese, from the shipped tables.
  const table = { ...base, ...flowMessages.zh };
  locale.t = (key, params = {}) => (table[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
  const t = locale.t;
  const labels = acpBlockLabels(t);

  const reply = [
    '# 标题',
    '',
    '一段带 **粗体**、行内代码 `const x = 1` 与公式 $E = mc^2$ 的文字，还有 [链接](https://example.com) 和 [坏链接](javascript:alert(1)) 与 <script>alert(1)</script>。',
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
    '$$',
    '\\int_0^1 x^2 \\, dx = \\frac{1}{3}',
    '$$',
  ].join('\n');
  // Draws what `draw` renders and gives the page a turn of the event loop for the package's timers and lazy chunks.
  const draw = async (draw) => { await act(async () => { draw(); await new Promise((resolve) => setImmediate(resolve)); }); for (const callback of frames.splice(0)) callback(); };
  const count = (selector, within = document) => within.querySelectorAll(selector).length;
  const all = (scope, selector) => [...scope.querySelectorAll(selector)];
  const one = (scope, selector) => scope.querySelector(selector);
  const text = (node) => node?.textContent ?? '';
  const mounted = [];
  // A page holding one part: its own root in its own element of the body, taken away when the test unmounts it.
  async function mount(element, props) {
    const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
    const make = (next, nextProps) => React.isValidElement(next) ? next : React.createElement(next, nextProps);
    await draw(() => root.render(make(element, props)));
    const page = { container, root, rerender: (next, nextProps) => draw(() => root.render(make(next, nextProps))),
      unmount: async () => { await act(async () => { root.unmount(); }); container.remove(); } };
    mounted.push(page); return page;
  }
  test.afterEach(async () => { for (const page of mounted.splice(0).reverse()) await page.unmount().catch(() => {}); });
  const reported = new Set(['/work/app/lib/b.js']);
  const imageRequest = { id: 's1', dshSessionId: 'dsh-1', turnId: 't1', generation: 'g1', fromSeq: 3, throughSeq: 6, sourceSessionId: 'acp-1' };
  const bodyProps = (patch = {}) => ({ text: reply, labels: labels.markdown, reported, imageRequest, openFile: async () => 'opened', t, ...patch });
  // A conversation holding one reply, as the event reducer holds it; `streaming` while its Turn runs.
  const conversation = (textValue, { running = false, extra = [] } = {}) => {
    const events = [{ generation: 'g1', seq: 1, type: 'turn_start', sessionId: 'acp', turnId: 't1' }, ...extra,
      { generation: 'g1', seq: 2 + extra.length, type: 'text', messageId: 'm1', text: textValue, sessionId: 'acp', turnId: 't1' }];
    if (!running) events.push({ generation: 'g1', seq: 3 + extra.length, type: 'stop', stopReason: 'end_turn', busy: false, sessionId: 'acp', turnId: 't1' });
    const state = replay(events);
    return { items: state.items, turns: state.turns, running };
  };
  const transcript = (state, patch = {}) => ({ ...state, preferences: {}, t, labels, openFile: async () => 'opened', attachmentContext: { id: 's1', dshSessionId: 'dsh-1' }, ...patch });

  test('a reply is drawn as the app\u2019s own Markdown draws it — its table, its code block with its language and highlighted lines, its formula — and not as the plugin\u2019s own renderer does', async () => {
    const page = await mount(MarkdownBody, bodyProps());
    const sheets = installUiPrimitivesStyles(document);
    const body = one(page.container, '.md-code-block')?.parentElement;
    assert.ok(body, 'the document is drawn');
    assert.equal(count('.rssh-native-markdown', page.container), 0, 'not by the plugin\u2019s own renderer');
    assert.equal(count('.rssh-native-code-block', page.container), 0); assert.equal(count('.rssh-native-markdown-table-scroll', page.container), 0);
    assert.equal(count('h1', body), 1); assert.equal(text(one(body, 'h1')), '标题');
    assert.equal(count('strong', body), 1); assert.equal(text(one(body, 'strong')), '粗体');
    assert.equal(count('table', body), 1, 'one table');
    assert.deepEqual(all(body, 'th').map(text), ['列 A', '列 B']); assert.deepEqual(all(body, 'tbody td').map(text), ['甲', '1', '乙', '2']);
    assert.equal(one(body, 'th:nth-child(2)').style.textAlign, 'right', 'a column\u2019s alignment is kept');
    assert.deepEqual(all(body, 'p code').map(text), ['const x = 1'], 'inline code is a code element of its own');
    assert.equal(count('.md-code-block', body), 1, 'one code block');
    assert.ok(one(body, '.md-code-block [data-code-block-banner="true"]') && one(body, '.md-code-block [data-code-block-content="true"] pre code'), 'with its banner and its content');
    assert.match(text(one(body, '.md-code-block [data-code-block-banner]')), /ts/, 'named by its language');
    assert.equal(text(one(body, '.md-code-block pre')), 'export function greet(name: string): string {\n  return `你好，${name}`;\n}');
    assert.equal(count('pre.shiki', body), 1, 'the fence is highlighted'); assert.ok(count('pre.shiki span[style]', body) > 0, 'with the tokens of the grammar');
    assert.ok(one(body, 'p .katex'), 'an inline formula is typeset'); assert.ok(one(body, '.katex-display'), 'and a display formula as its own block');
    // The words of the code block are the plugin\u2019s, in Chinese.
    const banner = one(body, '.md-code-block [data-code-block-banner]');
    assert.deepEqual(all(banner, 'button').map((button) => button.getAttribute('aria-label')), ['自动换行', '复制'], 'the wrap action and the copy action, named as the plugin names them');
    assert.ok(sheets.length > 0);
    assert.equal(count(`head > style[data-plugin="${UI_PRIMITIVES}"]`), sheets.length, 'every declared sheet is in the page');
    await page.unmount();
  });

  test('the links, the raw text and the words of a reply are as safe as before, and the copy action copies the fence', async () => {
    let written = null;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value) => { written = value; } } });
    const page = await mount(MarkdownBody, bodyProps());
    const body = page.container;
    const link = one(body, 'a');
    assert.ok(link, 'a link of the web is a link');
    assert.equal(link.getAttribute('href'), 'https://example.com'); assert.equal(link.getAttribute('target'), '_blank'); assert.equal(link.getAttribute('rel'), 'noopener noreferrer', 'opened as before: in a new page, without the opener');
    assert.equal(text(link), '链接', 'with its text');
    assert.equal(all(body, 'a').length, 1, 'and it is the only link');
    assert.ok(!one(body, 'script') && text(body).includes('<script>alert(1)</script>'), 'raw HTML is text, as before');
    assert.equal(all(body, 'a').some((anchor) => /javascript:/.test(anchor.getAttribute('href'))), false, 'a link that runs a script is not a link');
    assert.ok(text(body).includes('坏链接'), 'its text stays');
    // The card toolbar's actions are icons, named for whoever rests on them or listens: the copy action by the plugin's word for copying.
    const copy = all(body, '.md-code-block button').find((button) => button.getAttribute('aria-label') === '复制');
    assert.ok(copy, 'the copy action is named in the plugin\u2019s word');
    await draw(() => copy.click());
    assert.equal(written, 'export function greet(name: string): string {\n  return `你好，${name}`;\n}', 'the fence as it was written, without its closing newline');
    assert.equal(copy.getAttribute('aria-label'), '已复制', 'and the action is then named as copied, in the plugin\u2019s word');
    await page.unmount();
  });

  test('a path the conversation reported is a way to its file; one outside the workspace, or one that fails, is said so under the reply; a user message is not Markdown', async () => {
    const opened = [];
    // A tool of the conversation named two paths in its locations: those, and only those, are ways in the text of the reply.
    const toolCall = { generation: 'g1', seq: 2, type: 'tool_call', toolCallId: 'c1', name: 'Edit', kind: 'edit', title: '/work/app/lib/b.js', status: 'completed', sessionId: 'acp', turnId: 't1', locations: [{ path: '/work/app/lib/b.js' }, { path: '/etc/hosts' }] };
    const state = conversation('Changed `/work/app/lib/b.js`, `/etc/hosts` and `lib/b.js`.', { extra: [toolCall] });
    const page = await mount(Transcript, transcript(state, { openFile: async (path) => { opened.push(path); return path === '/etc/hosts' ? 'outside' : 'opened'; } }));
    const replyText = one(page.container, '.rssh-native-assistant');
    assert.ok(replyText, 'the reply is drawn');
    assert.equal(count('.rssh-native-markdown', replyText), 0, 'by the app\u2019s own Markdown');
    const ways = all(replyText, 'code button');
    assert.deepEqual(ways.map((button) => [button.getAttribute('title'), text(button)]), [['/work/app/lib/b.js', '/work/app/lib/b.js'], ['/etc/hosts', '/etc/hosts']], 'exactly the two paths tools reported are ways');
    assert.deepEqual(all(replyText, 'p code').map(text), ['/work/app/lib/b.js', '/etc/hosts', 'lib/b.js'], 'the rest is code, as it was');
    assert.equal(all(replyText, 'a').length, 0, 'it is not a link of the web');
    assert.equal(count('.rssh-path-mention-note', replyText), 0, 'nothing is said yet');
    await draw(() => ways[0].click());
    assert.deepEqual([opened, count('.rssh-path-mention-note', replyText)], [['/work/app/lib/b.js'], 0], 'the file of the workspace opens, and nothing is said against it');
    await draw(() => all(replyText, 'code button')[1].click());
    const note = one(replyText, '.rssh-path-mention-note');
    assert.deepEqual([note.getAttribute('role'), text(note)], ['status', '无法在这里打开：\u3000它在远端工作区之外，侧边栏只能浏览工作区内的文件。'], 'a path outside the workspace is said to be that, under the reply');
    assert.ok(replyText.querySelector('.rssh-native-assistant-body').contains(note), 'within the reply\u2019s body');
    await page.unmount();
    // A way to the file that itself fails is said so, with why.
    const failing = await mount(Transcript, transcript(conversation('Changed `/work/app/lib/b.js`.', { extra: [toolCall] }), { openFile: async () => { throw new Error('The panel is away'); } }));
    await draw(() => one(failing.container, '.rssh-native-assistant code button').click());
    const said = one(failing.container, '.rssh-path-mention-note');
    assert.deepEqual([said.getAttribute('role'), text(said)], ['alert', '输出没有打开：The panel is away']);
    await failing.unmount();
    // A user message is drawn as it was: its own text in its bubble, no Markdown.
    const user = await mount(Transcript, transcript({ items: [{ type: 'user', key: 'u1', text: '**not bold** `code`' }], turns: {}, running: false }));
    const bubble = one(user.container, '.rssh-native-user-bubble');
    assert.equal(text(bubble), '**not bold** `code`'); assert.equal(count('.rssh-native-user-bubble strong, .rssh-native-user-bubble code', user.container), 0);
    await user.unmount();
  });

  test('while a reply streams, a code block already drawn stays the same element and is not drawn again for every chunk, and a fence that is not closed yet shows what it has', async () => {
    const first = 'Intro.\n\n```ts\nconst a = 1;\n```\n\n';
    const page = await mount(Transcript, transcript(conversation(first, { running: true })));
    const block = () => one(page.container, '.md-code-block');
    assert.ok(block(), 'the closed fence is a code block while the reply streams');
    const before = block();
    assert.equal(count('.md-code-block', page.container), 1);
    let grown = first;
    for (const chunk of ['More text', ' and more', ' text.\n\n', '```python\n', 'def f():\n', '    return 1\n']) {
      grown += chunk;
      await page.rerender(Transcript, transcript(conversation(grown, { running: true })));
    }
    assert.equal(count('.md-code-block', page.container), 2, 'the second fence, still open, is drawn as a code block with what it has');
    assert.equal(block(), before, 'the code block drawn first is the same element after every chunk');
    assert.equal(text(one(page.container, '.md-code-block pre')), 'const a = 1;');
    assert.equal(text(all(page.container, '.md-code-block')[1].querySelector('pre')), 'def f():\n    return 1', 'with the lines received so far');
    assert.equal(count('pre', page.container), 2, 'and no more blocks than the fences');
    // Settled: the same elements stay, and the reply is drawn as settled.
    await page.rerender(Transcript, transcript(conversation(grown + '```\n', { running: false })));
    // Settled, the document is parsed whole and drawn again by the app's component: the same blocks, each still one element.
    assert.equal(count('.md-code-block', page.container), 2);
    assert.deepEqual(all(page.container, '.md-code-block pre').map(text), ['const a = 1;', 'def f():\n    return 1']);
    assert.equal(count('pre.shiki', page.container), 2, 'both fences are highlighted once the reply is complete');
    assert.equal(count('.md-code-block', page.container), 2);
    await page.unmount();
  });

  test('an image of a reply is given to the app\u2019s Markdown by the address the plugin\u2019s own image used', async () => {
    const text_ = '![chart](/tmp/lark-auth-qr.png) and ![second](/etc/x.png)';
    const page = await mount(MarkdownBody, bodyProps({ text: text_ }));
    const images = all(page.container, 'img');
    assert.equal(images.length, 2, 'each image of the reply is drawn by the proof of its message');
    const src = new URL(images[0].getAttribute('src'));
    assert.equal(src.href.slice(0, src.href.indexOf('?')), 'http://127.0.0.1/remote-ssh/v3/output-image');
    assert.equal(src.searchParams.get('href'), '/tmp/lark-auth-qr.png'); assert.equal(src.searchParams.get('id'), 's1'); assert.equal(src.searchParams.get('throughSeq'), '6');
    assert.equal(images[0].getAttribute('alt'), 'chart');
    assert.equal(count('.rssh-output-image-thumb', page.container), 0, 'not by the plugin\u2019s own image');
    assert.equal(images[0].closest('button')?.getAttribute('aria-label'), '查看图片: chart', 'the image is a way to the app\u2019s own preview, named in the plugin\u2019s words');
    await page.unmount();
    // Without the proof the Host asks for — a reply of a conversation nested in another, where no image may be opened — no address is given.
    const none = await mount(MarkdownBody, bodyProps({ text: text_, imageRequest: null }));
    assert.equal(count('img', none.container), 0, 'no image is drawn');
    assert.ok(text(none.container).includes('chart') && text(none.container).includes('second'), 'its description is shown instead');
    await none.unmount();
  });

  test('where the app gives no Markdown, the reply is drawn by the plugin\u2019s own renderer exactly as it was', async () => {
    const plugin = createMarkdownBody(React, { Fallback: ui.MarkdownText, Image: OutputImage, Mention: PathMention, primitives: () => null, report: () => assert.fail('nothing failed') });
    const page = await mount(plugin, bodyProps({ text: reply + '\n\n![chart](/tmp/lark-auth-qr.png) and `/work/app/lib/b.js`' }));
    const before = await mount(ui.MarkdownText, { text: reply + '\n\n![chart](/tmp/lark-auth-qr.png) and `/work/app/lib/b.js`', labels: labels.markdown,
      renderImage: (token, index) => React.createElement(OutputImage, { key: `${index}:${token.href}`, href: token.href, alt: markdownImageAlt(token), title: token.title, request: imageRequest, t }),
      renderCode: (token, index) => reportedPath(token.text, reported) === undefined ? undefined : React.createElement(PathMention, { key: index, path: token.text, openFile: async () => 'opened', t }) });
    assert.equal(count('.rssh-native-markdown', page.container), 1, 'by the plugin\u2019s own renderer');
    assert.equal(count('.rssh-native-code-block', page.container), 1); assert.equal(count('.rssh-native-markdown-table-scroll table', page.container), 1);
    assert.equal(count('.md-code-block', page.container), 0);
    // React names the ids of the two roots differently; the elements and their text are what is compared.
    const withoutIds = (html) => html.replace(/<!-- -->/g, '').replace(/_r_[a-z0-9]+_/g, '_r_');
    assert.equal(withoutIds(page.container.innerHTML), withoutIds(before.container.innerHTML), 'the same elements as the plugin\u2019s renderer draws on its own with what the transcript gave it');
    await page.unmount(); await before.unmount();
  });

  test('when the app\u2019s component throws as it is drawn, the reply is drawn by the plugin\u2019s own renderer, nothing of the failure is on the page, and the app\u2019s is not asked again', async () => {
    const asked = [], failures = [];
    const throwing = createMarkdownBody(React, { Fallback: ui.MarkdownText, Image: OutputImage, Mention: PathMention, report: (error) => failures.push(error),
      primitives: () => { asked.push(1); return { MarkdownText: () => { throw new Error('the package failed to draw'); }, MarkdownDelegateProvider: ({ children }) => children }; } });
    const page = await mount(throwing, bodyProps());
    const askedFirst = asked.length;
    assert.ok(askedFirst >= 1, 'the app\u2019s module was asked for');
    assert.equal(count('.rssh-native-markdown', page.container), 1, 'drawn by the plugin\u2019s own renderer');
    assert.equal(count('.md-code-block', page.container), 0);
    assert.equal(count('[role="alert"], .rssh-status', page.container), 0, 'and nothing on the page speaks of a failure');
    assert.deepEqual(failures.map(String), ['Error: the package failed to draw'], 'the failure is reported once');
    await page.rerender(throwing, bodyProps({ text: 'later' }));
    assert.equal(count('.rssh-native-markdown', page.container), 1, 'the same reply, drawn again, stays with the plugin\u2019s renderer');
    const later = await mount(throwing, bodyProps({ text: 'a later reply' }));
    assert.equal(count('.rssh-native-markdown', later.container), 1, 'a later reply of the page too');
    assert.equal(asked.length, askedFirst, 'without asking for the app\u2019s module again');
    await page.unmount(); await later.unmount();
  });

  test('through the page\u2019s own body: when the app\u2019s module fails to draw, the conversation\u2019s replies stay on the plugin\u2019s own renderer', async () => {
    // The page asks the table for the module by name each time a reply is drawn; for this one drawing the table answers with a module that throws.
    const table_ = globalThis.require, failing = new Error('the package failed to draw');
    const answers = { on: false };
    globalThis.require = (name) => { if (answers.on && name === '@deepseek-ai/dsh-client-ui-primitives/client') return { MarkdownText: () => { throw failing; }, MarkdownDelegateProvider: ({ children }) => children }; return table_(name); };
    const warnings = [], warn = console.warn;
    console.warn = (...args) => warnings.push(args.map(String).join(' '));
    try {
      const page = await mount(Transcript, transcript(conversation(reply)));
      assert.equal(count('.md-code-block', page.container), 1, 'drawn by the app\u2019s own Markdown while it draws');
      answers.on = true;
      const state = conversation('A second reply.\n\n```js\nconst b = 2;\n```');
      const second = await mount(Transcript, transcript({ ...state, items: [...conversation(reply).items, ...state.items] }));
      assert.equal(count('.rssh-native-markdown', second.container), 2, 'every reply of that page is drawn by the plugin\u2019s own renderer');
      assert.equal(count('.rssh-native-code-block', second.container), 2, 'the reply\u2019s fence and its formula block, as the plugin\u2019s own renderer draws them');
      assert.equal(count('[role="alert"], .rssh-status', second.container), 0, 'and nothing on the page speaks of a failure');
      assert.ok(warnings.some((line) => line.includes('the app\u2019s Markdown did not draw a reply') && line.includes('the package failed to draw')), 'the failure is reported, once: ' + warnings.length);
      await second.unmount(); await page.unmount();
    } finally { globalThis.require = table_; console.warn = warn; }
  });
}
