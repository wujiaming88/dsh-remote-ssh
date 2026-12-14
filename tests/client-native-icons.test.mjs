import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parse } from 'acorn';

const source = readFileSync(new URL('../src/client/native-icons.js', import.meta.url), 'utf8');
const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
function staticValue(node) {
  if (node.type === 'Literal') return node.value;
  if (node.type === 'ArrayExpression') return node.elements.map(staticValue);
  if (node.type === 'ObjectExpression') return Object.fromEntries(node.properties.map(property => [property.key.value ?? property.key.name, staticValue(property.value)]));
  throw new Error('Non-static icon data: ' + node.type);
}
function exportedLiteral(name) {
  const declaration = ast.body.find(node => node.type === 'ExportNamedDeclaration' && node.declaration?.declarations?.[0]?.id.name === name).declaration.declarations[0];
  return staticValue(declaration.init.type === 'CallExpression' ? declaration.init.arguments[0] : declaration.init);
}
const data = exportedLiteral('NATIVE_ICON_DATA');
const sources = exportedLiteral('NATIVE_ICON_SOURCES');
function walk(node, visit) {
  visit(node);
  node[2].forEach(child => walk(child, visit));
}

// Tests inspect syntax and plain SVG data only. No React/DOM emulation, bundle
// execution, or connected-page access is used.

const required = ['queue', 'send', 'stop', 'spinner', 'add', 'plus', 'close', 'remove', 'chevron-down', 'chevron-right', 'chevron-up', 'folder', 'folder-open', 'sidebar', 'file', 'code', 'image', 'copy', 'check', 'wrap', 'nowrap', 'tool', 'process', 'agent', 'subagent', 'state-check', 'plan', 'message', 'native', 'source', 'thought', 'lightbulb', 'running', 'clock', 'pause', 'refresh', 'upload', 'download', 'more', 'warning', 'shield', 'permission', 'usage', 'stats', 'activity', 'skill', 'command', 'new-session', 'host-cpu', 'host-memory', 'host-disk'];

// The roles whose glyph is NOT a DSH symbol. Each must say where it is from
// and under what licence, because the table's default promise is "copied native
// geometry" and these are the exceptions.
const OPEN_SOURCE = ['command'];

test('all requested icon roles point to documented copied native shapes', () => {
  assert.equal(exportedLiteral('NATIVE_ICON_VERSION'), '0.3.0-rc.1');
  // The table was copied from the installed 0.3.0-rc.1 sources, so its identity is one digest per
  // file rather than the one bundle digest of the 0.2.2-rc.5 table. Every sprite glyph comes from
  // artwork.ts; the other six files are named by the roles that were copied from them.
  assert.deepEqual(exportedLiteral('NATIVE_ICON_SOURCE_SHA256'), {
    'dsh-client-ui-primitives/src/client/icons/artwork.ts': 'dd9a9be60f93882822562940f0236fb9ee253ae3c9712516d26d2fc316ec8edc',
    'dsh-client-ui-primitives/src/client/icons/shared-artwork.tsx': '69bcd3f9ff01213fc161e7971ef72b93ff9d02d429cca1d13254c5ecf177adc3',
    'dsh-client-ui-primitives/src/client/FileTypeIcon.tsx': 'f92e6ac71b25e3e6de9be891ae11274eb4eca9486cc0f2b6ddc20e5b76a29353',
    'dsh-client-ui-primitives/src/client/FishLogo.tsx': '284e14941ee40ecb3473f424866a2f9370fb28ecdb8e5f1bbd8b1af295e5ddeb',
    'dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx': 'bc481f0ffd6937ca7e68c53ea3ff331407ba9026ea29d8091d52c0c2c975f327',
    'dsh-client-ui-chat/src/client/chat/RunningWhaleTail.tsx': '0ddb0ab3819c0eb3b8a5ab96d8c3d5ada30771fa66d16e594faa5e552161905d',
  });
  // 59 before the conversation header took the app's new-conversation mark for its control and its stack mark for a host's memory.
  // 61 before the running line took the app's whale tail at rest for wherever its animated picture is not played.
  assert.equal(Object.keys(data).length, 62);
  // Roles and structures are counted separately: a role points at a structure,
  // and several roles may share one. Both counts were misreported once by
  // hand, so both are pinned.
  assert.equal(Object.keys(sources).length, 70);
  // every structure is reachable from some role, and no role dangles
  const pointed = new Set(Object.values(sources).map(source => source.key));
  for (const key of Object.keys(data)) assert.ok(pointed.has(key), 'unreferenced icon structure: ' + key);
  for (const role of required) {
    assert.ok(sources[role], role);
    assert.ok(data[sources[role].key], role);
    assert.ok(sources[role].symbol && sources[role].compiled, role);
    if (OPEN_SOURCE.includes(role)) {
      // a DSH source line would be a fiction here; a note naming origin and licence is required instead
      assert.match(sources[role].note, /NOT a DSH glyph/, role);
      assert.match(sources[role].note, /MIT/, role);
      assert.match(sources[role].note, /THIRD_PARTY_NOTICES\.md/, role);
    } else {
      assert.ok(sources[role].line, role);
    }
  }
  // The composer dock mirrors the native StatsPills roles: the activity pill
  // carries the gauge and the usage pill the database, never swapped.
  assert.equal(sources.activity.key, 'gauge-outline');
  assert.equal(sources.usage.key, 'database-outline');
  assert.match(sources.running.note, /Static native brand mark/);
  assert.match(sources.image.note, /neutral sheet-mark colors mapped/);
  assert.deepEqual(exportedLiteral('NATIVE_ICON_FALLBACKS'), {});
});

