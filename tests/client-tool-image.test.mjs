// Opening a file from a tool row. Three layers, each pinned where it can break
// quietly: the proof the row carries, the URL the browser fetches, and what the
// pane does with the outcome. Pure model functions are called directly; the
// components are checked on their source and AST, as React is a Host peer here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';
import { toolImageSource, toolImageCandidate, isToolImageSource } from '../src/client/output-image-model.js';
import { safeImagePreviewURL } from '../src/client/attachments-model.js';
import { initialState, reduceEvent } from '../src/client/events.js';
import zh from '../src/client/zh.js';
import en from '../src/client/en.js';

const read = name => readFileSync(new URL('../src/client/' + name, import.meta.url), 'utf8');
import { locationLine } from '../src/client/tool-header-model.js';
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

test('the URL the row builds is admitted by the tool-image viewer, and by nothing else', () => {
  const source = toolImageSource(proof, '/tmp/v2_card2.png');
  const origin = 'https://harness.example';
  assert.equal(isToolImageSource(source.src, origin), true);
  // The sent-image viewer's whitelist is NOT the gate for this route. Extending
  // it was a wrong turn: it admits Blob URLs and the message-image route, and a
  // tool-image URL is neither. It must keep refusing.
  assert.equal(safeImagePreviewURL(source.src, origin), null);
});

test('the tool-image viewer admits only a URL this channel built', () => {
  const origin = 'https://harness.example';
  const good = toolImageSource(proof, '/tmp/v2_card2.png').src;
  assert.equal(isToolImageSource(origin + good, origin), true);
  assert.equal(isToolImageSource(good, origin), true);
  const refused = [
    'https://external.example' + good,            // another origin
    'http://harness.example' + good,              // scheme downgrade
    good + '&extra=1',                            // an extra field
    good.replace('seq=666513', 'seq=0'),          // event sequences start at 1
    good.replace('seq=666513', 'seq=01'),
    good.replace('toolCallId=call_ug315f9jjg7e0fvq9jbv9sv3', 'toolCallId='),
    good.replace('sourceSessionId=01a236c5&', ''),// one field short
    good.replace(/href=[^&]*/, 'href=%2Ftmp%2Fnotes.txt'), // not an image
    good.replace(/href=[^&]*/, 'href=http%3A%2F%2Fx%2Fa.png'), // a URL, not a path
    good + '#fragment',
    good.replace('/tool-image?', '/output-image?'),          // the sibling route
    good.replace('/tool-image?', '/message-image?'),
    '/api/other' + good,
    'data:image/png;base64,AAAA', 'blob:unowned', 'javascript:alert(1)', '', null, undefined, 0,
    'x'.repeat(9000),
  ];
  for (const input of refused) assert.equal(isToolImageSource(input, origin), false, String(input).slice(0, 90));
});

