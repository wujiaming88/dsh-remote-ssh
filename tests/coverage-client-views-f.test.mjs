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
      assert.equal(el.children.length, 2, 'the announcement and the row: one line, no foot under a border');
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
}
