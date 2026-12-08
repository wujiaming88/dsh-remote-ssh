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

if (!installed || !uiDeps) {
  test('the conversation\'s transcript is drawn into a real DOM and used as a person uses it', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs DSH_NODE_EXECUTABLE (the DSH\'s Electron) and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 300000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  const requireDeps = createRequire(join(uiDeps, 'package.json'));
  const { JSDOM } = requireDeps('jsdom');
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/' });
  // What a React root and the plugin's controls read from the page.
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDialogElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'WheelEvent', 'CustomEvent', 'MutationObserver', 'getComputedStyle']) {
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
  const { createRoot } = await import('react-dom/client');
  const { act } = await import('react-dom/test-utils');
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
  const flushFrames = async () => { await act(async () => { for (const callback of frames.splice(0)) callback(); }); };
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
  const { initialState } = await import('../src/client/events.js');
  const scope = JSON.stringify(['root', 'turn']);
  const base = { sessionId: 'root', turnId: 'turn', generation: 'g' };
  const item = (type, key, patch = {}) => ({ ...base, type, key, ...patch });
  const thought = (key, seq, patch = {}) => item('thought', key, { text: 'Thinking about ' + key, seq, ...patch });
  const tool = (key, seq, patch = {}) => item('tool', key, { seq, tool: { kind: 'read', name: 'Read', title: 'src/index.js', sessionId: 'root', turnId: 'turn', toolCallId: 'call-' + key, status: 'completed', locations: [{ path: 'src/index.js' }], ...patch } });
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

  test('the running tail says what the Agent is doing — an activity, a wait for the reader, a reply being written, a thought — and how long the turn has run', async () => {
    const startedAt = Date.now() - 62000;
    const state = (patch = {}) => ({ ...initialState(), connected: true, running: true, binding: { sessionId: 'root', startedAt, status: 'ready', transportState: 'connected' }, turns: { [scope]: { status: 'running', startSeq: 1, startedAt } }, items: [], permissions: [], elicitations: [], ...patch });
    const active = tool('k1', 2, { kind: 'commands', name: 'Bash', title: 'npm test', toolCallId: 'c', status: 'in_progress', locations: [] });
    const tail = async patch => { const page = await mount(RunningTail, { state: state(patch), t }); try { return { ...page, el: page.container.firstElementChild }; } catch (error) { await page.unmount(); throw error; } };
    let page = await tail({ items: [active] });
    try {
      assert.equal(page.el.getAttribute('role'), 'group'); assert.equal(page.el.getAttribute('aria-label'), '运行状态'); assert.equal(page.el.getAttribute('data-phase'), 'running');
      // The process group above already names the tool, so the tail only says that the turn runs, and for how long.
      assert.equal(page.el.querySelector('.rssh-running-activity'), null, 'a tool\'s own title is not repeated here');
      assert.match(text(page.el), /本轮进行中/, 'the turn is said to be in progress'); assert.match(text(page.el), /本轮用时 1 分 2 秒/, 'and for how long, in minutes and seconds');
      assert.ok(page.el.querySelector('time[datetime="PT62S"]'), 'as a time the browser can read'); assert.ok(page.el.querySelector('.rssh-running-dots'), 'shown as moving');
      assert.equal(page.el.querySelector('.rssh-running-footer').getAttribute('aria-live'), 'off', 'the ticking clock is not announced over and over');
    } finally { await page.unmount(); }
    page = await tail({ items: [active, tool('k2', 3, { kind: 'commands', name: 'Bash', title: 'npm run build', toolCallId: 'c2', status: 'in_progress', locations: [] })] });
    try { assert.match(text(page.el), /2 项进行中/, 'two tools running at once are counted'); } finally { await page.unmount(); }
    page = await tail({ items: [item('assistant', 'a1', { seq: 1, text: 'Part' })] });
    try {
      assert.match(text(page.el.querySelector('.rssh-running-activity-text')), /正在生成回复/, 'a reply being written is said');
      assert.equal(page.el.querySelector('.rssh-running-activity').getAttribute('aria-live'), 'polite', 'and announced once');
      assert.match(text(page.el), /本轮用时/, 'with the clock beside it');
    } finally { await page.unmount(); }
    page = await tail({ items: [thought('t1', 1)] });
    try { assert.equal(page.el.querySelector('.rssh-running-activity'), null, 'a thought in progress is not repeated: its group says it'); assert.ok(page.el.querySelector('.rssh-running-dots')); } finally { await page.unmount(); }
    page = await tail({ items: [active], permissions: [{ requestId: 'p1', toolCallId: 'c' }] });
    try {
      assert.equal(page.el.getAttribute('data-phase'), 'waiting');
      assert.match(text(page.el.querySelector('.rssh-running-activity-text')), /等待权限确认/, 'a wait for the reader is said');
      assert.match(text(page.el.querySelector('.rssh-running-caption')), /等待你的操作/, 'and the turn is said to wait, not to run');
    } finally { await page.unmount(); }
    page = await tail({ elicitations: [{ requestId: 'q1' }] });
    try { assert.match(text(page.el), /等待你的回答/, 'and a question is'); } finally { await page.unmount(); }
    page = await tail({ turns: {} });
    try {
      assert.equal(page.el.getAttribute('data-phase'), 'pending', 'nothing has begun');
      assert.match(text(page.el), /等待 Agent 进展/, 'a turn not yet begun is said to be waited for'); assert.equal(page.el.querySelector('.rssh-running-footer'), null, 'with no clock: nothing has started');
      assert.equal(page.el.querySelector('time'), null, 'and no time is invented');
    } finally { await page.unmount(); }
    for (const patch of [{ connecting: true }, { connected: false, everConnected: true }]) {
      page = await tail(patch);
      try { assert.equal(page.el, null, 'while the connection is being made, nothing is shown here: the status bar says it'); } finally { await page.unmount(); }
    }
  });
}