test('copied geometry and SVG structure retain their reviewed snapshot', () => {
  const {'queue-outline': queue, 'checklist-outline': checklist, 'browse-outline': read, 'api-outline': terminal, sparkle,
    'close-fill': close, 'composer-send': send, 'composer-stop': stop, 'composer-sending': sending, 'database-outline': database,
    'skill-outline': skill, 'bolt-fill': bolt, 'new-chat-outline': newChat, 'layers-outline': layers, 'whale-tail-at-rest': whale, ...previousShapes} = data;
  assert.ok(read && terminal && sparkle && close && send && stop && sending);
  // The two marks the conversation header took from the same release file are pinned path for path below; the rest keep
  // the hash they were reviewed under.
  assert.ok(newChat && layers);
  assert.ok(checklist && queue);
  // bolt-fill is the one open-source glyph: Radix Icons' lightning bolt
  // (@radix-ui/react-icons 1.3.2, MIT, Copyright (c) 2022 WorkOS), chosen for
  // the slash menu's command section. It is a 15x15 FILL, unlike every DSH
  // glyph here: no $stroke to scale, and one path whose data must stay verbatim
  // so the notice in THIRD_PARTY_NOTICES.md stays true of what is shipped.
  assert.ok(bolt);
  assert.equal(bolt[1].viewBox, '0 0 15 15');
  assert.equal(bolt[1].fill, 'none');
  assert.equal(bolt[1].strokeWidth, undefined, 'a fill has no stroke to scale');
  assert.equal(bolt[2].length, 1);
  assert.deepEqual(Object.keys(bolt[2][0][1]).sort(), ['d', 'fill']);
  assert.equal(bolt[2][0][1].fill, 'currentColor');
  assert.equal(bolt[2][0][1].d, 'M8.15623 0.136828C8.29885 0.0017736 8.5108 -0.038992 8.69627 0.0401498C8.90813 0.130807 9.03093 0.354826 8.99314 0.582135L8.08983 6.00004H12.4999C12.6893 6.00004 12.8625 6.10703 12.9472 6.2764C13.0318 6.44567 13.0137 6.64836 12.9003 6.79983L6.90039 14.7997C6.76218 14.984 6.51554 15.0503 6.30372 14.9599C6.09185 14.8692 5.96904 14.6452 6.00685 14.4179L6.91016 9H2.50005C2.31067 9 2.13749 8.89303 2.05279 8.72364C1.96818 8.55437 1.98625 8.35167 2.09967 8.20021L8.09959 0.200304L8.15623 0.136828ZM3.50004 8.00001H7.49999C7.64696 8.00001 7.78682 8.06464 7.88182 8.17677C7.9767 8.28885 8.01724 8.43718 7.99315 8.58204L7.33007 12.5586L11.4999 7.00003H7.49999C7.35302 7.00003 7.21316 6.93541 7.11816 6.82327C7.02329 6.71118 6.98274 6.56286 7.00683 6.418L7.66894 2.44051L3.50004 8.00001Z');
  // skill-outline is the native menu's own glyph for skills (ui-skill's
  // IconSkillOutlineRegular); it was lifted from the same published bundle for
  // the slash menu's skill section. Unlike the stroke-only icons beside it, it
  // mixes paints: the frame is a filled outline, the lines and star are stroked.
  // All four elements were verified byte-identical against that bundle.
  assert.ok(skill);
  // 0.3.0-rc.1 draws the same four paths in a box offset by a quarter unit (artwork.ts:105).
  assert.equal(skill[1].viewBox, '-.25 -.25 17 17');
  assert.equal(skill[2].length, 4);
  assert.deepEqual(skill[2].map(element => [element[0], element[1].fill ?? null, element[1].stroke ?? null]),
    [['path', null, 'currentColor'], ['path', null, 'currentColor'], ['path', 'currentColor', null], ['path', null, 'currentColor']]);
  assert.equal(skill[2][0][1].d, 'M4.57788 5.77124H10.7029');
  assert.equal(skill[2][1][1].d, 'M4.57788 8.89819H7.91879');
  assert.equal(skill[2][2][1].d, 'M12.1404 1.19446C12.9442 1.19446 13.6404 1.81999 13.6404 2.64465V8.89856H12.6404V2.64465C12.6404 2.42015 12.4411 2.19446 12.1404 2.19446H3.14038C2.83968 2.19446 2.64038 2.42015 2.64038 2.64465V13.0929C2.64082 13.3172 2.84001 13.5421 3.14038 13.5421H8.88159V14.5421H3.14038C2.33675 14.5421 1.6408 13.9172 1.64038 13.0929V2.64465C1.64038 1.81999 2.33651 1.19446 3.14038 1.19446H12.1404Z');
  assert.equal(skill[2][3][1].d, 'M12.0051 15.1056C12.0051 13.6395 10.8166 12.451 9.35059 12.451C10.8166 12.451 12.0051 11.2626 12.0051 9.79651C12.0051 11.2626 13.1936 12.451 14.6597 12.451C13.1936 12.451 12.0051 13.6395 12.0051 15.1056Z');
  // database-outline was lifted from the same published bundle for the usage
  // pill; its five paths were verified byte-identical against that bundle.
  assert.ok(database);
  assert.equal(database[1].viewBox, '0 0 16 16');
  assert.equal(database[2].length, 5);
  // The whale tail at rest is the drawing the app's own running line falls back to (the same release's
  // @deepseek-ai/dsh-client-ui-chat, chat/RunningWhaleTail.tsx:4): the one structure here that is not from the
  // frontend bundle, so its path is pinned by length and digest, and its stroke is the app's fixed 1.
  assert.ok(whale);
  assert.deepEqual(whale[1], {viewBox: '0 0 16 16', fill: 'none'});
  assert.deepEqual(whale[2].map(element => [element[0], element[1].fill ?? null, element[1].stroke ?? null, element[1].strokeWidth ?? null, element[2].length]),
    [['path', null, 'currentColor', 1, 0]]);
  assert.equal(whale[2][0][1].d.length, 547);
  assert.equal(createHash('sha256').update(whale[2][0][1].d).digest('hex'), '3bdd2c90f363ae2d124cfb35b6f31c3dafeb5caf48ab9b38de5b4972d754da7f');
  assert.equal(sources['running-tail'].key, 'whale-tail-at-rest');
  assert.match(sources.running.note, /not the animated Chat APNG/);
  assert.match(sources['running-tail'].note, /wherever its animated picture is not played/);
  assert.equal(database[2][0][1].d, 'M13.1967 5.1869C13.7232 4.77378 14.0003 4.30517 14.0001 3.82819C14.0003 3.3512 13.7232 2.88259 13.1967 2.46947C12.6702 2.05635 11.9128 1.71328 11.0006 1.47475C10.0885 1.23621 9.05371 1.11062 8.00039 1.1106C6.94707 1.11057 5.9123 1.23612 5.00009 1.47461C4.08742 1.71301 3.32948 2.05604 2.80249 2.46919C2.2755 2.88235 1.99805 3.35106 1.99805 3.82819C1.99805 4.30531 2.2755 4.77402 2.80249 5.18718C3.32948 5.60033 4.08742 5.94336 5.00009 6.18176C5.9123 6.42025 6.94707 6.5458 8.00039 6.54578C9.05371 6.54575 10.0885 6.42016 11.0006 6.18163C11.9128 5.94309 12.6702 5.60002 13.1967 5.1869Z');
  assert.equal(database[2][1][1].d, 'M2 3.80371V11.7848');
  assert.equal(database[2][2][1].d, 'M14 3.80371V11.7848');
  // The digest is of the 47 shapes not pinned one by one above, after every one of them was compared
  // with the installed 0.3.0-rc.1 source: 36 unchanged since 0.2.2-rc.5, and 11 that changed — the four
  // chevrons, plan, think and settings in their viewBox alone, and check-circle, clock, data and edit in
  // their paths (each of the eleven is also pinned in the 0.3.0-rc.1 test below).
  assert.equal(createHash('sha256').update(JSON.stringify(previousShapes)).digest('hex'), 'fa5240113d20d2982143a8b35087f154f390056903df56a975cf22e8e27d80f2');
  assert.equal(data['send-outline'][1].viewBox, '0 0 16 16');
  assert.equal(data['send-outline'][2][1][1].d, 'M7.97571 14.5732L8.02421 2.34139');
  assert.equal(data['plus-outline'][2][0][1].d, 'M8 2V14');
  assert.equal(data['reference-file'][2][0][1].d, 'M4.9375 5.90295H11.0625');
  assert.equal(data['fish-logo'][1].viewBox, '0 0 23.16 17.04');
  assert.equal(data['file-image'][2][2][1].transform, 'translate(14 16) scale(1.12) translate(-14 -16)');
});

