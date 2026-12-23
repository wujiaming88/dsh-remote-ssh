import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('coverage-client-views-g.test.mjs');

import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// The plugin's own controls and pages, drawn into a real DOM and used as a person uses them: buttons clicked, text
// The side chat panel (src/client/side-chat.js) and the reading position of a conversation's scrollport (src/client/transcript-scroll.js),
// in a real DOM. The panel's own session client (src/client/session.js) is replaced, for this file only, by a stand-in the tests steer:
// what is looked at is what the panel shows and does in each state the client can report. Opt in with two variables, as tests/forwards-panel.test.mjs does.
// far it is scrolled, the test says so by setting those numbers, as a browser would from its layout.
//
// Opt in with two variables, as tests/forwards-panel.test.mjs does. DSH_UI_DEPS names a directory whose node_modules
// hold react, react-dom and jsdom; DSH_NODE_EXECUTABLE names the DSH's own Electron, whose Node runs them.

const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;

// The stand-in for the side chat's session client: it keeps what it is told and reports it back, and records every call.
const SESSION_STANDIN = `
export class SessionClient {
  constructor(options) { this.options = options; this.binding = options.binding; this.state = null; this.listeners = new Set(); this.ready = false; this.calls = [];
    this.imageLoader = async () => null; SessionClient.instances.push(this); }
  // As the real client does, these are bound when the client is made: the panel passes them on their own.
  subscribe = listener => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  getSnapshot = () => this.state;
  report(state) { this.state = state; for (const listener of this.listeners) listener(); }
  async ensureConnected() { this.calls.push(['ensureConnected']); if (SessionClient.onConnect) await SessionClient.onConnect(this); }
  async connect(mode) { this.calls.push(['connect', mode]); if (SessionClient.onConnect) await SessionClient.onConnect(this); }
  async action(method, payload) { this.calls.push([method, payload]); if (SessionClient.onAction) return SessionClient.onAction(this, method, payload); }
  async sendDraft(kind) { this.calls.push(['sendDraft', kind]); if (SessionClient.onSend) await SessionClient.onSend(this); }
  dispose() { this.calls.push(['dispose']); }
}
SessionClient.instances = [];
globalThis.__sideChatSessionStandIn = SessionClient;
`;
const uiDeps = process.env.DSH_UI_DEPS ? realpathSync(process.env.DSH_UI_DEPS) : '';
if (installed && uiDeps) registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('.css')) return next(specifier, context);
    // Only the side chat panel's own import of the session client goes to the stand-in; everything else loads the real module.
    if (specifier === './session.js' && String(context.parentURL).endsWith('/src/client/side-chat.js')) return { url: 'side-chat-session-stand-in', format: 'module', shortCircuit: true };
    if (/^(react|react-dom|scheduler)(\/|$)/.test(specifier)) return next(specifier, { ...context, parentURL: pathToFileURL(join(uiDeps, 'package.json')).href });
    return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
  },
  load(url, context, next) {
    if (url === 'side-chat-session-stand-in') return { format: 'module', source: SESSION_STANDIN, shortCircuit: true };
    return url.endsWith('.css') ? { format: 'module', source: 'export default "";', shortCircuit: true } : next(url, context);
  },
});
// The app's interface primitives, which the page asks for by name while it runs (src/client/ui-primitives.js): answered with the
// real package, after the hooks above so that it answers first (tests/helpers/ui-primitives.mjs). Nothing is loaded until a module asks.
if (installed && uiDeps) (await import('./helpers/ui-primitives.mjs')).installUiPrimitives();

