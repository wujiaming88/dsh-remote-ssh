// Opening a file from a tool row. Three layers, each pinned where it can break
// quietly: the proof the row carries, the URL the browser fetches, and what the
// pane does with the outcome. Pure model functions are called directly; the
// components are checked on their source and AST, as React is a Host peer here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';
import { toolImageSource, toolImageCandidate } from '../src/client/output-image-model.js';
import { safeImagePreviewURL } from '../src/client/attachments-model.js';
import zh from '../src/client/zh.js';
import en from '../src/client/en.js';

const read = name => readFileSync(new URL('../src/client/' + name, import.meta.url), 'utf8');
const HTTP_BASE = '/remote-ssh/v3';

// The proof of the real tool_call that read /tmp/v2_card2.png (ids abbreviated).
const proof = { id: 'acp_5e027f55', dshSessionId: 'dsh-1', generation: '478ae8bb', seq: 666513,
  toolCallId: 'call_ug315f9jjg7e0fvq9jbv9sv3', sourceSessionId: '01a236c5' };
const params = src => Object.fromEntries(new URL(src, 'http://x').searchParams);

test('only an image path, with no scheme, traversal or protocol-relative form, is a candidate', () => {
  for (const ok of ['/tmp/v2_card2.png', '/home/u/a.JPEG', 'rel/x.webp', '/tmp/a.gif', '/tmp/notes.txt.png']) assert.equal(toolImageCandidate(ok), true, ok);
  for (const no of ['/tmp/notes.txt', '/etc/passwd', '/tmp/noext', 'https://h.example/a.png', '//h/a.png', '/tmp/../etc/x.png',
    'data:image/png;base64,AAAA', '', '   ', null, undefined, '/tmp/x.svg', '/tmp/x.bmp', '/tmp/x.avif']) assert.equal(toolImageCandidate(no), false, String(no));
});

test('a complete proof yields a scoped tool-image URL carrying every field verbatim', () => {
  const source = toolImageSource(proof, '/tmp/v2_card2.png');
  assert.equal(source.kind, 'local');
  const url = new URL(source.src, 'http://x');
  assert.equal(url.pathname, HTTP_BASE + '/tool-image');
  assert.deepEqual(params(source.src), { id: proof.id, dshSessionId: proof.dshSessionId, generation: proof.generation,
    seq: '666513', toolCallId: proof.toolCallId, sourceSessionId: proof.sourceSessionId, href: '/tmp/v2_card2.png' });
});

test('no source without the whole proof: the server would only refuse, so nothing is fetched', () => {
  assert.equal(toolImageSource(null, '/tmp/v2_card2.png'), null);
  assert.equal(toolImageSource(undefined, '/tmp/v2_card2.png'), null);
  for (const key of ['id', 'dshSessionId', 'generation', 'toolCallId', 'sourceSessionId']) {
    assert.equal(toolImageSource({ ...proof, [key]: '' }, '/tmp/v2_card2.png'), null, key + ' empty');
    assert.equal(toolImageSource({ ...proof, [key]: undefined }, '/tmp/v2_card2.png'), null, key + ' missing');
  }
  for (const seq of [0, -1, 1.5, NaN, '666513', null]) assert.equal(toolImageSource({ ...proof, seq }, '/tmp/v2_card2.png'), null, 'seq ' + seq);
  // and not for a non-image, however good the proof
  assert.equal(toolImageSource(proof, '/tmp/notes.txt'), null);
});

test('the URL the row builds is one the shared viewer admits', () => {
  const source = toolImageSource(proof, '/tmp/v2_card2.png');
  const origin = 'https://harness.example';
  assert.equal(safeImagePreviewURL(source.src, origin), origin + source.src);
});