test('queue glyph retains all native paths through the central icon boundary', () => {
  assert.equal(sources.queue.key, 'queue-outline');
  assert.match(sources.queue.symbol, /IconQueueOutlineRegular/);
  assert.equal(sources.queue.line, 98);
  assert.match(sources.queue.compiled, /dsh-client-ui-primitives src\/client\/icons\/artwork\.ts ICON_ARTWORK\['queue-outline'\]/);
  const icon = data['queue-outline'];
  assert.deepEqual(icon[1], {xmlns:'http://www.w3.org/2000/svg',viewBox:'0 0 16 16',fill:'none',strokeWidth:'$stroke'});
  assert.deepEqual(icon[2].map(node => node[1].d), [
    'M5 6.75H11',
    'M5 9H8',
    'M2.37067 11.2497C1.5872 9.89252 1.32042 8.29798 1.61945 6.7597C1.91847 5.22141 2.76317 3.84293 3.99801 2.87809C5.23285 1.91325 6.7747 1.427 8.33964 1.50888C9.90458 1.59076 11.3873 2.23526 12.5147 3.32369C13.6422 4.41232 14.3384 5.8717 14.4751 7.43304C14.6118 8.99438 14.1797 10.5525 13.2585 11.8205C12.3372 13.0885 10.9889 13.9809 9.4617 14.3334C8.18666 14.6277 6.8587 14.529 5.64964 14.0601C5.17095 13.8745 4.76937 13.4929 4.26509 13.3963C3.67389 13.2832 2.95232 13.5595 2.0377 14.3334',
  ]);
  assert.ok(icon[2].every(node => node[0] === 'path' && node[1].stroke === 'currentColor' && node[2].length === 0));
  const view = readFileSync(new URL('../src/client/native-queue-view.js', import.meta.url), 'utf8');
  assert.equal((view.match(/h\(NativeIcon,\{name:'queue',size:14\}\)/g)||[]).length, 2);
  assert.doesNotMatch(view, /h\(['"](?:svg|path)['"]|function QueueIcon/);
});

test('process groups use the copied native step list rather than a hash or completion glyph', () => {
  assert.equal(sources.process.key, 'checklist-outline');
  assert.notEqual(sources.process.key, sources.tool.key);
  assert.match(sources.process.symbol, /checklist-outline-regular/);
  const icon = data[sources.process.key];
  assert.equal(icon[1].fill, 'none');
  assert.equal(icon[1].viewBox, '0 0 16 16');
  assert.deepEqual(icon[2].map(node => node[1].d), [
    'M3.75 6.25C4.7165 6.25 5.5 5.4665 5.5 4.5C5.5 3.5335 4.7165 2.75 3.75 2.75C2.7835 2.75 2 3.5335 2 4.5C2 5.4665 2.7835 6.25 3.75 6.25Z',
    'M7.5 4.5H13.5',
    'M3.75 13.25C4.7165 13.25 5.5 12.4665 5.5 11.5C5.5 10.5335 4.7165 9.75 3.75 9.75C2.7835 9.75 2 10.5335 2 11.5C2 12.4665 2.7835 13.25 3.75 13.25Z',
    'M7.5 11.5H13.5',
  ]);
  assert.ok(icon[2].every(node => node[1].stroke === 'currentColor'));
});

test('process header uses native activity icons with a compact checklist fallback', () => {
  const transcript = readFileSync(new URL('../src/client/transcript.js', import.meta.url), 'utf8');
  const disclosure = readFileSync(new URL('../src/client/disclosure.js', import.meta.url), 'utf8');
  assert.match(transcript, /icon:h\(FlowIcon,\{kind:policy\.showProcessSummary\?PROCESS_ACTIVITY_ICONS\[iconActivity\]\|\|'tool':'process'\}\),\.\.\.presentation/);
  assert.match(transcript, /read:'read'.*search:'search'.*edit:'edit'/);
  assert.match(transcript, /commands:'terminal'.*subagents:'agent'.*plan:'plan'/);
  assert.match(disclosure, /name:'chevron-down',size:14,className:'rssh-disclosure-chevron'/);
  assert.equal(sources.tool.key, 'sparkle');
  assert.equal(sources.thought.key, 'think-outline');
});

test('tool variants use the exact native browse/api/edit/search/sparkle geometry', () => {
  assert.equal(sources.read.key, 'browse-outline');
  assert.equal(sources.terminal.key, 'api-outline');
  assert.equal(sources.edit.key, 'edit-outline');
  assert.equal(sources.search.key, 'search-outline');
  assert.equal(sources.tool.key, 'sparkle');
  assert.deepEqual(data['browse-outline'][2], data['reference-file'][2]);
  assert.deepEqual(data['api-outline'][2].map(node => node[1].d), ['M2 3L7 8L2 13', 'M9 13H14']);
  // The new-conversation mark the header's control draws is the app's own, path for path
  // (@deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, src/client/icons/artwork.ts:28).
  assert.deepEqual(data['new-chat-outline'][1], {xmlns:'http://www.w3.org/2000/svg',viewBox:'0 0 16 16',fill:'none',strokeWidth:'$stroke'});
  assert.deepEqual(data['new-chat-outline'][2].map(node => node[1].d), [
    'M2.37091 11.2501C1.58745 9.89288 1.32067 8.29835 1.61969 6.76006C1.91872 5.22177 2.76342 3.8433 3.99826 2.87846C5.2331 1.91362 6.77494 1.42737 8.33988 1.50925C9.90482 1.59113 11.3875 2.23562 12.5149 3.32406C13.6425 4.41269 14.3387 5.87206 14.4754 7.4334C14.612 8.99474 14.18 10.5529 13.2587 11.8209C12.3375 13.0888 10.9891 13.9813 9.46194 14.3337C8.18691 14.628 6.85895 14.5294 5.64989 14.0605C5.1712 13.8748 4.76962 13.4932 4.26534 13.3967C3.67413 13.2835 2.95257 13.5598 2.03794 14.3337',
    'M8 5V11',
    'M5 8H11']);
  // The stack mark the header draws for a host's memory is the app's own, path for path.
  assert.deepEqual(data['layers-outline'][1], {xmlns:'http://www.w3.org/2000/svg',viewBox:'0 0 16 16',fill:'none',strokeWidth:'$stroke',strokeLinecap:'round',strokeLinejoin:'round'});
  assert.deepEqual(data['layers-outline'][2].map(node => node[1].d), [
    'M8.481371 2.304371 a1.159971 1.159971 0 0 0-.962742 0 L2.547971 4.566371 a.580029 .580029 0 0 0 0 1.0614 l4.9764 2.267829 a1.159971 1.159971 0 0 0 .962829 0 l4.9764-2.262 a.580029 .580029 0 0 0 0-1.0614Z',
    'M2.199971 8 a.580029 .580029 0 0 0 .336429 .527829 l4.987971 2.267742 a1.159971 1.159971 0 0 0 .957 0 l4.9764-2.262 A.580029 .580029 0 0 0 13.800029 8',
    'M2.199971 10.899971 a.580029 .580029 0 0 0 .336429 .527829 l4.987971 2.267829 a1.159971 1.159971 0 0 0 .957 0 l4.9764-2.262 A.580029 .580029 0 0 0 13.800029 10.899971']);
  assert.equal(data.sparkle[2].length, 3);
  assert.equal(data.sparkle[2][0][1].d, 'M5.875 3C5.875 6.33333 7.54167 8 10.875 8C7.54167 8 5.875 9.66667 5.875 13C5.875 9.66667 4.20833 8 0.875 8C4.20833 8 5.875 6.33333 5.875 3Z');
  assert.ok(['read','terminal','edit','search','tool'].every(role => sources[role].key !== 'code-outline'));
});

test('composer glyphs retain InputBar inline geometry rather than toolbar aliases', () => {
  assert.equal(sources['composer-add'].key, 'plus-outline');
  assert.equal(sources['attachment-remove'].key, 'close-fill');
  assert.deepEqual(data['close-fill'][2].map(node => node[1].d), ['M3.5 3.5L12.5 12.5','M12.5 3.5L3.5 12.5']);
  assert.deepEqual(data['composer-stop'][2], [['rect', {x:'3',y:'3',width:'10',height:'10',rx:'3',fill:'currentColor'}, []]]);
  assert.notDeepEqual(data['composer-send'][2], data['send-outline'][2]);
  assert.match(data['composer-send'][2][0][1].d, /^M8\.3125 0\.980183/);
  assert.deepEqual(data['composer-sending'][2][0][1], {cx:'8',cy:'8',r:'6',fill:'none',stroke:'currentColor',strokeOpacity:'0.35',strokeWidth:'2'});
  assert.equal(data['composer-sending'][2][1][1].d, 'M8 2a6 6 0 0 1 6 6');
});

// The fourteen glyphs DSH 0.3.0-rc.1 draws differently from 0.2.2-rc.5, each compared with the installed
// source: @deepseek-ai/dsh-client-ui-primitives 0.3.0-rc.1, src/client/icons/artwork.ts (SHA-256 in
// NATIVE_ICON_SOURCE_SHA256), the glyph's line in ICON_ARTWORK given per shape, regular stroke. The
// viewBox is part of the copy: nine of the fourteen changed only there, and NativeIcon takes its
// width and height from it.
test('the fourteen glyphs that changed in DSH 0.3.0-rc.1 carry the new geometry', () => {
  const root = {xmlns: 'http://www.w3.org/2000/svg', fill: 'none', strokeWidth: '$stroke'};
  const stroke = (d, extra = {}) => ['path', {d, stroke: 'currentColor', ...extra}, []];
  const circle = ['circle', {cx: '8', cy: '8', r: '6.5', stroke: 'currentColor'}, []];
  const changed = ['api-outline', 'close-fill', 'chevron-down-outline', 'chevron-right-outline', 'chevron-up-outline', 'chevron-left-outline', 'check-circle-outline', 'plan-outline', 'think-outline', 'clock-outline', 'data-outline', 'settings-outline', 'edit-outline', 'skill-outline'];
  for (const key of changed) {
    const {viewBox, ...rest} = data[key][1];
    assert.deepEqual(rest, root, key);
    // The source puts vector-effect="non-scaling-stroke" on every stroked path; the plugin's table has never carried it.
    walk(data[key], ([, attributes]) => assert.equal(attributes.vectorEffect, undefined, key));
  }
  // viewBox only (lines 45, 39, 41, 43, 40, 115, 56, 33, 105): the paths are those of the 0.2.2-rc.5 table.
  for (const [key, viewBox] of [['close-fill', '1 1 14 14'], ['chevron-down-outline', '1 1 14 14'], ['chevron-right-outline', '1 1 14 14'], ['chevron-up-outline', '1 1 14 14'], ['chevron-left-outline', '1 1 14 14'], ['plan-outline', '.5 0 16 16'], ['think-outline', '.75 .75 14.5 14.5'], ['settings-outline', '.5 .5 15 15'], ['skill-outline', '-.25 -.25 17 17']]) {
    assert.equal(data[key][1].viewBox, viewBox, key);
  }
  // api-outline (line 83): the chevron reaches further and the line runs lower and longer.
  assert.equal(data['api-outline'][1].viewBox, '0 0 16 16');
  assert.deepEqual(data['api-outline'][2], [stroke('M2 3L7 8L2 13'), stroke('M9 13H14')]);
  // check-circle-outline (line 118): a stroked circle and a stroked tick, where 0.2.2-rc.5 filled both.
  assert.equal(data['check-circle-outline'][1].viewBox, '0 0 16 16');
  assert.deepEqual(data['check-circle-outline'][2], [circle, stroke('M4.5 8L7 10.5L11.5 6', {strokeLinejoin: 'round'})]);
  // clock-outline (line 95): a stroked circle and new hands.
  assert.equal(data['clock-outline'][1].viewBox, '0 0 16 16');
  assert.deepEqual(data['clock-outline'][2], [circle, stroke('M8 4V8.5L11 10')]);
  // data-outline (line 93): the cylinder is an ellipse and a stroked body; the gear is the one the
  // 0.2.2-rc.5 table already had (the same 1,473 characters), pinned by length and digest.
  assert.equal(data['data-outline'][1].viewBox, '0 0 16 16');
  const [top, body, gear] = data['data-outline'][2];
  assert.deepEqual([top, body], [['ellipse', {cx: '7', cy: '4', rx: '5.5', ry: '2', stroke: 'currentColor'}, []], stroke('M1.5 4V12C1.5 13.1 4 14 7 14H8.5M12.5 4V8M1.5 8C1.5 9.1 4 10 7 10H8.5')]);
  assert.deepEqual([gear[0], gear[1].stroke, gear[1].strokeMiterlimit], ['path', 'currentColor', '10']);
  assert.equal(gear[1].d.length, 1473);
  assert.equal(createHash('sha256').update(gear[1].d).digest('hex'), '477073074d2246f59803c9d9cca47f03025306c578cb5e9ebde60718f2684935');
  // edit-outline (line 55): the frame is an open stroked path, where 0.2.2-rc.5 filled a closed one; the pencil line is the same.
  assert.equal(data['edit-outline'][1].viewBox, '0 0 16 16');
  assert.deepEqual(data['edit-outline'][2], [stroke('M8.85596 2.19971H4.19971C3.09514 2.19971 2.19971 3.09514 2.19971 4.19971V11.8003C2.19971 12.9049 3.09514 13.8003 4.19971 13.8003H11.8003C12.9049 13.8003 13.8003 12.9049 13.8003 11.8003V7.89893'), stroke('M7.7849 8.23878L13.888 2.13574')]);
  // Every sprite role names the 0.3.0-rc.1 file and its glyph's line there, never the 0.2.2-rc.5 bundle.
  for (const [role, source] of Object.entries(sources)) {
    if (role === 'command') continue;
    assert.match(source.compiled, /@deepseek-ai\/dsh-client-ui-(primitives|conversation|chat) src\/client\//, role);
    assert.doesNotMatch(source.compiled, /index-Ciz7DZxv/, role);
  }
  assert.equal(sources['composer-send'].line, 593);
  assert.equal(sources['composer-stop'].line, 563);
  assert.equal(sources['composer-sending'].line, 586);
  assert.equal(sources.message.line, 14);
  assert.equal(sources.file.line, 54);
  assert.equal(sources.image.line, 224);
  assert.equal(sources['file-code'].line, 203);
  assert.equal(sources.running.line, 7);
  assert.equal(sources['running-tail'].line, 4);
});

test('static nodes contain SVG only, no native class dependency or executable markup', () => {
  const tags = new Set(['svg', 'g', 'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse', 'defs', 'mask', 'clipPath', 'linearGradient', 'radialGradient', 'stop']);
  for (const [name, icon] of Object.entries(data)) {
    assert.equal(icon[0], 'svg', name);
    // Four numbers; the origin may be offset or fractional (0.3.0-rc.1 draws nine glyphs that way).
    const [x, y, width, height] = icon[1].viewBox.split(/\s+/).map(Number);
    assert.ok([x, y, width, height].every(Number.isFinite) && width > 0 && height > 0, name + ': ' + icon[1].viewBox);
    walk(icon, ([tag, attributes, children]) => {
      assert.ok(tags.has(tag), name + ': ' + tag);
      assert.ok(Array.isArray(children));
      for (const [attribute, value] of Object.entries(attributes)) {
        assert.doesNotMatch(attribute, /^(?:on|dangerouslySetInnerHTML|className|style)/);
        if (typeof value === 'string') assert.doesNotMatch(value, /(?:javascript:|data:|--dsw-static-)/);
      }
    });
  }
  const imports = ast.body.filter(node => node.type === 'ImportDeclaration').map(node => node.source.value);
  assert.deepEqual(imports, ['react']);
  assert.doesNotMatch(source, /dangerouslySetInnerHTML|\.innerHTML\b|document\.|window\.|ReactDOM|require\(/);
  assert.doesNotMatch(source, /from ['"]@deepseek-ai\//);
});

test('component source contract preserves sizing, accessibility and unique local references', () => {
  const exported = ast.body.find(node => node.type === 'ExportNamedDeclaration' && node.declaration?.id?.name === 'NativeIcon');
  assert.equal(exported.declaration.type, 'FunctionDeclaration');
  const component = source.slice(exported.start, exported.end);
  assert.match(component, /size = 16, weight = 'regular'/);
  assert.match(component, /const instanceId = React\.useId\(\)/);
  assert.match(component, /weight === 'medium' \? 1\.3 : 1/);
  assert.match(component, /'aria-hidden': true, focusable: false, \.\.\.props/);
  assert.match(component, /width: size, height: size \* height \/ width/);
  assert.match(component, /throw new Error\('Unknown native icon: '/);
  assert.match(component, /'rssh-icon-' \+ instanceId\.replace/);
  const render = ast.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === 'renderNode');
  const rendering = source.slice(render.start, render.end);
  assert.match(rendering, /key === 'id'\) value = prefix \+ value/);
  assert.match(rendering, /'url\(#' \+ prefix \+ id \+ '\)'/);
  assert.match(rendering, /key === 'href' \|\| key === 'xlinkHref'/);
  assert.match(rendering, /value = '#' \+ prefix \+ value\.slice\(1\)/);
  assert.match(rendering, /React\.createElement\(tag/);
  assert.match(rendering, /renderNode\(child, prefix, stroke/);
});
