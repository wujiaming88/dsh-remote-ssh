import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('page-start-cost.test.mjs');

import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// The plugin's entry for the browser (src/client/index.js), loaded as the app loads it and driven as the app drives it.
// Host sends a burst of events, and when the Host refuses or fails. The page's entry is loaded as the app loads it (as
// tests/coverage-client-views-r.test.mjs does), with stand-ins for the app's services and for the Host; here the stand-ins
// are counted — every search of the document the page makes, every callback its observers receive, every row part it draws,
// every request — and the page's timers run on a clock the test moves, so a minute takes no time.
// The owner's report this answers (3.0.0-rc.138 on DSH 0.3.0-rc.1): 「DeepSeek Harness 的前端 JavaScript 持续占满主线程，
// 导致页面卡顿」. An unbounded count is the defect: work that does not stop when nothing more happens. Since 3.0.0-rc.142 the
// Agent's mark of a row is drawn through the Sidebar's own leading seat and nothing in the page searches the document or
// watches it: the counts are kept to prove that — a search or an observer callback is a failure — and the mark is still
// counted, so that a list with marks that never stops drawing them is caught.
//
// Opt in with two variables, as tests/coverage-client-views-r.test.mjs does. DSH_UI_DEPS names a directory whose node_modules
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
  test('the page\u2019s work from its loading is counted', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs DSH_NODE_EXECUTABLE (the DSH\'s Electron) and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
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
    'conversation.hero.workspace.directoryFlow', 'sidebar.workspaces.directoryFlow', 'workspace.picker.directoryFlow', 'contextMenu.icon'];
  function createApp({ webTerminals } = {}) {
    const effects = [], services = new Map(), tabTypes = new Map(), closeHandlers = new Map(), menus = new Map(), tables = new Map(), configForms = new Map();
    const menuService = createMenuService();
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
    const rows = observable({ byId: { s1: row('s1') } }), current = observable({ key: 's1' }), workspaces = observable({ items: [{ workspaceId: 'ws-1', path: '/work/app' }] }), panelInfo = observable({ activePanelId: null });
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
  // ---- The Host's answers for a conversation, and a conversation's page, as tests/coverage-client-views-r.test.mjs has them ----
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


  // ---- Counting the page ----
  const h = React.createElement;
  const realSetTimeout = globalThis.setTimeout;
  const realSleep = ms => new Promise(resolve => realSetTimeout(resolve, ms));
  // While the page's timers run on a moved clock, the test's own waits use the real one.
  const pause = (ms = 5) => act(async () => { await realSleep(ms); });
  // Every search of the document the page makes and the time it took; every callback the plugin's observers receive, by
  // what they watch — the whole list, or one row; every mark the plugin puts in; every part of a row the plugin draws.
  function meter() {
    const counts = { cap: 1000, searches: 0, searchMs: 0, listCallbacks: 0, rowCallbacks: 0, observers: 0, marks: 0, partDraws: 0, rowDraws: 0, listDraws: 0 };
    const undo = [];
    const time = (proto, name) => { const original = proto[name]; proto[name] = function (...args) { const started = performance.now(); try { return original.apply(this, args); } finally { counts.searches++; counts.searchMs += performance.now() - started; } }; undo.push(() => { proto[name] = original; }); };
    for (const name of ['querySelector', 'querySelectorAll', 'closest']) time(dom.window.Element.prototype, name);
    time(dom.window.Document.prototype, 'querySelector'); time(dom.window.Document.prototype, 'querySelectorAll');
    const Real = dom.window.MutationObserver, watched = new WeakMap();
    globalThis.MutationObserver = class extends Real {
      constructor(callback) { super((records, observer) => { if (watched.get(observer) === 'list') counts.listCallbacks++; else counts.rowCallbacks++; callback(records, observer); }); }
      observe(target, options) { watched.set(this, target === document.body ? 'list' : 'row'); counts.observers++; return super.observe(target, options); }
    };
    undo.push(() => { globalThis.MutationObserver = Real; });
    // The Agent's mark, each time one is put in the page. (Looked for by walking the added nodes, not with a search: the meter counts searches, and must add none of its own.)
    const marksIn = node => { let found = 0; for (let child = node.firstChild; child; child = child.nextSibling) found += child.nodeType === 1 ? marksIn(child) : 0; return found + (node.nodeType === 1 && node.hasAttribute('data-rssh-mark') ? 1 : 0); };
    const own = new Real(records => { for (const record of records) for (const node of record.addedNodes) { const found = node.nodeType === 1 ? marksIn(node) : 0; if (found) { counts.marks += found; if (counts.marks > counts.cap) throw new Error('The mark was drawn ' + counts.marks + ' times: what draws it is set off by its own doing'); } } });
    own.observe(document.body, { childList: true, subtree: true }); undo.push(() => own.disconnect());
    const at = () => ({ ...counts });
    return { counts, at, since: mark => Object.fromEntries(Object.keys(counts).filter(key => key !== 'cap').map(key => [key, +(counts[key] - mark[key]).toPrecision(5)])), stop: () => { for (const one of undo.reverse()) one(); } };
  }
  // The page's timers on a clock the test moves: each is run when it is due, and what it starts is let to finish.
  function clock() {
    const saved = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval };
    let now = 0, next = 0; const timers = new Map(), ran = [];
    // A timer of less than a tenth of a second is not one of the page's — it is how React's own test scope waits — and keeps the real clock.
    const set = (fn, ms, repeat) => { const id = ++next; timers.set(id, { at: now + Math.max(0, +ms || 0), fn, repeat }); return id; };
    globalThis.setTimeout = (fn, ms, ...args) => ms >= 100 ? set(() => fn(...args), ms, 0) : saved.setTimeout(fn, ms, ...args);
    globalThis.setInterval = (fn, ms, ...args) => set(() => fn(...args), ms, Math.max(1, +ms || 1));
    globalThis.clearTimeout = globalThis.clearInterval = id => { if (!timers.delete(id)) saved.clearTimeout(id); };
    return { pending: () => timers.size, started: () => next, ran: () => ran.length, times: () => ran,
      async advance(ms) {
        const end = now + ms;
        for (let guard = 0; guard < 50000; guard++) {
          const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
          if (!due) break;
          const [id, timer] = due; now = timer.at; ran.push(+(timer.at / 1000).toFixed(1));
          if (timer.repeat) timer.at += timer.repeat; else timers.delete(id);
          timer.fn(); await pause(5);
        }
        now = end;
      },
      restore() { Object.assign(globalThis, saved); } };
  }
  const byMethod = since => Object.fromEntries([...new Set(requests.slice(since).map(request => request.method))].map(method => [method, requests.slice(since).filter(request => request.method === method).length]));
  // The app's list of Sessions, drawn as the app draws a row: the leading cell, the title and — for a row that is not blank, for
  // the app mounts a row's seats only then — what the plugin registered for the row's two seats.
  function List({ app, counts }) { counts.listDraws++; return h('div', { role: 'tree' }, Object.values(hookOf(app.rows)(value => value).byId).map(value => h(Row, { key: value.sessionId, app, value, counts }))); }
  function Row({ app, value, counts }) {
    counts.rowDraws++;
    const seat = name => app.entries(name).map(entry => { counts.partDraws++; return h(AppBoundary, { key: entry.options.id, name }, h(entry.component, propsFor(app, entry, { sessionId: value.sessionId }))); });
    return h('div', { role: 'treeitem', 'data-row-key': 'session:' + value.sessionId },
      h('span', { className: 'slot' }, value.blank ? null : seat('sidebar.session.row.leading')),
      h('span', { className: 'row_title' }, h('span', { className: 'row_travel' }, value.displayTitle)),
      value.blank ? null : seat('sidebar.session.row.trailing'));
  }
  // ---- What is counted, and what the owner's page is like ----
  // The Sessions of a page loaded as the owner's is: blank remote Sessions with an Agent, remote Sessions with a history and an
  // Agent, and the app's own. The owner's profile holds 109 Sessions in 18 workspaces (counted by folder, not read).
  const BLANK = +(process.env.PAGE_COST_BLANK || 30), AGENTED = +(process.env.PAGE_COST_AGENTED || 30), OWN = +(process.env.PAGE_COST_OWN || 50);
  const blankIds = Array.from({ length: BLANK }, (_, index) => 'b' + index), agentedIds = Array.from({ length: AGENTED }, (_, index) => 'a' + index), ownIds = Array.from({ length: OWN }, (_, index) => 'n' + index);
  const marked = BLANK + AGENTED, ALL = marked + OWN;
  const overview = (status = 'idle', extra = []) => [...blankIds, ...agentedIds, ...extra].map(sessionId => ({ sessionId, status, agent: 'claude' }));
  const remoteRow = sessionId => row(sessionId, { cwd: '/mirror/w1/' + sessionId, ...(blankIds.includes(sessionId) ? { blank: true } : {}) });
  const line = (t, name, value) => t.diagnostic(name + ' ' + JSON.stringify(value));
  // Loads the page as the app does, with the Host's streams kept open, and draws the list. The page's timers run on a moved clock unless told otherwise.
  async function started(t, { timers = true, backend, workspaces, streams } = {}) {
    let feed;
    const closing = () => { const stream = channel(); queueMicrotask(() => stream.end()); return stream; };
    answer('sessionActivityEvents', streams === 'closed' ? closing : () => (feed = channel()));
    answer('sessionActionEvents', streams === 'closed' ? closing : channel);
    answer('listWorkspaces', workspaces || { ok: true, workspaces: [{ id: 'w1', mirrorPath: '/mirror/w1', remotePath: '/work/app' }] });
    answer('sessionBackend', backend || (args => native(args.sessionId)));
    const time = timers ? clock() : null, counting = meter();
    const app = boot();
    const list = await mount(List, { app, counts: counting.counts });
    t.after(async () => { list.container.remove(); app.unload(); time?.restore(); counting.stop(); });
    return { app, time, counting, list, feed: () => feed };
  }
  // The app builds the list at start: the rows come one by one.
  async function listGrows(app, rows) {
    const byId = {};
    for (const value of rows) { byId[value.sessionId] = value; tells(() => app.rows.set({ byId: { ...byId } })); await pause(1); }
    return byId;
  }
  const atMost = (name, counts, limits) => { for (const [key, limit] of Object.entries(limits)) assert.ok(counts[key] <= limit, `${name}: ${key} is ${counts[key]}, at most ${limit}`); };
  const exactly = (name, counts, expected) => assert.deepEqual(Object.fromEntries(Object.keys(expected).map(key => [key, counts[key]])), expected, name);
  const total = asked => Object.values(byMethod(asked)).reduce((sum, value) => sum + value, 0);

  test('at start the page’s work is bounded: the list growing, the Host’s overview arriving, a minute with nothing open, a burst of events, the list drawn again and titles replaced — none of it makes the page search the document or call an observer; the Agent’s mark of each row with a history is drawn once, when the overview names its Agent, and is not drawn again when its status comes or goes', { timeout: 120_000 }, async t => {
    const page = await started(t);
    let mark = page.counting.at();
    await listGrows(page.app, [...blankIds, ...agentedIds, ...ownIds].map(remoteRow));
    const grown = page.counting.since(mark);
    line(t, 'rows appearing one by one, before the overview:', grown);
    // No Session is known to have an Agent yet: the seat of each row that has one draws nothing, and the page looks nothing up and watches nothing.
    exactly('no Session is known to have an Agent yet', grown, { marks: 0, searches: 0, observers: 0, listCallbacks: 0, rowCallbacks: 0 });
    assert.equal(document.querySelectorAll('[data-rssh-mark]').length, 0, 'no mark before the Host names an Agent');

    mark = page.counting.at();
    tells(() => page.feed().send({ type: 'snapshot', sessions: overview() })); await pause(15);
    const painted = page.counting.since(mark);
    line(t, 'the overview arrives:', { ...painted, marksInPage: document.querySelectorAll('[data-rssh-mark]').length, rowsWithAMark: agentedIds.length });
    // One mark for each Session with a history and an Agent: the Sidebar mounts a row's seats only for a row that is not blank, so the blank ones — which the app shows only while they are the current Session — get none.
    exactly('one mark for each Session with a history and an Agent', painted, { marks: AGENTED, searches: 0, observers: 0, listCallbacks: 0, rowCallbacks: 0 });
    assert.equal(document.querySelectorAll('[data-rssh-mark]').length, AGENTED, 'and no mark twice');
    for (const sessionId of agentedIds) assert.ok(document.querySelector(`[data-row-key="session:${sessionId}"] .slot [data-rssh-mark]`), 'the mark is drawn in the row\u2019s leading cell');
    for (const sessionId of blankIds) assert.equal(document.querySelector(`[data-row-key="session:${sessionId}"] [data-rssh-mark]`), null, 'a blank row has no seat, so no mark');

    mark = page.counting.at(); let asked = requests.length;
    await page.time.advance(60_000);
    const idle = { ...page.counting.since(mark), requests: total(asked) };
    line(t, 'a minute with nothing open and nothing changing:', { ...idle, timersAtSeconds: page.time.times() });
    // The Host's overview sends no heartbeat here, so its watch (45 s) runs out once and the stream is opened once more.
    exactly('a minute idle', idle, { marks: 0, searches: 0, rowCallbacks: 0, listCallbacks: 0, requests: 1 });
    assert.deepEqual(byMethod(asked), { sessionActivityEvents: 1 }, 'nothing is asked of the Host but the overview, once');

    mark = page.counting.at(); asked = requests.length;
    tells(() => { for (const sessionId of [...blankIds, ...agentedIds]) page.feed().send({ type: 'upsert', session: { sessionId, status: 'running', agent: 'claude' } }); }); await pause(30);
    const burst = { ...page.counting.since(mark), requests: total(asked) };
    line(t, 'a burst of one event per Session with an Agent:', { ...burst, statusesInPage: document.querySelectorAll('.rssh-session-agent-dot').length });
    // Each row with a history and a mark now shows the status at the corner of the same mark: the mark is not drawn again, and nothing is looked up.
    exactly('a burst of events', burst, { marks: 0, searches: 0, rowCallbacks: 0, listCallbacks: 0, requests: 0 });
    assert.equal(document.querySelectorAll('[data-rssh-mark]').length, AGENTED, 'the same marks');
    assert.equal(document.querySelectorAll('.rssh-session-agent-dot').length, AGENTED, 'a status at the corner of each');

    mark = page.counting.at(); asked = requests.length;
    // The app draws every row again, as it does when a workspace group is rebuilt.
    tells(() => page.app.rows.set(value => ({ byId: { ...value.byId } }))); await pause(15);
    const redrawn = { ...page.counting.since(mark), requests: total(asked) };
    line(t, 'the list drawn again with the same rows:', redrawn);
    exactly('the list drawn again', redrawn, { marks: 0, searches: 0, rowCallbacks: 0, listCallbacks: 0, requests: 0 });

    // The app replaces the title of every row that has a history, as it does when a title is mounted anew. (The titles are found before the count begins: the test\u2019s own lookups are counted too.)
    const titles = agentedIds.map(sessionId => document.querySelector(`[data-row-key="session:${sessionId}"] .row_title`));
    mark = page.counting.at();
    for (const old of titles) tells(() => old.replaceWith(old.cloneNode(true)));
    await pause(30);
    const retitled = page.counting.since(mark);
    line(t, 'the app replaces the title of every row with a history:', retitled);
    exactly('titles replaced', retitled, { marks: 0, searches: 0, rowCallbacks: 0, listCallbacks: 0 });
    assert.equal(document.querySelectorAll('[data-rssh-mark]').length, AGENTED, 'a mark for each Session with an Agent, and no more');
    mark = page.counting.at(); await pause(30);
    exactly('and then it is still', page.counting.since(mark), { marks: 0, searches: 0, rowCallbacks: 0, listCallbacks: 0 });
  });

  test('when the Host does not answer at start, the page asks again a bounded number of times in the first minute — and after it, no more than its backoff allows — and searches for and draws nothing meanwhile', async t => {
    const page = await started(t, { streams: 'closed', workspaces: failed('http_500', 'The Host is down'), backend: () => failed('http_503', 'The Host is away') });
    let asked = requests.length, mark = page.counting.at();
    await page.time.advance(60_000);
    const first = byMethod(asked), meanwhile = page.counting.since(mark);
    line(t, 'the first minute, the Host not answering:', { ...first, meanwhile });
    // The conversation is asked about again after 0.5, 1.5, 3.5, 7.5, 15.5 and 30.5 s, and once more just after the minute; then the page says it failed.
    assert.ok(first.sessionBackend >= 6 && first.sessionBackend <= 8, 'asked once and again a few times: ' + first.sessionBackend);
    assert.ok((first.listWorkspaces || 0) <= 1, 'the workspaces are asked for once');
    assert.ok((first.sessionActivityEvents || 0) <= 7 && (first.sessionActionEvents || 0) <= 9, 'each stream is opened again at a growing interval: ' + JSON.stringify(first));
    exactly('no mark is drawn meanwhile, and nothing is looked up or watched', meanwhile, { marks: 0, searches: 0, observers: 0, rowCallbacks: 0, listCallbacks: 0 });
    asked = requests.length;
    await page.time.advance(60_000);
    const second = byMethod(asked);
    line(t, 'the second minute:', second);
    assert.ok((second.sessionBackend || 0) <= 1, 'the last of those times falls just after the minute, and then the conversation is not asked about again');
    asked = requests.length; await page.time.advance(60_000);
    assert.equal(byMethod(asked).sessionBackend || 0, 0, 'in the third minute the conversation is not asked about at all');
    assert.equal(second.listWorkspaces || 0, 0, 'nor the workspaces');
    assert.ok((second.sessionActivityEvents || 0) <= 2 && (second.sessionActionEvents || 0) <= 4, 'the streams at their slowest retry: ' + JSON.stringify(second));
  });

  test('when the Host says the conversation is not there, the page asks again three times in the first seconds — and then not again for the rest of two minutes', async t => {
    const page = await started(t, { backend: () => failed('session_not_found', 'The session is not there') });
    await page.time.advance(10_000);
    const soon = byMethod(0);
    line(t, 'ten seconds, the conversation not found:', soon);
    assert.ok(soon.sessionBackend >= 4 && soon.sessionBackend <= 6, 'asked once, and again three times after 0.5, 1.5 and 3.5 s — for each time the page settled on the conversation at start: ' + soon.sessionBackend);
    const asked = requests.length;
    await page.time.advance(110_000);
    line(t, 'the next 110 seconds:', byMethod(asked));
    assert.equal(byMethod(asked).sessionBackend || 0, 0, 'and then not again');
  });

  test('when the Host refuses to say what the conversation is, the page asks once and shows the refusal', async t => {
    const page = await started(t, { backend: () => failed('request_forbidden', 'The Host refused') });
    await page.time.advance(120_000);
    line(t, 'two minutes, the conversation refused:', byMethod(0));
    assert.ok(byMethod(0).sessionBackend <= 2, 'a refusal is an answer: it is not asked for again');
  });

  test('a turn the plugin did not record, running in a remote conversation that is open and idle: for each change the page asks the Host once about the conversation, searches nothing, watches nothing and starts nothing', async t => {
    host({ s1: bound('s1') });
    const page = await started(t, { timers: false, backend: args => (args.sessionId === 's1' ? bound('s1') : native(args.sessionId)) });
    await listGrows(page.app, [row('s1', { cwd: '/mirror/w1/s1', displayTitle: 'A remote conversation' }), ...agentedIds.map(remoteRow), ...blankIds.map(remoteRow)]);
    tells(() => page.feed().send({ type: 'snapshot', sessions: overview('idle', ['s1']) })); await pause(15);
    const conversation = await openConversation(page.app, 's1');
    assert.equal(conversation.state(), 'plugin', 'the plugin’s page shows the remote conversation');
    let mark = page.counting.at(), asked = requests.length;
    // The turn's steps, as the app and the Host show them: the Session's title and status change, and the plugin's recorder records a turn.
    const STEPS = 32;
    for (let n = 1; n <= STEPS; n++) {
      tells(() => {
        page.app.rows.set(value => ({ byId: { ...value.byId, s1: { ...value.byId.s1, displayTitle: 'A remote conversation, step ' + n } } }));
        page.app.projection('s1', 'remoteSshRecordedTurns', { remote: true, turns: n });
        page.feed().send({ type: 'upsert', session: { sessionId: 's1', status: n % 2 ? 'running' : 'waiting', agent: 'claude' } });
      });
      await pause(6);
    }
    const turn = { ...page.counting.since(mark), requests: byMethod(asked) };
    line(t, STEPS + ' steps of a turn the plugin did not record:', turn);
    // The row's mark stays in place while its status changes at each step, and the page looks nothing up and watches nothing: the test's own lookups (drawn, below) are the only searches, and there are few.
    exactly('a turn in a remote conversation', turn, { marks: 0, rowCallbacks: 0, listCallbacks: 0, searches: 0 });
    assert.equal(turn.requests.sessionBackend, STEPS, 'the Host is asked about the conversation once for each change of what is recorded');
    assert.deepEqual(Object.keys(turn.requests), ['sessionBackend'], 'and nothing else is asked: no Agent is started, resumed or prompted');
    assert.equal(conversation.state(), 'plugin', 'and the page stays the plugin’s');
  });
}
