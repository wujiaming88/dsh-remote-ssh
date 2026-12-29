import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('coverage-client-views-q.test.mjs');

import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// The mark beside a remote conversation in the session list (src/client/session-status.js), as a person sees it: drawn
// into a real DOM for rows of the list, and following the one overview of remote sessions the plugin keeps
// (src/client/session-status-store.js, the real one), which is fed here the events the Host sends on that overview.
// The mark is mounted the way the app mounts what a plugin registers for a row (dsh-client-ui-workspace, the seat
// `sidebar.session.row.leading`): the row's Session alone as the owner's props, the overview the registration names as
// its source, and the plugin's words for the row's language. What is not real here is what surrounds the row in the
// app — the list, its styles, DSH's locale — and the Host itself; nothing here stands in for the app's row to prove where
// the mark lands: that is the seat's, and the seat is what the registration names.
//
// Opt in with two variables, as tests/forwards-panel.test.mjs does. DSH_UI_DEPS names a directory whose node_modules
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
// The app's interface primitives, which the page asks for by name while it runs (src/client/ui-primitives.js): answered with the
// real package, after the hooks above so that it answers first (tests/helpers/ui-primitives.mjs). Nothing is loaded until a module asks.
if (installed && uiDeps) (await import('./helpers/ui-primitives.mjs')).installUiPrimitives();

