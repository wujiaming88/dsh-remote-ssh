import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('coverage-client-views-s.test.mjs');

import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// The plugin's entry for the browser (src/client/index.js), loaded as the app loads it: what it gives the right sidebar's
// tabs and what closing them does, what it gives the side chat and the files of a conversation, how it keeps track of the
// Host's workspaces, and what a conversation's page does for the Session it shows. `apply(ctx)` is given a stand-in for
// the app's services, built on what the app's own packages say of them, and every request is carried by the client's own
// `api()` to a stand-in for the Host. The tabs are used as a person uses them: a terminal asked for and each way it can go
// wrong, a tab closed over an unsaved edit, text offered from a conversation, the page following what the Host lists.
// What is not real here is the app itself — its window, its styles and the way it lays a page out — and the Host.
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
  test('the plugin\u2019s entry is loaded as the app loads it: its tabs, the side chat, the workspaces and the conversation\u2019s page', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs DSH_NODE_EXECUTABLE (the DSH\'s Electron) and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 300000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  const requireDeps = createRequire(join(uiDeps, 'package.json'));
  const { JSDOM } = requireDeps('jsdom');
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/' });
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDialogElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'CustomEvent', 'MutationObserver', 'getComputedStyle', 'DOMParser']) {
    if (dom.window[key] !== undefined) Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // The dialogs open as the browser's modal dialogs, which this DOM has none of: the call is made to do nothing.
  dom.window.HTMLDialogElement.prototype.showModal = dom.window.HTMLDialogElement.prototype.close = function () {};
  // This DOM lays nothing out: the tree's one call to bring the open file's row into view is recorded, in its place.
  const scrolledIntoView = [];
  dom.window.Element.prototype.scrollIntoView = function (options) { scrolledIntoView.push([this, options]); };
  // Focus and the page's attention, as a browser keeps them.
  dom.window.HTMLElement.prototype.focus = function () { if (this.disabled) return; Object.defineProperty(this, 'isConnected', { configurable: true, get: () => true }); dom.window.document._focused = this; };
  dom.window.document.hasFocus = () => true;
  // Whether the page is showing, as a browser tells it; a test changes it as a person switching tabs or windows would.
  let visibility = 'visible';
  Object.defineProperty(dom.window.document, 'visibilityState', { get: () => visibility, configurable: true });
  // How far an element is scrolled and how big it is: a test sets them on an element; everything else reads 0.
  const layout = new WeakMap();
  for (const name of ['scrollTop', 'scrollHeight', 'clientHeight', 'clientWidth', 'clientLeft']) Object.defineProperty(dom.window.HTMLElement.prototype, name, { configurable: true,
    get() { return layout.get(this)?.[name] ?? 0; }, set(value) { const entry = layout.get(this) || {}; entry[name] = value; layout.set(this, entry); } });
  const sizeOf = (element, values) => { layout.set(element, { ...(layout.get(element) || {}), ...values }); };
  dom.window.HTMLElement.prototype.getBoundingClientRect = function () { return { top: 0, bottom: 0, left: 0, right: 100, width: 100, height: 0, x: 0, y: 0 }; };
  // Frames of the page's animation: a frame asked for is run when the test flushes them.
  const frames = [];
  globalThis.requestAnimationFrame = callback => { frames.push(callback); return frames.length; };
  globalThis.cancelAnimationFrame = callback => { const index = frames.indexOf(callback); if (index >= 0) frames.splice(index, 1); };
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  const flushFrames = async () => { await act(async () => { for (const callback of frames.splice(0)) callback(); }); };

  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { flushSync } = await import('react-dom');
  // One `act` for everything this file does — the pages' own events, and the app's doings the stand-in relays. (Two would each keep
  // their own count of nested scopes while sharing React's queue of work, and the one nested inside the other would close it early.)
  const { act } = await import('react');
  const { NAMESPACE } = await import('../src/client/shared.js');
  const { apply } = await import('../src/client/index.js');
  const { messages: settingsMessages } = await import('../src/client/settings.js');
  // The app's context-menu service, stood in by tests/helpers/context-menu.mjs: the page of the files gets from it the bindings a row spreads to have the menu.
  const { createMenuService } = await import('./helpers/context-menu.mjs');
  const { messages: fileMessages } = await import('../src/client/files.js');
  const { messages: searchMessages } = await import('../src/client/files-search.js');
  const { messages: gitMessages } = await import('../src/client/files-git.js');
  const { messages: statusMessages } = await import('../src/client/session-status.js');
  const { sideChatMessages } = await import('../src/client/side-chat.js');
  const { messages: sessionActionMessages } = await import('../src/client/session-actions.js');
  const { messages: setupMessages } = await import('../src/client/session-setup.js');
  // The other tables of the plugin's words, which its pages draw with: what a page says is expected from the shipped tables.
  const moreTables = await Promise.all(['session-copy.js', 'status.js', 'connection-status.js', 'usage.js', 'workspaces.js', 'transcript.js', 'forwards.js']
    .map(name => import('../src/client/' + name).then(module => module.messages || {})));
  const { default: baseMessages } = await import('../src/client/zh.js');
  const { default: baseMessagesEn } = await import('../src/client/en.js');
  // What each table of the plugin's words is called in the app's locale, and a word of each, in Chinese and in English.
  const words = [[settingsMessages, 'rssh.settings.title'], [fileMessages, 'files.terminalFailed'], [searchMessages, 'search.title'], [gitMessages, 'git.title'], [statusMessages, 'sessionStatus.running'], [sideChatMessages, 'side.title']];
  const zh = { ...baseMessages, ...settingsMessages.zh, ...sessionActionMessages.zh, ...setupMessages.zh, ...fileMessages.zh, ...searchMessages.zh, ...gitMessages.zh, ...statusMessages.zh, ...sideChatMessages.zh, ...Object.assign({}, ...moreTables.map(table => table.zh)) };
  const en = { ...baseMessagesEn, ...settingsMessages.en, ...sessionActionMessages.en, ...setupMessages.en, ...fileMessages.en, ...searchMessages.en, ...gitMessages.en, ...statusMessages.en, ...sideChatMessages.en, ...Object.assign({}, ...moreTables.map(table => table.en)) };
  const word = (language, key, params = {}) => String((language === 'en' ? en : zh)[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
  const t = (key, params) => word('zh', key, params);

  // ---- The Host ----
  // Every request the page makes is kept, and answered from `answers` (its method → an answer, a function that gives one,
  // or a function that gives a stream). A stream is a channel the test writes events to, as the Host writes them to a subscription.
  const requests = [];
  let answers = {};
  const STREAMS = new Set(['acpAttach', 'acpPrompt', 'sessionActivityEvents', 'sessionActionEvents']);
  const channels = [];
  function channel() {
    const encoder = new TextEncoder(); let open = true, controller;
    const body = new ReadableStream({ start(value) { controller = value; } });
    const stream = { body,
      send(event) { if (open) controller.enqueue(encoder.encode(JSON.stringify(event) + '\n')); return stream; },
      end() { if (open) { open = false; try { controller.close(); } catch {} } },
      abort() { if (open) { open = false; try { controller.error(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })); } catch {} } } };
    channels.push(stream); return stream;
  }
  globalThis.fetch = async (url, init = {}) => {
    const method = String(url).split('/').pop(), args = init.body ? JSON.parse(init.body) : {};
    requests.push({ method, args, signal: init.signal });
    const set = answers[method];
    const value = set === undefined && STREAMS.has(method) ? channel() : typeof set === 'function' ? await set(args, init.signal) : set;
    if (value instanceof Error) throw value;
    if (value && value.body instanceof ReadableStream) {
      requests.at(-1).channel = value;
      init.signal?.addEventListener('abort', () => value.abort(), { once: true });
      return { ok: true, status: 200, headers: { get: name => /content-type/i.test(name) ? 'application/x-ndjson; charset=utf-8' : null }, body: value.body };
    }
    const { status = 200 } = value && typeof value === 'object' && 'response' in value ? value.response : {};
    return { ok: status >= 200 && status < 300, status, headers: { get: () => 'application/json' }, json: async () => value && typeof value === 'object' && 'response' in value ? value.answer : value };
  };
  const answer = (method, value) => { answers[method] = value; };
  const asked = method => requests.filter(request => request.method === method).map(request => request.args);
  // A refusal, as the Host sends one: the code and the message under `error`.
  const failed = (code, message, more = {}) => ({ ok: false, error: { code, message, ...more } });
  const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
  beforeEach(() => { requests.length = 0; answers = {}; channels.length = 0; document.head.innerHTML = ''; document.body.innerHTML = ''; });

  // ---- Using the page ----
  const mounted = [], apps = [];
  // Nothing a test drew or loaded outlives it — a page still up or a plugin still loaded when an assertion ended the test
  // first is taken down afterwards, with whatever it made.
  afterEach(async () => { for (const page of mounted.splice(0).reverse()) await page.unmount().catch(() => {}); for (const app of apps.splice(0).reverse()) app.unload(); });
  // Draws a part, and — when asked (`ms`) — lets its own work run in the same scope: requests answered, a subscription opened.
  async function mount(element, props, ms = 0) {
    const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
    const draw = (component, nextProps) => React.isValidElement(component) ? component : React.createElement(component, nextProps);
    await act(async () => { drawNow(() => root.render(draw(element, props))); if (ms) await sleep(ms); });
    const page = { container, root,
      rerender: async (next, nextProps, ms = 0) => { await act(async () => { drawNow(() => root.render(draw(next, nextProps))); if (ms) await sleep(ms); }); },
      unmount: async () => { const at = mounted.indexOf(page); if (at >= 0) mounted.splice(at, 1); await act(async () => { root.unmount(); }); container.remove(); } };
    mounted.push(page); return page;
  }
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  // A page is drawn at once, within its scope, so that what follows its drawing — its effects, the cleanups of what it replaces,
  // and what those lead to — happens while the scope is open. (Left to the end of the scope, React 18 reports the work it then
  // drains itself as if it were done outside a scope.)
  const drawNow = draw => { flushSync(draw); };
  // Long enough for a request to be answered and the page to draw what came back.
  const settle = async (ms = 20) => { await act(async () => { await sleep(ms); }); };
  async function use(element, event) { await act(async () => { element.dispatchEvent(event); }); }
  const clickOn = element => use(element, new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  async function typeInto(field, value, proto = window.HTMLTextAreaElement) {
    await act(async () => { Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(field, value); field.dispatchEvent(new window.Event('input', { bubbles: true })); });
  }
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const text = (selector, root) => $(selector, root)?.textContent ?? '';

  // ---- The app ----
  // What the app does outside any page's own drawing — a source changing, what is registered for a seat changing — is
  // drawn by React as the app's event loop gets to it; here it is done within React's scope for tests, as a page's own events are.
  const tells = fn => { React.act(() => { fn(); }); };
  // A source the app lets a plugin read: its present value, and a way to be told when it changes.
  const observable = initial => { let value = initial; const listeners = new Set(); return { getSnapshot: () => value,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    set(next) { value = typeof next === 'function' ? next(value) : next; tells(() => { for (const listener of [...listeners]) listener(); }); } }; };
  // The Hook the app makes of a source for a plugin: `use<Name>(selector)`, which reads the source and follows it.
  const hookOf = source => selector => { const snapshot = React.useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot); return selector(snapshot); };

  // The seats of the app this plugin asks for, declared before plugins are loaded, as the app declares them.
  const SEATS = ['main.conversation', 'sidebar.right.pane.tab', 'settings.section', 'shell.overlay', 'sidebar.session.row.leading', 'sidebar.session.row.trailing',
    'conversation.hero.workspace.directoryFlow', 'sidebar.workspaces.directoryFlow', 'workspace.picker.directoryFlow'];
  function createApp({ webTerminals } = {}) {
    const effects = [], services = new Map(), tabTypes = new Map(), closeHandlers = new Map(), menus = new Map(), tables = new Map(), configForms = new Map();
    const calls = { refresh: 0, create: [], openSession: [], beginNavigation: 0, openTab: [], openTabIn: [], toggleExpanded: 0, notify: [] };
    // What the plugin's scope collects: each effect's cleanup, run once — when the plugin disposes it, or when the scope is disposed.
    const collect = cleanup => { const record = { cleanup: typeof cleanup === 'function' ? cleanup : () => {}, disposed: false }; effects.push(record);
      return () => { const at = effects.indexOf(record); if (at < 0) return; effects.splice(at, 1); record.disposed = true; record.cleanup(); }; };
    // -- slots. A plugin asks for a seat (`inject`) and is called back when the seat is declared; what it registers for
    // the seat is handed to the app until the registration is disposed, the seat goes away, or the plugin unloads.
    const slots = { declared: new Set(), injections: [], registrations: [], listeners: new Set(), version: 0 };
    const changed = () => { slots.version++; tells(() => { for (const listener of [...slots.listeners]) listener(); }); };
    const run = injection => { if (injection.active) return; const dispose = injection.factory(); injection.active = { dispose: typeof dispose === 'function' ? dispose : () => {} }; };
    slots.inject = (name, factory) => { const injection = { name, factory, active: null }; slots.injections.push(injection); if (slots.declared.has(name)) run(injection);
      return collect(() => { const at = slots.injections.indexOf(injection); if (at >= 0) slots.injections.splice(at, 1); const active = injection.active; injection.active = null; active?.dispose(); }); };
    slots.register = (options, component) => { const registration = { slot: options.name, options, component, face: undefined }; slots.registrations.push(registration); changed();
      return () => { const at = slots.registrations.indexOf(registration); if (at < 0) return; slots.registrations.splice(at, 1); changed(); }; };
    const language = observable('zh');
    const menuService = createMenuService();
    const app = { calls, slots, tabTypes, closeHandlers, menus, menuService, tables, services, configForms, crashed: [], expanded: false,
      // A word of the plugin, in the language the app is showing.
      t: (key, params = {}) => word(language.getSnapshot(), key, params),
      showLanguage: value => language.set(value),
      declare(name) { slots.declared.add(name); for (const injection of slots.injections) if (injection.name === name) run(injection); },
      // A seat going away and being declared again, as the app does when the surface holding it is rebuilt.
      collapse(name) { slots.declared.delete(name); for (const injection of slots.injections) if (injection.name === name) { const active = injection.active; injection.active = null; active?.dispose(); } },
      entries: name => slots.registrations.filter(registration => registration.slot === name),
      injectors: name => slots.injections.filter(injection => injection.name === name),
      // Unloading the plugin: the app disposes its scope, and every effect it registered is taken back, the last first.
      unload() { for (const record of effects.splice(0).reverse()) { record.disposed = true; record.cleanup(); } },
      effects: () => effects.length,
    };
    const rows = observable({ byId: { s1: row('s1') } }), current = observable({ key: 's1' }), workspaces = observable({ items: [{ workspaceId: 'ws-2', defaultEnvironmentId:'env-2', path: '/mirror/w2', sessionIds:['fresh2'] }, { workspaceId:'ws-3', defaultEnvironmentId:'env-3', path:'/mirror/w2',sessionIds:['fresh3'] }] }), panelInfo = observable({ activePanelId: null });
    Object.assign(app, { rows, current, workspaces, panelInfo });
    // What the Host computed about a Session, as the app holds it: one source per fact.
    const projections = new Map();
    app.projection = (sessionId, key, value) => { const facts = projections.get(sessionId) || new Map(); projections.set(sessionId, facts);
      if (!facts.has(key)) facts.set(key, observable(value)); else facts.get(key).set(value); return facts.get(key); };
    app.ctx = {
      slots,
      get: name => services.get(name),
      effect(fn) { return collect(fn()); },
      locale: { register: (namespace, dictionary) => { tables.set(namespace, dictionary); return () => tables.delete(namespace); },
        bind: namespace => (key, params = {}) => word(language.getSnapshot(), key, params),
        subscribe: listener => language.subscribe(listener), getSnapshot: () => language.getSnapshot() },
      uiSession: { adapter: { current } },
      sessions: { list: rows, binding: id => projections.has(id) ? { session: { projections: { faceOf: key => projections.get(id).get(key) } } } : undefined,
        create: options => { calls.create.push(options); return Promise.resolve({}); }, refresh: () => { calls.refresh++; return Promise.resolve(); } },
      workspaces: { list: workspaces },
      layout: { panelInfo, beginNavigation: () => { calls.beginNavigation++; } },
      sidebarRight: { openTab: (kind, options) => { calls.openTab.push([kind, options]); }, openTabIn: (sessionId, kind) => { calls.openTabIn.push([sessionId, kind]); },
        isExpanded: () => app.expanded, toggleExpanded: () => { app.expanded = !app.expanded; calls.toggleExpanded++; return app.expanded; },
        registerCloseHandler: (kind, handler) => { closeHandlers.set(kind, handler); return () => closeHandlers.delete(kind); } },
      sidebarRightTabs: { register: definition => { tabTypes.set(definition.kind, definition); return () => tabTypes.delete(definition.kind); } },
      contextMenus: { register: definition => { menus.set(definition.id, definition); return () => menus.delete(definition.id); }, notify: (...args) => { calls.notify.push(args); } },
      uiWorkspace: { openSession: id => { calls.openSession.push(id); } },
      configForms: { get: name => { if (!configForms.has(name)) configForms.set(name, observable({ value: {} })); return configForms.get(name); } },
    };
    if (webTerminals) services.set('webTerminals', webTerminals);
    apps.push(app); return app;
  }
  // Loads the plugin as the app does, into an app whose seats are declared.
  function boot(options) { const app = createApp(options); apply(app.ctx); for (const name of SEATS) app.declare(name); return app; }
  // What a row of the session list says of a Session.
  function row(sessionId, extra = {}) { return { sessionId, displayTitle: 'Fix ' + sessionId, cwd: '/mirror/w1/' + sessionId, blank: false, archived: false, ...extra }; }
  function sessions(...rows) { return { byId: Object.fromEntries(rows.map(value => [value.sessionId, value])) }; }

  // ---- The app's renderer for a seat ----
  // What the app gives everything a plugin registers: the plugin's words, and the sources it declares for every plugin.
  const standard = app => ({ useSessions: hookOf(app.rows), usePanelInfo: hookOf(app.panelInfo), inputActions: { insertQuote() {} }, useContextMenu: app.menuService.useContextMenu,
    // The app's own control a page asks for by name (a menu's button): stood in by a button that says what it is for.
    renderFactorySlot: (name, props) => React.createElement('button', { type: 'button', 'data-factory-slot': name, 'data-target': JSON.stringify(props.target) }, props.label) });
  // The properties of one registered entry: what it asked for (`inject`, read once per registration as the app reads it),
  // a Hook for each source it named under `hooks`, and what the seat itself passes — which wins.
  function propsFor(app, registration, owner) {
    registration.face ??= registration.options.inject();
    const { hooks, ...face } = registration.face;
    const props = { ...standard(app), ...face, t: app.t, ...owner };
    for (const [name, source] of Object.entries(hooks || {})) props['use' + name[0].toUpperCase() + name.slice(1)] = hookOf(source);
    return props;
  }
  // The boundary the app draws around each entry: one that throws while drawn is dropped and reported, and the app draws its own in its place.
  class AppBoundary extends React.Component {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    componentDidCatch(error) { this.props.onCrash(error); }
    render() { return this.state.failed ? React.createElement('div', { 'data-slot-error': this.props.name }) : this.props.children; }
  }
  // A seat of the app, drawn with what is registered for it and what the seat passes; where several are registered for one seat,
  // the one the seat is showing (`pick`) is drawn.
  function Outlet({ app, name, owner = {}, pick }) {
    React.useSyncExternalStore(listener => { app.slots.listeners.add(listener); return () => app.slots.listeners.delete(listener); }, () => app.slots.version, () => app.slots.version);
    const entry = app.entries(name).find(pick || (() => true));
    return entry ? React.createElement(AppBoundary, { name, onCrash: error => app.crashed.push(error) }, React.createElement(entry.component, propsFor(app, entry, owner))) : null;
  }
  // What is drawn for a seat: the plugin's page, or — a marker — an entry that failed, or nothing when the app draws its own.
  const drawn = (page, name) => { const marker = $(`[data-slot-error="${name}"]`, page.container); return marker ? 'failed' : page.container.firstElementChild ? 'plugin' : 'app'; };

  // ---- The Host's answers for a conversation ----
  // What the Host says of the Agent's Session: its id, whether it is busy, and everything it has reported.
  const agent = sessionId => ({ id: 'acp-' + sessionId, sessionId: 'native-' + sessionId, agent: 'claude', status: 'ready', busy: false, transportState: 'connected',
    cursor: { generation: 'g1', seq: 0 }, pendingPermissions: [], pendingElicitations: [], queuedMessages: [], config: {}, capabilities: {}, commands: [] });
  // What the Host answers when asked what kind of conversation a Session is: a remote one in a workspace, with its Agent or without one yet.
  const remote = (sessionId, extra = {}) => ({ ok: true, sessionId, remote: true, workspace: { id: 'w1', remotePath: '/work/app', shellWorkspaceId: 'ws-1' }, backend: { type: 'claude', permission: 'acceptEdits' }, binding: null, canonicalRemotePath: '/work/app', ...extra });
  const bound = sessionId => remote(sessionId, { binding: { ...agent(sessionId), transportState: 'detached', cursor: { generation: 'g1', seq: 0 } } });
  const native = sessionId => ({ ok: true, sessionId, remote: false, backend: { type: 'dsh' } });
  const selection = sessionId => remote(sessionId, { selectionRequired: true, backend: null });
  // The Host for the plugin: what it says of each conversation, and what a conversation's page asks it for.
  function host(backends, { workspaces = [{ id: 'w1', mirrorPath: '/mirror/w1', remotePath: '/work/app' }] } = {}) {
    answer('sessionBackend', args => backends[args.sessionId] || failed('session_not_found', 'The session is not there'));
    answer('listWorkspaces', { ok: true, workspaces });
    answer('acpResume', args => ({ ok: true, session: agent(args.dshSessionId) }));
    answer('acpStart', args => ({ ok: true, session: agent(args.dshSessionId) }));
    answer('acpEvents', args => { const snapshot = agent(String(args.id).replace('acp-', '')); return { ok: true, events: [], cursor: snapshot.cursor, oldestSeq: 0, hasEarlier: false, session: snapshot }; });
  }
  // A conversation's page for the Session the app passes the seat, as the app draws the seat; `show` is the app moving the page to another Session.
  // Waits, within React's scope, until the conversation is itself — the Host asked, answered, and its subscription to the Host
  // open: the moment after the page has loaded, when a person can write. (The conversation begins connecting as its page is drawn.)
  const LOADED_MS = 20;
  async function loaded(sessionId) {
    const attached = () => asked('acpAttach').some(args => args.id === 'acp-' + sessionId);
    // A conversation that has no Agent yet has nothing to wait for; nor has one the page says it cannot read.
    await act(async () => { for (let waited = 0; waited < 300 && !attached(); waited += 5) await sleep(5); });
  }
  async function openConversation(app, sessionId = 's1') {
    app.current.set({ key: sessionId });
    const page = await mount(Outlet, { app, name: 'main.conversation', owner: { sessionId } }, LOADED_MS);
    await loaded(sessionId);
    return { ...page,
      // The app moves the page to another conversation; one of the app's own (`loaded: false`) has no subscription to wait for.
      show: async (id, { connected = true } = {}) => { await page.rerender(Outlet, { app, name: 'main.conversation', owner: { sessionId: id } }, LOADED_MS); if (connected) await loaded(id); },
      state: () => drawn(page, 'main.conversation'),
      main: () => $('main.rssh-conversation', page.container),
      title: () => text('.rssh-conversation-title', page.container),
      status: () => $('.rssh-status', page.container),
      chat: () => $('.ra-acp', page.container),
      headerButtons: () => $$('header button', page.container) };
  }
  // The page's requests for a conversation, by what they were about.
  const askedFor = (method, key, value) => asked(method).filter(args => args[key] === value);

  // ---- DSH's terminal service, when the app has one ----
  function terminals({ shells = [{ path: '/bin/bash' }, { path: '/bin/zsh' }], selectedShell = '/bin/bash', inventory = [], away = false } = {}) {
    const calls = { launch: [], select: [], watch: [], read: 0 }; let watcher = null;
    return { calls, watcher: () => watcher,
      launchShells: async sessionId => { calls.launch.push(sessionId); if (away) throw new Error('the terminal service is away'); return { shells, selectedShell }; },
      selectShell: path => { calls.select.push(path); },
      watch: (sessionId, listener) => { calls.watch.push(sessionId); watcher = listener; return () => { if (watcher === listener) watcher = null; }; },
      inventory: () => ({ read: async () => { calls.read++; return inventory; } }) };
  }

  // ---- The right sidebar's tabs ----
  const FILES = '@wujiaming88/dsh-remote-ssh/files', SIDE_CHAT = '@wujiaming88/dsh-remote-ssh/side-chat';
  const entry = (name, type, size) => ({ name, type, ...(size === undefined ? {} : { size }) });
  const listing = entries => ({ ok: true, remotePath: '/work/app', entries });
  const readFile = content => ({ ok: true, remotePath: '/work/app', path: 'a.txt', content, version: 'sha256:1', size: content.length });
  // What an entry registered for a seat is given (`inject`, read once per registration, as the app reads it).
  const faceOf = registration => registration.face ?? (registration.face = registration.options.inject());
  // The files tab of the conversation, as the right sidebar draws the tab of a Session: told which Session, which tab and what the tab was opened with.
  async function openFilesTab(app, { sessionId = 's1', tab = { id: 'tab-1', navigation: { revision: 1, params: {} } } } = {}) {
    const page = await mount(Outlet, { app, name: 'sidebar.right.pane.tab', owner: { sessionId, useTabInfo: () => ({ tab }) }, pick: candidate => candidate.options.key === FILES }, 20);
    return { ...page, tab, row: name => $$('.rssh-files-row', page.container).find(row => row.title === name),
      control: label => $$('button', page.container).find(button => button.getAttribute('aria-label') === label || button.textContent.trim() === label),
      notice: () => text('.rssh-files-notice span', page.container), alert: () => text('.rssh-files-feedback > span', page.container),
      editor: () => $('textarea.rssh-file-editor', page.container) };
  }
  // Closing a tab as the app does: the plugin's close handler for that kind of tab is asked first, and a refusal keeps the tab.
  const closeTab = (app, kind, sessionId, tab) => { let closed; tells(() => { closed = app.closeHandlers.get(kind)(sessionId, tab); }); return closed; };

  test('the files tab is given no way to open a terminal, and its page offers none; the terminal of a conversation is opened from the conversation\u2019s own view, and each way opening one can go wrong is said in its own words, with the reason DSH or the plugin gave', async () => {
    host({ s1: bound('s1') });
    // The files page asks the app for what it needs itself; the one thing handed to it is the plugin's own notice of a conversation's turns
    // (looked at in its own test below). It has no button for a terminal.
    const without = boot();
    const filesTab = app => app.entries('sidebar.right.pane.tab').find(candidate => candidate.options.key === FILES);
    const bare = await openFilesTab(without);
    try {
      answer('sessionFiles', listing([entry('a.txt', 'file', 8)])); await settle();
      assert.deepEqual(Object.keys(faceOf(filesTab(without))), ['hooks'], 'only the notice of the conversation\u2019s turns is handed to the files page');
      assert.deepEqual(Object.keys(faceOf(filesTab(without)).hooks), ['remoteSessionStatuses']);
      assert.equal($('.rssh-ws-terminal', bare.container), null); assert.equal(bare.control(zh['files.openTerminal']), undefined, 'and no button for a terminal is on it');
    } finally { await bare.unmount(); }
    // The terminal of a conversation is opened by its own view, where DSH has a terminal panel. What the Host says of the terminal, and what DSH's terminal service does, stand in for both.
    const service = terminals();
    const app = boot({ webTerminals: service });
    // The conversation's view is what the app gives this way of opening a terminal to.
    const conversation = await openConversation(app);
    const openTerminal = faceOf(app.entries('main.conversation')[0]).openTerminal; assert.equal(typeof openTerminal, 'function');
    await conversation.unmount();
    const report = []; const said = () => report.at(-1);
    const tryOpening = () => openTerminal('s1', message => report.push(message));
    // The plugin's own backend gave no terminal status: named, with its reason.
    answer('remoteTerminal', failed('ssh_failed', 'offline'));
    await tryOpening();
    assert.equal(said(), zh['files.terminalBackendFailed'] + '（offline）');
    // The remote shell is not registered with DSH's terminal service: DSH gave no reason, and none is made up.
    answer('remoteTerminal', { ok: true, installed: false });
    await tryOpening();
    assert.equal(said(), zh['files.terminalNotRegistered']);
    // DSH's terminal service cannot say which shells it offers.
    answer('remoteTerminal', { ok: true, installed: true, launcher: '/bin/zsh' });
    app.services.set('webTerminals', terminals({ away: true }));
    await tryOpening();
    assert.equal(said(), zh['files.terminalServiceFailed'] + '（the terminal service is away）', 'in the service\u2019s own words');
    // The launcher the shell registered with is not one the service offers for this conversation.
    app.services.set('webTerminals', terminals({ shells: [{ path: '/bin/bash' }], selectedShell: '/bin/bash' }));
    await tryOpening();
    assert.equal(said(), zh['files.terminalNotOffered']);
    // DSH has nowhere to open the terminal tab.
    app.services.set('webTerminals', service);
    const openTabIn = app.ctx.sidebarRight.openTabIn;
    app.ctx.sidebarRight.openTabIn = () => Promise.reject(new Error('no pane for a terminal'));
    await tryOpening();
    assert.equal(said(), zh['files.terminalTabFailed'] + '（no pane for a terminal）');
    assert.equal(report.length, 5, 'each attempt is answered, once');
    assert.deepEqual(service.calls.select, ['/bin/zsh', '/bin/bash'], 'the launcher was chosen for the new terminal, and the shell remembered before was put back');
    // Opened: the terminal tab is asked of the right sidebar for this conversation alone, and the service's word that the terminal started ends the wait.
    app.ctx.sidebarRight.openTabIn = openTabIn;
    let outcome = 'not answered';
    const opening = openTerminal('s1', message => { outcome = message; });
    await settle();
    assert.deepEqual(app.calls.openTabIn.at(-1), ['s1', 'terminal'], 'the tab is asked for this conversation, not for whichever is on screen');
    assert.equal(typeof service.watcher(), 'function', 'the service is watched for the terminal starting');
    service.watcher()([{ id: 't1', shell: { path: '/bin/zsh' } }]);
    await opening;
    assert.equal(outcome, 'not answered', 'it opened: nothing is reported'); assert.equal(report.length, 5);
    assert.equal(service.watcher(), null, 'and the service is not watched any longer');
    assert.deepEqual(service.calls.select.slice(-2), ['/bin/zsh', '/bin/bash']);
  });

  test('the files tab gives the app a refresh command and takes it back when its page goes: it reads again what the page shows — the folder, the open file, the search, or the Git status', async () => {
    host({});
    const app = boot();
    // What the app does with a command a tab gives it: keeps the last ones, and is told when they are taken back.
    const given = [], takenBack = [];
    const tab = { id: 'tab-1', navigation: { revision: 1, params: {} }, actions: { bindCommands: commands => { given.push(commands); return () => takenBack.push(commands); } } };
    const page = await openFilesTab(app, { tab });
    const refresh = () => act(async () => { given.at(-1).refresh(); await settle(); });
    try {
      answer('sessionFiles', listing([entry('a.txt', 'file', 8)])); await settle();
      assert.deepEqual([given.length, typeof given[0].refresh, takenBack.length], [1, 'function', 0], 'one refresh command is the app\u2019s while the page is shown');
      await refresh();
      assert.deepEqual(asked('sessionFiles'), [{ sessionId: 's1', action: 'list', path: '.' }, { sessionId: 's1', action: 'list', path: '.' }], 'the folder is listed again');
      // While that read is under way the command waits, as the page's own refresh button does: nothing is asked twice.
      const slow = deferred(); answer('sessionFiles', () => slow.promise);
      await refresh();
      const underWay = asked('sessionFiles').length;
      await refresh();
      assert.equal(asked('sessionFiles').length, underWay, 'a refresh while a read is under way asks nothing more');
      slow.resolve(listing([entry('a.txt', 'file', 8)])); await settle();
      // A file open in the page is read again.
      answer('sessionFiles', args => args.action === 'read' ? readFile('content') : listing([entry('a.txt', 'file', 8)]));
      await clickOn(page.row('a.txt')); await settle();
      const reads = asked('sessionFiles').filter(args => args.action === 'read').length;
      await refresh();
      assert.equal(asked('sessionFiles').filter(args => args.action === 'read').length, reads + 1, 'the file open in the page is read again');
      // The search: for the search as it stands.
      answer('workspaceSearch', { ok: true, results: [] });
      await clickOn(page.control(zh['files.view.search'])); await settle();
      const field = $('input[aria-label="' + zh['search.title'] + '"]', page.container);
      await typeInto(field, 'needle', window.HTMLInputElement);
      await use(field, new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await settle();
      assert.deepEqual(asked('workspaceSearch'), [{ sessionId: 's1', query: 'needle', kind: 'content', caseSensitive: false }]);
      await refresh();
      assert.equal(asked('workspaceSearch').length, 2, 'the search is asked for again, for the same words');
      // The Git changes: their status is read again.
      answer('gitStatus', { ok: true, unstaged: [], staged: [], branch: 'main' });
      await clickOn(page.control(zh['files.view.git'])); await settle();
      assert.deepEqual(asked('gitStatus'), [{ sessionId: 's1' }]);
      await refresh();
      assert.equal(asked('gitStatus').length, 2, 'the status is read again');
    } finally { await page.unmount(); }
    assert.deepEqual([given.length, takenBack.length], [1, 1], 'the command is taken back when the page goes');
  });

  test('when a turn of the conversation ends the files page reads Git\u2019s report again — by the plugin\u2019s own notice of the turn, which the app hands the page as it hands the conversation\u2019s — once for each turn, only while a report is drawn, and never for a turn that ended before the conversation was seen', async () => {
    host({ s1: bound('s1') }); const app = boot();
    const filesTab = app.entries('sidebar.right.pane.tab').find(candidate => candidate.options.key === FILES);
    const notice = faceOf(filesTab).hooks.remoteSessionStatuses;
    // The Host's feed of the statuses, the latest one opened: each time the plugin loads, its store opens its own.
    const feed = () => requests.filter(request => request.method === 'sessionActivityEvents').at(-1).channel;
    // What the Host says of a conversation: its status, and — once a turn has ended — which turn.
    const hostSays = (status, completionId) => act(async () => { feed().send({ type: 'upsert', session: { sessionId: 's1', status, ...(completionId ? { completionId } : {}) } }); await sleep(20); });
    const page = await openFilesTab(app);
    const tab = label => $$('[role="tab"]', page.container).find(button => button.textContent.trim() === label);
    try {
      await settle(60);
      assert.equal(faceOf(app.entries('main.conversation')[0]).hooks.remoteSessionStatuses, notice, 'the notice the conversation\u2019s own page is given is the one the files page is given');
      await hostSays('running');
      assert.equal(asked('gitStatus').length, 0, 'nothing of Git is read while no report is drawn');
      await hostSays('completed', 'a'.repeat(64));
      assert.equal(asked('gitStatus').length, 0, 'and a turn that ends then begins nothing');
      // The changes of the workspace: the report is read when the person comes to it.
      answer('gitStatus', { ok: true, unstaged: [], staged: [] });
      await clickOn(tab(zh['files.view.git'])); await settle();
      assert.deepEqual(asked('gitStatus'), [{ sessionId: 's1' }]);
      // A turn ends while the changes are shown: read again, once.
      await hostSays('running');
      assert.equal(asked('gitStatus').length, 1, 'a turn that begins is no reason to read');
      await hostSays('completed', 'b'.repeat(64));
      assert.deepEqual(asked('gitStatus'), [{ sessionId: 's1' }, { sessionId: 's1' }], 'the turn that has ended is read for');
      await hostSays('completed', 'b'.repeat(64));
      assert.equal(asked('gitStatus').length, 2, 'and once for that turn');
      // Not while the search is shown.
      await clickOn(tab(zh['files.view.search'])); await settle();
      await hostSays('running'); await hostSays('completed', 'c'.repeat(64));
      assert.equal(asked('gitStatus').length, 2, 'the search is not interrupted');
      // Beside the files, whose rows draw Git\u2019s marks: read again when a turn ends.
      await clickOn(tab(zh['files.view.files'])); await settle();
      await hostSays('running'); await hostSays('completed', 'd'.repeat(64));
      assert.equal(asked('gitStatus').length, 3);
      // Another conversation completing is not this one\u2019s turn.
      await act(async () => { feed().send({ type: 'upsert', session: { sessionId: 'other', status: 'completed', completionId: 'e'.repeat(64) } }); await sleep(20); });
      assert.equal(asked('gitStatus').length, 3, 'only the conversation on the page is read for');
    } finally { await page.unmount(); }
    // A conversation first seen with a turn that has already ended: that is no turn that has just ended.
    const later = boot();
    const seen = faceOf(later.entries('sidebar.right.pane.tab').find(candidate => candidate.options.key === FILES)).hooks.remoteSessionStatuses;
    await act(async () => { feed().send({ type: 'upsert', session: { sessionId: 's1', status: 'completed', completionId: 'f'.repeat(64) } }); await sleep(20); });
    assert.equal(seen.getSnapshot().byId.s1.completionId, 'f'.repeat(64));
    const second = await openFilesTab(later);
    try {
      answer('gitStatus', { ok: true, unstaged: [], staged: [] });
      await clickOn($$('[role="tab"]', second.container).find(button => button.textContent.trim() === zh['files.view.git'])); await settle();
      assert.equal(asked('gitStatus').length, 4, 'read once, for coming to the view');
    } finally { await second.unmount(); }
  });
  test('before one of its tabs closes the app asks the plugin: a files tab with an unsaved edit, or with a write under way, stays open and its page says why; closing a side chat ends that side chat on the Host, once for each close', async () => {
    host({}); const app = boot();
    // The files of a conversation, with a file open in the tab.
    const writing = deferred();
    answer('sessionFiles', args => args.action === 'write' ? writing.promise : args.action === 'read' ? readFile('original') : listing([entry('a.txt', 'file', 8)]));
    const page = await openFilesTab(app);
    try {
      await settle(); await clickOn(page.row('a.txt')); await settle();
      assert.equal(closeTab(app, 'remote-files', 's1', page.tab), undefined, 'nothing unsaved: the tab may close');
      // An edit the person has not saved.
      await typeInto(page.editor(), 'edited');
      assert.throws(() => closeTab(app, 'remote-files', 's1', page.tab), /Save or discard changes before closing this file tab/, 'the tab stays open');
      await settle();
      assert.equal(page.alert(), zh['acp.unsavedFile'], 'and the page says why');
      assert.equal(closeTab(app, 'remote-files', 's1', { id: 'tab-2' }), undefined, 'another tab of these files is not the one with the edit');
      assert.equal(closeTab(app, 'remote-files', 's2', page.tab), undefined, 'nor is the same tab of another conversation');
      // The edit is being saved.
      await clickOn(page.control(zh['acp.saveFile'])); await settle();
      assert.throws(() => closeTab(app, 'remote-files', 's1', page.tab), /Save or discard/, 'a write under way keeps the tab too'); await settle();
      writing.resolve({ ok: true, version: 'sha256:2', size: 6 }); await settle();
      assert.equal(closeTab(app, 'remote-files', 's1', page.tab), undefined, 'saved: the tab may close');
      assert.equal(page.alert(), '', 'and nothing is said against closing it any more');
    } finally { await page.unmount(); }
    // A files tab that is not open closes without a word.
    assert.equal(closeTab(app, 'remote-files', 's9', { id: 'tab-9' }), undefined);
    // A side chat ends when its tab is closed: the Host is told which one.
    closeTab(app, 'remote-side-chat', 's1', { id: 'side-1' }); await settle();
    assert.deepEqual(asked('sideChatEnd'), [{ dshSessionId: 's1' }]);
    // A refusal from the Host, or a Host that cannot be reached, is not an error left loose in the app, and does not stop the next close from asking.
    answer('sideChatEnd', failed('side_chat_missing', 'no such side chat'));
    closeTab(app, 'remote-side-chat', 's1', { id: 'side-1' });
    answer('sideChatEnd', () => { throw new TypeError('Failed to fetch'); });
    closeTab(app, 'remote-side-chat', 's2', { id: 'side-2' }); await settle();
    assert.deepEqual(asked('sideChatEnd'), [{ dshSessionId: 's1' }, { dshSessionId: 's1' }, { dshSessionId: 's2' }], 'each close asks once');
  });

  test('the side chat tab is given the bridge between a conversation and its side chat, a way to open a file beside it, and the person\u2019s chat preferences; text offered from the conversation is kept for the side chat of that conversation alone, and the tab is opened for it', async () => {
    host({ s1: bound('s1') }); const app = boot();
    const face = faceOf(app.entries('sidebar.right.pane.tab').find(candidate => candidate.options.key === SIDE_CHAT));
    // A file the side chat names opens among the files of the same sidebar, at that file.
    face.openRemoteFile('src/a.js');
    assert.deepEqual(app.calls.openTab.at(-1), ['remote-files', { params: { path: 'src/a.js' } }]);
    // Without a file: the files of the conversation, at their root.
    face.openRemoteFile();
    assert.deepEqual(app.calls.openTab.at(-1), ['remote-files', {}]);
    // Beside the side chat when the sidebar has room for both; in its place otherwise, as the app shows one at a time.
    const sidebar = document.createElement('aside'); sidebar.dataset.sidebarRightSession = 's1'; sidebar.dataset.sidebarRightOpen = ''; document.body.append(sidebar);
    const chat = document.createElement('section'); chat.className = 'rssh-side-chat'; chat.getClientRects = () => [{}]; document.body.append(chat);
    try {
      sizeOf(sidebar, { clientWidth: 900 });
      face.openRemoteFile('src/b.js');
      assert.deepEqual(app.calls.openTab.at(-1), ['remote-files', { params: { path: 'src/b.js' }, preferNewPane: true }], 'beside the side chat');
      sizeOf(sidebar, { clientWidth: 500 });
      face.openRemoteFile('src/c.js');
      assert.deepEqual(app.calls.openTab.at(-1), ['remote-files', { params: { path: 'src/c.js' } }], 'no room for both: in its place');
    } finally { sidebar.remove(); chat.remove(); }
    // The conversation's page is given the same bridge, to offer text to the side chat.
    const page = await openConversation(app);
    try {
      const ask = faceOf(app.entries('main.conversation')[0]).askInSideChat;
      const sideChatsOpened = () => app.calls.openTab.filter(([kind]) => kind === 'remote-side-chat').length;
      assert.equal(face.hooks.chatPreferences, app.ctx.configForms.get('ui-chat'), 'the app\u2019s own chat preferences');
      assert.equal(ask('   '), false, 'nothing is said: nothing is offered'); assert.equal(sideChatsOpened(), 0);
      app.current.set({ key: '' });
      assert.equal(ask('why did this fail?'), false, 'with no conversation on screen there is none to ask beside'); assert.equal(sideChatsOpened(), 0);
      assert.deepEqual(face.bridge.take('s1'), [], 'and nothing was kept for any side chat');
      app.current.set({ key: 's1' }); await settle();
      assert.equal(ask('why did this fail?'), true);
      assert.equal(sideChatsOpened(), 1, 'the side chat of the conversation is opened'); assert.deepEqual(app.calls.openTab.at(-1), ['remote-side-chat', {}]);
      assert.deepEqual(face.bridge.take('s1'), ['why did this fail?'], 'what was offered is there for that conversation\u2019s side chat to take');
      assert.deepEqual(face.bridge.take('s1'), [], 'once');
      assert.deepEqual(face.bridge.take('s2'), [], 'and not for another conversation');
    } finally { await page.unmount(); }
  });

  test('the workspaces the Host lists decide which blank conversations are known to be remote: the list is asked for when the plugin loads, when the app\u2019s workspaces change and when the plugin\u2019s settings say the Host\u2019s changed; an answer that comes late, a failed one, or one that arrives after the plugin is unloaded changes nothing', async () => {
    const waiting = {};
    const wait = sessionId => (waiting[sessionId] ??= deferred()).promise;
    host({});
    answer('sessionBackend', args => args.sessionId.startsWith('fresh') ? wait(args.sessionId) : native(args.sessionId));
    const app = boot();
    app.rows.set(sessions(row('fresh2', { displayTitle: '', blank: true, cwd: '/mirror/w2' }), row('fresh3', { displayTitle: '', blank: true, cwd: '/mirror/w3' })));
    for (const id of ['fresh2', 'fresh3']) app.projection(id, 'remoteSshRecordedTurns', { remote: false });
    const page = await openConversation(app, 'fresh2');
    try {
      assert.equal(page.state(), 'app', 'a blank conversation in a workspace the Host has not listed is not known to be remote');
      assert.deepEqual(asked('listWorkspaces'), [{}], 'the list is asked for once, when the plugin loads');
      const [w1, w2, w3] = [{ id: 'w1', mirrorPath: '/mirror/w1', remotePath: '/work/one' }, { id: 'w2', shellWorkspaceId:'ws-2', mirrorPath: '/mirror/w2', remotePath: '/work/two' }, { id: 'w3', shellWorkspaceId:'ws-3', mirrorPath: '/mirror/w3', remotePath: '/work/three' }];
      // What the plugin's settings, or the way a workspace is picked, tells the entry about the Host's workspaces.
      const changedOf = name => faceOf(app.entries(name)[0]).onBackendChanged;
      changedOf('settings.section')({ workspaces: [w1, w2] }); await settle();
      assert.equal(page.state(), 'plugin', 'known now: the plugin takes the page, and says it is loading');
      assert.equal(text('.rssh-status-title', page.container), zh['session.setup.loading']);
      assert.equal(asked('listWorkspaces').length, 1, 'the Host is not asked again: the list was given');
      // A workspace the Host added.
      app.current.set({ key: 'fresh3' }); await page.show('fresh3');
      assert.equal(page.state(), 'app');
      changedOf('workspace.picker.directoryFlow')({ workspace: w3 }); await settle();
      assert.equal(page.state(), 'plugin', 'a blank conversation in the workspace the Host added is known to be remote too');
      // Told only that something changed: the Host is asked again, and only the latest ask is listened to.
      const first = deferred(); let asks = 0;
      answer('listWorkspaces', () => (++asks === 1 ? first.promise : { ok: true, workspaces: [w1, w2] }));
      changedOf('sidebar.workspaces.directoryFlow')({}); changedOf('conversation.hero.workspace.directoryFlow')();
      await settle();
      assert.equal(asks, 2, 'each asks the Host; the earlier ask is superseded');
      assert.equal(page.state(), 'app', 'the latest answer lists no third workspace: the page is the app\u2019s again');
      first.resolve({ ok: true, workspaces: [w1, w2, w3, { id: 'w9', mirrorPath: '/mirror/w9', remotePath: '/work/nine' }] }); await settle();
      assert.equal(page.state(), 'app', 'the superseded answer arrives late, and is not listened to');
      // A failed answer changes nothing that was known.
      const listAt = asked('listWorkspaces').length;
      answer('listWorkspaces', failed('ssh_failed', 'offline'));
      changedOf('settings.section')(); await settle();
      assert.equal(asked('listWorkspaces').length, listAt + 1); assert.equal(app.entries('main.conversation').length, 0, 'nothing became known from a failed answer');
      // The app's own list of workspaces changed: the Host's list is asked for again. The same list again is not a change.
      answer('listWorkspaces', { ok: true, workspaces: [w1, w2, w3] });
      const items = app.workspaces.getSnapshot().items;
      await act(async () => { app.workspaces.set({ items: [...items, { workspaceId: 'ws-4', defaultEnvironmentId:'env-4', path: '/work/four', sessionIds:[] }] }); }); await settle();
      assert.equal(asked('listWorkspaces').length, listAt + 2, 'asked again for the Host\u2019s list'); assert.equal(page.state(), 'plugin');
      app.workspaces.set({ items: [...items, { workspaceId: 'ws-4', defaultEnvironmentId:'env-4', path: '/work/four', sessionIds:[] }] }); await settle();
      assert.equal(asked('listWorkspaces').length, listAt + 2, 'the same list is not a change');
      // Once the plugin is unloaded nothing asks the Host any more, and an answer still on its way is not used.
      const late = deferred(); answer('listWorkspaces', () => late.promise);
      changedOf('settings.section')(); await settle();
      const askedThen = asked('listWorkspaces').length;
      app.unload();
      app.workspaces.set({ items }); app.current.set({ key: 'fresh2' }); late.resolve({ ok: true, workspaces: [w1] }); await settle(60);
      assert.equal(asked('listWorkspaces').length, askedThen); assert.equal(app.entries('main.conversation').length, 0);
    } finally { await page.unmount(); }
  });

  test('when the app takes the conversation seat away and declares it again, the plugin lets the page go and takes it back afresh: nothing is asked of the Host meanwhile, and the conversation on screen is asked about again', async () => {
    host({ s1: bound('s1'), s2: bound('s2') }); const app = boot(); app.rows.set(sessions(row('s1'), row('s2')));
    const page = await openConversation(app);
    try {
      assert.equal(page.state(), 'plugin');
      const askedBefore = asked('sessionBackend').length;
      app.collapse('main.conversation'); await settle();
      assert.equal(app.entries('main.conversation').length, 0, 'the page is let go'); assert.equal(page.state(), 'app');
      app.current.set({ key: 's2' }); await settle(40);
      assert.equal(asked('sessionBackend').length, askedBefore, 'while the seat is away, nothing is asked for it');
      app.declare('main.conversation'); await page.show('s2');
      assert.equal(page.state(), 'plugin'); assert.equal(page.title(), 'Fix s2'); assert.ok(page.chat());
      assert.ok(askedFor('sessionBackend', 'sessionId', 's2').length >= 1, 'the conversation on screen is asked about');
      assert.equal(app.injectors('main.conversation').length, 1, 'asked of the seat once');
    } finally { await page.unmount(); }
  });

  test('a remote conversation that is the page, with no panel open over it, is one the person is looking at: its turn\u2019s completion is not marked unseen in the session list, and a turn starting in a blank conversation has the app ask for its list of Sessions again; on coming back to the page each live conversation checks its stream at once', async () => {
    host({ s1: bound('s1') }); const app = boot();
    // A blank conversation of the app — one whose row is not there until a turn starts in it.
    app.rows.set(sessions(row('s1', { blank: true })));
    const page = await openConversation(app);
    try {
      assert.ok(page.chat());
      const statuses = faceOf(app.entries('sidebar.session.row.leading')[0]).hooks.remoteSessionStatuses;
      const overview = requests.find(request => request.method === 'sessionActivityEvents').channel;
      const hostSays = event => act(async () => { overview.send(event); await sleep(20); });
      // A panel is open over the conversation: the person is not looking at it.
      await act(async () => { app.panelInfo.set({ activePanelId: 'terminal' }); }); await settle();
      await hostSays({ type: 'snapshot', sessions: [{ sessionId: 's1', status: 'running' }] });
      await hostSays({ type: 'upsert', session: { sessionId: 's1', status: 'completed', completionId: 'c'.repeat(64) } });
      assert.equal(statuses.getSnapshot().byId.s1.completionUnread, true, 'it completed under a panel: not yet seen');
      // The panel is closed, and the conversation is what is on screen.
      await act(async () => { app.panelInfo.set({ activePanelId: null }); }); await settle();
      assert.equal(statuses.getSnapshot().byId.s1.completionUnread, false, 'looked at: no longer one not yet seen');
      // Only that conversation: another one completing is not seen.
      await hostSays({ type: 'upsert', session: { sessionId: 'other', status: 'completed', completionId: 'd'.repeat(64) } });
      assert.equal(statuses.getSnapshot().byId.other.completionUnread, true);
      // A turn starts in the blank conversation on screen: the app asks for its list of Sessions again, which is how the conversation gets its row.
      const refreshed = app.calls.refresh;
      requests.find(request => request.method === 'acpAttach').channel.send({ type: 'turn_start', generation: 'g1', seq: 1, sessionId: 'native-s1', turnId: 'turn-1' });
      await settle(40);
      assert.equal(app.calls.refresh, refreshed + 1);
      // Coming back to the page: each live conversation checks its stream now, rather than waiting for a timer a background tab held back.
      const streams = () => requests.filter(request => request.method === 'acpAttach').length;
      assert.equal(streams(), 1);
      visibility = 'hidden'; await act(async () => { document.dispatchEvent(new window.Event('visibilitychange')); }); await settle();
      assert.equal(streams(), 1, 'the page is not showing: nothing is checked');
      visibility = 'visible'; await act(async () => { document.dispatchEvent(new window.Event('visibilitychange')); }); await settle();
      assert.equal(streams(), 2, 'a second stream is opened, to check the first');
    } finally { await page.unmount(); }
  });
}
