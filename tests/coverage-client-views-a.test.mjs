// Line coverage for the plugin's browser-side views that had little or none, from tests that check what a person
// gets: what is drawn, which callback fires with what, and what a model answers for data that is missing or odd.
// Nothing here is a call made only to run a line.
//
// What runs where. The models that need no page (the sidebar's placement rules, the running tail's clock, the
// completion receipts) are tested under any node. The views are rendered into a real DOM with React and used
// like a person uses them, which needs two things this repository does not depend on, given by two variables:
//   DSH_UI_DEPS        a directory whose node_modules hold react, react-dom and jsdom
//   DSH_INSTALL_DIR    the DSH installation its own packages are resolved from
// and the DSH's own Electron as the runtime (ELECTRON_RUN_AS_NODE=1), as the app runs them. Under plain node the
// rendered tests are skipped — or, with DSH_NODE_EXECUTABLE naming that Electron, run there and checked here.

import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('coverage-client-views-a.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { openSidebar, isShown, sideBySideWidth, surfaceOptions, openSurface, toggleFiles, SIDE_BY_SIDE_COLUMN } from '../src/client/sidebar-placement.js';
import { runningTailPresentation, formatTurnElapsed, subscribeRunningClock } from '../src/client/running-tail-model.js';
import { CompletionReceipts, validCompletionId, foregroundConversation, watchSessionCompletion } from '../src/client/session-completion.js';

const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
const uiDeps = process.env.DSH_UI_DEPS ? realpathSync(process.env.DSH_UI_DEPS) : '';
if (installed && uiDeps) registerHooks({
  // React and the DOM come from the directory named; DSH's own packages from the installation, as the other Host tests do.
  resolve(specifier, context, next) {
    if (specifier.endsWith('.css')) return next(specifier, context);
    if (/^(react|react-dom|scheduler)(\/|$)/.test(specifier)) return next(specifier, { ...context, parentURL: pathToFileURL(join(uiDeps, 'package.json')).href });
    return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
  },
  // A style sheet has nothing to give a test; the app loads them separately too.
  load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default "";', shortCircuit: true } : next(url, context); },
});
// The app's interface primitives, which the page asks for by name while it runs (src/client/ui-primitives.js): answered with the
// real package, after the hooks above so that it answers first (tests/helpers/ui-primitives.mjs). Nothing is loaded until a module asks.
if (installed && uiDeps) (await import('./helpers/ui-primitives.mjs')).installUiPrimitives();

// Run with some page globals replaced, and put back exactly as they were — whether that was a value or nothing.
function withGlobals(values, run) {
  const before = Object.fromEntries(Object.keys(values).map(key => [key, globalThis[key]]));
  Object.assign(globalThis, values);
  try { return run(); } finally {
    for (const [key, value] of Object.entries(before)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; }
  }
}

// ---- sidebar-placement.js -----------------------------------------------------------------------------------------

// A page's querySelector for the attribute selectors the plugin asks for: every attribute must be present (and
// equal, where a value is given). The marks are plain properties on stand-in elements.
const page = (...elements) => ({
  querySelector(selector) {
    const wanted = [...selector.matchAll(/\[([^\]=]+)(?:=["']?([^"'[\]]+)["']?)?\]/g)].map(([, name, value]) => [name, value]);
    return elements.find(element => wanted.every(([name, value]) => name in element && (value === undefined || String(element[name]) === value))) || null;
  },
});
const laid = () => ({ getClientRects: () => [{}] });          // an element on screen has layout boxes
const notLaid = () => ({ getClientRects: () => [] });         // one that is not laid out has none
const sidebar = clientWidth => ({ clientWidth });

test('the open sidebar is the one marked both with its session and as open; a folded sidebar is not found', () => {
  const open = { 'data-sidebar-right-session': 's1', 'data-sidebar-right-open': '' };
  const folded = { 'data-sidebar-right-session': 's1' };
  assert.equal(openSidebar(page(folded, open)), open);
  assert.equal(openSidebar(page(folded)), null, 'a sidebar without the open mark is folded, and is not returned');
  assert.equal(openSidebar(page()), null);
  assert.equal(openSidebar(null), null);
  assert.equal(openSidebar(undefined), null);
});

test('a surface is shown only when it has layout boxes', () => {
  assert.equal(isShown(null), false);
  assert.equal(isShown(undefined), false);
  assert.equal(isShown(notLaid()), false);
  assert.equal(isShown(laid()), true);
});

test('a surface goes beside the other only when the sidebar is as wide as two readable columns', () => {
  assert.equal(SIDE_BY_SIDE_COLUMN, 360);
  assert.equal(sideBySideWidth(), 720);
  assert.equal(sideBySideWidth(300), 600);
  assert.deepEqual(surfaceOptions({ sidebar: sidebar(720), showing: laid() }), { preferNewPane: true });
  assert.deepEqual(surfaceOptions({ sidebar: sidebar(719), showing: laid() }), {}, 'one pixel short: one at a time');
  assert.deepEqual(surfaceOptions({ sidebar: sidebar(2000), showing: notLaid() }), {}, 'nothing showing to be beside');
  assert.deepEqual(surfaceOptions({ sidebar: null, showing: laid() }), {}, 'no open sidebar to measure');
  assert.deepEqual(surfaceOptions({ sidebar: sidebar(1000), showing: laid(), column: 600 }), {});
  assert.deepEqual(surfaceOptions({ sidebar: sidebar(1200), showing: laid(), column: 600 }), { preferNewPane: true });
});

test('opening a surface asks the sidebar for its tab, with its params, beside the other surface when there is room', () => {
  const opened = [];
  const sidebarRight = { openTab: (...args) => opened.push(args) };
  openSurface(sidebarRight, 'remote-files', { sidebar: sidebar(720), beside: laid(), params: { workspaceId: 'w' } });
  openSurface(sidebarRight, 'side-chat', { sidebar: sidebar(100), beside: laid() });
  openSurface(sidebarRight, 'side-chat', { sidebar: null, beside: null, params: { q: 1 } });
  assert.deepEqual(opened, [
    ['remote-files', { params: { workspaceId: 'w' }, preferNewPane: true }],
    ['side-chat', {}],
    ['side-chat', { params: { q: 1 } }],
  ]);
});

test('the folder button shows the files when the sidebar is folded, folds them only when they are alone, and never folds a side chat away', () => {
  const calls = [];
  let expanded = false;
  const sidebarRight = {
    openTab: (...args) => calls.push(['open', ...args]),
    isExpanded: () => expanded,
    toggleExpanded: () => { calls.push(['toggle']); return 'toggled'; },
  };
  const files = laid(), chat = laid();
  assert.equal(toggleFiles(sidebarRight, { files, sidebar: sidebar(720), beside: chat }), undefined, 'folded: the files are opened');
  expanded = true;
  assert.equal(toggleFiles(sidebarRight, { files, sidebar: sidebar(720), beside: notLaid() }), 'toggled', 'the files alone are folded');
  assert.equal(toggleFiles(sidebarRight, { files, sidebar: sidebar(720), beside: chat }), undefined, 'beside a side chat the files stay: folding would take the chat off the screen');
  assert.equal(toggleFiles(sidebarRight, { files: notLaid(), sidebar: sidebar(720), beside: chat }), undefined, 'expanded without the files: they are opened');
  assert.deepEqual(calls, [
    ['open', 'remote-files', { preferNewPane: true }],
    ['toggle'],
    ['open', 'remote-files', { preferNewPane: true }],
  ]);
});

// ---- running-tail-model.js ----------------------------------------------------------------------------------------

const scopeOf = (sessionId, turnId = 't1') => JSON.stringify([sessionId, turnId]);
const runningState = (startedAt, sessionId = 's') => ({ running: true, binding: { sessionId }, turns: { [scopeOf(sessionId)]: { status: 'running', startedAt, startSeq: 1 } } });

test('an idle session has no tail; a connection being made or remade keeps the row still; a wait for a person outranks a running turn', () => {
  assert.equal(runningTailPresentation({}, 61000), null);
  assert.equal(runningTailPresentation({ running: true, binding: { sessionId: 's' }, turns: {} }, 61000).state, 'diving', 'a Session said to run, with no Turn known open, keeps the app\'s sentence');
  for (const patch of [{ connecting: true }, { connected: false, everConnected: true }]) {
    const tail = runningTailPresentation({ ...runningState(1000), connected: true, ...patch }, 61000);
    assert.equal(tail.unobservable, true, JSON.stringify(patch), 'the status bar is saying why, so the row does not move');
    assert.equal(tail.ticking, false); assert.equal(tail.startedAt, 1000, 'the start is still the Turn\'s own');
  }
  for (const kind of ['permission', 'question']) {
    const tail = runningTailPresentation({ ...runningState(1000), connected: true, [kind === 'permission' ? 'permissions' : 'elicitations']: [{}] }, 61000);
    assert.equal(tail.state, kind === 'permission' ? 'approval' : 'answer', 'waiting for a person outranks a running turn');
    assert.equal(tail.waiting, true); assert.equal(tail.seconds, 60, 'and its clock counts the wait');
  }
});

test("a running turn's elapsed time is read from the turn's own start, never from the session's age or the mount", () => {
  const state = { ...runningState(1000), connected: true };
  const tail = runningTailPresentation(state, 61999);
  assert.equal(tail.state, 'diving'); assert.equal(tail.scope, scopeOf('s'));
  assert.equal(tail.startedAt, 1000); assert.equal(tail.seconds, 60); assert.equal(tail.ticking, true);
  // Another session's running turn is not this conversation's.
  const other = runningTailPresentation({ ...state, binding: { sessionId: 'another-session' } }, 61000);
  assert.equal(other.state, 'diving'); assert.equal(other.scope, null); assert.equal(other.seconds, null, 'a running turn of another session is not this one');
  // A start that is missing or not a positive finite number shows no clock rather than a wrong one.
  for (const startedAt of [undefined, null, '1000', NaN, Infinity, 0, -5]) {
    const tail = runningTailPresentation(runningState(startedAt), 61000);
    assert.equal(tail.state, 'diving'); assert.equal(tail.startedAt, null); assert.equal(tail.seconds, null); assert.equal(tail.ticking, false);
  }
  // A clock that has not reached the start yet, or is not a time, gives no seconds either.
  assert.equal(runningTailPresentation(state, 999).seconds, null);
  assert.equal(runningTailPresentation(state, NaN).seconds, null);
  // Before a turn starts, or when the owner says nothing runs, there is no open turn to time.
  assert.equal(runningTailPresentation({ ...state, turns: {} }, 61000).seconds, null);
  assert.equal(runningTailPresentation({ ...state, running: false }, 61000).holding, true, 'the owner says nothing runs, but the Turn is still open: the row keeps its slot, unseen');
  assert.equal(runningTailPresentation({ ...state, running: false, turns: { [scopeOf('s')]: { status: 'completed', startedAt: 1000, startSeq: 1 } } }, 61000), null, 'once the Turn is closed there is no row');
  assert.equal(runningTailPresentation({ ...state, binding: {} }, 61000).seconds, null);
});

test('calls the Agent reports running are said with their count; what the process group says about a reply or a thought is not repeated as a state', () => {
  const state = { ...runningState(1000), connected: true };
  const call = (seq, kind, status = 'in_progress') => ({ type: 'tool', seq, tool: { sessionId: 's', turnId: 't1', toolCallId: `c${seq}`, kind, status, seq } });
  const tail = runningTailPresentation({ ...state, items: [call(2, 'execute'), call(3, 'read')] }, 61000);
  assert.deepEqual(tail.tools, { kind: 'read', count: 2 }, 'the latest running call names the kind, and both are counted');
  assert.deepEqual(runningTailPresentation({ ...state, items: [call(2, 'execute')] }, 61000).tools, { kind: 'execute', count: 1 }, 'one call is not a count worth a word, but it is still said to run');
  for (const item of [{ type: 'assistant', sessionId: 's', turnId: 't1', seq: 4, text: 'Writing' }, { type: 'thought', sessionId: 's', turnId: 't1', seq: 4, text: 'Thinking', streaming: true }]) {
    const tail = runningTailPresentation({ ...state, items: [item] }, 61000);
    assert.equal(tail.state, 'diving', item.type + ' is not a state of its own');
    assert.equal(tail.tools, undefined);
  }
});

test('elapsed time is spelled in whole units, largest first, and is absent when there is no whole second to show', () => {
  const words = key => ({ 'flow.hour': 'h', 'flow.minute': 'm', 'flow.second': 's' })[key];
  for (const nothing of [null, undefined, -1, 1.5, '60', NaN, Infinity]) assert.equal(formatTurnElapsed(nothing, words), null);
  assert.equal(formatTurnElapsed(0, words), '0 s');
  assert.equal(formatTurnElapsed(59, words), '59 s');
  assert.equal(formatTurnElapsed(60, words), '1 m 0 s');
  assert.equal(formatTurnElapsed(125, words), '2 m 5 s');
  assert.equal(formatTurnElapsed(3600, words), '1 h 0 m 0 s');
  assert.equal(formatTurnElapsed(7320, words), '2 h 2 m 0 s');
});

// A clock the test runs by hand: it records what it is asked to schedule and to clear, who listens for
// visibility, and lets the test say whether the tab is shown and move it.
function manualClock(shown = true) {
  const intervals = new Map(), cleared = [], listeners = new Set(); let next = 1, visible = shown;
  return {
    visible: () => visible, cleared, listeners,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    schedule(fn, ms) { const id = next++; intervals.set(id, { fn, ms }); return id; },
    clear(id) { cleared.push(id); intervals.delete(id); },
    scheduled: () => [...intervals.values()].map(interval => interval.ms),
    strike() { for (const { fn } of intervals.values()) fn(); },
    show(value) { visible = value; for (const listener of listeners) listener(); },
  };
}

test('the tail clock reads at once, then every second while the tab is shown, and stops for good when disposed', () => {
  const clock = manualClock(), ticks = [];
  const stop = subscribeRunningClock(() => ticks.push(1), clock);
  assert.equal(ticks.length, 1, 'the reading is current as soon as it is shown');
  assert.deepEqual(clock.scheduled(), [1000]);
  clock.strike(); assert.equal(ticks.length, 2);
  const late = [...clock.listeners][0];
  stop();
  assert.deepEqual(clock.scheduled(), []); assert.equal(clock.cleared.length, 1); assert.equal(clock.listeners.size, 0);
  late(); assert.equal(ticks.length, 2, 'a visibility change reported after disposal does nothing');
});

test('a hidden tab does not tick, and on return catches up from the original timestamp instead of counting from zero', () => {
  const clock = manualClock(false), ticks = [];
  subscribeRunningClock(() => ticks.push(1), clock);
  assert.equal(ticks.length, 0, 'nothing is shown in a hidden tab'); assert.deepEqual(clock.scheduled(), []);
  clock.show(true); assert.equal(ticks.length, 1); assert.deepEqual(clock.scheduled(), [1000], 'shown again: read now, then every second');
  clock.show(false); assert.deepEqual(clock.scheduled(), []); assert.equal(ticks.length, 1, 'hidden again: the interval is dropped');
});

test('the interval itself checks the tab: a tick that falls while hidden is skipped', () => {
  let shown = true;
  const clock = { visible: () => shown, subscribe: () => () => {}, schedule: (fn, ms) => { clock.pending = { fn, ms }; return 1; }, clear: () => { clock.cleared = true; } };
  const ticks = [];
  subscribeRunningClock(() => ticks.push(1), clock);
  assert.equal(clock.pending.ms, 1000);
  shown = false; clock.pending.fn(); assert.equal(ticks.length, 1, 'hidden: the interval keeps its silence');
  shown = true; clock.pending.fn(); assert.equal(ticks.length, 2);
});

test("the clock's own visibility subscription listens to the page and stops listening when disposed; without a page it still runs", () => {
  const listeners = new Set(), removed = [];
  const document = {
    addEventListener: (type, listener) => { assert.equal(type, 'visibilitychange'); listeners.add(listener); },
    removeEventListener: (type, listener) => { removed.push(type); listeners.delete(listener); },
  };
  withGlobals({ document }, () => {
    const clock = manualClock(), ticks = [];
    const stop = subscribeRunningClock(() => ticks.push(1), { visible: clock.visible, schedule: clock.schedule, clear: clock.clear });
    assert.equal(ticks.length, 1); assert.equal(listeners.size, 1);
    for (const listener of listeners) listener();                       // the page says its visibility changed
    assert.equal(ticks.length, 2); assert.equal(clock.cleared.length, 1, 'the old interval is dropped before the new one starts');
    stop();
    assert.deepEqual(removed, ['visibilitychange']); assert.equal(listeners.size, 0);
  });
  withGlobals({ document: undefined }, () => {
    const clock = manualClock(), ticks = [];
    const stop = subscribeRunningClock(() => ticks.push(1), { visible: clock.visible, schedule: clock.schedule, clear: clock.clear });
    assert.equal(ticks.length, 1); assert.deepEqual(clock.scheduled(), [1000]);
    assert.doesNotThrow(() => stop()); assert.deepEqual(clock.scheduled(), []);
  });
});

