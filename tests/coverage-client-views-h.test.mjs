import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('coverage-client-views-h.test.mjs');

import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// The conversation pane of a remote Session (src/client/chat.js), drawn into a real DOM and used as a person uses it:
// typed into, sent from, steered through, its commands and files picked, its queue edited, its permission requests and
// questions answered. The pane is given what the app gives it — the real pool of Session clients (src/client/session-pool.js),
// each a real SessionClient — and nothing of the pane's own is replaced. What stands in for something is the Host: the
// page's own `api()` and `stream()` are used unchanged, and only the network is replaced, by a `fetch` that records every
// request and answers each from a table the test writes, including the event stream of a subscription. What is looked at
// is what is drawn and what was sent to the Host.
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
  test('the conversation pane of a remote Session is drawn into a real DOM and used as a person uses it', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs DSH_NODE_EXECUTABLE (the DSH\'s Electron) and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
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
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDialogElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'WheelEvent', 'CustomEvent', 'MutationObserver', 'getComputedStyle', 'Range', 'DOMRect', 'File', 'DataTransfer', 'DragEvent', 'FocusEvent', 'Blob', 'DOMParser']) {
    if (dom.window[key] !== undefined) Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // The menus open with the browser's own popover and the dialogs as its modal dialogs; this DOM has neither, and a
  // menu's items are in the document whether or not it is shown, so the calls are made to do nothing.
  for (const name of ['showPopover', 'hidePopover', 'togglePopover']) dom.window.HTMLElement.prototype[name] = function () {};
  for (const name of ['showModal', 'close']) dom.window.HTMLDialogElement.prototype.showModal = dom.window.HTMLDialogElement.prototype.close = function () {};
  // This DOM knows no `:popover-open`, which a menu asks about when it is closed; a menu closed by a test is not open.
  dom.window.Element.prototype.matches = new Proxy(dom.window.Element.prototype.matches, { apply(target, self, args) { return args[0] === ':popover-open' ? false : Reflect.apply(target, self, args); } });
  // The plugin reads `isTrusted` to tell a person's gesture from a script's, and this DOM marks every event a test
  // dispatches as untrusted, in a way it does not let be changed. A browser's own events are trusted; the events a
  // test dispatches stand for a person's, so each is marked trusted as it passes the window on its way down.
  const implOf = event => { for (const symbol of Object.getOwnPropertySymbols(event)) { const value = event[symbol]; if (value && typeof value === 'object' && 'isTrusted' in value) return value; } return null; };
  for (const type of ['wheel', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'touchstart', 'touchmove', 'touchend', 'touchcancel', 'click', 'keydown', 'scroll', 'input', 'change', 'submit', 'mousedown', 'mousemove', 'paste', 'drop', 'dragover']) {
    dom.window.addEventListener(type, event => { const impl = implOf(event); if (impl) impl.isTrusted = true; }, true);
  }
  dom.window.HTMLElement.prototype.focus = function () { if (this.disabled) return; Object.defineProperty(this, 'isConnected', { configurable: true, get: () => true }); dom.window.document._focused = this; };
  dom.window.document.hasFocus = () => true;

  // ---- The page's layout, as this DOM does not compute it ----
  // How far an element is scrolled and how big it is. A test sets them on an element; everything else reads 0.
  const layout = new WeakMap();
  for (const name of ['scrollTop', 'scrollHeight', 'clientHeight', 'clientWidth', 'clientLeft']) Object.defineProperty(dom.window.HTMLElement.prototype, name, { configurable: true,
    get() { return layout.get(this)?.[name] ?? 0; },
    set(value) { const entry = layout.get(this) || {}; entry[name] = value; layout.set(this, entry); } });
  // Where a drawn element is on the page, for code that asks.
  const boxes = new WeakMap();
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () { return boxes.get(this) || { top: 0, bottom: 0, left: 0, right: 100, width: 100, height: 0, x: 0, y: 0 }; };
  const rangeBoxes = new WeakMap();
  // Where selected text is, which a browser lays out and this DOM does not.
  dom.window.Range.prototype.getBoundingClientRect = function () { return rangeBoxes.get(this) || { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0 }; };
  const placeRange = (range, left, top, width, height) => rangeBoxes.set(range, { top, bottom: top + height, left, right: left + width, width, height, x: left, y: top });
  // Frames of the page's animation: a frame asked for is run when the test flushes them.
  const frames = [];
  globalThis.requestAnimationFrame = callback => { frames.push(callback); return frames.length; };
  globalThis.cancelAnimationFrame = callback => { const index = frames.indexOf(callback); if (index >= 0) frames.splice(index, 1); };
  // A resize of an element is told by the browser; here, by the test, through the observers it made.
  const resizeObservers = [];
  globalThis.ResizeObserver = class { constructor(callback) { this.callback = callback; this.targets = new Set(); this.stopped = false; resizeObservers.push(this); }
    observe(target) { this.targets.add(target); } unobserve(target) { this.targets.delete(target); } disconnect() { this.stopped = true; this.targets.clear(); } };

  // ---- The Host ----
  // Every request the page makes is kept, and answered from `answers` (its method → an answer, a function that gives one,
  // or one that gives a stream). A stream is a channel the test writes events to, as the Host writes them to a subscription.
  const requests = [];
  let answers = {};
  const encoder = new TextEncoder();
  function channel() {
    let open = true, controller;
    const body = new ReadableStream({ start(value) { controller = value; } });
    return { body,
      send(event) { if (open) controller.enqueue(encoder.encode(JSON.stringify(event) + '\n')); return this; },
      end() { if (open) { open = false; try { controller.close(); } catch {} } },
      abort() { if (open) { open = false; try { controller.error(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })); } catch {} } } };
  }
  globalThis.fetch = async (url, init = {}) => {
    const method = String(url).split('/').pop(), args = init.body ? JSON.parse(init.body) : {};
    requests.push({ method, args, signal: init.signal });
    const answer = answers[method]; const value = typeof answer === 'function' ? await answer(args, init.signal) : answer;
    if (value instanceof Error) throw value;
    if (value && value.body instanceof ReadableStream) {
      init.signal?.addEventListener('abort', () => value.abort(), { once: true });
      return { ok: true, status: 200, headers: { get: name => /content-type/i.test(name) ? 'application/x-ndjson; charset=utf-8' : null }, body: value.body };
    }
    const { status = 200 } = value && typeof value === 'object' && 'response' in value ? value.response : {};
    return { ok: status >= 200 && status < 300, status, headers: { get: () => 'application/json' }, json: async () => value && typeof value === 'object' && 'response' in value ? value.answer : value };
  };
  const answer = (method, value) => { answers[method] = value; };
  // A refusal, as the Host sends one (its `failure`): the code and the message under `error`, with whatever else it carries.
  const refusal = (code, message, more = {}) => ({ ok: false, error: { code, message, ...more } });
  const asked = method => requests.filter(request => request.method === method).map(request => request.args);
  beforeEach(() => { requests.length = 0; answers = {}; window.localStorage.clear(); });

  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  // `act` comes from React itself (DSH 0.3.0 runs React 19, under which react-dom/test-utils is deprecated; React 18.3 exports it too).
  const { act } = await import('react');
  const { ui, NativeIcon, locale } = await import('../src/client/shared.js');
  const { messages: workspaceMessages } = await import('../src/client/workspaces.js');
  const { messages: setupMessages } = await import('../src/client/session-setup.js');
  const { messages: flowMessages } = await import('../src/client/transcript.js');
  const { messages: statusMessages } = await import('../src/client/status.js');
  const { messages: connectionMessages } = await import('../src/client/connection-status.js');
  const { messages: usageMessages } = await import('../src/client/usage.js');
  const { default: baseMessages } = await import('../src/client/zh.js');
  // The words as the app shows them in Chinese, from the shipped tables, in the order the app merges them.
  const table = { ...baseMessages, ...workspaceMessages.zh, ...setupMessages.zh, ...usageMessages.zh, ...flowMessages.zh, ...statusMessages.zh, ...connectionMessages.zh };
  locale.t = (key, params = {}) => (table[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
  const t = locale.t;

  // ---- Using the page ----
  // A page holding one part: its own root in its own element of the body, taken away when the test unmounts it.
  const mounted = [], disposers = [];
  // Nothing a test drew outlives it: a page still up when a test ends — because an assertion ended the test first —
  // is taken down afterwards, with whatever it made.
  afterEach(async () => { for (const page of mounted.splice(0).reverse()) await page.unmount().catch(() => {}); for (const dispose of disposers.splice(0)) dispose(); });
  async function mount(element, props) {
    const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
    const draw = (component, nextProps) => React.isValidElement(component) ? component : React.createElement(component, nextProps);
    await act(async () => { root.render(draw(element, props)); });
    const page = { container, root,
      rerender: async (next, nextProps) => { await act(async () => { root.render(draw(next, nextProps)); }); },
      unmount: async () => { const at = mounted.indexOf(page); if (at >= 0) mounted.splice(at, 1); await act(async () => { root.unmount(); }); container.remove(); } };
    mounted.push(page); return page;
  }
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  // An answer the Host has not given yet; a test gives it when the moment comes.
  const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
  // Lets the page's own work run — a request answered, an event received — as a browser would between a person's actions.
  const settle = (ms = 15) => act(async () => { await sleep(ms); });
  async function use(element, event) { await act(async () => { element.dispatchEvent(event); }); }
  const clickOn = element => use(element, new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  const keyOn = (element, key, more = {}) => use(element, new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }));
  async function typeInto(field, value) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(field, value);
      field.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
  }
  const flushFrames = async () => { await act(async () => { for (const callback of frames.splice(0)) callback(); }); };
  const text = node => (node?.textContent || '');
  const all = (scope, selector) => [...scope.querySelectorAll(selector)];
  const one = (scope, selector) => scope.querySelector(selector);
  const buttonNamed = (scope, label) => all(scope, 'button').find(button => button.textContent.trim() === label);
  const buttonLabelled = (scope, label) => all(scope, 'button').find(button => button.getAttribute('aria-label') === label);

  // ---- A conversation ----
  const { ChatPane } = await import('../src/client/chat.js');
  const { SessionClientPool } = await import('../src/client/session-pool.js');
  // The Session as the app's router hands it to the pane: a remote Session of a workspace, with or without a binding the Host already has.
  const session = (patch = {}) => ({ sessionId: 'dsh-1', remote: true, workspace: { id: 'w1', remotePath: '/work/app', shellWorkspaceId: 'ws-1' },
    backend: { type: 'claude', permission: 'acceptEdits' }, binding: null, canonicalRemotePath: '/work/app', ...patch });
  // What the Host answers about the Agent's Session: its id, whether it is busy, and everything it has reported.
  const agent = (patch = {}) => ({ id: 'acp-1', sessionId: 'native-acp', agent: 'claude', status: 'ready', busy: false, transportState: 'connected',
    cursor: { generation: 'g1', seq: 0 }, pendingPermissions: [], pendingElicitations: [], queuedMessages: [], config: {}, capabilities: {}, commands: [], ...patch });
  const event = (seq, patch) => ({ generation: 'g1', seq, sessionId: 'native-acp', turnId: 't1', ...patch });
  // The Host for one conversation: a healthy one unless a test answers otherwise. The subscription and a prompt's
  // stream are channels a test writes events to.
  function host(snapshot = agent()) {
    const streams = { attach: null, prompts: [] }, mark = requests.length;
    const set = entries => { for (const [method, value] of Object.entries(entries)) answer(method, value); };
    answers.acpStart = { ok: true, session: snapshot };
    answers.acpResume = { ok: true, session: snapshot };
    answers.acpEvents = { ok: true, events: [], cursor: snapshot.cursor, oldestSeq: 0, hasEarlier: false, session: snapshot };
    answers.acpAttach = () => { const stream = channel(); streams.attach = stream; return stream; };
    answers.acpPrompt = () => { const stream = channel(); streams.prompts.push(stream); return stream; };
    answers.acpState = { ok: true, session: snapshot };
    // What this conversation has asked of the Host since it opened.
    return { streams, answer: (method, value) => answer(method, value), set, asked, requests, mark,
      sent: method => requests.slice(mark).filter(request => request.method === method).map(request => request.args),
      live: (...events) => { for (const item of events) streams.attach?.send(item); return settle(); } };
  }
  // Opens a conversation and waits until the Host has answered and its subscription is up, as a person sees it after the pane has loaded.
  async function open(t, { backend = session(), snapshot = agent(), props = {}, answered = {}, pool: shared } = {}) {
    const the = host(snapshot);
    Object.assign(answers, answered);
    const pool = shared || new SessionClientPool();
    if (!shared) disposers.push(() => pool.dispose());
    const opened = [], sideChat = [], slots = [], notices = [];
    // The app's shared notice (`ctx.contextMenus.notify`), as the page is given it by the app: what the conversation could not do is said here, briefly.
    const page = await mount(ChatPane, { backend, clients: pool, preferences: { transcriptView: 'standard' }, busyEnter: 'queue',
      renderFactorySlot: (...args) => { slots.push(args); return null; }, openRemoteFile: path => { opened.push(path); },
      inputActions: { insertQuote() {} }, askInSideChat: value => { sideChat.push(value); return true; },
      notify: (text, success, action) => { notices.push({ text, success, action }); }, ...props });
    const view = () => page.container.querySelector('.ra-acp');
    const editor = () => one(page.container, 'textarea.rssh-native-composer-input');
    const pane = () => page.container.querySelector('section.ra-acp-view');
    return { ...page, backend, the, pool, opened, sideChat, slots, notices, view, editor, pane,
      // What the notice was asked to say, in order.
      said: () => notices.map(notice => notice.text),
      status: () => page.container.querySelector('.rssh-status'),
      notice: () => one(page.container, '.rssh-native-composer-noticeError'),
      alerts: () => all(page.container, '[role="alert"]').map(text).filter(Boolean) };
  }
  // Opens a conversation and waits until its subscription is up: the moment after the pane has loaded, when a person can write.
  // Connected is the subscription's first frame, and not the absence of a notice: over a link the Host already holds
  // the first connection of a page is silent for a moment before that frame arrives (stream-view-model.js).
  const connected = page => page.pool.peek(page.backend)?.state.connected === true;
  async function untilConnected(page) {
    await settle();
    for (let round = 0; round < 20 && !connected(page); round++) await beat(page);
    assert.ok(connected(page), 'the subscription is up');
  }
  async function up(t, options) {
    const page = await open(t, options); await untilConnected(page);
    assert.ok(one(page.container, '.rssh-connection-bar') === null, 'and nothing is said about the connection');
    return page;
  }

  const beat = page => page.the.live({ type: 'heartbeat' });
  const promptOf = (page, index = 0) => page.the.streams.prompts[index];
  const wire = args => ({ id: args.id, dshSessionId: args.dshSessionId, text: args.text, attachments: args.attachments });
  // A turn that the Agent runs to the end, as the Host streams it for a prompt.
  const answeredTurn = (stream, requestId, text, reply, from = 1) => {
    let seq = from - 1;
    const next = patch => event(++seq, patch);
    stream.send(next({ type: 'request_ack', requestId }));
    stream.send(next({ type: 'user_message', requestId, text }));
    stream.send(next({ type: 'turn_start' }));
    stream.send(next({ type: 'text', messageId: 'm1', text: reply }));
    stream.send(next({ type: 'stop', stopReason: 'end_turn', busy: false }));
    stream.end();
    return settle();
  };

  test('a Session without an Agent is started: what is shown while the Host starts it, and what is drawn once it has answered', async t => {
    const starting = deferred();
    const page = await open(t, { answered: { acpStart: () => starting.promise } });
    try {
      assert.match(text(page.status()), /正在启动远端 Agent/, 'a Session without an Agent yet is started, and that is what is shown meanwhile');
      assert.match(text(page.status()), /Claude Code · \/work\/app/, 'with which Agent, and where');
      assert.ok(page.view() === null, 'nothing of the conversation is drawn before the Host has answered');
      assert.deepEqual(page.the.sent('acpStart'), [{ dshSessionId: 'dsh-1' }], 'the Host is asked to start the Agent of this Session');
      starting.resolve({ ok: true, session: agent() }); await settle();
      assert.deepEqual(page.the.sent('acpEvents'), [{ id: 'acp-1', limit: 2000, turnWindow: { minTurns: 3 }, tail: true }], 'once it has, the newest page of its history is asked for');
      // The Host has answered; the subscription's first frame has not arrived. The link to the owner is up, so this wait
      // is silent inside its grace window (a later test waits the window out); the composer still says why nothing is sent.
      assert.ok(page.view(), 'the conversation is drawn as soon as the Host has answered');
      assert.ok(one(page.view(), '.rssh-connection-bar') === null, 'nothing is said about the connection inside the grace window');
      assert.equal(one(page.container, '[data-composer-placeholder]').textContent, '发消息，/ 调用指令，@ 文件或对话', 'the composer keeps its own sentence since 3.0.0-rc.151 (inventory 3.7), not the connection\u2019s: ' + 'a connection that has never been up has nothing to restore: the composer promises only that sending comes once connected');
      await typeInto(page.editor(), 'hello'); await keyOn(page.editor(), 'Enter'); await settle();
      assert.equal(page.the.sent('acpPrompt').length, 0, 'nothing is sent before the subscription is up');
      assert.equal(page.editor().value, 'hello', 'and what was written is kept');
      assert.equal(buttonLabelled(page.view(), '发送').disabled, true);
      await untilConnected(page);
      assert.deepEqual(page.the.sent('acpAttach').map(args => [args.id, args.cursor]), [['acp-1', { generation: 'g1', seq: 0 }]], 'the events are subscribed to from where the history ended');
      assert.ok(one(page.view(), '.rssh-connection-bar') === null, 'and the bar is gone once the subscription is up');
      assert.equal(page.pane().getAttribute('aria-label'), '远端 Agent');
      assert.ok(page.status() === null, 'and so is the starting notice');
      assert.equal(page.editor().getAttribute('aria-label'), '发消息，/ 调用指令，@ 文件或对话');
      assert.ok(one(page.container, '[data-composer-placeholder]') === null, 'with text written, no placeholder is shown over it');
      assert.equal(buttonLabelled(page.view(), '发送').disabled, false, 'the message can be sent now');
    } finally { await page.unmount(); }
  });

  test('a Session whose Agent the Host already holds is resumed, not started, and what it said before is drawn from the journal before the owner has answered', async t => {
    const resuming = deferred();
    const earlier = [event(1, { type: 'user_message', requestId: 'r0', text: 'Earlier question' }), event(2, { type: 'text', messageId: 'm0', text: 'Earlier answer' }), event(3, { type: 'stop', stopReason: 'end_turn', busy: false })];
    const page = await open(t, { backend: session({ binding: agent() }),
      answered: { acpResume: () => resuming.promise, acpEvents: { ok: true, events: earlier, cursor: { generation: 'g1', seq: 3 }, oldestSeq: 1, hasEarlier: false, session: agent({ cursor: { generation: 'g1', seq: 3 } }) } } });
    try {
      await settle();
      assert.ok(page.view(), 'the conversation is drawn at once: the Host has already said which Agent it holds');
      assert.equal(page.the.sent('acpStart').length, 0, 'nothing is started');
      assert.deepEqual(page.the.sent('acpResume'), [{ id: 'acp-1', dshSessionId: 'dsh-1' }], 'the existing Agent is resumed');
      assert.equal(page.the.sent('acpEvents')[0].tail, true, 'and its history is read alongside, not after it');
      assert.match(text(page.view()), /Earlier question/, 'what was asked before is already on screen');
      assert.match(text(page.view()), /Earlier answer/, 'and so is what was answered');
      // The Host already holds the link to this owner, so asking for it is a local round trip: inside the grace window nothing is said (the test after this one waits the window out).
      assert.equal(one(page.view(), '.rssh-connection-bar'), null, 'while the owner is being asked for over a link the Host already holds, nothing is said inside the grace window');
      assert.equal(one(page.container, '[data-composer-placeholder]').textContent, '发消息，/ 调用指令，@ 文件或对话', 'the composer keeps its own sentence since 3.0.0-rc.151 (inventory 3.7), not the connection\u2019s: ' + 'and the composer promises sending once connected — there is nothing of this connection to restore yet');
      assert.equal(buttonLabelled(page.view(), '发送').disabled, true, 'and nothing can be sent before the subscription is up');
      resuming.resolve({ ok: true, session: agent({ cursor: { generation: 'g1', seq: 3 } }) }); await untilConnected(page);
      assert.ok(one(page.view(), '.rssh-connection-bar') === null, 'once the subscription is up, no notice remains');
      assert.equal(one(page.container, '[data-composer-placeholder]').textContent, '发消息，/ 调用指令，@ 文件或对话');
      assert.equal(page.the.sent('acpStart').length, 0, 'and nothing was started at any point');
    } finally { await page.unmount(); }
    // An owner whose execution was detached is being taken over again: that is what the bar says meanwhile.
    const detached = agent({ status: 'detached', transportState: 'detached' });
    const again = await open(t, { backend: session({ binding: detached }), snapshot: detached, answered: { acpResume: () => new Promise(() => {}) } });
    try {
      await settle();
      assert.match(text(one(again.view(), '.rssh-connection-bar')), /正在恢复远端会话/, 'taking over a detached execution is said as restoring the session');
      assert.equal(one(again.container, '[data-composer-placeholder]').textContent, '发消息，/ 调用指令，@ 文件或对话', 'the composer keeps its own sentence since 3.0.0-rc.151 (inventory 3.7), not the connection\u2019s: ' + 'and the composer, which has a connection to restore, says when it can send again');
      assert.equal(again.the.sent('acpResume').length, 1);
    } finally { await again.unmount(); }
  });

  test('a resumed sleeping conversation stops saying waking before its history page arrives', async t => {
    const resume = deferred(), history = deferred();
    const asleep = agent({ status: 'detached', transportState: 'detached', remoteExecution: { id: 'owner', sleeping: true } });
    const page = await open(t, { backend: session({ binding: asleep }), snapshot: asleep,
      answered: { acpResume: () => resume.promise, acpEvents: () => history.promise } });
    try {
      await settle();
      assert.match(text(page.view()), /正在唤醒远端/);
      assert.equal(one(page.view(), '.rssh-running-tail'), null);
      resume.resolve({ ok: true, session: agent() }); await settle();
      assert.doesNotMatch(text(page.view()), /正在唤醒远端/, 'an authoritative awake answer ends the wake notice');
      assert.equal(page.the.sent('acpAttach').length, 0, 'do not subscribe from an unestablished history cursor');
      history.resolve({ ok: true, events: [], cursor: { generation: 'g1', seq: 0 }, hasEarlier: false });
      await untilConnected(page);
    } finally { await page.unmount(); }
  });

  test('the first connection of a page is silent inside the grace window, whether the Host already holds the link or has to attach it again, and is named once the window has lapsed', async t => {
    const resuming = deferred();
    const page = await open(t, { backend: session({ binding: agent() }), answered: { acpResume: () => resuming.promise } });
    try {
      await settle(200);
      assert.equal(one(page.view(), '.rssh-connection-bar'), null, '200ms in: no notice, no spinner');
      assert.equal(one(page.view(), '.rssh-connection-icon-spin'), null);
      assert.equal(one(page.container, '[data-composer-placeholder]').textContent, '发消息，/ 调用指令，@ 文件或对话', 'the composer keeps its own sentence since 3.0.0-rc.151 (inventory 3.7), not the connection\u2019s: ' + 'the composer says why nothing can be sent');
      assert.equal(buttonLabelled(page.view(), '发送').disabled, true, 'and stays locked: no part has reported a subscription');
      assert.equal(page.the.sent('acpResume').length, 1);
      // The window is 1.5 s; past it the same wait is owed its name.
      await settle(1400);
      assert.match(text(one(page.view(), '.rssh-connection-bar')), /正在连接/, 'once the window has lapsed the wait is named');
      assert.equal(one(page.view(), '.rssh-connection-bar').getAttribute('data-kind'), 'reconnecting');
      assert.equal(buttonLabelled(page.view(), '发送').disabled, true);
      // The owner has answered; the subscription's first frame has not arrived. The wait keeps its other name, and the composer stays locked.
      resuming.resolve({ ok: true, session: agent() }); await settle();
      assert.match(text(one(page.view(), '.rssh-connection-bar')), /正在同步最新消息/, 'waiting for the first frame is named as such');
      assert.equal(buttonLabelled(page.view(), '发送').disabled, true, 'and still nothing can be sent');
      await untilConnected(page);
      assert.ok(one(page.view(), '.rssh-connection-bar') === null, 'the first frame of the subscription ends it');
      assert.equal(one(page.container, '[data-composer-placeholder]').textContent, '发消息，/ 调用指令，@ 文件或对话');
      await typeInto(page.editor(), 'hello');
      assert.equal(buttonLabelled(page.view(), '发送').disabled, false, 'and the composer is unlocked');
    } finally { await page.unmount(); }
    // A conversation the Host holds no link for — its record as the Host lists it when nothing is attached. Its link
    // is attached again (0.8 s on devbox, 2.4 s on devbox_sg) while the page of history is read beside it, so the
    // page has the conversation to show: the wait is silent inside the same window, and is named once it has lapsed.
    const cold = agent({ status: 'detached', transportState: 'detached', remoteExecution: { id: 'owner', protocol: 'dsh-acp-broker/1', epoch: 'epoch-1', taskStatus: 'ready' } });
    const again = await open(t, { backend: session({ sessionId: 'dsh-2', binding: cold }), snapshot: cold, answered: { acpResume: () => new Promise(() => {}) } });
    try {
      await settle();
      assert.equal(one(again.view(), '.rssh-connection-bar'), null, 'inside the window a link that is being attached again is not named');
      assert.equal(buttonLabelled(again.view(), '发送').disabled, true, 'and nothing can be sent before the subscription is up');
      await settle(1500);
      assert.match(text(one(again.view(), '.rssh-connection-bar')), /正在连接/, 'once the window has lapsed the wait is named, as it is on devbox_sg');
      assert.ok(one(again.view(), '.rssh-connection-icon-spin'), 'with its spinner');
      // The composer keeps its own sentence (inventory 3.7); what cannot be sent is said by the bar above and by Send being disabled.
      assert.equal(one(again.container, '[data-composer-placeholder]').textContent, '发消息，/ 调用指令，@ 文件或对话');
      assert.equal(buttonLabelled(again.view(), '发送').disabled, true);
    } finally { await again.unmount(); }
  });

  test('a conversation taken back from the pool is not drawn as out of date for the draw before its resume, and is named only once its new grace window has lapsed', async t => {
    const pool = new SessionClientPool(); disposers.push(() => pool.dispose());
    const first = await open(t, { pool }); await untilConnected(first); await first.unmount();
    const second = await open(t, { backend: session({ sessionId: 'dsh-2' }), pool }); await untilConnected(second); await second.unmount();
    const third = await open(t, { backend: session({ sessionId: 'dsh-3' }), pool }); await untilConnected(third);
    assert.ok(pool.suspended.has('dsh-1'), 'the first reader was suspended when the third conversation was opened');
    // The page was on other conversations for a minute: measured from the moment this reader's subscription closed,
    // its grace window is long over.
    const rested = pool.suspended.get('dsh-1').client;
    rested.state = { ...rested.state, disconnectedAt: Date.now() - 60000 };
    // Back to the first conversation, whose subscription is slow to open this time. The draw before the resume is
    // replaced before the page can be read, and it is the one that showed the bar in the window: a probe that reads
    // the DOM at the end of each commit is what sees it.
    const commits = [];
    const Probe = () => { React.useLayoutEffect(() => { commits.push(text(one(document, '.rssh-connection-bar'))); }); return null; };
    let again;
    try {
      const the = host(agent());
      again = await mount(() => React.createElement('div', null, React.createElement(Probe), React.createElement(ChatPane, { backend: session({ sessionId: 'dsh-1' }), clients: pool,
        preferences: { transcriptView: 'standard' }, busyEnter: 'queue', renderFactorySlot: () => null, openRemoteFile() {}, inputActions: { insertQuote() {} },
        askInSideChat: () => true, notify() {} })), {});
      await settle();
      assert.deepEqual(commits[0], '', 'the commit before the resume draws no notice: in the window this bar read "正在同步最新消息" for about 0.13 s on every return');
      assert.equal(buttonLabelled(again.container, '发送').disabled, true, 'and nothing can be sent before the subscription is up');
      await settle(1500);
      assert.match(text(one(again.container, '.rssh-connection-bar')), /正在同步最新消息/, 'once the window that started at the return has lapsed, the wait is named');
      const backend = session({ sessionId: 'dsh-1' });
      const live = { ...again, the, pool, backend, container: again.container };
      await untilConnected(live);
      assert.equal(one(again.container, '.rssh-connection-bar'), null);
    } finally { await again?.unmount(); await third.unmount(); }
  });

  test('when the remote runtime is not ready the way to prepare it is offered with the plan the Host gives; a refusal is said on the same screen, and is replaced by the next attempt', async t => {
    const notReady = refusal('remote_prepare_required', 'Node.js 22+ is required on the remote host', { needsPrepare: true });
    const plan = { description: 'Install the pinned runtime into a private directory', runtimeDir: '~/.cache/dsh-remote-ssh/runtime', nodeRequirement: '>=22', packages: ['node@22.11.0', '@agentclientprotocol/claude-agent-acp@1.2.3'] };
    let prepare = { ok: true, prepared: false, confirmationRequired: true, preparation: plan };
    const page = await open(t, { answered: { acpStart: notReady, acpPrepareRuntime: () => prepare } });
    try {
      await settle();
      const status = () => page.status(), dialog = () => one(page.container, 'dialog.rssh-prepare-dialog');
      assert.equal(status().dataset.kind, 'error');
      assert.match(text(status()), /远端运行环境尚未就绪/, 'the failure is named for what went wrong');
      // The Host's code is not printed on the page since 3.0.0-rc.151 (inventory 8.2); it stays with the title as the title's own `title`.
      assert.equal(one(status(), '.rssh-status-title').title, 'remote_prepare_required', 'with the Host\'s code, kept with the title');
      assert.doesNotMatch(text(status()), /remote_prepare_required/, 'and not printed under it');
      assert.match(text(status()), /Node\.js 22\+ is required on the remote host/, 'in the Host\'s words');
      assert.match(text(status()), /需要安装固定版本依赖后才能启动。/, 'and what has to happen first');
      assert.ok(buttonNamed(status(), '准备运行环境') && buttonNamed(status(), '重试'), 'both ways forward are offered');
      assert.deepEqual(page.the.sent('acpPrepareRuntime'), [], 'and nothing is installed before it is asked for');
      // The plan, as the Host gives it; closing it installs nothing.
      await clickOn(buttonNamed(status(), '准备运行环境')); await settle();
      assert.deepEqual(page.the.sent('acpPrepareRuntime'), [{ sessionId: 'dsh-1', confirm: false }], 'the Host is asked what it would install');
      assert.match(text(dialog()), /准备运行环境/, 'the plan is shown');
      assert.match(text(dialog()), /Install the pinned runtime into a private directory/);
      assert.match(text(dialog()), /~\/\.cache\/dsh-remote-ssh\/runtime/, 'where it goes');
      assert.match(text(dialog()), />=22/, 'and what it needs');
      assert.match(text(dialog()), /node22\.11\.0/, 'and what: each package with its version apart');
      assert.match(text(dialog()), /不使用 sudo、不修改 shell 配置，Agent 凭据保留在远端。/, 'with the safety promise');
      await clickOn(buttonNamed(dialog(), '取消'));
      assert.ok(dialog() === null, 'closing the plan closes it');
      assert.equal(page.the.sent('acpPrepareRuntime').length, 1, 'and has installed nothing');
      // Before: a Host that refused to give its plan left the screen exactly as it was — the refusal was kept for
      // the composer, which is not on this screen — so the person saw nothing happen.
      prepare = refusal('session_archived', 'Unarchive before preparing the remote runtime');
      await clickOn(buttonNamed(status(), '准备运行环境')); await settle();
      assert.match(text(status()), /Unarchive before preparing the remote runtime/, 'the Host\'s reason is shown where preparing was asked for');
      assert.ok(dialog() === null, 'no plan is shown for a refusal');
      assert.equal(buttonNamed(status(), '准备运行环境').disabled, false, 'and it can be asked for again');
      // A plan is given, and confirming it is refused: the plan gives way to the reason.
      prepare = { ok: true, prepared: false, confirmationRequired: true, preparation: plan };
      await clickOn(buttonNamed(status(), '准备运行环境')); await settle();
      assert.ok(dialog(), 'the plan is shown again');
      const installing = deferred(); prepare = installing.promise;
      await clickOn(buttonNamed(dialog(), '确认安装依赖'));
      assert.deepEqual(page.the.sent('acpPrepareRuntime').at(-1), { sessionId: 'dsh-1', confirm: true }, 'confirming asks the Host to install, and says so');
      assert.ok(buttonNamed(dialog(), '正在重试…'), 'while it is being done, the plan says so');
      assert.equal(buttonNamed(dialog(), '正在重试…').disabled, true, 'and offers nothing else');
      assert.ok(buttonNamed(dialog(), '确认安装依赖') === undefined, 'and not a second way to confirm');
      assert.equal(buttonNamed(dialog(), '取消').disabled, true, 'nor a way to cancel it meanwhile');
      installing.resolve(refusal('runtime_install_failed', 'npm could not reach the registry on the remote host')); await settle();
      assert.ok(dialog() === null, 'before: the plan stayed open over the screen, and the refusal behind it was never seen');
      assert.match(text(status()), /npm could not reach the registry on the remote host/, 'now the refusal is what the screen says');
      assert.match(text(status()), /远端运行环境尚未就绪/, 'under the failure that still stands');
      // Retrying starts over: the refusal of the attempt before is not carried into it.
      page.the.answer('acpStart', notReady);
      await clickOn(buttonNamed(status(), '重试')); await settle();
      assert.equal(page.the.sent('acpStart').length, 2, 'the Agent is asked for again');
      assert.match(text(status()), /Node\.js 22\+ is required on the remote host/, 'and the screen speaks of this attempt, not of the refusal before it');
      assert.doesNotMatch(text(status()), /npm could not reach/, 'which is not a reason that stands any more');
      // Preparing once more, and this time the Host installs: the plan closes and the Agent is started, without another click.
      prepare = { ok: true, prepared: false, confirmationRequired: true, preparation: plan };
      await clickOn(buttonNamed(status(), '准备运行环境')); await settle();
      assert.ok(dialog(), 'the plan is shown once more');
      page.the.answer('acpStart', { ok: true, session: agent() });
      prepare = { ok: true, prepared: true, preparation: plan, runtime: { node: 'v22.11.0' } };
      const starts = page.the.sent('acpStart').length;
      await clickOn(buttonNamed(dialog(), '确认安装依赖')); await settle();
      assert.ok(dialog() === null, 'the plan closes');
      assert.equal(page.the.sent('acpStart').length, starts + 1, 'and the Agent is started at once, now that the runtime is there');
      for (let round = 0; round < 20 && one(page.container, '.rssh-connection-bar'); round++) await beat(page);
      assert.ok(page.view() && page.editor(), 'so the conversation opens');
    } finally { await page.unmount(); }
  });

  test('an owner the Host has lost is not merely retried: the screen says why, and rebuilding it asks for a second click and carries the confirmation', async t => {
    const page = await open(t, { backend: session({ binding: agent() }),
      answered: { acpResume: refusal('remote_broker_lost', 'The process that ran this session on the remote host is gone'), acpRecreate: { ok: true, session: agent() } } });
    try {
      await settle();
      const status = () => page.status();
      assert.equal(status().dataset.kind, 'error');
      assert.match(text(status()), /无法启动远端会话/, 'the failure is named in general terms — none of the specific ones is true of it');
      assert.equal(one(status(), '.rssh-status-title').title, 'remote_broker_lost', 'the Host\u2019s code stays with the title since 3.0.0-rc.151 (inventory 8.2), not printed under it');
      assert.doesNotMatch(text(status()), /remote_broker_lost/);
      assert.match(text(status()), /The process that ran this session on the remote host is gone/, 'in the Host\'s words');
      assert.match(text(status()), /原来的远端进程已不在，重试无法接管它。/, 'with what that means');
      const rebuild = () => buttonNamed(status(), '重建远端执行');
      assert.ok(rebuild() && buttonNamed(status(), '重试'), 'both a retry and a rebuild are offered');
      await clickOn(buttonNamed(status(), '重试')); await settle();
      assert.equal(page.the.sent('acpResume').length, 2, 'a retry asks for the same owner again');
      assert.ok(page.status(), 'and the screen stays, as the Host refuses it again');
      // Rebuilding discards state that cannot be verified, so one click only arms it.
      await clickOn(rebuild());
      assert.deepEqual(page.the.sent('acpRecreate'), [], 'the first click rebuilds nothing');
      assert.equal(buttonNamed(status(), '确认放弃旧的远端状态并重建')?.disabled, false, 'it asks to be confirmed');
      await clickOn(buttonNamed(status(), '确认放弃旧的远端状态并重建'));
      assert.deepEqual(page.the.sent('acpRecreate'), [{ id: 'acp-1', dshSessionId: 'dsh-1', confirm: true }], 'the second click rebuilds, and says that it was confirmed');
      for (let round = 0; round < 20 && one(page.container, '.rssh-connection-bar'); round++) await beat(page);
      assert.ok(page.view(), 'the rebuilt owner opens the conversation');
    } finally { await page.unmount(); }
  });

  test('a Session whose identity changed while another view still holds its client is not drawn half of either: that is said, and it opens once the other view has let go', async t => {
    const pool = new SessionClientPool(); disposers.push(() => pool.dispose());
    const first = await open(t, { pool }); await settle();
    for (let round = 0; round < 20 && one(first.container, '.rssh-connection-bar'); round++) await beat(first);
    assert.equal(first.the.sent('acpStart').length, 1);
    // Another view of the same Session, for which the Host now names another Agent binding.
    const second = await open(t, { pool, backend: session({ binding: agent({ id: 'acp-9' }) }), snapshot: agent({ id: 'acp-9' }) });
    try {
      await settle();
      assert.ok(second.view() === null, 'nothing of the conversation is drawn for it');
      assert.match(text(second.status()), /无法读取远端会话配置/, 'the screen says the Session could not be read');
      assert.match(text(second.status()), /This Session identity changed while another view is using it\. Reopen the conversation\./, 'and why, in the Host\'s words');
      assert.equal(second.the.sent('acpStart').length, 0, 'and no Agent is started for it');
      await clickOn(buttonNamed(second.status(), '重试')); await settle();
      assert.match(text(second.status()), /identity changed/, 'trying again changes nothing while the other view holds it');
      await first.unmount();
      await clickOn(buttonNamed(second.status(), '重试')); await settle();
      assert.deepEqual(second.the.sent('acpResume'), [{ id: 'acp-9', dshSessionId: 'dsh-1' }], 'once the other view has let go, trying again opens the Session as the Host now knows it');
      for (let round = 0; round < 20 && one(second.container, '.rssh-connection-bar'); round++) await beat(second);
      assert.ok(second.view(), 'and the conversation is drawn');
    } finally { await second.unmount(); }
  });

  test('a message is sent as written, with what it quotes and what it attaches; the composer is held until the Agent has taken it, and then shows the exchange in place', async t => {
    const page = await up(t);
    try {
      await typeInto(page.editor(), 'hello'); await keyOn(page.editor(), 'Enter');
      const prompt = page.the.sent('acpPrompt')[0];
      assert.ok(prompt, 'Enter sends the message');
      assert.deepEqual(wire(prompt), { id: 'acp-1', dshSessionId: 'dsh-1', text: 'hello', attachments: [] }, 'as a prompt to this Agent, in the Session\'s own words');
      assert.deepEqual(prompt.cursor, { generation: 'g1', seq: 0 }, 'from where the conversation stands');
      assert.match(prompt.requestId, /^[\da-f-]{36}$/, 'under an id the Agent can acknowledge');
      // While the Agent has not said it took the message, the composer waits.
      assert.equal(page.editor().readOnly, true, 'the text cannot be changed under a message on its way');
      const send = () => buttonLabelled(page.view(), '正在提交…');
      assert.equal(send()?.getAttribute('aria-busy'), 'true', 'and the button says it is being sent');
      assert.equal(send().disabled, true);
      await keyOn(page.editor(), 'Enter'); await settle();
      assert.equal(page.the.sent('acpPrompt').length, 1, 'a second Enter does not send a second message');
      const stream = promptOf(page);
      stream.send(event(1, { type: 'request_ack', requestId: prompt.requestId })); await settle();
      assert.equal(page.editor().value, '', 'the Agent having taken it, the composer is free');
      assert.equal(page.editor().readOnly, false);
      stream.send(event(2, { type: 'user_message', requestId: prompt.requestId, text: 'hello' }));
      stream.send(event(3, { type: 'turn_start' }));
      stream.send(event(4, { type: 'text', messageId: 'm1', text: 'Hi **there**' }));
      stream.send(event(5, { type: 'stop', stopReason: 'end_turn', busy: false }));
      stream.end(); await settle();
      const kinds = () => all(page.view(), '[data-flow-kind]').map(node => node.dataset.flowKind);
      assert.deepEqual(kinds(), ['user', 'assistant'], 'the message and its reply are drawn in the conversation');
      assert.match(text(one(page.view(), '[data-flow-kind="user"]')), /hello/);
      assert.ok(one(page.view(), '[data-flow-kind="assistant"] strong'), 'the reply as Markdown');
      assert.deepEqual(page.the.sent('acpState'), [{ id: 'acp-1', dshSessionId: 'dsh-1' }], 'once the turn\'s stream has ended, the owner is asked where things stand');
      assert.ok(page.notice() === null, 'nothing failed');
      // A character still being composed is not Enter.
      await typeInto(page.editor(), 'next'); await keyOn(page.editor(), 'Enter', { isComposing: true }); await keyOn(page.editor(), 'Enter', { keyCode: 229 });
      assert.equal(page.the.sent('acpPrompt').length, 1, 'Enter that only confirms an input method sends nothing');
      assert.equal(page.editor().value, 'next', 'and keeps what is written');
      // Shift+Enter is a new line, not a send.
      await keyOn(page.editor(), 'Enter', { shiftKey: true });
      assert.equal(page.the.sent('acpPrompt').length, 1);
      await keyOn(page.editor(), 'Enter');
      assert.equal(page.the.sent('acpPrompt').length, 2, 'Enter sends it');
      assert.equal(page.the.sent('acpPrompt')[1].text, 'next');
      await answeredTurn(promptOf(page, 1), page.the.sent('acpPrompt')[1].requestId, 'next', 'Done');
    } finally { await page.unmount(); }
  });

  test('while the Agent is working, Enter queues a message behind the turn and the accelerated Enter steers the running turn with it — each only as the conversation is set up and the Agent supports', async t => {
    const steering = { steering: { supported: true } };
    const queued = args => ({ ok: true, accepted: true, outcome: 'queued', requestId: args.requestId,
      session: agent({ busy: true, capabilities: steering, queuedMessages: [...page.the.queued, { requestId: args.requestId, text: args.text, attachments: [] }] }) });
    const injected = args => ({ ok: true, outcome: 'injected', requestId: args.requestId, session: agent({ busy: true, capabilities: steering }) });
    const page = await up(t, { snapshot: agent({ busy: true, capabilities: steering }) });
    page.the.queued = [];
    try {
      page.the.answer('acpQueue', args => { const value = queued(args); page.the.queued = value.session.queuedMessages; return value; });
      page.the.answer('acpSteer', injected);
      assert.ok(buttonLabelled(page.view(), '停止'), 'a running turn with an empty composer offers Stop as its primary control');
      await typeInto(page.editor(), 'and also');
      assert.ok(buttonLabelled(page.view(), '排队发送'), 'with a message written, it offers to queue it behind the turn');
      await keyOn(page.editor(), 'Enter'); await settle();
      let sent = page.the.sent('acpQueue')[0];
      assert.deepEqual(wire(sent), { id: 'acp-1', dshSessionId: 'dsh-1', text: 'and also', attachments: [] }, 'with the conversation set to queue, Enter queues the message behind the running turn');
      assert.equal(page.the.sent('acpPrompt').length + page.the.sent('acpSteer').length, 0, 'and neither starts a turn nor interrupts the one running');
      assert.equal(page.editor().value, '', 'the Agent having taken it into its queue, the composer is free');
      assert.match(text(one(page.view(), '.rssh-native-queue-dock')), /and also/, 'the queued message is listed beside the composer');
      // The accelerated Enter steers the running turn with the message instead.
      await typeInto(page.editor(), 'urgent'); await keyOn(page.editor(), 'Enter', { ctrlKey: true }); await settle();
      sent = page.the.sent('acpSteer')[0];
      assert.deepEqual(wire(sent), { id: 'acp-1', dshSessionId: 'dsh-1', text: 'urgent', attachments: [] }, 'Ctrl+Enter sends it into the turn that is running');
      assert.equal(page.the.sent('acpQueue').length, 1, 'and not into the queue');
    } finally { await page.unmount(); }
    // A conversation set to steer swaps the two.
    const other = await up(t, { snapshot: agent({ busy: true, capabilities: steering }), props: { busyEnter: 'steer' } });
    try {
      other.the.answer('acpSteer', injected); other.the.answer('acpQueue', args => ({ ok: true, accepted: true, outcome: 'queued', requestId: args.requestId, session: agent({ busy: true, capabilities: steering }) }));
      await typeInto(other.editor(), 'a'); await keyOn(other.editor(), 'Enter'); await settle();
      await typeInto(other.editor(), 'b'); await keyOn(other.editor(), 'Enter', { metaKey: true }); await settle();
      assert.deepEqual(other.the.sent('acpSteer').map(args => args.text), ['a'], 'Enter steers');
      assert.deepEqual(other.the.sent('acpQueue').map(args => args.text), ['b'], 'and the accelerated Enter queues');
    } finally { await other.unmount(); }
    // Codex follows Codex CLI's default: Enter steers the running turn, accelerated Enter queues.
    const injectedCodex = args => ({ ok: true, outcome: 'injected', requestId: args.requestId, session: agent({ busy: true, agent: 'codex', capabilities: steering }) });
    const codex = await up(t, { snapshot: agent({ busy: true, agent: 'codex', capabilities: steering }), props: { busyEnter: 'queue' } });
    try {
      codex.the.answer('acpSteer', injectedCodex);
      codex.the.answer('acpQueue', args => ({ ok: true, accepted: true, outcome: 'queued', requestId: args.requestId, session: agent({ busy: true, agent: 'codex', capabilities: steering }) }));
      await typeInto(codex.editor(), 'a'); await keyOn(codex.editor(), 'Enter'); await settle();
      await typeInto(codex.editor(), 'b'); await keyOn(codex.editor(), 'Enter', { metaKey: true }); await settle();
      assert.deepEqual(codex.the.sent('acpSteer').map(args => args.text), ['a'], 'Codex steers on Enter by default');
      assert.deepEqual(codex.the.sent('acpQueue').map(args => args.text), ['b'], 'and the accelerated Enter queues');
    } finally { await codex.unmount(); }
    // A definitive failed steer keeps the draft and says so, without freezing the conversation.
    const refused = await up(t, { snapshot: agent({ busy: true, capabilities: steering }), props: { busyEnter: 'steer' } });
    try {
      refused.the.answer('acpSteer', args => ({ ok: true, outcome: 'failed', requestId: args.requestId }));
      await typeInto(refused.editor(), 'cannot steer'); await keyOn(refused.editor(), 'Enter'); await settle(); await settle();
      assert.equal(refused.editor().value, 'cannot steer', 'a definite failed steer keeps the draft');
      assert.equal(refused.said().at(-1), '无法立即发送，消息已保留。');
      assert.equal(refused.the.sent('acpSteer').length, 1);
    } finally { await refused.unmount(); }
    // An Agent that does not support steering is not steered: that is said, and the message is kept.
    const plain = await up(t, { snapshot: agent({ busy: true, capabilities: { steering: { supported: false } } }), props: { busyEnter: 'steer' } });
    try {
      await typeInto(plain.editor(), 'steer this'); await keyOn(plain.editor(), 'Enter'); await settle();
      assert.equal(plain.the.sent('acpSteer').length + plain.the.sent('acpQueue').length, 0, 'nothing is sent under a mode the Agent does not have');
      assert.deepEqual(plain.said(), ['This adapter does not advertise native steering. Choose queue instead.'], 'the reason is said by the app\u2019s notice, briefly');
      assert.equal(plain.notice(), null, 'and nothing stands in the composer');
      assert.equal(plain.editor().value, 'steer this', 'and the message is kept');
    } finally { await plain.unmount(); }
  });

  test('a queued message is listed beside the composer, where it can be removed, rewritten or sent into the running turn at once', async t => {
    const steering = { steering: { supported: true } };
    let queue = [{ requestId: 'q1', text: 'first, waiting', attachments: [] }, { requestId: 'q2', text: 'second, waiting', attachments: [] }, { requestId: 'q3', text: 'third, waiting', attachments: [] }];
    const withQueue = patch => ({ ok: true, session: agent({ busy: true, capabilities: steering, queuedMessages: queue, ...patch }) });
    const page = await up(t, { snapshot: agent({ busy: true, capabilities: steering, queuedMessages: queue }) });
    try {
      page.the.answer('acpRemoveQueued', args => { queue = queue.filter(item => item.requestId !== args.targetRequestId); return withQueue(); });
      page.the.answer('acpUpdateQueued', args => { queue = queue.map(item => item.requestId === args.targetRequestId ? { ...item, text: args.text } : item); return withQueue(); });
      let promoted = 'injected';
      page.the.answer('acpPromoteQueued', args => { if (promoted === 'injected') queue = queue.filter(item => item.requestId !== args.targetRequestId);
        return { ok: true, outcome: promoted, session: withQueue().session }; });
      const dock = () => one(page.view(), '.rssh-native-queue-dock'), rows = () => all(dock(), '.rssh-native-queue-row');
      assert.ok(dock(), 'the waiting messages have a place beside the composer');
      assert.equal(rows().length, 0, 'with three waiting, the list is folded into its heading, and no message is drawn');
      assert.equal(text(one(page.view(), '.rssh-native-queue-count')), '3 条排队消息', 'which says how many, in the app\u2019s own words (QueueDock.tsx:204, queue.count)');
      await clickOn(one(page.view(), '.rssh-native-queue-header'));
      assert.equal(one(page.view(), '.rssh-native-queue-header').getAttribute('aria-expanded'), 'true', 'the heading unfolds the list');
      assert.deepEqual(rows().map(text), ['first, waiting', 'second, waiting', 'third, waiting'], 'each message as it was queued, in order');
      await clickOn(buttonLabelled(rows()[0], '移除排队消息')); await settle();
      assert.deepEqual(page.the.sent('acpRemoveQueued'), [{ id: 'acp-1', dshSessionId: 'dsh-1', targetRequestId: 'q1' }], 'removing one tells the Host which, for this Agent');
      assert.deepEqual(rows().map(text), ['second, waiting', 'third, waiting'], 'and the list follows what the Host then reports');
      await clickOn(buttonLabelled(rows()[0], '编辑排队消息'));
      const field = () => one(dock(), 'textarea.rssh-native-queue-editor-input');
      assert.equal(field().value, 'second, waiting', 'the message is rewritten in place, starting from what it says');
      assert.equal(field().getAttribute('rows'), '1', 'the editor is the app\u2019s InlineEditor (DSH 0.3.0-rc.1): one line to begin with, growing with its text');
      const watchers = resizeObservers.filter(observer => !observer.stopped && observer.targets.has(field()));
      assert.ok(watchers.length >= 1, 'and it is measured again whenever its box is resized');
      await typeInto(field(), 'second, reworded');
      // Enter saves, as the app\u2019s editor does; a line break, an Enter inside an IME composition and its legacy keyCode do not.
      await keyOn(field(), 'Enter', { shiftKey: true }); await keyOn(field(), 'Enter', { isComposing: true }); await keyOn(field(), 'Enter', { keyCode: 229 });
      assert.deepEqual(page.the.sent('acpUpdateQueued'), [], 'none of them ends the editing');
      await keyOn(field(), 'Enter'); await settle();
      assert.deepEqual(page.the.sent('acpUpdateQueued'), [{ id: 'acp-1', dshSessionId: 'dsh-1', targetRequestId: 'q2', text: 'second, reworded' }], 'saving sends the new wording for that message');
      assert.deepEqual(rows().map(text), ['second, reworded', 'third, waiting']);
      assert.ok(field() === null, 'and the editor closes');
      assert.ok(watchers.every(observer => observer.stopped), 'no longer watched for resizing');
      // Escape closes the editor with the message as it was.
      await clickOn(buttonLabelled(rows()[0], '编辑排队消息')); await typeInto(field(), 'never sent'); await keyOn(field(), 'Escape'); await settle();
      assert.ok(field() === null, 'the editing is cancelled'); assert.deepEqual(rows().map(text), ['second, reworded', 'third, waiting'], 'and the message is as it was');
      assert.equal(page.the.sent('acpUpdateQueued').length, 1, 'with nothing sent for it');
      await clickOn(buttonLabelled(rows()[1], '立即发送')); await settle();
      assert.deepEqual(page.the.sent('acpPromoteQueued'), [{ id: 'acp-1', dshSessionId: 'dsh-1', targetRequestId: 'q3' }], 'send-now asks the Host to send that message into the turn now');
      assert.deepEqual(rows().map(text), ['second, reworded'], 'and a message the Agent took is gone from the list, as the Host reports it');
      assert.equal(all(dock(), '[role="alert"]').length, 0, 'with nothing to complain of');
      // An Agent that did not take the message says so through its outcome; the message stays queued, and the list says why.
      promoted = 'promptRequired';
      await clickOn(buttonLabelled(rows()[0], '立即发送')); await settle();
      assert.equal(page.the.sent('acpPromoteQueued').length, 2);
      // The notice says in one sentence what became of the message (QueueDock.tsx:166-168 tells a refused action the same way); nothing stands in the list.
      assert.match(page.said().at(-1), /当前没有运行中的一轮/, 'a promotion the Agent did not make is said, in one sentence');
      assert.match(page.said().at(-1), /消息会在下一轮发送/, 'and what becomes of the message');
      assert.equal(one(dock(), '[role="alert"]'), null, 'said briefly, not as a standing row');
      assert.deepEqual(rows().map(text), ['second, reworded'], 'as it is');
      // A definitive adapter failure is not an unknown outcome: it stays queued, and the session remains usable.
      promoted = 'failed';
      await clickOn(buttonLabelled(rows()[0], '立即发送')); await settle();
      assert.equal(page.the.sent('acpPromoteQueued').length, 3);
      assert.match(page.said().at(-1), /无法立即发送，消息仍在队列中/, 'a failed promotion says it did not send, not that the outcome is unknown');
      assert.equal(one(dock(), '[role="alert"]'), null, 'said briefly, not as a standing row');
      assert.deepEqual(rows().map(text), ['second, reworded'], 'and the message stays queued');
    } finally { await page.unmount(); }
  });

  test('a submission whose result is unknown is not sent twice: the composer keeps the message, says so, and retries it as the same submission only', async t => {
    const steering = { steering: { supported: true } };
    const page = await up(t, { snapshot: agent({ busy: true, capabilities: steering }) });
    try {
      page.the.answer('acpQueue', () => new TypeError('Failed to fetch'));
      await typeInto(page.editor(), 'risky'); await keyOn(page.editor(), 'Enter'); await settle();
      const first = page.the.sent('acpQueue')[0];
      assert.ok(first, 'the message was sent for queueing');
      assert.equal(page.said().at(-1), 'Failed to fetch', 'and the app\u2019s notice says the request did not get through');
      const pending = one(page.view(), '.rssh-native-composer-notice:not(.rssh-native-composer-noticeError)');
      assert.equal(text(pending), '上次提交结果尚未确认', 'and that its result is not known, in a few words');
      assert.equal(pending.getAttribute('title'), '发送按钮或 Enter 将按原方式重试同一条消息，不会重复创建提交。', 'with what Send will do about it as the line\'s hover text');
      assert.equal(page.editor().value, 'risky', 'the message is kept');
      assert.ok(buttonLabelled(page.view(), '按原方式重试提交'), 'the button offers to retry it as it was');
      // Changing the way it is sent would create a second submission, so it is refused.
      await keyOn(page.editor(), 'Enter', { ctrlKey: true }); await settle();
      assert.deepEqual(page.the.sent('acpSteer'), [], 'nothing is steered');
      assert.equal(page.said().at(-1), '此消息的提交结果尚未确认，不能切换发送方式。请按 Enter 或点击重试，沿用原提交方式。', 'and the notice says why');
      page.the.answer('acpQueue', args => ({ ok: true, accepted: true, outcome: 'queued', requestId: args.requestId, session: agent({ busy: true, capabilities: steering }) }));
      await keyOn(page.editor(), 'Enter'); await settle();
      assert.deepEqual(page.the.sent('acpQueue')[1], first, 'the retry is the same submission: the same id, the same message');
      assert.equal(page.editor().value, '', 'accepted, the composer is free');
      assert.deepEqual(page.said(), ['Failed to fetch', '此消息的提交结果尚未确认，不能切换发送方式。请按 Enter 或点击重试，沿用原提交方式。'], 'each failure was said once, by the notice');
      assert.equal(page.notice(), null, 'and nothing stands in the composer');
      assert.ok(one(page.view(), '.rssh-native-composer-notice') === null, 'and nothing more is said about it');
    } finally { await page.unmount(); }
  });
}
