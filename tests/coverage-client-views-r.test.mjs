import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('coverage-client-views-r.test.mjs');

import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// The plugin's entry for the browser (src/client/index.js), loaded as the app loads it and driven as the app drives it.
// `apply(ctx)` is given a stand-in for the app's services — the slots it declares, its locale, the current Session, the
// list of Sessions and of workspaces, the right sidebar and its tab kinds, the menus — built on what the app's own
// packages say of them, and every request is carried by the client's own `api()` to a stand-in for the Host. A
// conversation's page is then used as a person uses it: what is drawn when the Host says what kind of conversation it is,
// what the header's controls do, which conversation the page follows as the app's current one changes, what a page that
// fails to draw costs, what the files tab and the side chat are given, and what unloading the plugin takes back.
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
  test('the plugin\u2019s entry is loaded as the app loads it and its pages are used as a person uses them', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs DSH_NODE_EXECUTABLE (the DSH\'s Electron) and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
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
  // Focus and the page's attention, as a browser keeps them.
  dom.window.HTMLElement.prototype.focus = function () { if (this.disabled) return; Object.defineProperty(this, 'isConnected', { configurable: true, get: () => true }); dom.window.document._focused = this; };
  dom.window.document.hasFocus = () => true;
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
  const { messages: fileMessages } = await import('../src/client/files.js');
  const { messages: searchMessages } = await import('../src/client/files-search.js');
  const { messages: gitMessages } = await import('../src/client/files-git.js');
  const { messages: statusMessages } = await import('../src/client/session-status.js');
  const { sideChatMessages } = await import('../src/client/side-chat.js');
  const { messages: sessionActionMessages } = await import('../src/client/session-actions.js');
  // The app's context-menu service, stood in by tests/helpers/context-menu.mjs: the plugin registers its contribution with it, and a
  // page gets from it the bindings a row spreads to have the menu.
  const { createMenuService } = await import('./helpers/context-menu.mjs');
  const { NativeIcon } = await import('../src/client/native-icons.js');
  const { messages: setupMessages } = await import('../src/client/session-setup.js');
  // The other tables of the plugin's words, which its pages draw with: what a page says is expected from the shipped tables.
  const moreTables = await Promise.all(['session-copy.js', 'status.js', 'connection-status.js', 'usage.js', 'workspaces.js', 'transcript.js', 'forwards.js', 'conversation-header.js']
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
    'conversation.hero.workspace.directoryFlow', 'sidebar.workspaces.directoryFlow', 'workspace.picker.directoryFlow', 'workspace.dialogs.directoryFlow', 'contextMenu.icon'];
  function createApp({ webTerminals } = {}) {
    const effects = [], services = new Map(), tabTypes = new Map(), closeHandlers = new Map(), menus = new Map(), tables = new Map(), configForms = new Map();
    const menuService = createMenuService();
    const calls = { refresh: 0, create: [], openSession: [], beginNavigation: 0, openTab: [], openTabIn: [], openContent: [], toggleExpanded: 0, notify: [] };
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
    const rows = observable({ byId: { s1: row('s1') } }), current = observable({ key: 's1' }), workspaces = observable({ items: [{ workspaceId: 'ws-1', defaultEnvironmentId:'env-1', path: '/work/app', sessionIds:['blank'] }] }), panelInfo = observable({ activePanelId: null });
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
        openContent: (kind, content, options) => { calls.openContent.push([kind, content, options]); },
        isExpanded: () => app.expanded, toggleExpanded: () => { app.expanded = !app.expanded; calls.toggleExpanded++; return app.expanded; },
        registerCloseHandler: (kind, handler) => { closeHandlers.set(kind, handler); return () => closeHandlers.delete(kind); } },
      sidebarRightTabs: { register: definition => { tabTypes.set(definition.kind, definition); return () => tabTypes.delete(definition.kind); } },
      contextMenus: { register: definition => { menus.set(definition.id, definition); const takeBack = menuService.register(definition); return () => { menus.delete(definition.id); takeBack(); }; },
        notify: (...args) => { calls.notify.push(args); } },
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
  function host(backends, { workspaces = [{ id: 'w1', shellWorkspaceId:'ws-1', mirrorPath: '/mirror/w1', remotePath: '/work/app' }] } = {}) {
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

  test('loaded, the plugin gives the app its words in both languages, one style sheet, the tab kinds its right sidebar can show and the way each tab closes; it asks the Host for what it needs at start-up; unloaded, all of that is taken back', async () => {
    host({}); const app = boot();
    await settle();
    // Its words, in both languages: a word of every table the plugin owns.
    const dictionary = app.tables.get(NAMESPACE);
    for (const [, key] of words) { assert.equal(dictionary.zh[key], zh[key], 'zh ' + key); assert.equal(dictionary.en[key], en[key], 'en ' + key); }
    assert.equal(app.t('git.title'), zh['git.title']); app.showLanguage('en'); assert.equal(app.t('git.title'), en['git.title']); app.showLanguage('zh');
    // One style sheet, holding every rule the plugin ships.
    // (What the sheet holds is the style sheets themselves, which this page loads separately, as the app does; here it is empty.)
    const sheets = $$('style', document.head);
    assert.equal(sheets.length, 1, 'one sheet, for all of the plugin\u2019s views');
    // The tab kinds: the files of a conversation, kept mounted while their tab is closed; and a side chat, which is not kept.
    assert.deepEqual([...app.tabTypes.keys()].sort(), ['remote-files', 'remote-plan', 'remote-side-chat']);
    assert.equal(app.tabTypes.get('remote-files').id, '@wujiaming88/dsh-remote-ssh/files'); assert.equal(app.tabTypes.get('remote-files').title(), zh['agents.filesTitle']);
    assert.equal(app.tabTypes.get('remote-files').keepMounted, true); assert.equal(app.tabTypes.get('remote-side-chat').keepMounted, undefined, 'a side chat is released when its tab is closed');
    assert.equal(app.tabTypes.get('remote-side-chat').title(), zh['side.title']);
    assert.equal(app.tabTypes.get('remote-plan').id, '@wujiaming88/dsh-remote-ssh/plan'); assert.equal(app.tabTypes.get('remote-plan').title(), zh['plan.title']);
    assert.equal(app.tabTypes.get('remote-plan').keepMounted, true, 'a plan preview keeps its content while its tab is closed');
    // The plugin asks to be told first when either tab is closed.
    assert.deepEqual([...app.closeHandlers.keys()].sort(), ['remote-files', 'remote-side-chat']);
    // What it registers for the app's seats.
    const settings = app.entries('settings.section'); assert.equal(settings.length, 1);
    assert.equal(settings[0].options.id, 'remote-ssh'); assert.equal(settings[0].options.order, 40); assert.equal(settings[0].options.label(), zh['rssh.settings.title']);
    assert.equal(app.entries('sidebar.right.pane.tab').length, 3);
    for (const name of ['conversation.hero.workspace.directoryFlow', 'sidebar.workspaces.directoryFlow', 'workspace.picker.directoryFlow']) assert.equal(app.entries(name).length, 1, name);
    assert.equal(app.injectors('workspace.dialogs.directoryFlow').length, 0, 'Add folder stays with the composed picker');
    // Start-up: the workspaces, the list of Sessions once (restoring rows copied before an upgrade), the overview of remote sessions, and the session actions.
    assert.deepEqual(asked('listWorkspaces'), [{}]); assert.equal(app.calls.refresh, 1);
    assert.equal(requests.filter(request => request.method === 'sessionActivityEvents').length, 1, 'the overview of remote sessions is followed');
    assert.equal(requests.filter(request => request.method === 'sessionActionEvents').length, 1);
    assert.equal(app.calls.refresh, 1, 'and the list is not asked for again');
    // Unloaded: the app's scope for the plugin is disposed.
    const overview = requests.find(request => request.method === 'sessionActivityEvents').signal, actions = requests.find(request => request.method === 'sessionActionEvents').signal;
    app.unload();
    assert.equal($$('style', document.head).length, 0, 'the style sheet is gone');
    assert.equal(app.tabTypes.size, 0, 'the tab kinds are not offered any more'); assert.equal(app.closeHandlers.size, 0);
    assert.equal(app.tables.has(NAMESPACE), false, 'its words are not the app\u2019s any more');
    assert.equal(app.slots.registrations.length, 0, 'nothing is registered for any seat'); assert.equal(app.slots.injections.length, 0, 'and nothing is asked of any seat');
    assert.equal(app.menus.size, 0, 'its menu entries are gone');
    assert.equal(overview.aborted, true, 'the overview is let go'); assert.equal(actions.aborted, true);
    assert.equal(app.effects(), 0);
    // And nothing more is asked of the Host for it.
    const before = requests.length; app.current.set({ key: 's2' }); app.rows.set(sessions(row('s1'), row('s2'))); await settle(60);
    assert.equal(requests.length, before);
  });

  test('where the app offers a terminal service, the header has a control that opens a terminal on the remote host — named for what it does', async () => {
    host({ s1: bound('s1') });
    const app = boot({ webTerminals: {} }); app.rows.set(sessions(row('s1')));
    const page = await openConversation(app);
    try {
      const names = page.headerButtons().map(button => button.getAttribute('aria-label'));
      assert.equal(names.filter(label => label === word('zh', 'header.terminal')).length, 1, 'one control, named for the terminal');
      assert.equal(names.filter(label => label === word('zh', 'header.files')).length, 1, 'beside the one for the files');
      assert.equal(names.filter(label => label === word('zh', 'header.showSessionPanel')).length, 1, 'and the Session panel toggle');
      // and the Session's menu, last (the app\u2019s control, stood in for here by a button without a name).
      assert.equal(page.headerButtons().length, 5, 'the header has the Session panel, the three controls, the Session\u2019s menu, and no other');
    } finally { await page.unmount(); }
  });

  test('the Session panel opens from the header and shows the reported subagents and background work, and a subagent row reveals its card', async () => {
    host({ s1: bound('s1') });
    const app = boot(); app.rows.set(sessions(row('s1')));
    const attach = channel(); answer('acpAttach', attach);
    const page = await openConversation(app);
    try {
      const toggle = $('[data-rssh-panel-toggle]', page.container);
      assert.ok(toggle, 'the header offers the Session panel');
      assert.equal(toggle.getAttribute('aria-expanded'), 'false');
      assert.equal($('[data-rssh-session-panel]', page.container), null, 'and the panel is closed to begin with');
      const now = Date.now();
      await act(async () => {
        attach.send({generation: 'g1', seq: 1, type: 'subagent', taskId: 'worker-1', title: 'Review the change', description: 'Read the patch', state: 'running', ts: now, sessionId: 'acp-s1:subagent:worker-1', rootSessionId: 'acp-s1', dshSessionId: 's1'});
        attach.send({generation: 'g1', seq: 2, type: 'state', state: 'running', background: [{type: 'terminal', terminalId: 't1', status: 'running', title: 'make test'}], ts: now, sessionId: 'acp-s1', dshSessionId: 's1'});
        await sleep(30);
      });
      await clickOn(toggle); await settle();
      assert.equal(toggle.getAttribute('aria-expanded'), 'true');
      const panel = $('[data-rssh-session-panel]', page.container); assert.ok(panel, 'the panel opens over the transcript');
      assert.equal(panel.parentElement.classList.contains('rssh-transcript-frame'), true, 'it floats in the transcript frame, not in a side column');
      assert.equal(page.container.querySelector('.rssh-conversation-body'), null, 'the transcript keeps its full width');
      assert.deepEqual($$('[data-rssh-panel-section]', panel).map(section => section.getAttribute('data-rssh-panel-section')), ['subagents', 'background']);
      assert.equal(text('[data-rssh-panel-section="subagents"] [data-rssh-panel-row="subagents"] .rssh-session-panel-text', panel), 'Review the change');
      assert.equal(text('[data-rssh-panel-section="background"] [data-rssh-panel-row="background"] .rssh-session-panel-text', panel), 'make test');
      assert.equal(text('[data-rssh-panel-section="subagents"] .rssh-session-panel-count', panel), '1');
      assert.equal(text('[data-rssh-panel-section="background"] .rssh-session-panel-count', panel), '1');
      assert.match($('[data-rssh-panel-row="subagents"]', panel).getAttribute('title'), /^Review the change\n运行中\nRead the patch\n查看完整对话$/);
      await clickOn($('[data-rssh-panel-reveal="worker-1"]', panel)); await settle();
      const card = $('[data-rssh-subagent="worker-1"]', page.container);
      assert.ok(card, 'the sub-agent card is in the transcript');
      assert.equal(card.getAttribute('data-open'), '', 'and the panel opens its card for reading');
      await act(async () => { document.dispatchEvent(new window.KeyboardEvent('keydown', {key: 'Escape', bubbles: true})); });
      await settle();
      assert.equal($('[data-rssh-session-panel]', page.container), null, 'Escape closes the Session panel');
      assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    } finally { await page.unmount(); }
  });

  test('a remote conversation is the plugin\u2019s page — titled as the app titles the conversation, with the conversation itself, a way to its files, its menu and a new conversation — and it follows the app\u2019s current conversation, leaving a conversation of the app\u2019s own to the app', async () => {
    host({ s1: bound('s1'), s2: bound('s2'), local: native('local') });
    const app = boot(); app.rows.set(sessions(row('s1'), row('s2'), row('local', { displayTitle: 'A local one' })));
    const page = await openConversation(app);
    try {
      // The Host is asked what kind of conversation the app's current one is, and it is a remote one: the plugin takes the page.
      assert.deepEqual(askedFor('sessionBackend', 'sessionId', 's1').length >= 1, true);
      const [entry] = app.entries('main.conversation'); assert.ok(entry, 'the page is registered for the app');
      assert.equal(entry.options.priority, -100); assert.equal(entry.options.locale, NAMESPACE);
      assert.equal(page.state(), 'plugin');
      assert.equal(page.title(), 'Fix s1', 'the conversation\u2019s title as the app has it');
      assert.ok(page.chat(), 'the conversation itself, for this conversation');
      assert.deepEqual(askedFor('acpEvents', 'id', 'acp-s1').length, 1, 'read from the Host for the conversation\u2019s Agent session');
      assert.equal(requests.filter(request => request.method === 'acpAttach').length, 1, 'and followed there');
      // The header: a way to the files, a new conversation where the workspace has a shell for one, and last the conversation\u2019s own menu — the app\u2019s control over the
      // app\u2019s `sessionHeader` menu, as the app\u2019s own header keeps it (DSH 0.3.0-rc.1 ConversationSession.tsx:218-224).
      const header = () => $('header.rssh-conversation-header', page.container);
      // It is one of the app's own header controls, an icon with its name: the app's own header has no control with words.
      const newSession = $('.rssh-new-session button', header());
      assert.equal(newSession.getAttribute('aria-label'), zh['session.setup.new'], 'a new remote conversation can be started from here, and the control is still named for it');
      assert.equal(newSession.textContent, '', 'said by its icon, not by words'); assert.ok(newSession.querySelector('svg'), 'the app\u2019s own mark for a new conversation');
      // The app\u2019s own menu control, asked of the app\u2019s factories by name for the menu the app\u2019s own header opens (the stand-in here draws its label as words; the app\u2019s draws an icon).
      const more = $('[data-factory-slot="contextMenu.button"]', header());
      assert.ok(more, 'the header\u2019s last control is the app\u2019s menu control'); assert.equal(more, page.headerButtons().at(-1));
      assert.deepEqual([JSON.parse(more.getAttribute('data-target')).kind, JSON.parse(more.getAttribute('data-target')).value, more.textContent], ['sessionHeader', { sessionId: 's1' }, zh['header.more']], 'over the app\u2019s header menu, for this conversation, named as the app names it');
      assert.equal(page.headerButtons().filter(button => !button.hasAttribute('data-factory-slot')).some(button => button.textContent.trim() !== ''), false, 'and no control the plugin draws itself has words');
      // The menu itself is the app\u2019s own header menu, to which the plugin adds the conversation\u2019s actions; it is filled when it is opened (as a later test opens it).
      assert.deepEqual([app.menus.get('remote-session.actions')?.target, app.menus.get('remote-session.terminate')?.target], ['sessionHeader', 'sessionHeader'], 'the conversation\u2019s actions are registered on the menu the header opens');
      assert.ok(app.entries('sidebar.session.row.trailing').some(entry => entry.options.id === 'remote-session.fork-status'), 'and what the plugin registers beside the rows of the session list is still there');
      // Each control is named for what it does. The files control has a name of its own — it borrowed the sidebar's
      // before the header was redrawn — and there is one that opens a terminal on the remote host.
      const named = label => page.headerButtons().find(button => button.getAttribute('aria-label') === label);
      const folder = named(word('zh', 'header.files'));
      assert.ok(folder, 'the files button (the controls are named: ' + page.headerButtons().map(button => button.getAttribute('aria-label')).join(' | ') + ')'); assert.ok(folder.querySelector('svg'), 'with the folder mark');
      // The app of this page offers no terminal service, so there is no control for a terminal: a capability the app
      // does not have is left out, never drawn as if it were there.
      assert.equal(page.headerButtons().some(button => button.getAttribute('aria-label') === word('zh', 'header.terminal')), false, 'and no control for a terminal');
      assert.ok(named(word('zh', 'header.showSessionPanel')), 'with the Session panel toggle');
      assert.equal(page.headerButtons().length, 4, 'the header has the Session panel, these two controls, the Session\u2019s menu, and no other');
      await clickOn(folder);
      assert.deepEqual(app.calls.openTab.at(-1), ['remote-files', {}], 'the sidebar being folded, it opens the files of the conversation there');
      // With the sidebar open and the files showing — and no side chat beside them — the same button folds the sidebar.
      // The right sidebar, open, with the files tab showing (the seat passes the tab's own information to what it draws).
      const filesTab = await mount(Outlet, { app, name: 'sidebar.right.pane.tab', owner: { sessionId: 's1', useTabInfo: () => ({}) }, pick: entry => entry.options.key.endsWith('/files') });
      answer('sessionFiles', { ok: true, remotePath: '/work/app', entries: [] }); await settle();
      const shownFiles = $('.rssh-session-files', filesTab.container); assert.ok(shownFiles, 'the files tab is showing');
      shownFiles.getClientRects = () => [{}]; app.expanded = true;
      const opened = app.calls.openTab.length;
      await clickOn(folder);
      assert.equal(app.calls.openTab.length, opened, 'shown already: they are not opened again');
      assert.equal(app.calls.toggleExpanded, 1, 'and nothing beside them: the sidebar is folded, which takes them off the screen');
      // With a side chat beside the files they stay as they are: the button does nothing.
      app.expanded = true;
      const sideChat = document.createElement('section'); sideChat.className = 'rssh-side-chat'; sideChat.getClientRects = () => [{}]; document.body.append(sideChat);
      try { await clickOn(folder); assert.equal(app.calls.openTab.length, opened); assert.equal(app.calls.toggleExpanded, 1, 'nothing is folded or opened'); } finally { sideChat.remove(); }
      await filesTab.unmount();
      // What the page hands its controls: the app\u2019s own services, asked for this conversation.
      const face = entry.face;
      await face.createRemoteSession({ agent: 'claude' }); assert.deepEqual(app.calls.create, [{ agent: 'claude' }]);
      face.openSession('s9'); assert.deepEqual(app.calls.openSession, ['s9']); face.beginNavigation(); assert.equal(app.calls.beginNavigation, 1);
      // The app moves on to another remote conversation — the page goes with it, as the app moves the seat — and the Host is asked about it.
      app.current.set({ key: 's2' }); await page.show('s2');
      assert.deepEqual(askedFor('sessionBackend', 'sessionId', 's2').length >= 1, true, 'asked which kind the new current conversation is');
      assert.equal(page.title(), 'Fix s2'); assert.ok(page.chat());
      assert.deepEqual(askedFor('acpEvents', 'id', 'acp-s2').length, 1, 'the conversation itself is the new one\u2019s');
      assert.equal(askedFor('acpEvents', 'id', 'acp-s1').length, 1, 'and the one before is not asked for again');
      // A conversation of the app\u2019s own is left to the app.
      app.current.set({ key: 'local' }); await settle(); await page.show('local', { connected: false });
      assert.equal(app.entries('main.conversation').length, 0, 'nothing is registered over the app\u2019s own page');
      assert.equal(page.state(), 'app'); assert.equal(page.main(), null);
      // And a remote one after it is the plugin\u2019s page again.
      app.current.set({ key: 's1' }); await settle(); await page.show('s1');
      assert.equal(page.state(), 'plugin'); assert.equal(page.title(), 'Fix s1'); assert.ok(page.chat());
    } finally { await page.unmount(); }
  });

  test('until the Host has said which kind of conversation it is, the page is the app\u2019s own — unless the conversation is known to be remote, and then the plugin\u2019s page says it is loading and starts nothing', async () => {
    const waiting = {};
    // For two conversations the Host has not answered yet; a test answers when the moment comes.
    const wait = sessionId => (waiting[sessionId] ??= deferred()).promise;
    host({ s2: bound('s2'), local: native('local') });
    answer('sessionBackend', args => ['s1', 'blank'].includes(args.sessionId) ? wait(args.sessionId) : args.sessionId === 's2' ? bound('s2') : native(args.sessionId));
    // A blank conversation has no title of its own yet.
    const app = boot(); app.rows.set(sessions(row('s1'), row('blank', { displayTitle: '', blank: true, cwd: '/mirror/w1' }), row('s2'), row('local')));
    // The app holds what the Host computed about the blank conversation (nothing recorded yet), as it does for every Session.
    app.projection('blank', 'remoteSshRecordedTurns', { remote: false });
    // A conversation nothing is known of: the Host's answer is waited for without taking the page.
    const page = await openConversation(app, 's1');
    try {
      assert.equal(page.state(), 'app', 'the app draws its own page while nothing is known');
      assert.equal(app.entries('main.conversation').length, 0);
      assert.equal(asked('acpStart').length + asked('acpResume').length, 0, 'and no Agent is started to find out');
      waiting.s1.resolve(native('s1')); await settle();
      assert.equal(page.state(), 'app', 'a conversation of the app\u2019s own stays the app\u2019s');
      // A conversation known to be remote — a blank one in a workspace the Host listed — is the plugin's page from the first moment, and says it is loading.
      app.current.set({ key: 'blank' }); await page.show('blank'); await settle();
      assert.equal(page.state(), 'plugin', 'the plugin takes this page before the Host has answered');
      assert.equal(page.main().getAttribute('aria-busy'), null);
      assert.equal(text('.rssh-status-title', page.container), zh['session.setup.loading']);
      assert.match(page.status().textContent, /正在确认工作区/);
      assert.equal(page.chat(), null, 'nothing of a conversation is drawn yet'); assert.equal(page.title(), '远端 Agent', 'and no title is invented for a blank conversation');
      assert.equal(asked('acpStart').length + asked('acpResume').length, 0, 'nothing is started while it is only known to be remote');
      waiting.blank.resolve(bound('blank')); await settle();
      assert.ok(page.chat(), 'then the conversation');
      assert.equal(page.title(), zh['acp.hero'], 'and still no title is invented for it');
      // A failure to say what kind of conversation it is, for a conversation the Host has said is remote: the page keeps it, says why, and offers to ask again.
      answer('sessionBackend', () => failed('backend_binding_missing', 'The Agent binding is missing'));
      app.projection('blank', 'remoteSshRecordedTurns', { remote: true }); await settle(60);

      assert.equal(text('.rssh-status-title', page.container), zh['session.setup.loadFailed']);
      assert.equal(text('.rssh-status-description', page.container), 'The Agent binding is missing', 'and why, in the Host\u2019s words');
      const retry = $$('button', page.status()).find(button => button.textContent.trim() === zh['status.retry']);
      assert.ok(retry, 'with a way to ask again');
      answer('sessionBackend', args => bound(args.sessionId));
      const before = askedFor('sessionBackend', 'sessionId', 'blank').length;
      await clickOn(retry); await settle();
      assert.equal(askedFor('sessionBackend', 'sessionId', 'blank').length, before + 1, 'the Host is asked again, once');
      assert.ok(page.chat(), 'and answered: the conversation'); assert.equal(page.status(), null, 'with the failure gone');
    } finally { await page.unmount(); }
  });

  test('when the Host says a conversation is remote but has no Agent chosen yet, the page asks the person to choose one; a conversation the Host has no record of is asked about again a few times before the page says so', async () => {
    host({ pick: selection('pick'), gone: failed('session_not_found', 'The session is not there') });
    const app = boot(); app.rows.set(sessions(row('pick'), row('gone')));
    const page = await openConversation(app, 'pick');
    try {
      assert.equal(page.state(), 'plugin');
      assert.ok($('section.rssh-session-setup', page.container), 'the choice of an Agent is the page');
      assert.equal(page.chat(), null, 'and there is no conversation yet');
      // A conversation the Host says is not there may be one the app has not loaded again yet: it is asked again, and nothing changes on screen meanwhile.
      app.current.set({ key: 'gone' }); await settle(); await page.show('gone');
      assert.equal(page.state(), 'app', 'nothing is claimed for it while it is only not found');
      const atFirst = askedFor('sessionBackend', 'sessionId', 'gone').length;
      await settle(1700);
      assert.ok(askedFor('sessionBackend', 'sessionId', 'gone').length > atFirst, 'asked again');
      assert.equal(asked('acpStart').length, 0, 'and still nothing is started');
    } finally { await page.unmount(); }
  });

  test('a conversation stays the page while it is on screen, even after the app\u2019s current conversation has moved on; when the app moves the page on, the Host is asked about the new one', async () => {
    host({ s1: bound('s1'), s2: bound('s2') });
    const app = boot(); app.rows.set(sessions(row('s1'), row('s2')));
    const page = await openConversation(app, 's1');
    try {
      assert.equal(page.title(), 'Fix s1');
      const askedOfS2 = () => askedFor('sessionBackend', 'sessionId', 's2').length;
      // The app's current conversation changes while this one is still what the page shows (a remote conversation stops being retained a few seconds after it is opened).
      app.current.set({ key: 's2' }); await settle(30);
      assert.equal(page.state(), 'plugin', 'the page is still there');
      assert.equal(page.title(), 'Fix s1', 'and still shows the conversation on screen');
      assert.equal(askedOfS2(), 0, 'the Host is not asked about the other one: it is not what is on screen');
      // The app moves the page to the new current conversation: now it is asked for, and shown.
      await page.show('s2');
      assert.equal(page.title(), 'Fix s2'); assert.ok(askedOfS2() >= 1);
      assert.equal(app.entries('main.conversation').length, 1);
    } finally { await page.unmount(); }
  });

  test('a page that fails to draw gives that conversation up — the app draws its own page for it — and the next conversation gets a page of the plugin\u2019s again', async () => {
    host({ s1: bound('s1'), s2: bound('s2') });
    const app = boot(); app.rows.set(sessions(row('s1'), row('s2')));
    const page = await openConversation(app, 's1');
    try {
      assert.equal(page.state(), 'plugin');
      // The app's layout answers without its panel information while the page is drawn — the one part of the plugin that reads it then is this page.
      app.panelInfo.set(undefined);
      await settle();
      assert.equal(app.entries('main.conversation').length, 0, 'the page is given up: nothing is registered over the app\u2019s');
      assert.equal(page.state(), 'app', 'and the app draws its own');
      assert.deepEqual(app.crashed, [], 'the app\u2019s own boundary was not reached: the plugin caught its failure itself');
      // The app's layout is itself again, and the app moves on: the next conversation gets a page.
      app.panelInfo.set({ activePanelId: null }); app.current.set({ key: 's2' }); await settle(); await page.show('s2');
      assert.equal(page.state(), 'plugin'); assert.equal(page.title(), 'Fix s2'); assert.ok(page.chat());
      assert.equal(app.entries('main.conversation').length, 1);
      assert.equal(app.crashed.length, 0);
    } finally { await page.unmount(); }
  });
  test('ending the remote Agent from its conversation\u2019s menu ends the plugin\u2019s conversation with it: the Host is asked to close the Agent once the person confirms, the person is told it ended, and the conversation\u2019s stream to the Host is let go; when the Host cannot confirm it, the question stays and says why', async () => {
    host({ s1: bound('s1') });
    // What the Host says a conversation may have done to it from its menu.
    answer('sessionActions', { ok: true, sessionId: 's1', remote: true, canClose: true, acpId: 'acp-s1', title: 'Fix s1' });
    const app = boot();
    const page = await openConversation(app);
    try {
      // The conversation's menu, filled as the app fills it when the person opens it.
      // Both of the plugin\u2019s contributions to the app\u2019s header menu, resolved together as the app resolves them.
      const [actions, ending] = await Promise.all(['remote-session.actions', 'remote-session.terminate'].map(id => app.menus.get(id).resolve({ sessionId: 's1' })));
      assert.equal(app.menus.get('remote-session.actions').target, 'sessionHeader');
      const items = [...actions, ...ending];
      assert.deepEqual(asked('sessionActions'), [{ sessionId: 's1' }], 'asked once what may be done to this conversation');
      assert.deepEqual(actions.map(item => item.id), ['pin', 'rename', 'fork'], 'the actions in the app\u2019s own order');
      assert.deepEqual([ending[0].separatorBefore, ending[0].afterContent], [true, true], 'the ending one apart, in the menu\u2019s footer');
      const end = items.find(item => item.id === 'terminate');
      assert.equal(end.label, zh['session.terminate']); assert.equal(end.disabled, false, 'the Host says this one may be ended');
      // Chosen: the person is asked to confirm it.
      await act(async () => { end.run(); });
      const question = await mount(Outlet, { app, name: 'shell.overlay' }, 20);
      const confirm = () => $$('button', question.container).find(button => button.textContent.trim() === zh['session.terminate']);
      try {
        assert.ok(confirm(), 'the question is on screen');
        assert.equal(app.entries('shell.overlay').filter(entry => entry.options.id === 'remote-session.actions').length, 1, 'registered with the app\u2019s overlays');
        assert.equal(asked('acpClose').length, 0, 'and nothing is asked of the Host until the person confirms');
        // The Host cannot confirm that the Agent ended: the question stays and says why, and nothing else changes.
        answer('acpClose', failed('acp_unreachable', 'ssh offline'));
        await clickOn(confirm()); await settle();
        assert.deepEqual(asked('acpClose'), [{ id: 'acp-s1', dshSessionId: 's1', confirm: true }], 'the Agent is asked to close, for this conversation');
        assert.ok(question.container.textContent.includes(zh['session.terminateFailed']) && question.container.textContent.includes('ssh offline'), 'the failure is said, with its reason');
        assert.ok(confirm(), 'the question stays');
        assert.equal(app.calls.notify.length, 0, 'the person is not told it ended');
        assert.equal(requests.find(request => request.method === 'acpAttach').signal.aborted, false, 'and the conversation is still followed');
        // Confirmed: the question closes, the person is told, and the conversation is let go.
        answer('acpClose', { ok: true, session: { ...agent('s1'), status: 'closed' } });
        await clickOn(confirm()); await settle();
        assert.equal(asked('acpClose').length, 2);
        assert.equal(confirm(), undefined, 'the question is gone from the screen'); assert.equal($('dialog', question.container), null);
        assert.deepEqual(app.calls.notify.at(-1), [zh['session.terminated'], true], 'the person is told the remote session ended');
        assert.equal(requests.find(request => request.method === 'acpAttach').signal.aborted, true, 'the conversation no longer follows the Host: its stream is let go');
        assert.ok(page.chat(), 'the conversation\u2019s page itself is still there, with its history');
      } finally { await question.unmount(); }
    } finally { await page.unmount(); }
  });

  test('a DSH that has not declared the conversation seat, or has no conversation open, is asked for nothing about any conversation; once the seat is declared and a conversation is opened, the page follows', async () => {
    host({ s1: bound('s1') });
    // Every seat but the conversation's.
    const app = createApp(); apply(app.ctx);
    for (const name of SEATS.filter(name => name !== 'main.conversation')) app.declare(name);
    app.current.set({ key: '' });
    await settle(40);
    assert.deepEqual(asked('sessionBackend'), [], 'no conversation to ask about');
    assert.equal(app.injectors('main.conversation').length, 1, 'the plugin waits for the seat');
    assert.equal(app.slots.registrations.filter(registration => registration.slot === 'main.conversation').length, 0);
    // The seat is declared; there is still no conversation open.
    app.declare('main.conversation'); await settle(40);
    assert.deepEqual(asked('sessionBackend'), []); assert.equal(app.entries('main.conversation').length, 0, 'nothing is drawn over whatever the app shows');
    // A conversation is opened.
    app.rows.set(sessions(row('s1'))); app.current.set({ key: 's1' }); await settle(40);
    assert.ok(askedFor('sessionBackend', 'sessionId', 's1').length >= 1, 'now the Host is asked what kind of conversation it is');
    assert.equal(app.entries('main.conversation').length, 1, 'and it is the plugin\u2019s page');
    app.unload();
  });
  // ---- The menu of a path ----
  // A right-click on an element, as a browser makes it.
  const rightClickOn = element => act(async () => { element.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 20 })); });

  test('loaded, the plugin registers with the app\u2019s context-menu service one contribution — for a kind of target of its own, which names a path of a conversation\u2019s workspace — and a glyph under the app\u2019s key for a menu item\u2019s icon, one for each of its items; unloaded, all of it is taken back', async () => {
    const app = boot();
    try {
      // (The plugin registers other menus with the app too — the Session\u2019s copy action, and its two contributions to the app\u2019s header menu; this one is for the paths of a workspace.)
      const contribution = app.menus.get('remote-files.path');
      assert.deepEqual([app.menus.size, contribution.target, contribution.order], [4, 'remote-workspace-path', 100]);
      assert.equal(typeof contribution.observe, 'function', 'it says what it reads, so that a menu opened in another language is asked again');
      assert.equal(typeof contribution.resolve, 'function');
      // The glyphs: registered for the seat the app declares for a menu item's icon, each under a key of the plugin's own — one for each
      // kind of item (the two paths to copy share theirs).
      const glyphs = app.entries('contextMenu.icon');
      assert.deepEqual(glyphs.map(entry => entry.options.key).sort(), ['remote-ssh.menu.copy', 'remote-ssh.menu.download', 'remote-ssh.menu.open', 'remote-ssh.menu.reference', 'remote-ssh.menu.sideChat']);
      const box = document.createElement('div'); document.body.append(box); const root = createRoot(box);
      try {
        // What a glyph draws: its one icon, and what is drawn in it.
        const drawnIn = () => { const svg = box.querySelector('svg'); return svg && [box.querySelectorAll('svg').length, svg.innerHTML]; };
        const drawn = {};
        for (const entry of glyphs) {
          await act(async () => { root.render(React.createElement(entry.component)); });
          drawn[entry.options.key] = drawnIn();
        }
        // Each is an icon of the plugin's own set — the one the item is given by name.
        const icon = async name => { await act(async () => { root.render(React.createElement(NativeIcon, { name })); }); return drawnIn(); };
        for (const [key, name] of [['download', 'download'], ['copy', 'copy'], ['reference', 'message'], ['sideChat', 'branch'], ['open', 'edit']]) {
          assert.deepEqual(drawn['remote-ssh.menu.' + key], [1, (await icon(name))[1]], key);
        }
      } finally { await act(async () => { root.unmount(); }); box.remove(); }
    } finally { app.unload(); }
    assert.deepEqual([app.menus.size, app.menuService.contributions.size, app.entries('contextMenu.icon').length], [0, 0, 0]);
  });

  test('a right-click on a row of a conversation\u2019s files opens the app\u2019s menu for it, and what the menu offers is decided each time it opens — as the page stands, in the app\u2019s language, and as the conversation stands: a reference goes into the draft of the conversation shown, a question goes to its side chat with the same words, and nothing is sent; the way to a file that the conversation\u2019s page is given opens the files at the line named with the path, when it is one a file has', async t => {
    host({ s1: bound('s1') });
    const app = boot(); app.rows.set(sessions(row('s1')));
    answer('sessionFiles', { ok: true, remotePath: '/work/app', entries: [{ name: 'a.txt', type: 'file', size: 3 }] });
    const files = await mount(Outlet, { app, name: 'sidebar.right.pane.tab', owner: { sessionId: 's1', useTabInfo: () => ({}) }, pick: entry => entry.options.key.endsWith('/files') });
    t.after(() => files.unmount());
    await settle();
    const fileRow = () => files.container.querySelector('.rssh-files-row[title="a.txt"]');
    // The menu opened last by a gesture on the row, and its items.
    const menuFor = async () => { await rightClickOn(fileRow()); return app.menuService.opened.at(-1); };
    try {
      const before = await menuFor();
      assert.deepEqual([app.menuService.opened.length, before.point, before.target, before.items.map(item => item.id)], [1, { x: 10, y: 20 },
        { kind: 'remote-workspace-path', value: { sessionId: 's1', tab: '', path: 'a.txt', entry: 'file', changes: [] } }, ['download', 'copyPath', 'copyRelativePath', 'reference']]);
      assert.deepEqual(before.items.map(item => item.icon), [{ key: 'remote-ssh.menu.download' }, { key: 'remote-ssh.menu.copy' }, { key: 'remote-ssh.menu.copy' }, { key: 'remote-ssh.menu.reference' }]);
      // In English, as the app asks for the items again.
      app.showLanguage('en');
      const english = (await menuFor()).items;
      assert.deepEqual(english.map(item => item.label), [word('en', 'pathMenu.download'), word('en', 'pathMenu.copyPath'), word('en', 'pathMenu.copyRelativePath'), word('en', 'pathMenu.reference')]);
      app.showLanguage('zh');
      // The conversation\u2019s page is shown, and shows its composer: the way to the side chat is offered with the rest.
      const conversation = await openConversation(app);
      t.after(() => conversation.unmount());
      assert.equal(conversation.chat() !== null, true);
      // The question to the side chat stands with the reference: both are ways to take the path into a conversation.
      const shown = (await menuFor()).items;
      assert.deepEqual(shown.map(item => [item.id, item.label, item.disabled ?? false, !!item.separatorBefore]), [['download', zh['pathMenu.download'], false, false], ['copyPath', zh['pathMenu.copyPath'], false, true],
        ['copyRelativePath', zh['pathMenu.copyRelativePath'], false, false], ['reference', zh['pathMenu.reference'], false, true], ['sideChat', zh['acp.askInSideChat'], false, false]]);
      // A reference: the path goes into the draft of the conversation shown, as text a person can edit; nothing is sent.
      const item = (items, id) => items.find(item => item.id === id);
      await act(async () => { await app.menuService.choose(item(shown, 'reference')); });
      assert.deepEqual([$('textarea.rssh-native-composer-input', conversation.container).value, asked('acpPrompt').length, app.calls.notify.length], ['`a.txt`', 0, 0]);
      // The question to the side chat carries the same words: offered to the side chat of that conversation, and that side chat is
      // opened — beside the files of the conversation when the sidebar has room for both.
      const sidebar = document.createElement('aside'); sidebar.dataset.sidebarRightSession = 's1'; sidebar.dataset.sidebarRightOpen = '';
      Object.defineProperty(sidebar, 'clientWidth', { configurable: true, get: () => 900 }); document.body.append(sidebar);
      files.container.querySelector('.rssh-session-files').getClientRects = () => [{}];
      try {
        await act(async () => { await app.menuService.choose(item(shown, 'sideChat')); });
        const sideChat = app.entries('sidebar.right.pane.tab').find(entry => entry.options.key.endsWith('/side-chat'));
        const face = sideChat.face ?? (sideChat.face = sideChat.options.inject());
        assert.deepEqual([face.bridge.take('s1'), face.bridge.take('s1'), app.calls.openTab.at(-1)], [['`a.txt`'], [], ['remote-side-chat', { preferNewPane: true }]]);
        // The panel as the seat draws it: the record of a conversation's status is a store the app binds into a hook because the entry
        // names it under `hooks`. Passed as the hook itself (3.0.0-rc.136 to 3.0.0-rc.164), it reached the panel as a store, the panel
        // threw in its first line and was left blank. Drawn here, it opens on its invitation.
        answer('sideChatLookup', { ok: true, sideChat: null, inherited: null });
        const side = await mount(Outlet, { app, name: 'sidebar.right.pane.tab', owner: { sessionId: 's1', useTabInfo: () => ({}) }, pick: entry => entry === sideChat });
        try {
          assert.deepEqual([drawn(side, 'sidebar.right.pane.tab'), !!side.container.querySelector('.rssh-side-chat'), app.crashed.length], ['plugin', true, 0], 'the side chat panel is drawn, and nothing of it failed');
        } finally { await side.unmount(); }
      } finally { sidebar.remove(); }
      assert.deepEqual([$('textarea.rssh-native-composer-input', conversation.container).value, asked('acpPrompt').length], ['`a.txt`', 0], 'the draft of the conversation is not written to by a question to its side chat, and nothing is sent');
      // The way to a file the conversation\u2019s page is given: the files are opened at the line named with the path; a line that is no line of a file is not passed on.
      const page = app.entries('main.conversation')[0];
      const openRemoteFile = (page.face ?? (page.face = page.options.inject())).openRemoteFile;
      const paramsOf = (path, line) => { openRemoteFile(path, line); return app.calls.openTab.at(-1); };
      assert.deepEqual([paramsOf('src/a.js', 12)[0], paramsOf('src/a.js', 12)[1].params], ['remote-files', { path: 'src/a.js', line: 12 }]);
      assert.deepEqual([paramsOf('src/a.js', 0)[1].params, paramsOf('src/a.js')[1].params, paramsOf('src/a.js', '3')[1].params, paramsOf('src/a.js', 2.5)[1].params, paramsOf('src/a.js', -1)[1].params],
        [{ path: 'src/a.js' }, { path: 'src/a.js' }, { path: 'src/a.js' }, { path: 'src/a.js' }, { path: 'src/a.js' }]);
    } finally { await files.unmount(); }
  });

  test('the plan sidebar opener opens a live preview tab and resolves plan files inside the workspace', async () => {
    host({});
    const app = boot();
    await settle();
    const planTab = app.entries('sidebar.right.pane.tab').find(entry => entry.options.key.endsWith('/plan'));
    const face = planTab.face ?? (planTab.face = planTab.options.inject());
    const { openPlanPreview } = await import('../src/client/plan-preview.js');
    openPlanPreview({ type: 'plan', planId: 'p1', planType: 'markdown', content: '# Plan', sessionId: 's1' });
    assert.deepEqual(app.calls.openContent.at(-1).slice(0, 2), ['remote-plan', { previewKey: JSON.stringify(['s1', '', 'p1']) }]);
    assert.equal(app.expanded, true, 'opening a preview expands a folded sidebar');
    assert.equal(app.calls.toggleExpanded, 1);
    answer('sessionBackend', { ok: true, canonicalRemotePath: '/work/app', sessionId: 's1' });
    assert.equal(await face.openPlanFile('s1', '/work/app/PLAN.md'), true);
    assert.deepEqual(app.calls.openTab.at(-1), ['remote-files', { params: { path: 'PLAN.md' } }]);
    assert.equal(await face.openPlanFile('s1', '/other/PLAN.md'), false, 'a file outside the workspace is not opened');
    assert.equal(await face.openPlanFile('s1', 'relative/PLAN.md'), true);
    answer('sessionBackend', failed('session_not_found', 'The session is not there'));
    assert.equal(await face.openPlanFile('s1', '/work/app/PLAN.md'), false);
    app.unload();
  });
}