// ---- session-completion.js ----------------------------------------------------------------------------------------

const KEY = 'dsh-remote-ssh:completion-seen:v1';
const digest = (character, length = 64) => character.repeat(length);
const pair = (session, completion) => [session, completion];

// A sessionStorage stand-in: what it answers at first, and every write it is asked for afterwards.
function storage(initial = null) {
  const kept = new Map(initial === null ? [] : [[KEY, initial]]), writes = [];
  return {
    writes,
    read: () => ({
      getItem: key => kept.get(key) ?? null,
      setItem: (key, value) => { writes.push(['set', key, value]); kept.set(key, value); },
      removeItem: key => { writes.push(['remove', key]); kept.delete(key); },
    }),
  };
}

test('a completion is kept only as a 64-digit hex digest for a session id that is a short non-empty string', () => {
  assert.equal(validCompletionId(digest('a')), true);
  assert.equal(validCompletionId(digest('0123456789abcdef').slice(0, 64)), true);
  for (const bad of [digest('A'), digest('a', 63), digest('a', 65), digest('g'), 'abc', undefined, null, 64]) assert.equal(validCompletionId(bad), false, String(bad));
  // The session id is checked the same way, at the door: only a well-formed pair is remembered.
  const receipts = new CompletionReceipts({ storage: () => undefined });
  receipts.mark('x'.repeat(1024), digest('a')); assert.equal(receipts.get('x'.repeat(1024)), digest('a'));
  for (const bad of ['', 'x'.repeat(1025), undefined, null, 7]) { receipts.mark(bad, digest('b')); assert.equal(receipts.get(bad), undefined, String(bad)); }
});

test('receipts survive a reload through sessionStorage, and only well-formed pairs are read back', () => {
  const raw = JSON.stringify({ version: 1, entries: [pair('s1', digest('a')), pair('s2', 'not-a-digest'), pair('', digest('b')), pair('s3', digest('c')), 'junk', [digest('d')]] });
  const receipts = new CompletionReceipts({ storage: storage(raw).read });
  assert.deepEqual([...receipts.seen], [['s1', digest('a')], ['s3', digest('c')]]);

  const kept = entry => JSON.stringify({ version: 1, entries: [entry] });
  const unreadable = [
    JSON.stringify({ version: 2, entries: [pair('s1', digest('a'))] }),   // another shape of the store
    JSON.stringify({ version: 1, entries: 's1' }),                        // entries that are not a list
    '{not json',
    'x'.repeat(2 * 1024 * 1024 + 1),                                       // too large to be this plugin's
  ];
  for (const bad of unreadable) assert.equal(new CompletionReceipts({ storage: () => ({ getItem: () => bad }) }).seen.size, 0, bad.slice(0, 40));
  assert.equal(new CompletionReceipts({ storage: () => ({ getItem: () => kept(pair('s1', digest('a'))) }) }).get('s1'), digest('a'));
  assert.equal(new CompletionReceipts({ storage: () => ({ getItem: () => null }) }).seen.size, 0);
  assert.equal(new CompletionReceipts({ storage: () => undefined }).seen.size, 0, 'no storage at all');
  assert.equal(new CompletionReceipts({ storage: () => ({ getItem() { throw new Error('denied'); } }) }).seen.size, 0, 'a storage that refuses to be read');
});

test('only the most recent 4096 receipts are kept', () => {
  const many = JSON.stringify({ version: 1, entries: Array.from({ length: 4106 }, (_, index) => pair('s' + index, digest('a'))) });
  const receipts = new CompletionReceipts({ storage: () => ({ getItem: () => many }) });
  assert.equal(receipts.seen.size, 4096);
  assert.equal(receipts.get('s9'), undefined, 'the oldest are dropped');
  assert.equal(receipts.get('s10'), digest('a'));
});

test('marking a completion writes it once, keeps a session at the newest place, and ignores what is not a well-formed pair', () => {
  const store = storage();
  const receipts = new CompletionReceipts({ storage: store.read });
  assert.equal(receipts.get('s1'), undefined);
  receipts.mark('s1', digest('a')); receipts.mark('s2', digest('b'));
  assert.equal(receipts.get('s1'), digest('a'));
  assert.equal(store.writes.length, 2);
  receipts.mark('s1', digest('a'));
  assert.equal(store.writes.length, 2, 'the same completion for the same session is not written again');
  receipts.mark('s1', digest('c'));
  assert.deepEqual(JSON.parse(store.writes.at(-1)[2]), { version: 1, entries: [['s2', digest('b')], ['s1', digest('c')]] }, 'the session moves to the newest place');
  for (const [id, completion] of [['', digest('a')], ['x'.repeat(1025), digest('a')], ['s9', 'short'], ['s9', digest('a', 63)], ['s9', undefined], [null, digest('a')], ['s9', null]]) receipts.mark(id, completion);
  assert.equal(store.writes.length, 3); assert.equal(receipts.get('s9'), undefined);
  // Without a storage, marking is still remembered for this page.
  const memory = new CompletionReceipts({ storage: () => undefined });
  assert.doesNotThrow(() => memory.mark('s', digest('a'))); assert.equal(memory.get('s'), digest('a'));
});

test('removing, retaining and clearing keep the store in step with what is remembered, writing only when something changed', () => {
  const store = storage();
  const receipts = new CompletionReceipts({ storage: store.read });
  for (const id of ['a', 'b', 'c']) receipts.mark(id, digest('a'));
  assert.equal(store.writes.length, 3);
  receipts.remove('zzz'); assert.equal(store.writes.length, 3, 'nothing to remove: nothing written');
  receipts.remove('b'); assert.equal(receipts.get('b'), undefined); assert.equal(store.writes.length, 4);
  receipts.retain(new Set(['a'])); assert.equal(receipts.get('c'), undefined); assert.equal(receipts.get('a'), digest('a')); assert.equal(store.writes.length, 5);
  receipts.retain(new Set(['a'])); assert.equal(store.writes.length, 5, 'nothing dropped: nothing written');
  receipts.clear();
  assert.equal(receipts.seen.size, 0); assert.deepEqual(store.writes.at(-1), ['remove', KEY], 'an empty memory takes its key out of the store');
});

test('a storage that refuses to write cannot stop a completion being seen, or the memory being cleared', () => {
  const refused = { getItem: () => null, setItem() { throw new Error('quota'); }, removeItem() { throw new Error('denied'); } };
  const receipts = new CompletionReceipts({ storage: () => refused });
  assert.doesNotThrow(() => receipts.mark('s', digest('a')));
  assert.equal(receipts.get('s'), digest('a'), 'remembered for this page although the store refused');
  assert.doesNotThrow(() => receipts.clear()); assert.equal(receipts.seen.size, 0);
});

// The page as a foreground test needs it: whether it is visible and has the focus, and what it is told to listen for.
function foregroundPage({ visibilityState = 'visible', hasFocus = true } = {}) {
  const listening = { document: [], window: [] }, unlistening = { document: [], window: [] };
  const target = name => ({ addEventListener: (...args) => listening[name].push(args), removeEventListener: (...args) => unlistening[name].push(args) });
  return { document: { visibilityState, hasFocus: () => hasFocus, ...target('document') }, window: target('window'), listening, unlistening };
}

test('a conversation is in the foreground only while its page is both visible and focused', () => {
  withGlobals({ document: foregroundPage().document }, () => assert.equal(foregroundConversation(), true));
  withGlobals({ document: foregroundPage({ visibilityState: 'hidden' }).document }, () => assert.equal(foregroundConversation(), false, 'hidden'));
  withGlobals({ document: foregroundPage({ hasFocus: false }).document }, () => assert.equal(foregroundConversation(), false, 'another window has the focus'));
  withGlobals({ document: { visibilityState: 'visible', hasFocus: () => undefined } }, () => assert.equal(foregroundConversation(), false, 'a page that does not say it is focused is not assumed to be'));
  withGlobals({ document: undefined }, () => assert.equal(foregroundConversation(), false, 'no page at all'));
});

// A Session store stand-in: who watches which session, with which predicate, and what is read.
function recordingStore() {
  const watched = [], reads = []; let released = 0;
  return {
    watched, reads, get released() { return released; },
    watchView(id, predicate) { watched.push({ id, predicate }); return () => { released++; }; },
    readVisible(id) { reads.push(id); },
  };
}

test('the conversation on screen is read when it becomes visible or focused again, and the page is listened to only while it is watched', () => {
  const page = foregroundPage(), store = recordingStore();
  let viewable = true;
  const stop = withGlobals({ document: page.document, window: page.window }, () => watchSessionCompletion(store, 's1', { canView: () => viewable }));
  assert.deepEqual(store.watched.map(watched => watched.id), ['s1']);
  assert.deepEqual(store.reads, ['s1'], 'read once as the watch begins');
  const { predicate } = store.watched[0];
  const answers = () => withGlobals({ document: page.document, window: page.window }, () => predicate());
  assert.equal(answers(), true);
  page.document.visibilityState = 'hidden'; assert.equal(answers(), false, 'the predicate is read at the instant it is asked');
  page.document.visibilityState = 'visible'; viewable = false; assert.equal(answers(), false); viewable = true;
  assert.deepEqual(page.listening.document.map(([type]) => type), ['visibilitychange'], 'the page\u2019s visibility is watched');
  assert.deepEqual(page.listening.window.map(([type]) => type), ['focus', 'blur'], 'and its focus');
  const [listener] = page.listening.document.map(([, fn]) => fn);
  listener(); assert.deepEqual(store.reads, ['s1', 's1'], 'a visibility change reads the conversation again');
  stop();
  assert.deepEqual(page.unlistening.document.map(([type]) => type), ['visibilitychange']);
  assert.deepEqual(page.unlistening.window.map(([type]) => type), ['focus', 'blur']);
  assert.equal(store.released, 1, 'the store\u2019s watch is released with the subscription');
});

test('what counts as viewable is asked for each delivery, and disposing withdraws the listener and the store’s watch', () => {
  const store = recordingStore(); let listener, unsubscribed = 0, viewable = true, foreground = true, foregroundAsked = 0;
  const stop = watchSessionCompletion(store, 's1', {
    canView: () => viewable,
    isForeground: () => { foregroundAsked++; return foreground; },
    subscribe: fn => { listener = fn; return () => { unsubscribed++; }; },
  });
  assert.deepEqual(store.reads, ['s1']);
  const { predicate } = store.watched[0];
  assert.equal(predicate(), true); assert.equal(foregroundAsked, 1);
  viewable = false; assert.equal(predicate(), false); assert.equal(foregroundAsked, 1, 'the foreground is not asked when the panel cannot be viewed');
  viewable = true; foreground = false; assert.equal(predicate(), false);
  foreground = true; listener(); assert.deepEqual(store.reads, ['s1', 's1']);
  stop();
  assert.equal(unsubscribed, 1, 'the listener is withdrawn'); assert.equal(store.released, 1, 'and the store’s watch with it');
});

// ---- views, rendered into a page -----------------------------------------------------------------------------------

