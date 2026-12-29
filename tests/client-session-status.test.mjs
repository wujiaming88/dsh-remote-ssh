import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';
import {SessionStatusStore} from '../src/client/session-status-store.js';
import {CompletionReceipts} from '../src/client/session-completion.js';

const source = readFileSync(new URL('../src/client/session-status.js', import.meta.url), 'utf8');
const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
function exported(name) {
  const declaration = ast.body.find(node => node.type === 'ExportNamedDeclaration'
    && (node.declaration?.id?.name === name || node.declaration?.declarations?.some(item => item.id.name === name)))?.declaration;
  assert.ok(declaration, `missing export ${name}`);
  return source.slice(declaration.start, declaration.end);
}
// Exercise the actual pure mapper and registration closure, not a React/DOM mock.
const presentation = new Function(`${exported('sessionStatusPresentation')}\nreturn sessionStatusPresentation;`)();
const messages = new Function(`${exported('messages')}\nreturn messages;`)();
const entry = (status, extra = {}) => ({ sessionId: 'remote', status, ...extra });

const cases = [
  ['running', undefined, 'ongoing', 'running'],
  ['waiting', 'permission', 'warning', 'permission'],
  ['waiting', 'elicitation', 'warning', 'elicitation'],
  ['waiting', undefined, 'warning', 'waiting'],
  ['waiting', 'future-interaction', 'warning', 'waiting'],
  ['error', undefined, 'error', 'error'],
  ['completed', undefined, 'done', 'completed'],
  ['unknown', undefined, 'warning', 'unknown'],
];

test('remote status mapping preserves waiting reasons and terminal distinctions', () => {
  for (const [status, waitingFor, state, label] of cases) {
    assert.deepEqual(presentation(entry(status, { waitingFor, completionUnread:status==='completed' }), 'remote'), {
      state, label: `sessionStatus.${label}`,
    });
  }
});

test('read completions and completions without a confirmed unread identity have no glyph',()=>{
  for(const completionUnread of [false,undefined,null,1,'true'])assert.equal(presentation(entry('completed',{completionUnread}),'remote'),null);
  assert.equal(presentation(entry('completed',{completionUnread:true}),'remote').state,'done');
});

test('idle, stopped, disconnected and future states never leave an empty-circle placeholder; an unknown report is stated',()=>{
  for(const status of ['idle','stopped','disconnected','future-status']){
    assert.equal(presentation(entry(status),'remote'),null);
    assert.equal(presentation(entry(status,{completionUnread:true}),'remote'),null);
  }
  assert.deepEqual(presentation(entry('unknown'),'remote'),{state:'warning',label:'sessionStatus.unknown'});
});

test('view acknowledgement removes the glyph entirely and the next unseen completion restores green',()=>{
  const store=new SessionStatusStore({receipts:new CompletionReceipts({storage:()=>null})});
  const complete=id=>store.receive({type:'upsert',session:entry('completed',{completionId:id.repeat(64)})});
  const glyph=()=>presentation(store.getSnapshot().byId.remote,'remote');
  complete('a');assert.equal(glyph().state,'done');
  const leave=store.watchView('remote',()=>true);
  assert.equal(glyph(),null);assert.equal(store.getSnapshot().byId.remote.status,'completed');
  leave();complete('a');assert.equal(glyph(),null);
  complete('b');assert.equal(glyph().state,'done');store.dispose();
});

test('local, unavailable and mismatched rows never borrow the selected remote state', () => {
  for (const missing of [undefined, null, false, {}]) assert.equal(presentation(missing, 'local'), null);
  assert.equal(presentation(entry('running'), 'local'), null);
  assert.equal(presentation(entry('running'), ''), null);
  assert.equal(presentation({ status: 'running' }, 'local'), null);
  assert.equal(presentation(entry('running', { sessionId: 'other' }), 'remote'), null);
});

test('lost overview becomes unknown instead of retaining a spinner or claiming completion', () => {
  assert.equal(presentation(entry('running'), 'remote').state, 'ongoing');
  assert.deepEqual(presentation(entry('unknown', { waitingFor: 'permission' }), 'remote'), { state: 'warning', label: 'sessionStatus.unknown' });
  // Authorization reset clears the entry rather than presenting unknown local rows.
  assert.equal(presentation(undefined, 'remote'), null);
});

test('every status has distinct Chinese and English remote-specific accessible copy', () => {
  const labels = new Set(cases.map(value => `sessionStatus.${value[3]}`));
  assert.deepEqual(Object.keys(messages.zh).sort(), [...labels].sort());
  assert.deepEqual(Object.keys(messages.en).sort(), [...labels].sort());
  for (const key of labels) {
    assert.match(messages.zh[key], /^远端/);
    assert.match(messages.en[key], /^Remote session/);
  }
  assert.equal(new Set(Object.values(messages.zh)).size, labels.size);
  assert.equal(new Set(Object.values(messages.en)).size, labels.size);
});