if (!installed || !uiDeps) {
  test('the mark beside a remote conversation is drawn as the Host reports it, in a page', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs DSH_NODE_EXECUTABLE (the DSH\'s Electron) and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 300000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  const requireDeps = createRequire(join(uiDeps, 'package.json'));
  const { JSDOM } = requireDeps('jsdom');
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/' });
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'getComputedStyle', 'DOMParser']) {
    if (dom.window[key] !== undefined) Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  }
  // A loader's clock asks the page for one frame when a loader is drawn (ongoing-loader-clock.js); jsdom paints none,
  // and no test here needs one painted, so the request is answered with a frame that never runs.
  globalThis.requestAnimationFrame ??= () => 1;
  globalThis.cancelAnimationFrame ??= () => {};
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;

  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { flushSync } = await import('react-dom');
  const { act } = await import('react');
  const { NAMESPACE, locale } = await import('../src/client/shared.js');
  const { SessionStatusStore } = await import('../src/client/session-status-store.js');
  const { CompletionReceipts } = await import('../src/client/session-completion.js');
  const { RemoteSessionStatus, installSessionStatus, messages } = await import('../src/client/session-status.js');
  const { default: baseMessages } = await import('../src/client/zh.js');
  const { default: baseMessagesEn } = await import('../src/client/en.js');
  // The plugin's words for a row, in the language the app is showing: the shipped tables, in the order the app merges them.
  let language = 'zh';
  const tables = { zh: { ...baseMessages, ...messages.zh }, en: { ...baseMessagesEn, ...messages.en } };
  const t = (key, params = {}) => (tables[language][key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  // What the Host says of its remote sessions is told to the overview — and so to the rows drawn from it — within React's scope for tests.
  const said = async tell => { await act(async () => { tell(); await sleep(10); }); };
  const settle = async (ms = 15) => { await act(async () => { await sleep(ms); }); };
  beforeEach(() => { language = 'zh'; });

  // ---- The app's side ----
  // What the app does with what the plugin registers for a row: the component is handed the row's Session, the plugin's
  // words, and — for each source the registration names under `hooks` — a Hook reading that source.
  const hookOf = source => selector => React.useSyncExternalStore(source.subscribe, () => selector(source.getSnapshot()), () => selector(source.getSnapshot()));
  function slotFor(store) {
    const registered = [];
    // The seat is declared when the plugin asks for it, so what the plugin registers for it is handed to the app at once.
    const ctx = { slots: { inject: (name, factory) => factory(), register: (options, component) => {
      const entry = { options, component, face: options.inject() }; registered.push(entry);
      return () => { const at = registered.indexOf(entry); if (at >= 0) registered.splice(at, 1); };
    } } };
    installSessionStatus(ctx, store);
    return { entries: registered, entry: registered[0] };
  }
  // The seat of one row, as the app hands it to the plugin's component for that Session: nothing of the app's row is imitated.
  async function showRow(entry, sessionId) {
    const container = document.createElement('div'); container.setAttribute('role', 'treeitem'); document.body.append(container);
    const root = createRoot(container);
    const props = { sessionId, t, useRemoteSessionStatuses: hookOf(entry.face.hooks.remoteSessionStatuses) };
    await act(async () => { flushSync(() => root.render(React.createElement(entry.component, props))); });
    return { container, unmount: async () => { await act(async () => { root.unmount(); }); container.remove(); },
      mark: () => container.querySelector('[role="img"].rssh-session-status, [role="img"][title]'),
      seat: () => container.firstChild, agentMark: () => container.querySelector('.rssh-agent-mark'), box: () => container.querySelector('.rssh-session-agent'),
      corner: () => container.querySelector('.rssh-session-agent-dot') };
  }

  // ---- The Host's overview ----
  const completion = 'a'.repeat(64), nextCompletion = 'b'.repeat(64);
  const session = (sessionId, status, extra = {}) => ({ sessionId, status, ...extra });
  function overview(sessions) {
    const store = new SessionStatusStore({ receipts: new CompletionReceipts({ storage: () => null }) });
    // What the Host sends when the overview connects: the state of every remote session.
    store.receive({ type: 'snapshot', sessions });
    return store;
  }
  const words = { running: '远端运行中', permission: '远端等待审批', elicitation: '远端等待回答', waiting: '远端等待用户操作', error: '远端会话出错', completed: '远端已完成，尚未查看', unknown: '远端状态未知' };

  test('a remote conversation\u2019s row shows a mark for what the Host says about it, in words — and nothing at all for a state it has not confirmed', async () => {
    const store = overview([
      session('run', 'running'), session('permit', 'waiting', { waitingFor: 'permission' }), session('ask', 'waiting', { waitingFor: 'elicitation' }),
      session('wait', 'waiting', { waitingFor: 'something-new' }), session('broken', 'error'), session('done', 'completed', { completionId: completion }),
      session('quiet', 'idle'), session('stopped', 'stopped'), session('away', 'disconnected'), session('odd', 'a-state-not-known-yet'),
    ]);
    const { entry } = slotFor(store);
    const rows = {};
    try {
      for (const id of ['run', 'permit', 'ask', 'wait', 'broken', 'done', 'quiet', 'stopped', 'away', 'odd', 'never-reported']) rows[id] = await showRow(entry, id);
      const mark = id => rows[id].mark();
      const said = id => mark(id)?.getAttribute('aria-label');
      // Running: a spinner, named.
      assert.equal(mark('run').tagName, 'SPAN'); assert.equal(mark('run').getAttribute('role'), 'img');
      assert.equal(mark('run').querySelector('span.rssh-native-spinner')?.getAttribute('data-state'), 'ongoing'); assert.equal(said('run'), words.running);
      assert.equal(mark('run').getAttribute('title'), words.running, 'the same words for a pointer passing over it');
      // Waiting: said for what it waits for.
      for (const id of ['permit', 'ask', 'wait']) assert.equal(mark(id).querySelector('.rssh-native-dot')?.getAttribute('data-state'), 'warning', id);
      assert.deepEqual(['permit', 'ask', 'wait'].map(said), [words.permission, words.elicitation, words.waiting]);
      assert.equal(mark('broken').querySelector('.rssh-native-dot')?.getAttribute('data-state'), 'error'); assert.equal(said('broken'), words.error);
      // A completion not yet looked at.
      assert.equal(mark('done').querySelector('.rssh-native-dot')?.getAttribute('data-state'), 'done'); assert.equal(said('done'), words.completed);
      // An unknown state is stated explicitly.
      assert.equal(mark('odd').querySelector('.rssh-native-dot')?.getAttribute('data-state'), 'warning'); assert.equal(said('odd'), words.unknown);
      // Quiet, stopped, away from the overview, or never reported: no mark, and no empty circle in its place.
      for (const id of ['quiet', 'stopped', 'away', 'never-reported']) {
        assert.equal(mark(id), null, id);
        assert.equal(rows[id].seat(), null, id + ': the seat draws nothing, not even an empty element');
      }
    } finally { for (const row of Object.values(rows)) await row.unmount(); store.dispose(); }
  });

  test('the marks follow the overview as the Host updates it: a session that starts waiting shows that, one that goes quiet loses its mark, and one that ends is gone from the list', async () => {
    const store = overview([session('one', 'running'), session('two', 'error'), session('three', 'running')]);
    const { entry } = slotFor(store);
    const one = await showRow(entry, 'one'), two = await showRow(entry, 'two'), three = await showRow(entry, 'three');
    try {
      assert.equal(one.mark()?.getAttribute('aria-label'), words.running);
      await said(() => store.receive({ type: 'upsert', session: session('one', 'waiting', { waitingFor: 'permission' }) }));
      assert.equal(one.mark()?.getAttribute('aria-label'), words.permission, 'waiting for approval, as soon as the Host says so');
      assert.equal(one.mark().querySelector('.rssh-native-dot')?.getAttribute('data-state'), 'warning');
      // A heartbeat changes nothing on the row: the same mark stays, not a new one.
      const before = one.mark(); await said(() => store.receive({ type: 'heartbeat' }));
      assert.equal(one.mark(), before, 'the same element: nothing flickers');
      // An answer that is not about any session changes nothing either.
      await said(() => { store.receive({ type: 'upsert', session: { sessionId: '', status: 'running' } }); store.receive({ type: 'no-such-event' }); });
      assert.equal(one.mark(), before);
      await said(() => store.receive({ type: 'upsert', session: session('two', 'idle') }));
      assert.equal(two.mark(), null, 'no longer failing: the mark is gone, not left as a stale one');
      assert.equal(store.getSnapshot().byId.two.status, 'idle');
      await said(() => store.receive({ type: 'remove', sessionId: 'three' }));
      assert.equal(three.mark(), null, 'ended and discarded: nothing is said of it');
    } finally { await one.unmount(); await two.unmount(); await three.unmount(); store.dispose(); }
  });

  test('when the overview itself loses its connection every row says its status is unknown; the marks return with the next overview', async () => {
    const store = overview([session('run', 'running'), session('broken', 'error'), session('done', 'completed', { completionId: completion })]);
    const { entry } = slotFor(store);
    const run = await showRow(entry, 'run'), broken = await showRow(entry, 'broken'), done = await showRow(entry, 'done');
    try {
      assert.ok(run.mark() && broken.mark() && done.mark());
      // What the store does when the feed has gone silent: it says it no longer knows.
      await said(() => store.unknown());
      for (const row of [run, broken, done]) { assert.equal(row.mark()?.getAttribute('aria-label'), words.unknown); assert.equal(row.mark().querySelector('.rssh-native-dot')?.getAttribute('data-state'), 'warning'); }
      assert.equal(store.getSnapshot().byId.broken.status, 'unknown');
      await said(() => store.receive({ type: 'snapshot', sessions: [session('run', 'running'), session('broken', 'error'), session('done', 'completed', { completionId: completion })] }));
      assert.equal(run.mark()?.getAttribute('aria-label'), words.running); assert.equal(broken.mark()?.getAttribute('aria-label'), words.error);
      assert.equal(done.mark()?.getAttribute('aria-label'), words.completed, 'a completion that was not looked at meanwhile is still one not looked at');
    } finally { await run.unmount(); await broken.unmount(); await done.unmount(); store.dispose(); }
  });

  test('a completion is marked not yet seen only until the person looks at that conversation; the next completion of the same conversation is marked again', async () => {
    const store = overview([session('talk', 'completed', { completionId: completion })]);
    const { entry } = slotFor(store);
    const talk = await showRow(entry, 'talk');
    try {
      assert.equal(talk.mark()?.getAttribute('aria-label'), words.completed);
      // Looking at the conversation: what the conversation page does for the Session it shows (src/client/index.js, trackSessionView).
      let looking = () => {};
      await said(() => { looking = store.watchView('talk', () => true); });
      assert.equal(talk.mark(), null, 'seen: no mark, although the conversation is still one that completed');
      assert.equal(store.getSnapshot().byId.talk.status, 'completed');
      // Leaving it and being told of the same completion again changes nothing.
      await said(() => { looking(); store.receive({ type: 'upsert', session: session('talk', 'completed', { completionId: completion }) }); });
      assert.equal(talk.mark(), null, 'the same completion is not a new one');
      await said(() => store.receive({ type: 'upsert', session: session('talk', 'running') }));
      assert.equal(talk.mark()?.getAttribute('aria-label'), words.running);
      await said(() => store.receive({ type: 'upsert', session: session('talk', 'completed', { completionId: nextCompletion }) }));
      assert.equal(talk.mark()?.getAttribute('aria-label'), words.completed, 'the next completion is one not yet seen');
      // A completion the Host reports without an identity is not one that can be told apart as seen or unseen: no mark.
      await said(() => store.receive({ type: 'upsert', session: session('talk', 'completed') }));
      assert.equal(talk.mark(), null);
    } finally { await talk.unmount(); store.dispose(); }
  });

  test('the mark is registered once for every row, under the plugin\u2019s own name, reading the one overview; its words exist in both languages; and its outline has no size, style or way to be clicked of its own', async () => {
    const store = overview([session('run', 'running')]);
    const { entries } = slotFor(store);
    try {
      // Two registrations since 3.0.0-rc.151, one per place in the app's row and none per row: the mark at the row's start, and the line the
      // row's hover card adds under the app's own status (the app writes 「空闲」 over a remote Session whose turn is running).
      assert.equal(entries.length, 2, 'one registration per place, for every row: none per row');
      const entry = entries.find(value => value.options.name === 'sidebar.session.row.leading'), hover = entries.find(value => value.options.name === 'sidebar.session.row.hover');
      assert.equal(entry.options.name, 'sidebar.session.row.leading'); assert.equal(entry.options.id, 'remote-ssh.status');
      assert.ok(hover, 'the hover card has its line'); assert.equal(hover.options.id, 'remote-ssh.hover-status'); assert.equal(hover.options.locale, NAMESPACE);
      assert.deepEqual(Object.keys(hover.face), ['hooks']); assert.equal(hover.face.hooks.remoteSessionStatuses, store, 'reading the same overview');
      assert.equal(entry.options.order, 0, 'before anything else the app or another plugin puts there'); assert.equal(entry.options.locale, NAMESPACE);
      assert.deepEqual(Object.keys(entry.face), ['hooks'], 'the row is given nothing but the overview to read');
      assert.equal(entry.face.hooks.remoteSessionStatuses, store, 'the one overview of remote sessions, not a stream of its own');
      // Each mark is named in both languages with the same keys: switching language leaves no mark named by its key.
      assert.deepEqual(Object.keys(messages.zh).sort(), Object.keys(messages.en).sort());
      const row = await showRow(entry, 'run');
      try {
        language = 'en';
        await row.unmount(); // the words are read when the row is drawn
        const english = await showRow(entry, 'run');
        try {
          assert.equal(english.mark()?.getAttribute('aria-label'), 'Remote session running');
          const dot = english.mark().firstChild;
          assert.equal(dot.getAttribute('class'), 'rssh-native-spinner rssh-session-status-dot', 'no size or look of its own beyond the app\u2019s own mark for something running');
          // The loader carries only the app's own size and ring geometry as inline style (StateDot.tsx), and nothing to focus or click.
          assert.equal(dot.style.width, '14px'); assert.equal(dot.style.getPropertyValue('--rssh-state-dot-stroke'), `${14 / 12}px`); assert.equal(dot.hasAttribute('tabindex'), false);
          assert.equal(english.mark().querySelector('[onclick], button'), null, 'nothing to click: the mark only says');
        } finally { await english.unmount(); }
      } finally { language = 'zh'; }
    } finally { store.dispose(); }
  });

  // ---- The Agent's mark, in the same seat ----
  const agentSession = (sessionId, status, agent, extra = {}) => ({ sessionId, status, agent, ...extra });
  test('a row whose Session the Host names an Agent for shows that Agent\u2019s mark alone while the Agent is quiet — saying nothing — and the status at the corner of the same mark once there is one, the whole named for the status', async () => {
    const store = overview([agentSession('s', 'idle', 'claude')]);
    const { entry } = slotFor(store);
    const row = await showRow(entry, 's');
    try {
      const mark = row.agentMark();
      assert.ok(mark, 'the Agent\u2019s mark is drawn in the seat'); assert.equal(mark.getAttribute('data-rssh-mark'), 'mask'); assert.match(mark.style.maskImage, /^url\("data:image\/svg\+xml,/, 'a one-colour mask in the colour of the cell');
      assert.equal(mark.getAttribute('aria-hidden'), 'true', 'the mark alone says nothing to what reads the page');
      assert.equal(row.mark(), null, 'nothing is named while the Agent is quiet'); assert.equal(row.corner(), null, 'and no status is drawn, nor an empty place for one');
      // The Agent starts a turn: the status appears at the corner of the same mark, and the whole is named for the status.
      await said(() => store.receive({ type: 'upsert', session: agentSession('s', 'running', 'claude') }));
      assert.equal(row.agentMark(), mark, 'the same mark: nothing of it is drawn again');
      assert.equal(row.mark(), row.box(), 'the box of the mark is what is named'); assert.equal(row.box().getAttribute('aria-label'), words.running); assert.equal(row.box().getAttribute('title'), words.running);
      assert.equal(row.corner().getAttribute('data-state'), 'ongoing'); assert.equal(row.corner().getAttribute('aria-hidden'), 'true', 'the status is not named twice');
      assert.equal(row.box().querySelector('[onclick], button'), null, 'nothing to click: the row\u2019s mark only says');
      // Waiting for approval: said so, in words, with the app\u2019s warning mark at the corner.
      await said(() => store.receive({ type: 'upsert', session: agentSession('s', 'waiting', 'claude', { waitingFor: 'permission' }) }));
      assert.equal(row.box().getAttribute('aria-label'), words.permission); assert.equal(row.corner().getAttribute('data-state'), 'warning');
      // A heartbeat changes nothing on the row: the same elements stay.
      const box = row.box(), corner = row.corner(); await said(() => store.receive({ type: 'heartbeat' }));
      assert.equal(row.box(), box); assert.equal(row.corner(), corner);
      // Quiet again: the status goes; the mark stays as it was, and nothing is named.
      await said(() => store.receive({ type: 'upsert', session: agentSession('s', 'idle', 'claude') }));
      assert.equal(row.corner(), null); assert.equal(row.mark(), null); assert.equal(row.agentMark(), mark);
      // The overview loses its connection: the Agent is still the one the Host named, so its mark stays; the state is stated as unknown.
      await said(() => store.unknown());
      assert.equal(row.agentMark(), mark, 'the mark stays'); assert.equal(row.corner().getAttribute('data-state'), 'warning'); assert.equal(row.box().getAttribute('aria-label'), words.unknown);
      // The Host revokes the overview: nothing the Host confirmed remains, and nothing is drawn.
      await said(() => store.receive({ type: 'reset', reason: 'access_revoked' }));
      assert.equal(row.seat(), null, 'nothing is drawn, not even an empty element');
    } finally { await row.unmount(); store.dispose(); }
  });

  test('a row whose Agent has no known mark shows the status alone, as a row without an Agent does — and a row handed the entry of another Session shows nothing', async () => {
    const store = overview([session('run', 'running')]);
    const { entry } = slotFor(store);
    // The overview carries only the Agents the Host knows (the store keeps no other), so the component\u2019s own guard is asked directly, through a Hook reading entries the store would not hold.
    const snapshot = { byId: { x: { sessionId: 'x', status: 'running', agent: 'an-agent-without-a-mark' }, y: { sessionId: 'elsewhere', status: 'running', agent: 'claude' } } };
    const source = { getSnapshot: () => snapshot, subscribe: () => () => {} };
    const { remoteSessionStatuses, ...hooks } = entry.face.hooks; const strange = { ...entry, face: { hooks: { ...hooks, remoteSessionStatuses: source } } };
    const x = await showRow(strange, 'x'), y = await showRow(strange, 'y');
    try {
      assert.equal(x.mark()?.getAttribute('aria-label'), words.running); assert.equal(x.agentMark(), null, 'no mark for an Agent without one — and nothing in its place'); assert.equal(x.corner(), null);
      assert.equal(x.mark().getAttribute('class'), null, 'no box of a mark'); assert.equal(x.mark().firstElementChild.getAttribute('class'), 'rssh-native-spinner rssh-session-status-dot', 'the status as it always was');
      assert.equal(y.seat(), null, 'an entry of another Session is not this row\u2019s: nothing is drawn');
    } finally { await x.unmount(); await y.unmount(); store.dispose(); }
  });

  test('unmounted, the seat leaves nothing in the page: no mark, no status, and nothing written on anything else', async () => {
    const store = overview([agentSession('s', 'running', 'hermes')]);
    const { entry } = slotFor(store);
    const row = await showRow(entry, 's');
    try {
      assert.equal(row.agentMark().getAttribute('data-rssh-mark'), 'image', 'Hermes\u2019 mark is its official picture, never a mask'); assert.equal(row.agentMark().getAttribute('style'), null);
      assert.equal(row.box().getAttribute('aria-label'), words.running); assert.equal(row.corner().getAttribute('data-state'), 'ongoing');
      assert.deepEqual([...row.container.attributes].map(attribute => attribute.name), ['role'], 'the row is as the test made it: the seat wrote nothing on it');
    } finally { await row.unmount(); store.dispose(); }
    assert.equal(row.container.childNodes.length, 0, 'unmounted, nothing of the seat remains');
    assert.equal(document.querySelectorAll('.rssh-session-agent, .rssh-agent-mark, .rssh-session-status-dot, .rssh-session-agent-dot').length, 0, 'and nothing of it is left anywhere in the page');
  });
}