test('both link targets in the tool row carry the proof; the subagent output button does not', () => {
  const cards = read('cards.js');
  const ast = parse(cards, { ecmaVersion: 'latest', sourceType: 'module' });
  const card = ast.body.find(n => n.type === 'ExportNamedDeclaration' && n.declaration?.id?.name === 'AcpToolCard').declaration;
  const body = cards.slice(card.start, card.end);
  // inside the card, onOpenOutput is reached from exactly one expression: the
  // bound `openOutput`, which passes the path AND the proof
  const direct = body.match(/props\.onOpenOutput\??\.?\(/g) || [];
  assert.deepEqual(direct, ['props.onOpenOutput?.('], 'one direct call, in openOutput');
  assert.match(body, /const openOutput=path=>\{[\s\S]*?props\.onOpenOutput\?\.\(path,props\.toolProof\)/);
  // and openOutput is what both the header link and the location buttons use
  assert.match(body, /onOpenOutput: *props\.onOpenOutput&&openOutput/);
  assert.match(body, /onClick: *\(\)=>openOutput\(String\(loc\.path\|\|''\)\)/);
  // The subagent output-file button is not a tool call. It has no proof, and it
  // already passed a second argument before this parameter existed: the
  // subagent's TITLE, a string. openFile must not mistake that for a proof.
  const sub = read('cards.js');
  const at = sub.indexOf('sub.outputFile');
  const window_ = sub.slice(at, at + 320);
  assert.match(window_, /props\.onOpenOutput\(String\(sub\.outputFile\),String\(sub\.title\|\|''\)\)/);
  assert.doesNotMatch(window_, /toolProof/);
  // …so the pane checks the proof's shape before trusting it
  const chat = read('chat.js');
  assert.match(chat, /const source=proof&&typeof proof==='object'\?toolImageSource\(proof,String\(path\)\):null/);
});

test('a string in the proof position is not a proof', () => {
  // the exact second argument the subagent button passes
  assert.equal(toolImageSource('Subagent title', '/tmp/v2_card2.png'), null);
  assert.equal(toolImageSource('', '/tmp/v2_card2.png'), null);
  assert.equal(toolImageSource(0, '/tmp/v2_card2.png'), null);
  // and an array is an object, but has none of the fields
  assert.equal(toolImageSource([], '/tmp/v2_card2.png'), null);
});

test('the pane opens an image first, and otherwise does exactly what it did before', () => {
  const src = read('chat.js');
  const ast = parse(src, { ecmaVersion: 'latest', sourceType: 'module' });
  const pane = ast.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === 'ConnectedChatPane').body;
  let fn;
  (function walk(n) { if (!n || typeof n !== 'object') return; if (n.type === 'FunctionDeclaration' && n.id.name === 'openFile') fn = n; for (const v of Object.values(n)) { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') walk(v); } })(pane);
  assert.ok(fn, 'openFile is declared in the pane');
  assert.equal(fn.params.length, 2, 'openFile(path, proof)');
  const body = src.slice(fn.body.start, fn.body.end);
  // 1. the image channel is taken before anything else, and needs a proof
  const imageAt = body.indexOf('toolImageSource(proof'), backendAt = body.indexOf("api('sessionBackend'");
  assert.ok(imageAt > -1 && imageAt < backendAt, 'the image is decided before the workspace lookup');
  assert.match(body, /if\(source\)\{setToolImage\(/);
  // 2. the four outcomes
  assert.match(body, /return 'image'/); assert.match(body, /return 'opened'/); assert.match(body, /return 'outside'/); assert.match(body, /return 'unavailable'/);
  // 3. the old path is intact: an absolute path is made relative to the canonical root
  assert.match(body, /result\.canonicalRemotePath\?\.replace\(\/\\\/\$\/, ''\)/);
  assert.match(body, /relative\.slice\(root\.length \+ 1\)/);
  assert.match(body, /openRemoteFile\(relative\)/);
  // 4. "outside" is no longer raised in the top banner: that is the point of the change
  const outsideBranch = body.slice(body.indexOf("relative.startsWith('/')"), body.indexOf('openRemoteFile(relative)'));
  assert.doesNotMatch(outsideBranch, /setError/);
});

test('a proof is assembled only for a root Session\'s own read tool, never a nested agent\'s or a write', () => {
  const src = read('transcript.js');
  assert.match(src, /attachmentContext&&item\.tool\?\.kind==='read'&&!ancestors\.length&&\(!item\.rootSessionId\|\|item\.rootSessionId===item\.sessionId\)\?\{/);
  assert.match(src, /generation: *item\.tool\.generation, *seq: *item\.tool\.seq, *toolCallId: *item\.tool\.toolCallId, *sourceSessionId: *item\.tool\.sessionId\}:null/);
});

test('a path outside the workspace is said beside the row, in code, as a status — and the banner string is gone', () => {
  const cards = read('cards.js');
  assert.match(cards, /className:'rssh-tool-unopened', *role:'status'/);
  assert.match(cards, /setUnopened\(null\)/, 'a new click clears the previous notice');
  assert.match(cards, /outcome==='outside'\)setUnopened\(String\(path\)\)/, 'only "outside" is said here');
  assert.match(cards, /h\('code', *null, *unopened\)/, 'the path is code');
  // the old copy pointed at a sidebar that cannot open the file either
  assert.doesNotMatch(cards + read('chat.js') + read('zh.js') + read('en.js'), /pathUnavailable/);
  assert.doesNotMatch(zh['acp.pathOutsideWorkspace'] + zh['acp.pathOutsideWorkspaceWhy'], /侧边栏浏览/);
  // both locales, and the sentence reads with the path in the middle
  for (const [table, before, after] of [[zh, zh['acp.pathOutsideWorkspace'], zh['acp.pathOutsideWorkspaceWhy']], [en, en['acp.pathOutsideWorkspace'], en['acp.pathOutsideWorkspaceWhy']]]) {
    assert.ok(before && after);
    assert.doesNotMatch(before + after, /\{path\}/, 'no placeholder: the path is an element');
  }
  assert.match(zh['acp.pathOutsideWorkspace'], /：$/);
  assert.match(en['acp.pathOutsideWorkspace'], /: $/);
});

test('the notice style is a neighbour of the tool error detail, uses only native tokens, and wraps a long path', () => {
  const css = read('native-tool-row.css');
  assert.match(css, /\.rssh-tool-unopened \{[^}]*display: flex/);
  assert.match(css, /\.rssh-tool-unopened > svg \{[^}]*color: var\(--dsw-alias-state-warn-label\)/);
  assert.match(css, /\.rssh-tool-unopened > span \{[^}]*overflow-wrap: anywhere/);
  assert.match(css, /\.rssh-tool-unopened code \{[^}]*overflow-wrap: anywhere/);
  const block = css.slice(css.indexOf('/* A path that could not be opened'), css.indexOf('/* Compact mode'));
  for (const token of block.match(/var\(--[a-z0-9-]+/g) || []) assert.match(token, /^var\(--dsw-/, 'only native tokens: ' + token);
});
