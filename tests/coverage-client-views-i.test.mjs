import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('coverage-client-views-i.test.mjs');

import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { LONG_TURN_SPAN_MS, longTurnJournal, tailPage } from './helpers/long-turn-journal.mjs';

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
  // A file as a browser hands one to a page, before this DOM's own classes take their names below: a standard File, whose
  // bytes can be read and which a page can copy. This DOM's File has neither, and a page that reads one refuses it.
  const StandardFile = globalThis.File;
  // What a React root and the plugin's controls read from the page.
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDialogElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'WheelEvent', 'CustomEvent', 'MutationObserver', 'getComputedStyle', 'Range', 'DOMRect', 'File', 'DataTransfer', 'DragEvent', 'FocusEvent', 'location', 'DOMParser']) {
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
  const resized = element => { for (const observer of resizeObservers) if (!observer.stopped && observer.targets.has(element)) observer.callback([{ target: element }], observer); };

  // ---- The Host ----
  // Every request the page makes is kept, and answered from `answers` (its method → an answer, a function that gives one,
  // or one that gives a stream). A stream is a channel the test writes events to, as the Host writes them to a subscription.
  const requests = [], uploads = [];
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
    // An attachment's bytes go up as they are, not as JSON; the Host answers with the file it stored — its upload id, a
    // version, its size and where it put it — which the page checks against what it sent before it trusts the answer.
    if (String(url).includes('/session-attachment-upload')) {
      const query = new URL(url, 'http://127.0.0.1').searchParams, name = query.get('name'), uploadId = query.get('uploadId');
      uploads.push({ sessionId: query.get('sessionId'), uploadId, name, size: init.body.size });
      return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ ok: true,
        attachment: { type: 'remote_file', uploadId, name, version: 'sha256:' + 'a'.repeat(64), size: init.body.size, remotePath: '/work/app/.dsh/uploads/' + name } }) };
    }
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
  beforeEach(() => { requests.length = 0; uploads.length = 0; answers = {}; window.localStorage.clear(); });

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
      Object.getOwnPropertyDescriptor(field.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype, 'value').set.call(field, value);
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
    const streams = { attach: null, prompts: [] }, mark = requests.length, uploadMark = uploads.length;
    const set = entries => { for (const [method, value] of Object.entries(entries)) answer(method, value); };
    answers.acpStart = { ok: true, session: snapshot };
    answers.acpResume = { ok: true, session: snapshot };
    answers.acpEvents = { ok: true, events: [], cursor: snapshot.cursor, oldestSeq: 0, hasEarlier: false, session: snapshot };
    answers.acpAttach = () => { const stream = channel(); streams.attach = stream; return stream; };
    answers.acpPrompt = () => { const stream = channel(); streams.prompts.push(stream); return stream; };
    answers.acpState = { ok: true, session: snapshot };
    // What this conversation has asked of the Host since it opened.
    return { streams, answer: (method, value) => answer(method, value), set, asked, requests, mark, get uploads() { return uploads.slice(uploadMark); },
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
  const answerTurn = (page, text, reply) => { const prompt = page.the.streams.prompts.at(-1); const requestId = page.the.sent('acpPrompt').at(-1).requestId;
    prompt.send(event(1, { type: 'request_ack', requestId })); prompt.send(event(2, { type: 'user_message', requestId, text })); prompt.send(event(3, { type: 'turn_start' }));
    prompt.send(event(4, { type: 'text', messageId: 'm1', text: reply })); prompt.send(event(5, { type: 'stop', stopReason: 'end_turn', busy: false })); prompt.end(); return settle(); };
  const panel = () => one(document, '.ra-acp-cmd-panel');
  const options = () => all(document, '.rssh-cmd-item');
  const selected = () => options().findIndex(node => node.getAttribute('aria-selected') === 'true');
  const fileRows = () => all(document, '.ra-acp-cmd-row');
  const sendButton = page => one(page.view(), '.rssh-native-composer-primary:not([aria-label="停止"])') || buttonLabelled(page.view(), '发送');

  test('a slow wake does not hide history and pending metrics never gate sending', async t => {
    const resume = deferred(), metrics = deferred();
    const cursor = { generation: 'g1', seq: 2 };
    const sleeping = agent({ status: 'detached', transportState: 'detached', remoteExecution: { sleeping: true }, cursor });
    const awake = agent({ cursor });
    const history = [event(1, { type: 'user_message', text: 'historical user marker' }),
      event(2, { type: 'text', messageId: 'm-old', text: 'historical agent marker' })];
    const page = await open(t, { backend: session({ binding: sleeping }), snapshot: awake, answered: {
      acpResume: () => resume.promise, acpSessionMetrics: () => metrics.promise,
      acpEvents: { ok: true, events: history, cursor, oldestSeq: 1, session: sleeping },
    } });
    try {
      await settle();
      assert.equal(page.the.sent('acpResume').length, 1);
      assert.ok(page.the.sent('acpSessionMetrics').length > 0);
      assert.match(text(page.view()), /historical user marker/);
      assert.match(text(page.view()), /historical agent marker/);
      assert.equal(connected(page), false);
      assert.equal(page.the.sent('acpAttach').length, 0);

      resume.resolve({ ok: true, session: awake });
      await settle();
      await typeInto(page.editor(), 'new draft after wake');
      assert.equal(page.the.sent('acpAttach').length, 1);
      assert.equal(connected(page), false);
      assert.equal(sendButton(page).disabled, true);
      assert.equal(page.the.sent('acpPrompt').length, 0);

      await beat(page);
      assert.equal(sendButton(page).disabled, false);
      await clickOn(sendButton(page)); await settle();
      assert.equal(page.the.sent('acpPrompt').length, 1);
      assert.equal(page.the.sent('acpPrompt')[0].text, 'new draft after wake');
    } finally { await page.unmount(); metrics.resolve({ ok: true, state: 'pending' }); }
  });
  // The file a person drops on the composer, or pastes into it.
  const dropped = async (page, files, more = {}) => {
    const card = one(page.container, '.rssh-native-composer-card');
    const over = new window.Event('dragover', { bubbles: true, cancelable: true }); over.dataTransfer = { types: ['Files'], items: [] };
    await use(card, over);
    const event = new window.Event('drop', { bubbles: true, cancelable: true }); event.dataTransfer = { types: ['Files'], items: more.items || [], files };
    await use(card, event); await settle(20);
    return event;
  };
  const pasted = async (page, files) => {
    const event = new window.Event('paste', { bubbles: true, cancelable: true }); event.clipboardData = { files };
    await use(page.editor(), event); await settle(20); return event;
  };
  const aFile = (name, content, type = 'text/plain') => new StandardFile([content], name, { type });
  const smallFile = name => aFile(name, 'note');

  test('typing "/" opens the menu of the Agent\'s commands; it is moved through with the arrow keys, picked with Enter or Tab, dismissed with Escape, or picked with the pointer', async t => {
    const commands = [{ name: 'init', description: 'Initialize a new project', input: { hint: 'template' } }, { name: 'compact', description: 'Summarize the conversation so far', input: { hint: '[on|off]' } }, { name: '/review', description: 'Review the changes', input: { hint: 'instructions' } }, { name: 'bare' }];
    const page = await up(t, { snapshot: agent({ commands }) });
    try {
      await typeInto(page.editor(), '/'); await settle();
      assert.equal(panel().getAttribute('role'), 'listbox', 'a list of commands opens above the text');
      assert.equal(panel().getAttribute('aria-label'), '命令与技能');
      assert.deepEqual(options().map(text), ['initInitialize a new project', 'compactSummarize the conversation so far', 'reviewReview the changes', 'bare'], 'every command the Agent reported, by name and with its description');
      assert.deepEqual(options().map(node => node.title), ['Initialize a new project', 'Summarize the conversation so far', 'Review the changes', 'bare'], 'and its description kept whole where the pointer can read it');
      assert.equal(selected(), 0, 'the first is highlighted to begin with');
      assert.equal(selected(), selected());
      // Claude Code does not separate skills from commands, so no section is invented for it, and no icon either: no Agent reports one.
      assert.equal(all(panel(), '.rssh-cmd-section-title').length, 0, 'no section titles for an Agent whose own vocabulary has none');
      assert.equal(all(panel(), '.rssh-cmd-item-icon').length, 0, 'and no icons, which no Agent reports');
      await keyOn(page.editor(), 'ArrowDown'); await keyOn(page.editor(), 'ArrowDown'); await keyOn(page.editor(), 'ArrowDown');
      assert.equal(selected(), 3, 'ArrowDown moves the highlight down');
      await keyOn(page.editor(), 'ArrowDown');
      assert.equal(selected(), 0, 'and around at the end');
      await keyOn(page.editor(), 'ArrowUp');
      assert.equal(selected(), 3, 'ArrowUp moves it up, around at the start');
      await use(options()[1], new window.MouseEvent('mousemove', { bubbles: true }));
      assert.equal(selected(), 1, 'the pointer moving over a row highlights it');
      await keyOn(page.editor(), 'Tab');
      assert.equal(page.editor().value, '/compact ', 'Tab picks the highlighted command into the text');
      assert.ok(panel() === null, 'and closes the menu, the command now having a space after it');
      // Typed to: the menu follows what is written.
      await typeInto(page.editor(), '/co'); await settle();
      assert.deepEqual(options().map(node => text(one(node, '.rssh-cmd-item-name'))), ['compact'], 'only the commands matching what is typed remain');
      await keyOn(page.editor(), 'Enter');
      assert.equal(page.editor().value, '/compact ', 'Enter picks it — and does not send the message');
      assert.deepEqual(page.the.sent('acpPrompt'), [], 'nothing is sent to the Agent by choosing a command');
      // A pointer picks a row without taking the focus out of the text.
      await typeInto(page.editor(), '/rev'); await settle();
      const down = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true });
      await use(options()[0], down);
      assert.equal(down.defaultPrevented, true, 'the pointer\'s press is kept from moving the focus');
      assert.equal(page.editor().value, '/review ', 'the row\'s command is typed as the Agent will read it');
      // Nothing matches: said so, in the menu\'s place.
      await typeInto(page.editor(), '/zzz'); await settle();
      assert.equal(text(panel()), '无可用指令', 'a command that matches nothing is not invented');
      await keyOn(page.editor(), 'Escape');
      assert.ok(panel() === null, 'Escape closes the menu');
      assert.equal(page.editor().value, '/zzz', 'and leaves what was written');
      await typeInto(page.editor(), '/zzzz');
      assert.match(text(panel()), /无可用指令/, 'writing on opens it again');
      // An Agent that reported no commands at all offers none.
      const none = await up(t);
      try { await typeInto(none.editor(), '/'); assert.equal(text(panel()), '无可用指令', 'no command is offered that the Agent did not report'); }
      finally { await none.unmount(); }
    } finally { await page.unmount(); }
    // An Agent whose own vocabulary says which commands are skills — Codex does — gets them under their own headings.
    const skills = [{ name: 'plan', description: 'Plan first' }, { name: '$review', description: 'Review the changes' }, { name: '$tdd', description: 'Test first' }];
    const codex = await up(t, { backend: session({ backend: { type: 'codex', permission: 'acceptEdits' } }), snapshot: agent({ agent: 'codex', commands: skills }) });
    try {
      await typeInto(codex.editor(), '/'); await settle();
      assert.deepEqual(all(panel(), '.rssh-cmd-section-title').map(text), ['命令', '技能'], 'commands and skills under their own headings');
      assert.equal(options(codex).length, 3);
      assert.equal(text(one(options(codex)[0], '.rssh-cmd-item-icon')), '', 'each row carries its section\'s mark');
      assert.ok(one(options(codex)[0], '.rssh-cmd-item-icon svg') && one(options(codex)[2], '.rssh-cmd-item-icon svg'), 'drawn as icons');
      assert.deepEqual(all(options(codex)[1], '.rssh-cmd-item-alias').map(text), ['$review'], 'a skill is named as the Agent asks for it to be typed, beside its short name');
      assert.equal(text(one(options(codex)[1], '.rssh-cmd-item-name')), 'review');
      await keyOn(codex.editor(), 'ArrowDown'); await keyOn(codex.editor(), 'ArrowDown'); await keyOn(codex.editor(), 'Enter');
      assert.equal(codex.editor().value, '/$tdd ', 'and what is typed is exactly what the Agent will receive');
    } finally { await codex.unmount(); }
  });

  test('a slash opens after whitespace or punctuation in the middle of a draft, and picking replaces only that token', async t => {
    const commands = [{ name: 'plan', description: 'Plan the turn', input: { hint: 'objective' } }, { name: 'review', description: 'Review the changes', input: { hint: 'instructions' } }];
    const page = await up(t, { snapshot: agent({ commands }) });
    try {
      await typeInto(page.editor(), '你好/'); await settle();
      assert.equal(panel(), null, 'a slash written onto a word is not a command, as in the app');
      await typeInto(page.editor(), '你好 /pl'); await settle();
      assert.deepEqual(options().map(node => text(one(node, '.rssh-cmd-item-name'))), ['plan'], 'a slash after a space opens the menu in the middle of a draft');
      await keyOn(page.editor(), 'Enter'); await settle();
      assert.equal(page.editor().value, '你好 /plan ', 'picking replaces the slash token and leaves what stood before it');
      await flushFrames();
      assert.equal(page.editor().selectionStart, '你好 /plan '.length, 'the caret waits after the picked command');
      assert.equal(panel(), null, 'and the menu closes after the pick');
      await typeInto(page.editor(), '你好，/rev'); await settle();
      assert.deepEqual(options().map(node => text(one(node, '.rssh-cmd-item-name'))), ['review'], 'punctuation is a boundary for the slash too');
      const withSuffix = '你好，/rev 请看';
      await typeInto(page.editor(), withSuffix); await settle();
      assert.equal(panel(), null, 'a caret after the following word is outside the token');
      page.editor().setSelectionRange(withSuffix.indexOf('/rev') + 4, withSuffix.indexOf('/rev') + 4);
      await use(page.editor(), new window.KeyboardEvent('keyup', { bubbles: true })); await settle();
      assert.deepEqual(options().map(node => text(one(node, '.rssh-cmd-item-name'))), ['review'], 'moving the caret back into the token opens its menu');
      await keyOn(page.editor(), 'Tab'); await settle();
      assert.equal(page.editor().value, '你好，/review  请看', 'the command replaces only the token, and the text after the caret is kept');
      await flushFrames();
      assert.equal(page.editor().selectionStart, '你好，'.length + '/review '.length, 'the caret is just after the picked command, before the text that followed');
    } finally { await page.unmount(); }
  });


  test('a Codex command that takes no input is picked without a trailing space, and arguments to it are refused before anything is sent', async t => {
    const commands = [
      { name: 'plan', description: 'Turn plan mode on.', input: null },
      { name: 'status', description: 'Show session status.', input: null },
      { name: 'mcp', description: 'Show MCP server status.', input: { hint: 'status' } },
      { name: '$tdd', description: 'Test first', input: null },
    ];
    const page = await up(t, { backend: session({ backend: { type: 'codex', permission: 'acceptEdits' } }), snapshot: agent({ agent: 'codex', commands }) });
    try {
      await typeInto(page.editor(), '/pl'); await settle();
      await keyOn(page.editor(), 'Enter'); await settle();
      assert.equal(page.editor().value, '/plan', 'a command that takes no input is picked without a trailing space');
      assert.equal(panel(), null, 'and the menu stays closed rather than reopening over the chosen command');
      await typeInto(page.editor(), '/st'); await settle();
      await keyOn(page.editor(), 'Enter'); await settle();
      assert.equal(page.editor().value, '/status', 'the rule covers every command advertised without input');
      // A command with an input hint and a skill that takes prompt text keep the space.
      await typeInto(page.editor(), '/mc'); await settle();
      await keyOn(page.editor(), 'Enter'); await settle();
      assert.equal(page.editor().value, '/mcp ', 'a command with an input hint still gets its trailing space');
      await typeInto(page.editor(), '/$t'); await settle();
      await keyOn(page.editor(), 'Enter'); await settle();
      assert.equal(page.editor().value, '/$tdd ', 'and a skill is still followed by a space, whatever its input field says');
      // Arguments to a no-input command are refused before the Host or the Agent sees them.
      const withArguments = '/plan 帮我调研芯片设计制造全流程';
      await typeInto(page.editor(), withArguments); await settle();
      await keyOn(page.editor(), 'Enter'); await settle();
      assert.deepEqual(page.the.sent('acpPrompt'), [], 'nothing is sent for a no-input command given arguments');
      assert.equal(page.said().at(-1), '命令 /plan 不接受参数，请单独发送。', 'the composer says why, in its own words');
      assert.equal(page.editor().value, withArguments, 'and keeps the draft');
      // On its own the command is sent as the Agent expects it.
      await typeInto(page.editor(), '/plan'); await settle();
      await keyOn(page.editor(), 'Escape'); await settle();
      await keyOn(page.editor(), 'Enter'); await settle();
      assert.equal(page.the.sent('acpPrompt').length, 1, 'a no-input command on its own is sent');
      assert.equal(page.the.sent('acpPrompt')[0].text, '/plan');
    } finally { await page.unmount(); }
  });


  test('a quoted passage before a no-input command keeps it ordinary text, not a command refusal', async t => {
    const commands = [{ name: 'plan', description: 'Turn plan mode on.', input: null }];
    const page = await up(t, { backend: session({ backend: { type: 'codex', permission: 'acceptEdits' } }), snapshot: agent({ agent: 'codex', commands }) });
    try {
      page.pool.peek(page.backend).composer.addQuote({ id: 'q1', text: 'quoted passage', summary: 'quoted passage' });
      await settle();
      await typeInto(page.editor(), '/plan 帮我调研'); await settle();
      await keyOn(page.editor(), 'Enter'); await settle();
      assert.equal(page.the.sent('acpPrompt').length, 1, 'the message is sent because the quotation comes first');
      assert.equal(page.the.sent('acpPrompt')[0].text, '> quoted passage\n\n/plan 帮我调研', 'and the Agent sees a quotation followed by ordinary text');
    } finally { await page.unmount(); }
  });

  test('typing "@" looks up the files of the remote workspace; a file is attached by its path and a folder is stepped into, and nothing is listed the Host has not said', async t => {
    const listing = { '.': [{ name: 'readme.md', type: 'file', description: 'Read me first' }, { name: 'src', type: 'directory' }, { name: 'notes.txt', type: 'file' }], src: [{ name: 'main.js', type: 'file' }, { name: 'make', type: 'file' }] };
    let lookup = () => ({ ok: true, entries: [] });
    const page = await up(t, { answered: { sessionFiles: args => lookup(args) } });
    try {
      lookup = args => ({ ok: true, entries: listing[args.path] || [] });
      await typeInto(page.editor(), 'see @'); await settle(260);
      assert.deepEqual(page.the.sent('sessionFiles'), [{ sessionId: 'dsh-1', action: 'list', path: '.' }], 'the workspace\'s files are asked of the Host, for this Session');
      assert.equal(panel().getAttribute('role'), 'dialog', 'a panel for files opens');
      // (The panel lists the app's own conversations as well, under 「对话»; coverage-client-views-t.test.mjs.)
      assert.equal(panel().getAttribute('aria-label'), '引用远端工作区文件或对话');
      assert.deepEqual(fileRows().map(node => text(one(node, '.ra-acp-cmd-label'))), ['readme.md', 'src', 'notes.txt'], 'each entry the Host listed, by name');
      assert.equal(fileRows()[0].title, 'Read me first', 'with the description the Host gave, where the pointer can read it');
      assert.equal(fileRows()[1].title, 'src', 'or the path when it gave none');
      assert.equal(fileRows()[0].getAttribute('aria-current'), 'true', 'the first is highlighted to begin with');
      await keyOn(page.editor(), 'ArrowDown'); await keyOn(page.editor(), 'ArrowUp'); await keyOn(page.editor(), 'ArrowUp');
      assert.equal(fileRows()[2].getAttribute('aria-current'), 'true', 'the arrow keys move the highlight, around at the start');
      await keyOn(page.editor(), 'Enter');
      assert.equal(page.editor().value, 'see ', 'choosing a file attaches it and takes the mention out of the text');
      assert.ok(panel() === null, 'the panel closes');
      const rail = () => all(page.view(), '.rssh-native-draft-rail [aria-label], .rssh-native-draft-rail button');
      assert.match(rail().map(node => node.getAttribute('aria-label')).join(' | '), /远端文件: notes\.txt/, 'and the file is attached, by its path in the workspace');
      // A folder is stepped into: the mention becomes its path, and its files are listed.
      await typeInto(page.editor(), 'see @src'); await settle(260);
      await keyOn(page.editor(), 'Enter');
      assert.equal(page.editor().value, 'see @src/', 'a folder is not attached: the mention becomes its path');
      await settle(260);
      assert.deepEqual(page.the.sent('sessionFiles').at(-1), { sessionId: 'dsh-1', action: 'list', path: 'src' }, 'and its files are asked for');
      assert.deepEqual(fileRows().map(node => text(one(node, '.ra-acp-cmd-label'))), ['src/main.js', 'src/make'], 'listed by their path from the workspace');
      await typeInto(page.editor(), 'see @src/main'); await settle(260);
      assert.deepEqual(fileRows().map(node => text(one(node, '.ra-acp-cmd-label'))), ['src/main.js'], 'narrowed to what was typed');
      await clickOn(fileRows()[0]);
      assert.equal(page.editor().value, 'see ', 'a click attaches it too');
      assert.match(rail().map(node => node.getAttribute('aria-label')).join(' | '), /远端文件: main\.js/, 'by its name, as the rail shows it');
      // Nothing matches — whether the folder is empty, the Host has no match, or the lookup fails.
      for (const answer of [{ ok: true, entries: [] }, refusal('workspace_unreadable', 'not yours to list')]) {
        lookup = () => answer;
        await typeInto(page.editor(), 'see @src/zz'); await settle(260);
        assert.equal(text(panel()), '无匹配文件', 'nothing is listed that the Host has not said');
      }
      await keyOn(page.editor(), 'Escape');
      assert.ok(panel() === null, 'Escape closes the file panel');
      assert.equal(page.editor().value, 'see @src/zz', 'and leaves the text');
      // No more than sixteen attachments to a message: said where the seventeenth was asked for.
      lookup = args => ({ ok: true, entries: listing[args.path] || [] });
      assert.equal(all(page.view(), '.rssh-native-draft-rail .rssh-native-file-card').length, 2, 'two files are attached so far');
      await dropped(page, Array.from({ length: 14 }, (_, index) => smallFile('f' + index + '.txt')));
      assert.equal(all(page.view(), '.rssh-native-draft-rail .rssh-native-file-card').length, 16, 'and fourteen more make the limit');
      await typeInto(page.editor(), 'see @read'); await settle(260);
      await keyOn(page.editor(), 'Enter');
      assert.equal(page.said().at(-1), '每条消息最多添加 16 个附件。', 'the limit is named, by the app\u2019s notice');
      assert.equal(page.notice(), null, 'and nothing stands in the composer');
      assert.equal(page.editor().value, 'see @read', 'and the mention stays, the file not having been attached');
      assert.equal(all(page.view(), '.rssh-native-draft-rail .rssh-native-file-card').length, 16, 'with still sixteen attached');
    } finally { await page.unmount(); }
  });

  test('files dropped on the composer or pasted into it are attached; a text file too large to paste is attached for upload and that is said once; a folder is refused', async t => {
    const page = await up(t);
    try {
      const event = await dropped(page, [smallFile('a.txt'), smallFile('b.txt')]);
      assert.equal(event.defaultPrevented, true, 'the drop is taken by the composer, not by the page');
      const names = () => all(page.view(), '.rssh-native-draft-rail [aria-label]').map(node => node.getAttribute('aria-label')).join(' | ');
      assert.match(names(), /文件: a\.txt/, 'the files are attached');
      assert.match(names(), /b\.txt/);
      assert.equal(one(page.view(), '.rssh-native-composer-notice'), null, 'with nothing to explain');
      // Removed again: the draft is the person\'s to change.
      await clickOn(all(page.view(), '.rssh-native-draft-rail [aria-label]').find(node => /移除附件: a\.txt/.test(node.getAttribute('aria-label'))));
      assert.doesNotMatch(names(), /a\.txt/, 'and can be removed');
      assert.match(names(), /b\.txt/, 'leaving the others');
      // A text-like file that cannot be pasted in whole is attached to be uploaded instead — said once.
      await dropped(page, [aFile('big.txt', 'x'.repeat(1024 * 1024 + 10))]);
      assert.match(names(), /big\.txt/, 'it is attached');
      assert.match(text(one(page.view(), '.rssh-native-composer-notice:not(.rssh-native-composer-noticeError)')), /^「big\.txt」有 1,?048,?586 B，超过直接贴入消息的上限（1 MiB），已改为上传到远端。$/, 'and the composer says it comes as an upload, naming the file, its size and the limit');
      await typeInto(page.editor(), 'x');
      assert.match(text(one(page.view(), '.rssh-native-composer-notice:not(.rssh-native-composer-noticeError)')), /big\.txt/, 'and stays while the message is written, the file being still on it');
      // Two such files at once.
      await typeInto(page.editor(), '');
      await dropped(page, [aFile('one.txt', 'y'.repeat(1024 * 1024 + 10)), aFile('two.txt', 'z'.repeat(1024 * 1024 + 10))]);
      assert.equal(text(one(page.view(), '.rssh-native-composer-notice:not(.rssh-native-composer-noticeError)')), '2 个文本文件共 2 MiB，超过直接贴入消息的上限（1 MiB），已改为上传到远端。', 'two of them are counted together, as a size that does not read as the limit');
      // Pasted files are attached the same way.
      const paste = await pasted(page, [smallFile('pasted.txt')]);
      assert.equal(paste.defaultPrevented, true, 'the paste is taken by the composer');
      assert.match(names(), /pasted\.txt/);
      // A folder is not a file.
      const folder = await dropped(page, [], { items: [{ webkitGetAsEntry: () => ({ isDirectory: true }) }] });
      assert.equal(folder.defaultPrevented, true);
      assert.equal(page.said().at(-1), '请选择普通文件，不支持目录或无效的文件条目。', 'and is refused, in so many words — by the app\u2019s notice, briefly');
      // An attachment the Agent cannot take is not attached.
      await dropped(page, [aFile('shot.png', 'png', 'image/png')]);
      assert.equal(page.said().at(-1), '当前 Agent 不支持此附件类型。', 'said by the app\u2019s notice, with nothing added');
      assert.equal(page.notice(), null, 'and nothing stands in the composer');
      assert.doesNotMatch(names(), /shot\.png/);
      // What was attached goes with the message — a small text file as its text, a large one as the file the Host stored —
      // and nothing of the composer's own goes with it.
      await typeInto(page.editor(), 'with these'); await keyOn(page.editor(), 'Enter'); await settle(20);
      const prompt = page.the.sent('acpPrompt')[0];
      assert.ok(prompt, 'the message is sent');
      assert.deepEqual(prompt.attachments.map(file => file.name).sort(), ['b.txt', 'big.txt', 'one.txt', 'pasted.txt', 'two.txt'], 'each attachment goes with the message');
      assert.deepEqual(page.the.uploads.map(upload => [upload.sessionId, upload.name]).sort(), [['dsh-1', 'big.txt'], ['dsh-1', 'one.txt'], ['dsh-1', 'two.txt']], 'and each one too large to paste is uploaded first, as this Session\'s');
      const stored = prompt.attachments.filter(file => file.type === 'remote_file');
      assert.deepEqual(stored.map(file => file.name).sort(), ['big.txt', 'one.txt', 'two.txt'], 'as the files the Host stored');
      assert.ok(stored.every(file => /^sha256:[0-9a-f]{64}$/.test(file.version) && file.size > 1024 * 1024 && file.remotePath.startsWith('/work/app/')), 'each named by the version and the place the Host confirmed');
      const small = prompt.attachments.find(file => file.name === 'b.txt');
      assert.deepEqual(Object.keys(small).sort(), ['mimeType', 'name', 'text'], 'while a small text file goes as its text, and nothing else of the composer\'s');
      assert.equal(small.text, 'note');
    } finally { await page.unmount(); }
  });

  test('a permission the Agent asks for and a question it puts are answered where they are drawn, and what is sent is the answer; a refusal is said', async t => {
    const permission = { requestId: 'p1', tool: { name: 'Bash', title: 'npm test', toolCallId: 'c1', locations: [{ path: 'package.json' }] },
      options: [{ optionId: 'allow', name: '允许一次', kind: 'allow_once' }, { optionId: 'reject', name: '拒绝', kind: 'reject_once' }] };
    const question = { requestId: 'q1', message: 'Which file should hold the notes?', requestedSchema: { type: 'object', properties: { name: { type: 'string', title: 'File' }, keep: { type: 'boolean', title: 'Keep the old one' } }, required: ['name'] } };
    let held = null;
    const page = await up(t, { snapshot: agent({ pendingPermissions: [permission], pendingElicitations: [question] }),
      answered: { acpPermission: args => held ? held.promise : { ok: true, session: agent({ pendingElicitations: [question] }) },
        acpElicitation: () => ({ ok: true, session: agent() }) } });
    try {
      const approval = () => one(page.view(), '.rssh-approval'), asked = () => one(page.view(), '.ra-acp-perm');
      const composer = () => one(page.view(), '.rssh-native-composer-stack');
      assert.ok(approval() && asked(), 'a permission request and a question are each drawn in place');
      assert.equal(one(page.view(), '.rssh-approval-seat .rssh-approval'), approval(), 'the request takes the composer\u2019s place, as an approval takes over the app\u2019s composer');
      assert.equal(composer().hidden, true, 'and the composer under it is hidden, not taken away');
      assert.equal(approval().getAttribute('aria-busy'), 'false');
      assert.match(text(one(approval(), '.rssh-approval-strip')), /^等待审批$/, 'the strip says what waits');
      assert.equal(text(one(approval(), '.rssh-approval-headline')), 'npm test', 'the reason the Agent gave is the headline, once');
      assert.deepEqual(all(approval(), '.ra-acp-loc').map(text), ['package.json'], 'and where it acts');
      assert.deepEqual(all(approval(), '.rssh-approval-actions button').map(text), ['拒绝', '允许一次'], 'the app\u2019s refusal before the grant; the Agent\u2019s option names are not shown');
      assert.equal(text(asked()), 'Which file should hold the notes?File *Keep the old one提交回答拒绝回答', 'the question stays above, with its fields and both ways to answer');
      assert.equal(buttonNamed(asked(), '提交回答').disabled, true, 'a required field empty: it cannot be answered yet');
      // While one answer is on its way, nothing can be answered twice.
      held = deferred();
      await clickOn(buttonNamed(approval(), '允许一次'));
      assert.deepEqual(page.the.sent('acpPermission'), [{ id: 'acp-1', dshSessionId: 'dsh-1', requestId: 'p1', optionId: 'allow' }], 'answering sends the Agent the option that was chosen');
      for (const button of all(approval(), 'button')) assert.equal(button.disabled, true, 'the request\'s buttons wait');
      assert.equal(approval().getAttribute('aria-busy'), 'true', 'and the card says its answer is on its way');
      assert.equal(buttonNamed(asked(), '拒绝回答').disabled, false, 'while the question, whose own answer is not on its way, can still be answered');
      held.resolve({ ok: true, session: agent({ pendingPermissions: [], pendingElicitations: [question] }) }); held = null; await settle();
      assert.equal(one(page.view(), '.rssh-approval'), null, 'once the Agent reports the request settled, its card is gone');
      assert.equal(composer().hidden, false, 'and the composer is back');
      assert.equal(buttonNamed(asked(), '拒绝回答').disabled, false, 'and the question can be answered');
      // The question: filled in, then answered.
      await typeInto(one(asked(), 'input[type="text"]'), 'notes.md');
      await clickOn(one(asked(), 'input[type="checkbox"]'));
      assert.equal(buttonNamed(asked(), '提交回答').disabled, false, 'with the required field filled');
      await clickOn(buttonNamed(asked(), '提交回答')); await settle();
      assert.deepEqual(page.the.sent('acpElicitation'), [{ id: 'acp-1', dshSessionId: 'dsh-1', requestId: 'q1', action: 'accept', content: { name: 'notes.md', keep: true } }], 'the answer carries what was filled in');
      assert.equal(one(page.view(), '.ra-acp-perm'), null, 'and no card remains once both are settled');
      assert.ok(page.notice() === null, 'nothing failed on the way');
      // Until the Host's record of the answer arrives, the page holds nothing of it: the bubble is drawn from the journal alone since 3.0.0-rc.151.
      assert.equal(one(page.view(), '.rssh-question-answer'), null, 'no bubble from what the page submitted');
      // The Host records the answer with the fields its journal keeps — never a password field, never one of unknown type (lib/acp.js) — and the
      // record is drawn as the user\u2019s own message, in the user\u2019s bubble, from the record and nothing else (DSH 0.3.0-rc.1 QuestionReplyView.tsx).
      await page.the.live(event(1, { type: 'elicitation_resolved', requestId: 'q1', action: 'accept', content: { name: 'notes.md', keep: true } }));
      const answered = one(page.view(), '.rssh-question-answer');
      assert.ok(answered, 'the answer is drawn in the transcript, where the record of it stands');
      assert.ok(one(answered, '.rssh-native-user-bubble[data-message-bubble]'), 'in the bubble of the user\u2019s own message');
      assert.equal(answered.getAttribute('aria-label'), '问题与回答');
      assert.deepEqual(all(answered, 'dt').map(text), ['File', 'Keep the old one'], 'each field of the question above what was answered');
      assert.deepEqual(all(answered, 'dd').map(text), ['notes.md', '是']);
      assert.equal(one(page.view(), '.rssh-flow-notice'), null, 'and not as a line of the flow besides');
    } finally { await page.unmount(); }
    // Dismissing a request with no answer option is an answer too; declining a question is; and a refusal to take either is said.
    const dismissable = { ...permission, options: [] };
    const next = await up(t, { snapshot: agent({ pendingPermissions: [dismissable], pendingElicitations: [question] }),
      answered: { acpPermission: () => refusal('agent_gone', 'The Agent is no longer running'), acpElicitation: args => ({ ok: true, session: agent({ pendingPermissions: [], pendingElicitations: [] }) }) } });
    try {
      await clickOn(buttonNamed(one(next.view(), '.rssh-approval'), '拒绝'));
      assert.deepEqual(next.the.sent('acpPermission'), [{ id: 'acp-1', dshSessionId: 'dsh-1', requestId: 'p1', cancelled: true }], 'dismissing tells the Agent the request was cancelled');
      await settle();
      assert.equal(text(next.notice()), 'The Agent is no longer running', 'a refusal is said where the answer was given');
      assert.equal(one(next.view(), '.rssh-approval-seat .rssh-native-composer-noticeError'), next.notice(), 'in the composer\u2019s place, above the card that is still waiting');
      await clickOn(buttonNamed(one(next.view(), '.ra-acp-perm'), '拒绝回答')); await settle();
      assert.deepEqual(next.the.sent('acpElicitation'), [{ id: 'acp-1', dshSessionId: 'dsh-1', requestId: 'q1', action: 'decline' }], 'declining is an answer too');
      assert.equal(one(next.view(), '.rssh-question-answer'), null, 'a declined question is not an answer: nothing is drawn for it');
    } finally { await next.unmount(); }
    // Read back from the Host\u2019s journal — which keeps no form answers (lib/acp.js: they can hold credentials) — an answered question is the
    // line of the flow it always was: nothing is invented for the bubble that is no longer there to fill.
    // The events as the Host's journal replays them: the question, then its resolution without what was answered.
    const replayed = await up(t);
    try {
      await replayed.the.live(event(1, { type: 'elicitation', requestId: 'q9', message: 'Which?', requestedSchema: { type: 'object', properties: { name: { type: 'string' } } } }),
        event(2, { type: 'elicitation_resolved', requestId: 'q9', action: 'accept' }));
      assert.equal(text(one(replayed.view(), '.rssh-flow-notice')), '提问已处理', 'the record of an answer, read back, says the question was handled');
      assert.equal(one(replayed.view(), '.rssh-question-answer'), null, 'and draws no answer it does not have');
    } finally { await replayed.unmount(); }
  });

  test('a question the Agent puts as choices takes over the composer as the app\u2019s own question card: recommended options, custom text, paging, skip declines, and a refused answer is said in that seat', async t => {
    const question = { requestId: 'q-native', message: '两张新的能力全图用哪种方式给你看？', requestedSchema: { type: 'object', required: ['question_0', 'question_1'], properties: {
      question_0: { type: 'string', title: '查看方式', oneOf: [
        { const: 'feishu', title: '飞书新文档 (Recommended)', description: '在飞书里新建一篇文档' },
        { const: 'self', title: '我自己打开文件', description: '直接打开本地文件' } ] },
      question_0_custom: { type: 'string', title: 'Other', description: 'Type your own answer, or add a note to the option you chose above (optional).' },
      question_1: { type: 'array', title: '还要什么', items: { anyOf: [{ const: 'dark', title: '深色终端风' }, { const: 'metro', title: '地铁线路图风 （推荐）' }] } },
      question_1_custom: { type: 'string', title: 'Other' },
    } } };
    const page = await up(t, { snapshot: agent({ pendingElicitations: [question] }), answered: { acpElicitation: () => ({ ok: true, session: agent() }) } });
    const seat = () => one(page.view(), '.rssh-question-seat'), card = () => one(seat(), '.rssh-question-card');
    const footer = label => all(card(), '.rssh-question-footerActions button').find(button => button.textContent.trim() === label);
    try {
      assert.ok(seat() && card(), 'the question is drawn where the composer is');
      assert.equal(one(page.view(), '.ra-acp-perm'), null, 'the old orange bordered form is not drawn for a question the native card can carry');
      assert.equal(one(page.view(), '.rssh-approval'), null);
      assert.equal(one(page.view(), '.rssh-native-composer-stack').hidden, true, 'the composer is kept mounted under the question card, hidden');
      assert.ok(page.editor(), 'the composer\u2019s textarea is still in the page, hidden under the card');
      assert.equal(text(one(card(), '.rssh-question-eyebrow')), '查看方式');
      assert.equal(text(one(card(), '.rssh-question-title')), '两张新的能力全图用哪种方式给你看？');
      assert.deepEqual(all(card(), '.rssh-question-option').map(option => option.getAttribute('aria-label')), ['飞书新文档', '我自己打开文件']);
      assert.deepEqual(all(card(), '.rssh-question-badge').map(text), ['推荐'], 'the app\u2019s recommendation badge, not the label suffix');
      assert.equal(one(card(), '.rssh-question-option').getAttribute('aria-checked'), 'true', 'the recommended option starts selected');
      assert.equal(one(card(), '.rssh-question-progress').textContent, '1 / 2');
      assert.equal(footer('下一题').disabled, false); assert.equal(footer('跳过').disabled, false);
      assert.equal(one(card(), 'textarea').placeholder, '输入你的答案');
      // A single-select choice moves on; the multi-select keeps its choice and the custom note goes under its own field.
      await clickOn(all(card(), '.rssh-question-option')[1]);
      assert.equal(one(card(), '.rssh-question-progress').textContent, '2 / 2');
      assert.equal(text(one(card(), '.rssh-question-eyebrow')), '还要什么');
      assert.deepEqual(all(card(), '.rssh-question-option').map(option => option.getAttribute('role')), ['checkbox', 'checkbox']);
      assert.deepEqual(all(card(), '.rssh-question-option').map(option => option.getAttribute('aria-checked')), ['false', 'true']);
      await clickOn(all(card(), '.rssh-question-option')[0]);
      await typeInto(one(card(), 'textarea'), '多给我一张');
      assert.equal(footer('提交').disabled, false);
      await clickOn(footer('提交')); await settle();
      assert.deepEqual(page.the.sent('acpElicitation'), [{ id: 'acp-1', dshSessionId: 'dsh-1', requestId: 'q-native', action: 'accept',
        content: { question_0: 'self', question_1: ['metro', 'dark'], question_1_custom: '多给我一张' } }], 'the answer is sent as the schema\u2019s fields, under their own keys');
      assert.equal(one(page.view(), '.rssh-question-seat'), null, 'once the Host reports the question settled the seat is gone');
      assert.equal(one(page.view(), '.rssh-native-composer-stack').hidden, false, 'and the composer is back');
      assert.ok(page.notice() === null, 'nothing failed on the way');
    } finally { await page.unmount(); }
    // 跳过 sends the ACP decline; a refusal is said in the question\u2019s seat, above the card that is still waiting.
    const skipped = await up(t, { snapshot: agent({ pendingElicitations: [question] }), answered: { acpElicitation: () => ({ ok: true, session: agent() }) } });
    try {
      const card = one(skipped.view(), '.rssh-question-card');
      await clickOn(all(card, '.rssh-question-footerActions button').find(button => button.textContent.trim() === '跳过')); await settle();
      assert.deepEqual(skipped.the.sent('acpElicitation'), [{ id: 'acp-1', dshSessionId: 'dsh-1', requestId: 'q-native', action: 'decline' }], 'skipping declares the whole question instead of sending an incomplete answer');
      assert.equal(one(skipped.view(), '.rssh-question-seat'), null); assert.equal(one(skipped.view(), '.rssh-native-composer-stack').hidden, false);
    } finally { await skipped.unmount(); }
    const failed = await up(t, { snapshot: agent({ pendingElicitations: [question] }), answered: { acpElicitation: () => refusal('elicitation_not_found', 'Elicitation not pending') } });
    try {
      const card = one(failed.view(), '.rssh-question-card');
      await clickOn(all(card, '.rssh-question-headerActions button').find(button => button.getAttribute('aria-label') === '放弃整组问题')); await settle();
      assert.deepEqual(failed.the.sent('acpElicitation'), [{ id: 'acp-1', dshSessionId: 'dsh-1', requestId: 'q-native', action: 'decline' }], 'the dismiss button sends the same decline');
      assert.equal(one(failed.view(), '.rssh-native-composer-noticeError').textContent, 'Elicitation not pending', 'a refusal is said where the answer was given');
      assert.ok(one(failed.view(), '.rssh-question-seat .rssh-native-composer-noticeError'), 'in the question\u2019s seat above the card');
      assert.equal(all(failed.view(), '.rssh-native-composer-noticeError').length, 1, 'once, not again in the hidden composer');
      assert.ok(one(failed.view(), '.rssh-question-card'), 'the card is still there, waiting');
      assert.equal(one(failed.view(), '.rssh-native-composer-stack').hidden, true);
    } finally { await failed.unmount(); }
    // The generic form (not readable as the app\u2019s question flow) keeps its place above the composer and leaves the composer usable.
    const generic = await up(t, { snapshot: agent({ pendingElicitations: [{ requestId: 'q-form', message: 'Tell me', requestedSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } }] }) });
    try {
      assert.ok(one(generic.view(), '.ra-acp-perm'), 'a plain text form is still the plugin\u2019s generic form');
      assert.equal(one(generic.view(), '.rssh-question-seat'), null);
      assert.equal(one(generic.view(), '.rssh-native-composer-stack').hidden, false, 'and it does not take the composer away');
    } finally { await generic.unmount(); }
    // A permission request and a question may wait at once: each is drawn in its own seat and the composer stays hidden until both settle.
    const permission = { requestId: 'p-both', tool: { name: 'Bash', title: 'npm test' }, options: [{ optionId: 'allow', name: '允许一次', kind: 'allow_once' }, { optionId: 'reject', name: '拒绝', kind: 'reject_once' }] };
    const both = await up(t, { snapshot: agent({ pendingPermissions: [permission], pendingElicitations: [question] }) });
    try {
      assert.ok(one(both.view(), '.rssh-approval-seat .rssh-approval') && one(both.view(), '.rssh-question-seat .rssh-question-card'), 'both cards are drawn in the composer\u2019s place');
      assert.equal(one(both.view(), '.rssh-native-composer-stack').hidden, true);
      assert.equal(one(both.view(), '.rssh-native-composer-noticeError'), null);
    } finally { await both.unmount(); }
  });


  test('a Codex question takes over the composer with the native card, not the generic form', async t => {
    const request = { requestId: 'q-codex', message: 'Codex needs your input to continue.', requestedSchema: { type: 'object', required: ['deliverable'], properties: {
      deliverable: { type: 'string', title: '你希望最终交付物是什么形式？', description: '交付形式',
        oneOf: [
          { const: '调研报告 (Recommended)', title: '调研报告 (Recommended)', description: '输出结构化中文报告' },
          { const: '演示文稿', title: '演示文稿', description: '按汇报节奏组织' } ],
        _meta: { codex: { isOther: true } } },
      deliverable_note: { type: 'string', title: 'Additional answer or note',
        _meta: { codex: { questionId: 'deliverable', role: 'user_note' }, _askUserQuestionCustomAnswer: true } },
    } } };
    const page = await up(t, { snapshot: agent({ pendingElicitations: [request] }), answered: { acpElicitation: () => ({ ok: true, session: agent() }) } });
    try {
      const seat = () => one(page.view(), '.rssh-question-seat'), card = () => one(seat(), '.rssh-question-card');
      assert.ok(card(), 'the Codex elicitation is drawn as the native question card');
      assert.equal(one(page.view(), '.ra-acp-perm'), null, 'the old orange bordered form is not drawn');
      assert.equal(text(one(card(), '.rssh-question-eyebrow')), '交付形式');
      assert.equal(text(one(card(), '.rssh-question-title')), '你希望最终交付物是什么形式？');
      assert.ok(!text(card()).includes('Codex needs your input to continue.'), 'the generic ACP message is not shown as the question');
      assert.equal(all(card(), '.rssh-question-option').length, 2);
      assert.equal(one(card(), '.rssh-question-option').getAttribute('aria-checked'), 'true', 'the recommended option is preselected');
      assert.equal(one(page.view(), '.rssh-native-composer-stack').hidden, true, 'the composer is hidden under the question card');
      await clickOn(one(card(), '.rssh-question-option'));
      await clickOn(all(card(), '.rssh-question-footerActions button').find(button => button.textContent.trim() === '提交')); await settle();
      assert.deepEqual(page.the.sent('acpElicitation'), [{ id: 'acp-1', dshSessionId: 'dsh-1', requestId: 'q-codex', action: 'accept',
        content: { deliverable: '调研报告 (Recommended)' } }], 'the schema const value is sent');
      assert.equal(one(page.view(), '.rssh-question-seat'), null);
      assert.equal(one(page.view(), '.rssh-native-composer-stack').hidden, false, 'and the composer comes back');
    } finally { await page.unmount(); }
  });

  test('follow-ups the Agent suggests are offered under an idle conversation, and only those that are plain text; one fills the composer', async t => {
    const suggestions = [{ text: 'Run the tests', content: [{ type: 'text', text: 'Run the tests' }] }, { text: '', content: [] }, { text: 'Look at this', content: [{ type: 'image', source: {} }] }];
    const page = await up(t);
    try {
      await page.the.live(event(1, { type: 'suggestions', suggestions }));
      const offered = () => all(page.view(), '.ra-acp-suggestions button');
      assert.equal(one(page.view(), '.ra-acp-suggestions').getAttribute('aria-label'), '接下来可以');
      assert.equal(one(page.view(), '.ra-acp-suggestions').getAttribute('role'), 'group');
      const label = one(page.view(), '.ra-acp-suggestions .rssh-suggestions-label');
      assert.equal(text(label), '接下来可以', 'the row says what these follow-ups are instead of showing bare text above the composer');
      assert.ok(one(label, 'svg'), 'with a visible suggestion mark');
      assert.deepEqual(offered().map(text), ['Run the tests'], 'a suggestion that is plain text is offered; one with no text, or with more than text, is not guessed at');
      assert.ok(offered()[0].className.includes('rssh-suggestion'), 'the suggestion is a recognizable capsule');
      assert.equal(one(offered()[0], 'svg'), null, 'no leading icon: the capsule itself is the affordance');
      assert.equal(offered()[0].title, 'Run the tests\n填入输入框', 'its hover text says the suggestion and that it fills the composer');
      assert.equal(offered()[0].getAttribute('aria-label'), 'Run the tests · 填入输入框');
      await clickOn(offered()[0]);
      assert.equal(page.editor().value, 'Run the tests', 'choosing one writes it into the composer, to be sent or edited');
      assert.equal(document.activeElement, page.editor(), 'focus lands in the editor so it can be edited or sent');
      await keyOn(page.editor(), 'Enter');
      assert.equal(page.the.sent('acpPrompt')[0].text, 'Run the tests', 'and sent as written');
      await answerTurn(page, 'Run the tests', 'All 12 pass');
      await page.the.live(event(7, { type: 'turn_start' }));
      assert.ok(one(page.view(), '.ra-acp-suggestions') === null, 'while the Agent is working, none is offered');
    } finally { await page.unmount(); }
  });

  test('several follow-ups render in order and a long one keeps its full text for hover and fill', async t => {
    const long = '检查并说明这次改动中所有受影响的会话类型、工具调用、后台任务与后续建议的边界情况，并把结论写进提交说明和发布说明里，让下一次发布可以直接复用。';
    const suggestions = [
      { text: 'Run the tests', content: [{ type: 'text', text: 'Run the tests' }] },
      { text: long, content: [{ type: 'text', text: long }] },
      { text: 'Install dependencies', content: [{ type: 'text', text: 'Install dependencies' }] },
    ];
    const page = await up(t);
    try {
      await page.the.live(event(1, { type: 'suggestions', suggestions }));
      const offered = all(page.view(), '.ra-acp-suggestions button');
      assert.deepEqual(offered.map(text), ['Run the tests', long, 'Install dependencies'], 'every plain-text follow-up is offered, in the Agent\u2019s order');
      assert.ok(offered.every(button => button.className.includes('rssh-suggestion')));
      assert.equal(all(page.view(), '.ra-acp-suggestions button svg').length, 0, 'none has a leading plus icon');
      assert.equal(offered[1].title, long + '\n填入输入框', 'the long suggestion keeps its full hover text');
      assert.equal(offered[1].getAttribute('aria-label'), long + ' · 填入输入框', 'and its full accessible name');
      await clickOn(offered[1]);
      assert.equal(page.editor().value, long, 'the full suggestion, not its truncated capsule label, fills the composer');
      assert.equal(document.activeElement, page.editor(), 'focus lands in the editor');
    } finally { await page.unmount(); }
  });

  test('a tray whose follow-ups overflow two rows offers an explicit show-all and collapse control', async t => {
    const suggestions = Array.from({ length: 6 }, (_, index) => {
      const text = `Follow-up ${index + 1}: check the affected sessions and tools`;
      return { text, content: [{ type: 'text', text }] };
    });
    const page = await up(t);
    try {
      await page.the.live(event(1, { type: 'suggestions', suggestions }));
      const tray = () => one(page.view(), '.rssh-suggestions-list');
      const toggle = () => one(page.view(), '.rssh-suggestions-toggle');
      const offers = () => all(tray(), '.rssh-suggestion');
      assert.equal(offers().length, suggestions.length, 'all follow-ups stay in the DOM, none are dropped');
      assert.equal(toggle(), null, 'while everything fits, there is no expand control');
      // The mock DOM has no layout; give the collapsed list two rows of visible height and more content below.
      tray().clientHeight = 62; tray().scrollHeight = 140;
      await act(async () => { resized(tray()); });
      assert.ok(toggle(), 'overflowing suggestions announce a way to see the rest');
      assert.equal(toggle().getAttribute('aria-expanded'), 'false');
      assert.equal(text(toggle()), '展开全部');
      await clickOn(toggle());
      assert.equal(tray().getAttribute('data-expanded'), 'true');
      assert.equal(toggle().getAttribute('aria-expanded'), 'true');
      assert.equal(text(toggle()), '收起');
      await clickOn(toggle());
      assert.equal(tray().getAttribute('data-expanded'), null);
      assert.equal(toggle().getAttribute('aria-expanded'), 'false');
      assert.equal(text(toggle()), '展开全部');
      tray().scrollHeight = 50;
      await act(async () => { resized(tray()); });
      assert.equal(toggle(), null, 'when a wider tray fits them again, the control goes away');
    } finally { await page.unmount(); }
  });

  test('a conversation without a message yet shows in the middle of its area what was settled when it was started — its Agent, its directory and its permission — and no longer the sentence about what could be done there; the first message takes it away', async t => {
    const config = { modes: { currentModeId: 'acceptEdits', availableModes: [{ id: 'plan', name: 'Plan' }, { id: 'acceptEdits', name: 'Accept edits' }] },
      models: { configId: 'model', currentValue: 'm1', options: [{ value: 'm1', name: 'Model One' }] } };
    const page = await up(t, { snapshot: agent({ config }) });
    try {
      const hero = () => one(page.view(), '[data-empty-hero]');
      assert.ok(hero(), 'the block stands in the transcript, as the sentence did');
      assert.ok(hero().closest('.rssh-transcript-column'), 'inside the transcript column');
      assert.equal(text(one(hero(), '.rssh-hero-headline')), 'Claude Code', 'the Agent the conversation runs, by its name');
      assert.ok(one(hero(), '.rssh-hero-mark .rssh-agent-mark'), 'with its own mark');
      assert.deepEqual(all(hero(), '.rssh-hero-chip').map(text), ['/work/app', 'Accept edits'], 'and under it the directory it works in and the permission, as the Agent names the mode it is in');
      assert.deepEqual(all(hero(), '.rssh-hero-chip').map(node => node.getAttribute('aria-label')), ['远端工作区: /work/app', '权限: Accept edits'], 'each named for what cannot see its glyph');
      assert.deepEqual(all(hero(), 'button'), [], 'and nothing in it is a control: the workspace and the Agent are fixed once the conversation is started');
      const said = text(hero());
      for (const word of ['Model One', '发送消息', '命令面板', '预览版', '探索未至之境']) assert.ok(!said.includes(word), `neither the model nor 「${word}」: nothing is drawn that was not settled for this conversation`);
      assert.equal(one(page.view(), '.ra-acp-empty-state'), null, 'and the sentence that stood here is gone');
      // The composer's own seat names the same mode, as the control that changes it.
      assert.equal(one(page.view(), '.rssh-permission-select').getAttribute('aria-label'), '模式: Accept edits');
      // The mode the Agent reports is the one drawn: a change of mode changes the block with the seat.
      page.the.answer('acpSetMode', () => ({ ok: true, session: agent({ config: { ...config, modes: { ...config.modes, currentModeId: 'plan' } } }) }));
      await clickOn(one(page.view(), '.rssh-permission-select')); await clickOn(one(page.container, '[data-menu-item-id="plan"]')); await settle();
      assert.equal(all(hero(), '.rssh-hero-chip').map(text)[1], 'Plan', 'the block follows what the Agent then reports');
      // The first message takes the block away.
      await typeInto(page.editor(), 'Hello'); await keyOn(page.editor(), 'Enter'); await answerTurn(page, 'Hello', 'Hi there');
      assert.equal(hero(), null, 'once the conversation has a message');
    } finally { await page.unmount(); }
    // An Agent that reports no mode keeps a policy of its own: named as the start form named the permission chosen for it.
    const pi = await up(t, { backend: session({ backend: { type: 'pi', permission: 'default' } }), snapshot: agent({ agent: 'pi' }) });
    try {
      assert.equal(text(one(pi.view(), '.rssh-hero-headline')), 'Pi');
      assert.deepEqual(all(pi.view(), '.rssh-hero-chip').map(text), ['/work/app', 'Pi 自主工具策略']);
      assert.equal(one(pi.view(), '.rssh-permission-select'), null, 'while the composer, as before, offers no mode for it');
    } finally { await pi.unmount(); }
    // Nothing is drawn in the middle before the conversation is connected, nor while a turn runs without a message on the page.
    const waiting = await open(t);
    try {
      await settle();
      assert.equal(connected(waiting), false, 'the subscription has not answered yet');
      assert.equal(one(waiting.view(), '[data-empty-hero]'), null, 'and nothing stands in the middle');
      await untilConnected(waiting);
      assert.ok(one(waiting.view(), '[data-empty-hero]'), 'until it has');
    } finally { await waiting.unmount(); }
    const running = await up(t, { snapshot: agent({ busy: true }) });
    try { assert.equal(one(running.view(), '[data-empty-hero]'), null, 'a running turn has no block, as it had no sentence'); }
    finally { await running.unmount(); }
    // A Session that ended elsewhere with no message runs nothing, and the block names nothing.
    const ended = await up(t);
    try {
      await ended.the.live(event(1, { type: 'session', session: { status: 'closed' } }));
      assert.equal(one(ended.view(), '[data-empty-hero]'), null, 'the bar alone says what became of it');
    } finally { await ended.unmount(); }
  });

  test('text selected in the conversation can be quoted into the composer or asked about in the side chat, from one toolbar that stays inside the window', async t => {
    const earlier = [event(1, { type: 'user_message', requestId: 'r0', text: 'Why?' }), event(2, { type: 'text', messageId: 'm0', text: 'The login page is in src/login.js' }), event(3, { type: 'stop', stopReason: 'end_turn', busy: false })];
    let accepts = true;
    const page = await up(t, { props: { askInSideChat: value => { page.sideChat.push(value); return accepts; } },
      answered: { acpEvents: { ok: true, events: earlier, cursor: { generation: 'g1', seq: 3 }, oldestSeq: 1, hasEarlier: false, session: agent({ cursor: { generation: 'g1', seq: 3 } }) } } });
    try {
      const toolbar = () => one(page.container, '.rssh-quote-selection');
      const select = async (node, box) => {
        const range = document.createRange(); range.selectNodeContents(node);
        const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
        if (box) placeRange(range, ...box);
        await use(document, new window.MouseEvent('mouseup', { bubbles: true }));
        return range;
      };
      assert.ok(toolbar() === null, 'nothing is offered while nothing is selected');
      const passage = () => one(one(page.view(), '[data-flow-kind="assistant"]'), 'p');
      await select(passage(), [40, 300, 120, 18]);
      assert.ok(toolbar(), 'selecting text in the conversation offers what can be done with it');
      assert.equal(toolbar().getAttribute('role'), 'toolbar');
      assert.equal(toolbar().getAttribute('aria-label'), '针对选中文字的操作');
      assert.deepEqual(all(toolbar(), 'button').map(text), ['引用文本', '在侧边聊天中提问']);
      assert.equal(toolbar().style.left, '130px', 'the toolbar is kept away from the window\'s edge');
      assert.equal(toolbar().style.top, '258px', 'and floats above the selection');
      // Quoting it.
      await clickOn(buttonNamed(toolbar(), '引用文本'));
      assert.equal(text(one(page.view(), '.rssh-native-composer-quoteText')), 'The login page is in src/login.js', 'the passage is quoted in the composer');
      assert.ok(toolbar() === null, 'the toolbar goes with the selection');
      assert.equal(window.getSelection().toString(), '', 'which is cleared');
      await flushFrames();
      assert.equal(document.activeElement, page.editor(), 'and the editor has the focus again, ready to write around the quote');
      await typeInto(page.editor(), 'explain this'); await keyOn(page.editor(), 'Enter');
      assert.equal(page.the.sent('acpPrompt')[0].text, '> The login page is in src/login.js\n\nexplain this', 'the message carries the passage as a quotation, then what was written');
      await clickOn(buttonLabelled(one(page.view(), '.rssh-native-composer-quote'), '移除引用'));
      assert.ok(one(page.view(), '.rssh-native-composer-quote') === null, 'a quote can be removed again before sending');
      await answerTurn(page, 'x', 'Sure');
      // Asking about it beside the conversation.
      await select(passage(), [500, 300, 120, 18]);
      await clickOn(buttonNamed(toolbar(), '在侧边聊天中提问'));
      assert.deepEqual(page.sideChat, ['The login page is in src/login.js'], 'the passage is handed to the side chat');
      assert.ok(toolbar() === null && window.getSelection().toString() === '', 'and the selection is let go');
      accepts = false;
      await select(passage(), [500, 300, 120, 18]);
      await clickOn(buttonNamed(toolbar(), '在侧边聊天中提问'));
      assert.ok(toolbar(), 'when there is no side chat to ask, the toolbar stays');
      await use(window, new window.Event('scroll'));
      assert.ok(toolbar() === null, 'and scrolling takes it away');
      // A word within one line of text, as by a double-click.
      const word = async () => { const range = document.createRange(), node = passage().firstChild; range.setStart(node, 4); range.setEnd(node, 9);
        const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); placeRange(range, 60, 300, 40, 18);
        await use(document, new window.MouseEvent('mouseup', { bubbles: true })); };
      await word();
      assert.ok(toolbar(), 'selecting a word inside one line offers the toolbar as well');
      assert.equal(window.getSelection().toString(), 'login');
      assert.equal(toolbar().style.left, '130px', 'kept inside the window');
      assert.equal(toolbar().style.top, '258px', 'and floating above the word');
      await clickOn(buttonNamed(toolbar(), '引用文本'));
      assert.equal(text(one(page.view(), '.rssh-native-composer-quoteText')), 'login', 'with the word, and only the word, quoted');
      await clickOn(buttonLabelled(one(page.view(), '.rssh-native-composer-quote'), '移除引用'));
      // What is not a passage of the conversation.
      await select(page.editor());
      assert.ok(toolbar() === null, 'text selected in the composer is not quoted into itself');
      await select(passage(), [300, 300, 120, 18]);
      assert.ok(toolbar(), 'the toolbar is back for the conversation');
      const collapsed = document.createRange(); collapsed.setStart(passage(), 0); collapsed.collapse(true);
      const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(collapsed);
      await use(document, new window.MouseEvent('mouseup', { bubbles: true }));
      assert.ok(toolbar() === null, 'a caret is no selection');
      await select(passage(), [0, 0, 0, 0]);
      assert.ok(toolbar() === null, 'and a selection with no place on the page offers nothing');
    } finally { await page.unmount(); }
  });

  test('the activity pill reads the Host’s observed step statistics, asked for when the page opens and withheld until the answer', async t => {
    const asked = deferred();
    const loaded = [event(31, { type: 'turn_start', turnId: 't4' }), event(32, { type: 'user_message', requestId: 'r4', text: 'Latest', turnId: 't4' }), event(33, { type: 'text', messageId: 'm4', text: 'Latest answer', turnId: 't4' }), event(34, { type: 'stop', turnId: 't4', stopReason: 'end_turn', busy: false })];
    const page = await up(t, { answered: { acpSessionMetrics: () => asked.promise,
      acpEvents: { ok: true, events: loaded, cursor: { generation: 'g1', seq: 34 }, oldestSeq: 31, hasEarlier: true, session: agent({ cursor: { generation: 'g1', seq: 34 } }) } } });
    try {
      const pill = () => one(page.view(), '[data-composer-stat="activity"]');
      assert.deepEqual(page.the.sent('acpSessionMetrics'), [{ id: 'acp-1', dshSessionId: 'dsh-1' }], 'the Host is asked for the whole Session’s step statistics');
      assert.ok(pill() === null, 'until it answers, no count is shown: a count of the loaded page would be a wrong one, not a smaller truth');
      asked.resolve({ ok: true, state: 'ready', metrics: { turns: 4, steps: 12, llmMs: 3000, toolMs: 2000, ttft: { count: 3, averageMs: 1000 }, tps: 42.25 } }); await settle();
      assert.match(pill().getAttribute('aria-label'), /4 轮 12 步/, 'then the whole Session is counted in the native turns-and-steps form');
      assert.match(pill().getAttribute('aria-label'), /42 tok\/s/, 'with the whole-Session speed when measured');
      // A turn starting or settling asks for the new whole again.
      await page.the.live(event(35, { type: 'turn_start' }));
      assert.equal(page.the.sent('acpSessionMetrics').length, 2, 'and a turn beginning asks afresh');
    } finally { await page.unmount(); }
    for (const answer of [refusal('asleep', 'the Host is busy'), { ok: true, state: 'ready', metrics: { turns: 4, steps: 12 } }, { ok: true, state: 'unavailable' }]) {
      const failed = await up(t, { answered: { acpSessionMetrics: answer, acpEvents: { ok: true, events: loaded, cursor: { generation: 'g1', seq: 34 }, oldestSeq: 31, hasEarlier: true, session: agent({ cursor: { generation: 'g1', seq: 34 } }) } } });
      try { assert.ok(one(failed.view(), '[data-composer-stat="activity"]') === null, 'an answer that cannot be read leaves the count out, rather than partly right'); }
      finally { await failed.unmount(); }
    }
  });

  // The journal of the owner's case, without its content (tests/fixtures/long-turn-journal.json): three short turns, then one that
  // had written 133,541 records when a command was running. A page opened on its end loads the newest 2,000 records, and among them
  // there is no `turn_start`. `startAt` is the turn's first record on the test's clock.
  const reopenedJournal = startAt => {
    const journal = longTurnJournal({ sessionId: 'native-acp', generation: 'g1', ...(startAt === undefined ? {} : { startAt }) });
    const events = tailPage(journal.events), last = events.at(-1).seq;
    return { journal, events, last,
      // What the Host reports of the Session's turns: its boundary records, as `acpTurnBoundaries` projects them.
      boundaries: journal.events.filter(record => ['turn_start', 'stop', 'compaction'].includes(record.type)),
      page: { ok: true, events, cursor: { generation: 'g1', seq: last }, oldestSeq: events[0].seq, hasEarlier: true, session: agent({ busy: true, cursor: { generation: 'g1', seq: last } }) } };
  };
  // The clock moved by hand, as tests/coverage-client-views-f.test.mjs moves the line's: what the page reads for now, and the intervals it asks for.
  async function withClock(t, run) {
    const real = { now: Date.now, set: globalThis.setInterval, clear: globalThis.clearInterval }, timers = new Map(); let id = 0, now = Date.now();
    Date.now = () => now;
    globalThis.setInterval = (fn, ms) => { const key = ++id; timers.set(key, { fn, ms }); return key; };
    globalThis.clearInterval = key => { timers.delete(key); };
    t.after(() => { Date.now = real.now; globalThis.setInterval = real.set; globalThis.clearInterval = real.clear; });
    await run({ timers, now: () => now, advance: ms => { now += ms; }, strike: () => act(async () => { for (const { fn } of [...timers.values()]) fn(); }) });
  }

  test('a conversation reopened while a turn far longer than one page runs says no time until the Host’s record of turns is at hand; then the running line names the running call and the time since the start the Host recorded, and moves on each tick', async t => {
    await withClock(t, async clock => {
      // `after` is how long after the turn's last record the page is opened; the turn is still running.
      const reopened = after => reopenedJournal(clock.now() - after - LONG_TURN_SPAN_MS - 6000);
      const said = page => text(one(page.view(), '.rssh-running-text-base'));
      const running = reopened(0), asked = deferred();
      const page = await up(t, { snapshot: agent({ busy: true }), answered: { acpTurnBoundaries: () => asked.promise, acpEvents: running.page } });
      try {
        assert.equal(running.events.length, 2000); assert.equal(running.events.filter(record => record.type === 'turn_start').length, 0, 'the newest page holds no start of the running turn');
        assert.deepEqual(page.the.sent('acpTurnBoundaries'), [{ id: 'acp-1', dshSessionId: 'dsh-1' }], 'the Host is asked where the Session’s turns begin and end');
        assert.equal(said(page), '深度求索中', 'until it answers: the app’s sentence — no time, and not the kind of the call that runs');
        assert.equal(one(page.view(), '.rssh-running-tail time'), null);
        asked.resolve({ ok: true, boundaries: running.boundaries, lastSeq: running.last }); await settle();
        assert.equal(said(page), '正在运行命令，本轮用时 1 小时 30 分 22 秒 ···', 'then the kind of the running call, and the time since the start the Host recorded — an hour and a half before');
        assert.equal(one(page.view(), '.rssh-running-tail time').getAttribute('datetime'), 'PT5422S');
        clock.advance(1000); await clock.strike();
        assert.equal(said(page), '正在运行命令，本轮用时 1 小时 30 分 23 秒 ···', 'it moves on each tick');
        // The turn ends: its stop reaches the page, and no running line is left.
        await page.the.live(event(running.last + 1, { type: 'stop', turnId: running.journal.turnId, stopReason: 'end_turn', busy: false, pendingTurns: 0, ts: clock.now() }));
        assert.equal(one(page.view(), '.rssh-running-tail'), null, 'a turn that ended leaves no running line');
      } finally { await page.unmount(); }
      assert.equal(clock.timers.size, 0, 'taken away, the page leaves no interval behind');
      // A record that cannot be read leaves the line with what the page itself knows.
      for (const answer of [refusal('asleep', 'the Host is busy'), { ok: true, boundaries: running.boundaries, lastSeq: 0 }]) {
        const unreadable = await up(t, { snapshot: agent({ busy: true }), answered: { acpTurnBoundaries: answer, acpEvents: running.page } });
        try {
          assert.equal(said(unreadable), '深度求索中', 'no time is shown that the Host did not report');
          assert.equal(one(unreadable.view(), '.rssh-running-tail time'), null);
        } finally { await unreadable.unmount(); }
      }
      // Opened half an hour after that record was written, the turn still running: the time is still counted from the
      // turn's start, never from the moment the page opened.
      const later = reopened(30 * 60000);
      const laterPage = await up(t, { snapshot: agent({ busy: true }), answered: { acpTurnBoundaries: { ok: true, boundaries: later.boundaries, lastSeq: later.last }, acpEvents: later.page } });
      try { assert.equal(said(laterPage), '正在运行命令，本轮用时 2 小时 0 分 22 秒 ···', 'the hour and a half before the record, and the half hour since'); }
      finally { await laterPage.unmount(); }
    });
  });

  test('a metrics answer for an older turn boundary is dropped: while the newer answer is waited for, the older one puts no count under the composer', async t => {
    const asks = [], answer = () => { const waiting = deferred(); asks.push(waiting); return waiting.promise; };
    const running = reopenedJournal();
    const page = await up(t, { snapshot: agent({ busy: true }), answered: { acpSessionMetrics: answer, acpEvents: running.page } });
    try {
      const count = () => one(page.view(), '[data-composer-stat="activity"]')?.getAttribute('aria-label') ?? null;
      assert.equal(asks.length, 1, 'asked once, on opening');
      // A turn begins while that answer is waited for: the turn boundary changed, so it asks again.
      await page.the.live(event(running.last + 1, { type: 'turn_start', turnId: 'turn-new' }));
      assert.equal(asks.length, 2, 'asked again when a turn begins');
      // The older answer comes first. It spoke for the turns as they were before that boundary.
      asks[0].resolve({ ok: true, state: 'ready', metrics: { turns: 3, steps: 7, llmMs: 1000, toolMs: 0, ttft: null, tps: null } }); await settle();
      assert.equal(count(), null, 'nothing is counted from the older boundary answer: the page is waiting for the newer one');
      // The newer answer, for the boundary that includes the new turn.
      asks[1].resolve({ ok: true, state: 'ready', metrics: { turns: 4, steps: 9, llmMs: 1000, toolMs: 0, ttft: null, tps: null } }); await settle();
      assert.match(count(), /4 轮 9 步/, 'then the count is that of the whole Session for the newer boundary');
    } finally { await page.unmount(); }
    assert.equal(asks.length, 2, 'and nothing more is asked once the page is gone');
  });

  test('scrolling up towards the start of a long conversation loads what came before; while it loads, when it fails and when it cannot go further, that is said where it happens', async t => {
    const older = [event(1, { type: 'user_message', requestId: 'r1', text: 'The very first question' }), event(2, { type: 'text', messageId: 'm1', text: 'The very first answer' }), event(3, { type: 'stop', stopReason: 'end_turn', busy: false })];
    const loaded = [event(31, { type: 'user_message', requestId: 'r4', text: 'Latest' }), event(32, { type: 'text', messageId: 'm4', text: 'Latest answer' }), event(33, { type: 'stop', stopReason: 'end_turn', busy: false })];
    let history = () => new Promise(() => {});
    const page = await up(t, { answered: { acpEvents: args => args.beforeSeq == null ? { ok: true, events: loaded, cursor: { generation: 'g1', seq: 34 }, oldestSeq: 31, hasEarlier: true, session: agent({ cursor: { generation: 'g1', seq: 34 } }) } : history(args) } });
    try {
      // DSH 0.3.0-rc.1 dsh-client-ui-chat/src/client/chat/ChatView.tsx:269-289: one button, whose visible state says what became of what came before.
      const status = () => one(page.view(), '.rssh-history-older'), button = () => one(page.view(), '.rssh-history-button');
      const shown = () => all(button(), 'span').filter(node => node.getAttribute('aria-hidden') !== 'true').map(text).join('');
      assert.equal(shown(), '加载更早', 'a conversation with earlier messages offers to load them, in one button');
      assert.equal(button().disabled, false); assert.equal(status().getAttribute('data-chat-history'), 'more');
      assert.equal(all(button(), 'span').length, 4, 'the other states are kept in the button, hidden, so it keeps its width');
      const viewport = one(page.view(), '.ra-acp-messages');
      viewport.clientHeight = 200; viewport.scrollHeight = 1000; viewport.scrollTop = 100;
      const waiting = deferred(); history = () => waiting.promise;
      await use(viewport, new window.WheelEvent('wheel', { deltaY: -40, bubbles: true, cancelable: true }));
      assert.deepEqual(page.the.sent('acpEvents').at(-1), { id: 'acp-1', limit: 2000, turnWindow: { minTurns: 3 }, beforeSeq: 31 }, 'scrolling up asks for what came before the oldest message on screen');
      await settle(40);
      assert.equal(shown(), '加载更早', 'a page that arrives quickly is not announced');
      await settle(200);
      assert.equal(shown(), '正在加载', 'one that takes its time is');
      assert.equal(button().getAttribute('aria-busy'), 'true'); assert.equal(status().getAttribute('data-chat-history'), 'loading');
      // The Host refuses.
      waiting.resolve(refusal('journal_unreadable', 'the journal cannot be read just now')); await settle(20);
      assert.equal(shown(), '加载失败，重试', 'a failure is said by the button that is pressed to try again');
      assert.equal(button().disabled, false, 'and it can be');
      assert.equal(button().getAttribute('title'), 'the journal cannot be read just now', 'with the Host\'s reason where the pointer can read it');
      assert.equal(status().getAttribute('data-chat-history'), 'error');
      // Trying again works.
      history = () => ({ ok: true, events: older, cursor: { generation: 'g1', seq: 3 }, oldestSeq: 1, hasEarlier: false, session: agent({ cursor: { generation: 'g1', seq: 33 } }) });
      await clickOn(button()); await settle(40); await flushFrames(); await settle(20);
      assert.equal(page.the.sent('acpEvents').at(-1).beforeSeq, 31, 'the same page is asked for again');
      assert.equal(shown(), '已到会话开头', 'and with the start of the conversation on screen, the button says so');
      assert.equal(button().disabled, true, 'and can be pressed no more'); assert.equal(status().getAttribute('data-chat-history'), 'start');
      assert.match(text(page.view()), /The very first question/, 'with what came before now on screen');
    } finally { await page.unmount(); }
    // A page that does not move the start back is not asked for again and again.
    const stuck = await up(t, { answered: { acpEvents: args => ({ ok: true, events: args.beforeSeq == null ? loaded : [], cursor: { generation: 'g1', seq: 34 }, oldestSeq: 31, hasEarlier: true, session: agent({ cursor: { generation: 'g1', seq: 34 } }) }) } });
    try {
      const viewport = one(stuck.view(), '.ra-acp-messages');
      viewport.clientHeight = 200; viewport.scrollHeight = 1000; viewport.scrollTop = 100;
      await use(viewport, new window.WheelEvent('wheel', { deltaY: -40, bubbles: true, cancelable: true })); await settle(40); await flushFrames(); await settle(20);
      assert.equal(one(stuck.view(), '.rssh-history-button span:not([aria-hidden])').textContent, '加载失败，重试', 'said so by the button, rather than loading nothing again and again');
      assert.equal(one(stuck.view(), '.rssh-history-button').getAttribute('title'), '暂时无法加载更早的消息', 'with the plugin\'s own sentence where the Host gave none');
    } finally { await stuck.unmount(); }
    // A conversation that never had earlier pages: no button, and no sentence, at its top (the app draws the button for `hasMore || historyWasPartial` only).
    const short = await up(t);
    try {
      assert.equal(one(short.view(), '.rssh-history-older'), null, 'nothing is said at the top of a short conversation');
      assert.ok(one(short.view(), '.rssh-transcript-column'), 'whose messages are drawn as ever');
    } finally { await short.unmount(); }
  });

  test('a subscription that drops is re-attached silently for a moment; if it stays down the bar appears with its reason, and Retry brings the conversation back and the focus with it', async t => {
    const page = await up(t);
    try {
      await typeInto(page.editor(), 'later');
      page.the.streams.attach.end(); await settle(30);
      assert.ok(one(page.view(), '.rssh-connection-bar') === null, 'a drop that may be momentary is not announced at once');
      await keyOn(page.editor(), 'Enter'); await settle();
      assert.deepEqual(page.the.sent('acpPrompt'), [], 'but nothing can be sent while the subscription is down');
      assert.equal(page.editor().value, 'later', 'and what was written is kept');
      await typeInto(page.editor(), '');
      await settle(1700);
      const bar = one(page.view(), '.rssh-connection-bar');
      assert.equal(bar?.dataset.kind, 'syncing', 'a drop that outlasts the moment is announced');
      assert.match(text(bar), /正在同步最新消息/);
      assert.equal(one(bar, 'summary').textContent, '查看详情', 'with its reason to be read');
      assert.match(text(bar), /订阅流被服务端正常关闭，正在续接 · 第 1 次尝试/, 'which names why it dropped, and that it is being taken up again');
      assert.equal(one(page.container, '[data-composer-placeholder]').textContent, '发消息，/ 调用指令，@ 文件或对话', 'the composer keeps its own sentence since 3.0.0-rc.151 (inventory 3.7), not the connection\u2019s: ' + 'and the composer, which has a connection to restore, says when it can send again');
      assert.ok(page.the.sent('acpAttach').length >= 2, 'the subscription is being taken up again by itself');
      assert.equal(all(bar, 'button').length, 0, 'and offers nothing to click: the recovery is not the person\'s to do');
      await typeInto(page.editor(), 'later');
      assert.equal(buttonLabelled(page.view(), '发送').disabled, true, 'and a message still cannot be sent');
      await beat(page);
      assert.ok(one(page.view(), '.rssh-connection-bar') === null, 'once it is back, the bar is gone');
      assert.equal(buttonLabelled(page.view(), '发送').disabled, false, 'and the message can be sent');
    } finally { await page.unmount(); }
    // A transport that is down needs the person: the bar says why, and Retry is what brings it back — with the focus, which was on the bar.
    const down = await up(t);
    try {
      await down.the.live(event(1, { type: 'session', session: { transportState: 'disconnected', remoteExecution: { id: 'owner-1', taskStatus: 'ready' }, lastTransportError: 'ssh: connect to host devbox port 22: timed out' } }));
      const bar = one(down.view(), '.rssh-connection-bar');
      assert.equal(bar.dataset.kind, 'failed', 'a transport that is down is a failure, not a pause');
      assert.match(text(bar), /无法连接到远端会话/, 'named as such');
      assert.match(text(bar), /远端任务可能仍在运行。请检查网络或 SSH 配置后重试。/, 'with what to do, and the promise that the work goes on');
      assert.match(text(bar), /会话连接已断开/, 'and the cause');
      assert.match(text(bar), /ssh: connect to host devbox port 22: timed out/, 'and the Host\'s own words for it');
      const retry = buttonNamed(bar, '重试连接');
      await act(async () => { retry.focus(); });
      assert.ok(bar.contains(document.activeElement), 'the person\'s focus is on the bar');
      await clickOn(retry); await settle();
      assert.deepEqual(down.the.sent('acpResume'), [{ id: 'acp-1', dshSessionId: 'dsh-1' }], 'retrying asks for the Agent\'s owner again');
      await beat(down);
      assert.ok(one(down.view(), '.rssh-connection-bar') === null, 'and the conversation is back');
      assert.equal(document.activeElement, down.editor(), 'with the focus handed back to the editor rather than dropped');
    } finally { await down.unmount(); }
    // A Session that ended elsewhere stays readable; an Agent that stopped over a healthy link is a failure of its own.
    const ended = await up(t);
    try {
      await ended.the.live(event(1, { type: 'session', session: { status: 'closed' } }));
      assert.match(text(one(ended.view(), '.rssh-connection-bar')), /远端会话已结束，历史记录为只读。/, 'the bar says the Session has ended');
      assert.ok(one(ended.view(), 'textarea.rssh-native-composer-input') === null && one(ended.view(), '.rssh-native-queue-dock') === null, 'and there is nothing left to write or queue with');
      assert.equal(one(ended.view(), '[data-empty-hero]'), null, 'and nothing stands in the middle of an empty conversation that has ended: nothing runs in it to be named');
    } finally { await ended.unmount(); }
    const failed = await up(t);
    try {
      await failed.the.live(event(1, { type: 'error', fatal: true, message: 'The adapter crashed' }));
      assert.equal(one(failed.view(), '.rssh-connection-bar')?.dataset.kind, 'failed', 'a fatal Agent error is a failure');
      assert.match(text(one(failed.view(), '.rssh-connection-bar')), /远端 Agent 已停止/, 'named as the Agent\'s, not the network\'s');
    } finally { await failed.unmount(); }
  });

  test('a reader who has scrolled up through the conversation is offered the way back to its latest message, which takes them there', async t => {
    const said = [event(1, { type: 'user_message', requestId: 'r0', text: 'A question' }), event(2, { type: 'text', messageId: 'm0', text: 'An answer' }), event(3, { type: 'stop', stopReason: 'end_turn', busy: false })];
    const page = await up(t, { answered: { acpEvents: { ok: true, events: said, cursor: { generation: 'g1', seq: 3 }, oldestSeq: 1, hasEarlier: false, session: agent({ cursor: { generation: 'g1', seq: 3 } }) } } });
    try {
      const viewport = one(page.view(), '.ra-acp-messages'), jump = () => buttonLabelled(page.view(), '回到最新消息');
      assert.ok(!jump(), 'at the latest message, there is nowhere to jump to');
      // The reader scrolls up, as the page lays it out.
      viewport.clientHeight = 200; viewport.scrollHeight = 1000; viewport.scrollTop = 100;
      await use(viewport, new window.Event('scroll', { bubbles: true }));
      assert.ok(jump(), 'and a way back to the latest message appears');
      await clickOn(jump()); await flushFrames();
      assert.equal(viewport.scrollTop, 800, 'which takes them to the end of what was said');
      assert.ok(!jump(), 'and is gone once there');
      assert.equal(document.activeElement, viewport, 'with the conversation holding the focus');
    } finally { await page.unmount(); }
  });

  test('the file a tool read opens from its row: an image opens in its preview, a workspace file in the editor, and one outside in a read-only dialog', async t => {
    const read = (seq, path) => event(seq, { type: 'tool_call', toolCallId: 'c' + seq, name: 'Read', kind: 'read', title: path, status: 'completed', locations: [{ path }] });
    const events = [event(1, { type: 'turn_start' }), read(2, 'shot.png'), read(3, 'notes.md'), read(4, '/work/app/lib/b.js'), read(5, '/etc/hosts'), event(6, { type: 'stop', stopReason: 'end_turn', busy: false })];
    let backend = () => ({ ok: true, canonicalRemotePath: '/work/app/' });
    const outsideText = '# Hosts\n\n127.0.0.1 localhost\n';
    const page = await up(t, { answered: { sessionBackend: () => backend(), sessionFileText: () => ({ ok: true, binary: false, content: outsideText }), acpEvents: { ok: true, events, cursor: { generation: 'g1', seq: 6 }, oldestSeq: 1, hasEarlier: false, session: agent({ cursor: { generation: 'g1', seq: 6 } }) } } });
    try {
      await clickOn(one(page.view(), '.rssh-process-disclosure .rssh-flow-toggle')); await settle(20);
      // An image the Agent read: opened here, in a preview, on the strength of this very call.
      await clickOn(buttonNamed(page.view(), 'shot.png'));
      const preview = one(page.container, 'dialog.rssh-tool-image-preview');
      assert.ok(preview, 'the image opens in a preview');
      assert.match(one(preview, 'img').getAttribute('src'), /\/tool-image\?/, 'from the route that checks it against the recorded call');
      const source = new URL(one(preview, 'img').getAttribute('src'), 'http://127.0.0.1');
      assert.deepEqual(Object.fromEntries([...source.searchParams].filter(([key]) => key !== 'id')), { dshSessionId: 'dsh-1', generation: 'g1', seq: '2', toolCallId: 'c2', sourceSessionId: 'native-acp', href: 'shot.png' }, 'carrying the proof: the conversation, the call and its place in the journal');
      await clickOn(buttonLabelled(preview, '关闭'));
      assert.ok(one(page.container, 'dialog.rssh-tool-image-preview') === null, 'and closes');
      // A file of the workspace opens in the editor, by its path relative to the workspace.
      await clickOn(buttonNamed(page.view(), 'notes.md'));
      assert.deepEqual(page.opened, ['notes.md'], 'a relative path is opened as it is');
      await clickOn(buttonNamed(page.view(), '/work/app/lib/b.js'));
      assert.deepEqual(page.opened, ['notes.md', 'lib/b.js'], 'an absolute path inside the workspace is made relative to it');
      assert.deepEqual(page.the.sent('sessionBackend'), [{ sessionId: 'dsh-1' }, { sessionId: 'dsh-1' }], 'asking the Host where the workspace is');
      await clickOn(buttonNamed(page.view(), '/etc/hosts'));
      await settle();
      const outside = one(page.container, 'dialog.rssh-external-file-preview');
      assert.ok(outside, 'a path outside the workspace opens in a dialog over this conversation');
      assert.equal(text(one(outside, '.rssh-external-file-preview-path')), '/etc/hosts', 'with the path as named');
      assert.equal(text(one(outside, '.rssh-sent-text-preview')), outsideText, 'and the text read for that path');
      assert.deepEqual(page.the.sent('sessionFileText'), [{ sessionId: 'dsh-1', path: '/etc/hosts' }], 'the Host reads exactly that absolute path for this conversation');
      assert.deepEqual(page.opened, ['notes.md', 'lib/b.js'], 'the sidebar file page is not asked to leave the workspace');
      await clickOn(buttonLabelled(outside, '关闭'));
      assert.equal(one(page.container, 'dialog.rssh-external-file-preview'), null, 'closing the dialog leaves the page as it was');
      // The Host cannot say where the workspace is: said too, and nothing is opened.
      backend = () => refusal('no_backend', 'the workspace is gone');
      await clickOn(buttonNamed(page.view(), 'notes.md')); await settle();
      assert.equal(page.said().at(-1), 'the workspace is gone', 'the Host\'s reason is shown, by the app\u2019s notice');
      assert.equal(page.opened.length, 2, 'and nothing more is opened');
    } finally { await page.unmount(); }
  });

  test('an image path that arrives only in a later update of a read call opens with the seq of its opening tool_call', async t => {
    const path = '/tmp/agentkit-recon/diagram/line-a.png';
    const events = [
      event(1, { type: 'turn_start' }),
      event(2, { type: 'tool_call', toolCallId: 'c2', name: 'Read', kind: 'read', title: 'Read File', status: 'pending', locations: [] }),
      event(3, { type: 'tool_call_update', toolCallId: 'c2', title: 'Read ' + path, locations: [{ path, line: 1 }] }),
      event(4, { type: 'tool_call_update', toolCallId: 'c2', status: 'completed' }),
      event(5, { type: 'stop', stopReason: 'end_turn', busy: false }),
    ];
    const page = await up(t, { answered: { acpEvents: { ok: true, events, cursor: { generation: 'g1', seq: 5 }, oldestSeq: 1, hasEarlier: false, session: agent({ cursor: { generation: 'g1', seq: 5 } }) } } });
    try {
      await clickOn(one(page.view(), '.rssh-process-disclosure .rssh-flow-toggle')); await settle(20);
      const location = buttonNamed(page.view(), path + ':1');
      assert.ok(location, 'the row shows the update\'s location with its line');
      await clickOn(location);
      const preview = one(page.container, 'dialog.rssh-tool-image-preview');
      assert.ok(preview, 'the image opens in a preview');
      const source = new URL(one(preview, 'img').getAttribute('src'), 'http://127.0.0.1');
      assert.equal(source.pathname, '/remote-ssh/v3/tool-image');
      assert.deepEqual(Object.fromEntries([...source.searchParams].filter(([key]) => key !== 'id')),
        { dshSessionId: 'dsh-1', generation: 'g1', seq: '2', toolCallId: 'c2', sourceSessionId: 'native-acp', href: path },
        'the proof names the opening tool_call at seq 2, whose own locations were empty');
      await clickOn(buttonLabelled(preview, '关闭'));
      assert.ok(one(page.container, 'dialog.rssh-tool-image-preview') === null);
    } finally { await page.unmount(); }
  });

  test('the composer\'s seats change what the conversation runs with — its permission mode and its model — by asking the Host; a running turn is stopped from the composer', async t => {
    const config = { modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }] },
      models: { configId: 'model', currentValue: 'm1', options: [{ value: 'm1', name: 'Model One' }, { value: 'm2', name: 'Model Two' }] } };
    const page = await up(t, { snapshot: agent({ config }) });
    try {
      let current = config;
      page.the.answer('acpSetMode', args => { current = { ...current, modes: { ...current.modes, currentModeId: args.modeId } }; return { ok: true, session: agent({ config: current }) }; });
      page.the.answer('acpSetConfig', args => { current = { ...current, models: { ...current.models, currentValue: args.value } }; return { ok: true, session: agent({ config: current }) }; });
      page.the.answer('acpCancel', () => ({ ok: true, session: agent({ busy: false, config }) }));
      const mode = () => one(page.view(), '.rssh-permission-select');
      assert.equal(mode().getAttribute('aria-label'), '模式: Default', 'the permission mode is shown as the Agent reports it');
      await clickOn(mode());
      await clickOn(one(page.container, '[data-menu-item-id="plan"]')); await settle();
      assert.deepEqual(page.the.sent('acpSetMode'), [{ id: 'acp-1', dshSessionId: 'dsh-1', modeId: 'plan' }], 'choosing another mode asks the Host to set it');
      assert.equal(mode().getAttribute('aria-label'), '模式: Plan', 'and the seat follows what the Agent then reports');
      const model = () => one(page.view(), '.rssh-model-select');
      assert.equal(model().getAttribute('aria-label'), '模型: Model One', 'the model too');
      await clickOn(model());
      await clickOn(one(page.container, '[data-menu-item-id="__models"]'));
      await clickOn(one(page.container, '[data-menu-item-id="m2"]')); await settle();
      assert.deepEqual(page.the.sent('acpSetConfig'), [{ id: 'acp-1', dshSessionId: 'dsh-1', configId: 'model', value: 'm2' }], 'choosing another model asks the Host to set it');
      assert.equal(model().getAttribute('aria-label'), '模型: Model Two');
      // A refusal to change is said where the change was asked for.
      page.the.answer('acpSetMode', () => refusal('mode_refused', 'Plan is not available for this Agent'));
      await clickOn(mode()); await clickOn(one(page.container, '[data-menu-item-id="default"]')); await settle();
      assert.equal(page.said().at(-1), 'Plan is not available for this Agent', 'the Host\'s reason is shown, by the app\u2019s notice');
      assert.equal(page.notice(), null, 'and nothing stands in the composer');
      assert.equal(mode().getAttribute('aria-label'), '模式: Plan', 'and the seat still shows the mode the Agent has');
    } finally { await page.unmount(); }
    // Stopping a running turn.
    const running = await up(t, { snapshot: agent({ busy: true }) });
    try {
      const stop = () => buttonLabelled(running.view(), '停止');
      assert.ok(stop(), 'a running turn offers Stop');
      const held = deferred(); running.the.answer('acpCancel', () => held.promise);
      await clickOn(stop());
      assert.deepEqual(running.the.sent('acpCancel'), [{ id: 'acp-1', dshSessionId: 'dsh-1' }], 'which asks the Agent to stop');
      assert.ok(buttonLabelled(running.view(), '正在停止…'), 'and says it is stopping meanwhile');
      assert.equal(buttonLabelled(running.view(), '正在停止…').disabled, true, 'once');
      held.resolve({ ok: true, session: agent({ busy: false }) }); await settle();
      assert.ok(!buttonLabelled(running.view(), '停止') && !buttonLabelled(running.view(), '正在停止…'), 'once it has stopped, the control is a Send again');
      assert.ok(buttonLabelled(running.view(), '发送'), 'and the composer offers to send');
    } finally { await running.unmount(); }
});

  test('for Hermes the composer\'s mode menu lists exactly the three modes it advertises, each with the description it reports, and ends with one plain notice that is not a choice; for another Agent the same report reads as names alone', async t => {
    const modes = { currentModeId: 'default', availableModes: [
      { id: 'default', name: 'Default', description: 'Ask before edits.' },
      { id: 'accept_edits', name: 'Accept Edits', description: 'Auto-allow workspace and temp-dir edits; still asks for sensitive paths.' },
      { id: 'dont_ask', name: "Don't Ask", description: 'Auto-allow file edits for this session except sensitive paths.' }] };
    // Hermes reports its modes a second time, as a config option of category `mode`: no second switch is made of it.
    const config = { modes, configOptions: [{ id: 'edit_approval_policy', name: 'Edit Approval Policy', category: 'mode', type: 'select', currentValue: 'ask',
      options: [{ value: 'ask', name: 'Ask' }, { value: 'workspace_session', name: 'Workspace Session' }, { value: 'session', name: 'Session' }] }] };
    const ids = menu => all(menu, '[data-menu-item-id]').map(item => item.getAttribute('data-menu-item-id'));
    const page = await up(t, { backend: session({ backend: { type: 'hermes', permission: 'default' } }), snapshot: agent({ agent: 'hermes', agentLabel: 'Hermes', config }) });
    try {
      const mode = () => one(page.view(), '.rssh-permission-select');
      assert.equal(mode().getAttribute('aria-label'), '模式: Default', 'the permission mode is shown as Hermes reports it');
      assert.equal(all(page.view(), '.rssh-native-composer-modes .rssh-selector').length, 1, 'one switch for the modes and no other');
      await clickOn(mode());
      const menu = one(mode().closest('.rssh-native-menu-anchor'), '[role="menu"]');
      assert.deepEqual(ids(menu), ['default', 'accept_edits', 'dont_ask'], 'exactly the three modes it advertises, by the ids it takes');
      assert.deepEqual(all(menu, '.rssh-native-menu-detail').map(text), ['Ask before edits.', 'Auto-allow workspace and temp-dir edits; still asks for sensitive paths.', 'Auto-allow file edits for this session except sensitive paths.'], 'each with the description Hermes reports');
      assert.equal(all(menu, '.rssh-native-menu-separator').length, 1, 'a rule under the choices');
      assert.deepEqual(all(menu, '[role="note"]').map(text), ['Hermes 的权限模式只管文件修改；终端命令是否先询问，由 Hermes 自己的配置决定。'], 'and one plain notice as the last row');
      assert.equal(one(menu, '[role="note"]').closest('button'), null, 'which is not a choice');
      assert.equal(menu.lastElementChild.querySelector('[role="note"]') !== null || menu.lastElementChild.matches('[role="note"]') || all(menu, '[role="menuitemradio"]').at(-1).compareDocumentPosition(one(menu, '[role="note"]')) & Node.DOCUMENT_POSITION_FOLLOWING, true, 'the notice comes after every choice');
      assert.equal(all(menu, '[data-menu-item-id="ask"]').length + all(menu, '[data-menu-item-id="session"]').length, 0, 'and the mode option reported a second time is no entry');
      // Choosing a mode asks the Host as it does for any Agent.
      await clickOn(one(page.container, '[data-menu-item-id="accept_edits"]')); await settle();
      assert.deepEqual(page.the.sent('acpSetMode'), [{ id: 'acp-1', dshSessionId: 'dsh-1', modeId: 'accept_edits' }], 'by the id Hermes takes');
    } finally { await page.unmount(); }
    // The same report from an Agent whose modes are not declared to cover file edits alone: the names, and nothing else.
    const other = await up(t, { snapshot: agent({ config: { modes } }) });
    try {
      await clickOn(one(other.view(), '.rssh-permission-select'));
      const menu = one(other.container, '[role="menu"]');
      assert.deepEqual(ids(menu), ['default', 'accept_edits', 'dont_ask'], 'the same three modes');
      assert.equal(all(menu, '.rssh-native-menu-detail').length + all(menu, '.rssh-native-menu-separator').length + all(menu, '[role="note"]').length, 0, 'with no description, no rule and no notice');
    } finally { await other.unmount(); }
  });

  test('a file of the workspace attached by its path, which the Agent did not report it can take, is refused by the Host before anything is sent: the page says so in its own words in either language, takes the file off the draft, and what is left can be sent', async t => {
    const words = locale.t;
    const { default: enBase } = await import('../src/client/en.js');
    const english = { ...enBase, ...workspaceMessages.en, ...setupMessages.en, ...usageMessages.en, ...flowMessages.en, ...statusMessages.en, ...connectionMessages.en };
    try {
      for (const [language, sentence] of [['zh', '当前 Agent 不支持此附件类型。'], ['en', 'This agent does not support this attachment type.']]) {
        // The page's words in that language, as the app holds them.
        if (language === 'en') locale.t = (key, params = {}) => (english[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
        // As Hermes reports itself: it takes images, and no embedded context.
        const page = await up(t, { backend: session({ backend: { type: 'hermes', permission: 'default' } }), snapshot: agent({ agent: 'hermes', agentLabel: 'Hermes', capabilities: { promptCapabilities: { image: true } } }),
          answered: { sessionFiles: () => ({ ok: true, entries: [{ name: 'notes.txt', type: 'file' }] }) } });
        try {
          const names = () => all(page.view(), '.rssh-native-draft-rail [aria-label]').map(node => node.getAttribute('aria-label')).join(' | ');
          // A file of the workspace is attached by its path, as the `@` panel offers it.
          await typeInto(page.editor(), 'see @notes'); await settle(260);
          await keyOn(page.editor(), 'Enter'); await settle();
          assert.match(names(), /notes\.txt/, `${language}: the file is on the draft`);
          // Sending it: the Host refuses the file, before anything reaches the Agent.
          await keyOn(page.editor(), 'Enter'); await settle(20);
          assert.deepEqual(page.the.sent('acpPrompt').at(-1).attachments, [{ path: 'notes.txt', name: 'notes.txt' }], `${language}: the file went to the Host by its path`);
          const prompt = page.the.streams.prompts.at(-1);
          prompt.send({ type: 'error', code: 'attachment_unsupported', message: 'Adapter does not support attachment type: resource' }); prompt.end(); await settle(40);
          assert.equal(page.said().at(-1), sentence, `${language}: the refusal is said in the page's own words, not in the Host's — by the app\u2019s notice`);
          assert.doesNotMatch(names(), /notes\.txt/, `${language}: and the file the Agent cannot take is not left half-attached`);
          assert.equal(page.editor().value, 'see ', `${language}: the words that were written are kept`);
          // What is left goes as it is: the message is sent again, with no file on it.
          await keyOn(page.editor(), 'Enter'); await settle(20);
          assert.deepEqual(page.the.sent('acpPrompt').at(-1).attachments, [], `${language}: with nothing attached`);
          assert.deepEqual(page.said(), [sentence], `${language}: and nothing more is said: the notice said the refusal once, and nothing stands in the composer`);
          assert.equal(page.notice(), null);
        } finally { await page.unmount(); }
      }
    } finally { locale.t = words; }
  });

  test('while a Session of Hermes is being created the page keeps to its starting state and adds one plain sentence that a first start may take minutes; no other Agent is given that sentence, and it leaves when the Host has answered', async t => {
    const sentence = 'Hermes 在一台主机上第一次启动可能需要几分钟。';
    const starting = async (type, permission) => {
      const held = deferred();
      // A Session without a binding: the Host is asked to start it, and has not answered yet.
      const page = await open(t, { backend: session({ backend: { type, permission }, binding: null }), answered: { acpStart: () => held.promise } });
      await settle();
      return { page, held };
    };
    const hers = await starting('hermes', 'default');
    try {
      assert.deepEqual(hers.page.the.sent('acpStart'), [{ dshSessionId: 'dsh-1' }], 'the Host is asked to start the Session');
      const card = () => hers.page.status();
      assert.equal(card()?.dataset.kind, 'loading', 'the page is in its starting state');
      assert.ok(text(card()).includes('正在启动远端 Agent'), 'which it names as before');
      assert.equal(all(card(), '.rssh-status-note').map(text).join(' | '), sentence, 'and one plain sentence under what it says');
      assert.equal(all(card(), '[role="alert"]').length, 0, 'with nothing said to be wrong');
      // The Host answers: the sentence leaves with the starting state.
      hers.held.resolve({ ok: true, session: agent({ agent: 'hermes', agentLabel: 'Hermes', capabilities: { promptCapabilities: { image: true } } }) });
      await untilConnected(hers.page);
      assert.equal(hers.page.status(), null, 'the conversation is shown');
      assert.doesNotMatch(text(hers.page.view()), /第一次启动可能需要几分钟/, 'and the sentence is gone');
    } finally { await hers.page.unmount(); }
    const other = await starting('claude', 'acceptEdits');
    try {
      assert.equal(other.page.status()?.dataset.kind, 'loading');
      assert.equal(all(other.page.status(), '.rssh-status-note').length, 0, 'another Agent is given no such sentence');
    } finally { other.held.resolve({ ok: true, session: agent() }); await settle(); await other.page.unmount(); }
  });

  test('a failed turn shows what the Agent said of the failure besides its message: the row of the message keeps the message, and the reason row beside it carries what the Agent said; a failure the Agent did not explain reads as before', async t => {
    const failedTurn = async reason => {
      const page = await up(t, {});
      // The turn fails as Hermes' does on the owner's machines: the prompt is answered with an error whose message is "Internal error" and whose own account of it travels beside it.
      await typeInto(page.editor(), 'hi'); await keyOn(page.editor(), 'Enter'); await settle(20);
      const prompt = page.the.streams.prompts.at(-1), requestId = page.the.sent('acpPrompt').at(-1).requestId;
      prompt.send(event(1, { type: 'user_message', requestId, text: 'hi' })); prompt.send(event(2, { type: 'turn_start' }));
      prompt.send(event(3, { type: 'error', turnId: 't1', requestId, code: 'prompt_failed', message: 'Internal error', ...(reason ? { reason } : {}), fatal: false }));
      prompt.send(event(4, { type: 'stop', stopReason: 'error', busy: false })); prompt.end(); await settle(40);
      return page;
    };
    const rows = page => ({ message: one(page.view(), '.ra-acp-messages .ra-acp-error'), reasons: all(page.view(), '.ra-acp-messages .ra-acp-system') });
    const explained = await failedTurn('admitted_turn_failed');
    try {
      const { message, reasons } = rows(explained);
      assert.equal(text(message), 'Internal error', 'the row of the message carries the Agent\'s message, as it gave it');
      assert.equal(reasons.length, 1, 'one reason row');
      assert.equal(text(reasons[0]), 'admitted_turn_failed', 'and it says what the Agent said of the failure, in place of the bare reason word');
      assert.ok(message.compareDocumentPosition(reasons[0]) & window.Node.DOCUMENT_POSITION_FOLLOWING, 'drawn beside the message, after it');
      assert.doesNotMatch(text(explained.view()), /(^|\s)error(\s|$)/, 'the bare reason word is no longer all that is said');
      assert.equal(one(explained.view(), '.rssh-connection-bar'), null, 'a failed turn is not a connection failure and leaves the composer usable');
    } finally { await explained.unmount(); }
    // A failure the Agent did not explain: the rows read exactly as before.
    const bare = await failedTurn(undefined);
    try {
      const { message, reasons } = rows(bare);
      assert.equal(text(message), 'Internal error');
      assert.deepEqual(reasons.map(text), ['error'], 'the reason row is the reason word, as before');
    } finally { await bare.unmount(); }
  });

  test('the composer card has no accessory strip while it holds neither a quotation nor a referenced conversation, and one as soon as either is there — an empty strip had set its top pad and the gap of the card above the draft, putting the hint and the first line in the middle of the card', async () => {
    const earlier = [event(1, { type: 'user_message', requestId: 'r0', text: 'Why?' }), event(2, { type: 'text', messageId: 'm0', text: 'The login page is in src/login.js' }), event(3, { type: 'stop', stopReason: 'end_turn', busy: false })];
    const page = await up(t, { props: { askInSideChat: () => false },
      answered: { acpEvents: { ok: true, events: earlier, cursor: { generation: 'g1', seq: 3 }, oldestSeq: 1, hasEarlier: false, session: agent({ cursor: { generation: 'g1', seq: 3 } }) } } });
    try {
      const accessory = () => all(page.view(), '.rssh-native-composer-accessory');
      assert.equal(accessory().length, 0, 'an empty composer has no accessory strip above its text');
      assert.equal(one(page.view(), '[data-composer-card]').children[1].className, 'rssh-native-composer-scroll', 'so the draft follows the overlay anchor directly, at the top of the card');
      const range = document.createRange(); range.selectNodeContents(one(one(page.view(), '[data-flow-kind="assistant"]'), 'p'));
      const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); placeRange(range, 40, 300, 120, 18);
      await use(document, new window.MouseEvent('mouseup', { bubbles: true })); await settle();
      assert.ok(one(page.container, '.rssh-quote-selection'), 'and the toolbar over the selection is there');
      await clickOn(buttonNamed(one(page.container, '.rssh-quote-selection'), '引用文本'));
      assert.equal(accessory().length, 1, 'a quotation makes the strip');
      assert.ok(one(accessory()[0], '.rssh-native-composer-quote'), 'and the strip holds the quotation');
      await clickOn(one(page.view(), '.rssh-native-composer-quoteRemove'));
      assert.equal(accessory().length, 0, 'and removing the quotation takes the strip away again');
    } finally { await page.unmount(); }
  });

  test('a message is sent from the Send button as from Enter, and one that is only a quotation is sent too; a quotation is added from the toolbar over selected text — a press on which keeps the selection — and is not added while a message is on its way', async t => {
    const earlier = [event(1, { type: 'user_message', requestId: 'r0', text: 'Why?' }), event(2, { type: 'text', messageId: 'm0', text: 'The login page is in src/login.js' }), event(3, { type: 'stop', stopReason: 'end_turn', busy: false })];
    const page = await up(t, { props: { askInSideChat: () => false },
      answered: { acpEvents: { ok: true, events: earlier, cursor: { generation: 'g1', seq: 3 }, oldestSeq: 1, hasEarlier: false, session: agent({ cursor: { generation: 'g1', seq: 3 } }) } } });
    try {
      const toolbar = () => one(page.container, '.rssh-quote-selection');
      const passage = () => one(one(page.view(), '[data-flow-kind="assistant"]'), 'p');
      const quotes = () => all(page.view(), '.rssh-native-composer-quoteText').map(text);
      const select = async () => { const range = document.createRange(); range.selectNodeContents(passage());
        const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); placeRange(range, 40, 300, 120, 18);
        await use(document, new window.MouseEvent('mouseup', { bubbles: true })); };
      // The Send button sends as Enter does.
      await typeInto(page.editor(), 'by the button');
      await clickOn(buttonLabelled(page.view(), '发送')); await settle();
      assert.equal(page.the.sent('acpPrompt')[0].text, 'by the button', 'the Send button sends what was written');
      await answerTurn(page, 'x', 'Sure');
      // A press on the toolbar keeps the selection the toolbar belongs to.
      await select();
      const press = new window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
      await use(toolbar(), press);
      assert.equal(press.defaultPrevented, true, 'a press on the toolbar does not take the selection away');
      assert.ok(toolbar(), 'so the toolbar stays to be used');
      // A message that is only a quotation.
      await clickOn(buttonNamed(toolbar(), '引用文本'));
      assert.deepEqual(quotes(), ['The login page is in src/login.js'], 'the passage is quoted into the composer');
      assert.ok(toolbar() === null && window.getSelection().toString() === '', 'and the selection is let go');
      assert.equal(page.editor().value, '', 'with nothing else written');
      assert.equal(buttonLabelled(page.view(), '发送').disabled, false, 'a quotation on its own is a message');
      await clickOn(buttonLabelled(page.view(), '发送')); await settle();
      assert.equal(page.the.sent('acpPrompt')[1].text, '> The login page is in src/login.js', 'sent as the quotation, and nothing else');
      await answerTurn(page, 'x', 'Sure');
      assert.deepEqual(quotes(), [], 'with the quotation gone with the message that carried it');
      // While a message is on its way, nothing is quoted into the composer.
      const held = deferred(); page.the.answer('acpPrompt', () => held.promise);
      await typeInto(page.editor(), 'on its way'); await keyOn(page.editor(), 'Enter'); await settle();
      assert.equal(page.the.sent('acpPrompt').length, 3, 'the message is on its way');
      await select();
      assert.ok(toolbar(), 'the toolbar is still offered over selected text');
      await clickOn(buttonNamed(toolbar(), '引用文本'));
      assert.deepEqual(quotes(), [], 'but nothing is quoted into a message that is being sent');
      assert.ok(toolbar(), 'and the selection is kept');
      const stream = channel(); held.resolve(stream); await settle();
      stream.send(event(4, { type: 'text', messageId: 'm1', text: 'Done' })); stream.send(event(5, { type: 'stop', stopReason: 'end_turn', busy: false })); stream.end(); await settle();
      assert.deepEqual(quotes(), [], 'nor into the next one before it is asked for');
    } finally { await page.unmount(); }
  });

  test('files are attached through the picker as by a drop; while one is still being read nothing is sent, so that no message goes without it', async t => {
    const page = await up(t);
    try {
      const names = () => all(page.view(), '.rssh-native-draft-rail [aria-label]').map(node => node.getAttribute('aria-label')).join(' | ');
      // The picker: the one thing here that stands in for the browser's own.
      const picker = one(page.view(), 'input[type="file"]');
      assert.equal(picker.multiple, true, 'several files can be chosen at once');
      const opened = []; picker.click = () => { opened.push(true); };
      await clickOn(buttonLabelled(page.view(), '添加附件'));
      assert.deepEqual(opened, [true], 'pressing it asks for files, as the browser does');
      assert.equal(names(), '', 'and nothing is attached before any is chosen');
      Object.defineProperty(picker, 'files', { configurable: true, value: [smallFile('picked-a.txt'), smallFile('picked-b.txt')] });
      await use(picker, new window.Event('change', { bubbles: true })); await settle(20);
      assert.match(names(), /文件: picked-a\.txt.*文件: picked-b\.txt/, 'and what it hands back is attached');
      assert.equal(picker.value, '', 'with the picker cleared, so that the same file can be chosen again');
      // A file whose bytes take a moment to read.
      const reading = deferred(), slow = aFile('slow.txt', 'slow'); slow.text = () => reading.promise;
      await dropped(page, [slow]);
      assert.equal(buttonLabelled(page.view(), '添加附件').disabled, true, 'while a file is being read, no other is taken');
      assert.equal(one(page.view(), 'input[type="file"]').disabled, true, 'nor chosen');
      await dropped(page, [smallFile('late.txt')]);
      assert.equal(one(page.view(), '.rssh-native-composer-noticeError'), null, 'and a file dropped meanwhile is let go, without a complaint');
      await typeInto(page.editor(), 'with the slow file'); await keyOn(page.editor(), 'Enter'); await settle();
      assert.deepEqual(page.the.sent('acpPrompt'), [], 'and nothing is sent meanwhile: the message would go without the file');
      assert.equal(page.editor().value, 'with the slow file', 'with what was written kept');
      reading.resolve('slow'); await settle(20);
      assert.match(names(), /文件: slow\.txt/, 'once it has been read, it is attached');
      assert.equal(buttonLabelled(page.view(), '添加附件').disabled, false, 'and others can be taken again');
      assert.ok(!names().includes('late.txt'), 'though the one dropped meanwhile was not taken: what was being read came first');
      await keyOn(page.editor(), 'Enter'); await settle();
      assert.equal(page.the.sent('acpPrompt')[0].text, 'with the slow file', 'and the message goes');
      assert.deepEqual(page.the.sent('acpPrompt')[0].attachments.map(file => file.name).sort(), ['picked-a.txt', 'picked-b.txt', 'slow.txt'], 'with every file that was attached');
    } finally { await page.unmount(); }
  });

  test('a message that is only a file is sent as that; and while a dropped file is still being read, a file chosen by its name is not attached', async t => {
    const page = await up(t, { answered: { sessionFiles: () => ({ ok: true, entries: [{ name: 'readme.md', type: 'file' }] }) } });
    try {
      await dropped(page, [smallFile('only.txt')]);
      assert.equal(page.editor().value, '', 'nothing is written');
      assert.equal(buttonLabelled(page.view(), '发送').disabled, false, 'and a message that is only a file can be sent');
      await keyOn(page.editor(), 'Enter'); await settle();
      assert.equal(page.the.sent('acpPrompt')[0].text, '', 'sent as it is, with no text');
      assert.deepEqual(page.the.sent('acpPrompt')[0].attachments, [{ name: 'only.txt', mimeType: 'text/plain', text: 'note' }], 'and the file');
      await answerTurn(page, '', 'Sure');
      // A file is still being read when another is chosen by its name.
      const reading = deferred(), slow = aFile('slow.txt', 'slow'); slow.text = () => reading.promise;
      await dropped(page, [slow]);
      await typeInto(page.editor(), 'see @read'); await settle(260);
      assert.equal(fileRows().length, 1, 'the file is offered');
      await keyOn(page.editor(), 'Enter');
      assert.equal(page.editor().value, 'see @read', 'but not attached meanwhile: the mention stays');
      reading.resolve('slow'); await settle(20);
      await keyOn(page.editor(), 'Enter');
      assert.equal(page.editor().value, 'see ', 'and attached once the other has been read');
      assert.match(all(page.view(), '.rssh-native-draft-rail [aria-label]').map(node => node.getAttribute('aria-label')).join(' | '), /远端文件: readme\.md/, 'by its path in the workspace');
    } finally { await page.unmount(); }
  });

  test('a file lookup the Host answers only after the person has typed on does not replace what was asked for later', async t => {
    const first = deferred();
    let hold = true;
    const entry = name => ({ name, type: 'file' });
    const page = await up(t, { answered: { sessionFiles: args => hold && args.path === 'src' ? first.promise : { ok: true, entries: [entry('main.js'), entry('make')] } } });
    try {
      await typeInto(page.editor(), 'see @src/ne'); await settle(260);
      assert.deepEqual(page.the.sent('sessionFiles'), [{ sessionId: 'dsh-1', action: 'list', path: 'src' }], 'the first lookup is asked for');
      assert.equal(fileRows().length, 0, 'and nothing is listed before the Host has answered it');
      hold = false;
      await typeInto(page.editor(), 'see @src/ma'); await settle(260);
      assert.equal(page.the.sent('sessionFiles').length, 2, 'with more typed, it is asked again');
      assert.deepEqual(fileRows().map(node => text(one(node, '.ra-acp-cmd-label'))), ['src/main.js', 'src/make'], 'and the later lookup is what is listed');
      // Only now does the Host answer the first.
      first.resolve({ ok: true, entries: [entry('needle.js')] }); await settle(40);
      assert.deepEqual(fileRows().map(node => text(one(node, '.ra-acp-cmd-label'))), ['src/main.js', 'src/make'], 'which does not replace what was asked for later');
      assert.equal(page.editor().value, 'see @src/ma', 'with the text as the person left it');
      // A mention of the workspace root itself.
      await typeInto(page.editor(), 'see @/'); await settle(260);
      assert.deepEqual(page.the.sent('sessionFiles').at(-1), { sessionId: 'dsh-1', action: 'list', path: '.' }, 'the workspace root is asked for');
      assert.deepEqual(fileRows().map(node => text(one(node, '.ra-acp-cmd-label'))), ['main.js', 'make'], 'and its files are listed by name alone');
    } finally { await page.unmount(); }
  });

  test('a queued message the Host did not send into the running turn stays queued, and the list says so — as a turn there was nothing to send into, or one that needed a new message', async t => {
    const steering = { steering: { supported: true } };
    const queue = [{ requestId: 'q1', text: 'while you work', attachments: [] }];
    const page = await up(t, { snapshot: agent({ busy: true, capabilities: steering, queuedMessages: queue }) });
    try {
      const row = () => one(page.view(), '.rssh-native-queue-row'), said = () => page.said().at(-1);
      const answer = outcome => page.the.answer('acpPromoteQueued', () => ({ ok: true, outcome, session: agent({ busy: true, capabilities: steering, queuedMessages: queue }) }));
      // An outcome that says the turn needed a new message to send it into.
      answer('promptRequired');
      await clickOn(buttonLabelled(row(), '立即发送')); await settle();
      assert.deepEqual(page.the.sent('acpPromoteQueued'), [{ id: 'acp-1', dshSessionId: 'dsh-1', targetRequestId: 'q1' }], 'sending it into the turn now is asked of the Host');
      // The notice says in one sentence what became of the message, in the Host's own terms (QueueDock.tsx:166-168 tells a refused action the same way);
      // nothing stands in the list.
      assert.equal(said(), '当前没有运行中的一轮，消息会在下一轮发送。', 'and the Host\'s reason is given in its own terms, in one sentence');
      assert.equal(one(page.view(), '.rssh-native-queue-error'), null, 'said briefly, not as a standing row');
      // One that only says it was not sent.
      answer('rejected');
      await clickOn(buttonLabelled(row(), '立即发送')); await settle();
      assert.equal(said(), '当前没有运行中的一轮，消息会在下一轮发送。', 'and an outcome that names no reason is not given one: it says what is known, in one sentence — that it was not sent into a turn');
      assert.equal(text(one(row(), '.rssh-native-queue-preview')), 'while you work', 'with the message still listed');
      assert.equal(buttonLabelled(row(), '立即发送').disabled, false, 'and able to be asked again');
    } finally { await page.unmount(); }
  });

  test('where the page is given no notice — a surface without the app\u2019s service — what could not be done is said where it happened, as before: by the composer\u2019s own line and the queue\u2019s own row', async t => {
    const queue = [{ requestId: 'q1', text: 'while you work' }], steering = { steering: { supported: true } };
    const plain = await up(t, { props: { notify: undefined }, snapshot: agent({ capabilities: { promptCapabilities: { image: true } } }), answered: { sessionFiles: () => ({ ok: true, entries: [{ name: 'notes.txt', type: 'file' }] }) } });
    try {
      await typeInto(plain.editor(), 'see @notes'); await settle(260); await keyOn(plain.editor(), 'Enter'); await settle();
      await keyOn(plain.editor(), 'Enter'); await settle(20);
      plain.the.streams.prompts.at(-1).send({ type: 'error', code: 'attachment_unsupported', message: 'Adapter does not support attachment type: resource' }); plain.the.streams.prompts.at(-1).end(); await settle(40);
      assert.equal(text(plain.notice()), '当前 Agent 不支持此附件类型。', 'an attachment the Agent cannot take is said by the composer\u2019s own line');
    } finally { await plain.unmount(); }
    const waiting = await up(t, { props: { notify: undefined }, snapshot: agent({ busy: true, capabilities: steering, queuedMessages: queue }) });
    try {
      waiting.the.answer('acpPromoteQueued', () => ({ ok: true, outcome: 'promptRequired', session: agent({ busy: true, capabilities: steering, queuedMessages: queue }) }));
      await clickOn(buttonLabelled(one(waiting.view(), '.rssh-native-queue-row'), '立即发送')); await settle();
      assert.equal(text(one(waiting.view(), '.rssh-native-queue-error')), '当前没有运行中的一轮，消息会在下一轮发送。', 'and a promotion the Host did not make by the queue\u2019s own row');
    } finally { await waiting.unmount(); }
  });

  test('a permission is not answered while the connection is down — the answer would go nowhere — but is once it is back; Stop pressed twice is asked of the Agent once', async t => {
    const permission = { requestId: 'p1', tool: { name: 'Bash', title: 'npm test', toolCallId: 'c1' }, options: [{ optionId: 'allow', name: '允许一次', kind: 'allow_once' }, { optionId: 'reject', name: '拒绝', kind: 'reject_once' }] };
    const page = await up(t, { snapshot: agent({ pendingPermissions: [permission] }), answered: { acpPermission: () => ({ ok: true, session: agent() }) } });
    try {
      const card = () => one(page.view(), '.rssh-approval');
      await page.the.live(event(1, { type: 'session', session: { transportState: 'disconnected', remoteExecution: { id: 'owner-1', taskStatus: 'ready' }, lastTransportError: 'ssh: connect to host devbox port 22: timed out' } }));
      assert.equal(one(page.view(), '.rssh-connection-bar')?.dataset.kind, 'failed', 'the connection is down, and said so');
      await clickOn(buttonNamed(card(), '允许一次')); await settle();
      assert.deepEqual(page.the.sent('acpPermission'), [], 'and the answer is not sent into a connection that is down');
      assert.ok(card(), 'the request stays, to be answered when the connection is back');
      await clickOn(buttonNamed(one(page.view(), '.rssh-connection-bar'), '重试连接')); await settle();
      for (let round = 0; round < 20 && one(page.container, '.rssh-connection-bar'); round++) await beat(page);
      assert.ok(one(page.view(), '.rssh-connection-bar') === null, 'the owner has answered, and the bar is gone');
      // The new subscription has not said anything yet: nothing can be sent until its first frame, and the composer says so
      // rather than standing ordinary beside a Send that cannot be pressed.
      assert.equal(one(page.container, '[data-composer-placeholder]').textContent, '发消息，/ 调用指令，@ 文件或对话', 'the composer keeps its own sentence since 3.0.0-rc.151 (inventory 3.7), not the connection\u2019s: ' + 'the composer says that sending waits for the connection');
      assert.equal(buttonNamed(card(), '允许一次').disabled, true, 'and the request still waits');
      await beat(page); await settle();
      assert.equal(one(page.container, '[data-composer-placeholder]').textContent, '发消息，/ 调用指令，@ 文件或对话', 'once the subscription has spoken, the composer is as ever');
      assert.equal(buttonNamed(card(), '允许一次').disabled, false, 'and the request can be answered');
      await clickOn(buttonNamed(card(), '允许一次')); await settle();
      assert.deepEqual(page.the.sent('acpPermission'), [{ id: 'acp-1', dshSessionId: 'dsh-1', requestId: 'p1', optionId: 'allow' }], 'and then it is');
    } finally { await page.unmount(); }
    // Stop, pressed again while the first press is on its way.
    const running = await up(t, { snapshot: agent({ busy: true }) });
    try {
      const held = deferred(); running.the.answer('acpCancel', () => held.promise);
      await clickOn(buttonLabelled(running.view(), '停止'));
      await clickOn(running.view(), '.rssh-native-composer-primary');
      assert.deepEqual(running.the.sent('acpCancel'), [{ id: 'acp-1', dshSessionId: 'dsh-1' }], 'the Agent is asked to stop once');
      held.resolve({ ok: true, session: agent({ busy: false }) }); await settle();
      assert.ok(buttonLabelled(running.view(), '发送'), 'and the composer offers to send again');
    } finally { await running.unmount(); }
  });
  // ---- A file the conversation names ----
  const tool = (seq, path, line, extra = {}) => event(seq, { type: 'tool_call', toolCallId: 'c' + seq, name: 'Read', kind: 'read', title: path, status: 'completed', locations: line === undefined ? [{ path }] : [{ path, line }], ...extra });
  // A conversation whose journal holds `events`, its work opened. Where `open` is given, it is what the way to a file does once
  // asked (by path and line, both recorded); with none given, the way is the harness's own, which records the path alone.
  async function withJournal(t, events, open) {
    const opened = [];
    const page = await up(t, { answered: { sessionBackend: () => ({ ok: true, canonicalRemotePath: '/work/app' }),
      acpEvents: { ok: true, events, cursor: { generation: 'g1', seq: events.length }, oldestSeq: 1, hasEarlier: false, session: agent({ cursor: { generation: 'g1', seq: events.length } }) } },
      ...(open === undefined ? {} : { props: { openRemoteFile: (path, line) => { opened.push([path, line]); return open(); } } }) });
    // The work of the turn is one process, folded until it is opened.
    for (const toggle of all(page.view(), '.rssh-process-disclosure .rssh-flow-toggle')) await clickOn(toggle);
    await settle(20);
    return { page, opened };
  }

  test('a tool whose location names a line with its file opens the file at that line — from the file button of its row, and from the button of that location in the tool\u2019s details; a location that names no line a file has opens the file as before', async t => {
    const events = [event(1, { type: 'turn_start' }), tool(2, '/work/app/lib/b.js', 12), tool(3, 'notes.md'), tool(4, 'zero.js', 0), tool(5, '/work/app/lib/d.js', 7, { rawInput: { offset: 3 } }), event(6, { type: 'stop', stopReason: 'end_turn', busy: false })];
    const { page, opened } = await withJournal(t, events, 'opened');
    try {
      const link = path => all(page.view(), '.rssh-native-tool-file-link').find(button => button.textContent === path);
      // The row of the tool: its file button carries the line on.
      assert.equal(link('/work/app/lib/b.js:12').title, '/work/app/lib/b.js:12');
      await clickOn(link('/work/app/lib/b.js:12'));
      assert.deepEqual(opened, [['lib/b.js', 12]], 'opened by its path in the workspace, at the twelfth line');
      // The button of that same location among the tool\u2019s locations, in its details.
      await clickOn(buttonNamed(page.view(), '/work/app/lib/b.js:12'));
      assert.deepEqual(opened.at(-1), ['lib/b.js', 12]);
      // The other locations in the details each carry their own line.
      await clickOn(buttonNamed(page.view(), '/work/app/lib/d.js:7'));
      assert.deepEqual(opened.at(-1), ['lib/d.js', 7]);
      // A location that names no line, and one that names none a file has (a file has no line 0, though the label shows it): the file opens without a line.
      assert.equal(link('zero.js:0').title, 'zero.js:0', 'shown as the tool named it');
      await clickOn(link('zero.js:0'));
      await clickOn(link('notes.md'));
      await clickOn(buttonNamed(page.view(), 'notes.md'));
      assert.deepEqual(opened, [['lib/b.js', 12], ['lib/b.js', 12], ['lib/d.js', 7], ['zero.js', undefined], ['notes.md', undefined], ['notes.md', undefined]], 'only the lines a file has were passed on');
    } finally { await page.unmount(); }
  });

  test('a path the Agent writes in back ticks in the text of a reply is a way to the file only when it is exactly a path a tool of this conversation reported: one that only ends like it, or lies in a folder of it, or that nothing reported, stays text', async t => {
    // The text of a reply is drawn by the app's own Markdown (src/client/native-body.js): a reported path is the app's own file mention, a button inside
    // the code; what is said of one that cannot be opened is drawn under the reply, as the app's component has no place beside the path.
    const reply = 'Changed `/work/app/lib/b.js` and `/etc/hosts`; not `lib/b.js`, `app/lib/b.js`, `b.js`, `/work/app/lib/`, `/work/app/lib/c.js` or `notes.md`.';
    const events = [event(1, { type: 'turn_start' }), tool(2, '/work/app/lib/b.js'), tool(3, '/etc/hosts'), event(4, { type: 'text', messageId: 'm1', text: reply }), event(5, { type: 'stop', stopReason: 'end_turn', busy: false })];
    const { page, opened } = await withJournal(t, events, () => 'opened');
    try {
      const replyText = one(page.view(), '.rssh-native-assistant');
      assert.equal(one(replyText, '.rssh-native-markdown'), null, 'drawn by the app’s own Markdown, not the plugin’s own renderer');
      // Exactly the two paths tools reported — nothing that merely looks like them.
      const ways = all(replyText, 'code button');
      assert.deepEqual(ways.map(button => button.textContent), ['/work/app/lib/b.js', '/etc/hosts'], 'the two reported paths are ways; the button carries the app’s link glyph before the path');
      assert.deepEqual(ways.map(button => [button.getAttribute('title'), button.getAttribute('aria-label')]), [['/work/app/lib/b.js', '/work/app/lib/b.js'], ['/etc/hosts', '/etc/hosts']], 'and the whole path is said to whoever rests on it or listens');
      assert.deepEqual(all(replyText, 'p code').map(code => code.textContent), ['/work/app/lib/b.js', '/etc/hosts', 'lib/b.js', 'app/lib/b.js', 'b.js', '/work/app/lib/', '/work/app/lib/c.js', 'notes.md'], 'the rest is code, as it was');
      assert.equal(all(replyText, 'a').length, 0, 'it is not a link of the web');
      assert.equal(all(replyText, '.rssh-path-mention-note').length, 0, 'nothing is said against any of them yet');
      // The file of the workspace opens, by its path in the workspace.
      await clickOn(ways[0]);
      assert.deepEqual([opened, all(replyText, '.rssh-path-mention-note').length], [[['lib/b.js', undefined]], 0], 'nothing is said against it');
      // A path outside the workspace opens in the conversation's read-only file dialog now; it is not asked of the sidebar.
      page.the.answer('sessionFileText', () => ({ ok: true, binary: false, content: '/etc/hosts text\n' }));
      await clickOn(all(replyText, 'code button')[1]); await settle();
      const outside = one(page.container, 'dialog.rssh-external-file-preview');
      assert.ok(outside, 'the outside path opens in a dialog over this conversation');
      assert.equal(text(one(outside, '.rssh-external-file-preview-path')), '/etc/hosts');
      assert.equal(text(one(outside, '.rssh-sent-text-preview')), '/etc/hosts text\n', 'showing the text the Host read for it');
      assert.deepEqual(opened, [['lib/b.js', undefined]], 'the sidebar file page is not opened for an outside path');
      assert.equal(all(replyText, '.rssh-path-mention-note').length, 0, 'and there is no “cannot open” note under the reply any more');
      await clickOn(buttonLabelled(outside, '关闭'));
      // Only the text of a reply: the same path in the body of a tool is not a way anywhere.
      assert.equal(all(page.view(), 'code button').length, 2);
    } finally { await page.unmount(); }
    // A way to the file that itself fails is said, with why.
    const thrown = await withJournal(t, events, () => { throw new Error('The panel is away'); });
    try {
      await clickOn(all(thrown.page.view(), '.rssh-native-assistant code button')[0]);
      assert.deepEqual(all(thrown.page.view(), '.rssh-path-mention-note').map(note => [note.getAttribute('role'), note.textContent]), [['alert', '输出没有打开：The panel is away']]);
    } finally { await thrown.page.unmount(); }
  });
}
