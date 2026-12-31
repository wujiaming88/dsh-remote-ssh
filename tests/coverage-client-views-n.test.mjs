import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('coverage-client-views-n.test.mjs');

import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// The files of a conversation's remote workspace (src/client/files.js), used as a person uses them: rows clicked, text
// edited, a file chosen for upload, a file downloaded into a place chosen first, a tab closed — drawn into a real DOM, with
// every request carried by the client's own `api()` to a stand-in for the Host's API that answers from a table each test writes.
// What is looked at is what is drawn at each step, what is asked of the Host, and what closing the tab does. What is not real
// here is what surrounds the page in the app — the window and its styles, DSH's locale — and the Host itself. This DOM lays
// nothing out and draws no picture: the one call the page makes to scroll a line into view is recorded in its place, and an
// image is told it failed to load by the test, as a browser would tell it.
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
  test('the files of a remote workspace are used as a person uses them, rendered into a page', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs DSH_NODE_EXECUTABLE (the DSH\'s Electron) and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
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
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDialogElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'CustomEvent', 'MutationObserver', 'getComputedStyle', 'DOMParser']) {
    if (dom.window[key] !== undefined) Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  }
  // A loader's clock asks the page for one frame when a loader is drawn (ongoing-loader-clock.js); jsdom paints none,
  // and no test here needs one painted, so the request is answered with a frame that never runs.
  globalThis.requestAnimationFrame ??= () => 1;
  globalThis.cancelAnimationFrame ??= () => {};
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // The overwrite dialog opens as a modal dialog of the browser; this DOM has none, and its controls are in the document
  // either way, so the call is made to do nothing.
  for (const name of ['showModal', 'close']) dom.window.HTMLDialogElement.prototype[name] = function () {};
  // This DOM lays nothing out: the one call the page makes to bring a line into view is recorded, in its place.
  const scrolledIntoView = [];
  dom.window.Element.prototype.scrollIntoView = function (options) { scrolledIntoView.push([this, options]); };

  // ---- The Host's answers ----
  // Each request the page makes is answered from `answers` (its method → an answer, or a function) and is kept.
  const requests = [];
  let answers = {};
  const HTTP_BASE = '/remote-ssh/v3';
  const downloads = [];
  globalThis.fetch = async (url, init = {}) => {
    const address = String(url);
    // A file the page reads for a download is answered by what the test prepared for it (below, under "A download").
    if (address.startsWith(HTTP_BASE + '/session-download')) {
      requests.push({ method: 'session-download', url: address, args: {}, signal: init.signal });
      const next = downloads.shift(); if (!next) throw new Error('No answer was prepared for this download');
      next.body?.watch(init.signal);
      return next;
    }
    const method = address.slice(address.lastIndexOf('/') + 1); const body = init.body ? JSON.parse(init.body) : {};
    requests.push({ method, args: body, signal: init.signal });
    const answer = answers[method]; const value = typeof answer === 'function' ? await answer(body, init) : answer;
    if (value instanceof Error) throw value;
    const { status = 200 } = value && typeof value === 'object' && 'response' in value ? value.response : {};
    return { ok: status >= 200 && status < 300, status, headers: { get: () => 'application/json' }, json: async () => value && typeof value === 'object' && 'response' in value ? value.answer : value };
  };
  const answer = (method, value) => { answers[method] = value; };

  // ---- Transfers ----
  // A file moves through XMLHttpRequest, as the page sends it and reads it. This stand-in is what the browser is to
  // this page: a test tells it how far the bytes have got (`progress`, in the browser's own count) and how the request
  // ends (`answer` with a status and a response, `fail` for a connection that broke, or the page's own `abort`).
  const transfers = [];
  class FakeXMLHttpRequest {
    constructor() { this.upload = {}; this.headers = {}; transfers.push(this); }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(name, value) { this.headers[name] = value; }
    send(body) { this.body = body; }
    abort() { this.aborted = true; this.onabort?.({ type: 'abort' }); }
    progress(loaded, total) { const event = { loaded, total }; this.upload.onprogress?.(event); this.onprogress?.(event); }
    answer(status, response) { this.status = status; this.response = response; this.onload?.({ type: 'load' }); }
    fail() { this.onerror?.({ type: 'error' }); }
  }
  globalThis.XMLHttpRequest = FakeXMLHttpRequest;
  // A file saved by the page: the address the browser is given for it, and what that address holds.
  const saved = []; let addresses = 0;
  URL.createObjectURL = blob => { const url = 'blob:fixture/' + ++addresses; saved.push({ url, blob }); return url; };
  URL.revokeObjectURL = url => { const item = saved.find(item => item.url === url); if (item) item.revoked = true; };
  dom.window.HTMLAnchorElement.prototype.click = function () { Object.assign(saved.find(item => item.url === this.href) || {}, { name: this.download, clicked: true }); };
  const downloadButton = page => page.control(t('agents.download'));
  const asked = method => requests.filter(request => request.method === method).map(request => request.args);
  const fetched = () => requests.filter(request => request.method === 'session-download').length;

  // ---- A download ----
  // Where the browser offers its own dialog for where to save (`showSaveFilePicker`), a test puts a stand-in in its place: it
  // records that it was asked and with which name, and answers with a handle for the file the person chose. The writable the page
  // is given records what is done to that file on `disk`, the files that exist where the person saves: `write` holds a part back
  // while `gate` is set, as a slow disk would; `close` puts the file in place over what was there of that name; `abort` leaves what
  // was there. `offerSavePicker` takes what the dialog does: a handle (by default one named as suggested), an error it fails
  // with, or a function of the suggested name that returns either.
  const bytes = text => new TextEncoder().encode(text);
  const concat = parts => { const out = new Uint8Array(parts.reduce((size, part) => size + part.byteLength, 0)); let at = 0; for (const part of parts) { out.set(part, at); at += part.byteLength; } return out; };
  const disk = new Map(), picks = [], writables = [];
  class FakeWritable {
    constructor(name) { this.name = name; this.parts = []; this.closed = false; this.aborted = false; this.gate = null; this.failure = null; writables.push(this); }
    async write(part) { if (this.gate) await this.gate.promise; if (this.failure) throw this.failure; this.parts.push(part.slice()); }
    async close() { this.closed = true; disk.set(this.name, concat(this.parts)); }
    async abort() { this.aborted = true; }
  }
  function offerSavePicker(respond = name => ({ name })) {
    window.showSaveFilePicker = options => {
      picks.push({ name: options.suggestedName });
      return Promise.resolve().then(() => typeof respond === 'function' ? respond(options.suggestedName) : respond).then(chosen => {
        if (chosen instanceof Error) throw chosen;
        // A handle may bring the `createWritable` a test wrote for it; one that brings none writes to a file of the disk above.
        return chosen.createWritable ? chosen : { name: chosen.name, createWritable: async () => new FakeWritable(chosen.name) };
      });
    };
  }
  // What the browser's fetch gives the page for a download: the length the Host states in its headers, and a body the test hands
  // over part by part — `send` for what the Host sends next, `end` for the end of the answer, `fail` for a connection that
  // broke — which is read one part at a time, as the page reads it, and no further once the page stops reading.
  class FakeAnswer {
    constructor(length) { this.length = length; this.parts = []; this.waiting = []; this.reads = 0; this.ended = false; this.failure = null; this.cancelled = false; }
    // As the browser does when the page stops a request: what is still to be read fails from then on.
    watch(signal) { signal?.addEventListener('abort', () => this.fail(signal.reason)); }
    getReader() {
      const answer = this;
      return { read() {
        answer.reads++;
        if (!answer.failure && answer.parts.length) return Promise.resolve({ value: answer.parts.shift(), done: false });
        return new Promise((resolve, reject) => { answer.failure ? reject(answer.failure) : answer.ended ? resolve({ done: true }) : answer.waiting.push({ resolve, reject }); });
      }, async cancel() { answer.cancelled = true; answer.end(); } };
    }
    send(...parts) { this.parts.push(...parts); if (this.waiting.length && this.parts.length) this.waiting.shift().resolve({ value: this.parts.shift(), done: false }); }
    end() { this.ended = true; for (const waiting of this.waiting.splice(0)) waiting.resolve({ done: true }); }
    fail(error) { this.failure = error; for (const waiting of this.waiting.splice(0)) waiting.reject(error); }
  }
  // What the next download is answered with: the Host states `length` (the file and its receipt; none when null) and sends
  // what the test hands over; or it refuses before any byte with `status` and `value`.
  const willSend = length => { const answer = new FakeAnswer(length); downloads.push({ ok: true, status: 200, headers: { get: name => name === 'content-length' && length !== null ? String(length) : null }, body: answer }); return answer; };
  const willRefuse = (status, value) => downloads.push({ ok: false, status, headers: { get: () => 'application/json' }, json: async () => value });
  const receipt = value => bytes(JSON.stringify(value).padEnd(TRANSFER_RECEIPT_BYTES - 1) + '\n');
  const progress = page => [$('progress', page.container)?.value ?? null, $('.rssh-files-transfer-counts', page.container)?.textContent ?? null];
  beforeEach(() => { requests.length = 0; answers = {}; scrolledIntoView.length = 0; transfers.length = 0; saved.length = 0; downloads.length = 0; picks.length = 0; writables.length = 0; disk.clear(); delete window.showSaveFilePicker; window.localStorage.removeItem('remote-acp.filesSplit.v1'); });
  const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { flushSync } = await import('react-dom');
  const { act } = await import('react');
  const { ui, locale } = await import('../src/client/shared.js');
  const { HTTP_BASE: BASE, TRANSFER_RECEIPT_BYTES } = await import('../lib/protocol.js');
  const { RemoteFilesSidebar, assertFileCloseAllowed, remoteFileUrl, messages: fileMessages } = await import('../src/client/files.js');
  const { messages: searchMessages } = await import('../src/client/files-search.js');
  const { messages: gitMessages } = await import('../src/client/files-git.js');
  const { messages: workspaceFlowMessages } = await import('../src/client/workspaces.js');
  const { createMenuService } = await import('./helpers/context-menu.mjs');
  const { pathMenuActions, pathMenuPage, pathMenuTarget } = await import('../src/client/workspace-path-menu.js');
  const { showComposer, composerState } = await import('../src/client/draft-bridge.js');
  // The plugin's words as the app shows them in Chinese, from the shipped tables; what is looked at is structure and behaviour.
  const { default: baseMessages } = await import('../src/client/zh.js');
  const table = { ...baseMessages, ...fileMessages.zh, ...searchMessages.zh, ...gitMessages.zh, ...workspaceFlowMessages.zh };
  locale.t = (key, params = {}) => (table[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
  const t = locale.t;

  // ---- Using the page ----
  // A page holding one part: its own root in its own element of the body, taken away when the test unmounts it.
  async function mount(element, props) {
    const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
    const draw = (component, nextProps) => React.isValidElement(component) ? component : React.createElement(component, nextProps);
    await act(async () => { drawNow(() => root.render(draw(element, props))); await sleep(5); });
    return { container, root,
      rerender: async (next, nextProps) => { await act(async () => { drawNow(() => root.render(draw(next, nextProps))); await sleep(5); }); },
      unmount: async () => { await act(async () => { root.unmount(); }); container.remove(); } };
  }
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  // A page is drawn at once, within its scope, so that what follows its drawing — its effects, the cleanups of what it replaces —
  // happens while the scope is open. (Left to the end of the scope, React 18 reports the work it then drains itself as if it were
  // done outside a scope.)
  const drawNow = draw => { flushSync(draw); };
  // An answer the test itself gives the page — a request it was holding open until now — is given within React's scope, as the Host's arrive.
  const answered = async give => { await act(async () => { give(); await sleep(15); }); };
  // Long enough for a request to be answered and the page to draw what came back.
  const settle = async (ms = 15) => { await act(async () => { await sleep(ms); }); };
  async function use(element, event) { await act(async () => { element.dispatchEvent(event); }); }
  const clickOn = element => use(element, new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  // A pointer drag of the file list's separator: this DOM has no PointerEvent of its own, so the event is a mouse
  // event of the pointer's kind, with the pointer id and client position a browser would give it.
  const pointerOn = (element, type, { clientY = 0, pointerId = 1, button = 0 } = {}) => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, button, clientY });
    Object.defineProperty(event, 'pointerId', { value: pointerId });
    return use(element, event);
  };
  const keyOn = (element, key) => use(element, new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  // A click whose immediate effect is looked at: `see` is read as soon as the event has been dispatched, before anything the
  // click started can have run on its own — so it shows what the click itself did.
  async function clickNow(element, see) { let seen; await act(async () => { element.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })); seen = see(); }); return seen; }
  // A value typed into a controlled field as a browser does: through the field's own value, then the input event.
  async function typeInto(field, value) {
    await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(field, value); field.dispatchEvent(new window.Event('input', { bubbles: true })); });
  }
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const text = (selector, root) => $(selector, root).textContent;

  // The files tab of one conversation, as the app mounts it: told which Session it is for, which tab and navigation it shows, and —
  // as the app hands every plugin's component — the bindings of its context-menu service. A test that looks at the menu hands its own
  // stand-in for that service in (`menus`); every other page has one that is never used.
  const appMenus = createMenuService();
  const Files = props => React.createElement(RemoteFilesSidebar, { useContextMenu: appMenus.useContextMenu, ...props });
  async function openFiles(props = {}) {
    const navigation = { revision: 1, params: {} }, menus = props.menus || createMenuService();
    const page = await mount(Files, { sessionId: 's1', useTabInfo: () => ({ tab: { id: 'files', navigation } }), useContextMenu: menus.useContextMenu, ...props });
    const files = () => page.container.querySelector('section.rssh-session-files');
    return { ...page, navigation, files, menus,
      rows: () => $$('.rssh-files-row', page.container),
      row: name => $$('.rssh-files-row', page.container).find(row => row.title === name),
      footer: () => $('.rssh-files-footer', page.container)?.textContent ?? '',
      alert: () => $('.rssh-files-feedback > span', page.container)?.textContent ?? '',
      notice: () => $('.rssh-files-notice', page.container) ?? null,
      editor: () => $('textarea.rssh-file-editor', page.container),
      meta: () => $('.rssh-files-document-meta', page.container)?.textContent ?? '',
      // A control by the name it is known by — its label for assistive technology, or its visible words.
      control: label => $$('button', page.container).find(button => button.getAttribute('aria-label') === label || button.textContent.trim() === label),
      tab: label => $$('[role="tab"]', page.container).find(button => button.textContent.trim() === label),
    };
  }
  // Closing the tab as the app does: the plugin's close handler is asked first, and a refusal keeps the tab.
  // (What closing makes the page say is a state update, made within React's scope for tests; a refusal is passed on to the caller.)
  function closeTab(page) { let closed = 'closed'; act(() => { assertFileCloseAllowed('s1', { id: 'files' }); }); return closed; }
  const entry = (name, type, size) => ({ name, type, ...(size === undefined ? {} : { size }) });
  const listing = (entries, path = '') => ({ ok: true, remotePath: '/home/me/proj' + (path && path !== '.' ? '/' + path : ''), entries });
  const readFile = (content, extra = {}) => ({ ok: true, remotePath: '/home/me/proj/a.txt', content, version: 'sha256:1', size: content.length, ...extra });

  test('the files of the workspace are asked for at its root, and nothing is drawn as a file until the Host has answered; then each entry is a row naming itself, with the mark of its kind and no size, and where the Host said the workspace is heads the page', async () => {
    const pending = deferred();
    answer('sessionFiles', () => pending.promise);
    const page = await openFiles();
    try {
      assert.deepEqual(asked('sessionFiles'), [{ sessionId: 's1', action: 'list', path: '.' }], 'the root of the workspace is listed for this conversation');
      assert.equal(page.files().getAttribute('aria-label'), t('agents.filesTitle'));
      assert.equal(page.files().getAttribute('aria-busy'), 'true');
      assert.equal($('.rssh-files-tree', page.container), null, 'no list before there is anything to list');
      assert.equal($('.rssh-files-empty span.rssh-native-spinner', page.container)?.getAttribute('data-state'), 'ongoing', 'that it is loading is what is shown');
      assert.equal(text('.rssh-files-empty p', page.container), t('agents.loading'));
      assert.equal(page.footer(), t('agents.loading'));
      assert.equal(page.alert(), '');

      await answered(() => pending.resolve(listing([entry('src', 'directory', 4096), entry('README.md', 'file', 1536), entry('app.js', 'file', 20480), entry('link', 'symlink')])));
      assert.equal(page.files().getAttribute('aria-busy'), 'false');
      assert.equal($('.rssh-files-empty', page.container), null);
      const rows = page.rows();
      // The Host listed the files in the order of their bytes; the tree draws them in natural order, whatever their case.
      assert.deepEqual(rows.map(row => [row.title, text('.rssh-files-name', row)]), [['src', 'src'], ['app.js', 'app.js'], ['link', 'link'], ['README.md', 'README.md']], 'each row is named for its entry, by its path in the workspace');
      assert.deepEqual(rows.map(row => row.getAttribute('aria-expanded')), ['false', null, null, null], 'a folder says whether it is open, as it is closed here');
      assert.equal($$('.rssh-files-size', page.container).length, 0, 'and no row shows a size: a tree names its entries');
      assert.equal(text('.rssh-files-glyph svg text', rows[1]), 'JS', 'a file is shown with the mark of its type');
      assert.equal(text('.rssh-files-glyph svg text', rows[3]), 'M\u2193');
      assert.equal($('svg text', rows[0]), null, 'a folder is a folder');
      assert.equal($('.rssh-files-tree', page.container).getAttribute('aria-label'), t('agents.filesTitle'));
      assert.equal(page.footer(), '', 'nothing is counted: the tree shows what there is');
      // With a tree there is no way up and no way back to a root that is always shown.
      assert.equal(page.control(t('files.root')), undefined); assert.equal(page.control(t('agents.parent')), undefined);
      const path = $('.rssh-files-path', page.container);
      assert.equal(text('.rssh-files-root-label', path.parentElement), t('files.root'));
      assert.deepEqual([path.getAttribute('aria-current'), path.getAttribute('title'), text('.rssh-files-path-parent', path), text('.rssh-files-path-leaf', path)], ['page', '/home/me/proj', '/home/me/', 'proj'], 'where the Host said the workspace is, with its whole path for whoever rests on it');
      assert.equal(page.tab(t('files.view.files')).getAttribute('aria-selected'), 'true');
      assert.equal(page.tab(t('files.view.search')).getAttribute('aria-selected'), 'false');
      assert.doesNotMatch(page.files().textContent, /undefined|null|NaN/, 'nothing is drawn that the Host did not say');
    } finally { await page.unmount(); }
  });

  test('an empty workspace is said to be empty, and one the Host cut short says so at the end of the tree instead of a count', async () => {
    answer('sessionFiles', () => listing([]));
    const page = await openFiles();
    try {
      await settle();
      assert.equal($('.rssh-files-tree', page.container), null);
      assert.equal(text('.rssh-files-empty p', page.container), '空目录');
      assert.equal(page.footer(), '', 'nothing is counted');
      assert.equal($('.rssh-files-empty .rssh-native-spinner', page.container), null, 'nothing is loading any more');
      assert.ok($('.rssh-files-empty svg', page.container), 'an empty folder is shown as a folder');
      answer('sessionFiles', () => ({ ...listing([entry('only', 'file', 1)]), truncated: true }));
      await clickOn(page.control(t('agents.refresh'))); await settle();
      assert.equal(page.rows().length, 1);
      assert.deepEqual($$('.rssh-files-note', page.container).map(note => [note.getAttribute('data-note'), note.textContent]), [['truncated', '条目太多，只显示了一部分。']], 'said in a line at the end of the tree, with no number made up');
      assert.equal(page.footer(), '', 'a count would claim to be the whole directory');
      await page.unmount();
    } catch (error) { await page.unmount().catch(() => {}); throw error; }
    // An empty directory reached from its parent.
    answer('sessionFiles', args => args.path === 'empty' ? listing([], 'empty') : listing([entry('empty', 'directory')]));
    const inner = await openFiles();
    try {
      await settle(); await clickOn(inner.row('empty')); await settle();
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's1', action: 'list', path: 'empty' }, 'the folder is opened where it is, and its entries are asked for');
      assert.equal($('.rssh-files-empty p', inner.container), null, 'the tree stays: the folder is one of its rows');
      assert.equal(inner.row('empty').getAttribute('aria-expanded'), 'true');
      assert.deepEqual($$('.rssh-files-note', inner.container).map(note => [note.getAttribute('data-note'), note.textContent, note.getAttribute('role')]), [['empty', '空目录', 'status']], 'and a line under it says that it is empty');
      assert.equal(text('.rssh-files-path-leaf', inner.container), 'proj', 'the page still heads with where the workspace is');
    } finally { await inner.unmount(); }
  });

  test('a folder opens and closes in place, its entries drawn under it and read once; the page keeps heading with where the workspace is, and refreshing reads again the root and every folder that is open', async () => {
    const tree = {
      '.': listing([entry('src', 'directory')]),
      src: { ok: true, remotePath: '/home/me/proj/src', entries: [entry('a.txt', 'file', 12), entry('app', 'directory')] },
      'src/app': { ok: true, remotePath: '/home/me/proj/src/app', entries: [] },
    };
    answer('sessionFiles', args => tree[args.path] || { ok: false, error: 'No such directory' });
    const page = await openFiles();
    // How a row's folder is drawn: by the shapes of its icon, which differ between a folder closed and one open.
    const glyph = row => $('svg', row)?.innerHTML;
    try {
      await settle();
      const closed = glyph(page.row('src'));
      await clickOn(page.row('src')); await settle();
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's1', action: 'list', path: 'src' }, 'a folder is listed, not read');
      assert.deepEqual(page.rows().map(row => [row.title, row.getAttribute('aria-expanded')]), [['src', 'true'], ['src/app', 'false'], ['src/a.txt', null]], 'its entries are drawn under it, folders first, by their path in the workspace');
      assert.deepEqual(page.rows().map(row => row.style.getPropertyValue('--rssh-files-depth')), ['0', '1', '1'], 'each at the depth of its folder');
      assert.notEqual(glyph(page.row('src')), closed, 'and it is drawn as an open folder');
      assert.equal($('.rssh-files-path', page.container).getAttribute('title'), '/home/me/proj', 'the page heads with where the workspace is, wherever in it the person looks');
      // Closing it, and opening it again: in place both times, and nothing is listed anew.
      const askedBefore = asked('sessionFiles').length;
      await clickOn(page.row('src')); await settle();
      assert.deepEqual(page.rows().map(row => row.title), ['src'], 'it closes in place');
      await clickOn(page.row('src')); await settle();
      assert.deepEqual(page.rows().map(row => row.title), ['src', 'src/app', 'src/a.txt']);
      assert.equal(asked('sessionFiles').length, askedBefore, 'with its entries as they were read');
      // An empty folder under it says so in a line of its own.
      await clickOn(page.row('src/app')); await settle();
      assert.equal($('.rssh-files-note[data-note="empty"]', page.container).textContent, '空目录');
      // Refreshing reads again what the tree shows: the root and every folder that is open, their rows staying meanwhile.
      await clickOn(page.control(t('agents.refresh'))); await settle();
      assert.deepEqual(asked('sessionFiles').slice(-3).map(args => [args.action, args.path]), [['list', '.'], ['list', 'src'], ['list', 'src/app']]);
      assert.deepEqual(page.rows().map(row => row.title), ['src', 'src/app', 'src/a.txt']);
      assert.equal(page.alert(), '');
    } finally { await page.unmount(); }
  });

  test('a file is opened from its row into the view below the tree, with what the Host read, its size and a download link of the plugin\u2019s own; the tree stays, marks the file open, and gives the page back when the file is closed', async () => {
    answer('sessionFiles', args => args.action === 'read' ? readFile('first line\nsecond line\n', { size: 24 }) : listing([entry('notes.txt', 'file', 24), entry('src', 'directory')]));
    const page = await openFiles();
    try {
      await settle();
      await clickOn(page.row('notes.txt')); await settle();
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's1', action: 'read', path: 'notes.txt' });
      const editor = page.editor();
      assert.ok(editor, 'a text file is an editor'); assert.equal(editor.value, 'first line\nsecond line\n'); assert.equal(editor.getAttribute('aria-label'), 'notes.txt');
      assert.equal(editor.readOnly, false); assert.equal($('.rssh-files-code-preview', page.container), null, 'plain text is not drawn as code');
      assert.equal(page.meta(), '24 B', 'the size the Host reported'); assert.equal(page.footer(), t('files.saved'));
      assert.deepEqual([text('.rssh-files-document-path', page.container), $('.rssh-files-document-path', page.container).getAttribute('title')], ['notes.txt', '/home/me/proj/a.txt'], 'the document names the file, and where the Host said it is');
      // The tree stays on the page with the file, which is the current row of it.
      assert.deepEqual(page.rows().map(row => [row.title, row.getAttribute('aria-current')]), [['src', null], ['notes.txt', 'page']]);
      assert.equal($('.rssh-files-body', page.container).getAttribute('data-document'), '');
      assert.equal($('.rssh-files-tree', page.container) !== null, true);
      const download = page.control(t('agents.download'));
      assert.equal(download.tagName, 'BUTTON'); assert.equal(download.disabled, false); assert.equal(download.title, t('agents.download'));
      assert.equal(remoteFileUrl('s1', 'notes.txt', false), BASE + '/session-download?sessionId=s1&path=notes.txt');
      assert.equal(remoteFileUrl('s1', 'src/a b.txt', true), BASE + '/session-download?sessionId=s1&path=src%2Fa%20b.txt&inline=1', 'a path is carried whole, and inline only when asked');
      assert.equal(page.control(t('acp.saveFile')).disabled, true, 'nothing to save yet'); assert.equal(page.control(t('acp.discardFile')), undefined);
      assert.equal(page.control(t('files.preview')), undefined, 'plain text has no second way to be shown');
      // The file leaves the view by its own control: the tree has the page to itself again, and nothing is asked of the Host.
      const askedBefore = asked('sessionFiles').length;
      await clickOn(page.control(t('files.closeFile'))); await settle();
      assert.equal(page.editor(), null); assert.equal($('.rssh-file-document', page.container), null); assert.equal($('.rssh-files-body', page.container).getAttribute('data-document'), null);
      assert.deepEqual(page.rows().map(row => [row.title, row.getAttribute('aria-current')]), [['src', null], ['notes.txt', null]]);
      assert.equal(asked('sessionFiles').length, askedBefore);
      // Opening it again, then refreshing: the open file is read again, and the root is listed again for the tree, its rows staying.
      await clickOn(page.row('notes.txt')); await settle();
      await clickOn(page.control(t('agents.refresh'))); await settle();
      assert.deepEqual(asked('sessionFiles').slice(-2).map(args => [args.action, args.path]), [['read', 'notes.txt'], ['list', '.']]);
      assert.deepEqual(page.rows().map(row => row.title), ['src', 'notes.txt'], 'the rows already drawn stay while the root is read again');
    } finally { await page.unmount(); }
  });

  test('the tree and the open file are resized by dragging the bar between them or from the keyboard, reset by double-click, and the chosen share is kept for the next visit', async () => {
    answer('sessionFiles', args => args.action === 'read' ? readFile('one\ntwo\n') : listing([entry('notes.txt', 'file', 8)]));
    const page = await openFiles();
    let mounted = true;
    try {
      await settle();
      assert.equal($('.rssh-files-splitter', page.container), null, 'no file is open, so there is no bar');
      await clickOn(page.row('notes.txt')); await settle();
      const body = $('.rssh-files-body', page.container);
      const bar = $('.rssh-files-splitter', page.container);
      assert.ok(bar, 'a file is open, so the bar is between it and the tree');
      assert.deepEqual([bar.getAttribute('role'), bar.getAttribute('aria-orientation'), bar.tabIndex], ['separator', 'horizontal', 0]);
      assert.equal(bar.getAttribute('aria-label'), t('files.splitLabel'));
      assert.equal(bar.getAttribute('title'), t('files.splitHint'));
      assert.deepEqual(['aria-valuemin', 'aria-valuemax', 'aria-valuenow'].map(name => bar.getAttribute(name)), ['20', '80', '40']);
      assert.deepEqual(['--rssh-files-list-grow', '--rssh-files-document-grow'].map(name => body.style.getPropertyValue(name)), ['0.4', '0.6'], 'two parts of the tree to three of the file until changed');
      // This DOM lays nothing out: the page is told the body's rectangle, as a browser would.
      body.getBoundingClientRect = () => ({ top: 100, height: 400, bottom: 500, left: 0, right: 300, width: 300, x: 0, y: 100 });
      let captured = null, released = null;
      bar.setPointerCapture = id => { captured = id; };
      bar.releasePointerCapture = id => { released = id; };
      await pointerOn(bar, 'pointerdown', { clientY: 200, pointerId: 7, button: 2 }); await settle();
      assert.equal(bar.getAttribute('data-dragging'), null, 'another button does not start a drag');
      await pointerOn(bar, 'pointerdown', { clientY: 200, pointerId: 7 }); await settle();
      assert.equal(bar.getAttribute('data-dragging'), 'true');
      assert.equal(captured, 7, 'the pointer is captured for the drag');
      await pointerOn(bar, 'pointermove', { clientY: 300, pointerId: 7 }); await settle();
      assert.deepEqual(['--rssh-files-list-grow', '--rssh-files-document-grow'].map(name => body.style.getPropertyValue(name)), ['0.5', '0.5']);
      assert.equal(bar.getAttribute('aria-valuenow'), '50');
      await pointerOn(bar, 'pointermove', { clientY: 9999, pointerId: 7 }); await settle();
      assert.deepEqual(['--rssh-files-list-grow', '--rssh-files-document-grow'].map(name => body.style.getPropertyValue(name)), ['0.8', '0.2'], 'the tree cannot take the whole body');
      await pointerOn(bar, 'pointermove', { clientY: -9999, pointerId: 7 }); await settle();
      assert.deepEqual(['--rssh-files-list-grow', '--rssh-files-document-grow'].map(name => body.style.getPropertyValue(name)), ['0.2', '0.8'], 'nor can the open file');
      await pointerOn(bar, 'pointermove', { clientY: 300, pointerId: 7 }); await settle();
      assert.equal(window.localStorage.getItem('remote-acp.filesSplit.v1'), null, 'nothing is stored until the drag ends');
      await pointerOn(bar, 'pointerup', { clientY: 300, pointerId: 7 }); await settle();
      assert.equal(bar.getAttribute('data-dragging'), null);
      assert.equal(released, 7, 'the pointer is released at the end');
      assert.equal(window.localStorage.getItem('remote-acp.filesSplit.v1'), '0.5');
      await pointerOn(bar, 'pointermove', { clientY: 500, pointerId: 7 }); await settle();
      assert.equal(body.style.getPropertyValue('--rssh-files-list-grow'), '0.5', 'a drag that has ended changes nothing');
      // Keyboard: arrows move the bar, Home and End reach the bounds, and other keys leave it alone.
      await keyOn(bar, 'Home'); await settle(); assert.equal(bar.getAttribute('aria-valuenow'), '20');
      await keyOn(bar, 'End'); await settle(); assert.equal(bar.getAttribute('aria-valuenow'), '80');
      await keyOn(bar, 'ArrowUp'); await settle(); assert.equal(bar.getAttribute('aria-valuenow'), '75');
      await keyOn(bar, 'ArrowDown'); await settle(); assert.equal(bar.getAttribute('aria-valuenow'), '80');
      await keyOn(bar, 'ArrowLeft'); await settle(); assert.equal(bar.getAttribute('aria-valuenow'), '80');
      assert.equal(window.localStorage.getItem('remote-acp.filesSplit.v1'), '0.8');
      // Double-click puts it back to two parts to three.
      await use(bar, new window.MouseEvent('dblclick', { bubbles: true, cancelable: true })); await settle();
      assert.deepEqual([body.style.getPropertyValue('--rssh-files-list-grow'), bar.getAttribute('aria-valuenow')], ['0.4', '40']);
      // Closing the file removes the bar; opening another keeps the share chosen for the visit.
      await clickOn(page.control(t('files.closeFile'))); await settle();
      assert.equal($('.rssh-files-splitter', page.container), null);
      assert.equal($('.rssh-file-document', page.container), null);
      await clickOn(page.row('notes.txt')); await settle();
      const again = $('.rssh-files-splitter', page.container);
      await pointerOn(again, 'pointerdown', { clientY: 200, pointerId: 8 });
      await pointerOn(again, 'pointermove', { clientY: 340, pointerId: 8 });
      await pointerOn(again, 'pointerup', { clientY: 340, pointerId: 8 });
      await settle();
      assert.equal(body.style.getPropertyValue('--rssh-files-list-grow'), '0.6');
      await page.unmount(); mounted = false;
      const restored = await openFiles();
      try {
        await settle();
        await clickOn(restored.row('notes.txt')); await settle();
        assert.equal($('.rssh-files-body', restored.container).style.getPropertyValue('--rssh-files-list-grow'), '0.6', 'the chosen share is used again on the next visit');
      } finally { await restored.unmount(); }
    } finally { if (mounted) await page.unmount(); }
  });

  test('what is typed is the person\u2019s until it is saved: it is called unsaved, keeps its file from being read again and the tab from closing while the tree and the other views stay open, and is saved with the version that was read', async () => {
    const writing = deferred();
    answer('sessionFiles', args => args.action === 'write' ? writing.promise : args.action === 'read' ? readFile('original') : listing([entry('a.txt', 'file', 8)]));
    const page = await openFiles();
    try {
      await settle(); await clickOn(page.row('a.txt')); await settle();
      // Leaving the page with unsaved edits is the browser's own question to ask.
      const leaving = () => { const event = new window.Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };
      assert.equal(leaving(), false, 'nothing is unsaved');
      await typeInto(page.editor(), 'edited');
      assert.equal(page.editor().value, 'edited');
      assert.equal(page.meta(), t('files.modified')); assert.equal(page.footer(), t('files.modified'));
      assert.equal(leaving(), true, 'the browser is asked to confirm leaving');
      // The edit belongs to its file: reading that file again, and a transfer, wait for it; the tree and the other views do not.
      for (const label of [t('agents.refresh'), t('agents.upload')]) assert.equal(page.control(label).disabled, true, label + ' waits for the edit');
      assert.equal(page.row('a.txt').disabled, false, 'the tree stays open while the edit waits');
      assert.equal(page.control(t('files.closeFile')).disabled, false, 'and the file can be left for it with its edit');
      for (const label of [t('files.view.search'), t('files.view.git')]) assert.equal(page.tab(label).disabled, false, label + ' stays open while the edit waits');
      assert.equal(page.control(t('acp.saveFile')).disabled, false); assert.ok(page.control(t('acp.saveFile')).classList.contains('rssh-native-button-primary'), 'saving is the way forward');
      assert.equal(page.control(t('acp.discardFile')).disabled, false);
      // The tab cannot be closed over an unsaved edit, and the page says why.
      assert.throws(() => closeTab(page), /Save or discard changes before closing this file tab/);
      await settle();
      assert.equal(page.alert(), t('acp.unsavedFile'));
      assert.equal(page.control(t('files.retry')), undefined, 'nothing failed: no retry is offered for an unsaved edit');

      // Save: the Host is asked with the content and the version that was read; the editor waits.
      await clickOn(page.control(t('acp.saveFile')));
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's1', action: 'write', path: 'a.txt', content: 'edited', expectedVersion: 'sha256:1' });
      assert.equal(page.editor().readOnly, true); assert.equal(page.footer(), t('acp.fileSaving'));
      assert.ok($('span.rssh-native-spinner', $('.rssh-files-footer', page.container)), 'and says so with a spinner');
      assert.throws(() => closeTab(page), /Save or discard/, 'nor while it is being saved');
      await settle();
      assert.equal(page.alert(), t('acp.unsavedFile'), 'the edit is not saved yet, and that is the reason given');
      await answered(() => writing.resolve({ ok: true, version: 'sha256:2', size: 6 }));
      assert.equal(page.editor().readOnly, false); assert.equal(page.editor().value, 'edited');
      assert.equal(page.meta(), '6 B', 'the size is the one the Host reported after saving'); assert.equal(page.footer(), t('files.saved'));
      assert.equal(page.alert(), '', 'a file that has been saved is not gone on being called unsaved'); assert.equal(leaving(), false, 'nothing is unsaved any more');
      assert.equal($('.rssh-files-dirty', page.row('a.txt')), null, 'nor does its row in the tree'); assert.equal(page.control(t('acp.saveFile')).disabled, true);
      assert.equal(closeTab(page), 'closed', 'the tab can be closed again');
      // Discarding puts back what the Host last confirmed, and a refusal to close that was about that edit is gone with it.
      await typeInto(page.editor(), 'third');
      assert.throws(() => closeTab(page), /Save or discard/); await settle();
      assert.equal(page.alert(), t('acp.unsavedFile'));
      await clickOn(page.control(t('acp.discardFile'))); await settle();
      assert.equal(page.editor().value, 'edited'); assert.equal(page.footer(), t('files.saved'));
      assert.equal(page.alert(), '', 'nothing is unsaved: nothing says so');
      assert.equal(asked('sessionFiles').filter(args => args.action === 'write').length, 1, 'discarding asks nothing of the Host');
    } finally { await page.unmount(); }
  });

  test('a save the Host refuses keeps the edit and says what the Host said; the edit can then be saved again or discarded', async () => {
    let attempts = 0;
    answer('sessionFiles', args => args.action === 'write' ? (++attempts === 1 ? { ok: false, error: { code: 'file_conflict', message: 'The file changed on the host' } } : { ok: true, version: 'sha256:9', size: 7 })
      : args.action === 'read' ? readFile('original') : listing([entry('a.txt', 'file', 8)]));
    const page = await openFiles();
    try {
      await settle(); await clickOn(page.row('a.txt')); await settle();
      await typeInto(page.editor(), 'changed');
      await clickOn(page.control(t('acp.saveFile'))); await settle();
      assert.equal(page.editor().value, 'changed', 'the edit is not lost'); assert.equal(page.editor().readOnly, false);
      assert.equal(page.alert(), 'The file changed on the host', "the Host's words are shown, not a general one");
      assert.equal(page.control(t('files.retry')), undefined, 'retrying a read is not the way forward here');
      assert.equal(page.footer(), t('files.modified')); assert.throws(() => closeTab(page), /Save or discard/);
      await clickOn(page.control(t('acp.saveFile'))); await settle();
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's1', action: 'write', path: 'a.txt', content: 'changed', expectedVersion: 'sha256:1' });
      assert.equal(page.footer(), t('files.saved')); assert.equal(page.alert(), '');
      // A failed save with no words of its own falls back to the plugin's own.
      await typeInto(page.editor(), 'again');
      answer('sessionFiles', () => ({ ok: false }));
      await clickOn(page.control(t('acp.saveFile'))); await settle();
      assert.equal(page.alert(), t('acp.fileConflict')); assert.equal(page.editor().value, 'again');
      await clickOn(page.control(t('acp.discardFile'))); await settle();
      assert.equal(page.editor().value, 'changed'); assert.equal(page.footer(), t('files.saved'));
      assert.equal(page.alert(), t('acp.fileConflict'), 'what was said of a failed save is advice about the file on the host: it stays until the file is read again');
      answer('sessionFiles', args => args.action === 'read' ? readFile('changed', { version: 'sha256:5' }) : listing([entry('a.txt', 'file', 7)]));
      await clickOn(page.control(t('agents.refresh'))); await settle();
      assert.equal(page.alert(), ''); assert.equal(page.editor().value, 'changed');
    } finally { await page.unmount(); }
  });

  test('a file is shown the way its type is read — Markdown as text, JSON tidied, code coloured — with the source one click away; an edit is made in the source', async () => {
    const files = {
      'README.md': '# Title\n\nA paragraph.\n',
      'package.json': '{"b":1,"a":2}',
      'broken.json': '{"b":1,',
      'src/app.js': 'const x = 1;\nif (x) console.log(x);',
    };
    answer('sessionFiles', args => args.action === 'read' ? readFile(files[args.path], { size: 4096 }) : listing(args.path === 'src' ? [entry('app.js', 'file', 4096)] : [entry('README.md', 'file', 4096), entry('package.json', 'file', 4096), entry('broken.json', 'file', 4096), entry('src', 'directory')], args.path));
    const page = await openFiles();
    try {
      await settle(); await clickOn(page.row('README.md')); await settle();
      assert.ok($('.rssh-files-markdown .rssh-native-markdown', page.container), 'Markdown is drawn as Markdown');
      assert.match($('.rssh-files-markdown', page.container).textContent, /Title/);
      assert.equal(page.editor(), null); assert.equal(text('.rssh-files-document-actions button', page.container), t('files.edit'), 'the source is offered');
      await clickOn(page.control(t('files.edit'))); await settle();
      assert.equal(page.editor()?.value, '# Title\n\nA paragraph.\n'); assert.equal(text('.rssh-files-document-actions button', page.container), t('files.preview'));
      assert.equal(asked('sessionFiles').length, 2, 'showing the source asks nothing of the Host');
      await clickOn(page.control(t('files.preview'))); await settle();
      assert.ok($('.rssh-files-markdown', page.container));

      // The folder of the code file opens in place, then the file under it.
      await clickOn(page.row('src')); await settle(); await clickOn(page.row('src/app.js')); await settle();
      const code = $('.rssh-files-code-preview', page.container);
      assert.equal(code.getAttribute('data-language'), 'javascript'); assert.equal(code.getAttribute('aria-label'), 'src/app.js', 'named for its path in the workspace');
      assert.deepEqual($$('.rssh-files-code-line', code).map(line => line.getAttribute('data-line')), ['1', '2']);
      assert.equal(text('.rssh-files-code-line[data-line="1"] code', code), 'const x = 1;');
      assert.equal(text('.rssh-files-code-line[data-line="1"] .rssh-syntax-keyword', code), 'const', 'keywords are marked');
      assert.equal(page.editor(), null);
      await clickOn(page.control(t('files.edit'))); await settle();
      assert.equal(page.editor()?.value, 'const x = 1;\nif (x) console.log(x);');
      await typeInto(page.editor(), 'const x = 2;\n');
      assert.equal(page.control(t('files.preview')).disabled, true, 'an edit is kept in the source until it is saved or discarded');
      assert.equal($('.rssh-files-code-preview', page.container), null);
      assert.equal(page.control(t('files.closeFile')).disabled, false, 'and the file can be left with its edit unsaved: the edit waits with it');
      await clickOn(page.control(t('acp.discardFile'))); await settle();
      assert.equal(page.editor().value, 'const x = 1;\nif (x) console.log(x);', 'the edit is gone; the source view the person chose stays');
      await clickOn(page.control(t('files.preview'))); await settle();
      assert.ok($('.rssh-files-code-preview', page.container), 'and the coloured view is one click away');

      // JSON is tidied, and the toggle is there for it too. The files at the root have stayed in the tree all along.
      await clickOn(page.row('package.json')); await settle();
      const json = $('.rssh-files-code-preview', page.container);
      assert.equal(json?.getAttribute('data-language'), 'json');
      assert.deepEqual($$('.rssh-files-code-content', json).map(code => code.textContent), ['{', '  "b": 1,', '  "a": 2', '}'], 'as the browser would print it');
      assert.equal(text('.rssh-files-code-line[data-line="2"] .rssh-syntax-key', json), '"b"');
      await clickOn(page.control(t('files.edit'))); await settle();
      assert.equal(page.editor()?.value, '{"b":1,"a":2}', 'the source is the file as it is');
      // A JSON file that does not parse is shown as it is, coloured like JSON: nothing tidied is made of it.
      await clickOn(page.row('broken.json')); await settle();
      const broken = $('.rssh-files-code-preview', page.container);
      assert.ok(broken, 'shown in the code view');
      assert.equal(broken.getAttribute('data-language'), 'json');
      assert.equal(text('.rssh-files-code-content', broken), '{"b":1,', 'as the Host read it, not tidied into something it is not');
      await clickOn(page.control(t('files.edit'))); await settle();
      assert.equal(page.editor()?.value, '{"b":1,', 'and the source is the same text');
    } finally { await page.unmount(); }
  });

  test('an image is shown from the plugin\u2019s own inline route; one that fails to load is said so with a way to try again, and the retry draws a new picture', async () => {
    let reads = 0;
    answer('sessionFiles', args => args.action === 'read' ? readFile('', { binary: true, size: 2048, remotePath: '/home/me/proj/logo.png' }) : listing([entry('logo.png', 'file', 2048)]));
    const page = await openFiles();
    try {
      await settle(); await clickOn(page.row('logo.png')); await settle();
      const image = () => $('img.rssh-files-image', page.container);
      assert.equal(image().getAttribute('src'), BASE + '/session-download?sessionId=s1&path=logo.png&inline=1'); assert.equal(image().getAttribute('alt'), 'logo.png');
      assert.equal(page.editor(), null); assert.equal(page.control(t('acp.saveFile')), undefined, 'a picture is not edited here');
      assert.equal(page.meta(), '2 KiB'); assert.equal(page.footer(), '', 'a picture is neither saved nor unsaved');
      assert.equal($('.rssh-files-document-path', page.container).getAttribute('title'), '/home/me/proj/logo.png', 'the document says where the Host said the picture is');
      const first = image();
      await use(first, new window.Event('error'));
      assert.equal(page.alert(), t('files.imageFailed'));
      assert.ok(page.control(t('files.retry')), 'with a way to try again');
      const before = asked('sessionFiles').length;
      await clickOn(page.control(t('files.retry'))); await settle();
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's1', action: 'read', path: 'logo.png' }, 'the file is read again');
      assert.equal(asked('sessionFiles').length, before + 1);
      assert.notEqual(image(), first, 'a new picture is asked for, not the one that failed');
      assert.equal(page.alert(), '', 'and the failure is no longer shown');
    } finally { await page.unmount(); }
  });



  test('a GIF in the workspace already uses the image preview route', async () => {
    answer('sessionFiles', args => args.action === 'read' ? readFile('', { binary: true, size: 256, remotePath: '/home/me/proj/anim.gif' }) : listing([entry('anim.gif', 'file', 256)]));
    const page = await openFiles();
    try {
      await settle(); await clickOn(page.row('anim.gif')); await settle();
      const image = $('img.rssh-files-image', page.container);
      assert.ok(image, 'a workspace GIF is drawn as an image');
      assert.equal(image.getAttribute('src'), BASE + '/session-download?sessionId=s1&path=anim.gif&inline=1');
      assert.equal(image.getAttribute('alt'), 'anim.gif');
      assert.equal(page.editor(), null, 'it is not the text editor');
    } finally { await page.unmount(); }
  });

  test('an SVG is previewed as an image and can switch to its editable source', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="red"/></svg>';
    answer('sessionFiles', args => args.action === 'read' ? readFile(svg, { size: svg.length, remotePath: '/home/me/proj/diagram.svg' }) : listing([entry('diagram.svg', 'file', svg.length)]));
    const page = await openFiles();
    try {
      await settle(); await clickOn(page.row('diagram.svg')); await settle();
      const image = () => $('img.rssh-files-image', page.container);
      assert.ok(image(), 'an SVG is drawn as an image');
      assert.equal(image().getAttribute('alt'), 'diagram.svg');
      assert.match(image().getAttribute('src'), /^data:image\/svg\+xml;charset=utf-8,/);
      assert.equal(decodeURIComponent(image().getAttribute('src').split(',')[1]), svg, 'the image carries the SVG text');
      assert.equal(page.editor(), null, 'the rendered preview is not the editor');
      assert.ok(page.control(t('files.edit')), 'the source can still be edited');
      await clickOn(page.control(t('files.edit'))); await settle();
      assert.equal(image(), null); assert.equal(page.editor()?.value, svg, 'the source is the file as read');
      await clickOn(page.control(t('files.preview'))); await settle();
      assert.ok(image(), 'and the preview comes back');
      const first = image();
      await use(first, new window.Event('error'));
      assert.equal(page.alert(), t('files.imageFailed'));
      assert.ok(page.control(t('files.retry')), 'a failed SVG preview can be retried');
      await clickOn(page.control(t('files.retry'))); await settle();
      assert.notEqual(image(), first, 'the retry draws a new image');
    } finally { await page.unmount(); }
  });

  test('what cannot be previewed is said so — a binary file, and one over the preview limit with its download still offered — and a failed read is not shown as a file', async () => {
    const tooLarge = { ok: false, error: { code: 'file_too_large', message: 'File exceeds preview limit' } };
    answer('sessionFiles', args => args.action === 'read' ? (args.path === 'big.dat' ? tooLarge : { ...readFile('', { binary: true }), remotePath: '/home/me/proj/data.bin' })
      : listing([entry('data.bin', 'file', 1024), entry('big.dat', 'file', 5 * 1024 * 1024), entry('gone.txt', 'file', 3)]));
    const page = await openFiles();
    try {
      await settle(); await clickOn(page.row('data.bin')); await settle();
      assert.equal(text('.rssh-file-document .rssh-files-empty p', page.container), t('agents.binary'));
      assert.equal($('img', page.container), null); assert.equal(page.editor(), null);
      assert.ok(downloadButton(page), 'it can still be downloaded');
      // The rows of the tree stay while a file is open: the next file is one click away, and nothing is listed for it.
      await clickOn(page.row('big.dat')); await settle();
      assert.equal(text('.rssh-file-document .rssh-files-empty p', page.container), t('acp.previewTooLarge'));
      assert.equal($('.rssh-file-document .rssh-files-empty p', page.container).textContent, t('acp.previewTooLarge'), 'one explanation, not two');
      assert.ok(downloadButton(page), 'and a way to download it');
      assert.equal($('.rssh-files-document-path', page.container).textContent, 'big.dat', 'the file is named in the view although nothing of it could be read');
      await clickOn(page.control(t('files.closeFile'))); await settle();
      assert.equal($('.rssh-file-document', page.container), null, 'and it leaves the view, the tree staying');
      // A file that cannot be read at all: said with the Host's words, over the listing, with a retry of that read.
      answer('sessionFiles', () => ({ ok: false, error: { code: 'permission_denied', message: 'Permission denied' } }));
      await clickOn(page.row('gone.txt')); await settle();
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's1', action: 'read', path: 'gone.txt' });
      assert.equal(page.alert(), 'Permission denied'); assert.equal(page.editor(), null, 'nothing is drawn as the file');
      assert.ok($('.rssh-files-tree', page.container), 'the tree stays');
      answer('sessionFiles', args => args.action === 'read' ? readFile('back') : listing([]));
      await clickOn(page.control(t('files.retry'))); await settle();
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's1', action: 'read', path: 'gone.txt' }, 'the read that failed is the one retried');
      assert.equal(page.editor()?.value, 'back'); assert.equal(page.alert(), '');
    } finally { await page.unmount(); }
  });

  test('a listing that fails is said with the Host\u2019s words and a retry, and is never passed off for an empty folder; with rows already shown they stay', async () => {
    answer('sessionFiles', () => ({ ok: false, error: { code: 'ssh_failed', message: 'No connection to the host' } }));
    const page = await openFiles();
    try {
      await settle();
      assert.equal(text('.rssh-files-empty p', page.container), t('files.failed'));
      assert.equal(page.alert(), t('files.failed') + '： No connection to the host', 'the plugin\u2019s words, then the Host\u2019s reason'); assert.equal($('.rssh-files-tree', page.container), null);
      assert.equal(page.footer(), '', 'no count is given for a directory that was not read');
      answer('sessionFiles', () => listing([entry('a', 'file', 1)]));
      await clickOn(page.control(t('files.retry'))); await settle();
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's1', action: 'list', path: '.' });
      assert.equal(page.rows().length, 1); assert.equal(page.alert(), '');
      // A refresh that fails keeps what was listed.
      answer('sessionFiles', () => ({ ok: false, error: { code: 'ssh_failed', message: 'offline' } }));
      await clickOn(page.control(t('agents.refresh'))); await settle();
      assert.equal(page.rows().length, 1, 'the rows stay');
      assert.deepEqual($$('.rssh-files-note', page.container).map(note => [note.getAttribute('data-note'), note.getAttribute('role'), note.querySelector('span').textContent, text('.rssh-files-retry', note)]), [['failed', 'alert', t('files.failed') + '： offline', '重试']], 'and the failure is said in a line of the tree, with the Host\u2019s reason and the way to try again');
      assert.equal(page.footer(), '');
      // A failure with no words is named by the plugin: that the remote files could not be read — in those words, not as a detection that failed.
      assert.equal(t('files.failed'), '无法读取远端文件');
      answer('sessionFiles', () => ({ ok: false }));
      await clickOn($('.rssh-files-retry', page.container)); await settle();
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's1', action: 'list', path: '.' }, 'the line\u2019s own way to try again reads the root again');
      assert.deepEqual($$('.rssh-files-note', page.container).map(note => [note.getAttribute('data-note'), note.querySelector('span').textContent]), [['failed', '无法读取远端文件']], 'named once, in the plugin\u2019s own words');
      assert.equal(page.alert(), '');
    } finally { await page.unmount(); }
  });

  test('a file chosen for upload is sent as itself to the plugin\u2019s upload route, with its size, and the folder is listed again; a name that exists asks before it is replaced, and a refusal is shown', async () => {
    let uploads = 0;
    answer('sessionFiles', args => listing(args.path === '.' && uploads ? [entry('notes.txt', 'file', 5), entry('new.txt', 'file', 9)] : [entry('notes.txt', 'file', 5)]));
    const page = await openFiles();
    try {
      await settle();
      const input = $('input[type="file"]', page.container);
      assert.equal(input.hidden, true, 'the field itself is not shown; the upload button opens it');
      // A new name: sent at once, as the file itself, with the size the browser knows it has.
      const fresh = new window.File(['contents'], 'new.txt', { type: 'text/plain' });
      await choose(input, fresh); await settle();
      assert.equal(transfers.length, 1, 'one request, carried by the browser');
      const sent = transfers[0];
      assert.deepEqual([sent.method, sent.url, sent.body, sent.headers['x-requested-with']], ['POST', BASE + '/session-upload?sessionId=s1&path=new.txt&size=8', fresh, 'XMLHttpRequest']);
      assert.equal(page.files().getAttribute('aria-busy'), 'true');
      assert.equal(page.footer(), t('files.uploading', { name: 'new.txt' }) + t('acp.stop'), 'that it is on its way is what is shown, with the way to stop it');
      assert.equal($('progress', page.container), null, 'and no number until the browser has counted');
      await answered(() => sent.progress(4, 8));
      assert.deepEqual([$('progress', page.container)?.max, $('progress', page.container)?.value, text('.rssh-files-transfer-counts', page.container)], [8, 4, '4 B / 8 B'], 'bytes so far against the size, both the browser\u2019s own count');
      await answered(() => { uploads++; sent.answer(200, { ok: true, version: 'sha256:5', size: 8 }); });
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's1', action: 'list', path: '.' }, 'the folder is listed again for what is now in it');
      assert.deepEqual(page.rows().map(row => row.title), ['new.txt', 'notes.txt'], 'drawn in natural order'); assert.equal(page.alert(), '');
      assert.equal($('progress', page.container), null, 'nothing is on its way any more');
      assert.equal($('dialog', page.container), null, 'nothing was asked');
      // A name that is already there: asked, and nothing sent until it is confirmed.
      const same = new window.File(['mine'], 'notes.txt', { type: 'text/plain' });
      await choose(input, same); await settle();
      const dialog = $('dialog.rssh-native-modal', page.container);
      assert.ok(dialog, 'the question is asked'); assert.equal(text('.rssh-native-modal-title', dialog), t('acp.overwriteFile'));
      assert.equal(text('.rssh-native-modal-body', dialog), 'notes.txt', 'naming the file');
      assert.equal(transfers.length, 1, 'nothing is sent before the answer');
      await clickOn([...dialog.querySelectorAll('button')].find(button => button.textContent.trim() === t('acp.close'))); await settle();
      assert.equal($('dialog', page.container), null); assert.equal(transfers.length, 1, 'closing sends nothing');
      // Dismissed the way a browser dismisses an open dialog — Escape: nothing is sent either, and nothing is left waiting.
      await choose(input, same); await settle(); assert.ok($('dialog', page.container), 'asked again');
      await use($('dialog', page.container), new window.Event('cancel', { bubbles: true, cancelable: true })); await settle();
      assert.equal($('dialog', page.container), null, 'the question is dismissed'); assert.equal(transfers.length, 1, 'nothing is sent');
      // Asked again, and confirmed this time.
      await choose(input, same); await settle();
      await clickOn([...$('dialog', page.container).querySelectorAll('button')].find(button => button.textContent.trim() === t('acp.overwriteFile'))); await settle();
      assert.equal(transfers.length, 2);
      assert.equal(transfers[1].url, BASE + '/session-upload?sessionId=s1&path=notes.txt&overwrite=true&size=4');
      await answered(() => { uploads++; transfers[1].answer(200, { ok: true, version: 'sha256:7', size: 4 }); });
      // While an upload is under way the tab stays open too, and the reason given is the upload: nothing is unsaved.
      await choose(input, new window.File(['x'], 'other.txt', { type: 'text/plain' }));
      assert.equal(transfers.length, 3, 'asked for, not yet answered');
      assert.equal(transfers[2].url, BASE + '/session-upload?sessionId=s1&path=other.txt&size=1');
      assert.equal(page.footer(), t('files.uploading', { name: 'other.txt' }) + t('acp.stop'));
      assert.throws(() => closeTab(page), /Save or discard/); await settle();
      assert.equal(page.alert(), t('acp.fileSaving'), 'an upload under way is the reason, and it is the one given');
      await answered(() => { uploads++; transfers[2].answer(200, { ok: true, version: 'sha256:7', size: 1 }); });
      assert.equal(page.alert(), '', 'the upload is done: so is what was said of it');
      assert.equal(page.files().getAttribute('aria-busy'), 'false');
      assert.equal(closeTab(page), 'closed');
      // A refusal by the Host is shown with its words, and the page is not left busy.
      await choose(input, new window.File(['x'], 'third.txt', { type: 'text/plain' })); await settle();
      await answered(() => transfers.at(-1).answer(400, { ok: false, error: { code: 'disk_full', message: 'The remote disk has no room for this file; nothing was written' } }));
      assert.equal(page.alert(), 'The remote disk has no room for this file; nothing was written');
      // A connection that broke while the file was on its way.
      await choose(input, new window.File(['x'], 'fourth.txt', { type: 'text/plain' })); await settle();
      await answered(() => transfers.at(-1).fail());
      assert.equal(page.alert(), t('files.uploadInterrupted'));
      assert.equal(page.files().getAttribute('aria-busy'), 'false');
      assert.equal(page.control(t('agents.upload')).disabled, false, 'and another can be tried');
    } finally { await page.unmount(); }
  });

  test('an upload can be stopped from the page: the request is ended, the page says so, and the folder is not asked for as if a file had arrived', async () => {
    answer('sessionFiles', () => listing([entry('a.txt', 'file', 1)]));
    const page = await openFiles();
    try {
      await settle();
      await choose($('input[type="file"]', page.container), new window.File(['0123456789'], 'big.bin')); await settle();
      const sending = transfers.at(-1);
      assert.equal(sending.url, BASE + '/session-upload?sessionId=s1&path=big.bin&size=10');
      await answered(() => sending.progress(5, 10));
      assert.equal(text('.rssh-files-transfer-counts', page.container), '5 B / 10 B');
      assert.throws(() => closeTab(page), /Save or discard/);
      await clickOn(page.control(t('acp.stop'))); await settle();
      assert.deepEqual([sending.aborted, page.files().getAttribute('aria-busy'), page.footer(), $('progress', page.container)], [true, 'false', '', null]);
      assert.equal(page.notice()?.textContent.trim(), t('files.uploadStopped'), 'said on its own line, not as a failure');
      assert.equal(page.alert(), ''); assert.equal(transfers.length, 1, 'nothing was sent again');
      assert.deepEqual(asked('sessionFiles'), [{ sessionId: 's1', action: 'list', path: '.' }], 'the folder was not listed again');
      assert.equal(closeTab(page), 'closed');
      assert.equal(page.control(t('agents.upload')).disabled, false);
      // A page closed while a file is on its way ends the transfer itself.
      await choose($('input[type="file"]', page.container), new window.File(['x'], 'b.bin'));
      const leaving = transfers.at(-1);
      await page.unmount();
      assert.equal(leaving.aborted, true);
    } catch (error) { await page.unmount().catch(() => {}); throw error; }
  });

  test('where the browser cannot ask where to save first, a download is fetched by the page with how far it has got, checked against the Host\u2019s word on what it forwarded, and only then handed to the browser to save \u2014 which is said; it can be stopped', async () => {
    const file = bytes('# a plan\nwith two lines\n');
    answer('sessionFiles', args => args.action === 'read' ? readFile('# a plan\nwith two lines\n', { remotePath: '/home/me/proj/docs/plan.md' }) : listing([entry('plan.md', 'file', file.length)]));
    const page = await openFiles();
    try {
      await settle(); await clickOn(page.row('plan.md')); await settle();
      // The answer carries the receipt the Host adds after the file: 512 bytes, which the page knows to leave out.
      const whole = new Blob([file, receipt({ ok: true, version: 'sha256:1' })]);
      await clickOn(downloadButton(page)); await settle();
      const fetching = transfers.at(-1);
      assert.deepEqual([fetching.method, fetching.url, fetching.responseType], ['GET', BASE + '/session-download?sessionId=s1&path=plan.md&receipt=1', 'blob']);
      assert.equal(page.files().getAttribute('aria-busy'), 'true'); assert.equal(page.footer(), t('files.downloading', { name: 'plan.md' }) + t('acp.stop'));
      // This browser has no way to ask where to save first: that the browser asks only once the file has arrived is said, and no
      // chosen place is claimed.
      assert.deepEqual([typeof window.showSaveFilePicker, fetched(), page.notice()?.textContent.trim()], ['undefined', 0, t('files.downloadFallback')]);
      assert.equal($('progress', page.container), null, 'no number before the browser has counted');
      await answered(() => fetching.progress(12, whole.size));
      assert.deepEqual([$('progress', page.container)?.max, $('progress', page.container)?.value, text('.rssh-files-transfer-counts', page.container)], [file.length, 12, '12 B / ' + file.length + ' B'], 'the bytes of the file, not counting the receipt');
      assert.equal(saved.length, 0, 'nothing is saved before the whole file has arrived and been checked');
      await answered(() => fetching.answer(200, whole));
      assert.deepEqual(saved.map(item => [item.name, item.clicked, item.blob.size]), [['plan.md', true, file.length]]);
      assert.deepEqual(new Uint8Array(await saved[0].blob.arrayBuffer()), file, 'the file as it was, without the receipt');
      assert.equal(page.files().getAttribute('aria-busy'), 'false'); assert.equal(page.alert(), ''); assert.equal($('progress', page.container), null);
      assert.equal(page.notice()?.textContent.trim(), t('files.downloadFallback'), 'the word about it stays until something else is asked');
      // The Host could not verify what it forwarded: its word is shown, and nothing is saved.
      await clickOn(downloadButton(page)); await settle();
      await answered(() => transfers.at(-1).answer(200, new Blob([file, JSON.stringify({ ok: false, code: 'transfer_mismatch', error: 'The file did not arrive intact' }).padEnd(511) + '\n'])));
      assert.equal(page.alert(), 'The file did not arrive intact'); assert.equal(saved.length, 1, 'nothing more was saved');
      // An answer with no readable word at its end is not taken for a checked file.
      await clickOn(downloadButton(page)); await settle();
      await answered(() => transfers.at(-1).answer(200, new Blob([file])));
      assert.equal(page.alert(), t('files.downloadUnverified')); assert.equal(saved.length, 1);
      // The Host refuses before any byte, in its own words: the file is gone, for instance.
      await clickOn(downloadButton(page)); await settle();
      await answered(() => transfers.at(-1).answer(400, new Blob([JSON.stringify({ ok: false, error: { code: 'file_io_error', message: 'No such file or directory' } })])));
      assert.equal(page.alert(), 'No such file or directory'); assert.equal(saved.length, 1);
      // The connection broke while the file was coming.
      await clickOn(downloadButton(page)); await settle();
      await answered(() => transfers.at(-1).fail());
      assert.equal(page.alert(), t('files.downloadInterrupted')); assert.equal(saved.length, 1);
      // A browser that cannot hold the file for saving says so, rather than pretending it was saved.
      const createObjectURL = URL.createObjectURL; URL.createObjectURL = undefined;
      try {
        await clickOn(downloadButton(page)); await settle();
        await answered(() => transfers.at(-1).answer(200, whole));
        assert.deepEqual([page.alert(), saved.length], [t('files.downloadUnavailable'), 1]);
      } finally { URL.createObjectURL = createObjectURL; }
      assert.equal(page.files().getAttribute('aria-busy'), 'false'); assert.equal(downloadButton(page).disabled, false);
      // Stopped from the page: the request is ended, and it is said so.
      await clickOn(downloadButton(page)); await settle();
      const stopping = transfers.at(-1);
      assert.throws(() => closeTab(page), /Save or discard/);
      await clickOn(page.control(t('acp.stop'))); await settle();
      assert.deepEqual([stopping.aborted, page.notice()?.textContent.trim(), page.files().getAttribute('aria-busy'), saved.length], [true, t('files.downloadStopped'), 'false', 1]);
      assert.equal(closeTab(page), 'closed');
      // A browser that has the dialog but will not show it \u2014 by its own policy \u2014 is as one that has none: the file is taken
      // whole and saved by the browser, and that is said.
      offerSavePicker(Object.assign(new Error('File System Access API is blocked by policy'), { name: 'NotAllowedError' }));
      await clickOn(downloadButton(page)); await settle();
      assert.deepEqual([picks.length, fetched(), transfers.length, page.notice()?.textContent.trim()], [1, 0, 8, t('files.downloadFallback')]);
      await answered(() => transfers.at(-1).answer(200, whole));
      assert.deepEqual([saved.length, page.alert()], [2, '']);
      assert.equal(page.notice()?.textContent.trim(), t('files.downloadFallback'), 'never said to have been written to a chosen place');
    } finally { await page.unmount(); }
  });

  // A file opened on the page, ready to be downloaded, with where the browser offers its save dialog.
  async function openedForDownload(file) {
    answer('sessionFiles', args => args.action === 'read' ? readFile('# a plan\nwith two lines\n', { remotePath: '/home/me/proj/docs/plan.md' }) : listing([entry('plan.md', 'file', file.length)]));
    const page = await openFiles();
    await settle(); await clickOn(page.row('plan.md')); await settle();
    return page;
  }

  test('where the browser can ask where to save first, the click asks for the place before any byte of the file is requested, and the file is written to it as it arrives \u2014 each byte once, with how far it has got counted from what is written \u2014 and put in place only on the Host\u2019s good receipt', async () => {
    const file = bytes(('# a plan\n' + 'with two lines\n'.repeat(100)).slice(0, 1500));
    assert.equal(file.length, 1500);
    const choosing = deferred();
    offerSavePicker(() => choosing.promise);
    disk.set('plan.md', 'what was there');
    const sending = willSend(file.length + TRANSFER_RECEIPT_BYTES);
    const page = await openedForDownload(file);
    try {
      // In the click's own call stack the browser is asked where to save, by the file's name; nothing is requested until a place is chosen.
      assert.deepEqual(await clickNow(downloadButton(page), () => [picks.map(pick => pick.name), fetched(), transfers.length]), [['plan.md'], 0, 0]);
      assert.deepEqual([fetched(), transfers.length, page.files().getAttribute('aria-busy'), $('progress', page.container)], [0, 0, 'true', null], 'and nothing while the place is being chosen');
      await answered(() => choosing.resolve({ name: 'plan.md' }));
      assert.deepEqual([fetched(), requests.find(request => request.method === 'session-download').url, writables.length], [1, BASE + '/session-download?sessionId=s1&path=plan.md&receipt=1', 1], 'only then is the file asked for, to be written to the chosen file');
      const writing = writables[0];
      assert.deepEqual([page.footer(), page.alert(), page.notice(), progress(page)], [t('files.downloading', { name: 'plan.md' }) + t('acp.stop'), '', null, [null, null]], 'nothing is said of how far it has got before a byte is written');
      // The Host sends the file in parts and the receipt last. What is held back is never more than a receipt's length: those bytes may
      // turn out to be its.
      await answered(() => sending.send(file.subarray(0, 600)));
      assert.deepEqual([concat(writing.parts), progress(page)], [file.subarray(0, 88), [88, '88 B / 1.5 KiB']]);
      // A slow disk: while a part is being written the next is not read, and how far the file has got is still what was written before.
      const gate = deferred(); writing.gate = gate;
      await answered(() => sending.send(file.subarray(600, 1300)));
      assert.deepEqual([progress(page), sending.reads, writing.parts.length], [[88, '88 B / 1.5 KiB'], 2, 1], '700 bytes have arrived, and are not counted: they are not written yet');
      await answered(() => gate.resolve());
      assert.deepEqual([concat(writing.parts), progress(page)], [file.subarray(0, 788), [788, '788 B / 1.5 KiB']]);
      await answered(() => sending.send(file.subarray(1300, 1450), file.subarray(1450)));
      assert.deepEqual([concat(writing.parts), progress(page), writing.parts.map(part => part.byteLength)], [file.subarray(0, 988), [988, '988 B / 1.5 KiB'], [88, 700, 150, 50]], 'each part is written once, in order');
      assert.deepEqual([disk.get('plan.md'), writing.closed, writing.aborted], ['what was there', false, false], 'nothing is put in place before the Host has said the file arrived intact');
      // The receipt itself releases the last of the file, and is not written.
      await answered(() => sending.send(receipt({ ok: true, version: 'sha256:1' })));
      assert.deepEqual([concat(writing.parts), progress(page)], [file, [1500, '1.5 KiB / 1.5 KiB']]);
      assert.deepEqual([writing.closed, disk.get('plan.md')], [false, 'what was there'], 'and still nothing before the answer has ended');
      await answered(() => sending.end());
      assert.deepEqual([writing.closed, writing.aborted, disk.get('plan.md')], [true, false, file], 'closed: the file is in the chosen place, and the receipt is not in it');
      assert.deepEqual([page.files().getAttribute('aria-busy'), page.alert(), page.notice(), $('progress', page.container), downloadButton(page).disabled, page.footer()], ['false', '', null, null, false, t('files.saved')]);
      assert.equal(closeTab(page), 'closed');
    } finally { await page.unmount(); }
  });

  test('closing the save dialog without choosing a place downloads nothing: no byte is requested and nothing is written, and it is said as a download that was stopped, not as a failure', async () => {
    offerSavePicker(Object.assign(new Error('The user aborted a request.'), { name: 'AbortError' }));
    willSend(1000);
    const page = await openedForDownload(bytes('x'.repeat(488)));
    try {
      await clickOn(downloadButton(page)); await settle();
      assert.deepEqual([picks.length, fetched(), transfers.length, writables.length], [1, 0, 0, 0]);
      assert.deepEqual([page.files().getAttribute('aria-busy'), page.alert(), page.notice()?.textContent.trim(), $('progress', page.container), downloadButton(page).disabled], ['false', '', t('files.downloadStopped'), null, false]);
      assert.equal(page.notice().getAttribute('role'), 'status');
      assert.equal(closeTab(page), 'closed');
    } finally { await page.unmount(); }
  });

  test('a download into the chosen file can be stopped from the page \u2014 the request is ended, the write is abandoned, a file of that name is as it was, and it is said on its own line \u2014 and a page closed while the file is being written ends it the same way', async () => {
    const file = bytes('x'.repeat(3000));
    offerSavePicker();
    disk.set('plan.md', 'what was there');
    const first = willSend(file.length + TRANSFER_RECEIPT_BYTES);
    const page = await openedForDownload(file);
    try {
      await clickOn(downloadButton(page)); await settle();
      await answered(() => first.send(file.subarray(0, 2000)));
      assert.equal(progress(page)[0], 1488);
      assert.throws(() => closeTab(page), /Save or discard/);
      await clickOn(page.control(t('acp.stop'))); await settle();
      const request = requests.find(item => item.method === 'session-download');
      assert.deepEqual([request.signal.aborted, first.failure?.name, writables[0].aborted, writables[0].closed, disk.get('plan.md')], [true, 'AbortError', true, false, 'what was there']);
      assert.deepEqual([page.notice()?.textContent.trim(), page.alert(), page.files().getAttribute('aria-busy'), $('progress', page.container)], [t('files.downloadStopped'), '', 'false', null]);
      assert.equal(closeTab(page), 'closed');
      assert.equal(downloadButton(page).disabled, false);
      // A page closed while a file is being written ends the transfer itself: nothing half written is kept.
      const second = willSend(file.length + TRANSFER_RECEIPT_BYTES);
      await clickOn(downloadButton(page)); await settle();
      await answered(() => second.send(file.subarray(0, 1000)));
      await page.unmount();
      assert.deepEqual([second.failure?.name, writables[1].aborted, writables[1].closed, disk.get('plan.md')], ['AbortError', true, false, 'what was there']);
    } catch (error) { await page.unmount().catch(() => {}); throw error; }
  });

  test('what the Host says decides whether a file is put in place: a receipt that does not verify the transfer abandons the write and is shown in its words, as an answer without a receipt or a connection that broke or was cut short is said by the page, and a refusal before any byte writes nothing; a file of that name is as it was after each', async () => {
    const file = bytes('x'.repeat(3000));
    offerSavePicker();
    disk.set('plan.md', 'what was there');
    const page = await openedForDownload(file);
    try {
      // The Host could not verify what it forwarded: its word is shown.
      let sending = willSend(file.length + TRANSFER_RECEIPT_BYTES);
      await clickOn(downloadButton(page)); await settle();
      await answered(() => sending.send(file, receipt({ ok: false, code: 'transfer_mismatch', error: 'The file did not arrive intact' })));
      await answered(() => sending.end());
      assert.deepEqual([page.alert(), writables[0].closed, writables[0].aborted, disk.get('plan.md'), page.notice()], ['The file did not arrive intact', false, true, 'what was there', null]);
      // An answer with no readable word at its end is not taken for a checked file.
      sending = willSend(null);
      await clickOn(downloadButton(page)); await settle();
      await answered(() => sending.send(file)); await answered(() => sending.end());
      assert.deepEqual([page.alert(), writables[1].aborted, writables[1].closed, disk.get('plan.md')], [t('files.downloadUnverified'), true, false, 'what was there']);
      // The connection broke while the file was coming.
      sending = willSend(file.length + TRANSFER_RECEIPT_BYTES);
      await clickOn(downloadButton(page)); await settle();
      await answered(() => sending.send(file.subarray(0, 1000)));
      await answered(() => sending.fail(new TypeError('network error')));
      assert.deepEqual([page.alert(), writables[2].aborted, writables[2].closed, disk.get('plan.md')], [t('files.downloadInterrupted'), true, false, 'what was there']);
      // The answer ended before all the length the Host stated had arrived.
      sending = willSend(file.length + TRANSFER_RECEIPT_BYTES);
      await clickOn(downloadButton(page)); await settle();
      await answered(() => sending.send(file.subarray(0, 1000))); await answered(() => sending.end());
      assert.deepEqual([page.alert(), writables[3].aborted, writables[3].closed, disk.get('plan.md')], [t('files.downloadInterrupted'), true, false, 'what was there']);
      // The Host refuses before any byte, in its own words: the file is gone, for instance. Nothing is opened for writing.
      willRefuse(400, { ok: false, error: { code: 'file_io_error', message: 'No such file or directory' } });
      await clickOn(downloadButton(page)); await settle();
      assert.deepEqual([page.alert(), writables.length], ['No such file or directory', 4]);
      // The chosen file could not be written: what the browser said of it is shown, and the rest of the answer is no longer read.
      sending = willSend(file.length + TRANSFER_RECEIPT_BYTES);
      await clickOn(downloadButton(page)); await settle();
      const failing = writables.at(-1);
      failing.failure = Object.assign(new Error('The disk is full'), { name: 'QuotaExceededError' });
      await answered(() => sending.send(file.subarray(0, 1000)));
      assert.deepEqual([page.alert(), failing.aborted, failing.closed, sending.cancelled, disk.get('plan.md')], [t('files.downloadNotWritten', { reason: 'QuotaExceededError: The disk is full' }), true, false, true, 'what was there']);
      // Nor can a file be written that the browser will not open for writing at all.
      offerSavePicker(name => ({ name, createWritable: async () => { throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }); } }));
      sending = willSend(file.length + TRANSFER_RECEIPT_BYTES);
      await clickOn(downloadButton(page)); await settle();
      assert.deepEqual([page.alert(), sending.reads], [t('files.downloadNotWritten', { reason: 'NotAllowedError: Permission denied' }), 0]);
      assert.deepEqual([page.files().getAttribute('aria-busy'), downloadButton(page).disabled, page.footer()], ['false', false, t('files.saved')]);
    } finally { await page.unmount(); }
  });

  test('a download that was asked for is still written to the chosen file when the conversation shown changes meanwhile — while the place is being chosen, or while the file is being written — and the page of the conversation shown now says nothing of it', async () => {
    const file = bytes('x'.repeat(3000));
    const choosing = deferred();
    offerSavePicker(() => choosing.promise);
    const first = willSend(file.length + TRANSFER_RECEIPT_BYTES);
    const page = await openedForDownload(file);
    try {
      assert.equal(await clickNow(downloadButton(page), () => picks.length), 1);
      // The tab is moved to another conversation while the save dialog is open.
      const moved = sessionId => page.rerender(Files, { sessionId, useTabInfo: () => ({ tab: { id: 'files', navigation: page.navigation } }) });
      await moved('s2'); await settle();
      assert.deepEqual([page.rows().map(row => row.title), page.files().getAttribute('aria-busy')], [['plan.md'], 'false'], 'the new conversation is not held back');
      await answered(() => choosing.resolve({ name: 'plan.md' }));
      assert.equal(fetched(), 1, 'the file that was asked for is still requested');
      await answered(() => first.send(file.subarray(0, 1000)));
      assert.deepEqual([$('progress', page.container), page.footer()], [null, ''], 'and its progress is not shown here');
      await answered(() => first.send(file.subarray(1000), receipt({ ok: true, version: 'sha256:1' })));
      await answered(() => first.end());
      assert.deepEqual([writables[0].closed, disk.get('plan.md'), page.alert(), page.notice()], [true, file, '', null]);
      // The same while the file is being written.
      offerSavePicker();
      const second = willSend(file.length + TRANSFER_RECEIPT_BYTES);
      await clickOn(page.row('plan.md')); await settle();
      await clickOn(downloadButton(page)); await settle();
      await answered(() => second.send(file.subarray(0, 1000)));
      assert.equal(progress(page)[0], 488);
      await moved('s3'); await settle();
      assert.deepEqual([page.files().getAttribute('aria-busy'), $('progress', page.container)], ['false', null]);
      await answered(() => second.send(file.subarray(1000), receipt({ ok: true, version: 'sha256:1' })));
      await answered(() => second.end());
      assert.deepEqual([writables[1].closed, disk.get('plan.md'), page.alert(), page.notice()], [true, file, '', null]);
    } finally { await page.unmount(); }
  });

  test('where the browser cannot ask where to save first, a download that was asked for is still saved when the conversation shown changes meanwhile, and neither its saving nor its ending is said on the page of the conversation shown now', async () => {
    const file = bytes('x'.repeat(488));
    const page = await openedForDownload(file);
    try {
      await clickOn(downloadButton(page)); await settle();
      const saving = transfers.at(-1);
      await page.rerender(Files, { sessionId: 's2', useTabInfo: () => ({ tab: { id: 'files', navigation: page.navigation } }) }); await settle();
      await answered(() => saving.progress(100, 1000));
      assert.equal($('progress', page.container), null, 'its progress is not shown here');
      await answered(() => saving.answer(200, new Blob([file, receipt({ ok: true, version: 'sha256:1' })])));
      assert.deepEqual([saved.map(item => [item.name, item.clicked]), page.alert()], [[['plan.md', true]], '']);
      // A request that ends after the tab has moved on is not spoken of either.
      await clickOn(page.row('plan.md')); await settle();
      await clickOn(downloadButton(page)); await settle();
      const ending = transfers.at(-1);
      await page.rerender(Files, { sessionId: 's3', useTabInfo: () => ({ tab: { id: 'files', navigation: page.navigation } }) }); await settle();
      await answered(() => ending.abort());
      assert.deepEqual([page.alert(), page.files().getAttribute('aria-busy'), saved.length], ['', 'false', 1]);
    } finally { await page.unmount(); }
  });

  // A file is chosen in the hidden field as a browser lets one be: the field is given the file, and the change is told.
  async function choose(input, file) {
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    await use(input, new window.Event('change', { bubbles: true }));
  }

  test('the files page offers no remote terminal of its own; a word about the page itself, such as a stopped upload, is said on its own line until it is dismissed', async () => {
    answer('sessionFiles', () => listing([entry('a.txt', 'file', 1)]));
    const page = await openFiles({ openTerminal: () => { throw new Error('the files page does not open a terminal any more'); } });
    try {
      await settle();
      const tabs = $('[role="tablist"].rssh-ws-bar', page.container);
      assert.deepEqual([tabs.children.length, $$('button', tabs).map(node => node.textContent.trim())], [3, [t('files.view.files'), t('files.view.search'), t('files.view.git')]], 'the bar over the page holds its three views, and nothing else');
      assert.equal(page.notice(), null, 'nothing to say yet');
      await choose($('input[type="file"]', page.container), new window.File(['0123456789'], 'big.bin')); await settle();
      await clickOn(page.control(t('acp.stop'))); await settle();
      assert.equal(text('.rssh-files-notice span', page.container), t('files.uploadStopped'), 'said on its own line, as a notice'); assert.equal(page.notice().getAttribute('role'), 'status');
      await clickOn(page.control(t('files.noticeClose')));
      assert.equal(page.notice(), null, 'and dismissed from there');
    } finally { await page.unmount(); }
  });

  test('the page has three views of one workspace, chosen by its tabs; they cannot be changed while a request is under way, and can be while an edit is unsaved', async () => {
    const pending = deferred(), pendingGit = deferred();
    answer('sessionFiles', () => pending.promise); answer('gitStatus', () => pendingGit.promise);
    const page = await openFiles();
    try {
      assert.deepEqual($$('[role="tab"]', page.container).map(tab => [tab.textContent.trim(), tab.getAttribute('aria-selected')]), [[t('files.view.files'), 'true'], [t('files.view.search'), 'false'], [t('files.view.git'), 'false']]);
      assert.equal($('.rssh-ws-switch', page.container).getAttribute('aria-label'), t('files.views'));
      assert.equal(page.tab(t('files.view.search')).disabled, true, 'while the listing is under way');
      await answered(() => pending.resolve(listing([entry('a.txt', 'file', 8)])));
      await clickOn(page.tab(t('files.view.git'))); await settle();
      assert.equal(page.tab(t('files.view.git')).getAttribute('aria-selected'), 'true'); assert.equal(page.tab(t('files.view.files')).getAttribute('aria-selected'), 'false');
      assert.equal($('.rssh-files-toolbar', page.container), null, 'the file tree gives way to the Git view');
      assert.deepEqual(asked('gitStatus'), [{ sessionId: 's1' }], 'which asks the Host');
      assert.equal(text('.rssh-ws[aria-busy="true"]', page.container).trim(), t('git.loading'), 'which reads the Host');
      assert.equal($('.rssh-ws[aria-label="' + t('git.title') + '"]', page.container), null, 'and draws nothing else before the answer');
      pendingGit.resolve({ ok: true, unstaged: [], staged: [], branch: 'main' });
      await settle();
      assert.equal($('.rssh-ws[aria-label="' + t('git.title') + '"]', page.container)?.getAttribute('aria-busy'), null);
      await clickOn(page.tab(t('files.view.files'))); await settle();
      assert.ok($('.rssh-files-toolbar', page.container));
      await clickOn(page.row('a.txt')); await settle();
      await typeInto(page.editor(), 'x');
      assert.equal(page.tab(t('files.view.search')).disabled, false); assert.equal(page.tab(t('files.view.git')).disabled, false, 'the edit does not hold the other views back');
      await clickOn(page.tab(t('files.view.search'))); await settle();
      assert.equal($('.rssh-ws[aria-label="' + t('search.title') + '"]', page.container) !== null, true, 'the search is shown');
      await clickOn(page.tab(t('files.view.git'))); await settle();
      assert.deepEqual(asked('gitStatus'), [{ sessionId: 's1' }], 'the Git changes are read for this conversation');
      await clickOn(page.tab(t('files.view.files'))); await settle();
      assert.equal(page.editor().value, 'x', 'and the edit is still on the page when the person comes back');
      assert.equal(page.meta(), t('files.modified'));
    } finally { await page.unmount(); }
  });

  test('the tab follows its conversation and its navigation: another conversation is listed afresh, and a navigation that names a path opens that path', async () => {
    answer('sessionFiles', args => ({ ...readFile('of ' + args.sessionId, { size: 10, remotePath: '/home/me/proj/' + (args.action === 'read' ? args.path : '') }), ...(args.action === 'list' ? listing([entry('b.txt', 'file', 4)]) : {}) }));
    const page = await openFiles();
    try {
      await settle();
      assert.deepEqual(asked('sessionFiles'), [{ sessionId: 's1', action: 'list', path: '.' }]);
      await page.rerender(Files, { sessionId: 's2', useTabInfo: () => ({ tab: { id: 'files', navigation: page.navigation } }) }); await settle();
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's2', action: 'list', path: '.' }, 'the new conversation\u2019s files are asked for it');
      page.navigation.params.path = 'docs/notes.txt'; page.navigation.revision = 2;
      await page.rerender(Files, { sessionId: 's2', useTabInfo: () => ({ tab: { id: 'files', navigation: page.navigation } }) }); await settle();
      assert.deepEqual(asked('sessionFiles').find(args => args.action === 'read'), { sessionId: 's2', action: 'read', path: 'docs/notes.txt' }, 'a navigation that names a file opens it');
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's2', action: 'list', path: 'docs' }, 'and opens the folders on its way, which are listed');
      assert.equal(page.editor().value, 'of s2');
      assert.equal($('.rssh-files-document-path', page.container).getAttribute('title'), '/home/me/proj/docs/notes.txt', 'the path the Host resolved');
      // The same navigation again is not a new request.
      const before = asked('sessionFiles').length;
      await page.rerender(Files, { sessionId: 's2', useTabInfo: () => ({ tab: { id: 'files', navigation: page.navigation } }) }); await settle();
      assert.equal(asked('sessionFiles').length, before);
      // An answer for a conversation that is no longer shown is not drawn.
      const slow = deferred(); answer('sessionFiles', () => slow.promise);
      page.navigation.revision = 3;
      await page.rerender(Files, { sessionId: 's2', useTabInfo: () => ({ tab: { id: 'files', navigation: page.navigation } }) }); await settle();
      answer('sessionFiles', args => args.action === 'read' ? readFile('of s3', { size: 5 }) : listing([entry('b.txt', 'file', 4)]));
      await page.rerender(Files, { sessionId: 's3', useTabInfo: () => ({ tab: { id: 'files', navigation: { ...page.navigation, params: {} } } }) }); await settle();
      await answered(() => slow.resolve(readFile('late answer of s2', { size: 21 })));
      assert.equal(page.editor(), null, 'a late answer for another conversation is dropped');
      assert.deepEqual(page.rows().map(row => row.title), ['b.txt'], 'what the new conversation asked for is what is shown');
    } finally { await page.unmount(); }
  });

  test('an unsaved edit stays with its file: the file can be left for its folder, where it says it is modified, and it opens again with the edit without being read', async () => {
    answer('sessionFiles', args => args.action === 'write' ? { ok: true, version: 'sha256:2', size: 5 } : args.action === 'read' ? readFile('original', { path: args.path }) : listing([entry('a.txt', 'file', 8), entry('b.txt', 'file', 8)]));
    const page = await openFiles();
    try {
      await settle(); await clickOn(page.row('a.txt')); await settle();
      await typeInto(page.editor(), 'typed');
      // The file leaves the view by a control that says what it does.
      const close = page.control(t('files.closeFile')); assert.deepEqual([close.getAttribute('aria-label'), close.title], [t('files.closeFile'), t('files.closeFile')]);
      await clickOn(close); await settle();
      assert.deepEqual([page.editor(), page.rows().map(row => row.title), text('.rssh-files-dirty', page.row('a.txt'))], [null, ['a.txt', 'b.txt'], t('files.modified')], 'left for the tree, where the file says on its row that it is modified');
      assert.equal($('.rssh-files-dirty', page.row('b.txt')), null, 'and the other file, which has no edit, does not say so');
      assert.throws(() => closeTab(page), /Save or discard/); await settle();
      assert.equal(page.alert(), t('acp.unsavedFile'), 'the tab still cannot be closed over the edit that was left with its file');
      // Another file opens meanwhile, as clean as the Host has it; the edit goes on waiting with its own file.
      await clickOn(page.row('b.txt')); await settle();
      assert.deepEqual([page.editor().value, page.meta(), page.footer()], ['original', '8 B', t('files.saved')]);
      await clickOn(page.control(t('files.closeFile'))); await settle();
      const reads = () => asked('sessionFiles').filter(args => args.action === 'read').length;
      const before = reads();
      await clickOn(page.row('a.txt')); await settle();
      assert.deepEqual([reads(), page.editor().value, page.meta(), page.footer(), page.alert()], [before, 'typed', t('files.modified'), t('files.modified'), ''], 'opened again with its edit, as it was left: not read again, and nothing said against it');
      // Saved from there, with the version that was read when the file was first opened.
      await clickOn(page.control(t('acp.saveFile'))); await settle();
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's1', action: 'write', path: 'a.txt', content: 'typed', expectedVersion: 'sha256:1' });
      assert.equal(page.footer(), t('files.saved')); assert.equal(closeTab(page), 'closed', 'and nothing is unsaved any more');
      assert.equal($('.rssh-files-dirty', page.container), null, 'nor does the file go on saying so on its row');
      // A file the Host named no path for beyond the workspace opens again under its path in the workspace, edit and all.
      answer('sessionFiles', args => args.action === 'read' ? { ...readFile('original', { path: args.path }), remotePath: undefined } : listing([entry('a.txt', 'file', 8), entry('b.txt', 'file', 8)]));
      await clickOn(page.row('b.txt')); await settle();
      assert.deepEqual([text('.rssh-files-document-path', page.container), $('.rssh-files-document-path', page.container).getAttribute('title')], ['b.txt', 'b.txt'], 'known to the page by its path in the workspace alone');
      await typeInto(page.editor(), 'typed too'); await clickOn(page.control(t('files.closeFile'))); await settle();
      const askedBefore = asked('sessionFiles').length;
      await clickOn(page.row('b.txt')); await settle();
      assert.deepEqual([asked('sessionFiles').length, page.editor().value, $('.rssh-files-document-path', page.container).getAttribute('title')], [askedBefore, 'typed too', 'b.txt'], 'opened again with its edit, and not read again');
    } finally { await page.unmount(); }
  });

  test('a navigation the app asks of the tab while a save or an upload is under way, or to the file that has an unsaved edit, is not followed and the page says why; one to another file over an unsaved edit is followed, and the edit waits with its file; a save or an upload under way for the conversation the tab has left does not hold the new one back, and its answer is not shown; a file picker closed without a file sends nothing', async () => {
    const writes = [];
    const tree = { s1: [entry('a.txt', 'file', 8)], s2: [entry('b.txt', 'file', 4)], s3: [entry('c.txt', 'file', 2)], s4: [entry('d.txt', 'file', 1)] };
    answer('sessionFiles', args => {
      if (args.action === 'write') { const pending = deferred(); writes.push(pending); return pending.promise; }
      if (args.action === 'read') return readFile('original ' + args.sessionId, { path: args.path, remotePath: '/home/me/proj/' + args.path });
      return listing(tree[args.sessionId] || []);
    });
    const page = await openFiles();
    // The app navigates the tab, or moves it to another conversation, as it does from outside the page.
    const navigate = async (sessionId, revision, path) => {
      const navigation = { revision, params: path ? { path } : {} };
      await page.rerender(Files, { sessionId, useTabInfo: () => ({ tab: { id: 'files', navigation } }) }); await settle();
    };
    try {
      await settle(); await clickOn(page.row('a.txt')); await settle();
      await typeInto(page.editor(), 'edited');
      await clickOn(page.control(t('acp.saveFile'))); await settle();
      assert.equal(writes.length, 1, 'the save is under way');
      // Another file is asked for while the save is under way: it waits, and the page says why.
      const askedBefore = asked('sessionFiles').length;
      await navigate('s1', 2, 'other.txt');
      assert.equal(asked('sessionFiles').length, askedBefore, 'nothing is asked of the Host for it');
      assert.equal(page.alert(), t('acp.fileSaving'), 'the page says the file is being saved');
      assert.equal(page.editor().value, 'edited', 'and the edit is still there');
      await answered(() => writes[0].resolve({ ok: true, version: 'sha256:2', size: 6 }));
      assert.equal(page.alert(), '', 'once the save is done, nothing is said against moving on');
      assert.equal(page.footer(), t('files.saved'));
      // Over an edit that is not saved: another file opens, and the edit waits with its own file.
      await typeInto(page.editor(), 'more');
      await navigate('s1', 3, 'other.txt');
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's1', action: 'read', path: 'other.txt' }, 'the navigation is followed');
      assert.equal(page.editor().value, 'original s1', 'the other file is shown'); assert.equal(page.alert(), '', 'nothing is held back, so nothing is said');
      assert.throws(() => closeTab(page), /Save or discard/, 'and the tab still cannot be closed: the edit of the first file is not saved'); await settle();
      assert.equal(page.alert(), t('acp.unsavedFile'));
      // Back to that file: it is shown as it was left, with its edit, and is not read again.
      const reads = asked('sessionFiles').length;
      await navigate('s1', 4, 'a.txt');
      assert.deepEqual([asked('sessionFiles').length, page.editor().value, page.alert()], [reads, 'more', ''], 'nothing is asked of the Host for it, and nothing is said against the edit');
      // Asked to read again the file whose edit is on the page and not saved, the tab does not: what was typed would be replaced.
      await navigate('s1', 5, 'a.txt');
      assert.deepEqual([asked('sessionFiles').length, page.editor().value, page.alert()], [reads, 'more', t('acp.unsavedFile')], 'nothing is read, the edit is as it was, and that is why');
      await clickOn(page.control(t('acp.discardFile'))); await settle();
      assert.equal(page.editor().value, 'edited'); assert.equal(page.alert(), '', 'and nothing more once the edit is discarded');
      // The tab moves to another conversation while a save of the one before is under way: the new conversation is not held back by it, and the answer to the save is not shown there.
      await typeInto(page.editor(), 'again'); await clickOn(page.control(t('acp.saveFile'))); await settle();
      assert.equal(writes.length, 2);
      await navigate('s2', 1);
      assert.deepEqual(page.rows().map(row => row.title), ['b.txt'], 'the files of the new conversation are shown');
      assert.equal(page.footer(), '', 'not still saying a file is being saved');
      // The edit that was under way for the conversation before is not kept for this one, under its path or any other: nothing of it waits here.
      assert.doesNotThrow(() => act(() => { assertFileCloseAllowed('s2', { id: 'files' }); }), 'nothing holds this conversation\u2019s tab open');
      assert.equal(page.control(t('agents.upload')).disabled, false, 'and no edit waits for a transfer');
      await answered(() => writes[1].resolve({ ok: false, error: { code: 'file_conflict', message: 'changed on the host' } }));
      assert.equal(page.alert(), '', 'the refusal of the save of the conversation before is not shown');
      assert.deepEqual(page.rows().map(row => row.title), ['b.txt']);
      // The same for an upload under way.
      const input = $('input[type="file"]', page.container);
      await choose(input, new window.File(['x'], 'new.txt', { type: 'text/plain' })); await settle();
      assert.equal(transfers.length, 1, 'the upload is under way'); assert.equal(page.footer(), t('files.uploading', { name: 'new.txt' }) + t('acp.stop'));
      await navigate('s3', 1);
      assert.deepEqual(page.rows().map(row => row.title), ['c.txt'], 'the files of the new conversation are shown');
      assert.equal(page.footer(), '');
      await answered(() => transfers[0].answer(400, { ok: false, error: { code: 'disk_full', message: 'no space left' } }));
      assert.equal(page.alert(), '', 'the refusal of the upload of the conversation before is not shown');
      assert.deepEqual(page.rows().map(row => row.title), ['c.txt']);
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's3', action: 'list', path: '.' }, 'the folder is not listed again for it');
      // An upload that fails on the way — the Host cannot be reached — after the tab has moved on: that failure is not shown either.
      await choose($('input[type="file"]', page.container), new window.File(['y'], 'new.txt', { type: 'text/plain' })); await settle();
      assert.equal(transfers.length, 2);
      await navigate('s4', 1);
      assert.deepEqual(page.rows().map(row => row.title), ['d.txt']);
      await answered(() => transfers[1].fail());
      assert.equal(page.alert(), '', 'the failure of the upload of the conversation before is not shown');
      assert.deepEqual(page.rows().map(row => row.title), ['d.txt']);
      // A file picker closed without choosing a file sends nothing.
      Object.defineProperty(input, 'files', { configurable: true, value: [] });
      const sent = requests.length;
      await use(input, new window.Event('change', { bubbles: true })); await settle();
      assert.deepEqual([requests.length, transfers.length], [sent, 2], 'nothing is sent, and nothing is asked');
      assert.equal(page.footer(), '');
    } finally { await page.unmount(); }
  });
  // ---- The menu of a path ----
  // A gesture on a row, as a browser makes it: a right-click at a point of the row, or the menu key on it (Shift+F10).
  const rightClickOn = element => act(async () => { element.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 40 })); });
  const menuKeyOn = element => act(async () => { element.dispatchEvent(new window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'F10', shiftKey: true })); });
  // The items of the menu the service opened last, asked as the plugin's entry asks for them (index.js, which tests/coverage-client-views-r
  // drives as it is) with the page's real ways: the way to the side chat is handed only where the conversation shows its chat, and here
  // keeps what it is offered.
  const sideChat = [];
  const itemsOf = menus => { const { target } = menus.opened.at(-1); return pathMenuActions(target, { t: locale.t, page: pathMenuPage(target),
    ask: composerState(target.value.sessionId) === 'absent' ? undefined : text => { sideChat.push(text); return true; }, notify: menus.notify }); };
  const ids = items => items.map(item => item.id);
  // An item chosen, as the service runs it, within React's scope — for what it does to the page is drawn at once.
  const chosen = async (menus, action) => { await act(async () => { await menus.choose(action); }); };
  // A composer of the conversation on screen, as the conversation's page shows it (src/client/draft-bridge.js): what it holds, how often
  // it was written to, and whether a message is on its way.
  function composerOf(draft = '') {
    const held = { sending: false, draft, writes: 0 };
    const composer = { getSnapshot: () => ({ sending: held.sending, draft: held.draft }), setDraft(update) { held.writes++; held.draft = typeof update === 'function' ? update(held.draft) : update; } };
    return { held, show: () => showComposer('s1', composer) };
  }

  test('a row of the tree has the app\u2019s own context menu: a right-click hands the service what the row is — the conversation, the tab, the path as the tree reported it and whether it is a file or a folder — and so does the menu key; and the menu offers an item only where it applies', async () => {
    answer('sessionFiles', () => listing([entry('docs', 'directory'), entry('a.txt', 'file', 12)]));
    const menus = createMenuService();
    const page = await openFiles({ menus });
    try {
      await settle();
      await rightClickOn(page.row('docs'));
      assert.deepEqual([menus.opened.length, menus.opened[0].point, menus.opened[0].target], [1, { x: 30, y: 40 },
        { kind: 'remote-workspace-path', value: { sessionId: 's1', tab: 'files', path: 'docs', entry: 'directory', changes: [] } }]);
      // The menu key opens it below the row, for the same row.
      await menuKeyOn(page.row('a.txt'));
      assert.deepEqual([menus.opened.length, menus.opened[1].point, menus.opened[1].target.value], [2, { key: true }, { sessionId: 's1', tab: 'files', path: 'a.txt', entry: 'file', changes: [] }]);
      const of = target => pathMenuActions(target, { t: locale.t, page: pathMenuPage(target), notify: menus.notify });
      // A folder has its two paths, and nothing else: it is not downloaded, referenced or asked about.
      const folder = of(menus.opened[0].target);
      assert.deepEqual([ids(folder), folder.map(item => item.label), folder.some(item => item.separatorBefore)], [['copyPath', 'copyRelativePath'], [t('pathMenu.copyPath'), t('pathMenu.copyRelativePath')], false]);
      // A file: its download, its two paths, and the way to reference it. No question to a side chat: no conversation is showing its chat here.
      const file = of(menus.opened[1].target);
      assert.deepEqual([ids(file), file.map(item => !!item.separatorBefore)], [['download', 'copyPath', 'copyRelativePath', 'reference'], [false, true, false, true]], 'each group is set apart from the one before it');
      assert.deepEqual([file[0].label, file[0].icon, file[0].disabled, file[3].label], [t('pathMenu.download'), { key: 'remote-ssh.menu.download' }, false, t('pathMenu.reference')]);
      // The items are decided as the page stands when the menu opens: while a read is under way the download is offered and not available, as the document\u2019s own download is.
      const reading = deferred(); answer('sessionFiles', () => reading.promise);
      await clickOn(page.row('a.txt'));
      await rightClickOn(page.row('a.txt'));
      assert.equal(itemsOf(menus)[0].disabled, true);
    } finally { await page.unmount(); }
    // Where the Host has not said where the workspace is, the absolute path is not offered: it is not made up.
    answer('sessionFiles', () => ({ ok: true, entries: [entry('a.txt', 'file', 12)] }));
    const unsaid = createMenuService();
    const unsaidPage = await openFiles({ menus: unsaid });
    try {
      await settle(); await rightClickOn(unsaidPage.row('a.txt'));
      assert.deepEqual(ids(itemsOf(unsaid)), ['download', 'copyRelativePath', 'reference']);
    } finally { await unsaidPage.unmount(); }
  });

  test('a file is downloaded from its row without being opened first: where to save is asked for before anything is requested — the file\u2019s own name suggested — then the file is streamed to that place and kept there once the Host\u2019s receipt says it arrived intact; closing the dialog without a place downloads nothing', async () => {
    const file = bytes('row one\nrow two\n');
    answer('sessionFiles', args => args.action === 'read' ? readFile('# a plan\n') : listing([entry('docs', 'directory'), entry('a.txt', 'file', file.length)]));
    const choosing = deferred();
    offerSavePicker(() => choosing.promise);
    const sending = willSend(file.length + TRANSFER_RECEIPT_BYTES);
    disk.set('a.txt', 'what was there');
    const menus = createMenuService();
    const page = await openFiles({ menus });
    try {
      await settle(); await rightClickOn(page.row('a.txt'));
      const download = itemsOf(menus)[0];
      assert.equal(download.id, 'download');
      assert.equal(page.control(t('agents.download')), undefined, 'the file is not open, so the document\u2019s own download is not on the page');
      // Choosing the item asks the browser where to save, by the file\u2019s name; nothing is asked of the Host, and no byte of the file is requested.
      await act(async () => { await chosen(menus, download); });
      const seen = [picks.map(pick => pick.name), fetched(), page.files().getAttribute('aria-busy')];
      assert.deepEqual(seen, [['a.txt'], 0, 'true'], 'in the choice\u2019s own call stack the place is asked for');
      assert.deepEqual([asked('sessionFiles').filter(args => args.action === 'read'), $('progress', page.container)], [[], null], 'the file is not opened, or read, to be downloaded; and nothing is counted');
      await answered(() => choosing.resolve({ name: 'a.txt' }));
      assert.deepEqual([fetched(), requests.find(request => request.method === 'session-download').url, writables.length], [1, BASE + '/session-download?sessionId=s1&path=a.txt&receipt=1', 1], 'only once a place is chosen is the file asked for, to be written there');
      assert.equal(page.footer(), t('files.downloading', { name: 'a.txt' }) + t('acp.stop'));
      await answered(() => sending.send(file, receipt({ ok: true, version: 'sha256:1' }))); await answered(() => sending.end());
      assert.deepEqual([writables[0].closed, disk.get('a.txt')], [true, file]);
      assert.deepEqual([page.files().getAttribute('aria-busy'), page.alert(), page.notice(), page.editor(), asked('sessionFiles').filter(args => args.action === 'read').length], ['false', '', null, null, 0], 'the page is as it was, with no file opened');
      assert.equal(closeTab(page), 'closed');
      // The dialog is closed without choosing a place: nothing is requested and nothing written, and it is said as a stopped download is.
      offerSavePicker(Object.assign(new Error('The user aborted a request.'), { name: 'AbortError' }));
      await rightClickOn(page.row('a.txt'));
      await act(async () => { await chosen(menus, itemsOf(menus)[0]); }); await settle();
      assert.deepEqual([fetched(), writables.length, disk.get('a.txt'), page.notice()?.textContent.trim(), page.files().getAttribute('aria-busy')], [1, 1, file, t('files.downloadStopped'), 'false']);
    } finally { await page.unmount(); }
  });

  test('from the menu a path is copied as the tree reported it, and — where the Host said where the workspace is — as it is on the host; that it was copied is said briefly. Where the browser does not let the page copy, the path is shown on the page, to be copied by hand, and that is said', async () => {
    answer('sessionFiles', args => args.action === 'list' && args.path === 'docs' ? listing([entry('a.txt', 'file', 12)], 'docs') : listing([entry('docs', 'directory')]));
    const menus = createMenuService();
    const page = await openFiles({ menus });
    const copied = [];
    try {
      await settle(); await clickOn(page.row('docs')); await settle();
      await rightClickOn(page.row('docs/a.txt'));
      const items = itemsOf(menus), item = id => items.find(item => item.id === id);
      // The browser lets the page copy: each path as it stands, and a word that it was copied.
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { copied.push(text); } } });
      await chosen(menus, item('copyRelativePath')); await chosen(menus, item('copyPath'));
      assert.deepEqual([copied, menus.notices], [['docs/a.txt', '/home/me/proj/docs/a.txt'], [{ message: t('pathMenu.copied'), success: true }, { message: t('pathMenu.copied'), success: true }]]);
      // The browser refuses: the path is on the page, in a line that can be read and selected, and it says why. Nothing says it was copied.
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new DOMException('Document is not focused', 'NotAllowedError'); } } });
      await chosen(menus, item('copyPath'));
      assert.deepEqual([copied.length, menus.notices.length, $('span', page.notice()).textContent, page.notice().getAttribute('role')], [2, 2, t('pathMenu.copyRefused', { path: '/home/me/proj/docs/a.txt' }), 'status']);
      await chosen(menus, item('copyRelativePath'));
      assert.equal($('span', page.notice()).textContent, t('pathMenu.copyRefused', { path: 'docs/a.txt' }), 'the line follows the last path that could not be copied');
      // A browser with no clipboard to offer the page is refused all the same.
      delete navigator.clipboard;
      await chosen(menus, item('copyRelativePath'));
      assert.deepEqual([$('span', page.notice()).textContent, copied.length], [t('pathMenu.copyRefused', { path: 'docs/a.txt' }), 2]);
    } finally { delete navigator.clipboard; await page.unmount(); }
  });

  test('a path is referenced in the composer of its conversation only while that conversation shows its composer, and a message is not on its way: what goes into the draft is the path as reported — for a file Git reported as changed, with what Git said of it, and no number Git did not give — and nothing is sent or attached. Where it cannot go in, that is said. A question to the side chat, carrying the same words, is offered only where the conversation shows its chat', async () => {
    answer('sessionFiles', () => listing([entry('docs', 'directory'), entry('a.txt', 'file', 12)]));
    answer('gitStatus', { ok: true, branch: 'main', unstaged: [{ path: 'src/app.js', status: 'modified', additions: 3, deletions: 1 }, { path: 'notes/new.txt', status: 'untracked' }, { path: 'gone.txt', status: 'deleted' }],
      staged: [{ path: 'src/app.js', status: 'added', additions: 12 }, { path: 'both.txt', status: 'renamed', from: 'old.txt', additions: 4, deletions: 2 }] });
    const menus = createMenuService();
    const page = await openFiles({ menus });
    const by = (items, id) => items.find(item => item.id === id);
    try {
      await settle();
      // No page of the conversation shows its composer: the item is there, and choosing it says that nothing was written.
      await rightClickOn(page.row('a.txt'));
      const unshown = itemsOf(menus);
      assert.deepEqual([ids(unshown), unshown.some(item => item.id === 'sideChat')], [['download', 'copyPath', 'copyRelativePath', 'reference'], false], 'no side chat is offered where the conversation shows no chat');
      await chosen(menus, by(unshown, 'reference'));
      assert.deepEqual(menus.notices, [{ message: t('pathMenu.noComposer'), success: false }]);
      assert.deepEqual([composerState('s1'), sideChat], ['absent', []]);
      // The conversation shows its composer: the reference goes after what the draft holds, set apart from it; nothing is said, for it is on screen.
      const composer = composerOf('look at this: '), shown = composer.show();
      await rightClickOn(page.row('a.txt'));
      const file = itemsOf(menus);
      assert.deepEqual([ids(file), file.at(-1).label], [['download', 'copyPath', 'copyRelativePath', 'reference', 'sideChat'], t('acp.askInSideChat')]);
      await chosen(menus, by(file, 'reference'));
      assert.deepEqual([composer.held, menus.notices.length], [{ sending: false, draft: 'look at this: `a.txt`', writes: 1 }, 1]);
      assert.equal(asked('sessionFiles').length, 1, 'nothing is sent, and no file is attached: the Host is asked for nothing');
      // A change: the menu of its row has the way into the editor, and its reference carries what Git said of it, list by list — the
      // status, and each count where Git counted it.
      await clickOn(page.tab(t('files.view.git'))); await settle();
      const rowOf = path => $$('.rssh-files-row', page.container).find(row => row.title === path);
      const menuFor = async path => { await rightClickOn(rowOf(path)); return itemsOf(menus); };
      const both = await menuFor('src/app.js');
      assert.deepEqual([ids(both), both[0].label], [['open', 'copyPath', 'copyRelativePath', 'reference', 'sideChat'], t('git.openFile')]);
      assert.deepEqual(menus.opened.at(-1).target.value.changes, [{ list: 'unstaged', status: 'modified', additions: 3, deletions: 1 }, { list: 'staged', status: 'added', additions: 12 }]);
      await chosen(menus, by(both, 'reference'));
      assert.equal(composer.held.draft, 'look at this: `a.txt` `src/app.js`（未暂存：修改 +3 −1；已暂存：新增 +12）', 'a count Git did not give is not written: the version in the index has no deletions to its name');
      await chosen(menus, by(await menuFor('notes/new.txt'), 'reference'));
      assert.equal(composer.held.draft.endsWith('`notes/new.txt`（未暂存：未跟踪）'), true, 'a file Git counts nothing of has no number');
      await chosen(menus, by(await menuFor('both.txt'), 'reference'));
      assert.equal(composer.held.draft.endsWith('`both.txt`（已暂存：重命名 +4 −2）'), true);
      // A file Git reports as deleted has nothing to open in the editor, as the button under its diff has not; what became of it is still referenced.
      const gone = await menuFor('gone.txt');
      assert.deepEqual([ids(gone), by(gone, 'reference').label], [['copyPath', 'copyRelativePath', 'reference', 'sideChat'], t('pathMenu.reference')]);
      // The way into the editor is the one under the diff: the file is opened in the view below the tree, in the files view.
      await chosen(menus, by(await menuFor('src/app.js'), 'open'));
      await settle();
      assert.deepEqual([page.tab(t('files.view.files')).getAttribute('aria-selected'), asked('sessionFiles').find(args => args.action === 'read')], ['true', { sessionId: 's1', action: 'read', path: 'src/app.js' }]);
      // The question to the side chat carries the same words as the reference does.
      sideChat.length = 0;
      await clickOn(page.tab(t('files.view.git'))); await settle();
      await chosen(menus, by(await menuFor('src/app.js'), 'sideChat'));
      assert.deepEqual(sideChat, ['`src/app.js`（未暂存：修改 +3 −1；已暂存：新增 +12）']);
      assert.equal(composer.held.writes, 4, 'a question to the side chat writes nothing into the draft of the conversation');
      // While a message of the conversation is on its way the draft cannot change: that is said, and nothing is written.
      composer.held.sending = true;
      await chosen(menus, by(await menuFor('src/app.js'), 'reference'));
      assert.deepEqual([menus.notices.at(-1), composer.held.writes], [{ message: t('pathMenu.sending'), success: false }, 4]);
      composer.held.sending = false;
      // The conversation stops showing its composer: no question is offered any more, and a reference says it went nowhere.
      shown();
      const left = await menuFor('src/app.js');
      assert.deepEqual([ids(left), composerState('s1')], [['open', 'copyPath', 'copyRelativePath', 'reference'], 'absent']);
      await chosen(menus, by(left, 'reference'));
      assert.equal(menus.notices.at(-1).message, t('pathMenu.noComposer'));
    } finally { await page.unmount(); }
  });

  test('a navigation the app asks of the tab that names a line with its path — as a tool of the conversation does — brings the file to that line once it is shown; one that names no line, or none a file has, opens the file as before', async () => {
    const code = 'const one = 1;\nconst two = 2;\nconst three = 3;\nconst four = 4;\n', text = 'alpha\nbeta\ngamma\ndelta\n';
    answer('sessionFiles', args => args.action === 'read' ? readFile(args.path === 'app.js' ? code : text) : listing([entry('app.js', 'file', code.length), entry('notes.txt', 'file', text.length)]));
    const page = await openFiles();
    const show = async params => { page.navigation.params = params; page.navigation.revision++; await page.rerender(Files, { sessionId: 's1', useTabInfo: () => ({ tab: { id: 'files', navigation: page.navigation } }) }); await settle(); };
    try {
      await settle();
      // A code preview has one element to a line: that line is scrolled to and marked.
      await show({ path: 'app.js', line: 3 });
      const line = $('.rssh-files-code-line[data-line="3"]', page.container);
      // (The row of the file in the tree is brought into view too, as the current one.)
      assert.deepEqual([asked('sessionFiles').find(args => args.action === 'read'), scrolledIntoView.filter(([element]) => element.hasAttribute('data-line')).map(([element, options]) => [element.dataset.line, options.block]), line.classList.contains('rssh-files-line-target')],
        [{ sessionId: 's1', action: 'read', path: 'app.js' }, [['3', 'center']], true]);
      // A plain editor has one text area: the line is selected, which brings it into view.
      await show({ path: 'notes.txt', line: 2 });
      const selected = () => page.editor().value.slice(page.editor().selectionStart, page.editor().selectionEnd);
      assert.equal(selected(), 'beta');
      // With no line named, the file opens as it did: no line is looked for — none is selected, and the editor is left as it was.
      let selections = 0;
      const editor = page.editor(), select = editor.setSelectionRange.bind(editor);
      editor.setSelectionRange = (...range) => { selections++; select(...range); };
      await show({ path: 'notes.txt' });
      assert.deepEqual([selections, selected()], [0, 'beta']);
      // A line that is no line of a file — a file has no line 0, and a line is a whole number — is not looked for either.
      await show({ path: 'notes.txt', line: 0 }); await show({ path: 'notes.txt', line: '2' }); await show({ path: 'notes.txt', line: 2.5 });
      assert.deepEqual([selections, selected()], [0, 'beta'], 'no line is selected: the file is opened as it is');
    } finally { await page.unmount(); }
  });

  test('what the page gives the menu is the page as it stands — where the Host said the workspace is, and its download, its opening and its notice line — and it is taken back when the page goes', async () => {
    const root = deferred(); answer('sessionFiles', () => root.promise);
    const page = await openFiles();
    const target = pathMenuTarget('s1', 'files', { path: 'a.txt', entry: 'file' });
    try {
      assert.equal(pathMenuPage(target).root, '', 'the Host has not yet said where the workspace is');
      await answered(() => root.resolve(listing([entry('a.txt', 'file', 12)])));
      assert.equal(pathMenuPage(target).root, '/home/me/proj');
      pathMenuPage(target).say('a word about the page');
      await settle();
      assert.equal($('span', page.notice()).textContent, 'a word about the page');
      await act(async () => { pathMenuPage(target).open('a.txt'); }); await settle();
      assert.equal(asked('sessionFiles').at(-1).action, 'read');
      // Another conversation\u2019s tab, or another tab, is not this page.
      assert.equal(pathMenuPage(pathMenuTarget('s2', 'files', { path: 'a.txt', entry: 'file' })), undefined);
      assert.equal(pathMenuPage(pathMenuTarget('s1', 'other', { path: 'a.txt', entry: 'file' })), undefined);
    } finally { await page.unmount(); }
    assert.equal(pathMenuPage(target), undefined, 'nothing of the page is left for a menu to act on');
  });
}
