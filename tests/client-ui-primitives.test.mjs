import test from 'node:test';
import assert from 'node:assert/strict';
import { mount, inside, nodes, text, page, unmountAll, newHooks, UI_PRIMITIVES } from './helpers/client-standins.mjs';

// The app's interface primitives — `@deepseek-ai/dsh-client-ui-primitives/client` — as the page asks for them by name while it runs
// (src/client/ui-primitives.js), in a test under plain node: the real package needs a window, so the specifier is answered by the
// stand-in of tests/helpers/ui-primitives-standin.mjs, drawn here with the hand-written React. What is checked is what the page can
// rely on in either: that the request gives the module's exports or, when the table has no such module, nothing — and asks again —
// and that what the stand-in draws carries the marks a test looks for in the real package's output too. tests/ui-primitives-page.test.mjs
// draws the real package.

const labels = { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' };
const markdown = [
  '# 标题',
  '',
  '一段带 **粗体**、行内代码 `const x = 1` 与公式 $E = mc^2$ 的文字，还有 [链接](https://example.com) 和 [坏链接](javascript:alert(1))。',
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
  '- 一',
  '- 二',
  '',
  '> 引用',
  '',
  '$$',
  '\\int_0^1 x^2 \\, dx = \\frac{1}{3}',
  '$$',
].join('\n');

test.beforeEach(() => { page(); globalThis.__ecStandins.primitives.missing = false; globalThis.__ecStandins.primitives.renderError = null; });
test.afterEach(unmountAll);

test('the page\u2019s request for the primitives gives the module\u2019s exports while the table has it, and nothing — each time asked — when it has not', async () => {
  const { uiPrimitives } = await import('../src/client/ui-primitives.js');
  const primitives = uiPrimitives();
  assert.ok(primitives, 'the table of this test answers the name');
  for (const name of ['MarkdownText', 'MarkdownDelegateProvider', 'CodeBlock', 'FenceCodeBlock', 'FenceMathBlock']) assert.equal(typeof primitives[name], 'function', name);
  assert.equal(uiPrimitives(), primitives, 'asking again gives the same module');

  globalThis.__ecStandins.primitives.missing = true;
  assert.equal(uiPrimitives(), null, 'a table without the module gives nothing, and the bundle stays up');
  assert.equal(uiPrimitives(), null, 'and gives nothing the next time too');
  globalThis.__ecStandins.primitives.missing = false;
  assert.equal(uiPrimitives(), primitives, 'a module the table has again is given again: a miss is not remembered');

  // Loaded as plain ESM with no `require` to ask — a harness that gives none — the page gets nothing, and does not throw.
  const harness = globalThis.require; delete globalThis.require;
  try { assert.equal(uiPrimitives(), null); } finally { globalThis.require = harness; }
  assert.equal(uiPrimitives(), primitives);
});

test('the specifier, by either name the app\u2019s table answers, is the stand-in the page is given', async () => {
  const { uiPrimitives } = await import('../src/client/ui-primitives.js');
  const byName = await import('@deepseek-ai/dsh-client-ui-primitives/client');
  assert.equal(byName, await import('@deepseek-ai/dsh-client-ui-primitives'), 'the bare package name and …/client are one module, as in the app\u2019s table');
  // Under node, a specifier served by hooks is evaluated once for `import()` and once for the `require` the page asks with: two
  // namespaces with the same exports' names. A test takes the components where the page takes them.
  assert.deepEqual(Object.keys(uiPrimitives()).sort(), Object.keys(byName).sort());
  assert.equal(uiPrimitives().MarkdownText.name, byName.MarkdownText.name);
  assert.equal(UI_PRIMITIVES, '@deepseek-ai/dsh-client-ui-primitives/client');
  assert.equal(typeof byName.apply, 'function'); assert.equal(byName.apply(), undefined, 'the package\u2019s plugin body registers nothing');
});

test('a Markdown body is drawn with a table, code blocks, inline code and formulas, as marks a test can look for in the real package too', async () => {
  const { MarkdownText } = await import('@deepseek-ai/dsh-client-ui-primitives/client');
  const body = mount(MarkdownText, { text: markdown, labels });
  assert.equal(body.props.className, 'dsw-markdown');
  const of = (type) => nodes(body, (node) => node.type === type);
  assert.equal(of('h1').length, 1); assert.equal(text(of('h1')[0]), '标题');
  assert.equal(of('strong').length, 1); assert.equal(text(of('strong')[0]), '粗体');
  assert.equal(of('table').length, 1, 'one table');
  assert.deepEqual(of('th').map(text), ['列 A', '列 B']); assert.deepEqual(of('th').map((cell) => cell.props.style.textAlign), ['left', 'right'], 'a column\u2019s alignment is kept');
  assert.deepEqual(of('td').map(text), ['甲', '1', '乙', '2']);
  assert.deepEqual(of('li').map(text), ['一', '二']); assert.equal(of('blockquote').length, 1); assert.equal(text(of('blockquote')[0]), '引用');
  assert.deepEqual(of('a').map((link) => [link.props.href, text(link)]), [['https://example.com', '链接']], 'a link keeps a page that can be followed');
  assert.deepEqual(of('span').filter((node) => text(node) === '坏链接').map((node) => node.props.href), [undefined], 'a link that runs a script is text, not a way');
  const code = of('code');
  assert.deepEqual(code.filter((node) => !node.props.className).map(text), ['const x = 1'], 'inline code is a code element of its own');

  // Fences are components of the package: drawn one level at a time, as the hand-written React draws.
  const fences = nodes(body, (node) => node.type?.name === 'FenceCodeBlock' || node.type?.name === 'FenceMathBlock');
  assert.deepEqual(fences.map((fence) => [fence.type.name, fence.props.lang, fence.props.code]), [['FenceCodeBlock', 'ts', 'export function greet(name: string): string {\n  return `你好，${name}`;\n}'], ['FenceMathBlock', undefined, '\\int_0^1 x^2 \\, dx = \\frac{1}{3}']]);
  const block = inside(inside(fences[0]));
  assert.ok(nodes(block, (node) => node.props.className === 'md-code-block').length === 1, 'the one class the real package adds to a code block');
  const banner = nodes(block, (node) => node.props['data-code-block-banner'] === 'true')[0];
  assert.equal(text(nodes(banner, (node) => node.props.className === 'dsw-code-infostring')[0]), 'ts');
  assert.equal(text(nodes(block, (node) => node.props['data-code-block-content'] === 'true')[0]), fences[0].props.code, 'the content holds the fence as it was written');
  const formula = inside(fences[1]);
  assert.equal(formula.props.className, 'katex-display'); assert.equal(text(formula), fences[1].props.code + '\n');
  assert.equal(nodes(formula, (node) => node.props.className === 'katex').length, 1, 'a formula between $$ lines is a formula block too');
  assert.equal(nodes(of('p')[0], (node) => node.props.className === 'katex').length, 1, 'and an inline formula is a katex span');
  assert.equal(body.children.filter((node) => node.type === 'p').length, 1, 'one paragraph of its own; the quote holds another');
});

test('a code block shows its language and copy button, whose word changes once copied and stays so while it is drawn', async () => {
  const { CodeBlock } = await import('@deepseek-ai/dsh-client-ui-primitives/client');
  const hooks = newHooks(), props = { code: '{"ok":true}\n', lang: 'json', copyLabel: labels.code.copyLabel, copiedLabel: labels.code.copiedLabel };
  const block = mount(CodeBlock, props, hooks);
  const button = nodes(block, (node) => node.type === 'button')[0];
  assert.equal(text(button), '复制'); assert.equal(button.props.type, 'button');
  button.props.onClick(); button.props.onClick();
  assert.equal(text(nodes(mount(CodeBlock, props, hooks), (node) => node.type === 'button')[0]), '已复制');
  assert.equal(text(nodes(mount(CodeBlock, { ...props, copyLabel: labels.code.copyLabel }, newHooks()), (node) => node.type === 'button')[0]), '复制', 'a block drawn anew starts un-copied');
  const toolbar = mount(CodeBlock, { ...props, toolbarLabels: { wrapLabel: '换行' }, lineNumbers: true, className: 'extra' });
  assert.deepEqual(nodes(toolbar, (node) => node.type === 'button').map(text), ['复制', '换行']);
  assert.ok(toolbar.props.className.includes('dsw-code-card') && toolbar.props.className.includes('extra') && toolbar.props['data-line-numbers'] === true);
  assert.equal(nodes(toolbar, (node) => node.props['data-code-block-banner'] !== undefined).length, 1);
  const bare = mount(CodeBlock, { code: 'a', showHeader: false });
  assert.equal(nodes(bare, (node) => node.props['data-code-block-banner'] !== undefined).length, 0, 'without a header there is no banner');
  assert.equal(text(nodes(bare, (node) => node.type === 'pre')[0]), 'a');
});

test('the Markdown owner\u2019s capabilities reach the document: a fence of final language is drawn the owner\u2019s way', async () => {
  const { MarkdownDelegateProvider, useMarkdownDelegate, MarkdownText, FenceCodeBlock, FenceMathBlock } = await import('@deepseek-ai/dsh-client-ui-primitives/client');
  assert.deepEqual(useMarkdownDelegate(), {}, 'outside a provider there are no capabilities');
  const fences = [];
  mount(MarkdownDelegateProvider, { openFile: () => {}, renderCode: (fence) => { fences.push(fence); return { type: 'own', props: {}, children: [fence.lang] }; } });
  const delegate = useMarkdownDelegate();
  assert.equal(typeof delegate.openFile, 'function');
  const body = mount(MarkdownText, { text: '```python\nprint(1)\n```\n\n```math\nx^2\n```\n', labels });
  assert.deepEqual(fences, [{ lang: 'python', code: 'print(1)', streaming: false }, { lang: 'math', code: 'x^2', streaming: false }], 'every fence of a final language goes to the owner');
  assert.deepEqual(body.children.map(text), ['python', 'math']);
  // A fence the owner does not draw is a code block with the copy words of the labels, or a formula for `math`.
  const own = mount(FenceCodeBlock, { lang: 'ts', code: 'a', streaming: true, labels: labels.code });
  const { children, ...given } = own.props;
  assert.deepEqual(given, { code: 'a\n', lang: 'ts', streaming: true, diff: undefined, copyLabel: '复制', copiedLabel: '已复制', toolbarLabels: undefined }, 'the fence body with its closing newline, and the copy words of the labels');
  assert.equal(text(mount(FenceMathBlock, { code: 'x^2' })), 'x^2\n');
});

test('a component that throws as it is drawn throws for the page, which keeps to its own renderer by its own boundary', async () => {
  const { MarkdownText, CodeBlock, FenceMathBlock } = await import('@deepseek-ai/dsh-client-ui-primitives/client');
  globalThis.__ecStandins.primitives.renderError = new Error('the package failed to draw');
  for (const [name, draw] of [['MarkdownText', () => mount(MarkdownText, { text: 'x', labels })], ['CodeBlock', () => mount(CodeBlock, { code: 'x' })], ['FenceMathBlock', () => mount(FenceMathBlock, { code: 'x' })]]) {
    assert.throws(draw, /the package failed to draw/, name);
  }
  globalThis.__ecStandins.primitives.renderError = 'said in text';
  assert.throws(() => mount(CodeBlock, { code: 'x' }), /^Error: said in text$/);
  globalThis.__ecStandins.primitives.renderError = null;
  assert.equal(mount(CodeBlock, { code: 'x' }).props.className, 'md-code-block', 'and draws again once the failure is taken back');
});