test('registration is declaration-aware, reads the one overview, and offers the row\u2019s head and its hover card each one seat', () => {
  const store = { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} };
  const components = { RemoteSessionStatus: () => { throw Error('No renderer is invoked by these tests'); }, RemoteSessionHoverStatus: () => { throw Error('No renderer is invoked by these tests'); } };
  const install = new Function('NAMESPACE', 'RemoteSessionStatus', 'RemoteSessionHoverStatus', 'guarded',
    `${exported('installSessionStatus')}\nreturn installSessionStatus;`)('namespace', components.RemoteSessionStatus, components.RemoteSessionHoverStatus, value => value);
  const callbacks = {}, options = {}, registered = {}; let disposed = 0;
  const unregister = () => { disposed++; };
  const ctx = { slots: {
    inject(name, run) { assert.ok(['sidebar.session.row.leading', 'sidebar.session.row.hover'].includes(name), name); callbacks[name] = run; return `declaration-lifetime:${name}`; },
    register(value, implementation) { assert.ok(value.name in callbacks, 'registered under a declaration that was made: ' + value.name); options[value.name] = value; registered[value.name] = implementation; return unregister; },
  } };
  assert.deepEqual(install(ctx, store), ['declaration-lifetime:sidebar.session.row.leading', 'declaration-lifetime:sidebar.session.row.hover']);
  assert.deepEqual(Object.keys(options), [], 'Wait for the owner\u2019s public slot declarations.');
  assert.equal(registered['sidebar.session.row.leading'], undefined, 'nothing is registered before its declaration is run');
  const disposes = Object.values(callbacks).map(callback => callback());
  // The head of the row: the mark and the status, as before.
  assert.equal(options['sidebar.session.row.leading'].name, 'sidebar.session.row.leading');
  assert.equal(options['sidebar.session.row.leading'].id, 'remote-ssh.status');
  // The row's hover card: one line with the remote Session's state, in the seat the app's card keeps between its time and its own status lines
  // (DSH 0.3.0-rc.1 dsh-client-ui-workspace/src/client/rows/Rows.tsx:405).
  assert.equal(options['sidebar.session.row.hover'].name, 'sidebar.session.row.hover');
  assert.equal(options['sidebar.session.row.hover'].id, 'remote-ssh.hover-status');
  for (const name of Object.keys(options)) {
    assert.equal(options[name].order, 0);
    assert.equal(options[name].locale, 'namespace');
    assert.equal(options[name].inject().hooks.remoteSessionStatuses, store, name + ' reads the one overview');
    assert.equal(options[name].inject().hooks.remoteSessionStatuses, store);
  }
  assert.equal(registered['sidebar.session.row.leading'], components.RemoteSessionStatus);
  assert.equal(registered['sidebar.session.row.hover'], components.RemoteSessionHoverStatus);
  assert.deepEqual(disposes, [unregister, unregister]);
  disposes.forEach(dispose => dispose()); assert.equal(disposed, 2);
  assert.deepEqual(Object.values(callbacks).map(callback => callback()), [unregister, unregister], 'Re-register when the owner declaration returns.');
});