test('the viewer puts its <img> on the route inside the native Modal shell', () => {
  const src = read('attachments.js');
  const ast = parse(src, { ecmaVersion: 'latest', sourceType: 'module' });
  const fn = ast.body.find(n => n.type === 'ExportNamedDeclaration' && n.declaration?.id?.name === 'ToolImagePreview').declaration;
  const body = src.slice(fn.start, fn.end);
  assert.match(body, /h\(ui\.Modal,/, 'the native shell: Escape, focus, backdrop');
  assert.match(body, /isToolImageSource\(src\)\?src:null/, 'its own source rule');
  assert.doesNotMatch(body, /safeImagePreviewURL/, 'not the sent-image whitelist');
  assert.match(body, /failed\?h\(\x27p\x27,\{role:\x27status\x27\}/, 'fail closed, said as a status');
  assert.match(body, /h\(\x27img\x27,\{src:safeSource/, 'the img gets the route URL directly');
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
  // The line a tool named with the file goes after the proof: the path and the proof are as they were, and a location that
  // names no line a file has passes none on.
  assert.match(body, /const openOutput=\(path,line\)=>\{[\s\S]*?props\.onOpenOutput\?\.\(path,props\.toolProof,line\)/);
  // and openOutput is what both the header link and the location buttons use
  assert.match(body, /onOpenOutput: *props\.onOpenOutput&&openOutput/);
  assert.match(body, /onClick: *\(\)=>openOutput\(String\(loc\.path\|\|''\),locationLine\(loc\)\)/);
  assert.deepEqual([locationLine({ line: 12 }), locationLine({ line: 0 }), locationLine({})], [12, undefined, undefined], 'a line is passed on only when it is one a file has');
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

test('the pane opens an image first, and sends a text path outside the workspace to the in-conversation preview', () => {
  const src = read('chat.js');
  const ast = parse(src, { ecmaVersion: 'latest', sourceType: 'module' });
  const pane = ast.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === 'ConnectedChatPane').body;
  let fn;
  (function walk(n) { if (!n || typeof n !== 'object') return; if (n.type === 'FunctionDeclaration' && n.id.name === 'openFile') fn = n; for (const v of Object.values(n)) { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') walk(v); } })(pane);
  assert.ok(fn, 'openFile is declared in the pane');
  assert.equal(fn.params.length, 3, 'openFile(path, proof, line): the line a tool named with the file comes after the proof');
  const body = src.slice(fn.body.start, fn.body.end);
  // 1. the image channel is taken before anything else, and needs a proof
  const imageAt = body.indexOf('toolImageSource(proof'), backendAt = body.indexOf("api('sessionBackend'");
  assert.ok(imageAt > -1 && imageAt < backendAt, 'the image is decided before the workspace lookup');
  assert.match(body, /if\(source\)\{setToolImage\(/);
  // 2. the outcomes; an outside text path is now opened here, not refused at the row
  assert.match(body, /return 'image'/); assert.match(body, /return 'opened'/); assert.match(body, /return 'unavailable'/);
  assert.doesNotMatch(body, /return 'outside'/, 'an outside path is no longer an error outcome');
  assert.match(body, /setOutsideFile\(\{path: relative, line\}\);\s*return 'opened'/, 'it opens in the conversation itself, at the line named with it');
  assert.match(src, /const \[outsideFile,setOutsideFile\]=React\.useState\(null\)/);
  assert.match(src, /outsideFile \? h\(OutsideFilePreview, \{sessionId: sid, path: outsideFile\.path, line: outsideFile\.line, t, onClose: \(\) => setOutsideFile\(null\)\}\)/);
  // 3. the old path is intact: an absolute path is made relative to the canonical root
  assert.match(body, /result\.canonicalRemotePath\?\.replace\(\/\\\/\$\/, ''\)/);
  assert.match(body, /relative\.slice\(root\.length \+ 1\)/);
  assert.match(body, /openRemoteFile\(relative,\s*line\)/, 'the file is opened at the line named with it');
  // 4. the outside branch is not a banner failure, as before; the new dialog is the way it opens.
  const outsideBranch = body.slice(body.indexOf("relative.startsWith('/')"), body.indexOf('openRemoteFile(relative, line)'));
  assert.doesNotMatch(outsideBranch, /setError/);
});

test('a proof is assembled only for a root Session\'s own read tool, never a nested agent\'s or a write', () => {
  const src = read('transcript.js');
  assert.match(src, /attachmentContext&&item\.tool\?\.kind==='read'&&!ancestors\.length&&\(!item\.rootSessionId\|\|item\.rootSessionId===item\.sessionId\)&&item\.callSeq&&item\.callGeneration\?\{/);
  assert.match(src, /generation: *item\.callGeneration, *seq: *item\.callSeq, *toolCallId: *item\.tool\.toolCallId, *sourceSessionId: *item\.tool\.sessionId\}:null/);
  assert.doesNotMatch(src, /seq: *item\.tool\.seq/, 'the last update\'s seq is not the proof');
});

test('the proof names the opening tool_call even when tool.seq is the last update\'s, so an update\'s locations yield a preview URL', () => {
  const step = (state, event) => reduceEvent(state, event);
  const base = { generation: 'g1', sessionId: 'agent-1', toolCallId: 'call-a' };
  let state = step(initialState(), { ...base, seq: 10, type: 'tool_call', kind: 'read', title: 'Read File', status: 'pending', locations: [] });
  state = step(state, { ...base, seq: 11, type: 'tool_call_update', title: 'Read /tmp/diagram/line-a.png', locations: [{ path: '/tmp/diagram/line-a.png', line: 1 }] });
  state = step(state, { ...base, seq: 12, type: 'tool_call_update', status: 'completed' });
  const [item] = state.items;
  assert.equal(item.tool.seq, 12, 'tool.seq still follows the last frame, as the rest of the row reads it');
  assert.equal(item.callSeq, 10, 'the opening call keeps its own seq');
  assert.equal(item.callGeneration, 'g1');
  assert.deepEqual(item.tool.locations, [{ path: '/tmp/diagram/line-a.png', line: 1 }], 'the merged locations are the update\'s');
  // What transcript.js builds for this item: generation from callGeneration, seq from callSeq.
  const source = toolImageSource({ id: 'acp-1', dshSessionId: 'dsh-1', generation: item.callGeneration, seq: item.callSeq,
    toolCallId: item.tool.toolCallId, sourceSessionId: item.tool.sessionId }, item.tool.locations[0].path);
  assert.ok(source, 'the update\'s path yields a preview URL');
  assert.equal(new URL(source.src, 'http://x').searchParams.get('seq'), '10', 'naming the opening tool_call, not the update');
  assert.equal(new URL(source.src, 'http://x').searchParams.get('generation'), 'g1');
  // An item first seen at an update (a history page starting mid-call) has no opening call to name.
  const mid = step(initialState(), { ...base, seq: 20, type: 'tool_call_update', locations: [{ path: '/tmp/diagram/line-a.png' }] });
  assert.equal(mid.items[0].tool.seq, 20);
  assert.equal(mid.items[0].callSeq, undefined, 'no proof is assembled without the opening tool_call');
  assert.equal(mid.items[0].callGeneration, undefined);
});

test('a path outside the workspace is said beside the row, in code, as a status — and the banner string is gone', () => {
  const cards = read('cards.js');
  assert.match(cards, /className:'rssh-tool-unopened', *role:'status'/);
  assert.match(cards, /setUnopened\(null\)/, 'a new click clears the previous notice');
  // Asked for by a click, an output that could not be opened is said too — before, that click did nothing, without a word.
  assert.match(cards, /outcome==='outside'\)\{setUnopened\(String\(path\)\);setOpened\(true\);\}/, 'a path outside the workspace is said here, and the details open for it');
  assert.match(cards, /catch\(error\)\{sayOpenFailure\(error\);return;\}/, 'and so is an opening that threw');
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
  // Native tokens, and the app's own code font, which its theme names (dsh-client-ui-theme/src/styles/base.css).
  for (const token of block.match(/var\(--[a-z0-9-]+/g) || []) assert.match(token, /^var\(--(?:dsw-|ds-font-family-code|dsh-font-family-code)/, 'only native tokens: ' + token);
});
