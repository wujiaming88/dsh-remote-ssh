import test from 'node:test';
import assert from 'node:assert/strict';
import { mount, inside, nodes, text, page, unmountAll, newHooks, isClass } from './helpers/client-standins.mjs';

// The text of a reply and its code blocks as the page draws them (src/client/native-body.js): by the app's own Markdown when the
// running DSH gives it, by the plugin's own renderer otherwise. Under plain node the app's package is the stand-in of
// tests/helpers/ui-primitives-standin.mjs (it needs a window, as the real one does), drawn with the hand-written React; what is
// checked is what the page decides — which renderer a reply is given to, what each is given, and what happens when the app's
// component throws as it is drawn. The real package, in a real DOM, is drawn by tests/markdown-body-page.test.mjs.

const zh = (await import('../src/client/zh.js')).default;
const t = (key, params = {}) => (zh[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
const { createMarkdownBody } = await import('../src/client/native-body.js');
const { MarkdownText: AppMarkdownText, MarkdownDelegateProvider } = await import('@deepseek-ai/dsh-client-ui-primitives/client');

const Fallback = function Fallback(props) { return { type: 'fallback', props }; }, Image = 'Image', Mention = 'Mention';
const labels = { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' };
const markdown = 'Changed `/work/app/lib/b.js` and `lib/b.js`.\n\n```ts\nconst a = 1;\n```\n\n| a | b |\n| --- | --- |\n| 1 | 2 |';
const reported = new Set(['/work/app/lib/b.js']);
const imageRequest = { id: 's1', dshSessionId: 'dsh-1', turnId: 't1', generation: 'g1', fromSeq: 3, throughSeq: 6, sourceSessionId: 'acp-1' };
const opened = async () => 'opened';
const app = () => ({ MarkdownText: AppMarkdownText, MarkdownDelegateProvider });
// A body with its own instance of the page's decision, counting how often it asks for the app's module and told of each failure.
function page_(primitives) {
  const asked = [], failures = [];
  const MarkdownBody = createMarkdownBody(globalThis.__ecStandins.react, { Fallback, Image, Mention, primitives: () => { asked.push(1); return primitives(); }, report: error => failures.push(error) });
  return { MarkdownBody, asked, failures };
}
const props = (patch = {}) => ({ text: markdown, labels, reported, imageRequest, openFile: opened, t, ...patch });
// A body's tree is the boundary around the app's component and, after it, what is said of a path; the delegate the app's document
// is drawn within is what the boundary draws.
const boundaryOf = (tree) => nodes(tree, (node) => isClass(node.type))[0];
const providerOf = (tree) => inside(boundaryOf(tree));
// The app's document as the delegate holds it (its element, with what the page gave it), and drawn.
const documentElementOf = (tree) => providerOf(tree).children[0];
const documentOf = (tree) => inside(documentElementOf(tree));
const noteOf = (tree) => tree.children[1] ?? null;
const at = (href, value) => Object.defineProperty(globalThis, 'location', { configurable: true, writable: true, value: href ? { href } : undefined });

test.beforeEach(() => { page(); globalThis.__ecStandins.primitives.missing = false; globalThis.__ecStandins.primitives.renderError = null; globalThis.__ecStandins.primitives.delegate = {}; });
test.afterEach(unmountAll);

test('where the app gives its Markdown, a reply is drawn by it inside a boundary of the plugin\u2019s own, with the words of the plugin, the reply as streaming or settled, its images and the paths the conversation reported', () => {
  const { MarkdownBody, asked } = page_(app);
  const tree = mount(MarkdownBody, props());
  assert.equal(asked.length, 1, 'asked for by name as the reply is drawn');
  const boundary = boundaryOf(tree);
  assert.ok(boundary, 'the app\u2019s component is not drawn directly');
  assert.equal(typeof boundary.props.fallback, 'function', 'the way to the plugin\u2019s own renderer is kept by the boundary, not drawn');
  assert.equal(nodes(tree, (node) => node.type === Fallback).length, 0, 'and nothing of it is drawn while the app\u2019s draws');
  assert.equal(tree.type, 'Fragment', 'what is said of a path follows the boundary, outside it');
  const provider = inside(boundary);
  assert.equal(provider.type, MarkdownDelegateProvider, 'the document sits in the app\u2019s own delegate');
  assert.equal(noteOf(tree), null, 'nothing is said of a path yet');
  assert.ok(provider.props.fileImages && typeof provider.props.fileImages.resolve === 'function', 'the delegate carries the images of the reply');
  const document = documentOf(tree);
  assert.equal(document.props.className, 'dsw-markdown');
  assert.equal(document.props['data-streaming'], undefined, 'a settled reply is drawn as settled');
  assert.equal(nodes(document, (node) => node.type?.name === 'FenceCodeBlock').length, 1, 'with its code block');
  assert.equal(nodes(document, (node) => node.type === 'table').length, 1, 'and its table');
  assert.deepEqual(nodes(document, (node) => node.type === 'button').map((button) => [button.props.title, button.props['aria-label'], text(button)]), [['/work/app/lib/b.js', '/work/app/lib/b.js', '/work/app/lib/b.js']], 'the one span of code that is a reported path is a way; the other stays code');
  assert.equal(documentOf(mount(MarkdownBody, props({ streaming: true }))).props['data-streaming'], 'true', 'a reply still coming is drawn as streaming');
  assert.equal(documentOf(mount(MarkdownBody, props({ text: 'plain' }))).children.map(text).join(''), 'plain', 'the text is the reply\u2019s');
});

test('where the app gives no Markdown, or a module without either component, the reply is drawn by the plugin\u2019s own renderer with what it was given before', () => {
  for (const primitives of [() => null, () => ({}), () => ({ MarkdownText: () => null }), () => ({ MarkdownDelegateProvider }), () => ({ MarkdownText: 'MarkdownText', MarkdownDelegateProvider })]) {
    const { MarkdownBody, asked } = page_(primitives);
    const tree = mount(MarkdownBody, props());
    assert.equal(tree.type, Fallback, 'the plugin\u2019s own renderer draws the reply: ' + JSON.stringify(Object.keys(primitives() || {})));
    assert.equal(tree.props.text, markdown); assert.equal(tree.props.labels, labels, 'with the text and the words of the plugin');
    assert.equal(typeof tree.props.renderImage, 'function', 'and its own image:');
    const image = tree.props.renderImage({ href: '/tmp/a.png', title: 'a title', children: [{ type: 'text', text: 'alt' }] }, 3);
    assert.equal(image.type, Image);
    assert.deepEqual({ ...image.props, t: typeof image.props.t }, { key: '3:/tmp/a.png', href: '/tmp/a.png', alt: 'alt', title: 'a title', request: imageRequest, t: 'function' }, 'the image as the transcript gave it: its address, its description, the proof and the words');
    const bare = tree.props.renderImage({ href: '/tmp/b.png', children: [{ type: 'text', text: 'b' }] }, 0).props;
    assert.deepEqual([bare.key, bare.href, bare.alt, bare.title, bare.request], ['0:/tmp/b.png', '/tmp/b.png', 'b', undefined, imageRequest], 'without a description of its own, the image is named by its text');
    assert.equal(typeof tree.props.renderCode, 'function', 'and its own way to a reported path:');
    const way = tree.props.renderCode({ text: '/work/app/lib/b.js' }, 2);
    assert.deepEqual([way.type, way.props.key, way.props.path, way.props.openFile, way.props.t], [Mention, 2, '/work/app/lib/b.js', opened, t], 'the way as the transcript gave it');
    assert.equal(tree.props.renderCode({ text: 'lib/b.js' }, 2), undefined, 'a span of code that is not a reported path is left as code');
    assert.equal('renderCode' in mount(MarkdownBody, props({ reported: new Set() })).props, false, 'and no way is given where the conversation reported nothing');
  }
  // The table has no such module: the reply is the plugin\u2019s own, and the next reply asks again.
  const { MarkdownBody, asked } = page_(() => globalThis.__ecStandins.primitives.missing ? null : app());
  globalThis.__ecStandins.primitives.missing = true;
  assert.equal(mount(MarkdownBody, props()).type, Fallback);
  globalThis.__ecStandins.primitives.missing = false;
  assert.ok(boundaryOf(mount(MarkdownBody, props())), 'a table that has the module again gives it again: a miss is not remembered');
  assert.equal(asked.length, 2, 'asked each time');
});

test('when the app\u2019s component throws as it is drawn, the boundary draws the plugin\u2019s own renderer in its place, the failure is reported once, and no reply of this page is given to the app\u2019s again', () => {
  const { MarkdownBody, asked, failures } = page_(app);
  globalThis.__ecStandins.primitives.renderError = new Error('the package failed to draw');
  const boundary = boundaryOf(mount(MarkdownBody, props()));
  // What React does: the app\u2019s component throws as it is drawn, the nearest boundary is asked for the state its error gives, and is drawn again.
  assert.throws(() => documentOf(boundary), /the package failed to draw/);
  assert.equal(failures.length, 0, 'nothing is reported before the boundary is told');
  const instance = new boundary.type(boundary.props), error = new Error('the package failed to draw');
  Object.assign(instance.state, boundary.type.getDerivedStateFromError(error));
  instance.componentDidCatch(error);
  const after = instance.render();
  assert.equal(after.type, Fallback, 'the reply is drawn by the plugin\u2019s own renderer');
  assert.equal(after.props.text, markdown); assert.equal(typeof after.props.renderCode, 'function');
  assert.deepEqual(failures.map(String), ['Error: the package failed to draw'], 'the failure is reported, once');
  assert.equal(instance.render().type, Fallback, 'and stays so while the same reply is drawn again');
  // The next replies of this page are not given to the app\u2019s component at all.
  globalThis.__ecStandins.primitives.renderError = null;
  assert.equal(mount(MarkdownBody, props({ text: 'later' })).type, Fallback, 'a later reply is drawn by the plugin\u2019s own renderer');
  assert.equal(mount(MarkdownBody, props({ text: 'later' }), newHooks()).type, Fallback);
  assert.equal(asked.length, 1, 'without asking for the app\u2019s module again');
  // A page of its own starts afresh.
  assert.ok(boundaryOf(mount(page_(app).MarkdownBody, props())), 'another instance asks again');
});

test('the images of a reply are given to the app\u2019s component by the address the plugin\u2019s own image used, made absolute, and only where the Host\u2019s proof is at hand', async () => {
  const { MarkdownBody } = page_(app);
  at('https://page.test/remote/conversation');
  try {
    const images = providerOf(mount(MarkdownBody, props())).props.fileImages;
    const src = new URL(images.resolve('/tmp/lark-auth-qr.png'));
    assert.equal(src.href.slice(0, src.href.indexOf('?')), 'https://page.test/remote-ssh/v3/output-image', 'resolved against the page\u2019s own address');
    assert.deepEqual(Object.fromEntries(src.searchParams), { id: 's1', dshSessionId: 'dsh-1', turnId: 't1', generation: 'g1', fromSeq: '3', throughSeq: '6', sourceSessionId: 'acp-1', href: '/tmp/lark-auth-qr.png' }, 'the address the plugin\u2019s own image used, with its proof');
    assert.equal(images.resolve('https://example.com/a.png'), 'https://example.com/a.png', 'an image of the web keeps its address');
    assert.equal(images.resolve('javascript:alert(1)'), undefined, 'an address that runs a script is no image');
    assert.equal(images.resolve('data:image/png;base64,AAAA'), undefined);
    assert.equal(providerOf(mount(MarkdownBody, props({ imageRequest: null }))).props.fileImages.resolve('/tmp/a.png'), undefined, 'without the proof the Host asks for, no address is given');
    assert.deepEqual(images.labels, { open: '查看图片', loading: '正在加载预览', failed: '无法预览', dialog: '图片预览', close: '关闭' }, 'the words are the plugin\u2019s');
    const prepared = await images.fileDrag.prepare({ kind: 'url', url: src.href, name: 'a.png' }, new AbortController().signal);
    assert.equal(prepared.start({}, {}), false, 'the image cannot be dragged out of the page, as the plugin\u2019s own could not');
    prepared.release(); images.fileDrag.reportFailure();
    // The reply is drawn with the page at the app's own address, as the desktop app has it.
    at('dsh-app://app/index.html');
    assert.equal(providerOf(mount(MarkdownBody, props())).props.fileImages.resolve('/tmp/a.png'), 'dsh-app://app/remote-ssh/v3/output-image?id=s1&dshSessionId=dsh-1&turnId=t1&generation=g1&fromSeq=3&throughSeq=6&sourceSessionId=acp-1&href=%2Ftmp%2Fa.png');
  } finally { at(undefined); }
  assert.equal(providerOf(mount(MarkdownBody, props())).props.fileImages.resolve('/tmp/a.png'), '/remote-ssh/v3/output-image?id=s1&dshSessionId=dsh-1&turnId=t1&generation=g1&fromSeq=3&throughSeq=6&sourceSessionId=acp-1&href=%2Ftmp%2Fa.png', 'with no address of a page to resolve against, the address is given as it was');
});

test('a reported path is a way to its file, and what is said of one that cannot be opened is said under the reply, in the plugin\u2019s words', async () => {
  for (const [openFile, kind, said] of [[async () => 'outside', 'status', '无法在这里打开：\u3000它在远端工作区之外，侧边栏只能浏览工作区内的文件。'],
    [async () => { throw new Error('The panel is away'); }, 'alert', '输出没有打开：The panel is away'],
    [() => { throw 'said in text'; }, 'alert', '输出没有打开：said in text'],
    [async () => 'opened', null, null]]) {
    const calls = [], { MarkdownBody } = page_(app), hooks = newHooks();
    const open = async path => { calls.push(path); return openFile(path); };
    const mentions = documentElementOf(mount(MarkdownBody, props({ openFile: open }), hooks)).props.fileMentions;
    assert.equal(mentions.resolve('lib/b.js'), undefined, 'a span of code that is not exactly a reported path names no file');
    assert.equal(mentions.resolve('b.js'), undefined); assert.equal(mentions.resolve('/WORK/app/lib/b.js'), undefined); assert.equal(mentions.resolve(undefined), undefined);
    const way = mentions.resolve('/work/app/lib/b.js');
    assert.deepEqual([way.label, way.title, typeof way.open], ['/work/app/lib/b.js', '/work/app/lib/b.js', 'function'], 'the path is the way\u2019s name, in full');
    await way.open();
    assert.deepEqual(calls, ['/work/app/lib/b.js'], 'the file is opened by its path as it was reported');
    const note = noteOf(mount(MarkdownBody, props({ openFile: open }), hooks));
    assert.deepEqual(note && [note.props.role, note.props.className, text(note)], said === null ? null : [kind, 'rssh-path-mention-note', said], 'said under the reply, as the plugin\u2019s own way says it beside the path');
  }
});