test('component uses owned themed status glyphs with textual accessible status', () => {
  const imports = ast.body.filter(node => node.type === 'ImportDeclaration');
  assert.deepEqual(imports.map(node=>node.source.value), ['./guard.js','./shared.js','./agent-mark.js','./agent-icon.js']);
  const css=readFileSync(new URL('../src/client/styles.css',import.meta.url),'utf8');
  assert.match(css,/\.rssh-session-status-dot \{ width: 10px; height: 10px/);
  assert.match(css,/\.rssh-session-status-dot\[data-state=ongoing\] \{ width: 14px; height: 14px/);
  assert.doesNotMatch(css,/\.rssh-session-status-dot\[data-state=idle\]/);
  // The box of an Agent's mark and the status at its corner fit the 16 px cell the Sidebar gives a row, and nothing is styled by the app's own names.
  const box=/^\.rssh-session-agent \{([^}]*)\}$/m.exec(css);
  assert.ok(box,'the box of a mark beside a status has a rule of its own');
  assert.match(box[1],/width: 16px; height: 20px;/,'no wider than the cell');assert.match(box[1],/display: inline-flex; align-items: center; justify-content: center;/);
  const corner=/^\.rssh-session-agent-dot \{([^}]*)\}$/m.exec(css);
  assert.ok(corner,'the status at the corner of a mark has a rule of its own');
  assert.match(corner[1],/position: absolute; right: 0; bottom: 0;/);assert.doesNotMatch(corner[1],/width|height|left|top/,'its size is the dot\u2019s own, and it stays inside the cell');
  assert.doesNotMatch(css,/\.rssh-agent-title-icon|_title_|data-row-key/,'nothing is styled by the app\u2019s row or title any more');
  // The line the hover card adds is styled by the app's own rule for its status lines (Rows.module.css .hoverStatus), by value.
  const hoverLine=/^\.rssh-hover-status \{([^}]*)\}$/m.exec(css);
  assert.ok(hoverLine,'the hover card\u2019s line has a rule of its own');
  assert.match(hoverLine[1],/display: flex; align-items: center; gap: 8px; font-size: 12px; line-height: 20px; color: var\(--dsw-alias-hovercard-label-tertiary\);/);
  assert.match(css,/COPY: DSH 0\.3\.0-rc\.1 dsh-client-ui-workspace\/src\/client\/rows\/Rows\.module\.css \(SHA-256 60baf8d434011aa1916bed90c8e6fd2d6972a12410eeada55181008c2cf8045b\), \.hoverStatus:/);
  const hover = exported('RemoteSessionHoverStatus');
  assert.match(hover,/useRemoteSessionStatuses\(snapshot => snapshot\.byId\[sessionId\]\)/,'reads the one overview, as the head does');
  assert.match(hover,/const presentation = sessionStatusPresentation\(entry, sessionId\);\n  if \(!presentation\) return null;/,'and states what the head states, or nothing');
  assert.match(hover,/h\('div', \{ className: 'rssh-hover-status', 'data-remote-status': presentation\.state \}, h\(ui\.StateDot, \{ state: presentation\.state \}\), h\('span', null, t\(presentation\.label\)\)\)/,'the app\u2019s dot, then its word as text — as the app\u2019s own lines are drawn');
  assert.doesNotMatch(hover,/style:|onClick:|tabIndex:|role:/,'nothing to act on: a line of a card');
  const component = exported('RemoteSessionStatus');
  assert.match(component, /useRemoteSessionStatuses\(snapshot => snapshot\.byId\[sessionId\]\)/);
  assert.match(component, /const agent = sessionAgentPresentation\(entry, sessionId\)/);
  assert.match(component, /t\(presentation\.label\)/);
  assert.match(component, /role: 'img', title: label, 'aria-label': label/);
  assert.match(component, /h\(ui\.StateDot, \{ state: presentation\.state, className: 'rssh-session-status-dot' \}\)/);
  assert.match(component, /h\(ui\.StateDot, \{ state: presentation\.state, size: CORNER_DOT, className: 'rssh-session-agent-dot' \}\)/);
  assert.match(source, /const CORNER_DOT = 10;/,'small enough to sit at the corner of a 16 px mark');
  assert.doesNotMatch(component, /style:|onClick:|tabIndex:/);
});

test('the Agent presentation names only a Host-confirmed entry of this very Session whose Agent has a known mark', () => {
  // The mark lookup is the one the controls of the page use (agent-icon.js); it is handed in as the component's module has it.
  const agent = new Function('agentMark', `${exported('sessionAgentPresentation')}\nreturn sessionAgentPresentation;`)(name => ['claude','codex','pi','traecli','hermes'].includes(name) ? 'mask' : '');
  for (const name of ['claude','codex','pi','traecli','hermes']) assert.deepEqual(agent({ sessionId: 'remote', agent: name }, 'remote'), { agent: name });
  for (const none of [undefined, null, false, {}, { sessionId: 'other', agent: 'claude' }, { agent: 'claude' }, { sessionId: 'remote', agent: 'unknown' }])
    assert.equal(agent(none, 'remote'), null);
  assert.equal(agent({ sessionId: 'remote', agent: 'claude' }, ''), null);
});

test('decoration does not open streams, retain sessions, mutate native state, search the app\u2019s rows or invent replacement slots', () => {
  assert.deepEqual(ast.body.filter(node => node.type === 'ImportDeclaration').map(node => node.source.value), [
    './guard.js',
    './shared.js',
    './agent-mark.js',
    './agent-icon.js',
  ]);
  assert.doesNotMatch(source, /sidebar\.session\.row\.(?:trailing|status)|useSessionStatus|useSessions|useProjection|ctx\.sessions/);
  assert.doesNotMatch(source, /\.binding\(|\.retain\(|\.observeRunning\(|markSeen|fetch\(|EventSource|SessionClient|setInterval|document\.|localStorage|MutationObserver|querySelector|closest\(/);
});