if (!installed || !uiDeps) {
  test('the plugin\'s controls and pages are used as they are drawn, in a real DOM', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs DSH_NODE_EXECUTABLE (the DSH\'s Electron) and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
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

  // ---- Using the page ----
  const sleep5 = () => act(async () => { await sleep(5); });
  const scroll = element => use(element, new window.Event('scroll'));
  const wheel = (element, deltaY) => use(element, new window.WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true }));
  const sizes = (element, values) => { for (const [name, value] of Object.entries(values)) element[name] = value; return element; };
  const { SideChatSidebar, SideChatPanel } = await import('../src/client/side-chat.js');
  const { messages: statusMessages } = await import('../src/client/status.js');
  Object.assign(table, statusMessages.zh);
  const SessionClient = globalThis.__sideChatSessionStandIn;
  assert.equal(typeof SessionClient, 'function', 'the panel\'s session client is the stand-in this file steers');
  const { useTranscriptScroll } = await import('../src/client/transcript-scroll.js');
  const base = { sessionId: 'side', turnId: 'turn', generation: 'g' };
  const userItem = (key, text, seq) => ({ ...base, type: 'user', key, text, seq });
  const replyItem = (key, text, seq) => ({ ...base, type: 'assistant', key, text, seq, lastSeq: seq });
  const readTool = (key, seq, path) => ({ ...base, type: 'tool', key, seq, tool: { kind: 'read', name: 'Read', title: path, sessionId: 'side', turnId: 'turn', toolCallId: 'c-' + key, status: 'completed', locations: [{ path }] } });
  const scope = JSON.stringify(['side', 'turn']);
  const snapshot = (patch = {}) => ({ connected: true, running: false, loading: false, binding: { id: 'side-1', sessionId: 'side', agent: 'claude', status: 'ready', transportState: 'connected' }, items: [], turns: { [scope]: { status: 'completed', startSeq: 1, endSeq: 9, startedAt: 1000, endedAt: 2000 } }, permissions: [], elicitations: [], ...patch });
  const clients = () => SessionClient.instances;
  // The panel beside a main conversation; the client of its side chat reports what a test says once it is connected.
  async function openSide(props = {}, answers = {}) {
    for (const [method, value] of Object.entries(answers)) answer(method, value);
    const opened = [];
    const page = await mount(SideChatSidebar, { sessionId: 'dsh1', openRemoteFile: path => opened.push(path), useChatPreferences: select => select({ value: { transcriptView: 'standard' } }), ...props });
    const panel = () => page.container.querySelector('section.rssh-side-chat');
    return { ...page, opened, panel, region: () => panel()?.querySelector('.rssh-side-chat-transcript'),
      button: label => [...(panel()?.querySelectorAll('button') || [])].find(button => button.textContent.trim() === label),
      buttons: () => [...(panel()?.querySelectorAll('button') || [])].map(button => button.textContent.trim()).filter(Boolean),
      status: () => panel()?.querySelector('.rssh-side-chat-status, .rssh-side-chat-transcript > .rssh-transcript-column > *:not(.rssh-side-chat-start):not(.rssh-transcript-item):not(.rssh-process-group)')?.textContent || '',
      alert: () => [...(panel()?.querySelectorAll('[role="alert"]') || [])].map(node => node.textContent).join(' | '),
      editor: () => panel()?.querySelector('textarea, [contenteditable="true"], input.rssh-native-composer-input') };
  }
  const connect = client => { client.ready = true; client.report(snapshot()); };

  test('before a side chat has started, its composer shows what it starts with as the main conversation\'s Agent reported it: for Hermes each mode with the description Hermes reports and the notice that its modes cover file edits only; for another Agent, or with no record of the Agent, the names alone', async () => {
    const modes = { currentModeId: 'default', availableModes: [
      { id: 'default', name: 'Default', description: 'Ask before edits.' },
      { id: 'accept_edits', name: 'Accept Edits', description: 'Auto-allow workspace and temp-dir edits; still asks for sensitive paths.' },
      { id: 'dont_ask', name: "Don't Ask", description: 'Auto-allow file edits for this session except sensitive paths.' }] };
    const find = (scope, selector) => [...scope.querySelectorAll(selector)];
    // The notice is the setup screen's sentence; its table is added to the words this file reads.
    const { messages: setupWords } = await import('../src/client/session-setup.js');
    Object.assign(table, setupWords.zh);
    // A side chat that has not started, beside a conversation whose Agent the page's record names — or does not.
    const open = async agent => {
      const page = await openSide(agent ? { useRemoteSessionStatuses: select => select({ byId: { dsh1: { sessionId: 'dsh1', agent } } }) } : {},
        { sideChatLookup: { ok: true, sideChat: null, inherited: { modes } } });
      await sleep5();
      await clickOn(page.panel().querySelector('.rssh-permission-select'));
      return { page, menu: find(page.container, '[role="menu"]')[0] };
    };
    const hers = await open('hermes');
    try {
      assert.deepEqual(find(hers.menu, '[data-menu-item-id]').map(item => item.getAttribute('data-menu-item-id')), ['default', 'accept_edits', 'dont_ask'], 'the three modes the main conversation\'s Agent reported');
      assert.deepEqual(find(hers.menu, '.rssh-native-menu-detail').map(text), ['Ask before edits.', 'Auto-allow workspace and temp-dir edits; still asks for sensitive paths.', 'Auto-allow file edits for this session except sensitive paths.'], 'each with the description Hermes reports');
      assert.deepEqual(find(hers.menu, '[role="note"]').map(text), ['Hermes 的权限模式只管文件修改；终端命令是否先询问，由 Hermes 自己的配置决定。'], 'and the notice as the last row');
      assert.equal(find(hers.menu, 'button[role="note"], [data-menu-item-id="__note"]').length, 0, 'which is not a choice');
    } finally { await hers.page.unmount(); }
    // Another Agent, and a page with no record of the conversation's Agent: the names alone — nothing is guessed.
    for (const agent of ['claude', null]) {
      const other = await open(agent);
      try {
        assert.deepEqual(find(other.menu, '[data-menu-item-id]').map(item => item.getAttribute('data-menu-item-id')), ['default', 'accept_edits', 'dont_ask']);
        assert.equal(find(other.menu, '.rssh-native-menu-detail, .rssh-native-menu-separator, [role="note"]').length, 0, `${agent ?? 'no record'}: no description, no rule and no notice`);
      } finally { await other.page.unmount(); }
    }
  });

  test('a side chat panel that cannot be drawn says so with its reason, and is drawn again on retry; it is never a blank tab', async () => {
    const boom = new Error('Cannot read properties of undefined (reading \'byId\')');
    let throwing = true;
    const hooks = () => ({ useRemoteSessionStatuses: selector => { if (throwing) throw boom; return selector({ byId: {} }); } });
    const page = await mount(SideChatPanel, { sessionId: 'dsh1', ...hooks() });
    try {
      const alert = page.container.querySelector('[role="alert"]');
      assert.ok(alert, 'the failure is said in the panel');
      // Said in the words of the interface language; the reason follows them in the words of the error.
      assert.match(text(alert), /没能显示|could not be shown/); assert.match(text(alert), /reading 'byId'/, 'with the reason');
      assert.equal(page.container.querySelector('.rssh-side-chat'), null, 'nothing half drawn beside it');
      throwing = false; answer('sideChatLookup', { ok: true, sideChat: null, inherited: null });
      const retry = [...alert.querySelectorAll('button')].find(button => /retry|重试/i.test(button.textContent));
      assert.ok(retry, 'a way to try again'); await clickOn(retry);
      assert.ok(page.container.querySelector('.rssh-side-chat'), 'drawn again: the panel, with nothing said to have failed');
      assert.equal(page.container.querySelector('[role="alert"]'), null);
    } finally { await page.unmount(); }
  });

  test('nothing is shown beside no conversation; while the side chat is being looked for that is said; and when there is none yet, the panel invites a question and the first question starts the side chat', async () => {
    const empty = await mount(SideChatSidebar, { sessionId: '' });
    try { assert.equal(empty.container.firstElementChild, null, 'no conversation on screen, no panel'); } finally { await empty.unmount(); }
    let finish = () => {}; answer('sideChatLookup', () => new Promise(resolve => { finish = resolve; }));
    const page = await openSide();
    try {
      assert.equal(page.panel(), null, 'nothing else is drawn while looking');
      assert.ok(page.container.querySelector('.rssh-side-chat-status').textContent.startsWith('正在查找侧边聊天…'), 'only that it is being looked for');
      assert.deepEqual(asked('sideChatLookup'), [{ dshSessionId: 'dsh1' }], 'asked for, never started');
      finish({ ok: true, sideChat: null, inherited: { modes: ['default', 'plan'], models: ['m1'] } }); await sleep5();
      assert.equal(page.panel().getAttribute('aria-label'), '侧边聊天', 'the panel is named');
      assert.equal(page.region().getAttribute('aria-label'), '侧边聊天记录');
      assert.equal(page.panel().querySelector('.rssh-side-chat-startLead').textContent, '在旁边提问，不会打断主对话');
      assert.match(page.panel().querySelector('.rssh-side-chat-startNote').textContent, /不会继续主对话的任务，也不会修改文件/, 'what the side chat will and will not do is said');
      assert.deepEqual([...page.panel().querySelectorAll('.rssh-side-chat-suggestion')].map(button => button.textContent), ['主对话目前做到哪一步了？', '刚才那一步为什么要这样做？', '有没有遗漏的风险或更好的做法？'], 'questions to start from');
      assert.equal(page.editor().getAttribute('aria-label'), '问一个关于主对话的问题'); assert.equal(page.editor().readOnly, false);
      assert.equal(clients().length, 0, 'no Agent is started before the first message');
      assert.ok(page.panel().querySelector('.rssh-side-chat-composer'), 'the composer is there from the start');
      // The first question is what starts the side chat.
      answer('sideChatOpen', () => new Promise(resolve => { finish = resolve; }));
      SessionClient.onConnect = client => connect(client);
      await clickOn(page.button('主对话目前做到哪一步了？'));
      assert.deepEqual(asked('sideChatOpen'), [{ dshSessionId: 'dsh1' }], 'the Host is asked to start it');
      assert.equal(page.button('主对话目前做到哪一步了？').disabled, true, 'and no second question can be asked meanwhile');
      assert.equal(page.editor().readOnly, true, 'nor can the text be changed');
      finish({ ok: true, session: { id: 'side-1', agent: 'claude', status: 'ready' } }); await sleep5();
      assert.equal(clients().length, 1, 'the side chat now has a client of its own');
      assert.equal(clients()[0].binding.id, 'side-1', 'made from what the Host answered');
      assert.ok(clients().at(-1).calls.some(call => call[0] === 'connect'), 'which connects');
      assert.ok(clients().at(-1).calls.some(call => call[0] === 'sendDraft' && call[1] === 'queue'), 'and sends the question as its first message');
      assert.equal(page.alert(), '', 'nothing failed on the way');
      // Once the side chat's own Agent reports the message, the invitation gives way to the conversation.
      assert.ok(page.panel().querySelector('.rssh-side-chat-start'), 'until it does, the invitation is what is on screen: nothing is drawn that the Agent has not confirmed');
      clients().at(-1).report(snapshot({ items: [userItem('u1', '主对话目前做到哪一步了？', 1)] })); await sleep5();
      assert.equal(page.panel().querySelector('.rssh-side-chat-start'), null, 'and then the conversation replaces it');
      assert.match(page.region().textContent, /主对话目前做到哪一步了？/, 'with the question that was asked');
    } finally { await page.unmount(); SessionClient.onConnect = null; }
  });

  test('a side chat cannot be opened beside a conversation that is still answering, when the Agent itself reports that: the page says so plainly in either language, keeps the question, and opens the side chat with that question once the turn has ended', async () => {
    const words = locale.t;
    const { default: enBase } = await import('../src/client/en.js');
    const english = { ...enBase, ...settingsMessages.en, ...workspaceMessages.en, ...sideChatMessages.en, ...flowMessages.en };
    // The Agent's own report of it, as the Host passes the failure on: the Agent's message, and what it said of the failure beside it.
    const busy = { ok: false, error: { code: '-32603', message: 'Internal error · session_busy' } };
    try {
      for (const [language, sentence] of [['zh', 'Hermes 正在回答，这一轮结束后才能打开侧边对话。'], ['en', 'Hermes is answering; the side conversation can be opened once this turn has ended.']]) {
        // The page's words in that language, as the app holds them.
        if (language === 'en') locale.t = (key, params = {}) => (english[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
        let askedFor = 0;
        // Asked once while the conversation is still answering, and then — the turn having ended — answered.
        const page = await openSide({}, { sideChatLookup: { ok: true, sideChat: null, inherited: null },
          sideChatOpen: () => (++askedFor === 1 ? busy : { ok: true, session: { id: 'side-1', agent: 'hermes', status: 'ready' } }) });
        try {
          SessionClient.onConnect = client => connect(client);
          // A question is written into the side chat's own text field, as a keyboard writes it.
          await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(page.editor(), 'Why this step?'); page.editor().dispatchEvent(new window.Event('input', { bubbles: true })); });
          await keyOn(page.editor(), 'Enter'); await sleep5();
          assert.equal(askedFor, 1, `${language}: the Host was asked to open the side chat, once`);
          assert.equal(page.alert(), sentence, `${language}: the page says plainly why it could not be opened, where a failure of it is shown`);
          assert.equal(page.editor().value, 'Why this step?', `${language}: and the question is kept`);
          assert.equal(page.editor().readOnly, false, `${language}: to be sent after`);
          // The turn has ended: the same question opens the side chat, and is sent as its first message.
          await keyOn(page.editor(), 'Enter'); await sleep5();
          assert.equal(askedFor, 2, `${language}: asked again`);
          assert.ok(clients().at(-1).calls.some(call => call[0] === 'sendDraft' && call[1] === 'queue'), `${language}: and the question is sent as the side chat's first message`);
          assert.equal(page.alert(), '', `${language}: with nothing failed on the way`);
        } finally { await page.unmount(); SessionClient.onConnect = null; }
      }
    } finally { locale.t = words; }
  });

  test('a side chat that already exists is taken up again: its conversation, a permission request and a question are drawn, and answered from where they are drawn', async () => {
    const permission = { requestId: 'p1', tool: { name: 'Bash', title: 'npm test' }, options: [{ optionId: 'allow', name: '允许一次', kind: 'allow_once' }, { optionId: 'reject', name: '拒绝' }] };
    const question = { requestId: 'q1', requestedSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } };
    SessionClient.onConnect = client => client.report(snapshot({ items: [userItem('u1', 'Where are we?', 1), replyItem('a1', 'At the **login** page.', 2)], permissions: [permission], elicitations: [question] }));
    const page = await openSide({}, { sideChatLookup: { ok: true, sideChat: { id: 'side-1' }, inherited: { modes: ['default'] } } });
    try {
      await sleep5();
      assert.equal(clients().at(-1).binding.id, 'side-1', 'the client of the existing side chat is made at once');
      assert.equal(asked('sideChatOpen').length, 0, 'without being started');
      assert.ok(clients().at(-1).calls.some(call => call[0] === 'ensureConnected'), 'and connected without a message being sent');
      assert.deepEqual(asked('sideChatOpen'), [], 'nothing is started: it already exists');
      const region = page.region();
      assert.deepEqual([...region.querySelectorAll('[data-flow-kind]')].map(node => node.dataset.flowKind), ['user', 'assistant'], 'its conversation is drawn from what its client reports');
      assert.ok(region.querySelector('[data-flow-kind="assistant"] strong'), 'as Markdown');
      assert.equal(region.querySelector('.rssh-side-chat-start'), null, 'with no invitation: something has been said');
      const approval = page.panel().querySelector('.rssh-approval'), question = page.panel().querySelector('.ra-acp-perm');
      assert.ok(approval && question, 'a permission request and a question are each drawn in place');
      assert.match(approval.textContent, /npm test/, 'the permission says what the Agent asked to do');
      assert.match(approval.textContent, /等待审批/, 'as the waiting-for-approval card, which takes no composer over here');
      await clickOn(page.button('允许一次'));
      assert.deepEqual(clients().at(-1).calls.find(call => call[0] === 'acpPermission'), ['acpPermission', { requestId: 'p1', optionId: 'allow' }], 'answering the request sends the answer as the Agent will read it');
      await clickOn(page.button('拒绝'));
      assert.equal(clients().at(-1).calls.filter(call => call[0] === 'acpPermission').length, 2, 'a second answer is sent too (the panel does not decide what the Agent does with both)');
      await clickOn(page.button('拒绝回答'));
      // A question's answer goes on its own route, as in the main conversation: the Host's acpPermission knows only permission requests and
      // refuses another request's id (permission_not_found), which is what happened to every answer given here until 3.0.0-rc.151.
      assert.deepEqual(clients().at(-1).calls.filter(call => call[0] === 'acpElicitation').at(-1), ['acpElicitation', { requestId: 'q1', action: 'decline' }], 'declining the question is an answer too, on the elicitation route');
      assert.equal(clients().at(-1).calls.filter(call => call[0] === 'acpPermission').length, 2, 'and not a third permission answer');
      assert.equal(page.alert(), '', 'nothing has failed');
    } finally { await page.unmount(); SessionClient.onConnect = null; }
    // Leaving the panel releases the side chat.
    SessionClient.onConnect = client => connect(client);
    const left = await openSide({}, { sideChatLookup: { ok: true, sideChat: { id: 'side-7' } } });
    await sleep5(); const client = clients().at(-1); await left.unmount();
    assert.ok(client.calls.some(call => call[0] === 'dispose'), 'its client is let go');
    assert.deepEqual(asked('sideChatRelease').at(-1), { dshSessionId: 'dsh1', id: 'side-7' }, 'and the Host is told it is no longer on screen');
  });

  test('the running line of a side chat too is timed from the Host’s record when the newest page of the side chat no longer holds the start of its running turn; a side chat whose page is the whole conversation is not asked', async () => {
    const runningCall = { ...base, type: 'tool', key: 'k1', seq: 4999, tool: { kind: 'execute', name: 'Bash', title: 'npm test', sessionId: 'side', turnId: 'turn', toolCallId: 'c-k1', status: 'in_progress', locations: [] } };
    const said = page => page.panel()?.querySelector('.rssh-running-tail .rssh-running-text-base')?.textContent ?? 'no line';
    // The side chat was opened on the newest page of a long conversation: it holds the running turn's records and not its start.
    let finish = () => {}; answer('acpTurnBoundaries', () => new Promise(resolve => { finish = resolve; }));
    SessionClient.onConnect = client => { client.ready = true; client.report(snapshot({ running: true, hasEarlier: true, turns: { [scope]: { usage: { used: 5 } } }, items: [runningCall] })); };
    const page = await openSide({}, { sideChatLookup: { ok: true, sideChat: { id: 'side-1' } } });
    try {
      await sleep5();
      assert.equal(said(page), '深度求索中', 'the page alone: the app’s sentence — no time, and not the kind of the call that runs');
      assert.deepEqual(asked('acpTurnBoundaries'), [{ id: 'side-1', dshSessionId: 'dsh1' }], 'the Host is asked for the record of the side chat’s own turns: by its binding and the main conversation’s Session');
      finish({ ok: true, boundaries: [{ type: 'turn_start', sessionId: 'side', turnId: 'turn', seq: 10, ts: Date.now() - 62000 }], lastSeq: 5000 }); await sleep5();
      assert.equal(said(page), '正在运行命令，本轮用时 1 分 2 秒 ···', 'with the record: the kind of the running call, and the time since the start the Host recorded');
      assert.ok(page.panel().querySelector('.rssh-running-tail time[datetime="PT62S"][role="timer"]'), 'counted from that start');
    } finally { await page.unmount(); SessionClient.onConnect = null; }
    // A side chat whose page is the whole conversation needs no record: its own turns are the whole.
    SessionClient.onConnect = client => { client.ready = true; client.report(snapshot({ running: true, turns: { [scope]: { status: 'running', startSeq: 10, startedAt: Date.now() - 62000 } }, items: [runningCall] })); };
    const before = asked('acpTurnBoundaries').length, whole = await openSide({}, { sideChatLookup: { ok: true, sideChat: { id: 'side-2' } } });
    try {
      await sleep5();
      assert.equal(said(whole), '正在运行命令，本轮用时 1 分 2 秒 ···', 'timed from the turn the page itself knows');
      assert.equal(asked('acpTurnBoundaries').length, before, 'and the Host is not asked for a record');
    } finally { await whole.unmount(); SessionClient.onConnect = null; }
  });

  test('what the side chat could not do is said where it happened, with a way to try again — and a side chat that ended elsewhere starts over', async () => {
    const failed = await openSide({}, { sideChatLookup: { ok: false, error: { code: 'boom', message: 'the Host could not look' } } });
    try {
      await sleep5();
      assert.match(failed.container.querySelector('.rssh-side-chat-status').textContent, /the Host could not look/, 'the failure to look for it is said');
      assert.equal(failed.panel(), null, 'and nothing else is drawn');
      answer('sideChatLookup', { ok: true, sideChat: null, inherited: null });
      await clickOn(failed.container.querySelector('.rssh-side-chat-status button'));
      await sleep5();
      assert.equal(asked('sideChatLookup').length, 2, 'trying again looks once more'); assert.ok(failed.panel(), 'and finds the invitation');
    } finally { await failed.unmount(); }
    // A client still connecting, one that failed, and one whose side chat ended with its main conversation.
    let report = () => {};
    SessionClient.onConnect = client => { client.ready = true; client.report(snapshot({ loading: true })); report = state => client.report(state); };
    const page = await openSide({}, { sideChatLookup: { ok: true, sideChat: { id: 'side-1' } } });
    try {
      await sleep5();
      const column = () => page.region().querySelector('.rssh-transcript-column');
      assert.equal(column().className, 'rssh-transcript-column', 'a side chat that is connecting shows no invitation');
      assert.match(page.region().textContent, /正在启动侧边聊天…/, 'says it is being started'); assert.match(page.region().textContent, /它分叉自主对话/, 'and what that means');
      report(snapshot({ failure: { code: 'agent_gone', error: 'The Agent left' }, error: 'The Agent left' })); await sleep5();
      assert.match(page.region().textContent, /The Agent left/, 'a failure to start is said in place of the conversation');
      const retry = [...page.region().querySelectorAll('button')].find(button => button.textContent.includes('重试'));
      assert.ok(retry, 'with a way to try again');
      await clickOn(retry);
      assert.ok(clients().at(-1).calls.some(call => call[0] === 'connect'), 'which connects again');
      report(snapshot({ failure: { code: 'session_closed', error: 'ended elsewhere' } })); await sleep5();
      const before = asked('sideChatLookup').length;
      await clickOn([...page.region().querySelectorAll('button')].find(button => button.textContent.includes('重试'))); await sleep5();
      assert.equal(asked('sideChatLookup').length, before + 1, 'one that ended with its main conversation is not brought back: the panel looks for a side chat afresh');
    } finally { await page.unmount(); SessionClient.onConnect = null; }
  });

  test('a file a tool of the side chat read opens in the main conversation\'s workspace when it is inside it, and in a dialog over the side chat when it is outside', async () => {
    SessionClient.onConnect = client => client.report(snapshot({ items: [readTool('t1', 1, 'src/a.js'), readTool('t2', 2, '/etc/hosts')] }));
    answer('sessionBackend', { ok: true, canonicalRemotePath: '/work/app/' });
    const page = await openSide({}, { sideChatLookup: { ok: true, sideChat: { id: 'side-1' } } });
    try {
      await sleep5();
      await clickOn(page.region().querySelector('.rssh-process-disclosure .rssh-flow-toggle')); await sleep5();
      await clickOn(page.button('src/a.js'));
      assert.deepEqual(page.opened, ['src/a.js'], 'a path inside the workspace is opened relative to it'); assert.deepEqual(asked('sessionBackend'), [{ sessionId: 'dsh1' }]);
      answer('sessionFileText', { ok: true, binary: false, content: 'hosts file\n' });
      await clickOn(page.button('/etc/hosts')); await sleep5();
      assert.deepEqual(page.opened, ['src/a.js'], 'a path outside the workspace is not opened in the sidebar');
      assert.deepEqual(asked('sessionFileText').at(-1), { sessionId: 'dsh1', path: '/etc/hosts' }, 'the side chat reads that absolute path read-only');
      const outside = page.container.querySelector('dialog.rssh-external-file-preview');
      assert.ok(outside, 'the outside file opens in a dialog over the side chat');
      assert.match(outside.textContent, /hosts file/, 'showing the text the Host read for it');
      assert.deepEqual([...page.region().querySelectorAll('.rssh-path-mention-note, .rssh-tool-unopened')].length, 0, 'and the old outside notice is gone');
      await clickOn(outside.querySelector('[aria-label="关闭"]')); await sleep5();
      assert.equal(page.container.querySelector('dialog.rssh-external-file-preview'), null, 'closing the dialog leaves the side chat as it was');
    } finally { await page.unmount(); SessionClient.onConnect = null; }
    // An absolute path inside the workspace is made relative; without the workspace's root it is not proved to be inside and opens in the dialog.
    SessionClient.onConnect = client => client.report(snapshot({ items: [readTool('t1', 1, '/work/app/lib/b.js')] }));
    const inside = await openSide({}, { sideChatLookup: { ok: true, sideChat: { id: 'side-1' } } });
    try {
      await sleep5(); await clickOn(inside.region().querySelector('.rssh-process-disclosure .rssh-flow-toggle')); await sleep5();
      await clickOn(inside.button('/work/app/lib/b.js'));
      assert.deepEqual(inside.opened, ['lib/b.js'], 'opened relative to the workspace root');
    } finally { await inside.unmount(); }
    const noRoot = await openSide({}, { sideChatLookup: { ok: true, sideChat: { id: 'side-1' } } });
    try {
      answer('sessionBackend', { ok: true, canonicalRemotePath: '' }); await sleep5();
      await clickOn(noRoot.region().querySelector('.rssh-process-disclosure .rssh-flow-toggle')); await sleep5();
      await clickOn(noRoot.button('/work/app/lib/b.js')); await sleep5();
      assert.deepEqual(noRoot.opened, [], 'without a root an absolute path is not sent to the sidebar');
      assert.ok(noRoot.container.querySelector('dialog.rssh-external-file-preview'), 'but it can still open in the side chat dialog');
    } finally { await noRoot.unmount(); }
    SessionClient.onConnect = null;
    const noHost = await openSide({ openRemoteFile: undefined }, { sideChatLookup: { ok: true, sideChat: { id: 'side-1' } } });
    try {
      SessionClient.instances.at(-1).report(snapshot({ items: [readTool('t1', 1, 'src/a.js')] })); await sleep5();
      answer('sessionBackend', { ok: false, error: { message: 'no backend' } });
      await clickOn(noHost.region().querySelector('.rssh-process-disclosure .rssh-flow-toggle')); await sleep5();
      await clickOn(noHost.button('src/a.js')); await sleep5();
      assert.deepEqual(asked('sessionBackend').at(-1), { sessionId: 'dsh1' }, 'the workspace is asked for'); assert.match(noHost.region().textContent, /src\/a\.js/, 'and the row stays, saying it could not be opened');
    } finally { await noHost.unmount(); }
  });

  test('text offered by the main conversation is quoted in the side chat\'s composer, can be removed there, and a message is sent by Enter', async () => {
    const offered = ['The login page is broken']; const listeners = new Set();
    const bridge = { take: id => offered.splice(0), subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); } };
    SessionClient.onConnect = client => connect(client);
    const page = await openSide({ bridge }, { sideChatLookup: { ok: true, sideChat: { id: 'side-1' } } });
    try {
      await sleep5();
      const quote = () => page.panel().querySelector('.rssh-native-composer-quote');
      assert.equal(quote().querySelector('.rssh-native-composer-quoteText').textContent, 'The login page is broken', 'what was offered is quoted');
      await clickOn(quote().querySelector('.rssh-native-composer-quoteRemove'));
      assert.equal(page.panel().querySelector('.rssh-native-composer-quote'), null, 'and can be removed');
      for (const listener of listeners) listener(); await sleep5();
      assert.equal(page.panel().querySelector('.rssh-native-composer-quote'), null, 'nothing more is offered');
    } finally { await page.unmount(); }
    const next = ['Second passage'];
    const page2 = await openSide({ bridge: { take: () => next.splice(0), subscribe: () => () => {} } }, { sideChatLookup: { ok: true, sideChat: { id: 'side-1' } } });
    try {
      await sleep5();
      assert.equal(page2.editor().readOnly, false);
      await keyOn(page2.editor(), 'Enter'); await sleep5();
      assert.ok(clients().at(-1).calls.some(call => call[0] === 'sendDraft'), 'Enter sends what is written');
      await keyOn(page2.editor(), 'Enter', { isComposing: true });
      assert.equal(clients().at(-1).calls.filter(call => call[0] === 'sendDraft').length, 1, 'but not while a character is still being composed');
    } finally { await page2.unmount(); SessionClient.onConnect = null; }
  });

  test('a message whose attachments came through as something other than a list is drawn as a message without them — no part of the side chat fails to draw', async () => {
    // Before: such a message threw while it was drawn ("files.some is not a function"), and the whole conversation
    // was replaced by the notice of a part that could not be drawn. (That notice and its way to try again are
    // proved with a view of the app's own that fails, in tests/forwards-panel.test.mjs.)
    const odd = { ...userItem('bad', 'see attached', 2), attachments: 'not-a-list' };
    SessionClient.onConnect = client => client.report(snapshot({ items: [userItem('u1', 'Before', 1), odd, replyItem('good', 'After', 2)] }));
    const page = await openSide({}, { sideChatLookup: { ok: true, sideChat: { id: 'side-1' } } });
    try {
      await sleep5();
      assert.equal(page.region().querySelector('.rssh-side-chat-renderFailure'), null, 'nothing failed to draw');
      for (const word of ['Before', 'see attached', 'After']) assert.match(page.region().textContent, new RegExp(word), word + ' is shown');
      assert.equal(page.region().querySelector('[class*="attachment"]'), null, 'nothing is drawn for attachments that are not a list');
      assert.ok(page.panel().querySelector('.rssh-side-chat-composer'), 'the composer is there');
    } finally { await page.unmount(); }
  });

  // ---- The reading position of a conversation's scrollport ----
  function Scroller({ items, onHook }) {
    const hook = useTranscriptScroll('conv-1', items);
    onHook(hook);
    return React.createElement('div', { ref: hook.viewportRef, tabIndex: 0, className: 'viewport', onScroll: hook.onScroll, onWheel: hook.onWheel, onKeyDown: hook.onKeyDown },
      React.createElement('div', { ref: hook.contentRef, className: 'content' }, items.map((item, index) => React.createElement('div', { key: item.key, 'data-transcript-anchor': item.key, className: 'row' },
        React.createElement('button', { className: 'row-button' }, item.text)))));
  }
  // This DOM computes no layout: an element's rectangles are what a test says they are.
  const rects = new WeakMap();
  dom.window.Element.prototype.getClientRects = function () { return rects.has(this) ? [rects.get(this)] : []; };
  const place = (element, top, bottom) => { rects.set(element, dom.window.HTMLElement.prototype.getBoundingClientRect.call(element)); return setBox(element, top, bottom); };
  async function openScroller() {
    let hook; const items = [{ key: 'k1', text: 'first' }, { key: 'k2', text: 'second' }, { key: 'k3', text: 'third' }];
    const page = await mount(Scroller, { items, onHook: value => { hook = value; } });
    const viewport = page.container.querySelector('.viewport'), content = page.container.querySelector('.content'), rows = () => [...content.querySelectorAll('.row')];
    const set = next => page.rerender(Scroller, { items: next, onHook: value => { hook = value; } });
    return { ...page, get hook() { return hook; }, viewport, content, rows, set };
  }
  test('when a control of the conversation is about to move, the reader is kept on it: the position is held through the change and let go afterwards', async () => {
    const page = await openScroller();
    try {
      sizes(page.viewport, { scrollHeight: 1000, clientHeight: 200, scrollTop: 100 });
      place(page.viewport, 0, 200);
      const [first, second, third] = page.rows();
      place(first, -80, -20); place(second, -20, 40); place(third, 40, 100);
      // The reader opens something above where they are: the control asks for the reading position to be kept.
      await act(async () => { requestReadingIntent(second.querySelector('button')); });
      assert.equal(page.hook.following, false, 'holding a position ends following');
      // Everything above grows by 300: the control would have moved down by as much.
      place(first, 220, 280); place(second, 280, 340); place(third, 340, 400);
      sizes(page.viewport, { scrollHeight: 1300, scrollTop: 400 });
      await act(async () => { requestReadingIntent(second.querySelector('button'), true); });
      await flushFrames();
      assert.equal(page.viewport.scrollTop, 400, 'the control stays where it was on screen');
      assert.equal(page.hook.following, false, 'and following does not resume by itself');
      // A scroll by the reader afterwards is their own.
      sizes(page.viewport, { scrollTop: 150 }); await scroll(page.viewport);
      assert.equal(page.hook.following, false); assert.equal(page.hook.showLatest, true, 'with the way back to the newest content offered');
    } finally { await page.unmount(); }
  });
  test('a click on a control of the conversation is read as the reader\'s, and a position asked for before the conversation changed is not restored into a different one', async () => {
    const page = await openScroller();
    try {
      sizes(page.viewport, { scrollHeight: 1000, clientHeight: 200, scrollTop: 800 }); await flushFrames();
      assert.equal(page.hook.following, true);
      await clickOn(page.rows()[1].querySelector('button'));
      assert.equal(page.hook.following, false, 'a click on a control holds the reader\'s position where the control is');
      // An anchor that is gone from the conversation is not restored.
      sizes(page.viewport, { scrollTop: 600 }); await scroll(page.viewport);
      await act(async () => { requestReadingIntent(page.rows()[2].querySelector('button')); });
      await page.set([{ key: 'k1', text: 'first' }, { key: 'k2', text: 'second' }]);
      await act(async () => { requestReadingIntent(page.rows()[1].querySelector('button'), true); }); await flushFrames();
      assert.equal(page.viewport.scrollTop, 600, 'nothing is moved for an anchor that is no longer on screen');
      // An element that is not part of the conversation is ignored.
      const outside = document.createElement('button'); document.body.append(outside);
      await act(async () => { requestReadingIntent(outside); });
      assert.equal(page.hook.following, false); outside.remove();
    } finally { await page.unmount(); }
  });

  test('a scrollable part of the conversation keeps an upward scroll for itself, and a drag on the scrollbar is read by its direction', async () => {
    const page = await openScroller();
    try {
      sizes(page.viewport, { scrollHeight: 1000, clientHeight: 200, scrollTop: 800 }); await flushFrames();
      assert.equal(page.hook.following, true);
      // A list inside the conversation that scrolls on its own, already scrolled a little.
      const inner = document.createElement('div'); inner.className = 'inner'; inner.style.overflowY = 'scroll';
      sizes(inner, { scrollHeight: 600, clientHeight: 100, scrollTop: 150 }); page.rows()[0].append(inner);
      await wheel(inner, -60); await act(async () => { await sleep(5); });
      assert.equal(page.hook.following, true, 'scrolling that list up does not take the reader out of the conversation');
      assert.equal(inner.scrollTop, 150, 'the list itself is left to scroll on its own');
      // Once the list is at its top, the same scroll belongs to the conversation again.
      sizes(inner, { scrollTop: 0 }); await wheel(inner, -60); await act(async () => { await sleep(5); });
      assert.equal(page.hook.following, false, 'and scrolling up there leaves the end');
      // A drag on the scrollbar: down, then back up.
      sizes(page.viewport, { scrollTop: 800 }); await scroll(page.viewport); await keyOn(page.viewport, 'End');
      const down = new window.Event('pointerdown', { bubbles: true, cancelable: true });
      Object.defineProperty(down, 'button', { value: 0 }); Object.defineProperty(down, 'clientY', { value: 500 });
      await use(page.viewport, down);
      const move = clientY => use(document, Object.assign(new window.Event('pointermove', { bubbles: true }), { clientY }));
      await move(520); await move(540);
      sizes(page.viewport, { scrollTop: 820 }); await scroll(page.viewport);
      assert.equal(page.hook.following, true, 'a drag downward at the end keeps following it');
      await use(document, new window.Event('pointerup', { bubbles: true }));
      sizes(page.viewport, { scrollTop: 300 }); await scroll(page.viewport);
      assert.equal(page.hook.following, false, 'and once the drag has ended, a scroll away from the end is the reader\'s own');
    } finally { await page.unmount(); }
  });
}
