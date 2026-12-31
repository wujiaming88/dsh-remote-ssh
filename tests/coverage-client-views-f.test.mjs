import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('coverage-client-views-f.test.mjs');

import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// The plugin's own controls and pages, drawn into a real DOM and used as a person uses them: buttons clicked, text
// The conversation's transcript (src/client/transcript.js): what is drawn for an item of each kind, what a turn's summary
// does when it is toggled, what stays in view while it is being read, and what the running tail says in each state.
// Opt in with two variables, as tests/forwards-panel.test.mjs does. DSH_UI_DEPS names a directory whose node_modules
// far it is scrolled, the test says so by setting those numbers, as a browser would from its layout.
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
  test('the conversation\'s transcript is drawn into a real DOM and used as a person uses it', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs DSH_NODE_EXECUTABLE (the DSH\'s Electron) and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 300000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  const requireDeps = createRequire(join(uiDeps, 'package.json'));
  const { JSDOM } = requireDeps('jsdom');
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/' });
  // What a React root and the plugin's controls read from the page.
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDialogElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'WheelEvent', 'CustomEvent', 'MutationObserver', 'getComputedStyle', 'DOMParser']) {
    if (dom.window[key] !== undefined) Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // The menus open with the browser's own popover and the dialogs as its modal dialogs; this DOM has neither, and a
  // menu's items are in the document whether or not it is shown, so the calls are made to do nothing.
  for (const name of ['showPopover', 'hidePopover', 'togglePopover']) dom.window.HTMLElement.prototype[name] = function () {};
  for (const name of ['showModal', 'close']) dom.window.HTMLDialogElement.prototype[name] = function () {};
  // The plugin reads `isTrusted` to tell a person's gesture from a script's, and this DOM marks every event a test
  // dispatches as untrusted, in a way it does not let be changed. A browser's own events are trusted; the events a
  // test dispatches stand for a person's, so each is marked trusted as it passes the window on its way down.
  const implOf = event => { for (const symbol of Object.getOwnPropertySymbols(event)) { const value = event[symbol]; if (value && typeof value === 'object' && 'isTrusted' in value) return value; } return null; };
  for (const type of ['wheel', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'click', 'keydown', 'scroll']) {
    dom.window.addEventListener(type, event => { const impl = implOf(event); if (impl) impl.isTrusted = true; }, true);
  }

  // ---- The page's layout, as this DOM does not compute it ----
  // How far an element is scrolled and how big it is. A test sets them on an element; everything else reads 0.
  const layout = new WeakMap();
  for (const name of ['scrollTop', 'scrollHeight', 'clientHeight', 'clientWidth', 'clientLeft']) Object.defineProperty(dom.window.HTMLElement.prototype, name, { configurable: true,
    get() { return layout.get(this)?.[name] ?? 0; },
    set(value) { const entry = layout.get(this) || {}; entry[name] = value; layout.set(this, entry); } });
  // Where a drawn element is on the page, for code that asks.
  const boxes = new WeakMap();
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () { return boxes.get(this) || { top: 0, bottom: 0, left: 0, right: 100, width: 100, height: 0, x: 0, y: 0 }; };
  const setBox = (element, top, bottom) => boxes.set(element, { top, bottom, left: 0, right: 100, width: 100, height: bottom - top, x: 0, y: top });
  // Frames of the page's animation: a frame asked for is run when the test flushes them.
  const frames = [];
  globalThis.requestAnimationFrame = callback => { frames.push(callback); return frames.length; };
  globalThis.cancelAnimationFrame = callback => { const index = frames.indexOf(callback); if (index >= 0) frames.splice(index, 1); };
  // A resize of an element is told by the browser; here, by the test, through the observers it made.
  const resizeObservers = [];
  globalThis.ResizeObserver = class { constructor(callback) { this.callback = callback; this.targets = new Set(); this.stopped = false; resizeObservers.push(this); }
    observe(target) { this.targets.add(target); } unobserve(target) { this.targets.delete(target); } disconnect() { this.stopped = true; this.targets.clear(); } };
  const resized = element => { for (const observer of resizeObservers) if (!observer.stopped && observer.targets.has(element)) observer.callback([{ target: element }], observer); };
  const observersOf = element => resizeObservers.filter(observer => !observer.stopped && observer.targets.has(element));

  // ---- The Host's answers ----
  // Each request the page makes is answered from `answers` (its method → an answer, or a function), and is kept.
  const requests = [];
  let answers = {};
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const method = String(url).split('/').pop(); const body = init.body ? JSON.parse(init.body) : {};
    requests.push({ method, args: body, signal: init.signal });
    const answer = answers[method]; const value = typeof answer === 'function' ? await answer(body, init) : answer;
    if (value instanceof Error) throw value;
    const { status = 200 } = value && typeof value === 'object' && 'response' in value ? value.response : {};
    return { ok: status >= 200 && status < 300, status, headers: { get: () => 'application/json' }, json: async () => value && typeof value === 'object' && 'response' in value ? value.answer : value };
  };
  const answer = (method, value) => { answers[method] = value; };
  const asked = method => requests.filter(request => request.method === method).map(request => request.args);
  beforeEach(() => { requests.length = 0; answers = {}; });

  const React = await import('react');
  const { Profiler } = React;
  const { createRoot } = await import('react-dom/client');
  // `act` comes from React itself (DSH 0.3.0 runs React 19, under which react-dom/test-utils is deprecated; React 18.3 exports it too).
  const { act } = await import('react');
  const { ui, NativeIcon, locale } = await import('../src/client/shared.js');
  const { messages: settingsMessages } = await import('../src/client/settings.js');
  const { messages: workspaceMessages } = await import('../src/client/workspaces.js');
  const { sideChatMessages } = await import('../src/client/side-chat.js');
  const { messages: flowMessages } = await import('../src/client/transcript.js');
  const { default: baseMessages } = await import('../src/client/zh.js');
  // The words as the app shows them in Chinese, from the shipped tables; what is looked at is structure and behaviour.
  const table = { ...baseMessages, ...settingsMessages.zh, ...workspaceMessages.zh, ...sideChatMessages.zh, ...flowMessages.zh };
  locale.t = (key, params = {}) => (table[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
  const t = locale.t;
  const { requestReadingIntent, boundedProcessScroll, processScrollFollowsTail, processScrollUpdate, FlowIcon, DisclosureLeading, ownedDisclosure } = await import('../src/client/disclosure.js');
  const { createFlowLifetime, remoteWorkspacePayload, pathCrumbs } = await import('../src/client/workspaces.js');
  const { readingAnchorScrollTop } = await import('../src/client/transcript-scroll.js');

  // ---- Using the page ----
  // A page holding one part: its own root in its own element of the body, taken away when the test unmounts it.
  async function mount(element, props) {
    const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
    // A component is given its props; an element already made is drawn as it is.
    const draw = (component, nextProps) => React.isValidElement(component) ? component : React.createElement(component, nextProps);
    await act(async () => { root.render(draw(element, props)); });
    return { container, root,
      rerender: async (next, nextProps) => { await act(async () => { root.render(draw(next, nextProps)); }); },
      unmount: async () => { await act(async () => { root.unmount(); }); container.remove(); } };
  }
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function use(element, event) { await act(async () => { element.dispatchEvent(event); }); }
  const clickOn = element => use(element, new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  const keyOn = (element, key, more = {}) => use(element, new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }));
  async function typeInto(input, value) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
  }
  async function choose(select, value) {
    await act(async () => { select.value = value; select.dispatchEvent(new window.Event('change', { bubbles: true })); });
  }
  const submit = form => use(form, new window.Event('submit', { bubbles: true, cancelable: true }));
  const text = container => container.textContent;
  const buttonNamed = (container, label) => [...container.querySelectorAll('button')].find(button => button.textContent.trim() === label);
  const buttonLabelled = (container, label) => [...container.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === label);
  const flushFrames = async () => { await act(async () => { for (const callback of frames.splice(0)) callback(performance.now()); }); }; // each with its timestamp, as a browser gives a frame
  // What the page was told of the reader's intent, in order.
  function readingIntents() {
    const seen = []; document.addEventListener('rssh:reading-intent', event => seen.push(event.detail), true);
    return { seen, stop: () => document.removeEventListener('rssh:reading-intent', event => seen.push(event.detail), true) };
  }

  // ---- ui.js: the copy control and the icon ----
  // The mark an icon draws, without the id each instance gives its own paths.
  async function geometry(element) {
    const holder = document.createElement('div'); const root = createRoot(holder);
    await act(async () => { root.render(element); });
    const inner = holder.querySelector('svg').innerHTML.replace(/rssh-icon-[\w-]*-/g, '');
    await act(async () => { root.unmount(); }); return inner;
  }
  const labels = { copy: () => '复制这段', copied: () => '已复制这段', copyFailed: () => '请手动复制' };
  function clipboard(t) {
    const writes = []; let finish = () => {}, fail = () => {};
    Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: value => {
      writes.push(value); return new Promise((resolve, reject) => { finish = resolve; fail = reject; }); } } });
    t.after(() => delete window.navigator.clipboard);
    return { writes, succeed: () => finish(), fail: () => fail(new Error('denied')) };
  }
  // ---- Using the transcript ----
  const sizes = (element, values) => { for (const [name, value] of Object.entries(values)) element[name] = value; return element; };
  const wheel = (element, deltaY, more = {}) => use(element, new window.WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true, ...more }));
  const settleDom = () => sleep(5);
  const { Transcript, RunningTail } = await import('../src/client/transcript.js');
  const { initialState, reduceEvent } = await import('../src/client/events.js');
  const scope = JSON.stringify(['root', 'turn']);
  const base = { sessionId: 'root', turnId: 'turn', generation: 'g' };
  const item = (type, key, patch = {}) => ({ ...base, type, key, ...patch });
  const thought = (key, seq, patch = {}) => item('thought', key, { text: 'Thinking about ' + key, seq, ...patch });
  // The opening tool_call's own position, as src/client/events.js records it (`tool.seq` may be a later update's).
  const tool = (key, seq, patch = {}) => item('tool', key, { seq, callSeq: seq, callGeneration: 'g', tool: { kind: 'read', name: 'Read', title: 'src/index.js', sessionId: 'root', turnId: 'turn', toolCallId: 'call-' + key, status: 'completed', locations: [{ path: 'src/index.js' }], ...patch } });
  const reply = (key, seq, text, patch = {}) => item('assistant', key, { seq, lastSeq: seq, text, ...patch });
  const completed = { [scope]: { status: 'completed', startSeq: 1, endSeq: 9, startedAt: 1000, endedAt: 4000 } };
  const running = { [scope]: { status: 'running', startSeq: 1, startedAt: 1000 } };
  const markdownLabels = {};
  async function openTranscript(props) {
    const opened = [];
    const page = await mount(Transcript, { items: [], turns: {}, preferences: { transcriptView: 'standard' }, t, labels: { markdown: markdownLabels }, openFile: (...args) => { opened.push(args); return 'opened'; },
      rootSessionId: 'root', attachmentContext: { id: 'ctx1', dshSessionId: 'dsh1', loadImage: async () => null }, ...props });
    return { ...page, opened, rows: () => [...page.container.querySelectorAll('[data-transcript-anchor]')], kind: value => page.container.querySelector('[data-flow-kind="' + value + '"]') };
  }

  test('a user message, a reply, a notice of the session, a stopped notice and a failure are each drawn as what they are', async () => {
    const page = await openTranscript({ items: [
      item('user', 'u1', { text: 'Please look at the login page', seq: 1 }),
      item('assistant', 'a1', { text: 'The **login** page is in `src/login.js`.', seq: 2, lastSeq: 2 }),
      item('system', 's1', { text: 'Remote session started', seq: 3 }),
      item('system', 's2', { text: ' whatever was being said ', stopReason: 'cancelled', seq: 4 }),
      item('error', 'e1', { text: 'The remote session ended unexpectedly', seq: 5 }),
      item('notice', 'n1', { title: 'Context is nearly full', description: 'Run /compact to free space', severity: 'warning', seq: 6 }),
    ], turns: {} });
    try {
      assert.deepEqual(page.rows().map(row => row.dataset.flowKind), ['user', 'assistant', 'system', 'system', 'error', 'notice'], 'one drawn row per item, in order, each marked with its kind');
      assert.equal(page.kind('user').querySelector('article').getAttribute('aria-label'), '你的消息', 'a user message is named as the user\'s'); assert.match(text(page.kind('user')), /Please look at the login page/);
      assert.equal(page.kind('user').querySelector('.rssh-native-user-stack blockquote'), null, 'a message that quotes nothing shows no quote');
      assert.equal(page.kind('user').querySelector('[data-pending-steering]'), null, 'and is not marked as pending');
      assert.ok(page.kind('assistant').querySelector('strong'), 'the reply is drawn as Markdown'); assert.equal(page.kind('assistant').querySelector('article').getAttribute('aria-label'), 'Agent 回复', 'a reply is named as the Agent\'s');
      assert.equal(page.kind('assistant').querySelector('.rssh-native-assistant-stopped'), null, 'a reply that was not interrupted says nothing of interruption');
      assert.equal(text(page.container.querySelectorAll('[data-flow-kind="system"]')[0]), 'Remote session started', 'a notice of the session says what the session said');
      assert.equal(text(page.container.querySelectorAll('[data-flow-kind="system"]')[1]), '已停止', 'a notice that what was being said was cancelled is said as stopped');
      const failure = page.kind('error');
      assert.equal(failure.querySelector('.ra-acp-error[role="alert"]') !== null, true, 'a failure is announced, as an error'); assert.equal(text(failure), 'The remote session ended unexpectedly');
      assert.match(text(page.kind('notice')), /Context is nearly full/);
      // The copy control of a user message copies what was said.
      Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: async value => { page.copied = value; } } });
      await clickOn(page.kind('user').querySelector('.rssh-native-message-actions button, button.rssh-native-copy'));
      await act(async () => { await sleep(5); });
      assert.equal(page.copied, 'Please look at the login page', 'the whole message, as it was sent');
      delete window.navigator.clipboard;
    } finally { await page.unmount(); }
  });

  test('an input not yet accepted by a turn is not drawn as a message, and an image sent with a message of another conversation is not asked for', async () => {
    const attachments = [{ type: 'image', name: 'shot.png' }];
    const page = await openTranscript({ items: [
      item('user', 'q1', { text: 'And also the header', seq: 1, delivery: 'queued', attachments }),
      item('user', 'c1', { text: 'Never mind', seq: 2, delivery: 'cancelled' }),
      item('user', 'o1', { text: 'From elsewhere', seq: 3, attachments, sessionId: 'child', rootSessionId: 'other' }),
      item('user', 'm1', { text: 'See the screenshot', seq: 4, turnId: 'turn-2', attachments }),
    ], turns: {} });
    try {
      const users = () => [...page.container.querySelectorAll('[data-flow-kind="user"]')];
      assert.deepEqual(users().map(node => JSON.parse(node.dataset.historyMembers)), [['o1'], ['m1']], 'an input still queued, and one cancelled before it was sent, is not drawn here: the queue beside the composer holds it until a turn accepts it');
      const elsewhere = users()[0];
      assert.match(text(elsewhere), /From elsewhere/);
      await act(async () => { await sleep(5); });
      assert.deepEqual(asked('messageAttachments'), [{ id: 'ctx1', dshSessionId: 'dsh1', turnId: 'turn-2' }], 'the image of a message of this conversation is asked for once');
      assert.equal(asked('messageAttachments').length, 1, 'an image sent in another conversation is not asked for: the proof it needs is not there');
      assert.equal(elsewhere.querySelector('.rssh-native-image-gallery') !== null, true, 'the image is still drawn in place');
    } finally { await page.unmount(); }
  });

  test('a completed turn shows one summary; it folds the turn\'s activity and reply away and brings them back, and the reply of a turn can be copied as a whole', async () => {
    const page = await openTranscript({ items: [thought('t1', 1), tool('k1', 2), reply('a1', 3, 'The login page is at `src/login.js`.')], turns: completed });
    try {
      const summary = page.container.querySelector('.rssh-turn-summary, [data-turn-summary], button[aria-controls]');
      assert.ok(summary, 'a completed turn with activity and a reply has a summary');
      assert.match(text(page.container), /已完成/, 'the summary says the turn completed');
      const toggle = page.container.querySelector('button[aria-expanded]');
      assert.ok(toggle, 'the summary is one control for the whole turn');
      assert.equal(toggle.getAttribute('aria-expanded'), 'false', 'a completed turn is shown folded under its summary to begin with');
      assert.equal(page.kind('assistant').hasAttribute('hidden'), false, 'the reply of the turn stays in view');
      assert.equal(page.container.querySelector('.rssh-turn-process-part').hidden, true, 'and so is the activity');
      await clickOn(toggle); await act(async () => { await sleep(5); });
      assert.equal(page.container.querySelector('button[aria-expanded]').getAttribute('aria-expanded'), 'true', 'the control unfolds the turn');
      assert.equal(page.container.querySelector('.rssh-turn-process-part').hidden, false, 'and the activity with it');
      assert.ok(page.container.contains(document.activeElement), 'the control keeps the reader\'s focus where the turn is');
      await clickOn(page.container.querySelector('button[aria-expanded]')); await act(async () => { await sleep(5); });
      assert.equal(page.container.querySelector('.rssh-turn-process-part').hidden, true, 'and folds it again');
      // Before the fold: the reply of a completed turn is offered whole.
      const copy = [...page.container.querySelectorAll('button')].find(button => (button.getAttribute('aria-label') || button.title || '').includes('复制这段回复') || button.textContent.includes('复制'));
      assert.ok(copy, 'the reply can be copied');
      const writes = []; Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: async value => { writes.push(value); } } });
      await clickOn(copy); await act(async () => { await sleep(5); });
      assert.deepEqual(writes, ['The login page is at `src/login.js`.'], 'what is copied is the reply text'); delete window.navigator.clipboard;
    } finally { await page.unmount(); }
  });

  test('what a reader is focused on is not folded under them when the view changes: a process group being read stays open and its turn stays expanded', async () => {
    // Drawn flat and in progress, then the reader focuses a control inside it, then the view changes to one that folds.
    const items = [thought('t1', 1), tool('k1', 2), item('assistant', 'a1', { seq: 3, text: 'Working' })];
    const page = await openTranscript({ items, turns: running, running: true, preferences: { transcriptView: 'verbose' } });
    try {
      const part = page.container.querySelector('.rssh-turn-process-part');
      assert.ok(part, 'the activity is drawn');
      const control = part.querySelector('button, summary, [role="button"], a');
      assert.ok(control, 'with a control in it');
      await act(async () => { control.focus(); });
      await page.rerender(Transcript, { items: [...items, reply('a2', 4, 'Done')], turns: completed, running: false, preferences: { transcriptView: 'standard' }, t, labels: { markdown: markdownLabels },
        openFile: () => 'opened', rootSessionId: 'root', attachmentContext: { id: 'ctx1', dshSessionId: 'dsh1', loadImage: async () => null } });
      const toggle = page.container.querySelector('button[aria-expanded]');
      assert.ok(toggle, 'now the turn has a summary control');
      assert.equal(toggle.getAttribute('aria-expanded'), 'true', 'the turn whose activity the reader is in stays expanded');
      assert.equal(page.container.querySelector('.rssh-turn-process-part').hidden, false, 'and its activity stays in view');
    } finally { await page.unmount(); }
  });

  test('reading the activity of a turn by scrolling it keeps it open when the turn completes', async () => {
    const items = [thought('t1', 1), tool('k1', 2)];
    const page = await openTranscript({ items, turns: running, running: true });
    try {
      const trigger = page.container.querySelector('.rssh-process-disclosure button[aria-expanded], .rssh-process-disclosure > button, .rssh-process-disclosure summary');
      assert.ok(trigger, 'the activity has a disclosure');
      await clickOn(trigger); await act(async () => { await sleep(5); });
      const body = page.container.querySelector('.rssh-process-disclosure');
      await wheel(body, -40); await act(async () => { await sleep(5); });
      await page.rerender(Transcript, { items: [...items, reply('a1', 3, 'Done')], turns: completed, running: false, t, labels: { markdown: markdownLabels }, openFile: () => 'opened',
        rootSessionId: 'root', attachmentContext: { id: 'ctx1', dshSessionId: 'dsh1', loadImage: async () => null } });
      assert.equal(page.container.querySelector('.rssh-turn-process-part').hidden, false, 'activity the reader scrolled stays visible when the turn completes');
    } finally { await page.unmount(); }
  });

  test('the row of actions under the reply that closes the last Turn is always in reach; under an earlier reply, or when the last Turn ends without a reply, it waits for hover or focus', async () => {
    // DSH 0.3.0-rc.1 TurnTailNodeView.tsx:36-42,62: `data-actions-reveal={endsWithResponse ? 'always' : 'hover'}`, where endsWithResponse asks that the
    // Turn be the last one and that its last content be an assistant reply. Two completed Turns, each ending with a reply.
    const second = JSON.stringify(['root', 'turn-2']), third = JSON.stringify(['root', 'turn-3']);
    const done = { status: 'completed', startSeq: 1, endSeq: 9, startedAt: 1000, endedAt: 4000 };
    const items = [item('user', 'u1', { text: 'First', seq: 1 }), reply('a1', 2, 'First answer.'),
      item('user', 'u2', { turnId: 'turn-2', text: 'Second', seq: 3 }), item('assistant', 'a2', { turnId: 'turn-2', seq: 4, lastSeq: 4, text: 'Second answer.' })];
    const turns = { [scope]: done, [second]: done };
    const page = await openTranscript({ items, turns, running: false });
    try {
      const reveal = () => [...page.container.querySelectorAll('article.rssh-native-assistant')].map(article => article.getAttribute('data-actions-reveal'));
      assert.deepEqual(reveal(), ['hover', 'always'], 'the last Turn ends with its reply: its row is in reach without hover; the earlier reply keeps the hover rule, as the app keeps it');
      assert.ok(page.container.querySelectorAll('article.rssh-native-assistant .rssh-native-assistant-footer').length === 2, 'both replies have their row of actions');
      // A third Turn ends with a tool call: the transcript's last item is not a reply, so no row is held in reach.
      const withTool = [...items, item('user', 'u3', { turnId: 'turn-3', text: 'Third', seq: 5 }),
        item('tool', 'k3', { turnId: 'turn-3', seq: 6, tool: { kind: 'execute', name: 'Bash', title: 'git status', sessionId: 'root', turnId: 'turn-3', toolCallId: 'c3', status: 'completed', locations: [] } })];
      await page.rerender(Transcript, transcriptProps(withTool, { ...turns, [third]: done }, false));
      assert.deepEqual(reveal(), ['hover', 'hover'], 'the last Turn does not end with a reply: as in the app, no row is held in reach');
      // Its reply arrives: that reply's row is in reach, and the one before it goes back to hover.
      await page.rerender(Transcript, transcriptProps([...withTool, item('assistant', 'a3', { turnId: 'turn-3', seq: 7, lastSeq: 7, text: 'Third answer.' })], { ...turns, [third]: done }, false));
      assert.deepEqual(reveal(), ['hover', 'hover', 'always']);
    } finally { await page.unmount(); }
  });

  test('a Turn with a failed step is summed up by how it ended and how long it took; the count of failed steps is not repeated on that row', async () => {
    // DSH 0.3.0-rc.1 TurnProcessNodeView.tsx:27-30 has no count of failed steps; the failed step is its own red row in the group beneath,
    // and the group's own heading still tells of it (transcript.js), so the summary row says no more than the app's does.
    const items = [item('user', 'u1', { text: 'Run the build', seq: 1 }), doneTool('k1', 2), doneTool('k2', 3, { status: 'failed', title: 'npm test' }), reply('a1', 4, 'The build failed.')];
    const page = await openTranscript({ items, turns: completed, running: false });
    try {
      const summary = page.container.querySelector('.rssh-turn-summary');
      assert.ok(summary, 'the completed Turn has its one row');
      assert.match(text(summary), /^已完成，用时 /);
      assert.doesNotMatch(text(summary), /含失败记录|执行了命令/, 'neither a count of failed steps nor an activity title follows the duration — ' + text(summary));
      assert.equal(summary.querySelector('.rssh-turn-summary-warning'), null);
      assert.equal(summary.getAttribute('title'), text(summary) + ' · ' + t('flow.elapsedHint'));
      assert.equal(groupsOf(page).length, 1, 'the steps are one group');
      assert.equal(headingOf(groupsOf(page)[0]).querySelector('.rssh-flow-summary').textContent, '含失败记录 1', 'the group\u2019s own heading is where the failed step is counted, as before');
    } finally { await page.unmount(); }
  });

  // ---- A group while its Turn runs, and a Turn's end ----
  const liveTool = (key, seq, patch = {}) => tool(key, seq, { kind: 'execute', name: 'Bash', title: 'git status', toolCallId: 'c-' + key, status: 'in_progress', locations: [], ...patch });
  const doneTool = (key, seq, patch = {}) => tool(key, seq, { kind: 'execute', name: 'Bash', title: 'git status', toolCallId: 'c-' + key, status: 'completed', locations: [], ...patch });
  const transcriptProps = (items, turns, running) => ({ items, turns, running, preferences: { transcriptView: 'standard' }, t, labels: { markdown: markdownLabels }, openFile: () => 'opened',
    rootSessionId: 'root', attachmentContext: { id: 'ctx1', dshSessionId: 'dsh1', loadImage: async () => null } });
  const groupsOf = page => [...page.container.querySelectorAll('.rssh-process-group')];
  const headingOf = group => group.querySelector('.rssh-process-disclosure > .rssh-flow-toggle');
  const bodyOf = group => group.querySelector('.rssh-process-disclosure > .rssh-flow-body');
  const partOf = page => page.container.querySelector('.rssh-turn-process-part');
  // The words of a heading, whichever way they are drawn (a live title is drawn twice: once to read, once for the shimmer).
  const wordsOf = heading => heading.querySelector('.rssh-flow-title').getAttribute('title');
  const liveTitleOf = heading => heading.querySelector('.rssh-flow-title > .rssh-running-text[data-shimmer]');
  const settle = async () => { await act(async () => { await sleep(5); }); };
  const question = () => item('user', 'u1', { text: 'Check the repository', seq: 1 });

  test('while a turn runs a group stays closed: its heading follows the step that runs — shimmering, without a state word — and nothing opens or folds by itself', async () => {
    const page = await openTranscript({ items: [question(), thought('t1', 2, { streaming: true })], turns: running, running: true });
    try {
      const [group] = groupsOf(page), heading = headingOf(group), body = bodyOf(group);
      // The first step arrives: a thought being written.
      assert.equal(heading.getAttribute('aria-expanded'), 'false', 'the group arrives closed, as in the app');
      assert.equal(body.hidden, true, 'and draws none of its rows until it is opened');
      assert.equal(page.container.querySelector('.rssh-turn-summary'), null, 'a running turn has no summary row');
      assert.equal(wordsOf(heading), '正在分析请求', 'the heading names the live reasoning phase, as the app does');
      assert.ok(liveTitleOf(heading), 'and the live title carries the shimmer');
      assert.equal(liveTitleOf(heading).querySelector(':scope > .rssh-running-text-base').textContent, '正在分析请求');
      assert.ok(liveTitleOf(heading).querySelector(':scope > .rssh-running-text-decoration[aria-hidden="true"][inert] .rssh-running-sweep .rssh-running-highlight > .rssh-running-text-base'), 'through a decorative copy that assistive technology ignores');
      assert.doesNotMatch(heading.textContent, /运行中/, 'no state word on the heading while a step runs');
      assert.equal(heading.querySelector('.rssh-flow-status, .rssh-flow-active-mark, .rssh-flow-summary'), null, 'nor a mark, nor a count, beside the title');
      assert.equal(group.querySelector('.rssh-process-disclosure').hasAttribute('data-running'), true, 'the group itself is still said to be running');
      // More steps arrive: the same control, still closed, following the step that runs.
      await page.rerender(Transcript, transcriptProps([question(), thought('t1', 2, { streaming: false }), liveTool('k1', 3)], running, true)); await settle();
      assert.equal(groupsOf(page).length, 1); assert.equal(headingOf(groupsOf(page)[0]), heading, 'the heading is the same control throughout');
      assert.equal(heading.getAttribute('aria-expanded'), 'false', 'a new step does not open the group'); assert.equal(body.hidden, true);
      assert.equal(wordsOf(heading), '正在运行命令', 'the heading names the running activity, as the app does'); assert.ok(liveTitleOf(heading), 'still shimmering');
      // The step ends and the next has not been reported: the heading sums up the group; nothing opened or folded.
      await page.rerender(Transcript, transcriptProps([question(), thought('t1', 2, { streaming: false }), doneTool('k1', 3)], running, true)); await settle();
      assert.equal(heading.getAttribute('aria-expanded'), 'false', 'between two steps nothing opens'); assert.equal(body.hidden, true, 'and nothing folds: the group was closed and stays so');
      assert.equal(wordsOf(heading), '执行了命令，正在思考下一步', 'the heading sums up what the group did and that it is thinking next');
      assert.ok(liveTitleOf(heading), 'the live heading keeps shimmering until the group settles');
      // The next step begins.
      await page.rerender(Transcript, transcriptProps([question(), thought('t1', 2), doneTool('k1', 3), liveTool('k2', 4, { title: 'npm test' })], running, true)); await settle();
      assert.equal(heading.getAttribute('aria-expanded'), 'false', 'the next step does not open the group either'); assert.equal(body.hidden, true);
      assert.equal(wordsOf(heading), '正在运行命令', 'the heading names the next running activity'); assert.ok(liveTitleOf(heading), 'and shimmers again');
      // A step that failed earlier is not counted beside the live title; once no step runs, the count is back on the heading.
      await page.rerender(Transcript, transcriptProps([question(), thought('t1', 2), doneTool('k1', 3, { status: 'failed' }), liveTool('k2', 4, { title: 'npm test' })], running, true)); await settle();
      assert.equal(heading.querySelector('.rssh-flow-summary'), null, 'no count beside a live title');
      await page.rerender(Transcript, transcriptProps([question(), thought('t1', 2), doneTool('k1', 3, { status: 'failed' }), doneTool('k2', 4, { title: 'npm test' })], running, true)); await settle();
      assert.equal(heading.querySelector('.rssh-flow-summary').textContent, '含失败记录 1', 'with no step running, the heading tells of the failure as before');
      // A reply of the Agent cuts the group: the one before it stays as it was, and the one after it arrives closed.
      await page.rerender(Transcript, transcriptProps([question(), thought('t1', 2), doneTool('k1', 3), reply('a1', 4, 'Working on it.'), liveTool('k2', 5, { title: 'npm test' })], running, true)); await settle();
      assert.equal(groupsOf(page).length, 2, 'the reply ends one group and the next step starts another');
      const endedHeading=headingOf(groupsOf(page)[0]);
      assert.equal(endedHeading.getAttribute('aria-expanded'), 'false', 'the group before the reply stays as it was');
      assert.equal(wordsOf(endedHeading), '执行了命令', 'it closes with its work summary rather than a live title');
      assert.equal(endedHeading.querySelector('[data-shimmer]'), null, 'no step runs in it any more');
      assert.equal(headingOf(groupsOf(page)[1]).getAttribute('aria-expanded'), 'false', 'the group after the reply arrives closed');
      assert.equal(wordsOf(headingOf(groupsOf(page)[1])), '正在运行命令', 'its heading names the running activity');
    } finally { await page.unmount(); }
  });

  test('a compaction is a row inside the process group around it, and its live heading is not mistaken for a running tool', async () => {
    const compaction = (status, extra = {}) => item('compaction', 'c1', { seq: 4, compactionId: 'c1', status, ...extra });
    const page = await openTranscript({ items: [question(), doneTool('k1', 3), compaction('in_progress')], turns: running, running: true });
    try {
      assert.equal(groupsOf(page).length, 1, 'the compaction does not split the process run');
      const group = groupsOf(page)[0], heading = headingOf(group);
      assert.equal(wordsOf(heading), '执行了命令，正在思考下一步', 'no tool runs while only a compaction runs');
      await clickOn(heading); await settle();
      const compactionSection = () => [...bodyOf(group).querySelectorAll('section.rssh-flow')]
        .find(node => [t('acp.compaction'), t('acp.compactionDone')].includes(node.querySelector('.rssh-flow-title')?.textContent));
      assert.equal(text(compactionSection().querySelector('.rssh-flow-summary')), t('flow.compacting'));
      assert.equal(text(compactionSection().querySelector('.rssh-flow-status')), t('acp.running'));
      await page.rerender(Transcript, transcriptProps([question(), doneTool('k1', 3), compaction('completed', { summary: [{ type: 'text', text: 'Earlier work' }] })], running, true)); await settle();
      const done = compactionSection();
      assert.equal(done.querySelector('.rssh-flow-title').textContent, t('acp.compactionDone'));
      assert.equal(done.querySelector('.rssh-flow-summary').textContent, t('acp.compactionLanded'));
      assert.equal(done.querySelector('.rssh-flow-status, .rssh-flow-failure'), null, 'no raw status word, and no running or failed mark');
      assert.doesNotMatch(done.textContent, /completed/);
    } finally { await page.unmount(); }
  });

  test('a plan is drawn as a Turn-level stack above the process, updates in place and disappears on removal', async () => {
    const plan = (entries, extra = {}) => item('plan', 'p', { seq: 2, planId: 'p1', planType: 'items', entries, ...extra });
    const page = await openTranscript({ items: [question(), plan([{ content: 'Read', status: 'completed' }, { content: 'Write', status: 'in_progress' }])], turns: running, running: true });
    try {
      assert.equal(groupsOf(page).length, 0, 'a plan is not a process group');
      const stack = page.container.querySelector('.rssh-plan-item .rssh-plan-stack');
      assert.ok(stack, 'the plan stack is in the transcript');
      let card = stack.querySelector('.rssh-plan-card');
      assert.equal(card.querySelector('.rssh-flow-title').textContent, t('plan.title'));
      assert.equal(card.querySelector('.rssh-flow-summary').textContent, '1/2 · 正在执行：Write');
      const user = page.container.querySelector('[data-flow-kind="user"]');
      assert.ok(user.compareDocumentPosition(stack) & Node.DOCUMENT_POSITION_FOLLOWING, 'the plan sits after the user message');
      await clickOn(card.querySelector('.rssh-flow-toggle')); await settle();
      assert.equal(card.querySelectorAll('.rssh-plan-entry').length, 2);
      await page.rerender(Transcript, transcriptProps([question(), plan([{ content: 'Read', status: 'completed' }, { content: 'Write', status: 'completed' }], { lastSeq: 3 })], running, true)); await settle();
      assert.equal(page.container.querySelectorAll('.rssh-plan-card').length, 1, 'an update changes the same card');
      assert.equal(page.container.querySelector('.rssh-flow-summary').textContent, '2/2 已完成');
      await page.rerender(Transcript, transcriptProps([question(), doneTool('k1', 3), plan([{ content: 'Read', status: 'completed' }])], running, true)); await settle();
      assert.equal(groupsOf(page).length, 1, 'the plan does not split the process run');
      await page.rerender(Transcript, transcriptProps([question(), plan([{ content: 'Read', status: 'completed' }], { removed: true })], running, true)); await settle();
      assert.equal(page.container.querySelector('.rssh-plan-item'), null, 'a removed plan is no longer drawn');
    } finally { await page.unmount(); }
  });

  test('a group follows only what the person chose while its turn runs: opened, it stays open and follows its new rows until they leave the foot; closed, it stays closed', async () => {
    const page = await openTranscript({ items: [question(), thought('t1', 2), liveTool('k1', 3)], turns: running, running: true });
    try {
      const [group] = groupsOf(page), heading = headingOf(group), body = bodyOf(group), section = group.querySelector('.rssh-process-disclosure');
      assert.equal(heading.getAttribute('aria-expanded'), 'false', 'closed to begin with');
      sizes(body, { scrollHeight: 500, clientHeight: 100 });
      await clickOn(heading); await settle();
      assert.equal(heading.getAttribute('aria-expanded'), 'true', 'the person opened it');
      assert.equal(body.hidden, false, 'and its rows are drawn');
      assert.ok(section.hasAttribute('data-scroll-body'), 'the open body keeps its cap');
      assert.equal(body.getAttribute('role'), 'region'); assert.equal(body.tabIndex, 0, 'and scrolls inside, as a region a reader can enter');
      assert.equal(body.scrollTop, 400, 'opened on running work: at its newest row');
      // New rows arrive: the body follows them while the person is at its foot.
      sizes(body, { scrollHeight: 640 });
      await page.rerender(Transcript, transcriptProps([question(), thought('t1', 2), liveTool('k1', 3), liveTool('k2', 4, { title: 'npm test' })], running, true)); await settle();
      assert.equal(headingOf(groupsOf(page)[0]), heading, 'the same control');
      assert.equal(heading.getAttribute('aria-expanded'), 'true', 'a new step leaves it open');
      assert.equal(bodyOf(groupsOf(page)[0]), body); assert.equal(body.scrollTop, 540, 'a new row is followed to the end');
      // The person scrolls up to read: the body stays where they put it, and no longer follows.
      sizes(body, { scrollTop: 200 }); await use(body, new window.Event('scroll'));
      sizes(body, { scrollHeight: 800 });
      await page.rerender(Transcript, transcriptProps([question(), thought('t1', 2), liveTool('k1', 3), liveTool('k2', 4, { title: 'npm test' }), liveTool('k3', 5, { title: 'npm run build' })], running, true)); await settle();
      assert.equal(body.scrollTop, 200, 'a reader who left the foot is not pulled down to the new rows');
      assert.equal(wordsOf(heading), '正在运行命令', 'while the heading keeps naming the running activity');
      // A reply of the Agent cuts the group: the one the person opened stays open, without a live title; the next arrives closed.
      await page.rerender(Transcript, transcriptProps([question(), thought('t1', 2), doneTool('k1', 3), doneTool('k2', 4, { title: 'npm test' }), doneTool('k3', 5, { title: 'npm run build' }), reply('a1', 6, 'Working on it.'), liveTool('k4', 7, { title: 'git diff' })], running, true)); await settle();
      assert.equal(groupsOf(page).length, 2);
      assert.equal(headingOf(groupsOf(page)[0]).getAttribute('aria-expanded'), 'true', 'the group the person opened stays open after the reply');
      assert.equal(bodyOf(groupsOf(page)[0]).hidden, false); assert.equal(headingOf(groupsOf(page)[0]).querySelector('[data-shimmer]'), null, 'its live title is gone with its step');
      assert.equal(headingOf(groupsOf(page)[1]).getAttribute('aria-expanded'), 'false', 'the group after the reply arrives closed');
      // The person closes the first group: it stays closed while the turn runs, whatever arrives.
      await clickOn(headingOf(groupsOf(page)[0])); await settle();
      assert.equal(headingOf(groupsOf(page)[0]).getAttribute('aria-expanded'), 'false', 'the person closed it');
      await page.rerender(Transcript, transcriptProps([question(), thought('t1', 2), doneTool('k1', 3), liveTool('k2', 4, { title: 'npm test' })], running, true)); await settle();
      assert.equal(headingOf(groupsOf(page)[0]).getAttribute('aria-expanded'), 'false', 'and it stays closed while a step runs');
      await clickOn(headingOf(groupsOf(page)[0])); await settle();
      assert.equal(headingOf(groupsOf(page)[0]).getAttribute('aria-expanded'), 'true', 'its heading still opens it when the person asks');
    } finally { await page.unmount(); }
  });

  test('a turn that completes folds once, at its end, under its summary row — the one control of the turn\u2019s activity from then on', async () => {
    const items = [question(), thought('t1', 2), liveTool('k1', 3)];
    const page = await openTranscript({ items, turns: running, running: true });
    try {
      assert.equal(groupsOf(page)[0].hidden, false, 'while the turn runs its groups are in view');
      assert.equal(page.container.querySelector('.rssh-turn-summary'), null, 'with no summary row yet');
      await page.rerender(Transcript, transcriptProps([...items, reply('a1', 4, 'Clean.')], completed, false)); await settle();
      const summary = page.container.querySelector('.rssh-turn-summary');
      assert.ok(summary, 'the completed turn has its summary row');
      assert.equal(summary.tagName, 'BUTTON', 'which is the one control of the turn'); assert.match(summary.textContent, /^已完成，用时 /);
      assert.equal(summary.getAttribute('aria-expanded'), 'false', 'the turn is folded under its row: once, when it ended');
      assert.equal(partOf(page).hidden, true, 'its groups are folded with it');
      assert.equal(page.kind('assistant').hasAttribute('hidden'), false, 'the reply stays in view');
      await clickOn(summary); await settle();
      assert.equal(summary.getAttribute('aria-expanded'), 'true', 'the row unfolds the turn');
      assert.equal(partOf(page).hidden, false, 'and the activity with it');
      // As before this change: inside a completed turn the row is the one control, and a group has no heading of its own.
      assert.equal(headingOf(groupsOf(page)[0]).hidden, true, 'the group has no heading of its own under the turn\u2019s row');
      assert.equal(bodyOf(groupsOf(page)[0]).hidden, false, 'and its rows are shown with the turn');
      await clickOn(summary); await settle();
      assert.equal(partOf(page).hidden, true, 'and folds it again');
    } finally { await page.unmount(); }
  });

  test('a turn that was stopped, interrupted or failed is not folded at its end: its row says how it ended and is no control, and each group stays as the person left it', async () => {
    for (const [status, words] of [['cancelled', '已停止'], ['interrupted', '已中断'], ['failed', '已失败']]) for (const opened of [false, true]) {
      const how = [status, opened ? 'a group the person opened' : 'no group opened'].join(', ');
      const page = await openTranscript({ items: [question(), thought('t1', 2), liveTool('k1', 3)], turns: running, running: true });
      try {
        if (opened) { await clickOn(headingOf(groupsOf(page)[0])); await settle(); }
        // A reply of the Agent splits the turn's work into two groups before the turn ends.
        await page.rerender(Transcript, transcriptProps([question(), thought('t1', 2), doneTool('k1', 3), reply('a1', 4, 'Working on it.'), thought('t2', 5)], { [scope]: { status, startSeq: 1, endSeq: 6, startedAt: 1000, endedAt: 4000 } }, false)); await settle();
        const summary = page.container.querySelector('.rssh-turn-summary');
        assert.ok(summary, how + ': the turn has its row');
        assert.ok(summary.textContent.startsWith(words), how + ': the row says how the turn ended — ' + summary.textContent);
        assert.doesNotMatch(summary.textContent, /用时/, 'with no time: the turn did not complete');
        assert.equal(summary.tagName, 'DIV', how + ': the row is not a control, as in the app, where a stopped or failed turn cannot be folded by its row');
        assert.equal(summary.hasAttribute('aria-expanded'), false); assert.equal(summary.querySelector('.rssh-turn-summary-chevron'), null, 'and offers no arrow');
        assert.equal(groupsOf(page).length, 2, how + ': both groups of the turn are there');
        for (const group of groupsOf(page)) { assert.equal(group.hidden, false, how + ': the group is not folded'); assert.equal(group.querySelector('.rssh-turn-process-part').hidden, false, how + ': its part stays in view'); }
        assert.equal(headingOf(groupsOf(page)[0]).getAttribute('aria-expanded'), String(opened), how + ': it stays as the person left it');
        assert.equal(bodyOf(groupsOf(page)[0]).hidden, !opened, how + ': its rows are shown exactly if the person had opened it');
        assert.equal(headingOf(groupsOf(page)[1]).getAttribute('aria-expanded'), 'false', how + ': a group the person did not open stays closed');
        // Clicking the row changes nothing; each group still opens and closes by its own heading.
        await clickOn(summary); await settle();
        assert.equal(headingOf(groupsOf(page)[1]).getAttribute('aria-expanded'), 'false', how + ': the row is no control');
        await clickOn(headingOf(groupsOf(page)[1])); await settle();
        assert.equal(headingOf(groupsOf(page)[1]).getAttribute('aria-expanded'), 'true', how + ': a group opens by its own heading');
        await clickOn(headingOf(groupsOf(page)[1])); await settle();
        assert.equal(headingOf(groupsOf(page)[1]).getAttribute('aria-expanded'), 'false', how + ': and closes by it');
      } finally { await page.unmount(); }
    }
  });

  test('a reply cut off by a stopped or an interrupted Turn wears one word, 「已停止」 or 「已中断」, with nothing to hover; a failed Turn\u2019s reply wears no badge', async () => {
    // DSH 0.3.0-rc.1 AssistantMarkdown.tsx:153-155: the badge is 「已停止」 alone. The Host recorded no reason beyond the status here, so there is no hover text.
    for (const [status, words] of [['cancelled', '已停止'], ['interrupted', '已中断'], ['failed', null]]) {
      const page = await openTranscript({ items: [question(), thought('t1', 2), reply('a1', 3, 'Working on it.')], turns: { [scope]: { status, startSeq: 1, endSeq: 4, startedAt: 1000, endedAt: 4000 } }, running: false });
      try {
        const badge = page.container.querySelector('.rssh-native-assistant-stopped');
        assert.equal(badge?.textContent ?? null, words, status + ': the badge is one word, or absent');
        if (badge) { assert.equal(badge.hasAttribute('title'), false, status + ': nothing more to say, so no hover text'); assert.ok(badge.closest('article.rssh-native-assistant')); }
        assert.doesNotMatch(text(page.container), /已结束，/, status + ': no sentence of explanation stands on the page');
      } finally { await page.unmount(); }
    }
  });

  test('in the page\u2019s own stylesheets a live group\u2019s heading keeps its one-line title and takes the app\u2019s shimmer colour for a process group, and an opened body keeps its cap and inner scrollport', async context => {
    const { readFileSync } = await import('node:fs');
    const style = document.createElement('style');
    style.textContent = ['tool-stream.css', 'styles.css'].map(name => readFileSync(new URL('../src/client/' + name, import.meta.url), 'utf8')).join('\n');
    document.head.append(style);
    context.after(() => style.remove());
    const rules = [];
    const walk = list => { for (const rule of list) { rules.push(rule); if (rule.cssRules) walk(rule.cssRules); } };
    walk(style.sheet.cssRules);
    const pick = selector => rules.find(rule => rule.selectorText === selector);
    // The sweep the heading borrows is the running line's (styles.css); its colour here is the app's own for a process group's label.
    const sweep = '.rssh-process-disclosure > .rssh-flow-toggle .rssh-running-sweep';
    assert.ok(pick(sweep), 'the heading\u2019s sweep has a rule of its own');
    assert.match(pick(sweep).style.cssText, /color:\s*var\(--dsw-alias-label-shimmer\)/, 'the label-shimmer token, as the app\u2019s TextShimmer on a group\u2019s label (native.css _sweep_1rdzk_34)');
    assert.ok(pick('@media (prefers-reduced-motion: reduce)') || rules.some(rule => rule.conditionText === '(prefers-reduced-motion: reduce)' && /rssh-running-text-decoration/.test(rule.cssText)), 'and it is not drawn under reduced motion, as before');
    // What the browser computes from them, for a group drawn as the transcript draws it.
    const page = await openTranscript({ items: [question(), thought('t1', 2), liveTool('k1', 3)], turns: running, running: true });
    try {
      const group = groupsOf(page)[0], heading = headingOf(group), title = heading.querySelector('.rssh-flow-title');
      const computed = element => getComputedStyle(element);
      assert.equal(computed(title).overflow, 'hidden'); assert.equal(computed(title).textOverflow, 'ellipsis'); assert.equal(computed(title).whiteSpace, 'nowrap', 'a long live title ends in an ellipsis on one line, as before');
      assert.equal(computed(liveTitleOf(heading)).display, 'inline-grid', 'the shimmering words are one grid, as the running line\u2019s');
      assert.equal(computed(liveTitleOf(heading).querySelector('.rssh-running-text-decoration')).position, 'absolute', 'and the sweep lies over them');
      assert.equal(computed(heading).cursor, 'pointer', 'the heading is still the control that opens the group');
      await clickOn(heading); await settle();
      const body = bodyOf(group);
      assert.equal(computed(body).maxHeight, 'min(400px, 50vh)', 'the open body is capped as before');
      assert.equal(computed(body).overflowY, 'auto', 'and scrolls inside');
    } finally { await page.unmount(); }
  });

  test('a child conversation is drawn inside its subagent, with its own activity grouped as the parent\'s is', async () => {
    const subagent = { title: 'Explore', description: 'Map the repository', sessionId: 'child', state: 'completed', summary: 'Found 3 modules' };
    const child = (type, key, patch) => ({ type, key, sessionId: 'child', rootSessionId: 'root', turnId: 'child-turn', generation: 'c', ...patch });
    const items = [item('subagent', 'sa', { seq: 1, subagent }), reply('a1', 2, 'Here is the map.'),
      child('thought', 'c1', { seq: 1, text: 'Looking at the packages' }), child('tool', 'c2', { seq: 2, tool: { kind: 'read', name: 'Read', title: 'package.json', sessionId: 'child', turnId: 'child-turn', toolCallId: 'cc', status: 'completed' } }),
      child('assistant', 'c3', { seq: 3, lastSeq: 3, text: 'Child answer' })];
    const page = await openTranscript({ items, turns: {} });
    try {
      assert.deepEqual(page.rows().map(row => row.dataset.flowKind), ['process', 'assistant'], 'the subagent is one of the turn\'s activity, and its child conversation\'s items are not drawn at the top level');
      await clickOn(page.container.querySelector('.rssh-process-disclosure .rssh-flow-toggle')); await act(async () => { await sleep(5); });
      const card = page.container.querySelector('.rssh-subagent-flow');
      assert.match(text(card), /Explore/); assert.match(text(card), /Map the repository/);
      const trigger = card.querySelector('button[aria-expanded], summary');
      await clickOn(trigger); await act(async () => { await sleep(5); });
      assert.match(text(card), /Found 3 modules/, 'the subagent\'s summary is shown when it is opened');
      const nested = page.container.querySelector('.rssh-flow-children');
      assert.ok(nested, 'its conversation is drawn inside it');
      assert.ok(nested.querySelector('.rssh-process-rows'), 'with the child\'s activity grouped in rows');
      assert.match(text(nested), /Child answer/, 'the child\'s reply is read in place');
      await clickOn(nested.querySelector('.rssh-thought-toggle')); await act(async () => { await sleep(5); });
      assert.match(text(nested), /Looking at the packages/, 'and its reasoning, once opened');
      assert.equal(nested.querySelectorAll('[data-transcript-anchor]').length, 0, 'the child\'s rows are not anchors of the main conversation');
    } finally { await page.unmount(); }
  });

  test('opening the file a read names asks the page to open it, with the proof that this conversation read it', async () => {
    const readTool = tool('k1', 2, { title: 'notes.md', generation: 'g', seq: 2, locations: [{ path: 'notes.md' }] });
    const page = await openTranscript({ items: [thought('t1', 1), readTool], turns: running, running: true });
    try {
      const card = page.container.querySelector('[data-flow-kind="process"]');
      await clickOn(card.querySelector('.rssh-process-disclosure .rssh-flow-toggle')); await act(async () => { await sleep(5); });
      const open = [...card.querySelectorAll('button, a')].find(control => /notes\.md/.test(control.textContent + (control.getAttribute('aria-label') || '') + (control.title || '')));
      assert.ok(open, 'the file the read names is offered');
      await clickOn(open); await act(async () => { await sleep(5); });
      assert.equal(page.opened.length, 1, 'the page is asked to open it');
      assert.equal(page.opened[0][0], 'notes.md'); assert.match(page.opened[0][0] + JSON.stringify(page.opened[0][1]), /notes\.md|src\/index\.js/);
      assert.deepEqual(page.opened[0][1] && { id: page.opened[0][1].id, dshSessionId: page.opened[0][1].dshSessionId, toolCallId: page.opened[0][1].toolCallId }, { id: 'ctx1', dshSessionId: 'dsh1', toolCallId: 'call-k1' }, 'with the proof: the conversation and this read');
      assert.equal(page.opened[0][1].sourceSessionId, 'root');
    } finally { await page.unmount(); }
    // Without the conversation's identity no proof is offered: the page decides with a plain path.
    const bare = await openTranscript({ items: [readTool], turns: running, running: true, attachmentContext: null });
    try {
      await clickOn(bare.container.querySelector('.rssh-process-disclosure .rssh-flow-toggle')); await act(async () => { await sleep(5); });
      const open = [...bare.container.querySelectorAll('[data-flow-kind="process"] button, [data-flow-kind="process"] a')].find(control => /notes\.md/.test(control.textContent + (control.getAttribute('aria-label') || '') + (control.title || '')));
      await clickOn(open); await act(async () => { await sleep(5); });
      assert.equal(bare.opened.length, 1); assert.equal(bare.opened[0][1], null, 'no proof is invented');
    } finally { await bare.unmount(); }
  });

  // ---- The running line (RunningTail) ----
  const startedAt = () => Date.now() - 62000;
  const live = (patch = {}) => ({ ...initialState(), connected: true, running: true, binding: { sessionId: 'root', startedAt: 1000, status: 'ready', transportState: 'connected' },
    turns: { [scope]: { status: 'running', startSeq: 1, startedAt: startedAt() } }, items: [], permissions: [], elicitations: [], ...patch });
  const command = (key, seq, patch = {}) => tool(key, seq, { kind: 'execute', name: 'Bash', title: 'npm test', toolCallId: 'c-' + key, status: 'in_progress', locations: [], ...patch });
  // The kind the line reads is the ACP kind the Agent reported (execute, read, …), never the call's title.
  const call = (key, seq, kind, patch = {}) => tool(key, seq, { kind, toolCallId: 'c-' + key, status: 'in_progress', locations: [], ...patch });
  const row = page => page.container.querySelector('.rssh-running-tail');
  const said = page => text(row(page).querySelector('.rssh-running-text-base'));
  const announced = page => row(page).querySelector('[role="status"]');
  async function tail(state) {
    const page = await mount(RunningTail, { state, t });
    try { return { ...page, state }; } catch (error) { await page.unmount(); throw error; }
  }
  const english = (key, params = {}) => (flowMessages.en[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
  // The clock moved by hand: what the page reads for now, and the one interval the line asks for.
  async function withClock(t, run) {
    const real = { now: Date.now, set: globalThis.setInterval, clear: globalThis.clearInterval }, timers = new Map(); let id = 0, now = Date.now();
    Date.now = () => now;
    globalThis.setInterval = (fn, ms) => { const key = ++id; timers.set(key, { fn, ms }); return key; };
    globalThis.clearInterval = key => { timers.delete(key); };
    t.after(() => { Date.now = real.now; globalThis.setInterval = real.set; globalThis.clearInterval = real.clear; });
    await run({ timers, advance: ms => { now += ms; }, strike: () => act(async () => { for (const { fn } of [...timers.values()]) fn(); }) });
  }

  test('the running line is one row: it says what the Agent reported — a running call by its kind, otherwise the app’s own sentence — with the turn’s own clock, and never a reply being written or a thought', async () => {
    let page = await tail(live({ items: [command('k1', 2)] }));
    try {
      const el = row(page);
      assert.equal(el.getAttribute('role'), 'group'); assert.equal(el.getAttribute('aria-label'), '运行状态'); assert.equal(el.getAttribute('data-state'), 'tools');
      assert.equal(el.children.length, 3, 'the announcement, the app\u2019s hairline above the row and the row: one line, no foot under a border');
      // DSH 0.3.0-rc.1, RunningStatus.tsx: an empty span between them; the sheet shows it as a hairline when the row above is not a person's message.
      const divider = el.children[1];
      assert.equal(divider.className, 'rssh-running-divider'); assert.equal(divider.getAttribute('aria-hidden'), 'true'); assert.equal(divider.childElementCount, 0);
      assert.equal(said(page), '正在运行命令，本轮用时 1 分 2 秒 ···', 'the kind of the call, and for how long the turn has run');
      assert.doesNotMatch(text(el), /npm test/, 'the call’s own title stays on its row');
      assert.ok(el.querySelector('time[datetime="PT62S"][role="timer"][aria-live="off"]'), 'the clock is a time the browser can read, and is not announced');
      assert.match(el.querySelector('time').title, /包含等待审批和等待回答/, 'and its tooltip says that it includes waiting');
      assert.equal(el.querySelector('[data-waiting], [data-still], [data-holding], .rssh-running-footer, .rssh-running-activity'), null);
      // The app's whale tail: the mask animation's box and the tail at rest, the latter wherever the former cannot run.
      const icon = el.querySelector('.rssh-running-icon[aria-hidden="true"]');
      assert.ok(icon.querySelector('.rssh-running-whale-animated')); assert.match(icon.querySelector('svg.rssh-running-whale-still path').getAttribute('d'), /^M8\.844 13\.742/, 'DSH’s own drawing of the tail at rest');
      assert.equal(el.querySelector('.rssh-native-dot'), null, 'no warning dot while the Agent works');
      assert.ok(el.querySelector('.rssh-running-text[data-shimmer] > .rssh-running-text-decoration[aria-hidden][inert] .rssh-running-highlight > .rssh-running-text-base'), 'the words shimmer through a decorative copy that assistive technology ignores');
      assert.equal(said(page), text(el.querySelector('.rssh-running-highlight .rssh-running-text-base')), 'the copy holds the same words');
    } finally { await page.unmount(); }
    page = await tail(live({ items: [command('k1', 2), command('k2', 3, { kind: 'read', name: 'Read', title: 'src/index.js' })] }));
    try { assert.equal(said(page), '正在读取文件等 2 项，本轮用时 1 分 2 秒 ···', 'with several calls running the latest names the kind and the count follows'); } finally { await page.unmount(); }
    for (const [items, words] of [
      [[item('assistant', 'a1', { seq: 1, text: 'Part' })], '深度求索中，用时 1 分 2 秒 ···'],
      [[thought('t1', 1)], '深度求索中，用时 1 分 2 秒 ···'],
      [[call('k1', 2, 'think', { name: 'Agent', title: 'Explore the repository' })], '正在调用工具，本轮用时 1 分 2 秒 ···'],
      [[{ type: 'compaction', key: 'k', sessionId: 'root', turnId: 'turn', compactionId: 'k1', status: 'in_progress', seq: 2 }], '正在压缩…，本轮用时 1 分 2 秒 ···'],
      [[{ type: 'error', key: 'e', sessionId: 'root', turnId: 'turn', retryable: true, message: 'Reconnecting... 1/5', seq: 2 }], '正在重试模型请求，本轮用时 1 分 2 秒 ···'],
    ]) {
      page = await tail(live({ items }));
      try { assert.equal(said(page), words, items[0].type); assert.doesNotMatch(text(row(page)), /正在生成回复|思考中|本轮进行中/, 'no Agent reports that the model is writing or thinking'); } finally { await page.unmount(); }
    }
    page = await tail(live({ turns: {} }));
    try { assert.equal(said(page), '深度求索中', 'a Session said to run with no Turn known open gets the app’s sentence, and no time that nothing reported'); assert.equal(row(page).querySelector('time'), null); } finally { await page.unmount(); }
    page = await tail(live({ binding: { sessionId: 'root', startedAt: 1000, status: 'closed', transportState: 'connected' }, running: false }));
    try { assert.equal(page.container.firstElementChild, null, 'a Session that ended is read-only history'); } finally { await page.unmount(); }
  });

  test('a wait for a person is said in the app’s words, with its warning dot, without shimmer, and the clock keeps counting the wait', async () => {
    let page = await tail(live({ items: [command('k1', 2)], permissions: [{ requestId: 'p1', toolCallId: 'c-k1' }] }));
    try {
      const el = row(page);
      assert.equal(el.getAttribute('data-state'), 'approval'); assert.ok(el.hasAttribute('data-waiting'));
      assert.equal(said(page), '等待审批，本轮用时 1 分 2 秒', 'no trailing dots: nothing is moving');
      assert.ok(el.querySelector('.rssh-running-row > .rssh-native-dot[data-state="warning"][aria-hidden="true"]'), 'the approval card’s warning dot');
      assert.equal(el.querySelector('.rssh-running-icon'), null); assert.equal(el.querySelector('.rssh-running-text-decoration'), null); assert.equal(el.querySelector('[data-shimmer]'), null, 'a wait is still');
      assert.ok(el.querySelector('time[datetime="PT62S"]'), 'the clock counts the wait');
    } finally { await page.unmount(); }
    page = await tail(live({ elicitations: [{ requestId: 'q1' }] }));
    try { assert.equal(row(page).getAttribute('data-state'), 'answer'); assert.equal(said(page), '等待回答，本轮用时 1 分 2 秒'); } finally { await page.unmount(); }
    page = await tail(live({ running: false, turns: {}, permissions: [{ requestId: 'p1' }] }));
    try { assert.equal(said(page), '等待审批', 'a wait outside any running turn is said with no clock: nothing has started'); assert.equal(row(page).querySelector('time'), null); } finally { await page.unmount(); }
  });

  test('the words are announced once for each change of the state, and the time never', async () => {
    let page = await tail(live({ items: [command('k1', 2)] }));
    try {
      const first = announced(page);
      assert.equal(first.className, 'rssh-flow-sr'); assert.equal(first.getAttribute('aria-live'), 'polite'); assert.equal(first.getAttribute('aria-atomic'), 'true');
      assert.equal(first.textContent, '正在运行命令', 'the state’s words, without the time');
      await page.rerender(RunningTail, { state: live({ items: [command('k1', 2)] }), t });
      assert.equal(announced(page), first, 'the same node, not a new announcement');
      await page.rerender(RunningTail, { state: live({ items: [command('k1', 2), command('k2', 3)] }), t });
      assert.equal(announced(page), first, 'a change of count alone does not re-announce'); assert.equal(announced(page).textContent, '正在运行命令等 2 项');
      await page.rerender(RunningTail, { state: live({ items: [command('k1', 2, { status: 'completed' })] }), t });
      assert.equal(announced(page).textContent, '深度求索中', 'a change of state does');
      await page.rerender(RunningTail, { state: live({ items: [] }), t });
      assert.doesNotMatch(announced(page).textContent, /\d/, 'and still no time in it');
    } finally { await page.unmount(); }
  });

  test('the clock counts the turn from its start, keeps counting while a person is waited for, stops where the client recorded the loss while the Session cannot be observed — the row still — and moves again from the same start', async context => {
    await withClock(context, async clock => {
      // The turn began 62 seconds ago, once: every later state below is the same turn, read as the clock moves.
      const began = Date.now() - 62000, open = { status: 'running', startSeq: 1, startedAt: began };
      const at = patch => live({ turns: { [scope]: open }, ...patch });
      let page = await tail(at({ items: [command('k1', 2)] }));
      try {
        assert.equal(clock.timers.size, 1, 'one interval while the turn runs');
        clock.advance(1000); await clock.strike();
        assert.equal(said(page), '正在运行命令，本轮用时 1 分 3 秒 ···');
        await page.rerender(RunningTail, { state: at({ items: [command('k1', 2)], permissions: [{ requestId: 'p1', toolCallId: 'c-k1' }] }), t });
        clock.advance(1000); await clock.strike();
        assert.equal(said(page), '等待审批，本轮用时 1 分 4 秒', 'the wait is part of the turn’s time');
        await page.rerender(RunningTail, { state: at({ items: [command('k1', 2)] }), t });
        clock.advance(1000); await clock.strike();
        assert.equal(said(page), '正在运行命令，本轮用时 1 分 5 秒 ···');
        clock.advance(2000);   // the stream drops; the bar is owed once its grace window has passed
        const outOfReach = () => at({ items: [command('k1', 2)], connected: false, everConnected: true, disconnectedAt: Date.now() - 2000 });
        await page.rerender(RunningTail, { state: outOfReach(), t });
        const el = row(page);
        assert.ok(el.hasAttribute('data-still'), 'the row is still');
        assert.equal(said(page), '正在运行命令，本轮用时 1 分 5 秒 ···', 'the clock stops at its last reading: the two seconds since are not counted');
        assert.equal(el.querySelector('.rssh-running-text-decoration'), null); assert.equal(el.querySelector('[data-shimmer]'), null, 'no shimmer while the Session cannot be observed');
        assert.equal(clock.timers.size, 0, 'and nothing ticks for it');
        assert.equal(announced(page).textContent, '正在运行命令', 'nothing new is announced: the status bar alone explains');
        clock.advance(5000); await page.rerender(RunningTail, { state: outOfReach(), t });
        assert.equal(said(page), '正在运行命令，本轮用时 1 分 5 秒 ···', 'it stays stopped');
        await page.rerender(RunningTail, { state: at({ items: [command('k1', 2)] }), t });
        assert.equal(said(page), '正在运行命令，本轮用时 1 分 12 秒 ···', 'observed again: read at once, from the original start');
        assert.equal(row(page).hasAttribute('data-still'), false); assert.equal(clock.timers.size, 1);
      } finally { await page.unmount(); }
      // Opened while the Session is already out of reach: the reading is the one the client recorded for the loss, and none without it.
      page = await tail(at({ items: [command('k1', 2)], connected: false, everConnected: true, disconnectedAt: began + 9000 }));
      try { assert.equal(said(page), '正在运行命令，本轮用时 9 秒 ···'); assert.ok(row(page).hasAttribute('data-still')); assert.equal(clock.timers.size, 0); } finally { await page.unmount(); }
      page = await tail(at({ items: [command('k1', 2)], connected: false, everConnected: true, connecting: true }));
      try { assert.equal(said(page), '正在运行命令', 'no recorded instant, no reading: no time is invented'); assert.equal(row(page).querySelector('time'), null); } finally { await page.unmount(); }
    });
  });

  test('a turn that began before the newest page of a long Session carries no time until the page is given the Host’s record of it; then the line says the running call and the time from the start the Host recorded, and moves on', async context => {
    const { tailState } = await import('../src/client/session-ledger-model.js');
    await withClock(context, async clock => {
      // The turn began 1 h 30 min 22.7 s ago. The page holds the turn's records and its usage readings, and not its
      // start — as a page opened on the newest 2,000 records of the owner's journal, where the turn had 133,541.
      const began = Date.now() - 5422747, long = JSON.stringify(['root', 'long']), call = command('k1', 4999);
      const newest = live({ hasEarlier: true, turns: { [long]: { usage: { used: 5 } } }, items: [{ ...call, turnId: 'long', tool: { ...call.tool, turnId: 'long' } }] });
      const record = { bindingId: 'b', status: 'ready', lastSeq: 5000, turns: { [long]: { status: 'running', startSeq: 10, startedAt: began } } };
      const view = await tail(newest);
      try {
        assert.equal(said(view), '深度求索中', 'the page alone: the app’s sentence — no time, and not the kind of the call that runs');
        assert.equal(row(view).querySelector('time'), null); assert.equal(clock.timers.size, 0, 'nothing ticks: no start is known to count from');
        await view.rerender(RunningTail, { state: tailState(newest, record), t });
        assert.equal(row(view).getAttribute('data-state'), 'tools');
        assert.equal(said(view), '正在运行命令，本轮用时 1 小时 30 分 22 秒 ···', 'with the Host’s record: the kind of the running call, and the time since the start the Host recorded');
        assert.ok(row(view).querySelector('time[datetime="PT5422S"][role="timer"]'), 'counted from that start, never from the moment the record arrived');
        assert.equal(announced(view).textContent, '正在运行命令', 'the state’s words are announced once, without the time');
        assert.equal(clock.timers.size, 1, 'and one interval reads the clock for it');
        clock.advance(1000); await clock.strike();
        assert.equal(said(view), '正在运行命令，本轮用时 1 小时 30 分 23 秒 ···', 'it moves on each tick');
        // A record that cannot be read: the line is as it was with the page alone, and its clock stops again.
        await view.rerender(RunningTail, { state: tailState(newest, { ...record, status: 'failed' }), t });
        assert.equal(said(view), '深度求索中'); assert.equal(row(view).querySelector('time'), null); assert.equal(clock.timers.size, 0);
        await view.rerender(RunningTail, { state: tailState(newest, record), t });
        assert.equal(said(view), '正在运行命令，本轮用时 1 小时 30 分 23 秒 ···', 'a record that can be read puts the time back, from the same start');
        // The Session goes out of reach: the line stands at its last reading, and reads the present instant at once when it is back.
        clock.advance(2000);
        await view.rerender(RunningTail, { state: tailState({ ...newest, connected: false, everConnected: true, disconnectedAt: Date.now() - 2000 }, record), t });
        assert.ok(row(view).hasAttribute('data-still'), 'the row is still');
        assert.equal(said(view), '正在运行命令，本轮用时 1 小时 30 分 23 秒 ···', 'the clock stops at its last reading: the two seconds since are not counted');
        assert.equal(clock.timers.size, 0, 'and nothing ticks for it');
        clock.advance(5000);
        await view.rerender(RunningTail, { state: tailState({ ...newest, connected: false, everConnected: true, disconnectedAt: Date.now() - 7000 }, record), t });
        assert.equal(said(view), '正在运行命令，本轮用时 1 小时 30 分 23 秒 ···', 'it stays stopped');
        await view.rerender(RunningTail, { state: tailState(newest, record), t });
        assert.equal(said(view), '正在运行命令，本轮用时 1 小时 30 分 30 秒 ···', 'observed again: read at once, from the original start');
        assert.equal(clock.timers.size, 1);
      } finally { await view.unmount(); }
      assert.equal(clock.timers.size, 0, 'taken away, the line leaves no interval behind');
    });
  });

  test('a Turn typed into a page that was already open is timed from its very first rendering, and so is every later Turn: the line is mounted with nothing running, the clock moves on, and only then does a Turn begin', async context => {
    await withClock(context, async clock => {
      // The Host stamps each event with its own clock, and here the two agree: an event's `ts` is what the page reads for now.
      const event = (seq, patch) => ({ seq, generation: 'g', sessionId: 'root', turnId: 'turn', ...patch });
      // A conversation at rest, and the same conversation with a Turn the Host says began now.
      const idle = () => live({ running: false, turns: {} });
      const begins = (state, seq, turnId) => reduceEvent(state, event(seq, { type: 'turn_start', turnId, ts: Date.now() }));
      // The stream has been down for longer than the status bar stays silent about it.
      const outOfReach = state => live({ ...state, connected: false, everConnected: true, disconnectedAt: Date.now() - 2000 });
      // The page's own visibility, as the browser reports it to the line.
      const visibility = hidden => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => hidden ? 'hidden' : 'visible' }); return act(async () => { document.dispatchEvent(new window.Event('visibilitychange')); }); };
      context.after(() => { delete document.visibilityState; });
      // What each commit of the line put on the page, read as React finishes that commit: the very first rendering of a Turn is the one to judge.
      const container = document.createElement('div'); document.body.append(container); const root = createRoot(container), commits = [], page = { container };
      const render = state => act(async () => { root.render(React.createElement(Profiler, { id: 'tail', onRender: () => commits.push(text(container)) }, React.createElement(RunningTail, { state, t }))); });
      // As the conversation page holds the line (chat.js): mounted with the conversation at rest, and left mounted.
      await render(idle());
      try {
        assert.equal(row(page), null, 'nothing runs, so there is no line'); assert.equal(clock.timers.size, 0);
        clock.advance(40000);   // the page has been open a while before anything is sent
        let state = begins(idle(), 1, 'turn'), drawn = commits.length;
        await render(state);
        assert.ok(commits.length > drawn, 'the line was drawn');
        for (const commit of commits.slice(drawn)) assert.equal(commit.split('用时 1 秒').length - 1, 2, 'every commit of that rendering — the very first included — already carries the time, in the words and in their copy');
        assert.equal(said(page), '深度求索中，用时 1 秒 ···', 'the first rendering of the Turn says its time at once');
        assert.equal(row(page).querySelector('time').getAttribute('datetime'), 'PT1S'); assert.equal(clock.timers.size, 1, 'and one interval reads the clock for it');
        clock.advance(1000); await clock.strike();
        assert.equal(said(page), '深度求索中，用时 1 秒 ···', 'one second after the start it is still one second, as DSH shows at least one');
        clock.advance(1000); await clock.strike();
        assert.equal(said(page), '深度求索中，用时 2 秒 ···', 'the second after, two: it advances on each tick');
        clock.advance(1000); await clock.strike();
        assert.equal(said(page), '深度求索中，用时 3 秒 ···');
        // A permission is asked for: the clock keeps counting the wait.
        await render(live({ ...state, permissions: [{ requestId: 'p1', toolCallId: 'c-k1' }] }));
        assert.equal(said(page), '等待审批，本轮用时 3 秒'); assert.equal(clock.timers.size, 1, 'the clock is not stopped by the wait');
        clock.advance(1000); await clock.strike();
        assert.equal(said(page), '等待审批，本轮用时 4 秒', 'the wait is part of the Turn’s time');
        await render(state);
        assert.equal(said(page), '深度求索中，用时 4 秒 ···');
        // A hidden tab stops ticking, and catches up on return from the same start.
        await visibility(true);
        assert.equal(clock.timers.size, 0, 'a hidden tab does not tick');
        clock.advance(5000);
        assert.equal(said(page), '深度求索中，用时 4 秒 ···', 'nothing moved while it was hidden');
        await visibility(false);
        assert.equal(said(page), '深度求索中，用时 9 秒 ···', 'on return it has caught up'); assert.equal(clock.timers.size, 1);
        // The stream drops: the line stands at its last reading, and a callback queued before the cleanup moves nothing.
        const queued = [...clock.timers.values()][0].fn;
        clock.advance(2000);   // the status bar is owed once its grace window has passed
        await render(outOfReach(state));
        assert.ok(row(page).hasAttribute('data-still'), 'the row is still');
        assert.equal(said(page), '深度求索中，用时 9 秒 ···', 'the clock stops at its last reading: the two seconds since are not counted');
        assert.equal(clock.timers.size, 0, 'and nothing ticks for it');
        clock.advance(5000);
        await act(async () => { queued(); });
        assert.equal(said(page), '深度求索中，用时 9 秒 ···', 'a callback queued before the cleanup does nothing'); assert.equal(clock.timers.size, 0);
        await render(outOfReach(state));
        assert.equal(said(page), '深度求索中，用时 9 秒 ···', 'it stays stopped');
        await render(state);
        assert.equal(said(page), '深度求索中，用时 16 秒 ···', 'observed again: read at once, from the original start');
        assert.equal(row(page).hasAttribute('data-still'), false); assert.equal(clock.timers.size, 1);
        // The Turn ends, and a second one is typed a while later.
        state = reduceEvent(state, event(2, { type: 'stop', stopReason: 'end_turn', busy: false, pendingTurns: 0, ts: Date.now() }));
        await render(state);
        assert.equal(row(page), null, 'the Turn ended: there is no line'); assert.equal(clock.timers.size, 0);
        clock.advance(30000);
        state = begins(state, 3, 'turn-2');
        await render(state);
        assert.equal(said(page), '深度求索中，用时 1 秒 ···', 'the second Turn is timed at once too, from its own start'); assert.equal(clock.timers.size, 1);
        clock.advance(2000); await clock.strike();
        assert.equal(said(page), '深度求索中，用时 2 秒 ···', 'and it moves on');
        // The next message is sent and queued; before its Turn begins, the stream drops and comes back.
        state = reduceEvent(state, event(4, { type: 'stop', turnId: 'turn-2', stopReason: 'end_turn', busy: false, pendingTurns: 0, ts: Date.now() }));
        state = reduceEvent(state, event(5, { type: 'user_message', requestId: 'r', delivery: 'queued', ts: Date.now(), text: 'And the tests' }));
        clock.advance(2000);
        await render(outOfReach(state));
        assert.equal(said(page), '深度求索中', 'out of reach with no Turn begun: the sentence alone, and no time that nothing reported');
        assert.equal(row(page).querySelector('time'), null); assert.equal(clock.timers.size, 0);
        clock.advance(7000);
        await render(state);
        assert.equal(said(page), '深度求索中', 'observed again, and still no Turn has begun: no time is invented for the wait');
        state = reduceEvent(state, event(6, { type: 'turn_start', requestId: 'r', ts: Date.now() }));
        await render(state);
        assert.equal(said(page), '深度求索中，用时 1 秒 ···', 'a Turn that begins right after the Session can be observed again is timed from its own start');
        clock.advance(2000); await clock.strike();
        assert.equal(said(page), '深度求索中，用时 2 秒 ···', 'and it moves on');
        // A Turn's start arrives while an earlier Turn is still open in the history: the newer Turn is the one timed.
        clock.advance(1000);   // since the clock's last reading
        state = live({ ...state, turns: { ...state.turns, [JSON.stringify(['root', 'turn-4'])]: { status: 'running', startSeq: 9, startedAt: Date.now() } } });
        await render(state);
        assert.equal(said(page), '深度求索中，用时 1 秒 ···', 'timed at once from the newer Turn’s own start'); assert.equal(clock.timers.size, 1);
        // The Host's clock is ahead of this one: no time is invented until this clock reaches the start the Host reported.
        clock.advance(1000);
        state = live({ turns: { [JSON.stringify(['root', 'turn-5'])]: { status: 'running', startSeq: 12, startedAt: Date.now() + 2000 } } });
        await render(state);
        assert.equal(said(page), '深度求索中', 'the two clocks disagree: the sentence alone');
        assert.equal(row(page).querySelector('time'), null); assert.equal(clock.timers.size, 1, 'and still the clock is read for it');
        clock.advance(1000); await clock.strike();
        assert.equal(said(page), '深度求索中', 'this clock has not reached the start yet');
        clock.advance(1000); await clock.strike();
        assert.equal(said(page), '深度求索中，用时 1 秒 ···', 'the clock itself reports the moment it reaches the start');
        clock.advance(2000); await clock.strike();
        assert.equal(said(page), '深度求索中，用时 2 秒 ···', 'and moves on from there');
      } finally { await act(async () => { root.unmount(); }); container.remove(); }
      assert.equal(clock.timers.size, 0, 'taken away, the line leaves no interval behind');
    });
  });

  test('in English the line reads the same: the app’s sentence, a running call by its kind, a wait for a person', async () => {
    const open = async (state, check) => { const page = await mount(RunningTail, { state, t: english }); try { check(text(row(page).querySelector('.rssh-running-text-base')), announced(page).textContent); } finally { await page.unmount(); } };
    await open(live({ items: [] }), (said, told) => { assert.equal(said, 'Deep diving for 1 m 2 s ···'); assert.equal(told, 'Deep diving'); });
    await open(live({ items: [command('k1', 2), command('k2', 3, { kind: 'read', name: 'Read' })] }), said => { assert.equal(said, 'Reading files, 2 in progress, turn elapsed 1 m 2 s ···'); });
    await open(live({ permissions: [{ requestId: 'p1' }] }), said => { assert.equal(said, 'Waiting for approval, turn elapsed 1 m 2 s'); });
  });

  test('after the Session stops and before its turn closes the row keeps its slot, unseen and unsaid; a turn’s end hands the line over to its summary in the same render', async () => {
    // As the conversation page arranges them: the transcript and then the line, in one column.
    const items = [item('user', 'u1', { text: 'Run the tests', seq: 1 }), thought('t1', 2), command('k1', 3)];
    const began = Date.now() - 62000;
    const turn = extra => ({ status: 'running', startSeq: 1, startedAt: began, ...extra });
    // As the conversation page arranges them: the transcript and then the line, in one column.
    const draw = (page, state, running) => page.rerender(React.createElement('div', { className: 'rssh-transcript-column' },
      React.createElement(Transcript, { items: state.items, turns: state.turns, running, preferences: { transcriptView: 'standard' }, t, labels: { markdown: markdownLabels }, openFile: () => 'opened', rootSessionId: 'root', attachmentContext: { id: 'ctx1', dshSessionId: 'dsh1', loadImage: async () => null } }),
      React.createElement(RunningTail, { state, t })));
    const page = await mount('div', { className: 'rssh-transcript-column' });
    try {
      await draw(page, live({ items }), true);
      assert.ok(row(page), 'the line is under the turn while it runs'); assert.equal(page.container.querySelector('.rssh-turn-summary'), null, 'and there is no summary yet');
      // The Agent fails the Session without a stop for the turn: the line keeps its height and says nothing.
      await draw(page, live({ items, running: false }), false);
      assert.ok(row(page).hasAttribute('data-holding'), 'the row holds its slot'); assert.equal(row(page).getAttribute('aria-hidden'), 'true');
      assert.equal(announced(page), null, 'nothing is announced for it'); assert.equal(row(page).querySelector('time'), null);
      assert.equal(page.container.querySelector('.rssh-turn-summary'), null, 'the turn has not closed, so there is no summary yet');
      // The turn is reconciled: the summary takes the slot in this same render, and the line is gone.
      const ended = live({ items, running: false, turns: { [scope]: turn({ status: 'interrupted', stopReason: 'lost' }) } });
      await draw(page, ended, false);
      assert.equal(row(page), null); assert.match(text(page.container.querySelector('.rssh-turn-summary')), /已中断/, 'the turn’s summary has taken the line’s place');
      // The ordinary end: the stop event settles the turn and the line together.
      const stopped = live({ items: [...items, item('assistant', 'a1', { seq: 4, lastSeq: 4, text: 'Done' })], running: false, turns: { [scope]: turn({ status: 'completed', endSeq: 4, endedAt: Date.now() }) } });
      await draw(page, stopped, false);
      assert.equal(row(page), null); assert.match(text(page.container.querySelector('.rssh-turn-summary')), /^已完成，用时 /);
    } finally { await page.unmount(); }
  });

  test('the line’s stylesheet parses as written: the app’s own conditions for the animation, the tail at rest otherwise, and pieces that never break inside', async context => {
    const { readFileSync } = await import('node:fs');
    const style = document.createElement('style'); style.textContent = readFileSync(new URL('../src/client/styles.css', import.meta.url), 'utf8'); document.head.append(style);
    context.after(() => style.remove());
    {
      const rules = [];
      const walk = list => { for (const rule of list) { rules.push(rule); if (rule.cssRules) walk(rule.cssRules); } };
      walk(style.sheet.cssRules);
      const pick = selector => rules.find(rule => rule.selectorText === selector);
      const supports = rules.find(rule => rule.constructor.name === 'CSSSupportsRule' && /rssh-running/.test(rule.cssText));
      assert.equal(supports.conditionText, "(mask-mode: alpha) and (mask-image: url(''))", 'the app’s test for a mask animation');
      const media = supports.cssRules[0];
      assert.equal(media.constructor.name, 'CSSMediaRule'); assert.equal(media.media.mediaText, '(prefers-reduced-motion: no-preference) and (forced-colors: none)', 'not under reduced motion, not under forced colours');
      assert.match(media.cssRules[0].selectorText, /^\.rssh-running-tail:not\(\[data-still\]\) \.rssh-running-whale-animated$/);
      assert.match(media.cssRules[0].style.mask, /url\(["']\.\/assets\/running-whale@2x\.png["']\) center \/ 100% 100% no-repeat/); assert.match(media.cssRules[0].style.cssText, /mask-mode: alpha;/);
      assert.match(media.cssRules[1].selectorText, /^\.rssh-running-tail:not\(\[data-still\]\) \.rssh-running-whale-still$/); assert.equal(media.cssRules[1].style.display, 'none');
      assert.equal(pick('.rssh-transcript-column > .rssh-transcript-item:has(+ .rssh-running-tail)').style.cssText, 'margin-bottom: 0;', 'the row above the line keeps no margin of its own below it');
      const reduced = rules.find(rule => rule.constructor.name === 'CSSMediaRule' && rule.media.mediaText === '(prefers-reduced-motion: reduce)' && /rssh-running/.test(rule.cssText));
      assert.equal(reduced.cssRules[0].style.display, 'none', 'under reduced motion the shimmer is not drawn');
      for (const selector of ['.rssh-running-text-base', '.rssh-running-highlight > .rssh-running-text-base', '.rssh-running-piece', '.rssh-running-icon', '.rssh-running-row', '.rssh-running-tail[data-holding]']) assert.ok(pick(selector), selector + ' is a rule the browser kept');
      assert.equal(pick('.rssh-running-highlight > .rssh-running-text-base').style.width, '100%', 'the shimmer’s copy is as wide as the words, so it breaks where they break');
      assert.equal(pick('.rssh-running-highlight').style.display, 'block', 'a block, as the app’s highlight: only then does its travel against the sweep apply');
      // What the browser computes from them, for a row drawn as the line draws it.
      const page = await mount(RunningTail, { state: live({ items: [command('k1', 2)] }), t });
      try {
        const computed = selector => getComputedStyle(selector === '.rssh-running-tail' ? row(page) : row(page).querySelector(selector));
        assert.equal(computed('.rssh-running-text-base').flexWrap, 'wrap', 'the pieces may flow onto another line');
        for (const piece of row(page).querySelectorAll('.rssh-running-piece')) assert.equal(getComputedStyle(piece).whiteSpace, 'nowrap', 'inside a piece — a number — nothing breaks');
        assert.equal(computed('.rssh-running-icon').flex, '0 0 auto', 'the icon does not shrink');
        assert.equal(computed('.rssh-running-tail').marginTop, '8px'); assert.equal(computed('.rssh-running-row').marginTop, '4px');
        assert.equal(computed('.rssh-running-whale-animated').display, 'none', 'outside the conditions above the animation’s box is not shown');
        assert.equal(computed('.rssh-running-whale-still').display, 'initial', 'and the tail at rest is');
      } finally { await page.unmount(); }
    }
  });

  // ---- A turn the Agent began (lib/acp.js `_openAgentTurn`): its `turn_start` says so in `initiator` ----
  const agentScope = JSON.stringify(['root', 'agent-turn']);
  const agentItem = (type, key, patch = {}) => ({ ...base, turnId: 'agent-turn', type, key, ...patch });
  const agentThought = (key, seq) => agentItem('thought', key, { text: 'Working through it', seq });
  const agentTool = (key, seq, status = 'completed') => agentItem('tool', key, { seq, tool: { kind: 'execute', name: 'Bash', title: 'git status', sessionId: 'root', turnId: 'agent-turn', toolCallId: 'call-' + key, status, locations: [] } });
  const agentReply = (key, seq) => agentItem('assistant', key, { seq, lastSeq: seq, text: 'The changes are listed.' });
  const agentTurn = status => ({ status, startSeq: 5, startedAt: new Date(2026, 11, 10, 22, 11).getTime(), initiator: 'agent',
    ...(status === 'completed' ? { endSeq: 9, endedAt: new Date(2026, 11, 10, 22, 28).getTime() } : {}) });
  const startRow = page => page.container.querySelector('.rssh-agent-turn-start');
  const summaryOf = page => page.container.querySelector('.rssh-turn-summary');
  const endLabel = page => page.container.querySelector('.rssh-native-assistant-stopped');

  test('a turn the Agent began is drawn as a turn while it runs: a row says the Agent began it, at its time; no message of the person is drawn; its steps are one turn’s groups; the running line counts its time', async () => {
    const page = await openTranscript({ items: [agentThought('t1', 5), agentTool('k1', 6, 'in_progress')], turns: { [agentScope]: agentTurn('running') }, running: true });
    try {
      assert.equal(page.kind('user'), null, 'nobody wrote a message for this turn, and none is drawn');
      const row = startRow(page);
      assert.ok(row, 'the turn opens with a row of its own');
      assert.equal(row.tagName, 'DIV'); assert.equal(row.getAttribute('role'), 'note'); assert.equal(row.querySelector('button'), null, 'the row is no control: the Agent reported nothing that could be opened');
      assert.match(text(row), /Agent 自行开始本轮/, 'it says the Agent began the turn');
      assert.equal(row.getAttribute('title'), 'Agent 在没有人发送消息的情况下开始工作；唤醒它的原因没有上报。', 'what else is known of it is said in its tooltip');
      assert.ok(row.querySelector('svg.rssh-agent-turn-icon[aria-hidden="true"]'), 'with the app’s own icon for a request to execute that it cannot name');
      const clock = row.querySelector('time.rssh-agent-turn-time');
      assert.equal(clock.textContent, '22:11', 'and the time the Host stamped on the turn’s start');
      assert.equal(clock.dateTime, new Date(2026, 11, 10, 22, 11).toISOString(), 'as a time the browser can read');
      assert.deepEqual(page.rows().map(row => row.dataset.flowKind), ['process'], 'its steps are grouped as the steps of any turn are: a thought and the call after it are one group');
      assert.equal(row.parentElement, groupsOf(page)[0], 'the row stands first in the turn');
      assert.equal(summaryOf(page), null, 'while it runs there is no summary yet');
      assert.equal(headingOf(groupsOf(page)[0]).getAttribute('aria-expanded'), 'false', 'and its group stays closed until the person opens it');
    } finally { await page.unmount(); }
    const line = await tail(live({ turns: { [agentScope]: { status: 'running', startSeq: 5, startedAt: startedAt(), initiator: 'agent' } }, items: [agentTool('k1', 6, 'in_progress')] }));
    try {
      assert.equal(said(line), '正在运行命令，本轮用时 1 分 2 秒 ···', 'the running line says what the Agent reported and how long this turn has run');
      assert.ok(row(line).querySelector('time[datetime="PT62S"][role="timer"]'), 'timed from the turn’s own start, as for a turn the person began');
    } finally { await line.unmount(); }
  });

  test('when nobody reported how such a turn ended, its one row says so and folds nothing, no row carries the reason word, and its reply says the same', async () => {
    const page = await openTranscript({ items: [agentThought('t1', 5), agentTool('k1', 6), agentReply('a1', 7), agentThought('t2', 8)],
      turns: { [agentScope]: { ...agentTurn('interrupted'), stopReason: 'idle_unreported' } } });
    try {
      const summary = summaryOf(page);
      assert.ok(summary, 'the ended turn has its one row');
      assert.ok(text(summary).startsWith('已结束，Agent 未报告结束原因'), 'which says that the Agent reported no reason — ' + text(summary));
      assert.doesNotMatch(text(summary), /用时|已完成/, 'and claims no completion and no duration');
      assert.equal(summary.tagName, 'DIV', 'the row is no control, as for a turn the person began that did not complete');
      assert.equal(page.container.querySelector('[data-flow-kind="system"]'), null, 'no row is drawn for the reason word itself');
      assert.doesNotMatch(text(page.container), /idle_unreported/);
      assert.deepEqual(groupsOf(page).map(group => group.hidden), [false, false], 'each group of the turn stays in view, as the person left it');
      assert.equal(startRow(page) !== null, true, 'and the row that says the Agent began the turn is still first in it');
      assert.equal(endLabel(page).textContent, '已中断', 'the reply of the turn is marked as interrupted, in one word');
      assert.equal(endLabel(page).getAttribute('title'), '已结束，Agent 未报告结束原因', 'and why the Host recorded it is the badge\u2019s hover text, as the row above says it');
      assert.equal(page.kind('user'), null);
    } finally { await page.unmount(); }
  });

  test('such a turn that the Agent itself reported complete folds under one row like a turn the person began, and one ended by a new message says that was how it ended', async () => {
    let page = await openTranscript({ items: [agentThought('t1', 5), agentTool('k1', 6), agentReply('a1', 7)], turns: { [agentScope]: agentTurn('completed') } });
    try {
      const toggle = page.container.querySelector('button[aria-expanded].rssh-turn-summary');
      assert.ok(toggle, 'a completed turn has one control for the whole turn');
      assert.match(text(toggle), /已完成，用时 17分0秒/, 'with its duration — ' + text(toggle));
      assert.equal(toggle.getAttribute('aria-expanded'), 'false'); assert.equal(partOf(page).hidden, true, 'folded to begin with');
      assert.equal(page.kind('assistant').hasAttribute('hidden'), false, 'the reply stays in view');
      assert.equal(startRow(page).parentElement, groupsOf(page)[0], 'the row that says the Agent began the turn stands above the control, inside the turn');
      assert.equal(startRow(page).compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING, Node.DOCUMENT_POSITION_FOLLOWING);
      await clickOn(toggle); await settle();
      assert.equal(partOf(page).hidden, false, 'and the control unfolds the turn’s steps');
      assert.equal(endLabel(page), null, 'a reply nobody interrupted is not marked as interrupted');
    } finally { await page.unmount(); }
    page = await openTranscript({ items: [agentThought('t1', 5), agentReply('a1', 6), question(), reply('a2', 8, 'Here it is.')],
      turns: { [agentScope]: { ...agentTurn('interrupted'), endSeq: 7, endedAt: new Date(2026, 11, 11, 14, 51).getTime(), stopReason: 'superseded' }, [JSON.stringify(['root', 'turn'])]: { status: 'running', startSeq: 7, startedAt: 1000 } } });
    try {
      assert.ok(text(summaryOf(page)).startsWith('已结束，由新的消息接替'), 'the turn ended because the person sent a message: its row says so — ' + text(summaryOf(page)));
      assert.equal(summaryOf(page).tagName, 'DIV', 'it is no fold control: nobody reported this turn complete');
      assert.equal(endLabel(page).textContent, '已中断', 'and its reply is marked as interrupted, in one word');
      assert.equal(endLabel(page).getAttribute('title'), '已结束，由新的消息接替', 'with why as its hover text');
      assert.deepEqual(page.rows().map(row => row.dataset.flowKind), ['process', 'assistant', 'user', 'assistant'], 'the person’s message follows as the next turn’s opening, a bubble of their own');
      assert.equal(page.container.querySelectorAll('.rssh-agent-turn-start').length, 1, 'and the turn the person began opens with no such row');
    } finally { await page.unmount(); }
  });
  test('read back later: a page that does not reach the turn’s start shows its steps and how it ended but says nothing of how it began; earlier history brings the row and the time; an owner rebuilt on the host has the turn read as ended, never completed', async () => {
    const { replay } = await import('../src/client/events.js');
    const at = new Date(2026, 11, 10, 22, 11).getTime();
    const journal = [
      { type: 'turn_start', sessionId: 'root', turnId: 'agent-turn', initiator: 'agent', submitted: false, seq: 5, ts: at },
      { type: 'thought', sessionId: 'root', turnId: 'agent-turn', text: 'Working through it', seq: 6, ts: at + 1000 },
      { type: 'tool_call', sessionId: 'root', turnId: 'agent-turn', toolCallId: 'call-k1', kind: 'execute', name: 'Bash', title: 'git status', status: 'in_progress', seq: 7, ts: at + 2000 },
      { type: 'text', sessionId: 'root', turnId: 'agent-turn', text: 'The changes are listed.', seq: 8, ts: at + 3000 },
      { type: 'stop', sessionId: 'root', turnId: 'agent-turn', initiator: 'agent', stopReason: 'superseded', submitted: false, busy: false, pendingTurns: 0, seq: 9, ts: at + 600000 },
    ];
    const open = async state => {
      const page = await openTranscript({ items: state.items, turns: state.turns, running: state.running });
      return { ...page, raw: () => text(page.container) };
    };
    // Reopened while the turn ran, with only the newest page: it holds the turn's steps, and not its start.
    let state = replay(journal.slice(1, 4), { busy: true });
    let page = await open(state);
    try {
      assert.equal(state.running, true, 'the Session is running');
      assert.equal(Object.keys(state.turns).length, 0, 'the page does not hold the turn’s start, so it knows no turn record');
      assert.equal(startRow(page), null, 'nothing is said about how the turn began: its start is not loaded, and nothing is guessed');
      assert.equal(groupsOf(page).length, 1, 'its steps are still the steps of one turn');
      assert.equal(groupsOf(page)[0].hidden, false, 'and they are in view');
      assert.equal(summaryOf(page), null, 'no row speaks for the whole turn without its record');
    } finally { await page.unmount(); }
    // The turn has ended and the newest page holds its end but still not its start.
    state = replay(journal.slice(1), { busy: false });
    page = await open(state);
    try {
      assert.equal(state.running, false);
      assert.equal(startRow(page), null, 'still nothing about how it began');
      assert.ok(text(summaryOf(page)).startsWith('已结束，由新的消息接替'), 'but how it ended is known from its end record, and said — ' + text(summaryOf(page)));
      assert.doesNotMatch(text(summaryOf(page)), /用时/, 'with no duration: the start is not loaded, and no earlier time stands in for it');
      assert.equal(endLabel(page).textContent, '已中断', 'and its reply is marked as interrupted, in one word');
      assert.equal(endLabel(page).getAttribute('title'), '已结束，由新的消息接替', 'with why as its hover text');
      assert.equal(page.container.querySelector('[data-flow-kind="system"]'), null, 'no row carries the reason word');
      assert.doesNotMatch(page.raw(), /superseded/);
    } finally { await page.unmount(); }
    // Earlier history is loaded.
    state = replay(journal, { busy: false });
    page = await open(state);
    try {
      assert.equal(state.turns[agentScope].status, 'interrupted'); assert.equal(state.turns[agentScope].stopReason, 'superseded');
      assert.equal(startRow(page).querySelector('time').textContent, '22:11', 'the turn now opens with the row that says the Agent began it, at its time');
      assert.ok(text(summaryOf(page)).startsWith('已结束，由新的消息接替'), 'its one row says how it ended');
      assert.equal(page.kind('user'), null, 'and no message of anyone is drawn for it');
    } finally { await page.unmount(); }
    // The owner was lost with the turn open; one rebuilt on the host reports the Session idle.
    state = replay(journal.slice(0, 4), { busy: false });
    page = await open(state);
    try {
      assert.equal(state.running, false);
      assert.equal(state.turns[agentScope].status, 'interrupted'); assert.equal(state.turns[agentScope].stopReason, 'lost');
      assert.ok(text(summaryOf(page)).startsWith('已中断'), 'the turn is read as interrupted, and never as completed — ' + text(summaryOf(page)));
      assert.doesNotMatch(text(summaryOf(page)), /用时/, 'with no duration');
      assert.equal(startRow(page).querySelector('time').textContent, '22:11', 'and how it began is still what the journal says');
    } finally { await page.unmount(); }
  });
}
