import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('coverage-client-views-t.test.mjs');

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
  const { ACP_AGENTS } = await import('../lib/acp-agents.js');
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
  // What stands under a sent message for the conversations it referred to: the line that opens, and — opened — one line for each, in its parts.
  const recallRows = () => all(document, '.rssh-native-user-referenceToggle');
  const recallLines = () => all(document, '.rssh-native-user-recall').map(node => all(node, '.rssh-native-user-recallLabel, .rssh-native-user-recallPart').map(text));
  const openRecall = async row => { if (row.getAttribute('aria-expanded') !== 'true') await clickOn(row); };
  const minutes = 60000;
  const candidate = (sessionId, title, extra = {}) => ({ sessionId, label: title, displayTitle: title, cwd: '/Users/x/proj', sameWorkspace: false, createdAt: 1, updatedAt: Date.now() - 5 * minutes, ...extra });
  const KERBEROS = 'Kerberos 登录排查';
  // The Host's answer: the conversations whose title, id or directory has what was typed, as its own picker searches.
  // The Host's answer says which conversation and which words it answers (lib/index.js echoes them).
  const conversations = args => ({ ok: true, sessionId: args.sessionId, query: args.query, home: '/Users/x', candidates: [
    candidate('s1', KERBEROS, { cwd: '/Users/x/other', updatedAt: Date.now() - 5 * minutes }), candidate('s2', 'Same place', { sameWorkspace: true }), candidate('s3', 'No directory', { cwd: undefined })]
    .filter(item => !args?.query || [item.label, item.sessionId, item.cwd].some(value => typeof value === 'string' && value.toLowerCase().includes(args.query.toLowerCase()))) });
  const files = () => ({ ok: true, entries: [{ name: 'readme.md', type: 'file', description: 'Read me first' }] });
  // The Host's answer to the conversation `dsh-1` for some words: the words echoed, and what it listed for them.
  const listed = (query, candidates) => ({ ok: true, sessionId: 'dsh-1', query, home: '/Users/x', candidates });
  const withCandidates = { sessionFiles: files, sessionReferenceCandidates: conversations };
  // A conversation of the plugin's own, on a remote host, as the Host lists one (lib/session-reference.js): where it runs is only what its record
  // reported — the Agent by its id and the host by the name the record gives. Its directory is where its Session is on this machine, as for one of
  // the app's own; the directory it worked in on its host is not in what the Host lists.
  const REMOTE = { kind: 'remote', agent: 'claude', hostLabel: 'devbox' };
  const remote = (sessionId, title, extra = {}) => candidate(sessionId, title, { cwd: '/Users/x/at-home', origin: REMOTE, ...extra });
  const FAR = '远端：登录排查';
  // The Host's answer from a listing that mixes the app's own conversations with the plugin's remote ones, in the order the Host listed them, and
  // that searches — as the Host does — everything a row shows: the id, the directory, the titles, the Agent and the host.
  const mixed = args => {
    const needle = String(args?.query ?? '').toLowerCase();
    const shown = row => [row.sessionId, row.cwd, row.label, row.displayTitle, ACP_AGENTS[row.origin?.agent]?.label ?? row.origin?.agent, row.origin?.hostLabel];
    return listed(args.query, [candidate('s1', KERBEROS, { cwd: '/Users/x/other' }), remote('r1', FAR, { sameWorkspace: true }),
      remote('r2', 'Build failure', { cwd: '/Users/x/elsewhere', origin: { kind: 'remote', agent: 'codex' }, updatedAt: Date.now() - 3 * 60 * minutes })]
      .filter(row => !needle || shown(row).some(value => typeof value === 'string' && value.toLowerCase().includes(needle))));
  };
  const withMixed = { sessionFiles: files, sessionReferenceCandidates: mixed };
  // The journal's record of a message's references, as the Host writes one (lib/session-reference.js): what was kept of each conversation, and
  // — for one of the plugin's own — where it runs. A remote conversation is read back from its end, so what was left out may be only a least.
  const journalled = (sessionId, label, extra = {}) => ({ sessionId, label, retainedMessages: 5, omittedMessages: 3, omittedBytes: 33000, truncated: true, ...extra });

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
      waiting.resolve(conversations({ sessionId: 'dsh-1', query: '' })); await settle();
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
      narrowed.resolve(listed('kerb', [candidate('s1', KERBEROS, { cwd: '/Users/x/other' })])); await settle();
      assert.deepEqual(sessionRows().map(node => text(one(node, '.ra-acp-cmd-sessionName'))), [KERBEROS], 'what the Host answered for those words');
      // The Host answers that there are none: said so, in the app\'s words, and nothing else.
      listing = () => (listed('nothing', []));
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
      assert.deepEqual([referenceBlocks().length, page.said()], [2, []], 'nothing is said against the two');
      // At most three; a fourth is not added, and it is said why.
      await typeInto(page.editor(), '@no'); await settle(260);
      await clickOn(sessionRows()[0]);
      assert.equal(referenceBlocks().length, 3, 'three conversations may be referred to');
      page.the.answer('sessionReferenceCandidates', () => (listed('fourth', [candidate('s9', 'A fourth')])));
      await typeInto(page.editor(), '@fourth'); await settle(260);
      await keyOn(page.editor(), 'Enter');
      assert.deepEqual([referenceBlocks().length, (page.said().at(-1) ?? ''), page.editor().value], [3, '每条消息最多引用 3 个对话。', ''], 'a fourth is not added; the reason is said by the app\u2019s notice');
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
      // Under the message one line, as the app\'s own: 「跨会话召回」 and the conversations by title. Nothing is open until it is opened.
      assert.deepEqual([recallRows().map(text), recallLines().length, recallRows()[0].getAttribute('aria-expanded')],
        [['跨会话召回 · ' + KERBEROS + ', No directory'], 0, 'false'], 'one line under the sent message names what was recalled and the conversations');
      assert.ok(one(recallRows()[0], '.rssh-native-user-referenceIcon svg'), 'with the app\'s mark of a conversation');
      // Opened: one line for each conversation, with the counts the Host gave — each count a whole of its own, so that a narrow window
      // wraps between the parts and never inside a number.
      await openRecall(recallRows()[0]);
      assert.deepEqual([recallRows()[0].getAttribute('aria-expanded'), one(recallRows()[0].parentElement, 'ul')?.id, recallLines()],
        ['true', recallRows()[0].getAttribute('aria-controls'), [[KERBEROS, '保留 5 条', '省略 3 条', '已截断'], ['No directory', '保留 2 条', '省略 0 条']]],
        'opened, each conversation with how many of its messages were kept and how many left out, and that it was cut');
      // Closed again.
      await clickOn(recallRows()[0]);
      assert.deepEqual([recallRows()[0].getAttribute('aria-expanded'), one(document, '.rssh-native-user-recalls')], ['false', null]);
      await openRecall(recallRows()[0]);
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
      // A conversation that could not be read is named in the line, and said so of under it — not counted.
      assert.equal(text(recallRows().at(-1)), '跨会话召回 · Same place');
      await openRecall(recallRows().at(-1));
      assert.deepEqual(recallLines().at(-1), ['Same place', '无法读取，未发送']);
      // A record that says nothing honest of a conversation says nothing under the message.
      await typeInto(page.editor(), '@same'); await settle(260);
      await keyOn(page.editor(), 'Enter');
      await clickOn(sendButton(page)); await settle();
      const last = page.the.sent('acpPrompt').at(-1), channel = page.the.streams.prompts.at(-1);
      await act(async () => { channel.send(nextEvent({ type: 'request_ack', requestId: last.requestId })); channel.send(nextEvent({ type: 'user_message', requestId: last.requestId, text: last.text, references: [{ label: 'Same place' }] }));
        channel.send(nextEvent({ type: 'stop', stopReason: 'end_turn', busy: false })); channel.end(); });
      await settle();
      assert.equal(recallRows().length, 2, 'a record without counts is not drawn as one with numbers made up');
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
      assert.equal((page.said().at(-1) ?? ''), '引用了对话的消息不能追加到正在运行的一轮，本次未发送。请改为排队发送：本轮结束后它会作为新的消息发送。草稿已保留。', 'the person is told why, by the app\u2019s notice');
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
      const row = () => one(waiting.view(), '.rssh-native-queue-row'), said = () => waiting.said().at(-1);
      waiting.the.answer('acpPromoteQueued', () => ({ response: { status: 400 }, answer: refusal('reference_not_steered', 'a message that references sessions cannot be steered') }));
      await clickOn(buttonLabelled(row(), '立即发送')); await settle();
      assert.deepEqual(waiting.the.sent('acpPromoteQueued'), [{ id: 'acp-1', dshSessionId: 'dsh-1', targetRequestId: 'q1' }], 'sending it into the turn now is asked of the Host');
      // The row says in one sentence what became of the message; the sentence that explains it at length is the row's hover text.
      assert.equal(said(), '消息引用了对话，会在本轮结束后发送。', 'and the refusal is given in its own terms, in one sentence, by the notice');
      assert.equal(one(waiting.view(), '.rssh-native-queue-error'), null, 'said briefly, not as a standing row');
      assert.equal(text(one(row(), '.rssh-native-queue-preview')).replace(/\s+/g, ' '), '@' + KERBEROS + ' while you work', 'with the message still listed');
    } finally { await waiting.unmount(); }
  });

  // The caret set where a test wants it in the editor, as a person's arrow key or click puts it — which the editor then reports.
  const setCaret = (editor, at) => editor.setSelectionRange(at, at);
  const caretAt = (editor, how = 'key') => use(editor, how === 'click' ? new window.MouseEvent('click', { bubbles: true, cancelable: true })
    : new window.KeyboardEvent('keyup', { key: 'ArrowLeft', bubbles: true, cancelable: true }));

  test('the `@` panel is the caret\'s: it opens at the start of the text or of a later line, or after a space, for what was typed up to the caret — typed, typed twice or pasted — and not for an `@` inside a word', async t => {
    const page = await up(t, { answered: withCandidates });
    try {
      const asked = () => page.the.sent('sessionReferenceCandidates').at(-1)?.query, names = () => sessionRows().map(node => text(one(node, '.ra-acp-cmd-sessionName')));
      // Typed at the start of the text.
      await typeInto(page.editor(), '@kerb'); await settle(260);
      assert.deepEqual([panel() !== null, asked(), names()], [true, 'kerb', [KERBEROS]]);
      // Typed at the start of a later line.
      await typeInto(page.editor(), 'first line\n@kerb'); await settle(260);
      assert.deepEqual([asked(), names()], ['kerb', [KERBEROS]], 'the `@` is at the start of a line that is not the first');
      // Inside a word — an address in the text: no panel opens, and the Host is not asked.
      const before = page.the.sent('sessionReferenceCandidates').length;
      await typeInto(page.editor(), 'write to a@b.com'); await settle(260);
      assert.deepEqual([panel(), page.the.sent('sessionReferenceCandidates').length], [null, before]);
      // Pasted: the text arrives at once, with the caret after it, and its `@` opens the panel as a typed one does.
      await typeInto(page.editor(), 'see @kerb'); await settle(260);
      assert.deepEqual([asked(), names()], ['kerb', [KERBEROS]]);
      // What was typed is taken up to the caret, not to the end of the text. With other words after it the panel is closed
      // at the end of the text; the caret set right after the words by an arrow key opens it for them; a click elsewhere closes it.
      await typeInto(page.editor(), 'see @kerb and more');
      assert.equal(panel(), null, 'the caret is at the end of the text, after other words');
      setCaret(page.editor(), 9); await caretAt(page.editor()); await settle(260);
      assert.deepEqual([panel() !== null, asked(), names()], [true, 'kerb', [KERBEROS]], 'the panel is for the `@` whose words end at the caret');
      setCaret(page.editor(), 4); await caretAt(page.editor(), 'click');
      assert.equal(panel(), null, 'a click elsewhere in the text closes it');
      // Typed twice: the panel is for the second `@`; choosing takes that one out and leaves the first as it was typed.
      await typeInto(page.editor(), '@no @kerb'); await settle(260);
      assert.deepEqual([asked(), names()], ['kerb', [KERBEROS]]);
      await keyOn(page.editor(), 'Enter');
      assert.deepEqual([page.editor().value, referenceBlocks().map(node => text(one(node, '.rssh-native-composer-referenceLabel')))], ['@no ', [KERBEROS]], 'the second is taken out; the first stays');
      setCaret(page.editor(), 3); await caretAt(page.editor()); await settle(260);
      assert.deepEqual([asked(), names()], ['no', ['No directory']], 'with the caret set after the first, the panel is for it');
      await keyOn(page.editor(), 'Enter');
      assert.deepEqual([page.editor().value, referenceBlocks().length], [' ', 2]);
      // Closed with Escape, the panel stays closed while the caret stays right after the words — through the key\'s own release and a click where
      // it is, as in the app\'s own menu — until a word is typed or the caret moves.
      await typeInto(page.editor(), '@ke'); await settle(260);
      assert.ok(panel() !== null);
      await keyOn(page.editor(), 'Escape');
      await use(page.editor(), new window.KeyboardEvent('keyup', { key: 'Escape', bubbles: true, cancelable: true }));
      assert.equal(panel(), null, 'the release of the key that closed it does not open it again');
      await caretAt(page.editor(), 'click');
      assert.equal(panel(), null, 'nor does a click where the caret is');
      await typeInto(page.editor(), '@kex'); await settle(260);
      assert.deepEqual([panel() !== null, asked()], [true, 'kex'], 'a word typed opens it again');
      await keyOn(page.editor(), 'Escape');
      await caretAt(page.editor(), 'click');
      assert.equal(panel(), null);
      setCaret(page.editor(), 0); await caretAt(page.editor(), 'click');
      assert.equal(panel(), null, 'the caret moved off the words: still nothing to open for');
      // A file and a folder are taken from where the caret is as well: what follows the caret stays.
      page.the.answer('sessionFiles', () => ({ ok: true, entries: [{ name: 'readme.md', type: 'file', description: 'Read me first' }, { name: 'src', type: 'directory' }] }));
      await typeInto(page.editor(), 'see @src and more');
      setCaret(page.editor(), 8); await caretAt(page.editor()); await settle(260);
      assert.deepEqual(fileRows().map(node => text(one(node, '.ra-acp-cmd-label'))), ['src']);
      await keyOn(page.editor(), 'Enter');
      assert.deepEqual([page.editor().value, panel()], ['see @src/ and more', null], 'the folder\'s path is written where the `@` was; a browser puts the caret at the end of a rewritten text, past other words, so the panel closes');
      await typeInto(page.editor(), 'see @read and more');
      setCaret(page.editor(), 9); await caretAt(page.editor()); await settle(260);
      await keyOn(page.editor(), 'Tab');
      assert.deepEqual([page.editor().value, all(page.container, '.rssh-native-file-card').length], ['see  and more', 1], 'Tab picks as Enter does: the file is attached, and the rest of the text is as it was');
    } finally { await page.unmount(); }
  });

  test('a quoted `@"…` is for files alone, as in the app: the conversations are not asked for and none is listed — neither rows nor the words that there are none', async t => {
    const page = await up(t, { answered: withCandidates });
    try {
      await typeInto(page.editor(), '@kerb'); await settle(260);
      assert.deepEqual([sessionRows().length, page.the.sent('sessionReferenceCandidates').length], [1, 1]);
      // The quote typed after the `@`: the words are the same, but they are no longer an ask for conversations, and the answer
      // given for the unquoted words is not shown for them.
      await typeInto(page.editor(), '@"kerb'); await settle(260);
      assert.deepEqual([sessionRows().length, page.the.sent('sessionReferenceCandidates').length, sectionTitles(), text(panel()).includes('对话')], [0, 1, [], false]);
      // The files are looked for by the words without the quote.
      await typeInto(page.editor(), '@"read'); await settle(260);
      assert.deepEqual([page.the.sent('sessionFiles').at(-1).path, fileRows().map(node => text(one(node, '.ra-acp-cmd-label')))], ['.', ['readme.md']]);
      assert.deepEqual(all(panel(), '[role="status"]').map(text), [], 'nothing is said of conversations');
      // The quote taken back, the conversations are asked for again.
      await typeInto(page.editor(), '@read'); await settle(260);
      assert.deepEqual([page.the.sent('sessionReferenceCandidates').at(-1).query, all(panel(), '[role="status"]').map(text)], ['read', ['无匹配对话']]);
    } finally { await page.unmount(); }
  });

  test('a pick by a touch or a screen reader — a click with no press before it — gives the text its focus back; and a listing of conversations that failed is said once, in the notice line, while the files are still offered', async t => {
    const page = await up(t, { answered: withCandidates });
    try {
      const noticeLine = () => one(page.container, '.rssh-native-composer-notice[role="status"]');
      await typeInto(page.editor(), '@kerb'); await settle(260);
      sessionRows()[0].focus();
      assert.equal(document.activeElement, sessionRows()[0], 'the row has the focus, as a screen reader\'s activation leaves it');
      await clickOn(sessionRows()[0]);
      assert.deepEqual([document.activeElement, referenceBlocks().length], [page.editor(), 1], 'the focus is back in the text, and the conversation is referred to');
      page.the.answer('sessionFiles', () => ({ ok: true, entries: [{ name: 'src', type: 'directory' }, { name: 'readme.md', type: 'file' }] }));
      await typeInto(page.editor(), '@read'); await settle(260);
      fileRows()[0].focus(); await clickOn(fileRows()[0]);
      assert.deepEqual([document.activeElement, all(page.container, '.rssh-native-file-card').length], [page.editor(), 1], 'a file picked: the same');
      await typeInto(page.editor(), '@src'); await settle(260);
      fileRows()[0].focus(); await clickOn(fileRows()[0]);
      assert.deepEqual([document.activeElement, page.editor().value], [page.editor(), '@src/'], 'a folder entered: the same, inside it');
      // The Host fails to list the conversations: no row, one sentence in the notice line, no error said, and the files are as they were.
      const failed = '无法读取对话列表。';
      page.the.answer('sessionReferenceCandidates', () => ({ ok: false, error: { code: 'session_query_failed', message: 'The records cannot be read' } }));
      await typeInto(page.editor(), '@'); await settle(260);
      assert.deepEqual([sessionRows().length, fileRows().map(node => text(one(node, '.ra-acp-cmd-label'))), text(noticeLine()), page.alerts()],
        [0, ['src', 'readme.md'], failed, []], 'said where the message is written, once');
      page.the.answer('sessionReferenceCandidates', () => { throw new TypeError('Failed to fetch'); });
      await typeInto(page.editor(), '@r'); await settle(260);
      assert.deepEqual([sessionRows().length, text(noticeLine())], [0, failed], 'a link that failed says the same');
      // Answered again, the sentence is gone and the conversations are listed.
      page.the.answer('sessionReferenceCandidates', conversations);
      await typeInto(page.editor(), '@kerb'); await settle(260);
      assert.deepEqual([sessionRows().length, noticeLine()], [1, null]);
      // Failed once more, and then the panel closed: nothing stays said.
      page.the.answer('sessionReferenceCandidates', () => ({ ok: false, error: { code: 'session_query_failed', message: 'nope' } }));
      await typeInto(page.editor(), '@kerberos'); await settle(260);
      assert.equal(text(noticeLine()), failed);
      await keyOn(page.editor(), 'Escape');
      assert.deepEqual([panel(), noticeLine()], [null, null]);
    } finally { await page.unmount(); }
  });

  test('while an input method is composing the panel takes no key, as the app\'s own does not: nothing is picked, the highlight does not move and the panel is not closed', async t => {
    const page = await up(t, { answered: withCandidates });
    try {
      await typeInto(page.editor(), '@ke'); await settle(260);
      const highlighted = () => all(panel(), '[aria-current="true"]').map(node => node.getAttribute('data-index'));
      assert.deepEqual(highlighted(), ['0']);
      for (const [key, more] of [['Enter', { isComposing: true }], ['ArrowDown', { keyCode: 229 }], ['Tab', { isComposing: true }], ['Escape', { keyCode: 229 }]]) {
        await keyOn(page.editor(), key, more);
        assert.deepEqual([referenceBlocks().length, page.editor().value, highlighted(), panel() !== null], [0, '@ke', ['0'], true], key + ' while composing is left to the input method');
      }
      // The composition over, the same key is the panel's.
      await keyOn(page.editor(), 'Enter');
      assert.deepEqual([referenceBlocks().length, page.editor().value, panel()], [1, '', null]);
    } finally { await page.unmount(); }
  });

  test('an answer that comes after the person typed on is not shown; a request still in flight when the panel closes draws nothing when it lands; and a panel open in one conversation is not open in the next', async t => {
    const waits = [];
    const listing = () => { const wait = deferred(); waits.push(wait); return wait.promise; };
    const names = () => sessionRows().map(node => text(one(node, '.ra-acp-cmd-sessionName')));
    const page = await up(t, { answered: { sessionFiles: files, sessionReferenceCandidates: listing } });
    try {
      await typeInto(page.editor(), '@kerb'); await settle(260);
      await typeInto(page.editor(), '@kerberos'); await settle(260);
      assert.equal(waits.length, 2, 'asked once for each set of words');
      waits[1].resolve(listed('kerberos', [candidate('s1', KERBEROS)])); await settle();
      assert.deepEqual(names(), [KERBEROS], 'the answer for the words typed last');
      waits[0].resolve(listed('kerb', [candidate('old', 'A stale answer')])); await settle();
      assert.deepEqual(names(), [KERBEROS], 'the answer to earlier words, arrived late, draws nothing');
      // The panel is closed while a request is in flight.
      await typeInto(page.editor(), '@late'); await settle(260);
      assert.equal(waits.length, 3);
      await keyOn(page.editor(), 'Escape');
      assert.equal(panel(), null);
      waits[2].resolve(listed('late', [candidate('late', 'Too late')])); await settle();
      assert.deepEqual([panel(), sessionRows().length, page.alerts()], [null, 0, []], 'its answer draws nothing and faults nothing');
      // Another conversation is opened while the panel is open here, a request in flight: there the panel is not open, and the draft is its own.
      await typeInto(page.editor(), '@swi'); await settle(260);
      assert.ok(panel() !== null && waits.length === 4);
      const other = session({ sessionId: 'dsh-2' });
      await page.rerender(ChatPane, { backend: other, clients: page.pool, preferences: { transcriptView: 'standard' }, busyEnter: 'queue', renderFactorySlot: () => null,
        openRemoteFile() {}, inputActions: { insertQuote() {} }, askInSideChat: () => true });
      await untilConnected({ ...page, backend: other });
      assert.deepEqual([panel(), page.editor().value, referenceBlocks().length], [null, '', 0]);
      waits[3].resolve(listed('swi', [candidate('swi', 'For the other conversation')])); await settle();
      assert.deepEqual([panel(), sessionRows().length, page.alerts()], [null, 0, []], 'the answer for the other conversation\'s panel draws nothing here');
      await typeInto(page.editor(), '@kerb'); await settle(260);
      assert.deepEqual([waits.length, page.the.sent('sessionReferenceCandidates').at(-1)], [5, { sessionId: 'dsh-2', query: 'kerb' }], 'here the Host is asked for this conversation');
      waits[4].resolve(conversations({ sessionId: 'dsh-2', query: 'kerb' })); await settle();
      assert.deepEqual(names(), [KERBEROS]);
    } finally { await page.unmount(); }
  });

  test('a draft opened again after the conversation it names is gone says so by its block — only once the Host has answered — and the block can still be taken out', async t => {
    const note = () => all(document, '.rssh-native-composer-referenceNote').map(text);
    const first = await up(t, { answered: withCandidates });
    try {
      await typeInto(first.editor(), '@kerb'); await settle(260); await keyOn(first.editor(), 'Enter');
      assert.deepEqual([referenceBlocks().length, note()], [1, []]);
    } finally { await first.unmount(); }
    // Opened again while the Host has not answered: the block is as it was, and nothing is said.
    const waiting = deferred();
    const second = await up(t, { answered: { sessionFiles: files, sessionReferenceCandidates: () => waiting.promise } });
    try {
      assert.deepEqual([referenceBlocks().map(node => text(one(node, '.rssh-native-composer-referenceLabel'))), note()], [[KERBEROS], []], 'nothing is said until the Host answers');
      assert.deepEqual(second.the.sent('sessionReferenceCandidates'), [{ sessionId: 'dsh-1', query: 's1' }], 'the Host is asked for the conversation it refers to, by its id');
      waiting.resolve(listed('s1', [candidate('s2', 'Same place')])); await settle();
      assert.deepEqual(note(), ['这个对话已不在应用的对话列表中，发送时可能无法读取。'], 'the Host\'s list no longer has it: said by the block');
      assert.equal(buttonLabelled(referenceBlocks()[0], '移除引用的对话: ' + KERBEROS).disabled, false, 'and it can be taken out');
    } finally { await second.unmount(); }
    // When the Host fails, that is not a report that the conversation is gone.
    const third = await up(t, { answered: { sessionFiles: files, sessionReferenceCandidates: () => ({ ok: false, error: { code: 'session_query_failed', message: 'nope' } }) } });
    try {
      assert.deepEqual([referenceBlocks().length, note(), page_alerts(third)], [1, [], []]);
      await clickOn(buttonLabelled(referenceBlocks()[0], '移除引用的对话: ' + KERBEROS));
      assert.deepEqual([referenceBlocks().length, note()], [0, []]);
    } finally { await third.unmount(); }
    function page_alerts(page) { return all(page.container, '[role="alert"]').map(text).filter(Boolean); }
  });

  test('a message the Host refuses for the conversation it refers to is kept — its text and the conversation — and the person is told why in a sentence of the page, not that a message is pending; without the conversation it goes as a new message', async t => {
    const page = await up(t, { answered: withCandidates });
    try {
      const noticeLine = () => one(page.container, '.rssh-native-composer-notice[role="status"]');
      await typeInto(page.editor(), '@same'); await settle(260); await keyOn(page.editor(), 'Enter');
      await typeInto(page.editor(), 'what happened before?');
      const said = { session_reference_self_reference: '不能引用正在写入的这条对话。', session_reference_invalid: '引用的对话无效，请移除后重新选择。',
        session_reference_too_many: '每条消息最多引用 3 个对话。', session_reference_budget_exceeded: '引用的对话太长，放不进这条消息。' };
      for (const [code, sentence] of Object.entries(said)) {
        page.the.answer('acpPrompt', { response: { status: 400 }, answer: refusal(code, 'the Host\'s own words: ' + code) });
        await clickOn(sendButton(page)); await settle();
        assert.deepEqual([(page.said().at(-1) ?? ''), noticeLine(), page.editor().value, referenceBlocks().map(node => text(one(node, '.rssh-native-composer-referenceLabel')))],
          [sentence, null, 'what happened before?', ['Same place']], code);
      }
      // Taken out, what is left is sent as a new message, and nothing is said any more.
      const refused = page.the.sent('acpPrompt').map(args => args.requestId);
      await clickOn(buttonLabelled(referenceBlocks()[0], '移除引用的对话: Same place'));
      page.the.answer('acpPrompt', () => { const stream = channel(); page.the.streams.prompts.push(stream); return stream; });
      await clickOn(sendButton(page)); await settle();
      const last = page.the.sent('acpPrompt').at(-1);
      assert.deepEqual([last.text, last.references, refused.includes(last.requestId)], ['what happened before?', undefined, false], 'a new message, without the conversation');
      assert.deepEqual([page.said().length, noticeLine()], [Object.keys(said).length, null], 'nothing more is said: each refusal was said once, and nothing stands in the composer');
    } finally { await page.unmount(); }
    // A queued message that refers to a conversation is not sent into the running turn. When the turn has ended, the Host sends it as a message of
    // its own: it leaves the queue, stands in the conversation as a sent message, and the line under it is the same as under any other.
    const queue = [{ requestId: 'q1', text: '@' + KERBEROS + '\n\nwhile you work', attachments: [], references: [{ sessionId: 's1', label: KERBEROS }] }];
    const waiting = await up(t, { snapshot: agent({ busy: true, capabilities: { steering: { supported: true } }, queuedMessages: queue }) });
    try {
      assert.equal(one(waiting.view(), '.rssh-native-queue-preview').textContent.replace(/\s+/g, ' '), '@' + KERBEROS + ' while you work', 'it waits in the queue');
      await waiting.the.live(event(1, { type: 'queue_snapshot', queuedMessages: [] }), event(2, { turnId: 't2', type: 'user_message', requestId: 'q1', text: queue[0].text,
        references: [{ sessionId: 's1', label: KERBEROS, retainedMessages: 5, omittedMessages: 3, truncated: true }] }), event(3, { turnId: 't2', type: 'turn_start' }));
      assert.deepEqual([one(waiting.view(), '.rssh-native-queue-row'), all(waiting.view(), '.rssh-native-user-bubble').map(text).at(-1), recallRows().map(text)],
        [null, '@' + KERBEROS + '\n\nwhile you work', ['跨会话召回 · ' + KERBEROS]], 'sent as its own message, with the line under it');
      await openRecall(recallRows()[0]);
      assert.deepEqual(recallLines(), [[KERBEROS, '保留 5 条', '省略 3 条', '已截断']]);
    } finally { await waiting.unmount(); }
  });

  test('a title that is very long, or made of emoji and combining characters, is shown as the Host gave it; a conversation without a title is not offered; and the conversation being written in is not offered', async t => {
    const long = '很长的标题'.repeat(60), marks = '👩\u200d💻e\u0301🇨🇳' + 'a\u0308'.repeat(40);
    const page = await up(t, { answered: { sessionFiles: files, sessionReferenceCandidates: () => listed('ma', [
      candidate('long', long), candidate('marks', marks, { cwd: '/Users/x/' + 'd'.repeat(120) }), candidate('dsh-1', 'The conversation being written in'), candidate('empty', ''), null, 'x']) } });
    try {
      await typeInto(page.editor(), '@ma'); await settle(260);
      assert.deepEqual([sessionRows().map(node => text(one(node, '.ra-acp-cmd-sessionName'))), sessionRows().map(node => node.title)],
        [[long, marks], [long, marks]], 'each by the title the Host gave, whole; nothing else is offered');
      assert.ok(text(panel()).indexOf('The conversation being written in') < 0, 'the conversation being written in is not offered');
      assert.equal(text(one(sessionRows()[1], '.ra-acp-cmd-sessionDetail')), '~/' + 'd'.repeat(120) + ' · 5分钟', 'and where it is, as the Host gave it');
      await keyOn(page.editor(), 'ArrowDown'); await keyOn(page.editor(), 'Enter');
      assert.deepEqual([referenceBlocks().map(node => text(one(node, '.rssh-native-composer-referenceLabel'))), buttonLabelled(referenceBlocks()[0], '移除引用的对话: ' + marks).title], [[marks], '移除引用的对话'], 'the block names it as it is');
      // An answer that lists nothing says so; the words that there are none are the app's own.
      page.the.answer('sessionReferenceCandidates', () => (listed('nothing', [candidate('empty', '')])));
      await typeInto(page.editor(), '@nothing'); await settle(260);
      assert.deepEqual([sessionRows().length, all(panel(), '[role="status"]').map(text)], [0, ['无匹配文件', '无匹配对话']]);
    } finally { await page.unmount(); }
  });

  const labels = () => referenceBlocks().map(node => text(one(node, '.rssh-native-composer-referenceLabel')));
  const marked = () => all(document, '.rssh-native-composer-referenceUnreadable');
  const notes = () => all(document, '.rssh-native-composer-referenceNote');
  const statusLine = page => one(page.container, '.rssh-native-composer-notice[role="status"]');
  const HOST_ENGLISH = /could not be read|nothing was sent|Remove it from this message|could not be listed|session_reference_[a-z_]+/;
  // The Host's refusal of a send, as its route answers one: HTTP 400 and the failure under `error`.
  const refused = (code, more) => ({ response: { status: 400 }, answer: refusal(code, 'The Host\'s own words: nothing was sent. Remove it from this message, or try again.', more) });
  const promptStream = page => page.the.answer('acpPrompt', () => { const stream = channel(); page.the.streams.prompts.push(stream); return stream; });

  test('a conversation the Host could not read as the message was sent is said by its reason in the page\'s words — never the Host\'s — and its block is marked with a note; the draft is kept whole, to send again or without it', async t => {
    const page = await up(t, { answered: withCandidates });
    try {
      await typeInto(page.editor(), '@kerb'); await settle(260); await keyOn(page.editor(), 'Enter');
      await typeInto(page.editor(), '@no'); await settle(260); await keyOn(page.editor(), 'Enter');
      await typeInto(page.editor(), 'what happened before?');
      const K = '对话「' + KERBEROS + '」';
      const said = { not_found: '无法读取' + K + '：它已不在应用中。这条消息未发送，请移除它后重新发送。', corrupt: '无法读取' + K + '：它的记录已损坏。这条消息未发送，请移除它后重新发送。',
        newer: '无法读取' + K + '：它由更新版本的应用写入，这里的版本读不了。这条消息未发送，请移除它后重新发送。', malformed: '无法读取' + K + '：它的记录不是应用的对话记录。这条消息未发送，请移除它后重新发送。',
        persistence_failed: '应用的对话记录暂时读不了，无法读取' + K + '。这条消息未发送，请稍后重新发送，或移除它。', timeout: '读取' + K + '用时过长。这条消息未发送，请稍后重新发送，或移除它。',
        something_new: '无法读取' + K + '。这条消息未发送，请移除它后重新发送，或稍后再试。' };
      for (const [reason, sentence] of Object.entries(said)) {
        page.the.answer('acpPrompt', refused('session_reference_unreadable', { sessionId: 's1', label: KERBEROS, reason, cause: 'SESSION_QUERY_CORRUPT_SESSION' }));
        await clickOn(sendButton(page)); await settle();
        // Said once, where the message is written, in the page's words; the draft is whole; nothing says a message is pending.
        assert.deepEqual([(page.said().at(-1) ?? ''), statusLine(page), page.editor().value, labels()], [sentence, null, 'what happened before?', [KERBEROS, 'No directory']], reason);
        // The block of the conversation the Host named is marked, with the app's colour for a warning, and says so for a screen reader; it can be taken out.
        assert.deepEqual([marked().length, notes().map(text), notes()[0].getAttribute('role'), text(one(marked()[0], '.rssh-native-composer-referenceLabel'))],
          [1, ['这个对话无法读取，刚才的消息未发送。可以移除它，或直接重新发送。'], 'status', KERBEROS], reason);
        assert.equal(buttonLabelled(marked()[0], '移除引用的对话: ' + KERBEROS).disabled, false);
        assert.doesNotMatch(page.container.textContent, HOST_ENGLISH, 'no English of the Host and no code is shown');
      }
      // Each try was a message of its own: never the same identity twice.
      const tried = page.the.sent('acpPrompt').map(args => args.requestId);
      assert.equal(new Set(tried).size, Object.keys(said).length);
      // Too long to fit even shortened: said with the limit the Host gave, and its block is marked as well.
      page.the.answer('acpPrompt', refused('session_reference_budget_exceeded', { sessionId: 's3', label: 'No directory', limitBytes: 65536 }));
      await clickOn(sendButton(page)); await settle();
      assert.deepEqual([(page.said().at(-1) ?? ''), marked().map(node => text(one(node, '.rssh-native-composer-referenceLabel')))],
        ['对话「No directory」太长，即使删减到 64 KiB 也放不进这条消息。这条消息未发送，请移除它后重新发送。', [KERBEROS, 'No directory']]);
      // The Host names a conversation that is not in the draft, or gives no title: the sentence says what the Host said, and no other block is marked.
      page.the.answer('acpPrompt', refused('session_reference_unreadable', { sessionId: 's9', label: 'Elsewhere', reason: 'corrupt' }));
      await clickOn(sendButton(page)); await settle();
      assert.deepEqual([(page.said().at(-1) ?? ''), marked().length], ['无法读取对话「Elsewhere」：它的记录已损坏。这条消息未发送，请移除它后重新发送。', 2]);
      page.the.answer('acpPrompt', refused('session_reference_unreadable', { sessionId: 's9', reason: 'corrupt' }));
      await clickOn(sendButton(page)); await settle();
      assert.equal((page.said().at(-1) ?? ''), '无法读取所引用的对话：它的记录已损坏。这条消息未发送，请移除它后重新发送。', 'no title is made up for a conversation the Host gave none');
      // Sent again as it is, the Host reading it this time: a new message, with its conversations.
      promptStream(page);
      await clickOn(sendButton(page)); await settle();
      const read = page.the.sent('acpPrompt').at(-1), stream = page.the.streams.prompts.at(-1);
      assert.deepEqual([read.text, read.references, tried.includes(read.requestId)], ['@' + KERBEROS + ' @No directory\n\nwhat happened before?',
        [{ sessionId: 's1', label: KERBEROS }, { sessionId: 's3', label: 'No directory' }], false]);
      let seq = 0; const nextEvent = patch => event(++seq, patch);
      await act(async () => { stream.send(nextEvent({ type: 'request_ack', requestId: read.requestId })); stream.send(nextEvent({ type: 'user_message', requestId: read.requestId, text: read.text })); stream.send(nextEvent({ type: 'turn_start' }));
        stream.send(nextEvent({ type: 'text', messageId: 'm1', text: 'Before…' })); stream.send(nextEvent({ type: 'stop', stopReason: 'end_turn', busy: false })); stream.end(); });
      await settle();
      assert.deepEqual([page.editor().value, referenceBlocks().length, marked().length, page.said().length], ['', 0, 0, Object.keys(said).length + 3], 'the message sent, its conversations and their marks went with it; what was said of them was said once each, and stands nowhere');
      // The same, with the marked conversation taken out first: the mark goes with its block, and what is left goes without it.
      await typeInto(page.editor(), '@same'); await settle(260); await keyOn(page.editor(), 'Enter');
      await typeInto(page.editor(), 'and then?');
      page.the.answer('acpPrompt', refused('session_reference_unreadable', { sessionId: 's2', label: 'Same place', reason: 'timeout' }));
      await clickOn(sendButton(page)); await settle();
      assert.deepEqual([labels(), marked().length, (page.said().at(-1) ?? '')], [['Same place'], 1, '读取对话「Same place」用时过长。这条消息未发送，请稍后重新发送，或移除它。']);
      const saidBefore = page.said().length;
      await clickOn(buttonLabelled(referenceBlocks()[0], '移除引用的对话: Same place'));
      assert.deepEqual([labels(), marked().length, notes().length], [[], 0, 0]);
      promptStream(page);
      await clickOn(sendButton(page)); await settle();
      const last = page.the.sent('acpPrompt').at(-1);
      assert.deepEqual([last.text, last.references, page.said().length], ['and then?', undefined, saidBefore], 'and nothing more is said');
    } finally { await page.unmount(); }
    // Queued behind a running turn, the message is refused the same way when the Host cannot read a conversation: said with the reason, the draft kept.
    const queue = await up(t, { snapshot: agent({ busy: true, capabilities: { steering: { supported: true } } }), props: { busyEnter: 'steer' }, answered: withCandidates });
    try {
      await typeInto(queue.editor(), '@kerb'); await settle(260); await keyOn(queue.editor(), 'Enter');
      await typeInto(queue.editor(), 'while you work');
      queue.the.answer('acpQueue', refused('session_reference_unreadable', { sessionId: 's1', label: KERBEROS, reason: 'not_found' }));
      await keyOn(queue.editor(), 'Enter', { metaKey: true }); await settle();
      assert.deepEqual([(queue.said().at(-1) ?? ''), statusLine(queue), queue.editor().value, labels(), notes().map(text)],
        ['无法读取对话「' + KERBEROS + '」：它已不在应用中。这条消息未发送，请移除它后重新发送。', null, 'while you work', [KERBEROS], ['这个对话无法读取，刚才的消息未发送。可以移除它，或直接重新发送。']]);
    } finally { await queue.unmount(); }
  });

  test('a listing of conversations the Host failed is said by its reason in the page\'s words, once, where the message is written; and an answer that is for another conversation or for other words draws nothing and says nothing', async t => {
    const page = await up(t, { answered: { sessionFiles: files, sessionReferenceCandidates: () => ({ ok: false, error: { code: 'session_reference_list_failed', message: 'The conversations of this app could not be listed: nothing was sent', reason: 'persistence_failed' } }) } });
    try {
      const shown = () => [sessionRows().length, sectionTitles(), statusLine(page)?.textContent ?? null, page.alerts()];
      await typeInto(page.editor(), '@'); await settle(260);
      assert.deepEqual(shown(), [0, ['文件与文件夹'], '应用的对话记录暂时无法读取，无法列出对话，请稍后重试。', []], 'said by the reason the Host gave, once; no conversation is listed and the files are still offered');
      assert.doesNotMatch(page.container.textContent, HOST_ENGLISH);
      for (const [typed, reason, sentence] of [['@k', 'timeout', '读取对话列表用时过长，请稍后重试。'], ['@ke', 'list_failed', '无法读取对话列表，请稍后重试。'], ['@ker', 'later', '无法读取对话列表，请稍后重试。'], ['@kerb', undefined, '无法读取对话列表，请稍后重试。']]) {
        page.the.answer('sessionReferenceCandidates', () => ({ ok: false, error: { code: 'session_reference_list_failed', message: 'The Host\'s own words', reason } }));
        await typeInto(page.editor(), typed); await settle(260);
        assert.equal(statusLine(page)?.textContent, sentence, String(reason));
      }
      // An answer the Host accepted, but for another conversation or for other words than were asked: it is not a list for here — nothing is drawn,
      // and it is not a failure of the Host's either, so nothing is said.
      page.the.answer('sessionReferenceCandidates', () => listed('other', [candidate('x', 'Elsewhere')]));
      await typeInto(page.editor(), '@else'); await settle(260);
      assert.deepEqual(shown(), [0, [], null, []]);
      page.the.answer('sessionReferenceCandidates', () => ({ ...listed('els', [candidate('x', 'Elsewhere')]), sessionId: 'dsh-2' }));
      await typeInto(page.editor(), '@els'); await settle(260);
      assert.deepEqual(shown(), [0, [], null, []]);
      page.the.answer('sessionReferenceCandidates', args => ({ ...listed(args.query, [candidate('x', 'Elsewhere')]), sessionId: 'dsh-1' }));
      await typeInto(page.editor(), '@el'); await settle(260);
      assert.deepEqual([sessionRows().map(node => text(one(node, '.ra-acp-cmd-sessionName'))), statusLine(page)], [['Elsewhere'], null], 'for this conversation and these words, it is listed');
    } finally { await page.unmount(); }
  });

  test('of a draft\'s conversation the Host is asked by its id: an answer for other words says nothing of it — as a failure says nothing — until the answer is for that ask', async t => {
    const first = await up(t, { answered: withCandidates });
    try { await typeInto(first.editor(), '@kerb'); await settle(260); await keyOn(first.editor(), 'Enter'); } finally { await first.unmount(); }
    // The answer echoes other words than the id that was asked: it is not an answer about this conversation, and nothing is said.
    const other = await up(t, { answered: { sessionFiles: files, sessionReferenceCandidates: () => listed('other', [candidate('s2', 'Same place')]) } });
    try {
      assert.deepEqual([labels(), notes()], [[KERBEROS], []]);
      assert.deepEqual(other.the.sent('sessionReferenceCandidates'), [{ sessionId: 'dsh-1', query: 's1' }], 'asked for by its id');
    } finally { await other.unmount(); }
    // The answer is for that ask, and what the Host listed has not the conversation: said by its block, drawn in the app's colour for a warning.
    const gone = await up(t, { answered: { sessionFiles: files, sessionReferenceCandidates: () => listed('s1', [candidate('s2', 'Same place')]) } });
    try {
      assert.deepEqual(notes().map(text), [baseMessages['acp.referenceGone']], 'the sentence the owner is to approve');
    } finally { await gone.unmount(); }
  });

  test('a message whose turn failed before it began is not shown as sent — the turn is said to be interrupted with the Agent\'s reason — and comes back to the composer as a new draft with its text and its conversations; sent again, it goes under a new identity', async t => {
    const page = await up(t, { answered: withCandidates });
    try {
      await typeInto(page.editor(), '@kerb'); await settle(260); await keyOn(page.editor(), 'Enter');
      await typeInto(page.editor(), 'what happened before?');
      await clickOn(sendButton(page)); await settle();
      const wire = page.the.sent('acpPrompt').at(-1), prompt = page.the.streams.prompts.at(-1);
      assert.deepEqual([labels(), page.editor().value], [[KERBEROS], 'what happened before?'], 'while it is being sent, the message is still the composer\'s');
      // The Host's journal: the message, then the failure of its turn, then the end of the turn, saying the Agent never got it.
      let seq = 0; const nextEvent = patch => event(++seq, patch);
      const references = [{ sessionId: 's1', label: KERBEROS, retainedMessages: 5, omittedMessages: 0 }];
      await act(async () => { prompt.send(nextEvent({ type: 'user_message', requestId: wire.requestId, text: wire.text, references }));
        prompt.send(nextEvent({ type: 'error', requestId: wire.requestId, code: 'prompt_failed', message: 'The connection to the Agent was closed', fatal: false }));
        prompt.send(nextEvent({ type: 'stop', requestId: wire.requestId, stopReason: 'error', submitted: false, busy: false, pendingTurns: 0 })); prompt.end(); });
      await settle();
      // In the conversation the message stays, said to be not sent to the Agent, with the line of what it referred to.
      // (The transcript draws no bubble for a message whose turn never began, as for one cancelled while queued: the turn is said to be
      // interrupted, with the Agent\'s own words for why — and nothing claims the message was sent.)
      assert.deepEqual([all(document, '.rssh-native-user-bubble').length, text(one(page.container, '.rssh-turn-summary[data-status="interrupted"]')), text(one(page.container, '.ra-acp-error'))],
        [0, '已中断', 'The connection to the Agent was closed']);
      // In the composer: the person's words and the conversation, a draft again — no message is said to be pending, and nothing is marked.
      assert.deepEqual([page.editor().value, labels(), statusLine(page), notes()], ['what happened before?', [KERBEROS], null, []]);
      // Sent again: another identity — the Host does not admit the same one twice — with the same words and conversation.
      promptStream(page);
      await clickOn(sendButton(page)); await settle();
      const again = page.the.sent('acpPrompt').at(-1), stream = page.the.streams.prompts.at(-1);
      assert.deepEqual([again.text, again.references, again.requestId === wire.requestId], ['@' + KERBEROS + '\n\nwhat happened before?', [{ sessionId: 's1', label: KERBEROS }], false]);
      await act(async () => { stream.send(nextEvent({ type: 'request_ack', requestId: again.requestId })); stream.send(nextEvent({ type: 'user_message', requestId: again.requestId, text: again.text, references }));
        stream.send(nextEvent({ type: 'turn_start' })); stream.send(nextEvent({ type: 'text', messageId: 'm1', text: 'Before…' })); stream.send(nextEvent({ type: 'stop', stopReason: 'end_turn', busy: false })); stream.end(); });
      await settle();
      assert.deepEqual([page.editor().value, referenceBlocks().length], ['', 0], 'sent and begun: the composer is free');
      assert.equal(all(document, '.rssh-native-user-bubble').filter(node => /what happened before\?/.test(text(node))).length, 1, 'the message stands once in the conversation, as sent');
    } finally { await page.unmount(); }
  });

  /* ---- The plugin's own remote conversations, referenced the same way (release 2) ---- */

  const rowWhere = node => text(one(node, '.ra-acp-cmd-sessionOrigin'));
  const blockWhere = node => one(node, '.rssh-native-composer-referenceOrigin');
  const blocks = () => referenceBlocks().map(node => [text(one(node, '.rssh-native-composer-referenceLabel')), text(blockWhere(node))]);
  const recallWhere = () => all(document, '.rssh-native-user-recallOrigin').map(text);

  test('a remote conversation of the plugin\'s own is listed under 「对话」 as the app\'s picker shows a conversation, told apart only by what the Host reported of where it runs — and what it reported is said the same way by the block above the composer and under the sent message', async t => {
    const page = await up(t, { answered: withMixed });
    try {
      await typeInto(page.editor(), 'see @'); await settle(260);
      assert.deepEqual(sectionTitles(), ['文件与文件夹', '对话'], 'one group for both kinds, as the Host listed them');
      const [own, first, second] = sessionRows();
      assert.deepEqual(sessionRows().map(node => text(one(node, '.ra-acp-cmd-sessionName'))), [KERBEROS, FAR, 'Build failure'], 'the app\'s own and the plugin\'s own together, in the order the Host listed them');
      assert.ok(sessionRows().every(node => one(node, '.ra-acp-cmd-sessionIcon svg')), 'each with the app\'s mark of a conversation: a remote one is given no other');
      assert.deepEqual([text(one(own, '.ra-acp-cmd-sessionDetail')), rowWhere(own)], ['~/other · 5分钟', ''], 'one of the app\'s own: as before, with nothing added');
      // Where the Host said it runs stands first in what is said at the right of its row — the Agent by the plugin\'s own name for it, then the host —
      // and after it where and when, as for every conversation; it is where this conversation is, so that is not said.
      assert.deepEqual([rowWhere(first), text(one(first, '.ra-acp-cmd-sessionDetail'))], ['Claude Code · devbox', 'Claude Code · devbox · 5分钟']);
      // Only the Agent was reported for the other: only that is said. Its directory is where its Session is on this machine, written from the home
      // directory as for any conversation; the directory it worked in on its host is not shown, for the Host does not list it.
      assert.deepEqual([rowWhere(second), text(one(second, '.ra-acp-cmd-sessionDetail'))], ['Codex', 'Codex · ~/elsewhere · 3小时']);
      assert.deepEqual([text(first), first.title], [FAR + 'Claude Code · devbox · 5分钟', FAR], 'the row says where it runs in its own name, for a screen reader; its tooltip is its title');
      assert.equal(one(own, '.ra-acp-cmd-sessionOrigin'), null, 'nothing is added for one of the app\'s own');
      // Written on, the search covers what is shown: the host and the Agent find the remote conversations as a title does.
      await typeInto(page.editor(), 'see @devbox'); await settle(260);
      assert.deepEqual([page.the.sent('sessionReferenceCandidates').at(-1).query, sessionRows().map(node => text(one(node, '.ra-acp-cmd-sessionName')))], ['devbox', [FAR]]);
      await typeInto(page.editor(), 'see @codex'); await settle(260);
      assert.deepEqual([page.the.sent('sessionReferenceCandidates').at(-1).query, sessionRows().map(node => text(one(node, '.ra-acp-cmd-sessionName')))], ['codex', ['Build failure']]);
      // Where the Host reported neither the Agent nor the host, nothing tells the row apart: it is drawn as any conversation and nothing is added.
      page.the.answer('sessionReferenceCandidates', () => listed('bare', [remote('bare', 'A bare one', { cwd: '/Users/x/proj', origin: { kind: 'remote' } })]));
      await typeInto(page.editor(), '@bare'); await settle(260);
      assert.deepEqual([sessionRows().map(node => text(one(node, '.ra-acp-cmd-sessionName'))), rowWhere(sessionRows()[0]), text(one(sessionRows()[0], '.ra-acp-cmd-sessionDetail'))],
        [['A bare one'], '', '~/proj · 5分钟']);
      // Chosen with the keyboard — the arrow keys reach the remote rows after the files and the app\'s own conversation.
      page.the.answer('sessionReferenceCandidates', mixed);
      await typeInto(page.editor(), 'see @'); await settle(260);
      await keyOn(page.editor(), 'ArrowDown'); await keyOn(page.editor(), 'ArrowDown');
      assert.equal(sessionRows()[1].getAttribute('aria-current'), 'true', 'the highlight moves past the file and the app\'s own conversation to a remote one');
      await keyOn(page.editor(), 'Enter');
      assert.deepEqual([page.editor().value, panel()], ['see ', null], 'the mention leaves the draft and the panel closes');
      assert.deepEqual(blocks(), [[FAR, 'Claude Code · devbox']], 'the block above the composer says where it runs, as its row does');
      assert.ok(referenceBlocks()[0].classList.contains('rssh-native-composer-referenceRemote'));
      assert.equal(buttonLabelled(referenceBlocks()[0], '移除引用的对话: ' + FAR + ' · Claude Code · devbox').title, '移除引用的对话', 'and so does the way to take it back, by name');
      assert.equal(buttonLabelled(referenceBlocks()[0], '移除引用的对话: ' + FAR), undefined, 'not by its title alone');
      // A second one, with the pointer.
      await typeInto(page.editor(), '@build'); await settle(260); await clickOn(sessionRows()[0]);
      assert.deepEqual(blocks(), [[FAR, 'Claude Code · devbox'], ['Build failure', 'Codex']]);
      // Sent: what goes to the Host is as before — an id and a title each; nothing of where it runs is added to the message.
      await typeInto(page.editor(), 'what did the other host do?');
      await clickOn(sendButton(page)); await settle();
      const wire = page.the.sent('acpPrompt').at(-1);
      assert.deepEqual({ text: wire.text, references: wire.references }, { text: '@' + FAR + ' @Build failure\n\nwhat did the other host do?',
        references: [{ sessionId: 'r1', label: FAR }, { sessionId: 'r2', label: 'Build failure' }] });
      // The journal\'s record of the message, as the Host writes it: where each remote one runs, and what was kept of it — a number that is only the
      // least it can be is said so.
      let seq = 0; const nextEvent = patch => event(++seq, patch);
      const prompt = page.the.streams.prompts.at(-1);
      await act(async () => { prompt.send(nextEvent({ type: 'request_ack', requestId: wire.requestId }));
        prompt.send(nextEvent({ type: 'user_message', requestId: wire.requestId, text: wire.text, references: [journalled('r1', FAR, { origin: REMOTE }),
          journalled('r2', 'Build failure', { retainedMessages: 4, omittedMessages: { atLeast: 12 }, truncated: true, origin: { kind: 'remote', agent: 'codex' } })] }));
        prompt.send(nextEvent({ type: 'turn_start' })); prompt.send(nextEvent({ type: 'text', messageId: 'm1', text: 'On that host…' }));
        prompt.send(nextEvent({ type: 'stop', stopReason: 'end_turn', busy: false })); prompt.end(); });
      await settle();
      assert.equal(text(recallRows()[0]), '跨会话召回 · ' + FAR + ' Claude Code · devbox, Build failure Codex', 'the line under the sent message names each conversation and where the Host said a remote one runs');
      assert.deepEqual(all(recallRows()[0], '.rssh-native-user-referenceOrigin').map(text), ['Claude Code · devbox', 'Codex'], 'in a quiet part after each title');
      await openRecall(recallRows()[0]);
      assert.deepEqual(recallLines(), [[FAR, '保留 5 条', '省略 3 条', '已截断'], ['Build failure', '保留 4 条', '省略至少 12 条', '已截断']], 'opened: where it runs is said again, before what was kept and left out');
      assert.deepEqual(recallWhere(), ['Claude Code · devbox', 'Codex']);
      // A record of a remote conversation the Host gave no Agent or host for says nothing of where it runs.
      await page.the.live(nextEvent({ type: 'user_message', requestId: 'later', turnId: 't2', text: '@A seventh', references: [journalled('r7', 'A seventh', { origin: { kind: 'remote' } })] }),
        nextEvent({ type: 'stop', stopReason: 'end_turn', busy: false, turnId: 't2' }));
assert.equal(text(recallRows().at(-1)), '跨会话召回 · A seventh');
      await openRecall(recallRows().at(-1));
      assert.deepEqual([recallLines().at(-1), recallWhere()], [['A seventh', '保留 5 条', '省略 3 条', '已截断'], ['Claude Code · devbox', 'Codex']]);
    } finally { await page.unmount(); }
  });
  test('of the new rows: a remote conversation without a title is offered by its id and one with no title at all is not offered, as one of the app\'s own; a title of emoji and combining characters, and a very long host, are shown whole as the Host gave them; a kind of conversation this page does not know is drawn as a plain one; and the conversation being written in is not offered, remote as any other', async t => {
    const marks = '👩\u200d💻e\u0301🇨🇳' + 'a\u0308'.repeat(40), host = 'host-'.repeat(40), where = 'TRAE · ' + host;
    const page = await up(t, { answered: { sessionFiles: files, sessionReferenceCandidates: () => listed('x', [
      remote('r9', '', { displayTitle: '', label: 'r9' }), remote('r10', ''), remote('marks', marks, { origin: { kind: 'remote', agent: 'traecli', hostLabel: host } }),
      remote('dsh-1', 'The conversation being written in'), remote('quiet', 'Where this one is, no time', { sameWorkspace: true, updatedAt: null }),
      candidate('later', 'A kind not known here', { cwd: '/Users/x/other', origin: { kind: 'team', agent: 'claude', hostLabel: 'devbox' } }),
      candidate('own', "One of the app's own", { cwd: '/Users/x/other', origin: { kind: 'local' } }), null, 'x']) } });
    try {
      await typeInto(page.editor(), '@x'); await settle(260);
      const rows = sessionRows(), names = () => sessionRows().map(node => text(one(node, '.ra-acp-cmd-sessionName')));
      assert.deepEqual(names(), ['r9', marks, 'Where this one is, no time', 'A kind not known here', "One of the app's own"],
        'by its id where the Host gave no title; not offered with no title at all; not the conversation being written in; a kind not known here, and one of the app\'s own, as any conversation');
      assert.deepEqual(rows.map(node => node.title), names(), 'each tooltip is its title, as the Host gave it');
      assert.deepEqual(rows.map(rowWhere), ['Claude Code · devbox', where, 'Claude Code · devbox', '', ''], 'where it runs only as the Host reported it — an unknown kind is given nothing, though it names an Agent and a host');
      assert.deepEqual(rows.map(node => text(one(node, '.ra-acp-cmd-sessionDetail'))),
        ['Claude Code · devbox · ~/at-home · 5分钟', where + ' · ~/at-home · 5分钟', 'Claude Code · devbox', '~/other · 5分钟', '~/other · 5分钟'],
        'a very long host is said whole; the row cuts it, it does not change it; where it is and when are not said, so nothing but where it runs is');
      assert.ok(text(panel()).indexOf('The conversation being written in') < 0);
      // Chosen: the block, and the way to take it back, carry the title and the host exactly as given.
      await keyOn(page.editor(), 'ArrowDown'); await keyOn(page.editor(), 'Enter');
      assert.deepEqual(blocks(), [[marks, where]]);
      assert.equal(buttonLabelled(referenceBlocks()[0], '移除引用的对话: ' + marks + ' · ' + where).title, '移除引用的对话');
      assert.deepEqual(page.said(), [], 'nothing is said against it');
      // Sent and journalled with the same: said whole under the message too.
      await clickOn(sendButton(page)); await settle();
      const wire = page.the.sent('acpPrompt').at(-1);
      assert.deepEqual({ text: wire.text, references: wire.references }, { text: '@' + marks, references: [{ sessionId: 'marks', label: marks }] });
      let seq = 0; const nextEvent = patch => event(++seq, patch);
      const prompt = page.the.streams.prompts.at(-1);
      await act(async () => { prompt.send(nextEvent({ type: 'request_ack', requestId: wire.requestId }));
        prompt.send(nextEvent({ type: 'user_message', requestId: wire.requestId, text: wire.text, references: [journalled('marks', marks, { origin: { kind: 'remote', agent: 'traecli', hostLabel: host } })] }));
        prompt.send(nextEvent({ type: 'turn_start' })); prompt.send(nextEvent({ type: 'stop', stopReason: 'end_turn', busy: false })); prompt.end(); });
      await settle();
      assert.equal(text(recallRows()[0]), '跨会话召回 · ' + marks + ' ' + where);
      await openRecall(recallRows()[0]);
      assert.deepEqual([recallLines(), recallWhere()], [[[marks, '保留 5 条', '省略 3 条', '已截断']], [where]]);
    } finally { await page.unmount(); }
  });

  test('a draft refers to at most three conversations be they the app\'s own or the plugin\'s remote ones — a fourth of either kind is not added, and the reason is said — and where each remote one runs is kept with the draft', async t => {
    const page = await up(t, { answered: withMixed });
    try {
      await typeInto(page.editor(), '@kerb'); await settle(260); await keyOn(page.editor(), 'Enter');
      await typeInto(page.editor(), '@devbox'); await settle(260); await keyOn(page.editor(), 'Enter');
      await typeInto(page.editor(), '@build'); await settle(260); await keyOn(page.editor(), 'Enter');
      assert.deepEqual(blocks(), [[KERBEROS, ''], [FAR, 'Claude Code · devbox'], ['Build failure', 'Codex']], 'one of the app\'s own and two remote ones');
      // A fourth — one of the app\'s own, or a remote one — is not added; the reason is said where the message is written, and the words typed are taken out.
      page.the.answer('sessionReferenceCandidates', () => listed('place', [candidate('s2', 'Same place')]));
      await typeInto(page.editor(), '@place'); await settle(260); await keyOn(page.editor(), 'Enter');
      assert.deepEqual([referenceBlocks().length, (page.said().at(-1) ?? ''), page.editor().value], [3, '每条消息最多引用 3 个对话。', '']);
      page.the.answer('sessionReferenceCandidates', () => listed('far', [remote('r7', 'A seventh')]));
      await typeInto(page.editor(), '@far'); await settle(260); await keyOn(page.editor(), 'Enter');
      assert.deepEqual([referenceBlocks().length, (page.said().at(-1) ?? '')], [3, '每条消息最多引用 3 个对话。']);
      // The same remote conversation is not referred to twice, and nothing is said of it.
      page.the.answer('sessionReferenceCandidates', mixed);
      await typeInto(page.editor(), '@build'); await settle(260); await keyOn(page.editor(), 'Enter');
      assert.deepEqual([referenceBlocks().length, page.said().length], [3, 2], 'nothing is added, and nothing new is said: the notice said it for each refusal, and stands nowhere');
      // One taken out, a remote one can be chosen again; the draft\'s own words stay.
      await clickOn(buttonLabelled(referenceBlocks()[0], '移除引用的对话: ' + KERBEROS));
      page.the.answer('sessionReferenceCandidates', () => listed('far', [remote('r7', 'A seventh')]));
      await typeInto(page.editor(), 'and @far'); await settle(260); await keyOn(page.editor(), 'Enter');
      assert.deepEqual([blocks(), page.editor().value, page.said().length], [[[FAR, 'Claude Code · devbox'], ['Build failure', 'Codex'], ['A seventh', 'Claude Code · devbox']], 'and ', 2], 'and nothing more is said');
    } finally { await page.unmount(); }
    // Opened again, the draft still says where each remote one runs — kept with the draft, as its conversations are.
    const again = await up(t, { answered: withMixed });
    try {
      assert.deepEqual([again.editor().value, blocks()], ['and ', [[FAR, 'Claude Code · devbox'], ['Build failure', 'Codex'], ['A seventh', 'Claude Code · devbox']]]);
      assert.deepEqual(again.the.sent('sessionReferenceCandidates').map(args => args.query), ['r1', 'r2', 'r7'], 'the Host is asked for each by its id, as before, and nothing else is asked while nothing is typed');
    } finally { await again.unmount(); }
  });
  test('a remote conversation the Host could not read as the message was sent is said by its reason in the page\'s words — never the Host\'s — and its block is marked with a note; the draft is kept whole, with where it runs, to be sent again or without it', async t => {
    const page = await up(t, { answered: withMixed });
    try {
      await typeInto(page.editor(), '@devbox'); await settle(260); await keyOn(page.editor(), 'Enter');
      await typeInto(page.editor(), 'what happened there?');
      const K = '对话「' + FAR + '」';
      // Each reason the Host gives for a remote record is said in the words the page already has for it.
      const said = { not_found: '无法读取' + K + '：它已不在应用中。这条消息未发送，请移除它后重新发送。', corrupt: '无法读取' + K + '：它的记录已损坏。这条消息未发送，请移除它后重新发送。',
        newer: '无法读取' + K + '：它由更新版本的应用写入，这里的版本读不了。这条消息未发送，请移除它后重新发送。', timeout: '读取' + K + '用时过长。这条消息未发送，请稍后重新发送，或移除它。',
        read_failed: '无法读取' + K + '。这条消息未发送，请移除它后重新发送，或稍后再试。' };
      for (const [reason, sentence] of Object.entries(said)) {
        page.the.answer('acpPrompt', refused('session_reference_unreadable', { sessionId: 'r1', label: FAR, reason, cause: 'REMOTE_JOURNAL_CORRUPT' }));
        await clickOn(sendButton(page)); await settle();
        // Said once, where the message is written, in the page's words; the draft is whole; nothing says a message is pending.
        assert.deepEqual([(page.said().at(-1) ?? ''), statusLine(page), page.editor().value, labels(), blocks()], [sentence, null, 'what happened there?', [FAR], [[FAR, 'Claude Code · devbox']]], reason);
        // The block of the remote conversation is marked, with the app's colour for a warning, and says so for a screen reader; it can be taken out.
        assert.deepEqual([marked().length, notes().map(text), notes()[0].getAttribute('role'), text(one(marked()[0], '.rssh-native-composer-referenceLabel')), text(blockWhere(marked()[0]))],
          [1, ['这个对话无法读取，刚才的消息未发送。可以移除它，或直接重新发送。'], 'status', FAR, 'Claude Code · devbox'], reason);
        assert.equal(buttonLabelled(marked()[0], '移除引用的对话: ' + FAR + ' · Claude Code · devbox').disabled, false);
        assert.doesNotMatch(page.container.textContent, HOST_ENGLISH, 'no English of the Host and no code is shown');
      }
      // Too long to fit even shortened: said with the limit the Host gave, and its block is marked as well.
      page.the.answer('acpPrompt', refused('session_reference_budget_exceeded', { sessionId: 'r1', label: FAR, limitBytes: 65536 }));
      await clickOn(sendButton(page)); await settle();
      assert.deepEqual([(page.said().at(-1) ?? ''), marked().map(node => text(one(node, '.rssh-native-composer-referenceLabel')))],
        ['对话「' + FAR + '」太长，即使删减到 64 KiB 也放不进这条消息。这条消息未发送，请移除它后重新发送。', [FAR]]);
      // Sent again as it is, the Host reading it this time: a new message — never one of the identities tried before — with the conversation, as an id and a title.
      promptStream(page);
      const tried = page.the.sent('acpPrompt').map(args => args.requestId);
      await clickOn(sendButton(page)); await settle();
      const read = page.the.sent('acpPrompt').at(-1), stream = page.the.streams.prompts.at(-1);
      assert.deepEqual([read.text, read.references, tried.includes(read.requestId)], ['@' + FAR + '\n\nwhat happened there?', [{ sessionId: 'r1', label: FAR }], false]);
      let seq = 0; const nextEvent = patch => event(++seq, patch);
      await act(async () => { stream.send(nextEvent({ type: 'request_ack', requestId: read.requestId })); stream.send(nextEvent({ type: 'user_message', requestId: read.requestId, text: read.text }));
        stream.send(nextEvent({ type: 'turn_start' })); stream.send(nextEvent({ type: 'stop', stopReason: 'end_turn', busy: false })); stream.end(); });
      await settle();
      assert.deepEqual([page.editor().value, referenceBlocks().length, marked().length, page.said().length], ['', 0, 0, Object.keys(said).length + 1], 'the message sent: its conversation and its mark went with it; what was said of it was said once each, and stands nowhere');
    } finally { await page.unmount(); }
    // Taken out after a refusal instead: the mark goes with its block, and what is left is sent without the conversation.
    const other = await up(t, { answered: withMixed });
    try {
      await typeInto(other.editor(), '@devbox'); await settle(260); await keyOn(other.editor(), 'Enter');
      await typeInto(other.editor(), 'and without it?');
      other.the.answer('acpPrompt', refused('session_reference_unreadable', { sessionId: 'r1', label: FAR, reason: 'not_found' }));
      await clickOn(sendButton(other)); await settle();
      assert.deepEqual([labels(), marked().length, notes().map(text)], [[FAR], 1, ['这个对话无法读取，刚才的消息未发送。可以移除它，或直接重新发送。']]);
      await clickOn(buttonLabelled(referenceBlocks()[0], '移除引用的对话: ' + FAR + ' · Claude Code · devbox'));
      assert.deepEqual([referenceBlocks().length, marked().length, notes().length], [0, 0, 0]);
      promptStream(other);
      await clickOn(sendButton(other)); await settle();
      const last = other.the.sent('acpPrompt').at(-1);
      assert.deepEqual([last.text, last.references, other.said().length], ['and without it?', undefined, 1], 'and nothing more is said');
    } finally { await other.unmount(); }
  });

  test('a message that refers to a remote conversation is not steered into a running turn either: it is not sent, the person is told, the draft keeps it with where it runs — and queued, it goes with its id and title; sent by the Host when the turn ends, the line under it says where it runs', async t => {
    const steering = { steering: { supported: true } }, running = () => agent({ busy: true, capabilities: steering });
    const page = await up(t, { snapshot: running(), props: { busyEnter: 'steer' }, answered: withMixed });
    try {
      await typeInto(page.editor(), '@devbox'); await settle(260); await keyOn(page.editor(), 'Enter');
      await typeInto(page.editor(), 'while you work');
      await keyOn(page.editor(), 'Enter'); await settle();
      assert.deepEqual([page.the.sent('acpSteer').length, page.the.sent('acpQueue').length, page.the.sent('acpPrompt').length], [0, 0, 0], 'nothing is sent');
      assert.equal((page.said().at(-1) ?? ''), baseMessages['acp.referenceNoSteer'], 'the person is told why, where the message was written');
      assert.deepEqual([page.editor().value, blocks()], ['while you work', [[FAR, 'Claude Code · devbox']]], 'and the draft keeps the message and its conversation');
      // Chosen to queue instead, it is queued with its id and title, as any conversation.
      page.the.answer('acpQueue', args => ({ ok: true, accepted: true, outcome: 'queued', delivery: 'queued', requestId: args.requestId, session: running() }));
      await keyOn(page.editor(), 'Enter', { metaKey: true }); await settle();
      const queued = page.the.sent('acpQueue')[0];
      assert.deepEqual([queued.text, queued.references], ['@' + FAR + '\n\nwhile you work', [{ sessionId: 'r1', label: FAR }]]);
    } finally { await page.unmount(); }
    // Such a message waits in the queue. Asked to be sent into the turn now, the Host refuses it as it refuses any other.
    const queue = [{ requestId: 'q1', text: '@' + FAR + '\n\nwhile you work', attachments: [], references: [{ sessionId: 'r1', label: FAR }] }];
    const waiting = await up(t, { snapshot: agent({ busy: true, capabilities: steering, queuedMessages: queue }) });
    try {
      const row = () => one(waiting.view(), '.rssh-native-queue-row'), said = () => waiting.said().at(-1);
      waiting.the.answer('acpPromoteQueued', () => ({ response: { status: 400 }, answer: refusal('reference_not_steered', 'a message that references sessions cannot be steered') }));
      await clickOn(buttonLabelled(row(), '立即发送')); await settle();
      assert.deepEqual([said(), row() !== null], [baseMessages['acp.queueSendNowReferenceShort'], true], 'refused in the page\'s words, in one sentence, by the notice; the message still waits in the queue');
      assert.equal(one(waiting.view(), '.rssh-native-queue-error'), null, 'said briefly, not as a standing row');
      // The turn over, the Host sends it as a message of its own: the line under it says where the conversation runs, as the journal records it.
      await waiting.the.live(event(1, { type: 'queue_snapshot', queuedMessages: [] }), event(2, { turnId: 't2', type: 'user_message', requestId: 'q1', text: queue[0].text,
        references: [journalled('r1', FAR, { origin: REMOTE })] }), event(3, { turnId: 't2', type: 'turn_start' }));
      assert.deepEqual([row(), recallRows().map(text), recallWhere()], [null, ['跨会话召回 · ' + FAR + ' Claude Code · devbox'], []], 'no line is opened by itself');
      await openRecall(recallRows()[0]);
      assert.deepEqual(recallWhere(), ['Claude Code · devbox']);
    } finally { await waiting.unmount(); }
  });

  test('the listing is asked of the Host once for each set of words — not again when the page is drawn again for another reason — and no part of the conversation is drawn again as the person types', async t => {
    const page = await up(t, { answered: withMixed });
    try {
      // A thought of the Agent's stands open in the conversation: its body is drawn by the app's own view, which is asked each time that part is drawn.
      await page.the.live(event(1, { type: 'thought', text: 'Thinking about the build' }), event(2, { type: 'text', messageId: 'm1', text: 'Built.' }),
        event(3, { type: 'stop', stopReason: 'end_turn', busy: false }));
      await clickOn(one(page.container, '.rssh-process-disclosure .rssh-flow-toggle'));
      await clickOn(one(page.container, '.rssh-thought-toggle'));
      const thought = one(page.container, '.rssh-thought-body'), drawn = page.slots.length;
      assert.ok(drawn > 0 && !thought.hidden, 'the app\'s own view drew the thought\'s body, which stands open');
      // A remote conversation is referred to.
      await typeInto(page.editor(), '@devbox'); await settle(260); await clickOn(sessionRows()[0]);
      assert.deepEqual(blocks(), [[FAR, 'Claude Code · devbox']]);
      const asks = () => page.the.sent('sessionReferenceCandidates').map(args => args.query);
      assert.deepEqual(asks(), ['devbox', 'r1'], 'asked once for the words typed, and once for the conversation the draft refers to, by its id');
      // Typed on with the panel open: the caret moved within the same words, and events of the conversation arriving, draw the page again — and ask nothing.
      await typeInto(page.editor(), 'what about @de'); await settle(260);
      const asked = asks().length;
      setCaret(page.editor(), 14); await caretAt(page.editor()); await beat(page); await beat(page); await settle(260);
      assert.equal(asks().length, asked, 'the same words are not asked again');
      assert.deepEqual(asks().slice(asked), [], 'and nothing else is asked');
      // Each further key is another set of words: each is asked for once.
      for (const typed of ['what about @dev', 'what about @devb', 'what about @devbo', 'what about @devbox']) { await typeInto(page.editor(), typed); await settle(260); }
      assert.deepEqual(asks().slice(asked), ['dev', 'devb', 'devbo', 'devbox'], 'once for each set of words');
      // All the while not one part of the conversation was drawn again: the app's own view of the thought was not asked for again, and what it drew stands open.
      assert.deepEqual([page.slots.length, one(page.container, '.rssh-thought-body') === thought, thought.hidden], [drawn, true, false]);
      // Nor when a reference is taken out or added: only the composer changes.
      await clickOn(buttonLabelled(referenceBlocks()[0], '移除引用的对话: ' + FAR + ' · Claude Code · devbox'));
      await keyOn(page.editor(), 'Escape');
      await typeInto(page.editor(), '@build'); await settle(260); await keyOn(page.editor(), 'Enter');
      assert.deepEqual([page.slots.length, one(page.container, '.rssh-thought-body') === thought, blocks()], [drawn, true, [['Build failure', 'Codex']]]);
    } finally { await page.unmount(); }
  });
}