if (!installed || !uiDeps) {
  test('the plugin\u2019s own views are used as a person uses them, rendered into a page', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs the DSH\u2019s Electron as the runtime (ELECTRON_RUN_AS_NODE=1), DSH_INSTALL_DIR and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 180000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  const requireDeps = createRequire(join(uiDeps, 'package.json'));
  const { JSDOM } = requireDeps('jsdom');
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/' });
  // What a React root and the copied native controls read from the page.
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'location', 'DOMParser']) {
    Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  }
  // A loader's clock asks the page for one frame when a loader is drawn (ongoing-loader-clock.js); jsdom paints none,
  // and no test here needs one painted, so the request is answered with a frame that never runs.
  globalThis.requestAnimationFrame ??= () => 1;
  globalThis.cancelAnimationFrame ??= () => {};
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // The menus open with the browser's own popover and the dialogs as modal dialogs; this DOM has neither, so the
  // calls are made to do nothing. A menu's items and a dialog's controls are in the document either way.
  for (const name of ['showPopover', 'hidePopover', 'togglePopover']) dom.window.HTMLElement.prototype[name] = function () {};
  for (const name of ['showModal', 'close']) dom.window.HTMLDialogElement.prototype[name] = function () {};
  globalThis.CustomEvent = dom.window.CustomEvent;

  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  // `act` comes from React itself (DSH 0.3.0 runs React 19, under which react-dom/test-utils is deprecated; React 18.3 exports it too).
  const { act } = await import('react');
  const { h, ui, locale } = await import('../src/client/shared.js');
  const { createFileTypeIcon } = await import('../src/client/file-type-icon.js');
  const { NativeToolRow, nativeToolFileTarget, nativeToolRowKeyDown, nativeToolFileKeyDown } = await import('../src/client/native-tool-row.js');
  const { NativeAttachmentRail, NativeFileCard, NativeSentFile, NativeMessageImage } = await import('../src/client/native-attachment-view.js');
  const { attachmentPageDelta } = await import('../src/client/native-attachment-model.js');
  const { AttachmentList, ImagePreviewModal, ToolImagePreview } = await import('../src/client/attachments.js');
  const { PermissionIcon, AttachmentButton, ComposerControls } = await import('../src/client/composer-controls.js');
  const { NativeComposerView } = await import('../src/client/native-composer-view.js');
  const { ConversationStatus, PrepareRuntimeDialog } = await import('../src/client/status.js');
  const { NativeMessageActions, NativeMessageCopy, NativeMessageUsage, NativeMessageTime, NativeUserMessage, NativeAssistantMessage } = await import('../src/client/native-message-view.js');
  const { turnUsageText, turnUsageRows } = await import('../src/client/message-meta-model.js');
  const { UsageMeter, SessionStatsPill, UsagePill, dismissUsagePopover } = await import('../src/client/usage.js');
  const { usageDetails, formatTokens, formatPercentage, formatCost } = await import('../src/client/usage-model.js');

  // The plugin's words as the app shows them in Chinese, from the shipped tables; a key without a table entry
  // is shown as the key. Filling {name} is done as the app's locale does: from the params, or left as written.
  const { default: baseMessages } = await import('../src/client/zh.js');
  const { messages: usageMessages } = await import('../src/client/usage.js');
  const { messages: statusMessages } = await import('../src/client/status.js');
  const table = { ...baseMessages, ...usageMessages.zh, ...statusMessages.zh };
  const t = (key, params) => {
    const template = table[key] ?? key;
    return params ? template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match) : template;
  };
  locale.t = t;

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  // How this page writes a colour, so a glyph's colour is compared with what the browser makes of the same value.
  const cssValue = (property, value) => { const probe = document.createElement('i'); probe.style[property] = value; return probe.style[property]; };
  const buttonNamed = (name, root = document) => $$('button', root).find(button => button.textContent.trim() === name);

  async function mount(element) {
    const container = document.createElement('div'); document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => { root.render(element); });
    return {
      container,
      rerender: async next => { await act(async () => { root.render(next); }); },
      unmount: async () => { await act(async () => { root.unmount(); }); container.remove(); },
    };
  }
  const fire = (element, event) => act(async () => { element.dispatchEvent(event); });
  const click = element => fire(element, new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  const press = (element, key, init = {}) => fire(element, new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  const pressOn = (element, init = {}) => fire(element, new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, ...init }));
  const event = (type, init = {}) => new window.Event(type, { bubbles: true, cancelable: true, ...init });
  // A value typed into a controlled field as a browser does: through the field's own value, then the input event.
  async function typeInto(field, value) {
    await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(field, value); field.dispatchEvent(event('input')); });
  }
  const textContent = (selector, root) => $(selector, root).textContent;
  const rowsOf = (selector, root) => $$(selector, root).map(row => [row.querySelector('dt').textContent, row.querySelector('dd').textContent]);

  // ---- file-type-icon.js -----------------------------------------------------------------------------------------

  const FileTypeIcon = createFileTypeIcon(React);

  test('a file glyph names its type in that type\u2019s own colour at the size asked for; an unknown file stays a plain document', async () => {
    const view = await mount(h(FileTypeIcon, { path: 'src/app.ts' }));
    const span = $('.rssh-file-type-icon', view.container);
    assert.equal(span.getAttribute('aria-hidden'), 'true', 'decorative unless it is given a name');
    assert.equal(span.getAttribute('role'), null);
    assert.equal(span.style.display, 'inline-flex'); assert.equal(span.style.flex, cssValue('flex', 'none'));
    assert.equal(span.style.width, '16px'); assert.equal(span.style.height, '16px');
    assert.equal(span.style.color, cssValue('color', '#3178c6'), 'the TypeScript colour from the file-type table');
    const svg = $('svg', span);
    assert.equal(svg.getAttribute('viewBox'), '0 0 16 16'); assert.equal(svg.getAttribute('width'), '16'); assert.equal(svg.getAttribute('height'), '16');
    assert.equal(svg.getAttribute('aria-hidden'), 'true'); assert.equal(svg.getAttribute('focusable'), 'false');
    assert.equal($('text', svg).textContent, 'TS'); assert.equal($('text', svg).getAttribute('font-size'), '6');
    assert.deepEqual($$('path', svg).map(path => path.getAttribute('d')), ['M3.25 1.25h5.5l3 3v10.5h-8.5z', 'M3.25 1.25h5.5l3 3v10.5h-8.5z', 'M8.75 1.25v3h3'], 'the document and its fold; the label takes the place of the text lines');

    await view.rerender(h(FileTypeIcon, { path: 'docs/README.md' }));
    assert.equal($('text', span).textContent, 'M\u2193'); assert.equal($('text', span).getAttribute('font-size'), '6', 'a two-character label');
    await view.rerender(h(FileTypeIcon, { path: 'manual.pdf' }));
    assert.equal($('text', span).textContent, 'PDF'); assert.equal($('text', span).getAttribute('font-size'), '4.2', 'a longer label is set smaller');
    await view.rerender(h(FileTypeIcon, { path: 'notes.someunknown' }));
    assert.equal($('text', svg), null, 'nothing to name: the text lines are drawn');
    assert.deepEqual($$('path', svg).map(path => path.getAttribute('d')), [
      'M3.25 1.25h5.5l3 3v10.5h-8.5z', 'M3.25 1.25h5.5l3 3v10.5h-8.5z', 'M8.75 1.25v3h3', 'M5.5 7.5h5M5.5 9.75h5M5.5 12h3.5',
    ], 'three text lines in the place of the label');
    await view.unmount();
  });

  test('the glyph is never smaller than 12px, takes a class and a style of its own, and can be named for assistive technology', async () => {
    const view = await mount(h(FileTypeIcon, { path: 'a.js', size: '28', className: 'extra', style: { color: 'red', opacity: '0.5' }, 'data-kind': 'glyph' }));
    const span = $('.rssh-file-type-icon', view.container);
    assert.equal(span.className, 'rssh-file-type-icon extra');
    assert.equal(span.style.width, '28px', 'a size given as text is a size'); assert.equal($('svg', span).getAttribute('width'), '28');
    assert.equal(span.style.color, cssValue('color', 'red'), 'a colour given wins'); assert.equal(span.style.opacity, '0.5');
    assert.equal(span.getAttribute('data-kind'), 'glyph');
    await view.rerender(h(FileTypeIcon, { path: 'a.js', size: 4 }));
    assert.equal(span.style.width, '12px', 'no smaller than 12px');
    await view.rerender(h(FileTypeIcon, { path: 'a.js', size: 'wide' }));
    assert.equal(span.style.width, '16px', 'a size that is not a number is the usual one');
    await view.rerender(h(FileTypeIcon, { path: 'a.js' }));
    assert.equal(span.className, 'rssh-file-type-icon', 'no class: none added');
    await view.rerender(h(FileTypeIcon, { path: 'a.js', 'aria-label': 'JavaScript file' }));
    assert.equal(span.getAttribute('role'), 'img', 'a named glyph is an image'); assert.equal(span.getAttribute('aria-hidden'), null);
    assert.equal(span.getAttribute('aria-label'), 'JavaScript file');
    await view.unmount();
  });

  // ---- native-tool-row.js ----------------------------------------------------------------------------------------

  test('a row summary is a file link only when it is exactly the label of a path, from a call that did not fail and can be opened', () => {
    const onOpenOutput = () => {};
    const linkable = { summary: 'src/a.ts', pathLabel: 'src/a.ts', path: 'src/a.ts', onOpenOutput };
    assert.equal(nativeToolFileTarget(linkable), 'src/a.ts');
    assert.equal(nativeToolFileTarget({ ...linkable, summary: 'src/a.ts:12', pathLabel: 'src/a.ts:12' }), 'src/a.ts', 'the link opens the path, not the label with its line');
    for (const change of [{ failed: true }, { path: '' }, { path: undefined }, { path: 7 }, { summary: 'something else' }, { onOpenOutput: undefined }, { onOpenOutput: 'open' }]) {
      assert.equal(nativeToolFileTarget({ ...linkable, ...change }), undefined, JSON.stringify(change));
    }
  });

  test('the row opens from Enter and Space only when the row itself is the target; a file link keeps those keys to itself', () => {
    const calls = [];
    const key = (name, target, currentTarget) => ({ key: name, target, currentTarget, preventDefault: () => calls.push('prevent'), stopPropagation: () => calls.push('stop') });
    const row = {}, toggle = event => calls.push(['toggle', event]);
    const enter = key('Enter', row, row);
    nativeToolRowKeyDown(enter, toggle);
    assert.deepEqual(calls, ['prevent', ['toggle', enter]], 'Enter is kept from scrolling the page and opens the row');
    calls.length = 0; const space = key(' ', row, row); nativeToolRowKeyDown(space, toggle);
    assert.deepEqual(calls, ['prevent', ['toggle', space]], 'Space opens it too');
    calls.length = 0; nativeToolRowKeyDown(key('Enter', {}, row), toggle);
    assert.deepEqual(calls, [], 'a key pressed on something inside the row is that thing\u2019s');
    calls.length = 0; nativeToolRowKeyDown(key('ArrowDown', row, row), toggle);
    assert.deepEqual(calls, [], 'other keys are left to the page');
    calls.length = 0; nativeToolFileKeyDown(key('Enter')); nativeToolFileKeyDown(key(' ')); nativeToolFileKeyDown(key('Tab'));
    assert.deepEqual(calls, ['stop', 'stop'], 'the link\u2019s keys do not reach the row');
  });

  test('a tool row tells assistive technology its state and opens from a click, Enter or Space on the row', async () => {
    const toggled = [];
    const view = await mount(h(NativeToolRow, { title: 'Read', summary: 'src/a.ts', icon: h('i', { className: 'the-icon' }), status: 'Running', id: 'body-1', toggle: event => toggled.push(event), compact: true, open: false }));
    const header = $('.rssh-native-tool-header', view.container);
    assert.equal(header.getAttribute('data-disclosure-header'), 'true'); assert.equal(header.hidden, false);
    const row = $('.rssh-native-tool-row', view.container);
    assert.equal(row.getAttribute('role'), 'button'); assert.equal(row.tabIndex, 0);
    assert.equal(row.getAttribute('aria-expanded'), 'false'); assert.equal(row.getAttribute('aria-controls'), 'body-1');
    assert.equal(row.getAttribute('data-disclosure-row'), 'true'); assert.equal(row.getAttribute('data-expandable'), 'true');
    assert.equal(row.getAttribute('data-compact'), '', 'a compact row says so');
    assert.equal(textContent('.rssh-flow-sr', view.container), 'Running', 'the state is said for a screen reader');
    const title = $('.rssh-native-tool-title', view.container);
    assert.equal(title.textContent, 'Read'); assert.equal(title.getAttribute('title'), 'Read');
    assert.ok($('.rssh-native-tool-icon-idle .the-icon', view.container), 'the call\u2019s own glyph at rest');
    assert.ok($('.rssh-native-tool-chevron-hover', view.container));
    assert.equal(textContent('.rssh-native-tool-summary', view.container), 'src/a.ts');
    assert.equal($('.rssh-native-tool-summary', view.container).getAttribute('title'), 'src/a.ts');
    assert.equal($('.rssh-native-tool-file-link', view.container), null, 'without a path the summary is text');
    assert.equal($('.rssh-native-tool-decoration', view.container), null, 'not running: no shimmer copy');

    await click(row); await press(row, 'Enter'); await press(row, ' ');
    assert.equal(toggled.length, 3); assert.equal(toggled[1].defaultPrevented, true);
    await press(row, 'ArrowDown'); assert.equal(toggled.length, 3);
    await press(title, 'Enter'); assert.equal(toggled.length, 3, 'a key on the title is not a key on the row');

    await view.rerender(h(NativeToolRow, { title: 'Read', toggle() {} }));
    assert.equal($('.rssh-native-tool-sep', view.container), null, 'no summary: no separator');
    await view.rerender(h(NativeToolRow, { title: 'Read', toggle() {}, hidden: true }));
    assert.equal(header.hidden, true);
    await view.unmount();
  });

  test('an open row shows its chevron; a running one shimmers, with a decorative copy that holds no second link; a path summary opens the file', async () => {
    const opened = [], toggled = [];
    // The row is given the line its location names, as a tool's card gives it (cards.js).
    const view = await mount(h(NativeToolRow, { title: 'Read', summary: 'src/a.ts:3', path: 'src/a.ts', pathLabel: 'src/a.ts:3', line: 3, onOpenOutput: (...args) => opened.push(args), open: true, running: true, toggle: () => toggled.push(1) }));
    const row = $('.rssh-native-tool-row', view.container);
    assert.equal(row.getAttribute('aria-expanded'), 'true');
    assert.equal($('.rssh-native-tool-icon-idle', view.container), null, 'no glyph while open');
    assert.equal($('.rssh-native-tool-chevron-hover', view.container), null);
    assert.ok($('svg', $('.rssh-native-tool-leading', view.container)), 'the chevron takes its place');
    assert.equal($('.rssh-native-tool-shimmer', view.container).getAttribute('data-shimmer'), 'true');
    const decoration = $('.rssh-native-tool-decoration', view.container);
    assert.equal(decoration.getAttribute('aria-hidden'), 'true'); assert.equal(decoration.getAttribute('inert'), '');
    assert.equal($('.rssh-native-tool-highlight', view.container).className, 'rssh-native-tool-content rssh-native-tool-highlight');
    assert.equal(textContent('.rssh-native-tool-highlight .rssh-native-tool-summary', view.container), 'src/a.ts:3', 'the copy repeats the text');
    assert.equal($$('button', view.container).length, 1, 'and holds no second link');
    const link = $('.rssh-native-tool-file-link', view.container);
    assert.equal(link.textContent, 'src/a.ts:3'); assert.equal(link.getAttribute('title'), 'src/a.ts:3'); assert.equal(link.type, 'button');
    await click(link);
    assert.deepEqual(opened, [['src/a.ts', 3]], 'the file, and the line its label names, go to the opening'); assert.equal(toggled.length, 0, 'opening the file does not also open the row');
    await press(link, 'Enter'); assert.equal(toggled.length, 0, 'nor does a key pressed on the link');
    await view.unmount();
  });

  test('a failed row marks its summary as the error and offers no file link, even for its own path', async () => {
    const view = await mount(h(NativeToolRow, { title: 'Edit', summary: 'src/a.ts', path: 'src/a.ts', pathLabel: 'src/a.ts', onOpenOutput: () => {}, failed: true, toggle() {} }));
    const summary = $('.rssh-native-tool-summary', view.container);
    assert.ok(summary.classList.contains('rssh-native-tool-error-summary')); assert.equal(summary.getAttribute('title'), 'src/a.ts');
    assert.equal($$('button', view.container).length, 0);
    await view.unmount();
  });

  // ---- native-attachment-view.js ----------------------------------------------------------------------------------

  const railLabels = { group: 'Attachments', scrollLeft: 'Scroll to the start', scrollRight: 'Scroll to the end' };
  const rail = view => $('.rssh-native-rail-rail', view.container);
  const arrows = view => $$('.rssh-native-rail-arrow', view.container).map(arrow => arrow.getAttribute('aria-label'));
  // This DOM lays nothing out, so the overflow a browser would measure is given by hand.
  function overflow(element, metrics) {
    for (const name of Object.keys(metrics)) Object.defineProperty(element, name, { get: () => metrics[name], configurable: true });
    return metrics;
  }

  test('the rail lists each item through its renderer, and once something overflows offers a page of scrolling either way', async () => {
    const scrolled = [];
    const renderItem = item => h('b', { className: 'item' }, item.name);
    const view = await mount(h(NativeAttachmentRail, { items: [{ id: 'a', name: 'one' }, { id: 'b', name: 'two' }], labels: railLabels, renderItem }));
    assert.equal(rail(view).getAttribute('role'), 'group'); assert.equal(rail(view).getAttribute('aria-label'), 'Attachments');
    assert.deepEqual($$('.rssh-native-rail-item', view.container).map(item => textContent('.item', item)), ['one', 'two']);
    assert.deepEqual(arrows(view), [], 'nothing overflows: no arrows');
    const metrics = overflow(rail(view), { scrollLeft: 0, scrollWidth: 300, clientWidth: 100 });
    rail(view).scrollBy = options => scrolled.push(options);
    await fire(rail(view), event('scroll'));
    assert.deepEqual(arrows(view), ['Scroll to the end'], 'at the start, only the end is out of view');
    metrics.scrollLeft = 150; await fire(rail(view), event('scroll'));
    assert.deepEqual(arrows(view), ['Scroll to the start', 'Scroll to the end']);
    await click($('.rssh-native-rail-arrowRight', view.container));
    await click($('.rssh-native-rail-arrowLeft', view.container));
    assert.deepEqual(scrolled, [
      { left: attachmentPageDelta(1, 100), behavior: 'smooth' },
      { left: attachmentPageDelta(-1, 100), behavior: 'smooth' },
    ], 'a page at a time, eased, unless the reader asked for less motion');
    window.matchMedia = query => ({ matches: query.includes('prefers-reduced-motion: reduce') });
    await click($('.rssh-native-rail-arrowLeft', view.container));
    delete window.matchMedia;
    assert.deepEqual(scrolled[2], { left: attachmentPageDelta(-1, 100), behavior: 'auto' }, 'reduced motion: the page jumps');
    metrics.scrollLeft = 200; await fire(rail(view), event('scroll'));
    assert.deepEqual(arrows(view), ['Scroll to the start'], 'at the end, only the start is out of view');
    await view.unmount();
  });

  test('a wheel gesture over the rail scrolls it sideways rather than the page, as far as it can go, and stops when the rail is gone', async () => {
    const scrolled = [];
    const view = await mount(h(NativeAttachmentRail, { items: [{ id: 'a' }], labels: railLabels, renderItem: () => h('i') }));
    const element = rail(view);
    element.scrollBy = options => scrolled.push(options);
    const metrics = overflow(element, { scrollLeft: 0, scrollWidth: 300, clientWidth: 100 });
    const wheel = init => new window.WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
    const sideways = wheel({ deltaY: 0, deltaX: 40 });
    await fire(element, sideways);
    assert.equal(sideways.defaultPrevented, false); assert.deepEqual(scrolled, [], 'a purely sideways gesture is the browser\u2019s own');
    const down = wheel({ deltaY: 30 });
    await fire(element, down);
    assert.equal(down.defaultPrevented, true, 'a wheel along the page is taken for the rail'); assert.deepEqual(scrolled, [{ left: 30, behavior: 'auto' }]);
    await fire(element, wheel({ deltaY: 500 }));
    assert.deepEqual(scrolled[1], { left: 60, behavior: 'auto' }, 'one gesture moves at most 60px');
    const up = wheel({ deltaY: -30 });
    await fire(element, up);
    assert.equal(scrolled.length, 2); assert.equal(up.defaultPrevented, false, 'already at the start: the page keeps the gesture');
    metrics.scrollLeft = 200;
    await fire(element, wheel({ deltaY: 30 }));
    assert.equal(scrolled.length, 2, 'already at the end: the page keeps the gesture');
    metrics.scrollLeft = 100;
    await fire(element, wheel({ deltaY: 1, deltaX: 2, deltaMode: 1 }));
    await fire(element, wheel({ deltaY: 1, deltaX: 0.5, deltaMode: 2 }));
    assert.deepEqual(scrolled.slice(2), [{ left: 32, behavior: 'auto' }, { left: 50, behavior: 'auto' }], 'a gesture in lines or pages is scaled to pixels');
    await view.unmount();
    await fire(element, wheel({ deltaY: 30 }));
    assert.equal(scrolled.length, 4, 'the listener is gone with the rail');
  });

  test('when attachments are added the rail follows them to its end, and stays put otherwise', async () => {
    const renderItem = item => h('i', null, item.id);
    const items = [{ id: 'a' }];
    const view = await mount(h(NativeAttachmentRail, { items, labels: railLabels, renderItem }));
    overflow(rail(view), { scrollWidth: 300, clientWidth: 100 });
    assert.equal(rail(view).scrollLeft, 0);
    await view.rerender(h(NativeAttachmentRail, { items: [...items, { id: 'b' }], labels: railLabels, renderItem }));
    assert.equal(rail(view).scrollLeft, 200, 'scrolled to where the newest attachment is');
    rail(view).scrollLeft = 50;
    await view.rerender(h(NativeAttachmentRail, { items: [...items, { id: 'b' }], labels: railLabels, renderItem }));
    assert.equal(rail(view).scrollLeft, 50, 'the same attachments again: not moved');
    await view.unmount();
  });

  test('a file card shows its name, its meta and its state; only a failed upload that has a way to retry gets a retry control', async () => {
    const retried = [], removed = [];
    const view = await mount(h(NativeFileCard, { name: 'notes.md', state: 'error', meta: 'Upload failed', labels: { label: 'File: notes.md', retry: 'Retry upload', remove: 'Remove notes.md' }, onRetry: () => retried.push(1), onRemove: () => removed.push(1) }));
    let card = $('.rssh-native-file-card', view.container);
    assert.ok(card.classList.contains('rssh-native-file-failed')); assert.equal(card.getAttribute('title'), 'notes.md', 'no title given: the name is the title');
    assert.equal(textContent('.rssh-native-file-name', card), 'notes.md');
    const meta = $('.rssh-native-file-meta', card);
    assert.ok(meta.classList.contains('rssh-native-file-metaFailed')); assert.equal(meta.getAttribute('role'), 'status'); assert.equal(meta.textContent, 'Upload failed');
    assert.equal(textContent('.rssh-native-file-icon svg text', card), 'M\u2193', 'the glyph is the file type\u2019s own');
    const body = $('.rssh-native-file-body', card);
    assert.equal(body.tagName, 'BUTTON'); assert.ok(body.classList.contains('rssh-native-file-retry')); assert.equal(body.getAttribute('aria-label'), 'Retry upload');
    await click(body); assert.deepEqual(retried, [1]);
    const remove = $('.rssh-native-file-remove', card);
    assert.ok(remove.classList.contains('rssh-native-file-removeFailed')); assert.equal(remove.getAttribute('title'), 'Remove notes.md');
    await click(remove); assert.deepEqual(removed, [1]);
    assert.equal($('.rssh-native-file-progressTrack', card), null);

    const labels = { label: 'File: notes.md', remove: 'Remove' };
    await view.rerender(h(NativeFileCard, { name: 'notes.md', state: 'error', meta: 'Upload failed', labels, disabled: true, onRemove: () => removed.push(1) }));
    card = $('.rssh-native-file-card', view.container);
    assert.equal($('.rssh-native-file-body', card).tagName, 'SPAN', 'the same failure with no way to retry is plain text');
    assert.equal($('.rssh-native-file-body', card).getAttribute('aria-label'), 'File: notes.md');
    assert.equal($('.rssh-native-file-remove', card).disabled, true);
    await view.rerender(h(NativeFileCard, { name: 'notes.md', state: 'ready', meta: 'MD 2KB', labels }));
    card = $('.rssh-native-file-card', view.container);
    assert.equal(card.classList.contains('rssh-native-file-failed'), false); assert.equal($('.rssh-native-file-meta', card).getAttribute('role'), null, 'nothing to announce once ready');
    assert.equal($('.rssh-native-file-remove', card), null, 'no remover unless one is given');
    await view.rerender(h(NativeFileCard, { name: 'notes.md', state: 'pending', meta: 'Waiting', labels, title: 'notes.md \u2014 waiting' }));
    card = $('.rssh-native-file-card', view.container);
    assert.equal($('.rssh-native-file-meta', card).getAttribute('role'), 'status'); assert.equal(card.getAttribute('title'), 'notes.md \u2014 waiting');
    assert.equal($('.rssh-native-file-spinner', card), null, 'waiting is not uploading');
    await view.unmount();
  });

  test('an upload in progress shows a spinner and a bar that never leaves its track', async () => {
    const view = await mount(h(NativeFileCard, { name: 'big.zip', state: 'uploading', meta: 'Uploading', labels: { label: 'big.zip' }, progress: 0.25 }));
    let card = $('.rssh-native-file-card', view.container);
    assert.ok($('.rssh-native-file-spinner', card)); assert.equal($('svg', card), null, 'no file glyph while uploading');
    assert.equal($('.rssh-native-file-progressTrack', card).getAttribute('aria-hidden'), 'true');
    assert.equal($('.rssh-native-file-progressBar', card).style.width, '25%');
    for (const [progress, width] of [[4, '100%'], [-1, '0%'], [0.5, '50%']]) {
      await view.rerender(h(NativeFileCard, { name: 'big.zip', state: 'uploading', meta: 'Uploading', labels: { label: 'big.zip' }, progress }));
      card = $('.rssh-native-file-card', view.container);
      assert.equal($('.rssh-native-file-progressBar', card).style.width, width);
    }
    await view.rerender(h(NativeFileCard, { name: 'big.zip', state: 'uploading', meta: 'Uploading', labels: { label: 'big.zip' } }));
    assert.equal($('.rssh-native-file-progressBar', view.container).style.width, '', 'no figure reported: an undivided track');
    await view.unmount();
  });

  test('a sent file opens from its card when it can be opened, and is plain text otherwise', async () => {
    const opened = [];
    const view = await mount(h(NativeSentFile, { name: 'report.pdf', meta: 'PDF 12KB', title: 'report.pdf', onOpen: () => opened.push(1) }));
    let card = $('.rssh-native-sent-fileCard', view.container);
    assert.equal(card.tagName, 'BUTTON'); assert.ok(card.classList.contains('rssh-native-sent-filePreview'));
    assert.equal(card.getAttribute('aria-label'), 'report.pdf', 'no label of its own: the title names it');
    assert.equal(textContent('.rssh-native-sent-fileName', card), 'report.pdf'); assert.equal(textContent('.rssh-native-sent-fileMeta', card), 'PDF 12KB');
    assert.equal(textContent('svg text', card), 'PDF');
    await click(card); assert.deepEqual(opened, [1]);
    await view.rerender(h(NativeSentFile, { name: 'report.pdf', meta: 'PDF 12KB', label: 'Open report', onOpen: () => opened.push(1) }));
    assert.equal($('.rssh-native-sent-fileCard', view.container).getAttribute('aria-label'), 'Open report');
    await view.rerender(h(NativeSentFile, { name: 'report.pdf', meta: 'PDF 12KB' }));
    card = $('.rssh-native-sent-fileCard', view.container);
    assert.equal(card.tagName, 'SPAN'); assert.equal(card.getAttribute('aria-label'), null); assert.equal(card.getAttribute('title'), 'report.pdf');
    await view.unmount();
  });

  test('a message image that failed to load says so and retries; one still loading is busy; one loaded is ready', async () => {
    const events = [];
    const props = { src: 'blob:one', name: 'shot.png', variant: 'user', label: 'Screenshot', fit: { width: 120, height: 80, objectPosition: 'center top' }, onLoad: () => events.push('load'), onError: () => events.push('error'), onOpen: () => events.push('open'), onRetry: () => events.push('retry') };
    const view = await mount(h(NativeMessageImage, { ...props, ready: false }));
    const frame = $('.rssh-native-image-frame', view.container);
    assert.equal(frame.tagName, 'BUTTON'); assert.equal(frame.getAttribute('data-variant'), 'user');
    assert.equal(frame.getAttribute('aria-busy'), 'true', 'not loaded yet: busy'); assert.equal(frame.getAttribute('title'), 'Screenshot'); assert.equal(frame.getAttribute('aria-label'), 'Screenshot: shot.png');
    assert.equal(frame.style.width, '120px'); assert.equal(frame.style.aspectRatio, '120 / 80', 'the frame is sized from the reported dimensions, never upscaled');
    const img = $('img', frame);
    assert.equal(img.getAttribute('src'), 'blob:one'); assert.equal(img.getAttribute('alt'), 'shot.png'); assert.equal(img.getAttribute('loading'), 'lazy'); assert.equal(img.getAttribute('draggable'), 'false');
    assert.equal(img.style.objectPosition, 'center top');
    await fire(img, event('load')); await fire(img, event('error'));
    assert.deepEqual(events, ['load', 'error']);
    await click(frame); assert.deepEqual(events, ['load', 'error', 'open']);
    await view.rerender(h(NativeMessageImage, { ...props, ready: true }));
    assert.equal(frame.getAttribute('aria-busy'), null, 'loaded: no longer busy');
    await view.rerender(h(NativeMessageImage, { ...props, failed: true }));
    const failed = $('.rssh-native-image-error', view.container);
    assert.equal(failed.tagName, 'BUTTON'); assert.equal(failed.getAttribute('data-variant'), 'user'); assert.equal(failed.getAttribute('title'), 'Screenshot');
    assert.equal(failed.getAttribute('aria-label'), 'Screenshot: shot.png'); assert.equal(failed.textContent, 'Screenshot'); assert.equal($('img', view.container), null);
    await click(failed); assert.deepEqual(events, ['load', 'error', 'open', 'retry']);
    await view.rerender(h(NativeMessageImage, { ...props, src: null, fit: undefined, ready: true }));
    const empty = $('.rssh-native-image-frame', view.container);
    assert.equal(empty.disabled, true, 'nothing to show: cannot be opened'); assert.equal(empty.style.width, '', 'no dimensions: no width is invented');
    assert.equal(textContent('.rssh-native-image-loading', empty), 'Screenshot'); assert.equal($('img', empty), null);
    await view.unmount();
  });

  // ---- attachments.js ---------------------------------------------------------------------------------------------

  // The signature of a PNG file, as the wire carries an image: base64 text.
  const PNG = 'iVBORw0KGgo=';
  // The page's Blob URL registry, recorded: what was made is what must be released.
  function blobURLs() {
    const made = [], revoked = [], create = URL.createObjectURL, revoke = URL.revokeObjectURL; let count = 0;
    URL.createObjectURL = blob => { const url = 'blob:test-' + ++count; made.push([url, blob]); return url; };
    URL.revokeObjectURL = url => revoked.push(url);
    return { made, revoked, restore() { URL.createObjectURL = create; URL.revokeObjectURL = revoke; } };
  }

  test('the attachment list is nothing without attachments; files are cards named for what they are, each with its own remover', async () => {
    assert.equal(atob(PNG), '\u0089PNG\r\n\u001a\n', 'the fixture is a PNG signature');
    const empty = await mount(h(AttachmentList, { attachments: [], t }));
    assert.equal(empty.container.childElementCount, 0);
    await empty.unmount();

    const removed = [];
    const attachments = [
      { id: 'f1', type: 'file', name: 'notes.md', size: 2048 },
      { id: 'f2', type: 'file_upload', uploadId: 'u1', name: 'data.csv' },
      { id: 'f3', type: 'file', path: '/remote/dir/image.png', name: 'image.png' },
    ];
    const uploads = { u1: { status: 'uploading' } };
    const view = await mount(h(AttachmentList, { attachments, uploads, onRemove: id => removed.push(id), t }));
    const list = () => $$('.rssh-native-file-card', view.container);
    assert.equal(rail(view).getAttribute('aria-label'), t('acp.attachments'));
    assert.equal(list().length, 3);
    assert.equal(list()[0].getAttribute('title'), 'notes.md');
    assert.equal(textContent('.rssh-native-file-meta', list()[0]), 'MD 2.0KB', 'the type and size the agent will receive');
    assert.equal($('.rssh-native-file-body', list()[0]).getAttribute('aria-label'), `${t('acp.fileAttachment')}: notes.md`);
    assert.equal($('.rssh-native-file-body', list()[2]).getAttribute('aria-label'), `${t('acp.remoteFileAttachment')}: image.png`, 'a file from the remote machine is named as such');
    assert.ok($('.rssh-native-file-spinner', list()[1]), 'an upload under way');
    assert.equal(textContent('.rssh-native-file-meta', list()[1]), t('acp.fileUploadUploading'));
    const removers = $$('.rssh-native-file-remove', view.container);
    assert.equal(removers[0].getAttribute('aria-label'), `${t('acp.removeAttachment')}: notes.md`);
    await click(removers[1]); assert.deepEqual(removed, ['f2'], 'the remover names its own file');
    assert.equal($('.rssh-native-file-retry', view.container), null, 'an upload is retried by Send, never by a control of its own');

    const rerender = (u1, extra = {}) => view.rerender(h(AttachmentList, { attachments, uploads: { u1 }, onRemove() {}, t, ...extra }));
    await rerender({ status: 'failed', remotePath: '/remote/data.csv' });
    assert.ok(list()[1].classList.contains('rssh-native-file-failed')); assert.equal(textContent('.rssh-native-file-meta', list()[1]), t('acp.fileUploadFailed'));
    assert.equal($('.rssh-native-file-body', list()[1]).tagName, 'SPAN', 'a failed upload has no retry control here');
    await rerender({ status: 'uploaded', remotePath: '/remote/data.csv' });
    assert.equal(textContent('.rssh-native-file-meta', list()[1]), t('acp.fileUploadUploaded'));
    assert.ok(list()[1].getAttribute('title').includes('/remote/data.csv'), 'where it went is in the title');
    assert.equal(list()[1].classList.contains('rssh-native-file-failed'), false);
    await rerender(undefined);
    assert.equal(textContent('.rssh-native-file-meta', list()[1]), t('acp.fileUploadPending'), 'no word of the upload yet: pending');
    await rerender(undefined, { sending: true });
    assert.ok($$('.rssh-native-file-remove', view.container).every(button => button.disabled), 'nothing is removed while the message is being sent');
    await view.unmount();
  });

  test('an image that cannot be previewed keeps its place and says so, rather than showing a broken picture', async () => {
    const removed = [];
    const file = { id: 'i1', type: 'image', mimeType: 'text/plain', data: PNG, name: '' };
    const view = await mount(h(AttachmentList, { attachments: [file], onRemove: id => removed.push(id), t }));
    const thumbnail = $('.rssh-native-draft-thumbnail', view.container);
    assert.equal(thumbnail.disabled, true, 'nothing to preview');
    const retained = `${t('acp.imagePreviewUnavailable')}. ${t('acp.imageAttachmentRetained')}`;
    assert.equal(thumbnail.getAttribute('aria-label'), `${retained}: ${t('acp.imageAttachment')}`, 'an unnamed image is called an image, and said to be kept for the agent');
    assert.equal(thumbnail.getAttribute('title'), retained);
    const placeholder = $('.rssh-attachment-placeholder', thumbnail);
    assert.equal(placeholder.getAttribute('data-failed'), ''); assert.equal(placeholder.getAttribute('aria-hidden'), 'true');
    assert.equal($('img', view.container), null);
    await click($('.rssh-native-draft-remove', view.container));
    assert.deepEqual(removed, ['i1']);
    await view.unmount();
  });

  test('an image is previewed from a local copy of its bytes, enabled only once drawn, opened in the viewer, released when it goes', async () => {
    const urls = blobURLs();
    try {
      const file = { id: 'i2', type: 'image', mimeType: 'image/png', data: PNG, name: 'shot.png' };
      const view = await mount(h(AttachmentList, { attachments: [file], sending: false, onRemove() {}, t }));
      const thumbnail = () => $('.rssh-native-draft-thumbnail', view.container);
      assert.equal(thumbnail().disabled, true, 'not drawn yet');
      assert.equal(thumbnail().getAttribute('aria-label'), `${t('acp.imagePreviewLoading')}: shot.png`);
      const img = $('img', thumbnail());
      assert.equal(urls.made.length, 1); assert.equal(urls.made[0][0], img.getAttribute('src'), 'shown from a Blob URL this view made'); assert.equal(urls.made[0][1].type, 'image/png');
      assert.equal(img.hasAttribute('data-loaded'), false); assert.ok($('.rssh-attachment-placeholder', thumbnail()), 'the placeholder stays until the picture is drawn');
      await fire(img, event('load'));
      assert.equal(thumbnail().disabled, false);
      assert.equal(thumbnail().getAttribute('aria-label'), `${t('acp.previewImage')}: shot.png`); assert.equal(thumbnail().getAttribute('title'), `${t('acp.previewImage')}: shot.png`);
      assert.equal(img.getAttribute('data-loaded'), ''); assert.equal($('.rssh-attachment-placeholder', view.container), null);

      await click(thumbnail());
      const dialog = $('dialog.rssh-image-preview', view.container);
      assert.ok(dialog, 'the thumbnail opens the viewer'); assert.equal(textContent('.rssh-native-modal-title', dialog), 'shot.png');
      assert.equal($('img', dialog).getAttribute('src'), img.getAttribute('src'), 'the viewer shows the same local copy');
      await click($('.rssh-native-modal-close', dialog));
      assert.equal($('dialog', view.container), null, 'and closes from its close button');

      await view.rerender(h(AttachmentList, { attachments: [file], sending: true, onRemove() {}, t }));
      assert.equal($('.rssh-native-draft-remove', view.container).disabled, true, 'not removed while sending'); assert.equal(thumbnail().disabled, false, 'but still previewed');
      await view.rerender(h(AttachmentList, { attachments: [file], sending: false, onRemove() {}, t }));
      await fire($('img', thumbnail()), event('error'));
      assert.equal(thumbnail().disabled, true, 'a picture that fails to draw cannot be opened');
      assert.equal($('.rssh-attachment-placeholder', thumbnail()).getAttribute('data-failed'), '');
      assert.equal(thumbnail().getAttribute('aria-label'), `${t('acp.imagePreviewUnavailable')}. ${t('acp.imageAttachmentRetained')}: shot.png`);
      assert.equal($('img', view.container), null);

      await view.unmount();
      assert.deepEqual(urls.revoked, [img.getAttribute('src')], 'the Blob URL is released with the view');
    } finally { urls.restore(); }
  });

  test('the image viewer shows a picture only from the plugin\u2019s own message-image route, and says so for anything else or one that fails', async () => {
    const origin = window.location.origin;
    const own = `${origin}/remote-ssh/v3/message-image?id=1&dshSessionId=s&turnId=t1&index=0`;
    const another = `${origin}/remote-ssh/v3/message-image?id=1&dshSessionId=s&turnId=t1&index=1`;
    const closed = [], errors = [];
    const view = await mount(h(ImagePreviewModal, { src: own, name: 'pic.png', t, onClose: () => closed.push(1), onError: () => errors.push(1) }));
    const dialog = () => $('dialog.rssh-image-preview', view.container);
    assert.equal(textContent('.rssh-native-modal-title', dialog()), 'pic.png');
    assert.equal($('.rssh-native-modal-close', dialog()).getAttribute('aria-label'), t('acp.close'));
    assert.equal($('img', dialog()).getAttribute('src'), own); assert.equal($('img', dialog()).getAttribute('alt'), 'pic.png'); assert.equal($('img', dialog()).getAttribute('draggable'), 'false');
    await fire($('img', dialog()), event('error'));
    assert.deepEqual(errors, [1], 'the owner is told the picture did not arrive');
    assert.equal($('img', dialog()), null); assert.equal(textContent('p[role="status"]', dialog()), t('acp.imagePreviewUnavailable'));

    for (const foreign of ['https://elsewhere.example/pic.png', '/remote-ssh/v3/message-image?id=1&dshSessionId=s', null, 'data:image/png;base64,' + PNG]) {
      await view.rerender(h(ImagePreviewModal, { src: foreign, name: 'pic.png', t, onClose() {}, onError() {} }));
      assert.equal($('img', dialog()), null, 'never an image: ' + foreign);
      assert.equal(textContent('p[role="status"]', dialog()), t('acp.imagePreviewUnavailable'));
    }
    await view.rerender(h(ImagePreviewModal, { src: own, name: 'pic.png', t, onClose() {}, onError() {} }));
    assert.equal($('img', dialog()), null, 'the address that failed stays failed for as long as the viewer is open');
    await view.rerender(h(ImagePreviewModal, { src: another, name: 'pic.png', t, onClose: () => closed.push(1), onError() {} }));
    assert.equal($('img', dialog()).getAttribute('src'), another, 'another address is judged on its own merits');
    await click($('.rssh-native-modal-close', dialog()));
    assert.deepEqual(closed, [1]);
    await view.unmount();
  });

  test('an image the agent read is shown only from the tool-image route, which carries the proof the server re-checks', async () => {
    const origin = window.location.origin;
    const proof = `${origin}/remote-ssh/v3/tool-image?id=1&dshSessionId=s&generation=g&seq=3&toolCallId=c&sourceSessionId=s&href=%2Fws%2Fshot.png`;
    const messageImage = `${origin}/remote-ssh/v3/message-image?id=1&dshSessionId=s&turnId=t1&index=0`;
    const view = await mount(h(ToolImagePreview, { src: proof, name: 'shot.png', t, onClose() {} }));
    const dialog = () => $('dialog.rssh-tool-image-preview', view.container);
    assert.ok(dialog().classList.contains('rssh-image-preview'));
    assert.equal($('img', dialog()).getAttribute('src'), proof, 'this route is not the message-image one, and is shown as it is');
    await view.rerender(h(ToolImagePreview, { src: messageImage, name: 'shot.png', t, onClose() {} }));
    assert.equal($('img', dialog()), null, 'a message image is not a tool image'); assert.equal(textContent('p[role="status"]', dialog()), t('acp.imagePreviewUnavailable'));
    await view.rerender(h(ToolImagePreview, { src: proof, name: 'shot.png', t, onClose() {} }));
    await fire($('img', dialog()), event('error'));
    assert.equal(textContent('p[role="status"]', dialog()), t('acp.imagePreviewUnavailable'));
    await view.unmount();
  });

  // ---- composer-controls.js ---------------------------------------------------------------------------------------

  test('the add button asks for an attachment and is disabled with the composer', async () => {
    const added = [];
    const view = await mount(h('div', null, h(PermissionIcon), h(AttachmentButton, { onClick: () => added.push(1) })));
    assert.equal($$('svg', view.container).length, 2, 'both controls draw an icon');
    const button = $('button.rssh-native-composer-add', view.container);
    assert.equal(button.type, 'button'); assert.equal(button.getAttribute('title'), t('acp.addAttachment')); assert.equal(button.getAttribute('aria-label'), t('acp.addAttachment'));
    await click(button); assert.deepEqual(added, [1]);
    await view.rerender(h(AttachmentButton, { disabled: true, onClick() {} }));
    assert.equal($('button', view.container).disabled, true);
    await view.unmount();
  });

  test('an empty composer that is running stops from its primary control, which says it is stopping while a stop is under way', async () => {
    const stops = [], sends = [];
    const props = { running: true, onStop: () => stops.push(1), onSend: () => sends.push(1) };
    const view = await mount(h(ComposerControls, props));
    const primary = () => $('.rssh-native-composer-primary', view.container);
    assert.equal($$('button', view.container).length, 1, 'no separate stop while nothing is being sent');
    assert.equal(primary().getAttribute('aria-label'), t('acp.stop')); assert.equal(primary().getAttribute('aria-busy'), 'false'); assert.equal(primary().hasAttribute('data-sending'), false);
    assert.equal(primary().disabled, false);
    await click(primary()); assert.deepEqual(stops, [1]); assert.deepEqual(sends, [], 'the one control stops; it does not send an empty message');
    await view.rerender(h(ComposerControls, { ...props, busy: 'acpCancel' }));
    assert.equal(primary().getAttribute('aria-label'), t('acp.stopping')); assert.equal(primary().getAttribute('aria-busy'), 'true'); assert.equal(primary().getAttribute('data-sending'), '');
    assert.ok($('.rssh-native-composer-sendingSpinner', primary()), 'the face is a spinner while the stop is asked for');
    await view.rerender(h(ComposerControls, { ...props, busy: 'acpOther' }));
    assert.equal(primary().disabled, true, 'held while anything else is under way'); assert.equal(primary().getAttribute('aria-label'), t('acp.stop'));
    await view.rerender(h(ComposerControls, { ...props, disabled: true }));
    assert.equal(primary().disabled, true);
    await view.unmount();
  });

  test('a draft is queued, not stopped; a send not yet acknowledged keeps an independent stop; the mouse never takes the editor\u2019s focus', async () => {
    const stops = [], sends = [];
    const props = { onStop: () => stops.push(1), onSend: () => sends.push(1) };
    const view = await mount(h(ComposerControls, { ...props, running: true, draft: 'hello' }));
    let primary = () => $('.rssh-native-composer-primary', view.container);
    assert.equal($$('button', view.container).length, 1, 'a draft to send: no stop of its own');
    assert.equal(primary().getAttribute('aria-label'), t('acp.queue')); assert.equal(primary().getAttribute('aria-busy'), 'false');
    await click(primary()); assert.deepEqual(sends, [1], 'with a draft the primary control sends');
    await view.rerender(h(ComposerControls, { ...props, running: true, draft: 'hello', mode: 'steer' }));
    assert.equal(primary().getAttribute('aria-label'), t('acp.steer'), 'a steer, when that is the mode');
    await view.rerender(h(ComposerControls, { ...props, sending: true, draft: 'x' }));
    assert.equal($$('button', view.container).length, 1); assert.ok($('.rssh-native-composer-sendingSpinner', primary()), 'sending: a spinner on the face');
    assert.equal(primary().getAttribute('aria-busy'), 'true'); assert.equal(primary().getAttribute('data-sending'), '');
    assert.equal(primary().disabled, true, 'nothing is sent again while a send is in flight');
    await click(primary()); assert.deepEqual(sends, [1]);

    await view.rerender(h(ComposerControls, { ...props, running: true, sending: true }));
    const [stop, send] = $$('button', view.container);
    assert.equal(stop.getAttribute('aria-label'), t('acp.stop'), 'an independent stop beside the send');
    assert.equal(send.getAttribute('aria-label'), t('acp.sending')); assert.equal(send.getAttribute('aria-busy'), 'true'); assert.equal(send.getAttribute('data-sending'), '');
    const left = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    await fire(stop, left); assert.equal(left.defaultPrevented, true, 'the primary button does not move the focus from the editor');
    const right = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2 });
    await fire(send, right); assert.equal(right.defaultPrevented, false, 'another button is not the editor\u2019s concern');
    assert.equal(send.disabled, true, 'nothing is sent again while the send is in flight');
    await click(stop); await click(send);
    assert.deepEqual(stops, [1]); assert.deepEqual(sends, [1], 'the independent stop stops; the held send control does not send');
    await view.rerender(h(ComposerControls, { ...props, running: true, sending: true, busy: 'acpCancel', disabled: true }));
    assert.equal($$('button', view.container)[0].disabled, true, 'the independent stop is held too');
    await view.unmount();

    const idle = await mount(h(ComposerControls, { ...props, pendingKind: 'retry' }));
    primary = () => $('.rssh-native-composer-primary', idle.container);
    assert.equal(primary().getAttribute('aria-label'), t('acp.retrySubmission'), 'a submission to retry says so'); assert.equal(primary().disabled, true, 'nothing to send yet');
    await idle.unmount();
    for (const held of [{ readingFiles: true, draft: 'x' }, { busy: 'acpFiles', draft: 'x' }, { disabled: true, draft: 'x' }, {}]) {
      const blocked = await mount(h(ComposerControls, { ...props, ...held }));
      assert.equal($('.rssh-native-composer-primary', blocked.container).disabled, true, JSON.stringify(held));
      assert.equal($('.rssh-native-composer-primary', blocked.container).getAttribute('aria-label'), t('acp.send'));
      await blocked.unmount();
    }
  });

  // ---- native-composer-view.js ------------------------------------------------------------------------------------

  test('the composer draws its notices, attachments, editor, tools, activity and dock in the order a person reads them', async () => {
    const changed = [];
    const view = await mount(h(NativeComposerView, {
      notice: 'Kept for the agent', error: 'That file is too large', overlay: h('b', { className: 'the-overlay' }), accessory: h('i', { className: 'the-accessory' }),
      attachments: h('i', { className: 'the-attachments' }), editor: { value: 'hi', onChange: event => changed.push(event.target.value), placeholder: 'Ask' },
      add: h('button', { className: 'the-add' }, '+'), fileInput: h('input', { className: 'the-file' }), modes: h('span', { className: 'the-modes' }), left: h('span', { className: 'the-left' }),
      controls: h('span', { className: 'the-controls' }), activity: h('span', { className: 'the-activity' }), activityActive: true, primary: h('span', { className: 'the-primary' }),
      dock: h('span', { className: 'the-dock' }), showPlaceholder: true, placeholder: 'Ask something',
    }));
    const root = $('.rssh-native-composer-root', view.container);
    assert.equal(textContent('.rssh-native-composer-noticeError', root), 'That file is too large'); assert.equal($('.rssh-native-composer-noticeError', root).getAttribute('role'), 'alert');
    assert.equal(textContent('.rssh-native-composer-notice:not(.rssh-native-composer-noticeError)', root), 'Kept for the agent');
    assert.equal($('.rssh-native-composer-notice:not(.rssh-native-composer-noticeError)', root).getAttribute('role'), 'status');
    const card = $('.rssh-native-composer-card', root);
    assert.equal(card.getAttribute('data-composer-card'), ''); assert.equal(card.tabIndex, -1);
    assert.deepEqual([...card.children].map(child => child.className), [
      'rssh-native-composer-overlayAnchor', 'rssh-native-composer-accessory', 'the-attachments', 'rssh-native-composer-scroll', 'rssh-native-composer-row',
    ], 'overlays, then accessories, attachments, the editor, and the controls');
    assert.equal($('.rssh-native-composer-overlayAnchor', card).getAttribute('data-composer-overlay'), '');
    assert.ok($('.rssh-native-composer-overlayAnchor .the-overlay', card)); assert.ok($('.rssh-native-composer-accessory .the-accessory', card));
    const scroll = $('.rssh-native-composer-scroll', card);
    assert.equal(scroll.getAttribute('data-input-scroll'), '');
    const textarea = $('textarea.rssh-native-composer-input', scroll);
    assert.equal(textarea.value, 'hi'); assert.equal(textarea.getAttribute('placeholder'), 'Ask'); assert.equal(textarea.rows, 1);
    await typeInto(textarea, 'hello'); assert.deepEqual(changed, ['hello'], 'the editor is the owner\u2019s: it is told what was typed');
    assert.equal(textarea.value, 'hi', 'and shows what the owner gives it, not what was typed, until the owner says otherwise');
    assert.equal(textContent('.rssh-native-composer-placeholder', scroll), 'Ask something'); assert.equal($('.rssh-native-composer-placeholder', scroll).getAttribute('aria-hidden'), 'true');
    const row = $('.rssh-native-composer-row', card);
    assert.equal($('.rssh-native-composer-tools', row).hidden, true, 'the tools give way to the expanded activity');
    assert.ok($('.rssh-native-composer-tools .the-add', row)); assert.ok($('.rssh-native-composer-tools .the-file', row)); assert.ok($('.rssh-native-composer-modes .the-modes', row)); assert.ok($('.rssh-native-composer-tools .the-left', row));
    assert.ok($('.rssh-native-composer-trailingActive', row));
    assert.equal($('.rssh-native-composer-standardControls', row).hidden, true); assert.ok($('.rssh-native-composer-standardControls .the-controls', row));
    assert.ok($('.rssh-native-composer-activityExpanded .the-activity', row), 'the activity, expanded'); assert.ok($('.the-primary', row));
    assert.equal($('[data-composer-dock]', root).getAttribute('data-composer-dock'), ''); assert.ok($('.the-dock', root));

    await view.rerender(h(NativeComposerView, { editor: {}, controls: h('i', { className: 'the-controls' }) }));
    assert.equal($('.rssh-native-composer-notice', view.container), null, 'nothing to say: said nothing');
    assert.equal(textarea.value, 'hi', 'an editor given no value keeps what it holds'); assert.equal($('textarea', view.container).getAttribute('placeholder'), null);
    assert.equal($('.rssh-native-composer-placeholder', view.container), null, 'no placeholder unless asked');
    const tools = $('.rssh-native-composer-tools', view.container);
    assert.equal(tools.hidden, false); assert.equal(tools.childElementCount, 1, 'only the modes slot, which is empty');
    assert.equal($('.rssh-native-composer-trailing', view.container).classList.contains('rssh-native-composer-trailingActive'), false);
    assert.equal($('.rssh-native-composer-activity', view.container), null); assert.equal($('.rssh-native-composer-dock', view.container).childElementCount, 0);
    await view.unmount();
  });

  test('a press on the card\u2019s blank space focuses the editor without moving the caret, and leaves controls, overlays and the scroll area alone', async () => {
    const focused = [], cardEvents = [];
    const editorRef = { current: null };
    const props = {
      editor: { readOnly: false }, editorRef, showPlaceholder: true, placeholder: 'p',
      add: h('button', { className: 'the-add' }, '+'), overlay: h('button', { className: 'the-overlay' }), left: h('span', { className: 'the-left', tabIndex: 0 }),
      cardProps: { onMouseDown: event => cardEvents.push(event.type) },
    };
    const view = await mount(h(NativeComposerView, props));
    const card = () => $('.rssh-native-composer-card', view.container);
    const textarea = $('textarea', view.container);
    assert.equal(editorRef.current, textarea, 'the caller\u2019s ref receives the editor');
    textarea.focus = options => focused.push(options);
    const untouched = async element => {
      const press = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
      await fire(element, press);
      assert.equal(press.defaultPrevented, false); assert.deepEqual(focused, []);
    };
    await untouched($('.the-add', view.container));
    await untouched($('.the-overlay', view.container));
    await untouched($('.the-left', view.container));
    await untouched($('.rssh-native-composer-grow', view.container));
    await untouched($('.rssh-native-composer-placeholder', view.container));
    await untouched(textarea);
    assert.deepEqual(cardEvents, Array(6).fill('mousedown'), 'the owner is told of every press first, whatever follows');

    const blank = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    await fire(card(), blank);
    assert.equal(blank.defaultPrevented, true, 'the browser\u2019s own focus change is prevented');
    assert.deepEqual(focused, [{ preventScroll: true }], 'and the editor is focused in place');
    const other = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2 });
    await fire(card(), other);
    assert.equal(other.defaultPrevented, false); assert.equal(focused.length, 1, 'another button is not a press on blank space');

    await view.rerender(h(NativeComposerView, { ...props, editor: { readOnly: true } }));
    await pressOn(card());
    assert.equal(focused.length, 1, 'a read-only editor is not focused');
    await view.rerender(h(NativeComposerView, { ...props, cardProps: { onMouseDown: event => { cardEvents.push(event.type); event.preventDefault(); } } }));
    const handled = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    await fire(card(), handled);
    assert.equal(focused.length, 1, 'a press the owner has already handled is left alone');
    await view.unmount();
  });

  // ---- status.js ---------------------------------------------------------------------------------------------------

  test('a starting conversation shows a spinner and its hint; a failed one names its code and what happened, as an alert', async () => {
    const view = await mount(h(ConversationStatus, { kind: 'pending' }));
    const section = () => $('section.rssh-status', view.container);
    assert.equal(section().getAttribute('data-kind'), 'pending'); assert.equal(section().getAttribute('role'), 'status');
    assert.equal(textContent('.rssh-status-title', section()), t('status.starting'));
    assert.equal(textContent('.rssh-status-description', section()), t('status.startingHint'));
    assert.equal($('.rssh-status-spinner', section()).getAttribute('role'), 'img'); assert.equal($('.rssh-status-spinner', section()).getAttribute('aria-label'), t('status.starting'));
    assert.equal($('code', section()), null); assert.equal($$('button', section()).length, 0);

    await view.rerender(h(ConversationStatus, { kind: 'pending', title: 'Connecting', meta: 'Opening SSH' }));
    assert.equal(textContent('.rssh-status-title', section()), 'Connecting'); assert.equal(textContent('.rssh-status-description', section()), 'Opening SSH');
    assert.equal($('.rssh-status-spinner', section()).getAttribute('aria-label'), 'Connecting');

    const retried = [];
    await view.rerender(h(ConversationStatus, { kind: 'error', code: 'ssh_timeout', description: 'The connection timed out', onRetry: () => retried.push(1) }));
    assert.equal(section().getAttribute('role'), 'alert'); assert.equal(section().getAttribute('data-kind'), 'error');
    assert.ok($('svg.rssh-status-icon', section()), 'a warning, not a spinner');
    // A failure is named for what went wrong: a timeout is a connection failure, not only a failure in general.
    assert.equal(textContent('.rssh-status-title', section()), t('status.connectionFailed'));
    // The code is not printed on the page since 3.0.0-rc.151 (inventory 8.2): the app itself prints one only when history fails to load. It
    // stays with the title, as the title's own `title`.
    assert.equal($('code', section()), null, 'no error code under the title');
    assert.equal($('.rssh-status-title', section()).getAttribute('title'), 'ssh_timeout');
    assert.equal(textContent('.rssh-status-description', section()), 'The connection timed out');
    const retry = buttonNamed(t('status.retry'), section());
    assert.ok(retry.classList.contains('rssh-native-button-primary'), 'with nothing to prepare, retrying is the way forward');
    await click(retry); assert.deepEqual(retried, [1]);
    assert.equal($('.rssh-status-note', section()), null);

    await view.rerender(h(ConversationStatus, { kind: 'error' }));
    assert.equal($('code', section()), null, 'no code reported: none shown'); assert.equal($('.rssh-status-title', section()).getAttribute('title'), null, 'and no title either');
    assert.equal(textContent('.rssh-status-description', section()), t('status.failed'));
    assert.equal($$('button', section()).length, 0, 'no way forward offered: none drawn');
    await view.unmount();
  });

  test('a history the application itself could not load is said once in the application\u2019s words: not a failed start, nothing to retry', async () => {
    const retried = [];
    const reason = 'The application could not load this conversation\'s history, so its remote Agent was not started: stored log is corrupt: SessionFormatError: system/message requires a protected first surface head';
    const view = await mount(h(ConversationStatus, { kind: 'error', code: 'native_session_unreadable', description: reason, onRetry: () => retried.push('retry'), onRecreate: () => retried.push('recreate') }));
    const section = $('section.rssh-status', view.container);
    assert.equal(section.getAttribute('role'), 'alert'); assert.equal(section.getAttribute('data-kind'), 'error');
    // What is said is what happened: the history could not be read. It is neither a remote session that failed to start, nor a
    // Session called not blank, and no action is offered that could not succeed.
    assert.equal(textContent('.rssh-status-title', section), t('status.unreadable'));
    assert.notEqual(textContent('.rssh-status-title', section), t('status.failed'));
    assert.doesNotMatch(section.textContent, /not blank|native_session_not_blank/i);
    assert.equal($('.rssh-status-title', section).getAttribute('title'), 'native_session_unreadable', 'the code stays with the title, not on the page');
    assert.equal($('code', section), null);
    assert.ok(textContent('.rssh-status-description', section).endsWith('system/message requires a protected first surface head'), 'the application\u2019s own reason is kept whole');
    assert.equal($$('button', section).length, 0, 'nothing can be retried: no button is drawn');
    assert.deepEqual(retried, []);
    for (const language of ['zh', 'en']) assert.ok(statusMessages[language]['status.unreadable'] && statusMessages[language]['status.unreadable'] !== statusMessages[language]['status.failed']);
    await view.unmount();
  });

  test('a failure that needs the runtime prepared offers to prepare it, with retry beside it as the lesser action; both are held while busy', async () => {
    const calls = [];
    const props = { kind: 'error', code: 'remote_node_missing', nodeMissing: true, needsPrepare: true, onPrepare: () => calls.push('prepare'), onRetry: () => calls.push('retry') };
    const view = await mount(h(ConversationStatus, props));
    const section = () => $('section.rssh-status', view.container);
    assert.equal(textContent('.rssh-status-note', section()), t('status.nodeHint'), 'the hint says what is missing');
    const [prepare, retry] = $$('button', section());
    assert.equal(prepare.textContent, t('status.prepare')); assert.ok(prepare.classList.contains('rssh-native-button-primary'));
    assert.equal(retry.textContent, t('status.retry')); assert.ok(retry.classList.contains('rssh-native-button-ghost'), 'retrying before the runtime exists is the lesser action');
    await click(prepare); await click(retry); assert.deepEqual(calls, ['prepare', 'retry']);

    await view.rerender(h(ConversationStatus, { ...props, nodeMissing: false }));
    assert.equal(textContent('.rssh-status-note', section()), t('status.prepareHint'));
    await view.rerender(h(ConversationStatus, { ...props, busy: true }));
    assert.ok($$('button', section()).every(button => button.disabled), 'held while busy');
    assert.equal(buttonNamed(t('status.retrying'), section()), retry, 'and says it is retrying');
    await view.rerender(h(ConversationStatus, { ...props, onPrepare: undefined }));
    assert.equal($$('button', section()).length, 1, 'no way to prepare: not offered');
    await view.unmount();
  });

  test('a lost remote execution is not retried: it is rebuilt, and only after a second click confirms it', async () => {
    const rebuilt = [];
    const props = { kind: 'error', code: 'remote_broker_lost', onRecreate: () => rebuilt.push(1), onRetry() {} };
    const view = await mount(h(ConversationStatus, props));
    const section = () => $('section.rssh-status', view.container);
    assert.equal(textContent('.rssh-status-note', section()), t('status.recreateHint'));
    assert.equal($$('button', section())[0].classList.contains('rssh-native-button-ghost'), true, 'retry is lesser than rebuilding here');
    await click(buttonNamed(t('status.recreate'), section()));
    assert.deepEqual(rebuilt, [], 'one click only arms it');
    await click(buttonNamed(t('status.recreateConfirm'), section()));
    assert.deepEqual(rebuilt, [1], 'the second click rebuilds');
    await view.rerender(h(ConversationStatus, { ...props, busy: true }));
    assert.equal(buttonNamed(t('status.recreateConfirm'), section()).disabled, true, 'held while busy, and still asking for confirmation');
    await view.unmount();
  });

  test('the prepare dialog says what will be installed and where, and holds its controls while busy', async () => {
    const confirmed = [], closed = [];
    const plan = { description: 'Install the pinned runtime', runtimeDir: '~/.dsh-remote', nodeRequirement: '>= 22', packages: ['node@22.11.0', '@wujiaming88/dsh-remote-agent@3.0.0-rc.1'] };
    const props = { plan, onConfirm: () => confirmed.push(1), onClose: () => closed.push(1) };
    const view = await mount(h(PrepareRuntimeDialog, props));
    const dialog = () => $('dialog.rssh-prepare-dialog', view.container);
    assert.equal(textContent('.rssh-native-modal-title', dialog()), t('status.prepare'));
    assert.equal(textContent('.rssh-prepare-body > p', dialog()), 'Install the pinned runtime');
    assert.deepEqual($$('.rssh-prepare-row', dialog()).map(row => [textContent('.rssh-prepare-label', row), textContent('code', row)]), [[t('status.runtimeDir'), '~/.dsh-remote'], [t('status.nodeRequirement'), '>= 22']]);
    assert.deepEqual($$('.rssh-prepare-list li', dialog()).map(item => [textContent('.rssh-prepare-name', item), textContent('.rssh-prepare-version', item)]), [['node', '22.11.0'], ['@wujiaming88/dsh-remote-agent', '3.0.0-rc.1']], 'a name is split from its version at the last @');
    assert.equal(textContent('.rssh-status-note', dialog()), t('status.safety'));
    await click(buttonNamed(t('status.confirm'), dialog())); assert.deepEqual(confirmed, [1]);
    await click(buttonNamed(t('status.close'), dialog())); assert.deepEqual(closed, [1]);
    await click($('.rssh-native-modal-close', dialog())); assert.deepEqual(closed, [1, 1], 'the dialog\u2019s own close button closes it');
    const cancel = event('cancel');
    await fire(dialog(), cancel);
    assert.equal(cancel.defaultPrevented, true, 'Escape is not left to close the dialog by itself'); assert.deepEqual(closed, [1, 1, 1]);

    await view.rerender(h(PrepareRuntimeDialog, { ...props, busy: true }));
    assert.ok($$('.rssh-native-modal-footer button', dialog()).every(button => button.disabled), 'busy: every footer control is held');
    assert.equal(textContent('.rssh-native-modal-footer .rssh-native-button-primary', dialog()), t('status.retrying'), 'and the primary one says so');
    await click($('.rssh-native-modal-close', dialog())); assert.equal(closed.length, 3, 'the X is still there, and still refused while busy');
    await fire(dialog(), event('cancel')); assert.equal(closed.length, 3, 'not closed while busy');

    await view.rerender(h(PrepareRuntimeDialog, { props: undefined, onConfirm() {}, onClose() {} }));
    assert.equal(textContent('.rssh-prepare-body > p', dialog()), ''); assert.equal($('.rssh-prepare-row', dialog()), null); assert.equal($('.rssh-prepare-packages', dialog()), null);
    await view.rerender(h(PrepareRuntimeDialog, { plan: { packages: 'node@22' }, onConfirm() {}, onClose() {} }));
    assert.equal($('.rssh-prepare-packages', dialog()), null, 'packages that are not a list are shown as none');
    await view.rerender(h(PrepareRuntimeDialog, { plan: { packages: ['@scope/pkg@1@2.0.0'] }, onConfirm() {}, onClose() {} }));
    assert.deepEqual($$('.rssh-prepare-list li', dialog()).map(item => textContent('.rssh-prepare-name', item) + ' @ ' + textContent('.rssh-prepare-version', item)), ['@scope/pkg@1 @ 2.0.0']);
    await view.unmount();
  });

  // ---- native-message-view.js -------------------------------------------------------------------------------------

  test('a message\u2019s usage is a reading, and a click opens the turn\u2019s figures; Escape closes it', async () => {
    const usage = { total: 1234, input: 100, cacheRead: 300, cacheWrite: 5, output: 25, cacheHit: 74.07, model: 'ark/deepseek-flash' };
    const labels = { model: 'Model', cacheHit: 'Cache hit', input: 'Input', cacheRead: 'Cache read', cacheWrite: 'Cache write', output: 'Output' };
    const view = await mount(h(NativeMessageUsage, { tokens: '1.2K', usage, label: 'Context', title: 'This turn', hint: 'At the turn\u2019s end', labels, t }));
    const trigger = $('button.rssh-turn-usage-trigger', view.container);
    assert.equal(trigger.getAttribute('aria-label'), `This turn: ${turnUsageText(usage)}`); assert.equal(trigger.getAttribute('aria-haspopup'), 'dialog');
    assert.equal(trigger.getAttribute('aria-expanded'), 'false'); assert.equal(trigger.getAttribute('title'), 'At the turn\u2019s end');
    assert.equal(textContent('.rssh-native-message-usage', view.container), 'Context 1.2K tok');
    await click(trigger);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    const panel = $('.rssh-turn-usage-panel', view.container);
    assert.equal(panel.getAttribute('role'), 'dialog'); assert.equal(panel.getAttribute('aria-label'), 'This turn'); assert.equal(panel.hidden, false);
    assert.equal(textContent('.rssh-turn-usage-total', panel), turnUsageText(usage));
    const rows = rowsOf('.rssh-turn-usage-row', panel);
    assert.deepEqual(rows, turnUsageRows(usage, labels)); assert.deepEqual(rows[0], ['Model', 'ark/deepseek-flash']); assert.deepEqual(rows[1], ['Cache hit', formatPercentage(74.07)]);
    await press(trigger, 'Escape');
    assert.equal(trigger.getAttribute('aria-expanded'), 'false'); assert.equal(panel.hidden, true);
    await press(trigger, 'Escape'); assert.equal(trigger.getAttribute('aria-expanded'), 'false', 'already closed: nothing more happens');
    await click(trigger); assert.equal(trigger.getAttribute('aria-expanded'), 'true'); await click(trigger); assert.equal(trigger.getAttribute('aria-expanded'), 'false');

    // The app draws a usage pill only for a Turn whose tokens it has (TurnTailNodeView.tsx:75-77): with nothing reported there is no pill at all,
    // and no reading with a dash in it.
    await view.rerender(h(NativeMessageUsage, { tokens: null, usage: null, label: 'Context', title: 'This turn', hint: 'Not reported', labels, t }));
    assert.equal(view.container.childElementCount, 0, 'no figures for the turn: no pill and no dialog');
    assert.doesNotMatch(view.container.textContent, /\u2014/, 'no dash stands in for a figure nobody reported');
    // A field the Agent did not report has no row in the dialog (TurnUsagePanel.tsx:68-94).
    const partial = { total: 1200, input: 900, cacheRead: 300, cacheWrite: null, output: null, cacheHit: 25, model: null };
    await view.rerender(h(NativeMessageUsage, { tokens: '1.2K', usage: partial, label: 'Context', title: 'This turn', hint: 'At the turn\u2019s end', labels, t }));
    const partialTrigger = $('button.rssh-turn-usage-trigger', view.container);
    assert.ok(partialTrigger, 'a report with a total and some fields is a pill that opens its figures');
    assert.equal(textContent('.rssh-native-message-usage', view.container), 'Context 1.2K tok');
    await click(partialTrigger);
    assert.deepEqual(rowsOf('.rssh-turn-usage-row', view.container), [['Cache hit', '25%'], ['Input', '900 tok'], ['Cache read', '300 tok']], 'the rows are the reported fields only: no model, no cache write, no output, no dash');
    assert.equal($('.rssh-turn-usage-panel', view.container).textContent.includes('\u2014'), false);
    // Only a total was reported: the reading stands as it is, with nothing to open.
    const totalOnly = { total: 500, input: null, cacheRead: null, cacheWrite: null, output: null, cacheHit: null, model: null };
    await view.rerender(h(NativeMessageUsage, { tokens: '500', usage: totalOnly, label: 'Context', title: 'This turn', hint: 'At the turn\u2019s end', labels, t }));
    assert.equal($('button.rssh-turn-usage-trigger', view.container), null, 'no rows to open: no control');
    const reading = $('.rssh-native-message-usage', view.container);
    assert.equal(reading.tagName, 'SPAN'); assert.equal(reading.getAttribute('title'), 'At the turn\u2019s end'); assert.equal(reading.getAttribute('aria-label'), 'This turn: 500 tok');
    assert.equal(reading.textContent, 'Context 500 tok');
    await view.unmount();
  });

  test('the copy action copies the message text, says it did, and says when it cannot', async () => {
    const copied = [];
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: async text => { copied.push(text); } }, configurable: true });
    const labels = { copy: 'Copy', copied: 'Copied', copyFailed: 'Select the text and copy it yourself' };
    const view = await mount(h(NativeMessageCopy, { text: 'all of it\nand more', labels, iconOnly: true }));
    const button = () => $('button', view.container);
    assert.ok(button().classList.contains('rssh-native-message-action')); assert.equal(button().getAttribute('data-icon-only'), 'true'); assert.equal(button().getAttribute('aria-label'), 'Copy');
    await click(button());
    assert.deepEqual(copied, ['all of it\nand more']);
    assert.equal(button().getAttribute('aria-label'), 'Copied'); assert.equal(textContent('.rsui-copy-feedback', view.container), 'Copied');
    Object.defineProperty(window.navigator, 'clipboard', { value: undefined, configurable: true });
    await view.rerender(h(NativeMessageCopy, { text: 'other', labels, iconOnly: false }));
    assert.ok(button().classList.contains('rssh-native-message-extra')); assert.equal(button().textContent, 'Copy', 'not an icon only: the word is shown');
    await click(button());
    assert.equal(textContent('.rsui-copy-error', view.container), 'Select the text and copy it yourself');
    await view.unmount();
  });

  test('a message\u2019s clock and actions are drawn as given, and no time is drawn when none was reported', async () => {
    const view = await mount(h('div', null,
      h(NativeMessageActions, { clock: 'end' }, h('i', { className: 'the-action' })),
      h(NativeMessageTime, { time: '10:05', dateTime: '2026-01-02T02:05:00.000Z', label: 'Sent' }),
      h(NativeMessageTime, { time: '10:06' }),
      h(NativeMessageTime, { time: null })));
    const actions = $('.rssh-native-message-actions', view.container);
    assert.equal(actions.getAttribute('data-clock'), 'end'); assert.ok($('.the-action', actions));
    const times = $$('time', view.container);
    assert.equal(times.length, 2, 'a message without a time has no time element');
    assert.equal(times[0].textContent, '10:05'); assert.equal(times[0].getAttribute('datetime'), '2026-01-02T02:05:00.000Z');
    assert.equal(times[0].getAttribute('title'), 'Sent'); assert.equal(times[0].getAttribute('aria-label'), 'Sent 10:05');
    assert.equal(times[1].getAttribute('aria-label'), null, 'no label: none read out');
    await view.unmount();
  });

  test('what a message quotes is drawn as a card above the bubble, and the quote marks the agent reads are not shown in the bubble', async () => {
    const view = await mount(h(NativeUserMessage, { label: 'Your message', text: '> the first line\n> of a quote\n\nplease change this', attachments: h('i', { className: 'the-attachments' }), delivery: 'queued', source: h('i', { className: 'the-source' }), actions: h('i', { className: 'the-actions' }), latest: true, pending: true }));
    const article = $('article.rssh-native-user', view.container);
    assert.equal(article.getAttribute('aria-label'), 'Your message');
    assert.equal(article.getAttribute('data-actions-reveal'), 'always', 'the latest message\u2019s actions are always in reach'); assert.equal(article.getAttribute('data-pending-steering'), '');
    assert.ok($('.the-source', article)); assert.ok($('.rssh-native-user-stack .the-attachments', article), 'attachments come first'); assert.ok($('.the-actions', article), 'actions sit outside the stack');
    const quote = $('.rssh-native-user-quote', article);
    assert.equal(quote.tagName, 'BLOCKQUOTE'); assert.equal(quote.getAttribute('title'), 'the first line\nof a quote');
    assert.equal(textContent('.rssh-native-user-quoteMark', quote), '\u201c'); assert.equal(textContent('.rssh-native-user-quoteText', quote), 'the first line\nof a quote');
    const bubble = $('.rssh-native-user-bubble', article);
    assert.equal(bubble.textContent, 'please change this'); assert.equal(bubble.getAttribute('data-message-bubble'), ''); assert.equal(bubble.getAttribute('data-text-interaction-source'), '');
    assert.equal(textContent('.rssh-message-delivery', article), 'queued'); assert.equal($('.rssh-message-delivery', article).hasAttribute('title'), false, 'a line with no longer explanation has no hover text');
    await view.rerender(h(NativeUserMessage, { label: 'Your message', text: 'a queued one', delivery: 'Queued for the next turn', deliveryHint: 'The adapter cannot inject messages; queued for the next turn.' }));
    assert.equal(textContent('.rssh-message-delivery', view.container), 'Queued for the next turn', 'the line says what became of the message, in a few words');
    assert.equal($('.rssh-message-delivery', view.container).getAttribute('title'), 'The adapter cannot inject messages; queued for the next turn.', 'and the protocol\u2019s reason is its hover text');
    assert.ok(quote.compareDocumentPosition(bubble) & Node.DOCUMENT_POSITION_FOLLOWING, 'the quote is above the bubble');

    await view.rerender(h(NativeUserMessage, { label: 'Your message', text: 'a plain message\n\nwith two paragraphs' }));
    assert.equal($('.rssh-native-user-quote', view.container), null, 'a message that quotes nothing is shown as it was');
    assert.equal(textContent('.rssh-native-user-bubble', view.container), 'a plain message\n\nwith two paragraphs');
    assert.equal($('article', view.container).getAttribute('data-actions-reveal'), 'hover'); assert.equal($('article', view.container).hasAttribute('data-pending-steering'), false);
    assert.equal($('.rssh-message-delivery', view.container), null);
    await view.rerender(h(NativeUserMessage, { label: 'Your message', text: '> only a quote' }));
    assert.equal($('.rssh-native-user-bubble', view.container), null, 'a message that is only a quote has no bubble of its own');
    await view.unmount();
  });

  test('an assistant message marks its streaming and its interruption, with its actions in a footer when it has any', async () => {
    const view = await mount(h(NativeAssistantMessage, { label: 'Agent reply', streaming: true, source: h('i', { className: 'the-source' }), body: h('p', null, 'Part of a reply'), actions: h('i', { className: 'the-actions' }),
      interrupted: { text: 'Stopped', hint: 'The person stopped the turn' } }));
    const article = $('article.rssh-native-assistant', view.container);
    assert.equal(article.getAttribute('aria-label'), 'Agent reply'); assert.equal(article.getAttribute('data-streaming'), ''); assert.equal(article.getAttribute('data-actions-reveal'), 'hover', 'a reply that does not close the last Turn waits for hover or focus');
    assert.ok($('.the-source', article)); assert.equal(textContent('.rssh-native-assistant-body p', article), 'Part of a reply');
    assert.equal(textContent('.rssh-native-assistant-stopped', article), 'Stopped', 'a reply that was cut off says so, in one word');
    assert.equal($('.rssh-native-assistant-stopped', article).getAttribute('title'), 'The person stopped the turn', 'what the Host recorded of why is the badge\u2019s hover text');
    assert.ok($('.rssh-native-assistant-footer .the-actions', article));
    await view.rerender(h(NativeAssistantMessage, { label: 'Agent reply', body: h('p', null, 'Part'), interrupted: { text: 'Stopped', hint: null } }));
    assert.equal($('.rssh-native-assistant-stopped', article).hasAttribute('title'), false, 'a stop the Host needs no more to say: no hover text');
    await view.rerender(h(NativeAssistantMessage, { label: 'Agent reply', body: h('p', null, 'Done'), actions: h('i', { className: 'the-actions' }), latest: true }));
    assert.equal(article.getAttribute('data-actions-reveal'), 'always', 'the reply that closes the last Turn keeps its actions in reach, as the app\u2019s does (TurnTailNodeView.tsx:62)');
    await view.rerender(h(NativeAssistantMessage, { label: 'Agent reply', body: h('p', null, 'Done') }));
    assert.equal(article.hasAttribute('data-streaming'), false); assert.equal($('.rssh-native-assistant-stopped', article), null); assert.equal($('.rssh-native-assistant-footer', article), null);
    await view.unmount();
  });

  // ---- usage.js ----------------------------------------------------------------------------------------------------

  test('Escape on an open statistics popover closes it and is kept from the page; closed, or for another key, the page keeps it', () => {
    const calls = [];
    const key = name => ({ key: name, preventDefault: () => calls.push('prevent'), stopPropagation: () => calls.push('stop') });
    dismissUsagePopover(key('Tab'), true, () => calls.push('close')); dismissUsagePopover(key('Escape'), false, () => calls.push('close'));
    assert.deepEqual(calls, []);
    dismissUsagePopover(key('Escape'), true, () => calls.push('close'));
    assert.deepEqual(calls, ['prevent', 'stop', 'close']);
  });

  test('the context meter draws nothing until both the used and the capacity are known, then reads as a ring with its figures and a dialog', async () => {
    const view = await mount(h(UsageMeter, { state: {} }));
    assert.equal(view.container.childElementCount, 0, 'no figures: nothing, not an empty ring');
    const state = { usage: { used: 23040, size: 256000 }, config: { model: 'ark/deepseek-flash', reasoningEffort: 'high', mode: 'plan' } };
    const details = () => usageDetails(state);
    await view.rerender(h(UsageMeter, { state }));
    const trigger = $('.rssh-meter-trigger', view.container);
    const reading = formatPercentage(details().percent);
    assert.equal(trigger.getAttribute('aria-label'), `${t('usage.context')} ${reading}`); assert.equal(trigger.getAttribute('data-tone'), 'normal');
    assert.equal(textContent('.rssh-meter-reading', trigger), reading);
    assert.equal($('svg', trigger).getAttribute('viewBox'), '0 0 14 14');
    assert.equal($('.rssh-meter-fill', trigger).getAttribute('stroke-dasharray'), `${2 * Math.PI * 5.5 * details().barPercent / 100} ${2 * Math.PI * 5.5}`, 'the arc is the share of the ring');
    await click(trigger);
    const panel = $('.rssh-meter-panel', view.container);
    assert.equal(panel.hidden, false); assert.equal(panel.getAttribute('role'), 'dialog'); assert.equal(panel.getAttribute('aria-label'), t('usage.title')); assert.equal($('.rssh-meter-card', panel).getAttribute('data-tone'), 'normal');
    assert.equal(textContent('.rssh-meter-percent', panel), reading);
    assert.equal(textContent('.rssh-meter-figures', panel), `~${formatTokens(23040)} / ${formatTokens(256000)}`);
    assert.equal($('.rssh-meter-segment', panel).style.width, `${details().barPercent}%`);
    assert.deepEqual(rowsOf('.rssh-meter-row', panel), [[t('usage.model'), 'ark/deepseek-flash'], [t('usage.reasoning'), 'high'], [t('usage.mode'), 'plan']]);
    await press(trigger, 'Escape');
    assert.equal(panel.hidden, true, 'Escape on the trigger closes the dialog');

    const rerender = (usage, config) => view.rerender(h(UsageMeter, { state: { usage, config } }));
    await rerender({ used: 0, size: 100000 });
    assert.equal(textContent('.rssh-meter-reading', view.container), '0%');
    await click($('.rssh-meter-trigger', view.container));
    assert.deepEqual(rowsOf('.rssh-meter-row', view.container), [], 'the Agent named neither the model nor the reasoning level nor the mode: the dialog has no row for them, and no 「尚未报告」');
    assert.doesNotMatch(textContent('.rssh-meter-panel', view.container), /尚未报告|Not reported/);
    // One of the three named: one row.
    await rerender({ used: 0, size: 100000 }, { model: 'ark/deepseek-flash' });
    assert.deepEqual(rowsOf('.rssh-meter-row', view.container), [[t('usage.model'), 'ark/deepseek-flash']], 'a field that was reported keeps its row, alone');
    await rerender({ used: 120, size: 100 });
    assert.equal($('.rssh-meter-trigger', view.container).getAttribute('data-tone'), 'error', 'over the capacity: an error');
    assert.equal(textContent('.rssh-meter-reading', view.container), '120%', 'the reading is the true share');
    await click($('.rssh-meter-trigger', view.container));
    assert.equal($('.rssh-meter-segment', view.container).style.width, '100%', 'the bar stops at its track');
    await rerender({ used: 95, size: 100 });
    assert.equal($('.rssh-meter-trigger', view.container).getAttribute('data-tone'), 'warning');
    await click($('.rssh-meter-trigger', view.container));
    assert.equal($('.rssh-meter-panel', view.container).hidden, false);
    await view.rerender(h(UsageMeter, { state: {} }));
    assert.equal(view.container.childElementCount, 0, 'the figures went away: so does the meter');
    await view.rerender(h(UsageMeter, { state }));
    assert.equal($('.rssh-meter-panel', view.container).hidden, true, 'and the dialog it had open is closed, not reopened');
    await view.unmount();
  });

  test('the turn pill counts completed, cancelled and interrupted turns apart and ages the whole session, in a dialog that says each', async () => {
    // The pill reads the clock every 30 s; the test turns that clock itself.
    const real = { setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval, now: Date.now };
    let alarm, cleared = 0, now = 1_000_000;
    globalThis.setInterval = (fn, ms) => { alarm = { fn, ms }; return 77; };
    globalThis.clearInterval = id => { if (id === 77) cleared++; };
    Date.now = () => now;
    try {
      const turn = status => ({ status });
      const state = { binding: { startedAt: now - 65_000 }, turns: { a: turn('completed'), b: turn('cancelled'), c: turn('interrupted'), d: turn('completed') } };
      const view = await mount(h(SessionStatsPill, { state: {} }));
      assert.equal(view.container.childElementCount, 0, 'a session with no turn at all shows no pill');
      await view.rerender(h(SessionStatsPill, { state }));
      const pill = $('.rssh-stat-pill', view.container);
      const reading = [t('stats.turnsLabel', { count: 2 }), t('stats.cancelled', { count: 1 })].join(' \u00b7 ');
      assert.equal(pill.getAttribute('data-composer-stat'), 'activity'); assert.equal(pill.getAttribute('aria-haspopup'), 'dialog');
      assert.deepEqual($$('.rssh-stat-label-seg', pill).map(segment => segment.textContent), [t('stats.turnsLabel', { count: 2 }), t('stats.cancelled', { count: 1 })], 'completed and cancelled are never summed');
      assert.equal(textContent('.rssh-stat-sep', pill), '\u00b7', 'joined by the dock\u2019s separator'); assert.equal(pill.getAttribute('aria-label'), `${t('stats.title')}: ${reading}`);
      await click(pill);
      const panel = $('.rssh-stat-panel', view.container);
      assert.equal(panel.getAttribute('role'), 'dialog'); assert.equal(panel.getAttribute('aria-label'), t('stats.title'));
      assert.equal($('.rssh-stat-title-value', panel), null, 'the turn dialog has no headline figure');
      const rows = () => rowsOf('.rssh-stat-row', panel);
      assert.deepEqual(rows(), [[t('stats.completed'), t('stats.turnsCount', { count: 2 })], [t('stats.cancelledLabel'), t('stats.turnsCount', { count: 1 })], [t('stats.interrupted'), t('stats.turnsCount', { count: 1 })], [t('stats.elapsed'), '1m 5s']], 'an interrupted turn is stated, not folded into a count');
      alarm.fn(); assert.equal(rows()[3][1], '1m 5s', 'the age is recomputed only when the pill renders again');
      await view.rerender(h(SessionStatsPill, { state: { ...state, running: true } }));
      assert.ok($$('.rssh-stat-label-seg', view.container).some(segment => segment.textContent === t('stats.running')), 'a running turn is announced');
      await view.rerender(h(SessionStatsPill, { state: { turns: { x: turn('interrupted') } } }));
      assert.deepEqual($$('.rssh-stat-label-seg', view.container).map(segment => segment.textContent), [t('stats.turnsLabel', { count: 1 })], 'a session whose every turn lost its stop still had turns');
      await click($('.rssh-stat-pill', view.container));
      assert.deepEqual(rowsOf('.rssh-stat-row', view.container), [[t('stats.completed'), t('stats.turnsCount', { count: 0 })], [t('stats.interrupted'), t('stats.turnsCount', { count: 1 })], [t('stats.elapsed'), '\u2014']], 'no cancelled turn: no cancelled row; no start known: no age');
      await press($('.rssh-stat-pill', view.container), 'Escape');
      assert.equal($('.rssh-stat-panel', view.container).hidden, true);
      await view.unmount();
      assert.equal(alarm.ms, 30000); assert.equal(cleared, 1, 'the clock is stopped with the pill');
    } finally { Object.assign(globalThis, { setInterval: real.setInterval, clearInterval: real.clearInterval }); Date.now = real.now; }
  });

  test('the usage pill sums what every turn reported with the cache hit recomputed from those sums, and hides for a session that reported nothing', async () => {
    const tokens = (input, cacheRead, cacheWrite, output) => ({ tokens: { input, cacheRead, cacheWrite, output, total: input + cacheRead + cacheWrite + output } });
    const state = { usage: { cost: { amount: 0.42, currency: 'USD' } }, turns: { a: tokens(100, 300, 0, 50), b: tokens(100, 100, 5, 50) } };
    const view = await mount(h(UsagePill, { state: {} }));
    assert.equal(view.container.childElementCount, 0, 'no turn reported tokens: no pill, as the native one hides');
    await view.rerender(h(UsagePill, { state }));
    const pill = $('.rssh-stat-pill', view.container);
    assert.equal(pill.getAttribute('data-composer-stat'), 'usage');
    assert.deepEqual($$('.rssh-stat-label-seg', pill).map(segment => segment.textContent), [t('stats.tokens', { value: '705' }), t('stats.cacheHit', { percent: '66' })], '400 of the 605 input tokens came from the cache: a share of the sums, not an average of shares');
    await click(pill);
    const panel = $('.rssh-stat-panel', view.container);
    assert.equal(panel.getAttribute('aria-label'), t('stats.usageTitle'));
    assert.equal(textContent('.rssh-stat-title-value', panel), t('stats.exactTokens', { value: formatTokens(705) }), 'the headline is the exact total');
    assert.deepEqual(rowsOf('.rssh-stat-row', panel), [
      [t('stats.cacheHitLabel'), '66%'], [t('stats.input'), formatTokens(200)], [t('stats.cacheRead'), formatTokens(400)], [t('stats.cacheWrite'), formatTokens(5)],
      [t('stats.output'), formatTokens(100)], [t('stats.sessionCost'), formatCost({ amount: 0.42, currency: 'USD' })], [t('stats.reportedTurns'), t('stats.turnsCount', { count: 2 })],
    ]);
    await press(pill, 'Escape'); assert.equal(panel.hidden, true);

    await view.rerender(h(UsagePill, { state: { turns: { a: tokens(100, 300, 0, 50) } } }));
    await click($('.rssh-stat-pill', view.container));
    assert.equal($('.rssh-stat-row dd', view.container).textContent.includes('cacheWrite'), false);
    assert.deepEqual(rowsOf('.rssh-stat-row', view.container).map(row => row[0]), [t('stats.cacheHitLabel'), t('stats.input'), t('stats.cacheRead'), t('stats.output'), t('stats.reportedTurns')], 'nothing reported: no row for it');
    await view.rerender(h(UsagePill, { state: { turns: { a: { tokens: { total: 10 } } } } }));
    const thin = $('.rssh-stat-pill', view.container);
    assert.equal(thin.getAttribute('title'), `${t('stats.usageTitle')}: ${t('stats.tokens', { value: '10' })}`);
    await click(thin);
    assert.deepEqual(rowsOf('.rssh-stat-row', view.container), [[t('stats.reportedTurns'), t('stats.turnsCount', { count: 1 })]], 'a turn that reports only a total: the dialog states only what it can');
    await view.rerender(h(UsagePill, { state: { turns: { a: { tokens: { total: 0 } } } } }));
    assert.equal(view.container.childElementCount, 0, 'a total of zero is nothing to show');
    await view.unmount();
  });

  // ---- native-overlays.js (ui.Menu and ui.Modal) -----------------------------------------------------------------

  const letters = ['Alpha', 'Bravo', 'Charlie'];

  test('a menu lists its items with separators, icons, captions and disabled entries, and chooses from a click', async () => {
    const chosen = [], closed = [], own = [];
    const view = await mount(h(ui.Menu, { open: true, onClose: () => closed.push(1), onSelect: id => chosen.push(id), selectedId: 'b', items: [
      { id: 'a', label: 'Alpha' }, { type: 'separator' }, { id: 'b', label: 'Bravo', icon: h('i', { className: 'the-icon' }), description: 'the second', trailing: '\u2318B' }, { id: 'c', label: 'Charlie', disabled: true },
      { id: 'd', label: 'Delete', danger: true },
    ], anchor: h('button', { className: 'the-anchor' }, 'Open') }));
    const panel = $('.rssh-native-menu', view.container);
    const anchor = $('.the-anchor', view.container);
    assert.equal(anchor.getAttribute('aria-haspopup'), 'menu'); assert.equal(anchor.getAttribute('aria-expanded'), 'true'); assert.equal(anchor.getAttribute('aria-controls'), panel.id);
    assert.equal(panel.getAttribute('role'), 'menu'); assert.equal(panel.hidden, false); assert.equal(panel.getAttribute('aria-labelledby'), anchor.id);
    assert.equal(panel.getAttribute('data-menu-material'), 'translucent');
    const entries = $$('[role^="menuitem"]', panel);
    assert.equal(entries.length, 4); assert.equal($$('[role="separator"]', panel).length, 1);
    assert.equal(entries[0].getAttribute('role'), 'menuitemradio', 'a selected id makes the items choices'); assert.equal(entries[0].getAttribute('aria-checked'), 'false');
    assert.equal(entries[1].getAttribute('aria-checked'), 'true'); assert.ok($('.rssh-native-menu-check', entries[1]));
    assert.ok($('.rssh-native-menu-item-icon .the-icon', entries[1])); assert.equal(textContent('.rssh-native-menu-detail', entries[1]), 'the second'); assert.equal(textContent('.rssh-native-menu-item-trailing', entries[1]), '\u2318B');
    assert.equal(entries[2].disabled, true); assert.equal(entries[2].getAttribute('data-menu-item-id'), 'c');
    // DSH 0.3.0-rc.1, MenuRow.tsx: a destructive row carries its danger as a state on the row; the sheet colours it.
    assert.deepEqual(entries.map(entry => entry.getAttribute('data-danger')), [null, null, null, ''], 'only the destructive row says so');
    await click(entries[2]); assert.deepEqual(chosen, [], 'a disabled item does nothing');
    await click(entries[0]); assert.deepEqual(chosen, ['a']); assert.deepEqual(closed, [1], 'a choice closes the menu');
    const destroyed = [];
    await view.rerender(h(ui.Menu, { open: true, onClose() {}, onSelect: id => destroyed.push(id), items: [{ id: 'd', label: 'Delete', danger: true }], anchor: h('button', null, 'Open') }));
    await click($$('[role^="menuitem"]', view.container)[0]); assert.deepEqual(destroyed, ['d'], 'a destructive row is chosen like any other');
    await view.rerender(h(ui.Menu, { open: true, onClose() {}, onSelect() {}, items: [{ id: 'd', label: 'Delete', danger: false }], anchor: h('button', null, 'Open') }));
    assert.equal($$('[role^="menuitem"]', view.container)[0].getAttribute('data-danger'), null, 'a row said not to be destructive carries nothing');

    await view.rerender(h(ui.Menu, { open: true, onClose() {}, onSelect: id => chosen.push(id), items: [{ id: 'x', label: 'X', onClick: event => event.preventDefault() }, { id: 'y', label: 'Y', onClick: () => own.push(1) }, { label: 'No id' }, { id: 's', separator: true }, null], anchor: h('button', null, 'Open') }));
    const current = $$('[role^="menuitem"]', view.container);
    assert.equal(current[0].getAttribute('role'), 'menuitem', 'with no selected id the items are plain items'); assert.equal($('.rssh-native-menu-check', view.container), null);
    assert.equal(current.length, 3, 'a null item is skipped, a separator is not an item'); assert.equal(current[2].getAttribute('data-menu-item-id'), null, 'an item without an id carries none');
    await click(current[0]); assert.deepEqual(chosen, ['a'], 'an item that handles its click and says so keeps the menu open'); 
    await click(current[1]); assert.deepEqual(own, [1]); assert.deepEqual(chosen, ['a', 'y'], 'one that does not is chosen');
    await view.rerender(h(ui.Menu, { open: true, onClose() {}, onSelect() {}, items: [{ id: 'd', label: 'Delete', danger: false }], anchor: h('button', null, 'Open') }));
    assert.equal($$('[role^="menuitem"]', view.container)[0].getAttribute('data-danger'), null, 'a row said not to be destructive carries nothing');

    await view.rerender(h(ui.Menu, { open: true, onClose() {}, items: null, children: h('div', { className: 'the-child' }) }));
    assert.ok($('.rssh-native-menu-viewport .the-child', view.container), 'items that are not a list: the children are the content');
    assert.equal($$('[role^="menuitem"]', view.container).length, 0);
    await view.unmount();
  });

  test('a menu is used from the keyboard: arrows, Home and End move, typing picks an item, Escape closes and gives the focus back, Tab leaves', async () => {
    const closed = [];
    const view = await mount(h(ui.Menu, { open: true, onClose: () => closed.push(1), items: letters.map(label => ({ id: label, label })), anchor: h('button', { className: 'the-anchor' }, 'Open') }));
    const panel = $('.rssh-native-menu', view.container);
    const entries = () => $$('[role^="menuitem"]', panel);
    const focused = () => document.activeElement.textContent;
    assert.equal(focused(), 'Alpha', 'a menu that opens takes the focus to its first item');
    await press(document.activeElement, 'ArrowDown'); assert.equal(focused(), 'Bravo');
    await press(document.activeElement, 'ArrowDown'); assert.equal(focused(), 'Charlie');
    await press(document.activeElement, 'ArrowDown'); assert.equal(focused(), 'Alpha', 'the list wraps');
    await press(document.activeElement, 'ArrowUp'); assert.equal(focused(), 'Charlie');
    await press(document.activeElement, 'ArrowUp'); assert.equal(focused(), 'Bravo');
    await press(document.activeElement, 'Home'); assert.equal(focused(), 'Alpha');
    await press(document.activeElement, 'End'); assert.equal(focused(), 'Charlie');
    await press(document.activeElement, 'b'); assert.equal(focused(), 'Bravo', 'typing a letter goes to the item that starts with it');
    await press(document.activeElement, 'r'); assert.equal(focused(), 'Bravo', 'a letter that starts nothing stays put');
    await press(document.activeElement, 'Enter'); await press(document.activeElement, 'Shift'); await press(document.activeElement, ' ');
    assert.equal(focused(), 'Bravo', 'other keys do not move');
    await press(document.activeElement, 'Escape');
    assert.deepEqual(closed, [1]); assert.ok($('.rssh-native-menu-anchor', view.container).contains(document.activeElement), 'the focus goes back to what opened the menu');
    await press(entries()[0], 'Tab');
    assert.deepEqual(closed, [1, 1], 'Tab leaves the menu to the page');

    await view.rerender(h(ui.Menu, { open: true, role: 'dialog', onClose: () => closed.push(1), items: letters.map(label => ({ id: label, label })), anchor: h('button', { className: 'the-anchor' }, 'Open') }));
    entries()[0].focus();
    await press(entries()[0], 'Tab'); await press(entries()[0], 'ArrowDown');
    assert.deepEqual(closed, [1, 1], 'an informational card keeps Tab and the arrow keys for its own content');
    await press(document.activeElement, 'Escape'); assert.deepEqual(closed, [1, 1, 1], 'Escape still closes it');

    await view.rerender(h(ui.Menu, { open: true, onKeyDown: event => event.preventDefault(), onClose: () => closed.push(1), items: letters.map(label => ({ id: label, label })), anchor: h('button', { className: 'the-anchor' }, 'Open') }));
    await press(entries()[0], 'Escape'); assert.deepEqual(closed, [1, 1, 1], 'a key the owner handles is left to the owner');

    await view.unmount();
    const bare = await mount(h(ui.Menu, { open: true, onClose() {}, items: letters.map(() => ({ label: 'x', disabled: true })), anchor: h('button', { className: 'the-anchor' }, 'Open') }));
    const barePanel = $('.rssh-native-menu', bare.container);
    assert.ok(document.activeElement === barePanel, 'with nothing to choose, the panel itself takes the focus');
    await press(barePanel, 'ArrowDown'); assert.ok(document.activeElement === barePanel, 'and has nowhere to go');
    await bare.unmount();
  });

  test('a menu closes from a press outside it and its anchor, and from the browser closing its popover; a press on the anchor does not', async () => {
    const closed = [];
    const view = await mount(h(ui.Menu, { open: true, onClose: () => closed.push(1), items: letters.map(label => ({ id: label, label })), anchor: h('button', { className: 'the-anchor' }, 'Open') }));
    await fire(document.body, event('pointerdown'));
    assert.deepEqual(closed, [1]);
    await fire($('.the-anchor', view.container), event('pointerdown'));
    await fire($('.rssh-native-menu', view.container), event('pointerdown'));
    assert.deepEqual(closed, [1], 'presses on the menu or what opens it are its own');
    const toggled = event('beforetoggle');
    Object.defineProperty(toggled, 'newState', { value: 'open' });
    await fire($('.rssh-native-menu', view.container), toggled); assert.deepEqual(closed, [1]);
    const closedByBrowser = event('beforetoggle');
    Object.defineProperty(closedByBrowser, 'newState', { value: 'closed' });
    await fire($('.rssh-native-menu', view.container), closedByBrowser); assert.deepEqual(closed, [1, 1], 'the browser closing the popover closes the menu');
    await view.rerender(h(ui.Menu, { open: true, onClose() {}, items: [], children: null }));
    assert.equal($('.the-anchor', view.container), null, 'no anchor: none drawn');
    await view.unmount();
  });

  test('a dialog is named by its title, closes from its button, from Escape and from a press on the backdrop, but not from its content nor when told not to', async () => {
    const closed = [];
    const props = { open: true, title: 'Rebuild', closeLabel: 'Shut', description: 'What this does', onClose: () => closed.push(1), footer: h('button', { className: 'the-footer' }, 'Done') };
    const view = await mount(h(ui.Modal, props, h('p', { className: 'the-body' }, 'Content')));
    const dialog = () => $('dialog.rssh-native-modal', view.container);
    assert.equal(dialog().getAttribute('aria-labelledby'), $('.rssh-native-modal-title', dialog()).id); assert.equal(dialog().getAttribute('aria-describedby'), $('.rssh-native-modal-description', dialog()).id);
    assert.equal(textContent('.rssh-native-modal-body', dialog()), 'Content'); assert.equal(textContent('.rssh-native-modal-footer', dialog()), 'Done');
    assert.equal($('.rssh-native-modal-close', dialog()).getAttribute('aria-label'), 'Shut');
    // DSH 0.3.0-rc.1, Modal.module.css: a body that follows the header directly sits closer (`.header + .body`); under a description it does not.
    assert.equal($('.rssh-native-modal-header + .rssh-native-modal-body', dialog()), null, 'under a description the body does not follow the header');
    assert.equal($('.rssh-native-modal-header', dialog()).lastElementChild.className, 'rssh-native-modal-close', 'the close button ends the header, at the column\u2019s trailing edge');
    await click($('.the-body', dialog())); assert.deepEqual(closed, [], 'a press on the content is not the backdrop');
    const outside = new window.MouseEvent('click', { bubbles: true, cancelable: true, clientX: -5, clientY: -5 });
    await fire(dialog(), outside); assert.deepEqual(closed, [1], 'a press on the dialog element outside its box is the backdrop');
    await fire(dialog(), new window.MouseEvent('click', { bubbles: true, clientX: 0, clientY: 0 })); assert.deepEqual(closed, [1], 'inside its box: not the backdrop');
    await click($('.rssh-native-modal-close', dialog())); assert.deepEqual(closed, [1, 1]);
    await fire(dialog(), event('cancel')); assert.deepEqual(closed, [1, 1, 1], 'the browser\u2019s own cancel (Escape) closes it');

    await view.rerender(h(ui.Modal, { ...props, closeOnBackdrop: false }, h('p', null, 'Content')));
    await fire(dialog(), new window.MouseEvent('click', { bubbles: true, clientX: -5, clientY: -5 })); assert.deepEqual(closed, [1, 1, 1], 'told not to close from the backdrop');
    await view.rerender(h(ui.Modal, { ...props, open: false }, h('p', null, 'Content')));
    assert.equal($('dialog', view.container), null, 'closed: not in the page');
    await view.rerender(h(ui.Modal, { ...props, title: undefined, description: undefined }, h('p', null, 'Content')));
    assert.equal(dialog().getAttribute('aria-label'), 'Shut', 'no title: the close label names the dialog'); assert.equal(dialog().getAttribute('aria-labelledby'), null); assert.equal(dialog().getAttribute('aria-describedby'), null);
    assert.equal($('.rssh-native-modal-description', dialog()), null);
    assert.equal($('.rssh-native-modal-header + .rssh-native-modal-body', dialog()), $('.rssh-native-modal-body', dialog()), 'with no description between, the body follows the header directly');
    await view.rerender(h(ui.Modal, { ...props, 'aria-label': 'Named otherwise', closeLabel: undefined }, h('p', null, 'Content')));
    assert.equal(dialog().getAttribute('aria-label'), 'Named otherwise', 'a name of its own wins'); assert.equal($('.rssh-native-modal-close', dialog()).getAttribute('aria-label'), 'Close');
    await view.unmount();
  });

  test('a dialog gives its focus to the control marked for it, and gives the focus back to what had it', async () => {
    const trigger = document.createElement('button'); document.body.appendChild(trigger); trigger.focus();
    const view = await mount(h(ui.Modal, { open: true, title: 'Ask', closeLabel: 'Shut', onClose() {} }, h('input', { 'data-modal-autofocus': 'true', className: 'the-input' }), h('input', { className: 'the-other' })));
    assert.ok(document.activeElement === $('.the-input', view.container), 'the control marked for the dialog takes the focus');
    await view.rerender(h(ui.Modal, { open: false, onClose() {} }));
    assert.ok(document.activeElement === trigger, 'and the focus returns to what had it');
    await view.rerender(h(ui.Modal, { open: true, title: 'Ask', closeLabel: 'Shut', onClose() {} }, h('input', { className: 'the-plain' })));
    assert.ok(document.activeElement === trigger, 'no marked control: the focus is not moved');
    trigger.remove();
    await view.unmount();
  });
}
