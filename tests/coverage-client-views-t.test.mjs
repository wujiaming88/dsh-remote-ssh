import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// The conversation pane of a remote Session (src/client/chat.js) referring to the app's own conversations, drawn into a real DOM and used as
// a person uses it: `@` typed, a conversation picked from the panel, its block above the composer removed, the message sent with it, the line
// under the sent message, and what is said when it cannot be sent now. The pane is given what the app gives it — the real pool of Session clients
// (src/client/session-pool.js), each a real SessionClient — and nothing of the pane's own is replaced. What stands in for something is the Host:
// the page's own `api()` and `stream()` are used unchanged, and only the network is replaced, by a `fetch` that records every request and
// answers each from a table the test writes, including the event stream of a subscription. What is looked at is what is drawn and what was
// sent to the Host. What the Host does with a message that refers to conversations is checked in session-reference-host.test.mjs.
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
  test('the conversation pane of a remote Session is drawn into a real DOM and used as a person uses it', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs DSH_NODE_EXECUTABLE (the DSH\'s Electron) and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; delete env.NODE_TEST_CONTEXT;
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
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDialogElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'WheelEvent', 'CustomEvent', 'MutationObserver', 'getComputedStyle', 'Range', 'DOMRect', 'File', 'DataTransfer', 'DragEvent', 'FocusEvent', 'location']) {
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
  const { act } = await import('react-dom/test-utils');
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
    const opened = [], sideChat = [], slots = [];
    const page = await mount(ChatPane, { backend, clients: pool, preferences: { transcriptView: 'standard' }, busyEnter: 'queue',
      renderFactorySlot: (...args) => { slots.push(args); return null; }, openRemoteFile: path => { opened.push(path); },
      inputActions: { insertQuote() {} }, askInSideChat: value => { sideChat.push(value); return true; }, ...props });
    const view = () => page.container.querySelector('.ra-acp');
    const editor = () => one(page.container, 'textarea.rssh-native-composer-input');
    const pane = () => page.container.querySelector('section.ra-acp-view');
    return { ...page, backend, the, pool, opened, sideChat, slots, view, editor, pane,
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
  const sessionRows = () => all(document, '.ra-acp-cmd-sessionRow');
  const sectionTitles = () => all(panel(), '.rssh-cmd-section-title').map(text);
  const referenceBlocks = () => all(document, '.rssh-native-composer-reference');
  const sentLines = () => all(document, '.rssh-native-user-referenceLine').map(text);
  const minutes = 60000;
  const candidate = (sessionId, title, extra = {}) => ({ sessionId, label: title, displayTitle: title, cwd: '/Users/x/proj', sameWorkspace: false, createdAt: 1, updatedAt: Date.now() - 5 * minutes, ...extra });
  const KERBEROS = 'Kerberos 登录排查';
  // The Host's answer: the conversations whose title, id or directory has what was typed, as its own picker searches.
  const conversations = args => ({ ok: true, home: '/Users/x', candidates: [
    candidate('s1', KERBEROS, { cwd: '/Users/x/other', updatedAt: Date.now() - 5 * minutes }), candidate('s2', 'Same place', { sameWorkspace: true }), candidate('s3', 'No directory', { cwd: undefined })]
    .filter(item => !args?.query || [item.label, item.sessionId, item.cwd].some(value => typeof value === 'string' && value.toLowerCase().includes(args.query.toLowerCase()))) });
  const files = () => ({ ok: true, entries: [{ name: 'readme.md', type: 'file', description: 'Read me first' }] });
  const withCandidates = { sessionFiles: files, sessionReferenceCandidates: conversations };

  test('typing "@" asks the Host for the app\'s own conversations and lists them under 「对话」, after the files — by the title the app shows, with where and how long ago; nothing is listed until the Host answers, and nothing at all when it fails', async t => {
    const waiting = deferred();
    let listing = () => waiting.promise;
    const page = await up(t, { answered: { sessionFiles: files, sessionReferenceCandidates: args => listing(args) } });
    try {
      await typeInto(page.editor(), 'see @'); await settle(260);
      assert.deepEqual(page.the.sent('sessionReferenceCandidates'), [{ sessionId: 'dsh-1', query: '' }], 'the conversations that may be referred to are asked of the Host, for this Session, while the panel is open');
      assert.deepEqual(sectionTitles(), ['文件与文件夹'], 'the files are listed at once; of conversations there is nothing yet — no row, no title, no words that there are none');
      assert.deepEqual([sessionRows().length, text(panel()).includes('无匹配对话')], [0, false]);
      assert.deepEqual(fileRows().map(node => text(one(node, '.ra-acp-cmd-label'))), ['readme.md'], 'and the files are as they were');
      waiting.resolve(conversations({ query: '' })); await settle();
      assert.deepEqual(sectionTitles(), ['文件与文件夹', '对话'], 'the conversations follow the files, under the app\'s own word for them');
      assert.equal(panel().getAttribute('aria-label'), '引用远端工作区文件或对话');
      assert.deepEqual(sessionRows().map(node => text(one(node, '.ra-acp-cmd-sessionName'))), [KERBEROS, 'Same place', 'No directory'], 'each by the title the app shows it by');
      assert.deepEqual(sessionRows().map(node => text(one(node, '.ra-acp-cmd-sessionDetail'))), ['~/other · 5分钟', '5分钟', '（无工作目录） · 5分钟'],
        'where each is — from the home directory the Host named, or not at all when it is where this conversation is or has nowhere — and how long ago');
      assert.ok(sessionRows().every(node => one(node, '.ra-acp-cmd-sessionIcon svg')), 'each with the app\'s mark of a conversation');
      assert.deepEqual(sessionRows().map(node => node.title), [KERBEROS, 'Same place', 'No directory']);
      // Written on, the Host is asked again with what was typed; until it answers, the conversations it listed for other words are not shown.
      const narrowed = deferred(); listing = () => narrowed.promise;
      await typeInto(page.editor(), 'see @kerb'); await settle(260);
      assert.deepEqual(page.the.sent('sessionReferenceCandidates').at(-1), { sessionId: 'dsh-1', query: 'kerb' });
      // (The files are asked for again as well, and are not listed until the Host answers that either.)
      assert.deepEqual([sessionRows().length, sectionTitles()], [0, []], 'nothing is listed for words the Host has not answered');
      narrowed.resolve({ ok: true, home: '/Users/x', candidates: [candidate('s1', KERBEROS, { cwd: '/Users/x/other' })] }); await settle();
      assert.deepEqual(sessionRows().map(node => text(one(node, '.ra-acp-cmd-sessionName'))), [KERBEROS], 'what the Host answered for those words');
      // The Host answers that there are none: said so, in the app\'s words, and nothing else.
      listing = () => ({ ok: true, home: '/Users/x', candidates: [] });
      await typeInto(page.editor(), 'see @nothing'); await settle(260);
      // (Nothing was typed that matches a file either, which is said in its own place.)
      assert.deepEqual([sessionRows().length, sectionTitles(), all(panel(), '[role="status"]').map(text)], [0, [], ['无匹配文件', '无匹配对话']]);
      // The Host fails: a failure is not a list that says there are none.
      for (const failure of [() => ({ ok: false, error: { code: 'remote_ssh_error', message: 'The records cannot be read' } }), () => { throw new TypeError('Failed to fetch'); }]) {
        listing = failure;
        await typeInto(page.editor(), 'see @again'); await settle(260);
        assert.deepEqual([sessionRows().length, sectionTitles(), all(panel(), '[role="status"]').map(text)], [0, [], ['无匹配文件']],
          'no conversation is listed and it is not said that there are none: a failure is not an empty list');
      }
      // The panel closed, the Host is not asked again.
      await keyOn(page.editor(), 'Escape');
      listing = conversations;
      const asked = page.the.sent('sessionReferenceCandidates').length;
      await typeInto(page.editor(), 'see them'); await settle(260);
      assert.equal(page.the.sent('sessionReferenceCandidates').length, asked, 'not asked while the panel is closed');
    } finally { await page.unmount(); }
  });

  test('a conversation picked from the panel — with Enter or the pointer — becomes a block above the composer with its title and a way to remove it; the words typed to find it leave the draft', async t => {
    const page = await up(t, { answered: withCandidates });
    try {
      await typeInto(page.editor(), 'what about @'); await settle(260);
      // The first row — a file — is highlighted to begin with; the arrow keys reach the conversations after the files.
      assert.equal(fileRows()[0].getAttribute('aria-current'), 'true', 'the first row is highlighted to begin with');
      assert.equal(sessionRows()[0].getAttribute('aria-current'), null);
      await keyOn(page.editor(), 'ArrowDown');
      assert.equal(sessionRows()[0].getAttribute('aria-current'), 'true', 'ArrowDown moves the highlight from the files to the conversations');
      await keyOn(page.editor(), 'ArrowDown'); await keyOn(page.editor(), 'ArrowUp');
      await keyOn(page.editor(), 'Enter');
      assert.equal(page.editor().value, 'what about ', 'Enter picks the highlighted conversation and takes the mention out of the draft');
      assert.ok(panel() === null, 'the panel closes');
      assert.deepEqual(page.the.sent('acpPrompt'), [], 'nothing is sent by choosing a conversation');
      assert.deepEqual(referenceBlocks().map(text), [KERBEROS + '×'], 'a block above the composer names it');
      assert.ok(one(referenceBlocks()[0], '.rssh-native-composer-referenceIcon svg'), 'with the app\'s mark of a conversation');
      assert.equal(buttonLabelled(referenceBlocks()[0], '移除引用的对话: ' + KERBEROS).title, '移除引用的对话', 'and a way to take it back, named');
      // With the pointer, the press does not take the focus out of the text.
      await typeInto(page.editor(), 'what about @same'); await settle(260);
      const down = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true });
      await use(sessionRows()[0], down);
      assert.equal(down.defaultPrevented, true, 'the pointer\'s press is kept from moving the focus');
      assert.deepEqual([page.editor().value, referenceBlocks().map(node => text(one(node, '.rssh-native-composer-referenceLabel')))], ['what about ', [KERBEROS, 'Same place']]);
      // The same conversation again is not added twice, and nothing is said of it.
      await typeInto(page.editor(), '@kerb'); await settle(260);
      await clickOn(sessionRows()[0]);
      assert.deepEqual([referenceBlocks().length, text(page.notice())], [2, '']);
      // At most three; a fourth is not added, and it is said why.
      await typeInto(page.editor(), '@no'); await settle(260);
      await clickOn(sessionRows()[0]);
      assert.equal(referenceBlocks().length, 3, 'three conversations may be referred to');
      page.the.answer('sessionReferenceCandidates', () => ({ ok: true, home: '/Users/x', candidates: [candidate('s9', 'A fourth')] }));
      await typeInto(page.editor(), '@fourth'); await settle(260);
      await keyOn(page.editor(), 'Enter');
      assert.deepEqual([referenceBlocks().length, text(page.notice()), page.editor().value], [3, '每条消息最多引用 3 个对话。', ''], 'a fourth is not added; the reason is said where the message is written');
      // Removed, a block is gone and its place is free again; the draft is as it was.
      await clickOn(buttonLabelled(referenceBlocks()[1], '移除引用的对话: Same place'));
      assert.deepEqual(referenceBlocks().map(node => text(one(node, '.rssh-native-composer-referenceLabel'))), [KERBEROS, 'No directory']);
      await typeInto(page.editor(), 'and @fourth'); await settle(260);
      await keyOn(page.editor(), 'Enter');
      assert.deepEqual([referenceBlocks().length, page.editor().value], [3, 'and ']);
    } finally { await page.unmount(); }
    // The conversations a draft refers to are kept with it, as the draft is: a page opened again shows them.
    const again = await up(t, { answered: withCandidates });
    try {
      assert.deepEqual([again.editor().value, referenceBlocks().map(node => text(one(node, '.rssh-native-composer-referenceLabel')))], ['and ', [KERBEROS, 'No directory', 'A fourth']], 'the draft and the conversations it refers to');
      await clickOn(buttonLabelled(referenceBlocks()[0], '移除引用的对话: ' + KERBEROS));
      assert.equal(referenceBlocks().length, 2);
    } finally { await again.unmount(); }
  });

  test('a message that refers to conversations is sent with their titles first and their ids beside the text, and under the sent message each is named with how many of its messages were kept — or that it could not be read', async t => {
    const page = await up(t, { answered: withCandidates });
    try {
      await typeInto(page.editor(), '@kerb'); await settle(260);
      await keyOn(page.editor(), 'Enter');
      await typeInto(page.editor(), '@no'); await settle(260);
      await keyOn(page.editor(), 'Enter');
      assert.equal(referenceBlocks().length, 2, 'two conversations are referred to');
      await clickOn(sendButton(page)); await settle();
      const wire = page.the.sent('acpPrompt').at(-1);
      // A draft that refers to conversations and says nothing else is a message too: it begins with their titles, as the app writes one chosen with `@`.
      assert.deepEqual({ text: wire.text, attachments: wire.attachments, references: wire.references }, { text: '@' + KERBEROS + ' @No directory', attachments: [],
        references: [{ sessionId: 's1', label: KERBEROS }, { sessionId: 's3', label: 'No directory' }] }, 'and the conversations are sent beside the text, by id and title');
      assert.equal(page.the.sent('acpPrompt').length, 1, 'one message is sent');
      // What the Host sent on is what the journal says of each conversation. (The Host's events are numbered on through the subscription:
      // each stream here carries the numbering on from the last.)
      let seq = 0; const nextEvent = patch => event(++seq, patch);
      const prompt = page.the.streams.prompts.at(-1), requestId = wire.requestId;
      const references = [{ sessionId: 's1', label: KERBEROS, retainedMessages: 5, omittedMessages: 3, omittedBytes: 33000, truncated: true },
        { sessionId: 's3', label: 'No directory', retainedMessages: 2, omittedMessages: 0, omittedBytes: 0, truncated: false }];
      await act(async () => { prompt.send(nextEvent({ type: 'request_ack', requestId })); prompt.send(nextEvent({ type: 'user_message', requestId, text: wire.text, references }));
        prompt.send(nextEvent({ type: 'turn_start' })); prompt.send(nextEvent({ type: 'text', messageId: 'm1', text: 'They say…' })); prompt.send(nextEvent({ type: 'stop', stopReason: 'end_turn', busy: false })); prompt.end(); });
      await settle();
      assert.deepEqual(sentLines(), ['引用会话 · ' + KERBEROS + ' · 保留 5 条 · 省略 3 条 · 已截断', '引用会话 · No directory · 保留 2 条 · 省略 0 条'],
        'one line under the sent message for each conversation, with the counts the Host gave');
      assert.equal(all(document, '.rssh-native-user-referenceIcon svg').length, 2, 'each with the app\'s mark');
      assert.match(text(one(document, '.rssh-native-user-bubble')), /@Kerberos 登录排查 @No directory/, 'the message itself begins with the titles');
      // The message sent, its conversations went with it.
      assert.deepEqual([referenceBlocks().length, page.editor().value], [0, '']);
      // A conversation that could not be read is said of under the message, and not counted.
      await typeInto(page.editor(), '@same'); await settle(260);
      await keyOn(page.editor(), 'Enter');
      await typeInto(page.editor(), 'and this one');
      const before = page.the.sent('acpPrompt').length;
      await clickOn(sendButton(page)); await settle();
      assert.equal(page.the.sent('acpPrompt').length, before + 1);
      const next = page.the.sent('acpPrompt').at(-1), stream = page.the.streams.prompts.at(-1);
      assert.equal(next.text, '@Same place\n\nand this one', 'the titles first, then what the person wrote');
      await act(async () => { stream.send(nextEvent({ type: 'request_ack', requestId: next.requestId })); stream.send(nextEvent({ type: 'user_message', requestId: next.requestId, text: next.text,
        references: [{ sessionId: 's2', label: 'Same place', unreadable: true, reason: 'SESSION_QUERY_CORRUPT_SESSION' }] })); stream.send(nextEvent({ type: 'turn_start' }));
        stream.send(nextEvent({ type: 'stop', stopReason: 'end_turn', busy: false })); stream.end(); });
      await settle();
      assert.equal(sentLines().at(-1), '引用会话 · Same place · 无法读取，未发送');
      // A record that says nothing honest of a conversation says nothing under the message.
      await typeInto(page.editor(), '@same'); await settle(260);
      await keyOn(page.editor(), 'Enter');
      await clickOn(sendButton(page)); await settle();
      const last = page.the.sent('acpPrompt').at(-1), channel = page.the.streams.prompts.at(-1);
      await act(async () => { channel.send(nextEvent({ type: 'request_ack', requestId: last.requestId })); channel.send(nextEvent({ type: 'user_message', requestId: last.requestId, text: last.text, references: [{ label: 'Same place' }] }));
        channel.send(nextEvent({ type: 'stop', stopReason: 'end_turn', busy: false })); channel.end(); });
      await settle();
      assert.equal(sentLines().length, 3, 'a record without counts is not drawn as one with numbers made up');
    } finally { await page.unmount(); }
  });

  test('a message that refers to conversations is not steered into a running turn: it is not sent, the person is told, and the draft keeps it — and "send now" on such a queued message is refused the same way', async t => {
    const steering = { steering: { supported: true } };
    const running = () => agent({ busy: true, capabilities: steering });
    const page = await up(t, { snapshot: running(), props: { busyEnter: 'steer' }, answered: withCandidates });
    try {
      await typeInto(page.editor(), '@kerb'); await settle(260);
      await keyOn(page.editor(), 'Enter');
      await typeInto(page.editor(), 'while you work');
      await keyOn(page.editor(), 'Enter'); await settle();
      assert.deepEqual([page.the.sent('acpSteer').length, page.the.sent('acpQueue').length, page.the.sent('acpPrompt').length], [0, 0, 0], 'nothing is sent');
      assert.equal(text(page.notice()), '引用了对话的消息不能追加到正在运行的一轮，本次未发送。请改为排队发送：本轮结束后它会作为新的消息发送。草稿已保留。', 'the person is told why, where the message was written');
      assert.deepEqual([page.editor().value, referenceBlocks().length], ['while you work', 1], 'and the draft keeps the message and its conversation');
      // Chosen to queue instead — the other Enter — it is queued with its conversation.
      page.the.answer('acpQueue', args => ({ ok: true, accepted: true, outcome: 'queued', delivery: 'queued', requestId: args.requestId, session: running() }));
      await keyOn(page.editor(), 'Enter', { metaKey: true }); await settle();
      const queued = page.the.sent('acpQueue')[0];
      assert.deepEqual([queued.text, queued.references], ['@' + KERBEROS + '\n\nwhile you work', [{ sessionId: 's1', label: KERBEROS }]], 'the accelerated Enter queues it, with the conversation it refers to');
    } finally { await page.unmount(); }
    // Such a message waits in the queue. Asked to be sent into the turn now, the Host refuses, and the queue says so.
    const queue = [{ requestId: 'q1', text: '@' + KERBEROS + '\n\nwhile you work', attachments: [], references: [{ sessionId: 's1', label: KERBEROS }] }];
    const waiting = await up(t, { snapshot: agent({ busy: true, capabilities: steering, queuedMessages: queue }) });
    try {
      const row = () => one(waiting.view(), '.rssh-native-queue-row'), said = () => one(waiting.view(), '.rssh-native-queue-error');
      waiting.the.answer('acpPromoteQueued', () => ({ response: { status: 400 }, answer: refusal('reference_not_steered', 'a message that references sessions cannot be steered') }));
      await clickOn(buttonLabelled(row(), '立即发送')); await settle();
      assert.deepEqual(waiting.the.sent('acpPromoteQueued'), [{ id: 'acp-1', dshSessionId: 'dsh-1', targetRequestId: 'q1' }], 'sending it into the turn now is asked of the Host');
      assert.equal(text(said()), '这条消息引用了对话，不能立即发送到正在运行的 turn；它仍在队列中，会在本轮结束后作为新的消息发送。', 'and the refusal is given in its own terms');
      assert.equal(text(one(row(), '.rssh-native-queue-preview')).replace(/\s+/g, ' '), '@' + KERBEROS + ' while you work', 'with the message still listed');
    } finally { await waiting.unmount(); }
  });
}
