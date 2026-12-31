import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('coverage-client-views-d.test.mjs');

import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// The plugin's own controls and pages, drawn into a real DOM and used as a person uses them: buttons clicked, text
// typed, keys pressed, and every request answered by a stand-in for the Host's API. What is not real here is what
// surrounds them in the app — the window, its styles and DSH's locale — and the Host itself: `fetch` is answered from
// a table each test writes. The page's layout is not computed by this DOM either; where a part of the page reads how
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
  // A loader's clock asks the page for one frame when a loader is drawn (ongoing-loader-clock.js); jsdom paints none,
  // and no test here needs one painted, so the request is answered with a frame that never runs.
  globalThis.requestAnimationFrame ??= () => 1;
  globalThis.cancelAnimationFrame ??= () => {};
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
  test('the copy control writes its text, waits while it does, says so, and offers the copy again two seconds later', async t => {
    const copy = clipboard(t);
    const page = await mount(ui.CopyButton, { text: 'first line\nsecond line', labels });
    const button = page.container.querySelector('button');
    try {
      assert.equal(button.textContent, '复制这段', 'the caption is the one the labels give');
      assert.equal(button.getAttribute('aria-label'), '复制这段', 'and so is its name to the page');
      assert.equal(button.getAttribute('title'), '复制这段');
      assert.equal(button.disabled, false);
      await clickOn(button);
      assert.deepEqual(copy.writes, ['first line\nsecond line'], 'the text is written to the clipboard');
      assert.equal(button.disabled, true, 'while the copy is being made the control waits');
      assert.equal(page.container.querySelector('[role="status"]'), null, 'and nothing is said to have been done yet');
      await act(async () => { copy.succeed(); });
      assert.equal(button.disabled, false);
      assert.equal(page.container.querySelector('[role="status"].rsui-copy-feedback').textContent, '已复制这段', 'what was done is said');
      assert.equal(button.getAttribute('aria-label'), '已复制这段');
      assert.equal(button.querySelector('svg').innerHTML.replace(/rssh-icon-[\w-]*-/g, ''), await geometry(React.createElement(NativeIcon, { name: 'check' })), 'the mark is a check');
      await act(async () => { await sleep(2100); });
      assert.equal(page.container.querySelector('[role="status"].rsui-copy-feedback'), null, 'the notice leaves after two seconds');
      assert.equal(button.textContent, '复制这段', 'and the copy is offered again');
      // A second copy of the same text is made when asked again.
      await clickOn(button); await act(async () => { copy.succeed(); });
      assert.deepEqual(copy.writes, ['first line\nsecond line', 'first line\nsecond line']);
    } finally { await page.unmount(); }
  });
  test('where the page has no clipboard to write to, the copy control says the text must be copied by hand', async () => {
    delete window.navigator.clipboard;
    const page = await mount(ui.CopyButton, { text: 'x', labels });
    try {
      const button = page.container.querySelector('button');
      await clickOn(button);
      const alert = page.container.querySelector('[role="alert"].rsui-copy-error');
      assert.equal(alert.textContent, '请手动复制');
      assert.equal(button.disabled, false, 'the control can be tried again');
    } finally { await page.unmount(); }
  });
  test('a copy the clipboard refuses is said to have failed, and a change of the text offers a fresh copy of the new text', async t => {
    const copy = clipboard(t);
    const page = await mount(ui.CopyButton, { text: 'before', labels });
    try {
      const button = page.container.querySelector('button');
      await clickOn(button); await act(async () => { copy.fail(); });
      assert.equal(page.container.querySelector('[role="alert"].rsui-copy-error').textContent, '请手动复制');
      await page.rerender(ui.CopyButton, { text: 'after', labels });
      assert.equal(page.container.querySelector('[role="alert"]'), null, 'the failure was of the earlier text');
      assert.equal(button.textContent, '复制这段');
      await clickOn(button); await act(async () => { copy.succeed(); });
      assert.deepEqual(copy.writes, ['before', 'after'], 'the new text is what is copied');
    } finally { await page.unmount(); }
  });
  test('an icon-only copy control carries its name to the page and no caption, and keeps the name given to it', async () => {
    const page = await mount(ui.CopyButton, { text: 'x', labels, iconOnly: true, 'aria-label': '复制命令', title: '复制这条命令', className: 'extra', disabled: true });
    try {
      const button = page.container.querySelector('button');
      assert.equal(button.textContent, '', 'no caption is drawn');
      assert.equal(button.getAttribute('data-icon-only'), 'true');
      assert.equal(button.getAttribute('aria-label'), '复制命令', 'the name given is kept');
      assert.equal(button.getAttribute('title'), '复制这条命令');
      assert.ok(button.classList.contains('rsui-text-action') && button.classList.contains('extra'));
      assert.equal(button.disabled, true, 'a disabled control stays disabled');
    } finally { await page.unmount(); }
  });
  test('the icons the plugin names by their purpose are drawn with the marks they stand for, hidden unless named', async () => {
    const marksOf = container => [...container.querySelectorAll('svg')].map(icon => icon.innerHTML.replace(/rssh-icon-[\w-]*-/g, ''));
    const aliases = React.createElement('div', null, React.createElement(ui.IconGaugeOutlineRegular), React.createElement(ui.IconChevronDownOutlineRegular), React.createElement(ui.IconFolderOpenOutline16));
    const marks = React.createElement('div', null, React.createElement(NativeIcon, { name: 'usage' }), React.createElement(NativeIcon, { name: 'chevron-down' }), React.createElement(NativeIcon, { name: 'folder-open' }));
    const page = await mount(aliases, {});
    const other = await mount(marks, {});
    try {
      assert.deepEqual(marksOf(page.container), marksOf(other.container), 'a gauge is the usage mark, a chevron the down chevron, a folder the open folder');
      assert.equal(page.container.querySelector('svg').getAttribute('aria-hidden'), 'true', 'a mark without a name is hidden from the page');
      assert.equal(page.container.querySelector('svg').getAttribute('role'), null);
      assert.ok(['none', '0 0 auto'].includes(page.container.querySelector('svg').style.flex), 'the mark keeps its own width beside text');
    } finally { await page.unmount(); await other.unmount(); }
    const named = await mount(() => React.createElement(ui.IconSidebarOutlineRegular, { 'aria-label': '边栏', style: { color: 'red' } }), {});
    try {
      const icon = named.container.querySelector('svg');
      assert.equal(icon.getAttribute('aria-hidden'), null); assert.equal(icon.getAttribute('role'), 'img', 'a named mark is an image');
      assert.equal(icon.style.color, 'red', 'and takes the colour given to it');
    } finally { await named.unmount(); }
  });

  // ---- disclosure.js, workspaces.js and transcript-scroll.js: the decisions behind what is drawn ----
  test('a disclosure tells the page where the reader is about to read, before or after the layout changes, and only for an element', () => {
    const seen = [];
    const anchor = { dispatchEvent: event => seen.push(event) };
    requestReadingIntent(anchor); requestReadingIntent(anchor, true); requestReadingIntent(null); requestReadingIntent(undefined, true);
    assert.equal(seen.length, 2, 'nothing is told for no element');
    assert.equal(seen[0].type, 'rssh:reading-intent'); assert.equal(seen[0].bubbles, true);
    assert.deepEqual({ anchor: seen[0].detail.anchor, afterLayout: seen[0].detail.afterLayout }, { anchor, afterLayout: false });
    assert.deepEqual({ anchor: seen[1].detail.anchor, afterLayout: seen[1].detail.afterLayout }, { anchor, afterLayout: true }, 'the second form is told after the layout changed');
  });

  test('where a process body is scrolled when it opens, follows its running output, or becomes bounded', () => {
    const at = { scrollTop: 100, scrollHeight: 500, clientHeight: 100 };
    assert.deepEqual(boundedProcessScroll({ scrollTop: 0, scrollHeight: 500, clientHeight: 100 }, { open: false, scrollBody: true }), { top: null, following: false }, 'closed: left where it is');
    assert.deepEqual(boundedProcessScroll({ scrollTop: 0, scrollHeight: 500, clientHeight: 100 }, { open: true, scrollBody: true, flat: true }), { top: null, following: false }, 'flat: nothing to scroll');
    assert.deepEqual(boundedProcessScroll({ scrollTop: 0, scrollHeight: 500, clientHeight: 100 }, { open: true, scrollBody: false }), { top: null, following: false });
    assert.deepEqual(boundedProcessScroll({ scrollTop: NaN, scrollHeight: 500, clientHeight: 100 }, { open: true, wasOpen: false, scrollBody: true, running: true }), { top: null, following: false }, 'numbers that are not numbers move nothing');
    assert.deepEqual(boundedProcessScroll({ scrollTop: 0, scrollHeight: 500, clientHeight: 100 }, { open: true, wasOpen: false, scrollBody: true, running: false }), { top: 0, following: false }, 'opened on a process that is not running: at its first line');
    assert.deepEqual(boundedProcessScroll({ scrollTop: 0, scrollHeight: 500, clientHeight: 100 }, { open: true, wasOpen: false, scrollBody: true, running: true }), { top: 400, following: true }, 'opened on a running process: at its newest output, and following it');
    assert.deepEqual(boundedProcessScroll({ scrollTop: 120, scrollHeight: 500, clientHeight: 100 }, { open: true, wasOpen: true, wasBounded: false, scrollBody: true, running: true }), { top: null, following: false }, 'a body that became bounded while open is not an opening: the reading position stays');
    assert.deepEqual(boundedProcessScroll(at, { open: true, wasOpen: true, wasBounded: true, scrollBody: true, running: true, following: true }), { top: 400, following: true }, 'following a running process: kept at its newest output');
    assert.deepEqual(boundedProcessScroll(at, { open: true, wasOpen: true, wasBounded: true, scrollBody: true, running: true, following: false }), { top: null, following: false }, 'a reader who scrolled away is not pulled back');
    assert.deepEqual(boundedProcessScroll(at, { open: true, wasOpen: true, wasBounded: true, scrollBody: true, running: false, following: true }), { top: null, following: false }, 'nor is a reader followed once the process has stopped');
  });

  test('whether a scroll is at the tail of its body, and whether a scroll may start following it again', () => {
    assert.equal(processScrollFollowsTail({ scrollTop: 268, scrollHeight: 500, clientHeight: 200 }), true, 'within 32 pixels of the end is at the tail');
    assert.equal(processScrollFollowsTail({ scrollTop: 267, scrollHeight: 500, clientHeight: 200 }), false);
    assert.equal(processScrollFollowsTail({ scrollTop: 400, scrollHeight: 500, clientHeight: 200 }), true, 'past the end counts as at it');
    assert.equal(processScrollFollowsTail({ scrollTop: -5, scrollHeight: 100, clientHeight: 200 }), true, 'a body shorter than its viewport is at its tail wherever it is scrolled');
    assert.equal(processScrollFollowsTail({ scrollTop: NaN, scrollHeight: 100, clientHeight: 200 }), false);
    assert.equal(processScrollFollowsTail({ scrollTop: 250, scrollHeight: 500, clientHeight: 200 }), false, 'fifty pixels from the end is not at the tail by default');
    assert.equal(processScrollFollowsTail({ scrollTop: 250, scrollHeight: 500, clientHeight: 200 }, 100), true, 'but is within a wider distance given');
    const atTail = { scrollTop: 290, scrollHeight: 500, clientHeight: 200 };
    assert.equal(processScrollUpdate(atTail, { following: true, previousTop: 280 }), true, 'a scroll at the tail by a reader who was following keeps following');
    assert.equal(processScrollUpdate(atTail, { following: false, previousTop: 280 }), false, 'one who was not following does not start by a scroll alone');
    assert.equal(processScrollUpdate(atTail, { following: false, intent: 1, previousTop: 290 }), true, 'a wheel or key downward at the tail starts following again');
    assert.equal(processScrollUpdate(atTail, { following: false, intent: -1, previousTop: 280 }), false, 'an intent upward never does');
    assert.equal(processScrollUpdate(atTail, { following: true, intent: -1, previousTop: 280 }), false, 'upward intent wins even over following');
    assert.equal(processScrollUpdate(atTail, { following: false, pointer: true, previousTop: 280 }), true, 'a scrollbar dragged down at the tail starts following');
    assert.equal(processScrollUpdate(atTail, { following: false, pointer: true, previousTop: 300 }), false, 'one dragged up does not');
    assert.equal(processScrollUpdate(atTail, { following: true, previousTop: 300 }), false, 'a scroll upward is not a following scroll');
    assert.equal(processScrollUpdate(atTail, { following: true, previousTop: NaN }), false, 'nor one whose start is unknown');
    assert.equal(processScrollUpdate({ scrollTop: 100, scrollHeight: 500, clientHeight: 200 }, { following: true, intent: 1, previousTop: 90 }), false, 'and nothing follows away from the tail');
  });

  test('the glyphs a disclosure draws with: the process icon or a state check, and a leading that becomes a chevron on hover', () => {
    const icon = FlowIcon({ kind: 'read' });
    assert.equal(icon.props.name, 'read'); assert.equal(icon.props.size, 14); assert.equal(icon.props.className, 'rssh-flow-icon');
    assert.equal(FlowIcon({}).props.name, 'tool', 'a disclosure without a kind shows the tool icon');
    assert.equal(FlowIcon({ kind: 'state' }).props.name, 'state-check');
    const leading = DisclosureLeading({ icon: 'the icon' });
    assert.equal(leading.props.className, 'rssh-disclosure-leading'); assert.equal(leading.props['aria-hidden'], true, 'the leading is decoration to the page');
    assert.equal(leading.props.children[0].props.children, 'the icon'); assert.equal(leading.props.children[1].props.name, 'chevron-down');
  });

  test('each opening of the add-workspace flow has its own time: a result from an earlier opening, or one after it closed, is not accepted', () => {
    const life = createFlowLifetime();
    assert.equal(life.accepts(life.current()), false, 'nothing is accepted before it opens');
    const first = life.open();
    assert.equal(life.accepts(first), true, 'the opening accepts its own results'); assert.equal(life.accepts(first + 1), false, 'and not those of another');
    assert.equal(life.settle(first), true, 'a result may settle it'); assert.equal(life.accepts(first), false, 'and then nothing more is accepted for it');
    assert.equal(life.settle(first), false, 'nor settled a second time');
    const second = life.open();
    assert.equal(life.accepts(second), true); assert.equal(life.accepts(first), false, 'an earlier opening stays closed');
    life.close();
    assert.equal(life.accepts(second), false, 'a closed opening accepts nothing, not even what it was waiting for');
    assert.equal(life.settle(second), false);
    assert.equal(life.open(), second + 2, 'opening again begins a new time: closing was one too');
  });

  test('a remote workspace is sent only with a connection and a clean directory, and a worktree only with a branch git could create', () => {
    assert.deepEqual(remoteWorkspacePayload({ profileId: '', remotePath: '/p' }), { error: 'invalid' }, 'a connection is required');
    assert.deepEqual(remoteWorkspacePayload({ profileId: 'p1', remotePath: '   ' }), { error: 'invalid' }, 'and a directory');
    for (const remotePath of ['/p\0', '/p\n', '/p\r']) assert.deepEqual(remoteWorkspacePayload({ profileId: 'p1', remotePath }), { error: 'invalid' }, JSON.stringify(remotePath));
    assert.deepEqual(remoteWorkspacePayload({ profileId: 'p1', remotePath: '  /home/me/proj  ', worktree: false }), { value: { profileId: 'p1', remotePath: '/home/me/proj' } }, 'the directory is trimmed, and no worktree is sent for');
    for (const branch of ['', '  ', '-feature', 'a..b', 'my branch', 'a;b', 'branch~1']) assert.deepEqual(remoteWorkspacePayload({ profileId: 'p1', remotePath: '/p', worktree: true, branch, base: '' }), { error: 'invalidBranch' }, JSON.stringify(branch));
    for (const base of ['-main', 'main\0']) assert.deepEqual(remoteWorkspacePayload({ profileId: 'p1', remotePath: '/p', worktree: true, branch: 'feat', base }), { error: 'invalidBranch' }, JSON.stringify(base));
    assert.deepEqual(remoteWorkspacePayload({ profileId: 'p1', remotePath: '/p', worktree: true, branch: ' feat/x ', base: '  ' }), { value: { profileId: 'p1', remotePath: '/p', worktree: { branch: 'feat/x' } } }, 'no base means the base is left to the Host');
    assert.deepEqual(remoteWorkspacePayload({ profileId: 'p1', remotePath: '/p', worktree: true, branch: 'feat/x_1.2', base: ' main\n ' }), { value: { profileId: 'p1', remotePath: '/p', worktree: { branch: 'feat/x_1.2', base: 'main' } } }, 'a base is trimmed like the branch');
  });

  test('every directory from the root down to a path is a step that can be taken back', () => {
    assert.deepEqual(pathCrumbs('/'), [{ path: '/', name: '/' }]);
    assert.deepEqual(pathCrumbs('/home/me/proj/'), [{ path: '/', name: '/' }, { path: '/home', name: 'home' }, { path: '/home/me', name: 'me' }, { path: '/home/me/proj', name: 'proj' }], 'a trailing slash adds no step');
    assert.deepEqual(pathCrumbs('//a//b'), [{ path: '/', name: '/' }, { path: '/a', name: 'a' }, { path: '/a/b', name: 'b' }], 'empty steps are dropped');
    for (const path of ['', 'relative/path', undefined, null, 42]) assert.deepEqual(pathCrumbs(path), [], JSON.stringify(path));
  });

  test('a reading position is restored only inside the same viewport, lifetime and gesture, and only with numbers to restore it by', () => {
    const current = { viewport: 'v', content: 'c', lifetime: 3, interaction: 5, live: true, following: false, visible: true, offset: 40, scrollTop: 300 };
    const saved = { viewport: 'v', content: 'c', lifetime: 3, interaction: 5, offset: 90 };
    assert.equal(readingAnchorScrollTop(null, current), null); assert.equal(readingAnchorScrollTop(saved, null), null);
    assert.equal(readingAnchorScrollTop(saved, { ...current, following: true }), null, 'a reader at the tail is left at the tail');
    assert.equal(readingAnchorScrollTop(saved, { ...current, visible: false }), null);
    assert.equal(readingAnchorScrollTop(saved, { ...current, interaction: 6 }), null, 'a gesture since then gives up the position');
    assert.equal(readingAnchorScrollTop(saved, { ...current, viewport: 'other' }), null, 'as does another viewport');
    assert.equal(readingAnchorScrollTop(saved, { ...current, content: 'other' }), null, 'another content element');
    assert.equal(readingAnchorScrollTop(saved, { ...current, lifetime: 4 }), null, 'or another lifetime of the page');
    assert.equal(readingAnchorScrollTop(saved, { ...current, live: false }), null);
    assert.equal(readingAnchorScrollTop({ ...saved, offset: NaN }, current), null, 'a saved offset that is not a number restores nothing');
    assert.equal(readingAnchorScrollTop(saved, { ...current, offset: Infinity }), null, 'nor one measured now that is not a number');
    assert.equal(readingAnchorScrollTop(saved, { ...current, scrollTop: NaN }), null, 'nor a scroll position that is not a number');
    // The element read before is now 50 pixels higher on the page; the page is scrolled 50 pixels less to keep it where it was.
    assert.equal(readingAnchorScrollTop(saved, current), 250);
    assert.equal(readingAnchorScrollTop({ ...saved, offset: 10 }, { ...current, offset: 40 }), 330, 'and lower');
    assert.equal(readingAnchorScrollTop({ ...saved, offset: 10 }, { ...current, offset: 40, scrollTop: 10 }), 40, 'never above the top of the page');
  });

  // ---- native-text-controls.js ----
  const textLabels = { codeLabel: () => '代码', wrapLabel: '换行', unwrapLabel: '不换行', expand: count => `再显示 ${count} 行`, collapse: '收起', expandAria: count => `展开另外 ${count} 行`, collapseAria: '收起这些行',
    copy: '复制', copied: '已复制', copyFailed: '复制失败', window: (shown, total) => `${shown} / 共 ${total} 行`, running: '运行中', failed: '失败', done: '完成', signal: signal => `被 ${signal} 终止`,
    exitCode: code => `退出码 ${code}`, noExitCode: '没有退出码', noOutput: '没有输出', commandLine: n => `命令行 ${n}` };
  const rows = (count, prefix = 'line') => Array.from({ length: count }, (_, index) => ({ text: `${prefix} ${index + 1}` }));
  const codeText = pre => pre.querySelector('code').textContent;
  test('a long block shows its first and last lines with a count between, and expands to every line and collapses again', async () => {
    const page = await mount(ui.TextBlock, { rows: rows(50), maxLines: 10, lang: 'js', label: 'server.js', labels: textLabels, before: 'before', after: 'after' });
    try {
      const block = page.container.querySelector('section.rssh-native-code-block.rssh-native-code-card');
      assert.equal(block.getAttribute('aria-label'), 'server.js'); assert.equal(block.querySelector('.rssh-native-text-language').textContent, 'js');
      assert.equal(block.querySelector('.rssh-native-text-title').textContent, 'server.js');
      assert.equal(block.querySelector('.rssh-native-code-banner-wrap .rssh-native-text-header'), block.querySelector('.rssh-native-text-header'), 'the header sits in the banner');
      const pres = () => [...block.querySelectorAll('pre.rssh-native-code-plain')];
      assert.deepEqual(pres().map(codeText), ['line 1\nline 2\nline 3\nline 4\nline 5', 'line 46\nline 47\nline 48\nline 49\nline 50'], 'the first five and the last five lines are shown');
      const expand = block.querySelector('button.rssh-native-read-expand');
      assert.equal(expand.textContent, '再显示 40 行', 'the count between is said'); assert.equal(expand.getAttribute('aria-expanded'), 'false'); assert.equal(expand.getAttribute('aria-label'), '展开另外 40 行');
      assert.equal(expand.getAttribute('aria-controls'), block.querySelector('.rssh-native-code-content').id, 'the control names what it opens');
      assert.equal(text(block).includes('before') && text(block).includes('after'), true, 'what is placed before and after is drawn');
      await clickOn(expand);
      assert.equal(pres().length, 1, 'expanded, the lines are one piece'); assert.equal(codeText(pres()[0]).split('\n').length, 50); assert.equal(codeText(pres()[0]).startsWith('line 1\nline 2'), true);
      assert.equal(expand.textContent, '收起', 'and the same control offers to collapse'); assert.equal(expand.getAttribute('aria-expanded'), 'true'); assert.equal(expand.getAttribute('aria-label'), '收起这些行');
      await clickOn(expand);
      assert.equal(pres().length, 2, 'collapsed, the middle is hidden again'); assert.equal(expand.textContent, '再显示 40 行');
    } finally { await page.unmount(); }
  });
  test('a short block has nothing to expand; its wrap control turns wrapping on and off, and may be withheld', async () => {
    const page = await mount(ui.TextBlock, { rows: rows(3), labels: textLabels, copyText: 'copied as one' });
    try {
      const block = page.container.querySelector('section');
      assert.equal(block.getAttribute('aria-label'), '代码', 'without a label of its own it is named as code');
      assert.equal(block.querySelector('.rssh-native-text-language').textContent, '代码', 'and so is its language');
      assert.equal(block.querySelector('button.rssh-native-read-expand'), null, 'nothing is hidden, so nothing offers to show more');
      assert.equal(block.querySelector('[role="status"]'), null, 'and no count is owed');
      assert.equal(block.getAttribute('data-code-wrap'), 'false', 'code is shown unwrapped unless asked otherwise');
      const wrap = block.querySelector('button.rssh-native-text-action[aria-pressed]');
      assert.equal(wrap.getAttribute('aria-label'), '换行'); assert.equal(wrap.getAttribute('title'), '换行');
      await clickOn(wrap);
      assert.equal(block.getAttribute('data-code-wrap'), 'true'); assert.equal(wrap.getAttribute('aria-pressed'), 'true'); assert.equal(wrap.getAttribute('aria-label'), '不换行', 'the control now offers the other way');
      await clickOn(wrap);
      assert.equal(block.getAttribute('data-code-wrap'), 'false');
    } finally { await page.unmount(); }
    const wrapped = await mount(ui.TextBlock, { rows: rows(2), labels: textLabels, wrap: true, allowWrap: false });
    try {
      assert.equal(wrapped.container.querySelector('section').getAttribute('data-code-wrap'), 'true', 'it may be asked to start wrapped');
      assert.equal(wrapped.container.querySelector('button[aria-pressed]'), null, 'and to offer no way to change that');
      const copy = wrapped.container.querySelector('button.rsui-text-action');
      assert.equal(copy.getAttribute('data-icon-only'), 'true'); assert.equal(copy.getAttribute('aria-label'), '复制', 'the copy control is an icon named by its labels');
      Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: async value => { copy.dataset.written = value; } } });
      await clickOn(copy); await act(async () => { await Promise.resolve(); });
      assert.equal(copy.dataset.written, 'line 1\nline 2', 'what is copied is the text of its rows');
    } finally { delete window.navigator.clipboard; await wrapped.unmount(); }
  });
  test('a file shown for reading numbers its lines, says how many of them it shows, and keeps its gutter as wide as its widest number', async () => {
    const page = await mount(ui.ReadBlock, { lines: [{ number: 120, text: 'first' }, 'second', { text: 'third' }], maxLines: 2, totalLines: 40, label: 'notes.txt', labels: textLabels });
    try {
      const block = page.container.querySelector('section.rssh-native-read-block');
      assert.equal(block.getAttribute('data-read'), ''); assert.equal(block.getAttribute('aria-label'), 'notes.txt');
      assert.deepEqual([...block.querySelectorAll('.rssh-native-read-gutter')].map(node => node.textContent), ['120', '3'], 'the first and the last line are numbered as the file numbers them');
      assert.deepEqual([...block.querySelectorAll('.rssh-native-read-content')].map(node => node.textContent), ['first', 'third']);
      assert.equal(block.querySelector('.rssh-native-read-line').querySelectorAll('.rssh-native-read-gutter').length, 1, 'a file has one gutter, not a diff\'s two');
      assert.equal(block.style.getPropertyValue('--rssh-native-read-gutter'), '3ch', 'three digits wide');
      assert.equal(block.querySelector('.rssh-native-text-status').textContent, '2 / 共 40 行', 'how many of the file\'s lines are shown');
      await clickOn(block.querySelector('button.rssh-native-read-expand'));
      assert.deepEqual([...block.querySelectorAll('.rssh-native-read-content')].map(node => node.textContent), ['first', 'second', 'third'], 'expanded, every line is there, numbered in order');
      assert.deepEqual([...block.querySelectorAll('.rssh-native-read-gutter')].map(node => node.textContent), ['120', '2', '3']);
    } finally { await page.unmount(); }
    const fromText = await mount(ui.ReadBlock, { text: 'only\ntext', labels: { ...textLabels, window: undefined } });
    try {
      const block = fromText.container.querySelector('section');
      assert.deepEqual([...block.querySelectorAll('.rssh-native-read-content')].map(node => node.textContent), ['only', 'text'], 'a text is read as its lines');
      assert.equal(block.querySelector('.rssh-native-text-status').textContent, '2 / 2', 'of as many as it has');
      Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: async value => { block.dataset.written = value; } } });
      await clickOn(block.querySelector('button.rsui-text-action')); await act(async () => { await Promise.resolve(); });
      assert.equal(block.dataset.written, 'only\ntext', 'a text is copied as it came');
    } finally { delete window.navigator.clipboard; await fromText.unmount(); }
    const none = await mount(ui.ReadBlock, { text: '', labels: textLabels, status: 'given instead' });
    try {
      assert.equal(none.container.querySelector('.rssh-native-text-status').textContent, 'given instead', 'a status given is shown as it is');
      assert.equal(none.container.querySelector('pre, .rssh-native-read-line'), null, 'an empty file has no lines to show');
    } finally { await none.unmount(); }
  });
  test('a diff marks what was added and what was removed, counts both, and is copied as the new text', async () => {
    const page = await mount(ui.DiffBlock, { diffs: [{ path: 'src/a.js', oldText: 'keep\nold\nsame', newText: 'keep\nnew\nsame\nextra' }, { oldText: 'x', newText: 'y' }], maxLines: 20, labels: textLabels, className: 'mine' });
    try {
      const blocks = [...page.container.querySelectorAll('section.rssh-native-diff-block')];
      assert.equal(blocks.length, 2); assert.ok(blocks[0].classList.contains('mine'));
      assert.equal(blocks[0].getAttribute('aria-label'), 'src/a.js'); assert.equal(blocks[1].getAttribute('aria-label'), '代码', 'a diff without a path is named as code');
      assert.equal(blocks[0].querySelector('.rssh-native-text-status').textContent, '+2 / −1', 'two lines added, one removed');
      assert.deepEqual([...blocks[0].querySelectorAll('.rssh-native-diff-line')].map(node => node.className.replace(/.*rssh-native-diff-(\w+).*/, '$1')), ['context', 'del', 'add', 'context', 'add'], 'a removed line is followed by what replaces it');
      assert.deepEqual([...blocks[0].querySelectorAll('.rssh-native-diff-del .rssh-native-read-gutter')].map(node => node.textContent), ['2', ''], 'a removed line keeps its old number and shows no new one');
      assert.equal(blocks[0].querySelector('.rssh-native-diff-body') !== null, true, 'the lines sit in the diff\'s own body');
      assert.equal(blocks[0].querySelector('button.rssh-native-diff-expand'), null, 'a diff within the limit has nothing to expand');
      Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: async value => { blocks[0].dataset.written = value; } } });
      await clickOn(blocks[0].querySelector('button.rsui-text-action')); await act(async () => { await Promise.resolve(); });
      assert.equal(blocks[0].dataset.written, 'keep\nnew\nsame\nextra', 'what is copied is the new text');
    } finally { delete window.navigator.clipboard; await page.unmount(); }
    const empty = await mount(ui.DiffBlock, { diffs: 'not a list', labels: textLabels });
    try { assert.equal(text(empty.container), '', 'nothing to diff draws nothing'); } finally { await empty.unmount(); }
    const long = await mount(ui.DiffBlock, { diffs: [{ path: 'p', oldText: '', newText: Array.from({ length: 30 }, (_, i) => 'n' + i).join('\n') }], maxLines: 4, labels: textLabels });
    try {
      const expand = long.container.querySelector('button.rssh-native-diff-expand');
      assert.equal(expand.textContent, '再显示 26 行'); await clickOn(expand);
      assert.equal(long.container.querySelectorAll('.rssh-native-diff-line').length, 30, 'expanded, every changed line is shown');
    } finally { await long.unmount(); }
  });
  test('a terminal says how its command ended — a signal or a failing exit is never shown as a success — and offers what it printed to copy', async () => {
    const run = async (props, check) => { const page = await mount(ui.TerminalBlock, { labels: textLabels, ...props }); try { await check(page.container.querySelector('section.rssh-native-terminal-block')); } finally { await page.unmount(); } };
    await run({ output: '\u001b[31mred\u001b[0m\nplain', command: 'npm test', cwd: '/work', label: 'the run' }, block => {
      assert.equal(block.getAttribute('aria-label'), 'the run'); assert.equal(block.getAttribute('data-running'), null);
      assert.deepEqual([...block.querySelectorAll('.rssh-native-terminal-line')].map(node => node.textContent), ['red', 'plain'], 'the marks of the terminal are not shown');
      assert.equal(block.querySelector('.rssh-native-terminal-cwd').textContent, 'work', 'TerminalBlock.tsx promptLabel: the first command line names where it ran by the directory\u2019s last segment');
      // The command line is the app's CommandText (DSH 0.3.0-rc.1): a scrollport named for its line and a tab stop only while it overflows.
      // This DOM measures no width, so the line fits and is neither.
      const command = block.querySelector('.rssh-native-terminal-command');
      assert.equal(command.textContent, 'npm test'); assert.equal(command.getAttribute('data-command-text'), '');
      assert.equal(command.getAttribute('aria-label'), null, 'a line that fits is not a tab stop and needs no name'); assert.equal(command.getAttribute('tabindex'), null); assert.equal(command.getAttribute('role'), null);
      // An exit the Agent did not report is said by nothing: no pill (the owner\u2019s decision), and no dot — the app would draw a green one here,
      // counting a missing status as a clean settle; the plugin draws nothing it was not told. The gutter is given back to the command.
      assert.equal(block.querySelector('[role="status"]'), null, 'nothing is said of an exit that was not reported');
      assert.equal(block.querySelector('.rssh-native-terminal-pill'), null); assert.equal(block.querySelector('.rssh-native-terminal-status'), null);
      assert.equal(block.querySelector('.rssh-native-terminal-run-state'), null, 'and no dot is drawn for it');
      assert.equal(block.querySelector('.rssh-native-terminal-run-state-label'), null);
      assert.equal(block.style.getPropertyValue('--rssh-native-terminal-gutter'), '12px', 'the dot\u2019s column is given back to the command');
      assert.equal(block.querySelectorAll('.rssh-native-terminal-line').length && block.style.getPropertyValue('--rssh-native-terminal-line-whitespace'), '', 'the output is not wrapped');
    });
    await run({ output: 'x', command: 'a\nb', exitCode: 0 }, block => {
      assert.deepEqual([...block.querySelectorAll('.rssh-native-terminal-cwd')].map(node => node.textContent), ['$', '$'], 'without a directory the prompt is a plain mark');
      assert.equal(block.querySelectorAll('.rssh-native-terminal-prompt-line').length, 2, 'a command of two lines is two lines');
      assert.equal(block.querySelector('[role="status"]'), null, 'a reported zero has no pill either');
      assert.equal(block.querySelectorAll('.rssh-native-terminal-run-state').length, 1, 'one dot for the card, on the first line only');
      assert.equal(block.querySelector('.rssh-native-terminal-run-state').getAttribute('data-state'), 'done', 'a green dot for a reported zero');
      assert.equal(block.querySelector('.rssh-native-terminal-run-state-label').textContent, '完成', 'the dot\u2019s words for assistive technology');
      assert.equal(block.style.getPropertyValue('--rssh-native-terminal-gutter'), '', 'the dot\u2019s column stays');
    });
    await run({ output: '', running: true }, block => {
      assert.equal(block.getAttribute('data-running'), ''); assert.equal(block.querySelector('[role="status"]'), null, 'a running command has no pill: the turning loader says it');
      assert.equal(block.querySelector('.rssh-native-terminal-run-state').getAttribute('data-state'), 'ongoing');
      assert.equal(block.querySelector('.rssh-native-terminal-run-state-label').textContent, '运行中');
      assert.equal(block.querySelector('.rssh-native-terminal-empty').textContent, '没有输出', 'a command that has printed nothing says so');
      assert.equal(block.querySelector('.rssh-native-terminal-command').textContent, '', 'and its empty command line is still there to be read');
      assert.equal(block.getAttribute('aria-label'), '命令行 1', 'without a label the block is named as a command line');
    });
    for (const [props, status, label] of [[{ exitCode: 2 }, '退出码 2', '失败'], [{ signal: 'SIGTERM' }, '被 SIGTERM 终止', '失败'], [{ exitCode: null }, '没有退出码', '失败']]) await run({ output: 'out', ...props }, block => {
      assert.equal(block.querySelector('.rssh-native-terminal-status').textContent, status, 'a failure is said in the status of a failure');
      assert.ok(block.querySelector('.rssh-native-terminal-status').classList.contains('rssh-native-terminal-pill'), 'in the app\u2019s pill');
      assert.equal(block.querySelector('.rssh-native-terminal-run-state').getAttribute('data-state'), 'error', 'with a red dot');
      assert.equal(block.querySelector('.rssh-native-terminal-run-state-label').textContent, label);
    });
    // The directory is named by its last segment wherever it is reported from; a directory the caller knows to be the home one is `~`.
    await run({ output: 'x', command: 'ls', cwd: '/Users/someone/projects/app/', home: '/Users/someone' }, block => assert.equal(block.querySelector('.rssh-native-terminal-cwd').textContent, 'app'));
    await run({ output: 'x', command: 'ls', cwd: '/Users/someone', home: '/Users/someone' }, block => assert.equal(block.querySelector('.rssh-native-terminal-cwd').textContent, '~'));
    await run({ output: Array.from({ length: 12 }, (_, i) => 'row ' + i).join('\n'), maxLines: 4 }, block => {
      assert.deepEqual([...block.querySelectorAll('.rssh-native-terminal-line')].map(node => node.textContent), ['row 0', 'row 1', 'row 10', 'row 11'], 'a long output keeps its head and tail');
      assert.equal(block.querySelector('.rssh-native-terminal-expand').textContent, '再显示 8 行');
    });
    await run({ output: 'to copy' }, async block => {
      // TerminalBlock.module.css .copyButton: the control is the word alone.
      const copy = block.querySelector('.rssh-native-terminal-copy');
      assert.equal(copy.textContent, '复制'); assert.equal(copy.querySelector('svg'), null, 'no icon'); assert.equal(copy.getAttribute('aria-label'), '复制');
      Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value: { writeText: async value => { block.dataset.written = value; } } });
      await clickOn(copy); await act(async () => { await Promise.resolve(); });
      assert.equal(block.dataset.written, 'to copy', 'the copy control copies the output'); delete window.navigator.clipboard;
    });
    // A command line wider than its box is a tab stop named for its line, and follows the box and the font as the app's does: it is
    // measured again when the box resizes and when the font finishes loading, and is no longer watched once the block is gone.
    const prototype = window.HTMLElement.prototype, described = Object.getOwnPropertyDescriptor(prototype, 'scrollWidth');
    Object.defineProperty(prototype, 'scrollWidth', { configurable: true, get() { return 100; } });
    const fontEvents = new Map(), fonts = { addEventListener: (type, listener) => fontEvents.set(type, listener), removeEventListener: (type, listener) => { if (fontEvents.get(type) === listener) fontEvents.delete(type); } };
    Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
    try {
      const wide = await mount(ui.TerminalBlock, { output: 'x', command: 'a very long line', labels: textLabels });
      try {
        const command = wide.container.querySelector('.rssh-native-terminal-command');
        assert.deepEqual([command.getAttribute('tabindex'), command.getAttribute('role'), command.getAttribute('aria-label')], ['0', 'group', '命令行 1'], 'an overflowing line is a tab stop, named for its line');
        assert.ok(fontEvents.has('loadingdone'), 'and it waits for the font to finish loading');
        const observers = resizeObservers.filter(observer => !observer.stopped && observer.targets.has(command));
        assert.equal(observers.length, 1, 'and for its box to be resized');
        Object.defineProperty(prototype, 'scrollWidth', { configurable: true, get() { return 0; } }); resized(command); await act(async () => { await Promise.resolve(); });
        assert.equal(command.getAttribute('tabindex'), null, 'resized so that it fits, it is a tab stop no longer');
        Object.defineProperty(prototype, 'scrollWidth', { configurable: true, get() { return 100; } }); fontEvents.get('loadingdone')(); await act(async () => { await Promise.resolve(); });
        assert.equal(command.getAttribute('tabindex'), '0', 'and once the font has loaded it is measured again');
      } finally { await wide.unmount(); }
      assert.ok(resizeObservers.every(observer => observer.stopped), 'the watchers stop with the block'); assert.equal(fontEvents.size, 0, 'and the font is listened to no longer');
    } finally {
      if (described) Object.defineProperty(prototype, 'scrollWidth', described); else delete prototype.scrollWidth;
      delete document.fonts;
    }
  });
  test('markdown is drawn as its blocks and inline marks, links open safely, and an image is never a link', async () => {
    const source = ['# Title', 'Some **bold**, *em*, `code`, ~~gone~~, [web](https://example.com/a "the title"), [mail](mailto:a@b.c), [in-app](/remote/x) and ![pic](https://i.example/p.png "the pic").', '> quoted line', '',
      '- one', '- two', '', '3. three', '4. four', '', '- [x] done', '- [ ] todo', '', '| a | b |', '|:---|---:|', '| 1 | 2 |', '', '```js', 'const x = 1;', '```', '', '---'].join('\n');
    let asked = null;
    const page = await mount(ui.MarkdownText, { text: source, className: 'prose', labels: { code: { copyLabel: '复制', copiedLabel: '已复制', copyFailedLabel: '复制失败', toolbarLabels: { codeLabel: '代码块', wrapLabel: '换行', unwrapLabel: '不换行' } } },
      renderImage: (token, index) => { asked = token; return React.createElement('b', { key: index }, 'image:' + token.children.map(child => child.text).join('')); } });
    try {
      const root = page.container.querySelector('.rssh-native-markdown.prose');
      assert.equal(root.querySelector('h1').textContent, 'Title');
      assert.ok(root.querySelector('p').textContent.startsWith('Some bold, em, code, gone, web'), text(root));
      assert.equal(root.querySelector('p strong').textContent, 'bold'); assert.equal(root.querySelector('p em').textContent, 'em'); assert.equal(root.querySelector('p code').textContent, 'code');
      assert.equal(root.querySelector('p del').textContent, 'gone');
      const links = [...root.querySelectorAll('a')];
      assert.deepEqual(links.map(link => [link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel'), link.getAttribute('title')]),
        [['https://example.com/a', '_blank', 'noopener noreferrer', 'the title'], ['mailto:a@b.c', null, null, null], ['/remote/x', null, null, null]], 'a web link opens apart and safely; others stay in the page');
      assert.equal(asked.href, 'https://i.example/p.png'); assert.equal(asked.title, 'the pic'); assert.equal(root.querySelector('b').textContent, 'image:pic', 'an image is drawn by the page\'s own renderer');
      assert.equal(root.querySelector('blockquote p').textContent, 'quoted line');
      const lists = [...root.querySelectorAll('ul, ol')];
      assert.deepEqual(lists.map(list => [list.tagName, list.getAttribute('start'), list.getAttribute('data-loose'), list.querySelectorAll(':scope > li').length]), [['UL', null, 'false', 2], ['OL', '3', 'false', 2], ['UL', null, 'false', 2]], 'each list is its own, in the order written');
      const boxes = [...root.querySelectorAll('li input[type="checkbox"]')];
      assert.deepEqual(boxes.map(box => [box.checked, box.disabled, box.getAttribute('aria-label')]), [[true, true, 'done'], [false, true, 'todo']], 'a task is shown as it was, and cannot be changed by reading it');
      const table = root.querySelector('.rssh-native-markdown-table-scroll table');
      assert.deepEqual([...table.querySelectorAll('th')].map(cell => [cell.textContent, cell.style.textAlign, cell.getAttribute('scope')]), [['a', 'left', 'col'], ['b', 'right', 'col']]);
      assert.deepEqual([...table.querySelectorAll('td')].map(cell => [cell.textContent, cell.style.textAlign]), [['1', 'left'], ['2', 'right']]);
      const code = root.querySelector('section.rssh-native-code-block');
      assert.equal(code.querySelector('.rssh-native-text-language').textContent, 'js'); assert.equal(code.querySelector('code').textContent, 'const x = 1;', 'a fenced block is a code block');
      assert.equal(code.getAttribute('aria-label'), '代码块');
      assert.equal(root.querySelectorAll('hr').length, 1);
    } finally { await page.unmount(); }
    const plain = await mount(ui.MarkdownText, { text: '![alt text](https://i.example/x.png) and **nested *marks* here**' });
    try {
      assert.equal(plain.container.querySelector('.rssh-markdown-image-unavailable').textContent, 'alt text', 'an image no renderer draws shows its description instead, and is not a link');
      assert.equal(plain.container.querySelector('img'), null); assert.equal(plain.container.querySelector('a'), null);
      assert.equal(plain.container.querySelector('strong em').textContent, 'marks', 'marks nest');
    } finally { await plain.unmount(); }
    const nothing = await mount(ui.MarkdownText, { text: '' });
    try { assert.equal(text(nothing.container), ''); } finally { await nothing.unmount(); }
  });
  test('a link written bare is a link, a table cell may be empty, and list items set apart by a blank line hold paragraphs', async () => {
    const page = await mount(ui.MarkdownText, { text: 'See https://example.com/x now.\n\n| h |\n|---|\n| |\n\n-   First\n\n-   Second' });
    try {
      const link = page.container.querySelector('a');
      assert.equal(link.getAttribute('href'), 'https://example.com/x'); assert.equal(link.textContent, 'https://example.com/x');
      assert.equal(page.container.querySelector('td').textContent, '', 'an empty cell is an empty cell');
      assert.deepEqual([...page.container.querySelectorAll('ul > li')].map(item => item.querySelector('p').textContent), ['First', 'Second'], 'items set apart by a blank line are loose, and hold paragraphs');
      assert.equal(page.container.querySelector('ul').getAttribute('data-loose'), 'true');
    } finally { await page.unmount(); }
  });
  // ---- disclosure.js: the disclosure itself ----
  const sizes = (element, values) => { for (const [name, value] of Object.entries(values)) element[name] = value; return element; };
  const wheel = (element, deltaY, more = {}) => use(element, new window.WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true, ...more }));
  const scroll = element => use(element, new window.Event('scroll', { bubbles: false }));
  const touch = (element, type, points) => { const event = new window.Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(event, 'touches', { value: points }); return use(element, event); };
  test('a disclosure opens and closes by its trigger, keeps what it showed mounted, and tells its owner and the page of each change', async () => {
    const changes = [], reads = [], intents = readingIntents();
    const page = await mount(ownedDisclosure, { title: 'Read a file', summary: 'notes.md', icon: 'the icon', className: 'extra', onOpenChange: open => changes.push(open), onRead: event => reads.push(event.type), children: 'the body' });
    try {
      const section = page.container.querySelector('section.rssh-flow.extra');
      assert.equal(section.getAttribute('data-open'), null); assert.equal(section.getAttribute('data-summary'), ''); assert.equal(section.getAttribute('data-flat'), null);
      const trigger = section.querySelector('button.rssh-flow-toggle');
      assert.equal(trigger.getAttribute('aria-expanded'), 'false', 'closed to begin with'); assert.equal(trigger.getAttribute('aria-controls'), section.querySelector('.rssh-flow-body').id, 'the trigger names its body');
      assert.equal(trigger.querySelector('.rssh-flow-title').textContent, 'Read a file'); assert.equal(trigger.querySelector('.rssh-flow-title').title, 'Read a file');
      assert.equal(trigger.querySelector('.rssh-flow-summary').textContent, 'notes.md'); assert.equal(trigger.querySelector('.rssh-flow-separator').getAttribute('aria-hidden'), 'true');
      assert.equal(trigger.querySelector('.rssh-disclosure-icon').textContent, 'the icon', 'the icon given leads'); assert.equal(trigger.querySelector('.rssh-disclosure-leading').getAttribute('aria-hidden'), 'true');
      assert.ok(trigger.querySelector('svg.rssh-disclosure-chevron'), 'a chevron waits beside it');
      const body = section.querySelector('.rssh-flow-body');
      assert.equal(body.hidden, true); assert.equal(text(body), '', 'nothing is drawn before the first opening');
      await clickOn(trigger);
      assert.equal(section.getAttribute('data-open'), ''); assert.equal(trigger.getAttribute('aria-expanded'), 'true'); assert.equal(body.hidden, false); assert.equal(text(body), 'the body');
      assert.deepEqual(changes, [true], 'its owner is told it opened');
      assert.deepEqual(intents.seen.map(detail => detail.afterLayout), [true, false, true], 'the page is told of the reader\'s intent when drawn, when the trigger is used, and again after the layout changed');
      assert.ok(intents.seen.every(detail => detail.anchor === trigger));
      await keyOn(section, 'Tab');
      assert.deepEqual(reads, ['keydown'], 'leaving an open disclosure by keyboard counts as reading it');
      await clickOn(trigger);
      assert.equal(section.getAttribute('data-open'), null); assert.equal(body.hidden, true); assert.equal(text(body), 'the body', 'what was shown stays mounted, only hidden'); assert.deepEqual(changes, [true, false]);
    } finally { intents.stop(); await page.unmount(); }
  });
  test('a disclosure told to be open by its owner does not change itself; it reports what the reader asked for', async () => {
    const changes = [];
    const page = await mount(ownedDisclosure, { title: 'Owned', open: true, onOpenChange: open => changes.push(open), children: 'shown' });
    try {
      const section = page.container.querySelector('section');
      assert.equal(section.getAttribute('data-open'), ''); assert.equal(section.querySelector('.rssh-flow-body').hidden, false);
      await clickOn(section.querySelector('.rssh-flow-toggle'));
      assert.equal(section.getAttribute('data-open'), '', 'the reader\'s click is reported, not obeyed'); assert.deepEqual(changes, [false]);
      await page.rerender(ownedDisclosure, { title: 'Owned', open: false, onOpenChange: open => changes.push(open), children: 'shown' });
      assert.equal(section.getAttribute('data-open'), null, 'it is open exactly as its owner says');
    } finally { await page.unmount(); }
  });
  test('a disclosure carries its running, failed, secondary and flat state, may hide its trigger, and may be a tool row instead of a button', async () => {
    const changes = [];
    const page = await mount(ownedDisclosure, { title: 'Run tests', status: 'running', running: true, failed: true, secondary: true, summary: 's', hideTrigger: true, onOpenChange: open => changes.push(open), children: 'output' });
    try {
      const section = page.container.querySelector('section');
      for (const mark of ['data-running', 'data-failed', 'data-secondary', 'data-summary']) assert.equal(section.getAttribute(mark), '', mark);
      const trigger = section.querySelector('button.rssh-flow-toggle');
      assert.equal(trigger.hidden, true, 'its trigger may be hidden');
      assert.equal(section.querySelector('.rssh-flow-body').hidden, true, 'with its trigger hidden, its body waits for its owner');
      assert.equal(trigger.querySelector('.rssh-flow-failure').textContent, 'running', 'a failed disclosure shows its status as a failure');
    } finally { await page.unmount(); }
    const plain = await mount(ownedDisclosure, { title: 'Working', running: true, children: 'x' });
    try {
      assert.ok(plain.container.querySelector('span.rssh-native-spinner.rssh-flow-active-mark'), 'a running disclosure without a status shows it is at work');
      assert.equal(plain.container.querySelector('.rssh-flow-status'), null);
    } finally { await plain.unmount(); }
    const active = await mount(ownedDisclosure, { title: 'Working', running: true, status: 'step two', children: 'x' });
    try {
      const status = active.container.querySelector('.rssh-flow-status');
      assert.equal(status.textContent, 'step two'); assert.equal(status.getAttribute('data-active'), '', 'a status given is shown as active while running');
    } finally { await active.unmount(); }
    const flat = await mount(ownedDisclosure, { title: 'Flat', flat: true, defaultOpen: true, children: 'x' });
    try {
      const section = flat.container.querySelector('section');
      assert.equal(section.getAttribute('data-flat'), ''); assert.equal(section.querySelector('button.rssh-flow-toggle').hidden, true, 'a flat disclosure has no trigger of its own');
      assert.equal(section.querySelector('.rssh-flow-body').hidden, false, 'and shows its body directly');
    } finally { await flat.unmount(); }
    // As a tool row: the row itself is the trigger, its file name opens the file, and the keyboard works the row.
    const opened = [], toggles = [];
    const tool = await mount(ownedDisclosure, { title: 'Read main.js', summary: 'src/main.js', icon: 'i', onOpenChange: open => toggles.push(open), children: 'lines',
      nativeTool: { path: 'src/main.js', pathLabel: 'src/main.js', onOpenOutput: path => opened.push(path) } });
    try {
      const row = tool.container.querySelector('.rssh-native-tool-row[role="button"]');
      assert.equal(row.getAttribute('aria-expanded'), 'false'); assert.equal(tool.container.querySelector('button.rssh-flow-toggle'), null, 'no second trigger is drawn');
      await clickOn(row.querySelector('.rssh-native-tool-file-link'));
      assert.deepEqual(opened, ['src/main.js'], 'the file link opens the file'); assert.deepEqual(toggles, [], 'and does not open the row');
      await keyOn(row, 'Enter');
      assert.deepEqual(toggles, [true], 'Enter on the row opens it'); await keyOn(row, ' ');
      assert.deepEqual(toggles, [true, false], 'and the space bar closes it');
      await clickOn(row);
      assert.deepEqual(toggles, [true, false, true]);
    } finally { await tool.unmount(); }
  });
  test('a disclosure whose title is the activity — as a process group\u2019s heading is in the app — shimmers it while running and draws no separate mark; once nothing runs, its title is plain', async () => {
    const page = await mount(ownedDisclosure, { title: 'Run tests', running: true, shimmer: true, children: 'output' });
    try {
      const section = page.container.querySelector('section.rssh-flow'), trigger = section.querySelector('button.rssh-flow-toggle'), title = trigger.querySelector('.rssh-flow-title');
      assert.equal(section.getAttribute('data-running'), '', 'it is said to be running');
      assert.equal(trigger.getAttribute('aria-expanded'), 'false', 'and is closed until it is opened');
      assert.equal(title.getAttribute('title'), 'Run tests', 'the whole title stays available to a pointer');
      const live = title.querySelector(':scope > .rssh-running-text[data-shimmer]');
      assert.ok(live, 'the title shimmers through the running line\u2019s own words');
      assert.equal(live.querySelector(':scope > .rssh-running-text-base').textContent, 'Run tests');
      assert.ok(live.querySelector(':scope > .rssh-running-text-decoration[aria-hidden="true"][inert] .rssh-running-sweep .rssh-running-highlight > .rssh-running-text-base'), 'through a decorative copy that assistive technology ignores');
      assert.equal(live.querySelector('.rssh-running-highlight .rssh-running-text-base').textContent, 'Run tests', 'holding the same words');
      assert.equal(trigger.querySelector('.rssh-flow-status'), null, 'no status word beside it');
      assert.equal(trigger.querySelector('.rssh-flow-active-mark'), null, 'and no separate mark: the title itself is the activity');
      assert.equal(trigger.querySelector('.rssh-flow-summary'), null, 'nor a count');
      await page.rerender(ownedDisclosure, { title: 'Run tests', running: false, shimmer: true, children: 'output' });
      assert.equal(section.getAttribute('data-running'), null);
      assert.equal(title.textContent, 'Run tests', 'once nothing runs, the words are plain');
      assert.equal(title.querySelector('[data-shimmer]'), null, 'nothing shimmers'); assert.equal(title.querySelector('.rssh-running-text-decoration'), null);
    } finally { await page.unmount(); }
  });
  test('a tool row given the line a tool named with its file passes that line on when the file is opened from its link; given none, it opens the file as before', async () => {
    const opened = [];
    for (const [line, expected] of [[12, 12], [undefined, undefined]]) {
      // (A row's file is a link when what the row sums up is the file's own label, as a tool's location gives it.)
      const label = 'src/main.js' + (line ? ':' + line : '');
      const tool = await mount(ownedDisclosure, { title: 'Read main.js', summary: label, icon: 'i', children: 'lines',
        nativeTool: { path: 'src/main.js', pathLabel: label, line, onOpenOutput: (path, at) => opened.push([path, at]) } });
      try { await clickOn(tool.container.querySelector('.rssh-native-tool-file-link')); } finally { await tool.unmount(); }
      assert.deepEqual(opened.at(-1), ['src/main.js', expected]);
    }
  });

  test('a running process body opens at its newest output and follows it as it grows, until the reader scrolls away or gestures upward', async () => {
    const reads = [];
    const page = await mount(ownedDisclosure, { title: 'Run', scrollBody: true, scrollRunning: true, running: true, onRead: event => reads.push(event.type), children: 'output' });
    try {
      const section = page.container.querySelector('section'), body = section.querySelector('.rssh-flow-body');
      assert.equal(section.getAttribute('data-scroll-body'), ''); assert.equal(body.getAttribute('role'), 'region'); assert.equal(body.getAttribute('aria-label'), 'Run'); assert.equal(body.tabIndex, 0, 'a body that scrolls is a region a reader can enter');
      assert.equal(observersOf(body).length, 0, 'closed, nothing watches its size');
      sizes(body, { scrollHeight: 500, clientHeight: 100 });
      await clickOn(section.querySelector('.rssh-flow-toggle'));
      assert.equal(body.scrollTop, 400, 'opened on a running process: at its newest output');
      assert.equal(observersOf(body).length, 1, 'open, its size is watched');
      sizes(body, { scrollHeight: 600 }); resized(body);
      assert.equal(body.scrollTop, 500, 'new output is followed to the end');
      // The reader scrolls up: the body is left where the reader put it, and no longer follows.
      sizes(body, { scrollTop: 300 }); await scroll(body);
      sizes(body, { scrollHeight: 700 }); resized(body);
      assert.equal(body.scrollTop, 300, 'a reader who scrolled away is not pulled back');
      // A wheel downward at the very end starts following again.
      sizes(body, { scrollTop: 600 }); await wheel(body, 100);
      assert.equal(reads.at(-1), 'wheel', 'a wheel is reading'); sizes(body, { scrollHeight: 800 }); resized(body);
      assert.equal(body.scrollTop, 700, 'a wheel down at the end makes the body follow its output again');
      // A wheel upward is an intent to read upward: even a later scroll down to the end does not resume following.
      await wheel(body, -100);
      sizes(body, { scrollTop: 690 }); await scroll(body); sizes(body, { scrollTop: 700 }); await scroll(body);
      sizes(body, { scrollHeight: 900 }); resized(body);
      assert.equal(body.scrollTop, 700, 'upward intent wins over a later scroll that reaches the end');
      // Gestures the body leaves alone.
      const before = reads.length;
      await wheel(body, 100, { ctrlKey: true }); await wheel(body, 100, { shiftKey: true }); await wheel(body, 0);
      assert.equal(reads.length, before, 'a zoom gesture, a horizontal wheel or no movement is not reading');
      // Keys: ArrowDown at the end follows again; a key in a field of the body is left to the field.
      sizes(body, { scrollTop: 800 }); await keyOn(body, 'ArrowDown'); sizes(body, { scrollHeight: 1000 }); resized(body);
      assert.equal(body.scrollTop, 900, 'a key down at the end follows the output');
      const field = document.createElement('input'); body.append(field);
      await keyOn(field, 'ArrowUp'); sizes(body, { scrollHeight: 1100 }); resized(body);
      assert.equal(body.scrollTop, 900, 'a key pressed in a field is the field\'s');
      await keyOn(body, 'ArrowUp'); assert.equal(reads.at(-1), 'keydown', 'a key pressed in the body is reading');
      field.remove();
    } finally { await page.unmount(); }
  });
  test('a gesture over a viewport inside the process body belongs to that viewport while it still has room, and to the body once it does not', async () => {
    const page = await mount(ownedDisclosure, { title: 'Run', scrollBody: true, scrollRunning: true, running: true, defaultOpen: true,
      children: React.createElement('div', { className: 'inner', style: { overflowY: 'auto' } }, 'inner') });
    try {
      const body = page.container.querySelector('.rssh-flow-body'), inner = body.querySelector('.inner');
      sizes(body, { scrollHeight: 500, clientHeight: 100, scrollTop: 400 }); sizes(inner, { scrollHeight: 200, clientHeight: 100, scrollTop: 0 });
      await wheel(inner, 100);
      sizes(body, { scrollHeight: 600 }); resized(body);
      assert.equal(body.scrollTop, 400, 'a wheel over an inner viewport that can still scroll down is its scroll, and does not make the body follow');
      sizes(inner, { scrollTop: 100 }); sizes(body, { scrollHeight: 500 });
      await wheel(inner, 100);
      sizes(body, { scrollHeight: 600 }); resized(body);
      assert.equal(body.scrollTop, 500, 'once the inner viewport is at its end, the wheel is the body\'s, and the body follows its output');
    } finally { await page.unmount(); }
  });
  test('a scrollbar dragged down to the end, a key, a touch and a pointer in the body are each read as the reader\'s, and each ends as it should', async () => {
    const reads = [];
    const page = await mount(ownedDisclosure, { title: 'Run', scrollBody: true, scrollRunning: true, running: true, defaultOpen: true, onRead: event => reads.push(event.type), children: 'output' });
    try {
      const body = page.container.querySelector('.rssh-flow-body');
      sizes(body, { scrollHeight: 500, clientHeight: 100, clientWidth: 100, scrollTop: 400 });
      // The pointer is on the scrollbar (beyond the width of the content): a drag down is a scroll of the body.
      const down = new window.Event('pointerdown', { bubbles: true, cancelable: true }); Object.defineProperty(down, 'button', { value: 0 }); Object.defineProperty(down, 'pointerType', { value: 'mouse' });
      Object.defineProperty(down, 'offsetX', { value: 105 });
      await use(body, down);
      sizes(body, { scrollHeight: 520, scrollTop: 410 }); await scroll(body);
      sizes(body, { scrollHeight: 600 }); resized(body);
      assert.equal(body.scrollTop, 500, 'a scrollbar dragged to the end makes the body follow again');
      assert.equal(reads.at(-1), 'pointerdown');
      await use(document, new window.Event('pointerup', { bubbles: true }));
      await use(body, new window.Event('scrollend', { bubbles: false }));
      await use(document, new window.Event('pointercancel', { bubbles: true }));
      // A pointer with another button is not a scroll.
      const other = new window.Event('pointerdown', { bubbles: true }); Object.defineProperty(other, 'button', { value: 2 });
      await use(body, other);
      // A pointer in the content, not on the scrollbar, is a request for history.
      const inside = new window.Event('pointerdown', { bubbles: true }); Object.defineProperty(inside, 'button', { value: 0 }); Object.defineProperty(inside, 'offsetX', { value: 10 });
      await use(body, inside);
      await use(document, new window.Event('pointermove', { bubbles: true }));
      // Keys: PageUp, Home and shifted space are upward; PageDown, End and space are downward.
      for (const key of ['PageUp', 'Home', ' ']) await keyOn(body, key, key === ' ' ? { shiftKey: true } : {});
      for (const key of ['PageDown', 'End', ' ']) await keyOn(body, key);
      await keyOn(body, 'x');
      // A touch of one finger moving up the screen reads downward; two fingers are nothing; lifting ends it.
      await touch(body, 'touchstart', [{ clientX: 1, clientY: 300 }]); await touch(body, 'touchmove', [{ clientX: 1, clientY: 200 }]);
      await touch(body, 'touchmove', [{ clientX: 1, clientY: 100 }, { clientX: 2, clientY: 100 }]);
      await touch(body, 'touchend', []); await touch(body, 'touchstart', [{ clientX: 1, clientY: 50 }]); await touch(body, 'touchmove', [{ clientX: 1, clientY: 150 }]);
      await touch(body, 'touchcancel', []);
      await clickOn(body);
      assert.deepEqual([...new Set(reads)], ['pointerdown', 'scroll', 'keydown', 'touchstart', 'touchmove', 'touchcancel', 'click'].filter(kind => reads.includes(kind)), 'each gesture is read once it happens');
      assert.equal(observersOf(body).length, 1);
    } finally { await page.unmount(); }
    assert.equal(resizeObservers.every(observer => observer.stopped || observer.targets.size === 0), true, 'unmounted, the body\'s size is no longer watched');
  });
  test('a flat body is not a scroll body, and a body that only later becomes bounded keeps the reader\'s position', async () => {
    const page = await mount(ownedDisclosure, { title: 'Run', scrollBody: true, flat: true, scrollRunning: true, running: true, defaultOpen: true, children: 'x' });
    try {
      const section = page.container.querySelector('section'), body = section.querySelector('.rssh-flow-body');
      assert.equal(section.getAttribute('data-scroll-body'), null); assert.equal(body.getAttribute('role'), null, 'flat: no region, no scrolling of its own');
      sizes(body, { scrollHeight: 500, clientHeight: 100, scrollTop: 120 });
      await page.rerender(ownedDisclosure, { title: 'Run', scrollBody: true, scrollRunning: true, running: true, open: true, children: 'x' });
      assert.equal(body.scrollTop, 120, 'becoming bounded while open is not an opening: the reader stays where they were');
      sizes(body, { scrollHeight: 600 }); resized(body);
      assert.equal(body.scrollTop, 120, 'and is not made to follow by a resize either');
      await page.rerender(ownedDisclosure, { title: 'Run', scrollBody: true, scrollRunning: true, running: true, open: false, children: 'x' });
      assert.equal(observersOf(body).length, 0, 'closed, its size is no longer watched');
    } finally { await page.unmount(); }
  });
  // ---- session-status.js: the Agent's mark and the status of a remote conversation, in the leading cell the Sidebar gives its row ----
  const { RemoteSessionStatus, installSessionStatus, messages: sessionStatusWords } = await import('../src/client/session-status.js');
  // A store as the plugin's are: read by snapshot, watched by subscription.
  function store(snapshot) {
    const listeners = new Set(); let current = snapshot; const api = { reads: 0, getSnapshot: () => { api.reads++; return current; },
      subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); }, set(next) { current = next; for (const listener of listeners) listener(); } };
    return api;
  }
  // The Hook the app makes of a source a registration names: `use<Name>(selector)`, which reads the source and follows it.
  const useStatuses = statuses => selector => { const read = () => selector(statuses.getSnapshot()); return React.useSyncExternalStore(statuses.subscribe, read, read); };
  // The plugin's words for a row, as the app hands them to the component (the registration names the plugin's namespace).
  const words = (key, params = {}) => (sessionStatusWords.zh[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
  // The row's component as the Sidebar's seat hands it to the row (dsh-client-ui-workspace, SessionNodeItem): the row's Session alone — the owner's props — the plugin's words, and a Hook reading the one overview the registration names.
  const seat = (statuses, sessionId, t = words) => RemoteSessionStatus({ sessionId, t, useRemoteSessionStatuses: useStatuses(statuses) });
  // The same as a component, to be drawn with the owner's props.
  const rowOf = statuses => ({ sessionId }) => seat(statuses, sessionId);
  const said = (statuses, byId) => act(async () => { statuses.set({ byId }); });
  const entry = (sessionId, status, extra = {}) => ({ sessionId, status, ...extra });
  test('a row shows the Agent\u2019s mark alone when the Host\u2019s entry for that Session names an Agent and gives no state — saying nothing to what reads the page — and nothing at all when the Host has said nothing for that Session', async () => {
    const statuses = store({ byId: { claude: entry('claude', 'idle', { agent: 'claude' }), codex: entry('codex', 'idle', { agent: 'codex' }), quiet: entry('quiet', 'idle'), stray: entry('elsewhere', 'running', { agent: 'claude' }) } });
    const page = await mount(rowOf(statuses), { sessionId: 'claude' });
    try {
      const box = page.container.firstElementChild;
      assert.equal(box.tagName, 'SPAN'); assert.equal(box.className, 'rssh-session-agent', 'the mark\u2019s box, which the leading cell holds');
      for (const said of ['role', 'title', 'aria-label']) assert.equal(box.getAttribute(said), null, 'a mark alone is not named: ' + said);
      const mark = box.querySelector('.rssh-agent-mark');
      assert.equal(mark.getAttribute('aria-hidden'), 'true'); assert.equal(mark.getAttribute('data-rssh-mark'), 'image', 'Claude\u2019s mark is the official App icon picture'); assert.equal(mark.getAttribute('data-rssh-agent'), 'claude'); assert.equal(mark.getAttribute('style'), null, 'drawn by its own rule, with no mask over it');
      assert.equal(box.querySelector('.rssh-native-dot, svg'), null, 'no status, and no empty place for one');
      assert.equal(statuses.reads > 0, true, 'the overview was read for this Session');
      // The same seat draws a one-colour mask for an Agent whose mark is one.
      await page.rerender(rowOf(statuses), { sessionId: 'codex' });
      const masked = page.container.querySelector('.rssh-agent-mark');
      assert.equal(masked.getAttribute('data-rssh-mark'), 'mask'); assert.match(masked.style.maskImage, /^url\("data:image\/svg\+xml,/, 'Codex keeps its one-colour mask in the colour of the cell');
      // The Host has said nothing of this Session: nothing is drawn — not even an empty element.
      await page.rerender(rowOf(statuses), { sessionId: 'quiet' });
      assert.equal(page.container.firstElementChild, null, 'no entry: the seat draws nothing');
      // What the Host said was of another Session: a row never borrows it.
      await page.rerender(rowOf(statuses), { sessionId: 'stray' });
      assert.equal(page.container.firstElementChild, null, 'an entry of another Session is not this row\u2019s');
    } finally { await page.unmount(); }
    assert.equal(document.querySelectorAll('.rssh-session-agent, .rssh-agent-mark').length, 0, 'unmounted, nothing of the row is left in the page');
  });
  test('with a state, the status comes at the corner of the Agent\u2019s mark and the whole is named for the state; the mark itself is the same element as the state comes and goes', async () => {
    const statuses = store({ byId: { s: entry('s', 'idle', { agent: 'claude' }) } });
    const page = await mount(rowOf(statuses), { sessionId: 's' });
    try {
      const box = page.container.firstElementChild, mark = box.querySelector('.rssh-agent-mark');
      await said(statuses, { s: entry('s', 'running', { agent: 'claude' }) });
      assert.equal(page.container.firstElementChild, box, 'the same box'); assert.equal(box.querySelector('.rssh-agent-mark'), mark, 'the same mark: nothing of it flickers');
      assert.equal(box.getAttribute('role'), 'img'); assert.equal(box.getAttribute('title'), '远端运行中'); assert.equal(box.getAttribute('aria-label'), '远端运行中');
      const spinner = box.querySelector('.rssh-session-agent-dot');
      // The loader is the app's own CSS loader of 0.3.0 (StateDot.tsx): a span sized by its inline style, not the SVG of the earlier release.
      assert.equal(spinner.tagName.toLowerCase(), 'span'); assert.equal(spinner.getAttribute('data-state'), 'ongoing'); assert.equal(spinner.getAttribute('aria-hidden'), 'true', 'the status is not named twice');
      assert.equal(spinner.style.width, '10px', 'the app\u2019s own spinner, small enough for the corner of the mark');
      assert.equal(box.querySelector('[onclick], button'), null, 'nothing to click: the row\u2019s mark only says');
      await said(statuses, { s: entry('s', 'waiting', { agent: 'claude', waitingFor: 'permission' }) });
      assert.equal(box.getAttribute('aria-label'), '远端等待审批');
      const dot = box.querySelector('.rssh-session-agent-dot');
      assert.equal(dot.getAttribute('data-state'), 'warning'); assert.equal(dot.style.width, '10px'); assert.equal(dot.style.height, '10px'); assert.equal(box.querySelector('.rssh-agent-mark'), mark);
      // Quiet again: the status goes, and the mark is as it was, unnamed.
      await said(statuses, { s: entry('s', 'idle', { agent: 'claude' }) });
      assert.equal(box.querySelector('.rssh-session-agent-dot'), null); assert.equal(box.getAttribute('role'), null); assert.equal(box.querySelector('.rssh-agent-mark'), mark);
      // The overview losing its connection leaves the Agent\u2019s mark — the Host named it — and states that the state is unknown.
      await said(statuses, { s: entry('s', 'unknown', { agent: 'claude' }) });
      assert.equal(box.querySelector('.rssh-session-agent-dot').getAttribute('data-state'), 'warning'); assert.equal(box.getAttribute('aria-label'), '远端状态未知'); assert.ok(box.querySelector('.rssh-agent-mark'), 'the mark stays');
      // Nothing confirmed any more (the overview reset): nothing is drawn.
      await said(statuses, {});
      assert.equal(page.container.firstElementChild, null);
    } finally { await page.unmount(); }
  });
  test('a state without a known mark is drawn alone, as it always was: the app\u2019s own mark at its own size, named, with no box of a mark', async () => {
    const statuses = store({ byId: { s: entry('s', 'running', { agent: 'an-agent-without-a-mark' }) } });
    const page = await mount(rowOf(statuses), { sessionId: 's' });
    try {
      const named = page.container.firstElementChild;
      assert.equal(named.tagName, 'SPAN'); assert.equal(named.className, ''); assert.equal(named.getAttribute('role'), 'img');
      assert.equal(named.getAttribute('title'), '远端运行中'); assert.equal(named.getAttribute('aria-label'), '远端运行中');
      assert.equal(named.children.length, 1); assert.equal(named.firstElementChild.getAttribute('class'), 'rssh-native-spinner rssh-session-status-dot');
      assert.equal(named.firstElementChild.style.width, '14px', 'the app\u2019s own size for its spinner, as before');
      assert.equal(page.container.querySelector('.rssh-session-agent, .rssh-agent-mark, .rssh-session-agent-dot'), null, 'no mark, and no box or corner for one');
    } finally { await page.unmount(); }
  });
  test('a row of a Hermes or Claude conversation shows the mark as the official picture, which the stylesheet draws in its own colours — Hermes\u2019 dark picture in the dark theme — and never as a mask', async () => {
    // What the stylesheet says, as a browser reads it.
    const style = document.createElement('style'); style.textContent = readFileSync(new URL('../src/client/styles.css', import.meta.url), 'utf8'); document.head.append(style);
    const rules = [...style.sheet.cssRules];
    const base = rules.find(rule => rule.selectorText === '[data-rssh-mark="image"]');
    const hermesSelector = '[data-rssh-mark="image"][data-rssh-agent="hermes"]';
    const light = rules.find(rule => rule.selectorText === hermesSelector);
    const dark = rules.flatMap(rule => rule.media ? [...rule.cssRules] : []).find(rule => rule.selectorText === hermesSelector);
    const claudeRule = rules.find(rule => rule.selectorText === '[data-rssh-mark="image"][data-rssh-agent="claude"]');
    const statuses = store({ byId: { s1: entry('s1', 'idle', { agent: 'hermes' }) } });
    let page;
    try {
      assert.match(base.style.cssText, /background: none;/, 'a picture clears the mask box');
      assert.match(claudeRule.style.cssText, /background-image: url\('\.\/assets\/claude-mark\.png'\)/, 'Claude\u2019s rule draws the official App icon picture');
      assert.match(light.style.cssText, /background-image: url\('\.\/assets\/hermes-logo\.png'\)/, 'in a light page the figure is the site\u2019s black one');
      assert.match(rules.find(rule => rule.media && rule.cssRules.includes(dark)).media.mediaText, /prefers-color-scheme: dark/, 'and only in a dark page is it the white one');
      assert.match(dark.style.cssText, /background-image: url\('\.\/assets\/hermes-logo-dark\.png'\)/);
      page = await mount(rowOf(statuses), { sessionId: 's1' });
      const picture = page.container.querySelector('.rssh-agent-mark');
      assert.equal(picture.getAttribute('data-rssh-mark'), 'image', 'the stylesheet is told to draw the picture');
      assert.equal(picture.getAttribute('style'), null, 'with no mask over it: a drawn figure is not one colour');
      await said(statuses, { s1: entry('s1', 'completed', { agent: 'hermes', completionUnread: true }) });
      assert.equal(page.container.firstElementChild.getAttribute('aria-label'), '远端已完成，尚未查看', 'the picture and the status at its corner are named for the status');
      assert.equal(page.container.querySelector('.rssh-session-agent-dot').getAttribute('data-state'), 'done');
      await said(statuses, { s1: entry('s1', 'idle', { agent: 'claude' }) });
      const claude = page.container.querySelector('.rssh-agent-mark');
      assert.equal(claude, picture, 'the same element, drawn again for another picture Agent'); assert.equal(claude.getAttribute('data-rssh-mark'), 'image', 'Claude is a picture too, never a mask'); assert.equal(claude.getAttribute('data-rssh-agent'), 'claude', 'drawn by the rule of its own Agent');
      assert.equal(claude.getAttribute('style'), null, 'with no mask over it');
    } finally { if (page) await page.unmount(); style.remove(); }
  });
  test('the row\u2019s mark and status are offered to the app on the Sidebar\u2019s leading cell alone, once, with the one overview they read', () => {
    const statuses = store({ byId: {} }); const injected = [], registered = [];
    const off = installSessionStatus({ slots: { inject: (name, register) => { injected.push(name); return register(); }, register: (entry, component) => { registered.push({ entry, component }); return 'removed'; } } }, statuses);
    // Since 3.0.0-rc.151 the plugin also offers a line for the row's hover card, on its own slot, once, reading the same overview.
    assert.deepEqual(off, ['removed', 'removed'], 'each registration is taken back on its own'); assert.deepEqual(injected, ['sidebar.session.row.leading', 'sidebar.session.row.hover']); assert.equal(registered.length, 2);
    assert.equal(registered[1].entry.name, 'sidebar.session.row.hover'); assert.equal(registered[1].entry.id, 'remote-ssh.hover-status'); assert.equal(registered[1].entry.inject().hooks.remoteSessionStatuses, statuses);
    const { entry, component } = registered[0];
    assert.equal(entry.name, 'sidebar.session.row.leading'); assert.equal(entry.id, 'remote-ssh.status'); assert.equal(entry.order, 0);
    assert.equal(entry.locale, 'dsh-remote-ssh'); assert.equal(entry.inject().hooks.remoteSessionStatuses, statuses, 'the component reads the statuses of the plugin\u2019s own store');
    assert.equal(typeof component, 'function', 'what is registered is drawn through a boundary');
    // The page loads nothing that paints into the app's rows, and asks for no seat beside the row's time for the mark.
    const index = readFileSync(new URL('../src/client/index.js', import.meta.url), 'utf8');
    assert.doesNotMatch(index, /session-agent|installSessionAgentMark|installBlankSessionAgentMarks/);
  });

  // ---- sent-attachments.js ----
  const { SentAttachments } = await import('../src/client/sent-attachments.js');
  const context = { id: 'ctx1', dshSessionId: 'dsh1' };
  const textFile = (name, size = 12) => ({ type: 'text', name, remotePath: '/remote/' + name, size });
  const fileCards = page => [...page.container.querySelectorAll('.rssh-native-sent-attachmentRow > *')];
  test('a sent text file that can be previewed opens in a dialog with what the Host returns; one too large to preview, or not a text, is only named', async () => {
    answer('sessionAttachmentText', { ok: true, type: 'file', content: 'first line\nsecond line' });
    const page = await mount(SentAttachments, { item: { attachments: [textFile('notes.txt'), textFile('huge.txt', 70 * 1024), { type: 'file', name: 'blob.bin' }] }, context, phase: 'p', t });
    try {
      const group = page.container.querySelector('.rssh-sent-attachments');
      assert.equal(group.getAttribute('aria-label'), '消息附件'); assert.equal(group.getAttribute('data-message-attachments'), null);
      assert.equal(group.querySelector('[data-message-attachments]').getAttribute('data-message-attachments'), '', 'the row is marked as the message\'s attachments');
      const [notes, huge, blob] = fileCards(page);
      assert.equal(notes.tagName, 'BUTTON', 'a small text file can be opened'); assert.equal(notes.getAttribute('aria-label'), '预览文件: notes.txt'); assert.equal(notes.getAttribute('title'), 'notes.txt\n/remote/notes.txt');
      assert.equal(huge.tagName, 'SPAN', 'a text file too large to preview is only named'); assert.match(huge.textContent, /huge\.txt/); assert.match(huge.textContent, /KB|MB/, 'with its size');
      assert.equal(blob.tagName, 'SPAN'); assert.equal(blob.getAttribute('title'), 'blob.bin', 'a file with no remote path is named alone'); assert.equal(blob.textContent.includes('undefined'), false);
      assert.deepEqual(asked('sessionAttachmentText'), [], 'nothing is read before it is opened');
      await clickOn(notes);
      assert.deepEqual(asked('sessionAttachmentText'), [{ sessionId: 'dsh1', remotePath: '/remote/notes.txt', size: 12 }], 'the file is read from its own session');
      const dialog = () => page.container.querySelector('dialog.rssh-sent-text-modal');
      assert.equal(dialog().querySelector('.rssh-native-modal-title').textContent, 'notes.txt');
      assert.equal(dialog().querySelector('pre.rssh-sent-text-preview').textContent, 'first line\nsecond line', 'the file is shown as the Host returned it');
      assert.equal(dialog().querySelector('pre').getAttribute('aria-label'), 'notes.txt');
      await clickOn(dialog().querySelector('button.rssh-native-modal-close'));
      assert.equal(dialog(), null, 'the close control closes it');
    } finally { await page.unmount(); }
  });
  test('the preview of a sent text file is read once while it loads, ignores an answer that comes after it was closed, and says a failure with a way to try again', async () => {
    let finish = () => {}; let calls = 0;
    answer('sessionAttachmentText', () => { calls++; return new Promise(resolve => { finish = resolve; }); });
    const item = { attachments: [textFile('a.txt')] };
    const page = await mount(SentAttachments, { item, context, phase: 'p', t });
    try {
      const open = page.container.querySelector('button.rssh-native-sent-filePreview');
      await clickOn(open); await clickOn(open);
      assert.equal(calls, 1, 'opening again while it loads asks nothing more');
      await clickOn(page.container.querySelector('dialog button.rssh-native-modal-close'));
      finish({ ok: true, type: 'file', content: 'too late' }); await act(async () => { await sleep(5); });
      assert.equal(page.container.querySelector('dialog'), null, 'an answer that comes after the preview was closed is not shown');
      await clickOn(open);
      finish({ ok: false, error: { code: 'file_gone', message: 'the remote file is gone' } }); await act(async () => { await sleep(5); });
      const dialog = page.container.querySelector('dialog');
      assert.equal(dialog.querySelector('[role="alert"]').textContent, 'the remote file is gone', 'what the Host said is said');
      const retry = buttonNamed(dialog, '重试预览'.replace('预览', '文件预览')) || [...dialog.querySelectorAll('button')].find(button => button.textContent.includes('重试'));
      assert.ok(retry, 'a way to try again is offered');
      await clickOn(retry);
      assert.equal(calls, 3, 'trying again reads the file again');
      finish({ ok: true, type: 'file', content: 'now here' }); await act(async () => { await sleep(5); });
      assert.equal(page.container.querySelector('pre.rssh-sent-text-preview').textContent, 'now here'); assert.equal(page.container.querySelector('pre').getAttribute('aria-label'), 'a.txt');
      assert.equal(page.container.querySelector('[role="alert"]'), null);
    } finally { await page.unmount(); }
    // An answer that is not a file is a failure, said with the fallback words.
    answer('sessionAttachmentText', { ok: true, type: 'directory' });
    const other = await mount(SentAttachments, { item, context, phase: 'p', t });
    try {
      await clickOn(other.container.querySelector('button.rssh-native-sent-filePreview')); await act(async () => { await sleep(5); });
      assert.equal(other.container.querySelector('[role="alert"]').textContent, '无法读取文件预览');
    } finally { await other.unmount(); }
  });
  test('the description of a source session is shown as labelled fields and paragraphs; without a session to read from, no file can be previewed', async () => {
    const source = ['Read only relevant recent history.', 'Source Agent: claude\nSource remote Agent Session ID: source-id\nSource remote working directory: /remote\nA line without a separator', '~/.claude/projects'].join('\n\n');
    answer('sessionAttachmentText', { ok: true, type: 'file', content: source });
    const page = await mount(SentAttachments, { item: { attachments: [textFile('session-context-op.txt')] }, context, phase: 'p', t });
    try {
      await clickOn(page.container.querySelector('button.rssh-native-sent-filePreview')); await act(async () => { await sleep(5); });
      const dialog = page.container.querySelector('dialog');
      assert.ok(dialog.classList.contains('rssh-source-context-modal')); assert.equal(dialog.querySelector('.rssh-native-modal-title').textContent, '源会话历史说明');
      const body = dialog.querySelector('.rssh-source-context-preview');
      assert.equal(body.getAttribute('aria-label'), 'session-context-op.txt');
      assert.deepEqual([...body.querySelectorAll('p')].map(node => node.textContent), ['Read only relevant recent history.', '~/.claude/projects'], 'the prose stays prose');
      const rows = [...body.querySelectorAll('.rssh-source-context-metaRow')].map(row => [row.querySelector('dt').textContent, row.querySelector('dd').textContent]);
      assert.deepEqual(rows, [['源 Agent', 'claude'], ['源 Session ID', 'source-id'], ['源工作目录', '/remote'], ['A line without a separator', '']], 'each field is named by what it is; an unknown name is shown as it came');
    } finally { await page.unmount(); }
    const nowhere = await mount(SentAttachments, { item: { attachments: [textFile('a.txt')] }, context: null, phase: 'p', t });
    try { assert.equal(nowhere.container.querySelector('button'), null, 'without the session\'s identity there is nothing a preview could be read through'); } finally { await nowhere.unmount(); }
    const empty = await mount(SentAttachments, { item: {}, context, phase: 'p', t });
    try { assert.equal(empty.container.firstElementChild, null, 'a message without attachments draws nothing'); } finally { await empty.unmount(); }
  });
  test('a sent image asks for its own address, shows it once the loader has it, and offers a way to try again while it is pending, unavailable or failed to load', async () => {
    const loads = []; let finish = () => {}, fail = () => {};
    const loadImage = src => { loads.push(src); return new Promise((resolve, reject) => { finish = resolve; fail = reject; }); };
    loadImage.peek = () => null; loadImage.invalidate = src => { loads.push('invalidated ' + src); };
    const item = { turnId: 't1', attachments: [{ type: 'image', name: 'shot.png' }, { type: 'image' }] };
    let answerImages = () => {}; answer('messageAttachments', () => new Promise(resolve => { answerImages = resolve; }));
    const page = await mount(SentAttachments, { item, context: { ...context, loadImage }, phase: 'p', t });
    try {
      assert.deepEqual(asked('messageAttachments'), [{ id: 'ctx1', dshSessionId: 'dsh1', turnId: 't1' }], 'the addresses of the message\'s images are asked for once for the message');
      const frames = () => [...page.container.querySelectorAll('button.rssh-native-image-frame')];
      assert.equal(frames().length, 2, 'a place is kept for each image');
      assert.equal(frames()[0].disabled, true, 'that cannot be opened before the Host has answered');
      assert.equal(frames()[0].querySelector('.rssh-native-image-loading').textContent, '正在加载预览', 'and says the image is being loaded');
      answerImages({ ok: true, status: 'available', attachments: [{ index: 0, type: 'image', status: 'available', mimeType: 'image/png' }] });
      await act(async () => { await sleep(5); });
      assert.deepEqual(loads, ['/remote-ssh/v3/message-image?id=ctx1&dshSessionId=dsh1&turnId=t1&index=0'], 'the first image is loaded from the message-image route built for it');
      const first = page.container.querySelector('.rssh-native-image-gallery');
      assert.equal(first.getAttribute('data-align'), 'end'); assert.equal(first.querySelector('button').getAttribute('data-variant'), 'tile', 'two images are tiles');
      assert.equal(first.querySelector('button').getAttribute('aria-busy'), 'true'); assert.equal(first.querySelector('button').getAttribute('aria-label'), '正在加载预览: shot.png');
      assert.equal(first.querySelector('.rssh-native-image-loading').textContent, '正在加载预览');
      const second = page.container.querySelectorAll('.rssh-native-image-gallery')[1];
      assert.equal(second.querySelector('.rssh-native-image-loading').textContent, '图片预览不可用', 'an image the Host did not provide is said to be unavailable');
      assert.equal(second.querySelector('button').disabled, true, 'and cannot be opened');
      assert.equal(second.querySelector('button').getAttribute('aria-label'), '图片预览不可用: 图片 2', 'an image without a name is named by what it is');
      finish('blob:one'); await act(async () => { await sleep(5); });
      assert.equal(first.querySelector('img').getAttribute('src'), 'blob:one', 'once loaded, the image is drawn from what the loader gave');
      await act(async () => { first.querySelector('img').dispatchEvent(new window.Event('load')); });
      assert.equal(first.querySelector('button').getAttribute('aria-busy'), null); assert.equal(first.querySelector('button').getAttribute('aria-label'), '查看图片: shot.png');
      // Opening it shows the preview in a dialog of its own, which closes.
      await clickOn(first.querySelector('button.rssh-native-image-frame'));
      assert.equal(page.container.querySelector('dialog.rssh-image-preview .rssh-native-modal-title').textContent, 'shot.png');
      await clickOn(page.container.querySelector('dialog button.rssh-native-modal-close'));
      assert.equal(page.container.querySelector('dialog'), null);
      // The image fails to decode: a way to try again is offered, and trying again loads it afresh.
      await act(async () => { first.querySelector('img').dispatchEvent(new window.Event('error')); });
      const retry = first.querySelector('button.rssh-native-image-error');
      assert.equal(retry.textContent, '重试预览');
      await clickOn(retry);
      assert.deepEqual(loads.slice(1), ['invalidated /remote-ssh/v3/message-image?id=ctx1&dshSessionId=dsh1&turnId=t1&index=0', '/remote-ssh/v3/message-image?id=ctx1&dshSessionId=dsh1&turnId=t1&index=0'], 'the old address is dropped and asked for again');
    } finally { await page.unmount(); }
  });
  test('a steered message asks for its own request-scoped image identity, not the active prompt', async () => {
    const loads = []; let finish = () => {};
    const loadImage = src => { loads.push(src); return new Promise(resolve => { finish = resolve; }); };
    loadImage.peek = () => null; loadImage.invalidate = () => {};
    const base = { turnId: 't1', attachments: [{ type: 'image', name: 'steered.png' }] };
    answer('messageAttachments', { ok: true, status: 'available', attachments: [{ index: 0, type: 'image', status: 'available', mimeType: 'image/png' }] });
    const page = await mount(SentAttachments, { item: { ...base, delivery: 'steered', requestId: 'req-1' }, context: { ...context, loadImage }, phase: 'p', t });
    try {
      assert.deepEqual(asked('messageAttachments'), [{ id: 'ctx1', dshSessionId: 'dsh1', turnId: 't1', steerRequestId: 'req-1' }], 'the steered request identity is sent with the message identity');
      await act(async () => { await sleep(5); });
      assert.equal(loads[0], '/remote-ssh/v3/message-image?id=ctx1&dshSessionId=dsh1&turnId=t1&index=0&steerRequestId=req-1', 'the image URL is request-scoped too');
      finish('blob:steered'); await act(async () => { await sleep(5); });
      assert.equal(page.container.querySelector('img').getAttribute('src'), 'blob:steered');
    } finally { await page.unmount(); }
    answer('messageAttachments', { ok: true, status: 'available', attachments: [] });
    const noRequest = await mount(SentAttachments, { item: { ...base, delivery: 'steered', requestId: '' }, context: { ...context, loadImage }, phase: 'p', t });
    try { await act(async () => { await sleep(5); }); assert.deepEqual(asked('messageAttachments').at(-1), { id: 'ctx1', dshSessionId: 'dsh1', turnId: 't1' }, 'without a request identity no steer identity is invented'); } finally { await noRequest.unmount(); }
  });
  test('while the Host has the images still pending, or could not give them, the message offers to ask again, and asking again is one more request', async () => {
    const loadImage = src => new Promise(() => {}); loadImage.peek = () => null; loadImage.invalidate = () => {};
    const item = { turnId: 't1', attachments: [{ type: 'image', name: 'a.png' }] };
    answer('messageAttachments', { ok: true, status: 'pending' });
    const page = await mount(SentAttachments, { item, context: { ...context, loadImage }, phase: 'p', t });
    try {
      await act(async () => { await sleep(5); });
      assert.equal(page.container.querySelector('.rssh-native-image-loading').textContent, '开始处理这条消息后可查看图片', 'pending is said as pending');
      const retry = buttonNamed(page.container, '重试预览');
      assert.ok(retry, 'and a way to ask again is offered');
      await clickOn(retry);
      assert.equal(asked('messageAttachments').length, 2, 'asking again is one more request');
      answer('messageAttachments', { ok: false, error: { code: 'not_admitted', message: 'not admitted' } });
      await clickOn(buttonNamed(page.container, '重试预览')); await act(async () => { await sleep(5); });
      assert.equal(page.container.querySelector('.rssh-native-image-loading').textContent, '图片预览不可用', 'a refusal is shown as unavailable');
      assert.ok(buttonNamed(page.container, '重试预览'), 'and can still be tried again');
      // (A request that fails outright is not a case of the page: its request function never throws, it answers a failure — the case above.)
    } finally { await page.unmount(); }
    // Once available, the same images stay through later changes of the message; without the session there is nothing to ask.
    answer('messageAttachments', { ok: true, status: 'available', attachments: [] });
    const kept = await mount(SentAttachments, { item, context: { ...context, loadImage: null }, phase: 'p', t });
    try {
      await act(async () => { await sleep(5); });
      const answered = asked('messageAttachments').length;
      await kept.rerender(SentAttachments, { item: { ...item, delivery: 'queued' }, context: { ...context, loadImage: null }, phase: 'q', t });
      await act(async () => { await sleep(5); });
      assert.equal(asked('messageAttachments').length, answered, 'an available answer is not asked for again when the message changes');
    } finally { await kept.unmount(); }
    const before = asked('messageAttachments').length;
    const bare = await mount(SentAttachments, { item, context: null, phase: 'p', t });
    try { assert.equal(asked('messageAttachments').length, before, 'without the session\'s identity nothing is asked'); assert.equal(bare.container.querySelector('.rssh-native-image-loading').textContent, '图片预览不可用'); } finally { await bare.unmount(); }
  });
  // ---- workspaces.js: the dialog that adds a workspace ----
  const { RemoteWorkspaceFlow } = await import('../src/client/workspaces.js');
  const listing = (path, names, truncated = false) => ({ ok: true, path, truncated, entries: names.map(name => ({ name, path: path.replace(/\/$/, '') + '/' + name, type: 'directory', size: 4096 })).concat([{ name: 'a.txt', path: path + '/a.txt', type: 'file' }]) });
  async function openFlow(props = {}, answers = {}) {
    for (const [method, value] of Object.entries(answers)) answer(method, value);
    const picked = [], changed = [], errors = [], cancelled = [];
    const page = await mount(RemoteWorkspaceFlow, { open: true, busy: false, onCancel: () => cancelled.push(true), onError: message => errors.push(message),
      onBackendChanged: result => changed.push(result), onPicked: path => picked.push(path), ...props });
    const dialog = () => page.container.querySelector('dialog.rssh-flow-dialog');
    return { ...page, picked, changed, errors, cancelled, dialog, text: () => text(dialog() || page.container),
      field: label => dialog()?.querySelector('input[aria-label="' + label + '"]'), alert: () => dialog()?.querySelector('[role="alert"]')?.textContent || '',
      button: label => dialog() && [...dialog().querySelectorAll('button')].find(button => button.textContent.trim() === label),
      folder: label => dialog() && [...dialog().querySelectorAll('.rssh-flow-folder')].find(button => button.textContent.trim() === label),
      crumbs: () => [...dialog().querySelectorAll('.rssh-flow-crumb')].map(button => button.textContent.trim()), select: () => dialog().querySelector('select') };
  }
  // A Host Runtime default is chosen through the same DSH selector menu as the Session start form.
  async function pickFlow(trigger, id) {
    await clickOn(trigger); await act(async () => { await sleep(5); });
    const item = document.querySelector('[data-menu-item-id="' + id + '"]');
    assert.ok(item, 'the menu offers ' + id);
    await clickOn(item); await act(async () => { await sleep(5); });
  }
  test('the dialog that adds a workspace is drawn only while open, and opens on the connection\'s own directory with its folders listed', async () => {
    const closed = await mount(RemoteWorkspaceFlow, { open: false });
    try { assert.equal(closed.container.firstElementChild, null, 'closed, nothing is drawn'); } finally { await closed.unmount(); }
    answer('listProfiles', { ok: true, profiles: [{ id: 'p1', name: 'box', user: 'me', host: 'h', remoteRoot: '~' }, { id: 'p2', name: 'other', user: 'me', host: 'h2', remoteRoot: '/srv' }] });
    const dirs = { '~': listing('/home/me', ['api', 'web']), '/home/me/api': listing('/home/me/api', [], true), '/home/me/web': listing('/home/me/web', ['v2']),
      '/home/me': listing('/home/me', ['api', 'web']), '/home': listing('/home', ['me']), '/srv': listing('/srv', ['x']) };
    answer('listDir', args => dirs[args.path]);
    const page = await openFlow();
    try {
      await act(async () => { await sleep(5); });
      const dialog = page.dialog();
      assert.equal(dialog.querySelector('.rssh-native-modal-title').textContent, '添加工作区'); assert.equal(dialog.getAttribute('aria-labelledby'), dialog.querySelector('h2').id, 'the dialog is named by its title');
      assert.equal(page.select().value, 'p1', 'the first connection is chosen'); assert.equal(page.field('远端目录').value, '/home/me', 'and its directory, as the Host resolved it, is the one to add');
      assert.deepEqual(asked('listDir'), [{ profileId: 'p1', path: '~' }], 'the connection\'s directory is listed without being asked for');
      assert.deepEqual([...dialog.querySelectorAll('[role="listitem"] .rssh-flow-folder-name')].map(node => node.textContent), ['api', 'web'], 'only folders are offered');
      assert.deepEqual(page.crumbs(), ['/', 'home', 'me']); assert.equal(dialog.querySelector('.rssh-flow-crumb[aria-current]').textContent.trim(), 'me', 'the last step is where the dialog is');
      assert.equal(page.alert(), ''); assert.equal(page.button('创建远端工作区').disabled, false);
      // A folder, a step of the path, the parent and a typed path each become the directory.
      await clickOn(page.folder('api')); await act(async () => { await sleep(5); });
      assert.equal(page.field('远端目录').value, '/home/me/api'); assert.match(page.text(), /目录内容已截断/, 'a listing that was cut says so');
      assert.equal(page.folder('此目录没有子目录'), undefined); assert.match(page.text(), /此目录没有子目录/);
      await clickOn(page.button('上一级')); await act(async () => { await sleep(5); });
      assert.equal(page.field('远端目录').value, '/home/me');
      await clickOn(dialog.querySelectorAll('.rssh-flow-crumb')[1]); await act(async () => { await sleep(5); });
      assert.deepEqual(asked('listDir').at(-1), { profileId: 'p1', path: '/home' });
      assert.equal([...dialog.querySelectorAll('.rssh-flow-crumb')].at(-1).disabled, true, 'the step that is the current directory cannot be taken again');
      await typeInto(page.field('远端目录'), '/home/me/web');
      assert.equal(dialog.querySelector('.rssh-flow-browser'), null, 'a path typed by hand leaves the listing that told of another directory');
      await keyOn(page.field('远端目录'), 'Enter'); await act(async () => { await sleep(5); });
      assert.deepEqual(asked('listDir').at(-1), { profileId: 'p1', path: '/home/me/web' }, 'Enter lists the typed path');
      await clickOn(page.button('转到')); await act(async () => { await sleep(5); });
      assert.equal(asked('listDir').length, 6, 'and so does the button beside the field');
      // Choosing another connection changes the directory to that connection\'s own.
      await choose(page.select(), 'p2'); await act(async () => { await sleep(5); });
      assert.equal(page.field('远端目录').value, '/srv'); assert.equal(page.select().querySelectorAll('option')[1].textContent, 'box'); assert.equal(page.select().querySelectorAll('option')[2].textContent, 'other');
      await choose(page.select(), ''); await act(async () => { await sleep(5); });
      assert.equal(page.field('远端目录').value, '~'); assert.equal(page.button('转到').disabled, true, 'with no connection chosen, nothing can be listed');
      await clickOn(page.button('转到').disabled ? page.button('转到') : page.button('转到'));
    } finally { await page.unmount(); }
  });
  test('adding the workspace sends the connection and the directory, and gives the mirror path the Host returned to the page', async () => {
    // As the Host resolves it: the connection's own directory is a home directory, which it reports by its absolute path.
    const resolved = args => listing(args.path === '~' ? '/home/me' : args.path, []);
    answer('listProfiles', { ok: true, profiles: [{ id: 'p1', name: 'box', remoteRoot: '~' }] }); answer('listDir', resolved);
    answer('createRemoteWorkspace', { ok: true, mirrorPath: '/local/mirror', remotePath: '/home/me' });
    const page = await openFlow();
    try {
      await act(async () => { await sleep(5); });
      await clickOn(page.button('创建远端工作区')); await act(async () => { await sleep(5); });
      assert.deepEqual(asked('createRemoteWorkspace'), [{ profileId: 'p1', remotePath: '/home/me' }], 'what is sent is the connection and the directory, nothing more');
      assert.deepEqual(page.picked, ['/local/mirror'], 'the page is given the path DSH will use'); assert.equal(page.changed.length, 1, 'and told the backend changed');
      assert.equal(page.button('创建远端工作区').disabled, true, 'once delivered, the dialog cannot create it again');
      await submit(page.dialog().querySelector('form')); await act(async () => { await sleep(5); });
      assert.equal(asked('createRemoteWorkspace').length, 1, 'nor by submitting the form');
    } finally { await page.unmount(); }
  });
  test('the add workspace dialog offers three modes and fills the middle with a directory card and Host Runtime defaults instead of explanatory copy', async () => {
    answer('listProfiles', { ok: true, profiles: [{ id: 'p1', name: 'box', user: 'me', host: 'h', remoteRoot: '~' }, { id: 'p2', name: 'other', user: 'me', host: 'h2', remoteRoot: '/srv' }] });
    answer('listDir', { ok: true, path: '~', entries: [] });
    answer('getHostPreferences', { ok: true, hostRuntime: { defaultProfileId: 'p2', autoContinue: false, keepAwake: true } });
    const page = await openFlow();
    try {
      await act(async () => { await sleep(5); });
      const dialog = page.dialog();
      const modes = [...dialog.querySelectorAll('.rssh-flow-modeOption')];
      assert.deepEqual(modes.map(button => button.textContent), ['远端 SSH', 'Host Runtime', '本机 DSH']);
      assert.ok(modes.every(button => button.querySelector('svg')), 'each mode has its own icon');
      assert.deepEqual(modes.map(button => button.getAttribute('aria-pressed')), ['true', 'false', 'false']);
      assert.equal(dialog.querySelector('.rssh-flow-modeDescription'), null, 'no mode paragraph takes the middle');
      assert.equal(dialog.querySelector('.rssh-flow-facts'), null, 'no static fact list takes the middle');
      assert.equal(page.button('选择本机目录…'), undefined, 'the remote form does not mix in the local-only picker');
      assert.ok(dialog.querySelector('.rssh-native-modal-footer .rssh-native-button-primary'), 'the primary action lives in the footer');
      assert.ok(page.button('创建远端工作区'));
      await clickOn(modes[1]);
      assert.equal(modes[1].getAttribute('aria-pressed'), 'true');
      const card = dialog.querySelector('.rssh-flow-directory');
      assert.ok(card, 'the local directory card fills the middle');
      assert.match(card.textContent, /工作区目录/); assert.match(card.textContent, /尚未选择目录/); assert.match(card.textContent, /选择本机目录…/);
      assert.equal(card.querySelectorAll('svg').length, 2, 'the card carries the folder and action icons');
      assert.ok(card.querySelector('.rssh-flow-directoryAction svg'), 'the action reads as a button');
      const defaults = dialog.querySelector('.rssh-flow-defaults');
      assert.match(defaults.textContent, /新会话默认设置/); assert.match(defaults.textContent, /可在新建会话时修改/);
      const defaultsTriggers = () => [...dialog.querySelectorAll('.rssh-flow-defaults .rssh-selector')];
      const triggers = defaultsTriggers();
      assert.deepEqual(triggers.map(trigger => trigger.textContent.trim()), ['Claude Code', 'Accept edits · 默认', 'other'], 'the defaults start on Claude Code, Accept edits, and the settings default Runtime host');
      assert.ok(triggers[0].querySelector('.rssh-agent-mark[data-rssh-agent="claude"]'), 'the Agent trigger carries the chosen Agent mark');
      assert.ok(triggers[1].querySelector('svg'), 'the permission trigger carries the permission icon');
      assert.equal(card.getAttribute('aria-label'), '工作区目录: 选择本机目录…', 'the card names both what it is and what pressing it does');
      assert.equal(page.button('创建远端工作区'), undefined);
      assert.equal(page.button('创建 Host Runtime 工作区').disabled, true, 'the Host Runtime workspace cannot be created before a directory is chosen');
      await clickOn(triggers[0]); await act(async () => { await sleep(5); });
      const agentItems = [...document.querySelectorAll('[data-menu-item-id="claude"], [data-menu-item-id="codex"]')];
      assert.deepEqual(agentItems.map(item => item.textContent.trim()), ['Claude Code', 'Codex']);
      assert.ok(agentItems.every(item => item.querySelector('.rssh-agent-mark')), 'the Agent menu carries each Agent mark, as the Session form does');
      await clickOn(agentItems.find(item => item.getAttribute('data-menu-item-id') === 'codex')); await act(async () => { await sleep(5); });
      await clickOn(defaultsTriggers()[1]); await act(async () => { await sleep(5); });
      const permissionItems = [...document.querySelectorAll('[data-menu-item-id="acceptEdits"], [data-menu-item-id="plan"]')];
      assert.deepEqual(permissionItems.map(item => item.textContent.trim()), ['Accept edits · 默认', 'Plan · 只读规划'], 'permission choices keep their meaning, without Bypass');
      await clickOn(permissionItems.find(item => item.getAttribute('data-menu-item-id') === 'plan')); await act(async () => { await sleep(5); });
      await pickFlow(defaultsTriggers()[2], 'p1');
      assert.deepEqual(defaultsTriggers().map(trigger => trigger.textContent.trim()), ['Codex', 'Plan · 只读规划', 'box']);
      await clickOn(modes[2]);
      assert.equal(modes[2].getAttribute('aria-pressed'), 'true');
      assert.equal(dialog.querySelector('.rssh-flow-defaults'), null, 'local DSH has no Host Runtime defaults');
      assert.equal(dialog.querySelectorAll('select').length, 0);
      assert.equal(dialog.querySelector('.rssh-flow-modeNote').textContent, 'Agent 和权限在新建会话时选择。');
      assert.doesNotMatch(dialog.querySelector('.rssh-flow-modeNote').textContent, /会话和工具都在本机运行/);
      assert.ok(dialog.querySelector('.rssh-flow-directory'), 'the same local directory card remains');
      assert.equal(page.button('创建本机工作区').disabled, true, 'the local workspace cannot be created before a directory is chosen');
      await clickOn(modes[1]);
      assert.deepEqual([...dialog.querySelectorAll('.rssh-flow-defaults .rssh-selector')].map(trigger => trigger.textContent.trim()), ['Codex', 'Plan · 只读规划', 'box'], 'switching modes keeps the chosen defaults');
    } finally { await page.unmount(); }
  });
  test('a worktree is created from the branch named, a branch git could not create is refused before anything is sent, and a worktree created but not registered is said with what was kept', async () => {
    answer('listProfiles', { ok: true, profiles: [{ id: 'p1', name: 'box', remoteRoot: '~' }] }); answer('listDir', args => listing(args.path === '~' ? '/home/me' : args.path, []));
    const page = await openFlow();
    const inputs = () => [...page.dialog().querySelectorAll('form input:not([type="checkbox"])')];
    try {
      await act(async () => { await sleep(5); });
      assert.equal(inputs().length, 1, 'no branch is asked for unless a worktree is wanted');
      await clickOn(page.dialog().querySelector('.rssh-native-checkbox input')); await act(async () => {});
      assert.deepEqual(inputs().map(input => input.value), ['/home/me', '', ''], 'the branch and its base are asked for, both empty');
      assert.equal(inputs()[2].placeholder, '留空使用 HEAD');
      await clickOn(page.button('创建远端工作区')); await act(async () => { await sleep(5); });
      assert.equal(page.alert(), '请填写有效的新分支名称；基准引用不能以 - 开头。', 'an empty branch is refused here'); assert.deepEqual(asked('createRemoteWorkspace'), []);
      await typeInto(inputs()[1], ' feat/work '); await typeInto(inputs()[2], 'main');
      // As the Host reports it: the failure inside `error`, with what was created beside its code and message.
      answer('createRemoteWorkspace', { ok: false, error: { code: 'worktree_registration_failed', message: 'not registered', worktreeCreated: true, recovery: { path: '/remote/wt/feat-work', branch: 'feat/work' } } });
      await clickOn(page.button('创建远端工作区')); await act(async () => { await sleep(5); });
      assert.deepEqual(asked('createRemoteWorkspace'), [{ profileId: 'p1', remotePath: '/home/me', worktree: { branch: 'feat/work', base: 'main' } }], 'the branch is trimmed and sent with its base');
      const warning = page.dialog().querySelector('.rssh-flow-warning');
      assert.match(warning.textContent, /远端 worktree 已创建，但工作区注册失败/); assert.match(warning.textContent, /\/remote\/wt\/feat-work/); assert.match(warning.textContent, /feat\/work/, 'what was created and kept is named');
      assert.equal(page.button('创建远端工作区').disabled, true, 'and the dialog will not try again by itself'); assert.deepEqual(page.picked, []);
      assert.equal(page.dialog().querySelector('.rssh-native-checkbox input').disabled, true, 'nor let the choice be changed');
      await clickOn(page.button('取消')); assert.deepEqual(page.cancelled, [true], 'but it can still be left');
    } finally { await page.unmount(); }
  });
  test('what the Host could not do is said in the dialog with a way to try again, and a local directory is chosen by the system\'s own dialog', async () => {
    answer('listProfiles', { ok: false, error: { code: 'nope', message: 'cannot list connections' } }); answer('listDir', { ok: false, error: { message: 'no such directory' } });
    const page = await openFlow();
    try {
      await act(async () => { await sleep(5); });
      assert.ok(page.dialog().querySelector('.rssh-flow-error').textContent.startsWith('cannot list connections'), 'the failure to load the connections is said');
      assert.ok(page.button('重试'), 'with a way to try again');
      answer('listProfiles', { ok: true, profiles: [] });
      await clickOn(page.button('重试')); await act(async () => { await sleep(5); });
      assert.match(page.text(), /尚无连接配置/, 'and once there are none, that is said');
      assert.equal(page.button('创建远端工作区').disabled, true, 'nothing can be created without a connection');
    } finally { await page.unmount(); }
    const listed = await openFlow({}, { listProfiles: { ok: true, profiles: [{ id: 'p1', name: 'box', remoteRoot: '~' }] }, listDir: { ok: false, error: { code: 'no_dir', message: 'no such directory' } } });
    try {
      await act(async () => { await sleep(5); });
      assert.equal(listed.dialog().querySelector('.rssh-flow-error').textContent, 'no such directory', 'a directory that cannot be listed is said');
      await typeInto(listed.field('远端目录'), '');
      await clickOn(listed.button('转到')); await act(async () => { await sleep(5); });
      assert.match(listed.alert(), /请选择连接配置并填写远端目录/, 'nothing is asked of the Host for an empty directory');
      assert.deepEqual(asked('listDir').length, 1, 'so nothing was');
      // The system\'s own dialog picks a directory of this machine.
      answer('directoryPicker', { ok: true, path: null });
      await clickOn(listed.button('本机 DSH'));
      await clickOn(listed.dialog().querySelector('.rssh-flow-directory')); await act(async () => { await sleep(5); });
      assert.deepEqual(listed.cancelled, [], 'a picker closed without a choice keeps the dialog open');
      assert.match(listed.dialog().querySelector('.rssh-flow-directory').textContent, /尚未选择目录/, 'and no directory is adopted');
      assert.deepEqual(listed.picked, []);
    } finally { await listed.unmount(); }
    const picked = await openFlow({}, { listProfiles: { ok: true, profiles: [] }, directoryPicker: { ok: true, path: '/local/chosen' } });
    try {
      await clickOn(picked.button('本机 DSH'));
      await clickOn(picked.dialog().querySelector('.rssh-flow-directory')); await act(async () => { await sleep(5); });
      assert.deepEqual(picked.picked, [], 'choosing a directory does not create the workspace yet');
      assert.match(picked.dialog().querySelector('.rssh-flow-directory').textContent, /\/local\/chosen/);
      assert.match(picked.dialog().querySelector('.rssh-flow-directory').textContent, /更换目录/);
      assert.equal(picked.button('创建本机工作区').disabled, false);
      await clickOn(picked.button('创建本机工作区')); await act(async () => { await sleep(5); });
      assert.deepEqual(picked.picked, ['/local/chosen'], 'the chosen directory is given to the page only when the workspace is created');
    } finally { await picked.unmount(); }
    const missing = await openFlow({}, { listProfiles: { ok: true, profiles: [] }, directoryPicker: { ok: true, path: 42 } });
    try { await clickOn(missing.button('本机 DSH')); await clickOn(missing.dialog().querySelector('.rssh-flow-directory')); await act(async () => { await sleep(5); }); assert.equal(missing.alert(), 'Host 未返回可供 DSH 采用的工作区路径。已创建的文件保持不变。', 'an answer without a path is reported, not guessed'); assert.ok(missing.dialog(), 'and the dialog stays'); } finally { await missing.unmount(); }
    const unsupported = await openFlow({}, { listProfiles: { ok: true, profiles: [] }, directoryPicker: { ok: false, error: { code: 'directory_picker_unavailable', message: 'no picker' } } });
    try {
      await clickOn(unsupported.button('本机 DSH'));
      await clickOn(unsupported.dialog().querySelector('.rssh-flow-directory')); await act(async () => { await sleep(5); });
      assert.equal(unsupported.alert(), '当前 DSH 未提供原生目录选择器。请检查本机目录选择器的配置；不会替换成本机文件浏览器。', 'a missing picker is named as such');
      assert.ok(unsupported.dialog(), 'and the dialog stays, as the remote choice is still available');
    } finally { await unsupported.unmount(); }
    const thrownPicker = await openFlow({}, { listProfiles: { ok: true, profiles: [] }, directoryPicker: () => { throw new Error('picker offline'); } });
    try { await clickOn(thrownPicker.button('本机 DSH')); await clickOn(thrownPicker.dialog().querySelector('.rssh-flow-directory')); await act(async () => { await sleep(5); }); assert.match(thrownPicker.alert(), /picker offline/); assert.ok(thrownPicker.dialog(), 'a picker request that fails outright leaves the dialog open'); } finally { await thrownPicker.unmount(); }
    const thrown = await openFlow({ busy: true }, { listProfiles: () => { throw new Error('offline'); } });
    try { await act(async () => { await sleep(5); }); assert.ok(thrown.dialog().querySelector('.rssh-flow-error').textContent.startsWith('offline'), 'a request that fails outright is said'); assert.equal(thrown.button('创建远端工作区').disabled, true, 'and while the page is busy nothing is created'); assert.ok([...thrown.dialog().querySelectorAll('.rssh-flow-modeOption')].every(button => button.disabled), 'the mode choice is held as well'); } finally { await thrown.unmount(); }
  });
  test('an answer that comes back after the dialog was closed changes nothing, and a workspace without a path for DSH is not adopted', async () => {
    let finish = () => {};
    answer('listProfiles', { ok: true, profiles: [{ id: 'p1', name: 'box', remoteRoot: '~' }] }); answer('listDir', args => listing(args.path, []));
    answer('createRemoteWorkspace', () => new Promise(resolve => { finish = resolve; }));
    const page = await openFlow();
    try {
      await act(async () => { await sleep(5); });
      await clickOn(page.button('创建远端工作区')); await act(async () => { await sleep(5); });
      assert.equal(page.button('创建远端工作区').getAttribute('aria-busy'), 'true', 'while the workspace is being created the control is busy');
      await clickOn(page.button('取消'));
      finish({ ok: true, mirrorPath: '/late' }); await act(async () => { await sleep(5); });
      assert.deepEqual(page.picked, [], 'a path that arrives after the dialog was closed is not adopted'); assert.deepEqual(page.changed, []); assert.deepEqual(page.cancelled, [true]);
    } finally { await page.unmount(); }
    answer('createRemoteWorkspace', { ok: true });
    const noPath = await openFlow();
    try {
      await act(async () => { await sleep(5); });
      await clickOn(noPath.button('创建远端工作区')); await act(async () => { await sleep(5); });
      assert.equal(noPath.alert(), 'Host 未返回可供 DSH 采用的工作区路径。已创建的文件保持不变。'); assert.deepEqual(noPath.picked, [], 'nothing is adopted without a path');
      assert.equal(noPath.button('创建远端工作区').disabled, false, 'and the page can still decide what to do');
      await clickOn(noPath.dialog().querySelector('button.rssh-native-modal-close')); assert.deepEqual(noPath.cancelled, [true], 'the dialog\'s own close control leaves it');
    } finally { await noPath.unmount(); }
  });
  test('the Host Runtime mode picks a local directory, saves the chosen defaults, creates the workspace and opens it; cancelling or refusing sends nothing else', async () => {
    answer('listProfiles', { ok: true, profiles: [{ id: 'p1', name: 'box', host: 'h', user: 'me', remoteRoot: '~' }, { id: 'p2', name: 'other', host: 'h2', user: 'me', remoteRoot: '/srv' }] });
    answer('getHostPreferences', { ok: true, hostRuntime: { defaultProfileId: 'p2', autoContinue: false, keepAwake: true } });
    answer('listDir', { ok: true, path: '~', entries: [] });
    answer('directoryPicker', { ok: true, path: '/local/project' });
    answer('createHostRuntimeWorkspace', { ok: true, workspaceId: 'native-1', workspace: { id: 'w-host', mode: 'host-runtime' } });
    const opened = [];
    const page = await openFlow({ openWorkspace: id => opened.push(id) });
    try {
      await act(async () => { await sleep(5); });
      await clickOn(page.button('Host Runtime'));
      const card = () => page.dialog().querySelector('.rssh-flow-directory');
      const triggers = () => [...page.dialog().querySelectorAll('.rssh-flow-defaults .rssh-selector')];
      assert.match(page.text(), /新会话默认设置/);
      assert.equal(page.button('创建远端工作区'), undefined, 'the remote submit button is not offered');
      assert.equal(page.button('创建 Host Runtime 工作区').disabled, true, 'a directory is needed before creating');
      await pickFlow(triggers()[0], 'codex'); await pickFlow(triggers()[1], 'plan'); await pickFlow(triggers()[2], 'p1');
      await clickOn(card()); await act(async () => { await sleep(5); });
      assert.deepEqual(asked('directoryPicker'), [{ action: 'pick' }]);
      assert.deepEqual(asked('createHostRuntimeWorkspace'), [], 'picking a directory does not create the workspace yet');
      assert.match(card().textContent, /\/local\/project/); assert.match(card().textContent, /更换目录/);
      assert.equal(page.button('创建 Host Runtime 工作区').disabled, false);
      await clickOn(page.button('创建 Host Runtime 工作区')); await act(async () => { await sleep(5); });
      assert.deepEqual(asked('createHostRuntimeWorkspace'), [{ path: '/local/project', defaults: { agent: 'codex', permission: 'plan', profileId: 'p1' } }], 'the chosen defaults travel with the workspace');
      assert.deepEqual(opened, ['native-1'], 'the new DSH workspace is opened');
      assert.deepEqual(page.changed.map(result => result.workspaceId), ['native-1']);
      assert.deepEqual(page.cancelled, [true]);
    } finally { await page.unmount(); }
    answer('directoryPicker', { ok: true, path: null });
    const createdBeforeCancel = asked('createHostRuntimeWorkspace').length;
    const cancelled = await openFlow();
    try {
      await act(async () => { await sleep(5); });
      await clickOn(cancelled.button('Host Runtime'));
      await clickOn(cancelled.dialog().querySelector('.rssh-flow-directory')); await act(async () => { await sleep(5); });
      assert.equal(asked('createHostRuntimeWorkspace').length, createdBeforeCancel, 'a cancelled picker creates nothing');
      assert.deepEqual(cancelled.cancelled, [], 'a cancelled picker keeps the dialog open');
      assert.match(cancelled.dialog().querySelector('.rssh-flow-directory').textContent, /尚未选择目录/);
      assert.equal(cancelled.button('创建 Host Runtime 工作区').disabled, true);
    } finally { await cancelled.unmount(); }
    answer('directoryPicker', { ok: true, path: '/local/refused' });
    answer('createHostRuntimeWorkspace', { ok: false, error: { code: 'invalid_workspace', message: 'not a directory' } });
    const refused = await openFlow();
    try {
      await act(async () => { await sleep(5); });
      await clickOn(refused.button('Host Runtime'));
      await clickOn(refused.dialog().querySelector('.rssh-flow-directory')); await act(async () => { await sleep(5); });
      await clickOn(refused.button('创建 Host Runtime 工作区')); await act(async () => { await sleep(5); });
      assert.equal(refused.alert(), 'not a directory');
      assert.deepEqual(refused.changed, []); assert.deepEqual(refused.cancelled, []);
      assert.match(refused.dialog().querySelector('.rssh-flow-directory').textContent, /\/local\/refused/, 'the directory stays chosen for a retry');
    } finally { await refused.unmount(); }
    answer('directoryPicker', { ok: true, path: '/local/no-id' });
    answer('createHostRuntimeWorkspace', { ok: true });
    const noId = await openFlow();
    try {
      await act(async () => { await sleep(5); });
      await clickOn(noId.button('Host Runtime'));
      await clickOn(noId.dialog().querySelector('.rssh-flow-directory')); await act(async () => { await sleep(5); });
      await clickOn(noId.button('创建 Host Runtime 工作区')); await act(async () => { await sleep(5); });
      assert.equal(noId.alert(), 'Host 未返回可供 DSH 采用的工作区路径。已创建的文件保持不变。');
      assert.deepEqual(noId.changed, []); assert.deepEqual(noId.cancelled, []);
    } finally { await noId.unmount(); }
  });
  test('a Host Runtime workspace waits for its Runtime host profiles and cannot be created when none exist', async () => {
    let resolveProfiles = () => {};
    const profilesPending = new Promise(resolve => { resolveProfiles = resolve; });
    answer('listProfiles', () => profilesPending);
    answer('getHostPreferences', { ok: true, hostRuntime: { defaultProfileId: '', autoContinue: false, keepAwake: true } });
    answer('directoryPicker', { ok: true, path: '/local/project' });
    const page = await openFlow();
    try {
      await act(async () => { await sleep(5); });
      await clickOn(page.button('Host Runtime'));
      await clickOn(page.dialog().querySelector('.rssh-flow-directory')); await act(async () => { await sleep(5); });
      assert.match(page.dialog().querySelector('.rssh-flow-directory').textContent, /\/local\/project/);
      assert.equal(page.button('创建 Host Runtime 工作区').disabled, true, 'the defaults are not ready while the connection profiles are still loading');
      await act(async () => { resolveProfiles({ ok: true, profiles: [] }); await sleep(5); });
      assert.match(page.text(), /尚无连接配置/, 'without a Runtime host the reason is said');
      assert.equal(page.button('创建 Host Runtime 工作区').disabled, true, 'a Host Runtime workspace needs a Runtime host to run a Session');
      assert.deepEqual(asked('createHostRuntimeWorkspace'), []);
    } finally { await page.unmount(); }
  });
  // ---- settings.js ----
  const { SettingsSection, profilePayload } = await import('../src/client/settings.js');
  const profile = (id, extra = {}) => ({ id, name: 'box ' + id, host: 'h' + id + '.example', user: 'me', port: 22, authMethod: 'key', keyPath: '', remoteRoot: '~', proxyJump: '', ...extra });
  const prefs = (extra = {}) => ({ ok: true, preventHostSleep: true, kerberosAutoRefresh: false, kerberos: null, ...extra });
  // Everything the page reads when it is drawn; the port forwards it also lists are not what is looked at here.
  const answered = (profiles, workspaces = [], preferences = prefs()) => ({ listProfiles: { ok: true, profiles }, listWorkspaces: { ok: true, workspaces }, getHostPreferences: preferences, listForwards: { ok: true, forwards: [] } });
  async function openSettings(props = {}, answers = {}) {
    for (const [method, value] of Object.entries(answers)) answer(method, value);
    const changed = []; const page = await mount(SettingsSection, { onBackendChanged: result => changed.push(result), ...props });
    const dialog = () => page.container.querySelector('dialog.rssh-settings-dialog');
    return { ...page, changed, dialog,
      group: name => page.container.querySelector('section[aria-label="' + name + '"]'), button: label => [...(dialog()?.querySelectorAll('button') || page.container.querySelectorAll('button'))].find(button => button.textContent.trim() === label),
      labelled: label => [...page.container.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === label),
      menuItem: (scope, id) => scope.querySelector('[data-menu-item-id="' + id + '"]'),
      input: label => { const field = [...dialog().querySelectorAll('label.rssh-settings-field')].find(field => field.querySelector('span').textContent === label); return field?.querySelector('input, select'); },
      alerts: () => [...page.container.querySelectorAll('[role="alert"]')].map(node => node.textContent),
      title: () => dialog().querySelector('.rssh-native-modal-title').textContent };
  }
  test('a connection is sent only whole: a host, a user, a port from 1 to 65535 and a known way to authenticate, trimmed, with an id only when it has one', () => {
    const form = { name: '  box  ', host: ' h.example ', user: ' me ', port: '22', authMethod: 'key', keyPath: ' ~/.ssh/id ', remoteRoot: ' ', proxyJump: ' jump ' };
    assert.deepEqual(profilePayload(form), { name: 'box', host: 'h.example', user: 'me', port: 22, authMethod: 'key', keyPath: '~/.ssh/id', remoteRoot: '~', proxyJump: 'jump' }, 'a root left empty is the home directory');
    assert.deepEqual(profilePayload({ ...form, id: 'p1', port: 65535 }), { id: 'p1', name: 'box', host: 'h.example', user: 'me', port: 65535, authMethod: 'key', keyPath: '~/.ssh/id', remoteRoot: '~', proxyJump: 'jump' });
    assert.deepEqual(profilePayload({ ...form, name: '   ' }), { name: 'h.example', host: 'h.example', user: 'me', port: 22, authMethod: 'key', keyPath: '~/.ssh/id', remoteRoot: '~', proxyJump: 'jump' }, 'without a name the connection is named by its host');
    assert.deepEqual(profilePayload({ ...form, authMethod: 'kerberos' }), { name: 'box', host: 'h.example', user: 'me', port: 22, authMethod: 'kerberos', keyPath: '', remoteRoot: '~', proxyJump: 'jump' }, 'Kerberos uses no key file, so none is sent');
    assert.equal(profilePayload({ ...form, authMethod: 'password' }), null, 'a way to authenticate the plugin does not know is refused');
    for (const port of ['', 'abc', '0', '65536', '22.5', '-1']) assert.equal(profilePayload({ ...form, port }), null, 'port ' + JSON.stringify(port) + ' is no port');
    assert.equal(profilePayload({ ...form, host: ' ' }), null, 'a host is required'); assert.equal(profilePayload({ ...form, user: '' }), null, 'and a user');
  });
  test('the settings page shows what the Host has — connections, the Host\'s own settings and workspaces — and says so while it is loading, when a request fails, or when there is nothing', async () => {
    let finish = () => {};
    answer('listProfiles', () => new Promise(resolve => { finish = resolve; })); answer('listWorkspaces', { ok: true, workspaces: [] }); answer('getHostPreferences', prefs());
    const page = await openSettings();
    try {
      assert.equal(page.group('炼丹炉'), page.container.querySelector('section.rssh-settings'), 'the page is one section named for the plugin');
      assert.equal(page.group('连接配置').querySelectorAll('.rssh-settings-row').length, 0, 'nothing is shown as a connection before the Host has answered');
      assert.equal(page.group('连接配置').querySelector('[role="status"]').textContent, '加载中…', 'only that it is being loaded');
      assert.equal(page.labelled('刷新').disabled, true, 'and it cannot be asked again while that is so');
      assert.equal(page.group('连接配置').querySelector('.rssh-settings-empty'), null, 'nothing is said to be empty before it is known to be');
      finish({ ok: true, profiles: [] }); await act(async () => { await sleep(5); });
      assert.equal(page.group('连接配置').querySelector('.rssh-settings-empty').textContent, '还没有连接配置。新建 SSH 密钥或 Kerberos 连接后即可添加远端工作区。');
      assert.equal(page.group('远端工作区').querySelector('.rssh-settings-empty').textContent, '还没有远端工作区。通过「添加工作区」选择远端目录。');
      assert.equal(page.group('连接配置').querySelector('[role="status"]'), null);
      assert.equal(page.group('Host 运行设置').querySelector('h2').textContent, 'Host 运行设置');
      // Since 3.0.0-rc.151 the Host's two boolean settings are the app's switch rows (DeveloperToolsRow.tsx): a button with role=switch named by the
      // row's title, no box and no second word for 「开启」.
      const switches = [...page.group('Host 运行设置').querySelectorAll('button[role="switch"]')];
      assert.deepEqual(switches.map(button => [button.getAttribute('aria-checked'), button.getAttribute('aria-label')]), [['true', '运行时防止系统休眠'], ['false', '自动刷新 Kerberos 凭据']], 'the Host\u2019s settings are shown as they are');
      assert.equal(page.group('Host 运行设置').querySelector('input[type="checkbox"]'), null, 'no box'); assert.ok(switches.every(button => !/开启/.test(button.parentElement.textContent)), 'and no second word for on beside a switch');
      assert.deepEqual(asked('getHostPreferences'), [{}], 'the Host\'s settings are read once');
    } finally { await page.unmount(); }
    // A request that fails is said, and the way to try again is there.
    const failed = await openSettings({}, { ...answered([]), listProfiles: { ok: false, error: { code: 'denied', message: 'cannot read connections' } } });
    try {
      await act(async () => { await sleep(5); });
      assert.deepEqual(failed.alerts(), ['cannot read connections']); assert.equal(failed.labelled('刷新').disabled, false, 'with the way to try again');
      for (const method of ['listProfiles', 'listWorkspaces', 'getHostPreferences']) answer(method, answered([profile('p1')])[method]);
      await clickOn(failed.labelled('刷新')); await act(async () => { await sleep(5); });
      assert.deepEqual(failed.alerts(), []); assert.equal(failed.group('连接配置').querySelectorAll('.rssh-settings-row').length, 1, 'and trying again shows what the Host has');
    } finally { await failed.unmount(); }
    const thrown = await openSettings({}, { ...answered([]), listWorkspaces: () => { throw new Error('offline'); } });
    try { await act(async () => { await sleep(5); }); assert.deepEqual(thrown.alerts(), ['offline']); } finally { await thrown.unmount(); }
  });
  test('each connection shows how to reach it and how it authenticates, tests itself on request, and offers to edit or delete itself', async () => {
    let finish = () => {};
    answer('testConnection', () => new Promise(resolve => { finish = resolve; }));
    const page = await openSettings({}, answered([profile('p1'), profile('p2', { name: '', authMethod: 'kerberos', port: 2222 })], [{ id: 'w1', profileId: 'p2', remotePath: '/srv/app' }]));
    try {
      await act(async () => { await sleep(5); });
      const rows = [...page.group('连接配置').querySelectorAll('.rssh-settings-row')];
      assert.deepEqual(rows.map(row => row.querySelector('.rssh-settings-row-title').textContent), ['box p1', 'hp2.example'], 'a connection without a name is named by its host');
      assert.deepEqual(rows.map(row => row.querySelector('.rssh-settings-meta').textContent), ['me@hp1.example:22SSH 密钥', 'me@hp2.example:2222Kerberos']);
      const test = rows[0].querySelector('.rssh-settings-actions > button');
      assert.equal(test.getAttribute('aria-label'), '测试连接: box p1');
      await clickOn(test);
      assert.deepEqual(asked('testConnection'), [{ id: 'p1' }]);
      assert.equal(rows[0].querySelector('[role="status"]').textContent, '正在测试连接…', 'while the test runs it is said to be running'); assert.equal(test.disabled, true, 'and it cannot be started twice');
      assert.equal(rows[0].querySelector('button[aria-label^="更多操作"]').disabled, true, 'nor opened for editing while it runs');
      finish({ ok: true, warning: 'the host asked for a password' }); await act(async () => { await sleep(5); });
      assert.equal(rows[0].querySelector('[role="status"]').textContent, '连接成功\nthe host asked for a password', 'the result is shown, with anything the Host adds');
      assert.equal(test.disabled, false);
      await clickOn(test); finish({ ok: false, error: { code: 'unreachable', message: 'no route to host' } }); await act(async () => { await sleep(5); });
      assert.equal(rows[0].querySelector('[role="alert"]').textContent, 'no route to host', 'a failure is said as one'); assert.equal(rows[0].querySelector('[role="status"]'), null, 'and the earlier success is not left showing');
      // Deleting: the dialog names what will go, and refuses while a workspace still uses the connection.
      await clickOn(rows[1].querySelector('[data-menu-item-id="delete"]'));
      assert.equal(page.title(), '删除连接配置？'); assert.equal(page.dialog().querySelector('.rssh-settings-path').textContent, 'hp2.example');
      assert.equal(page.dialog().querySelector('.rssh-native-modal-description').textContent, '请先解除此连接下的工作区注册。删除连接不会删除本机或远端文件。');
      const destructive = page.dialog().querySelector('button.rssh-settings-destructive');
      assert.equal(destructive.disabled, true, 'a connection a workspace still uses cannot be deleted'); assert.equal(page.dialog().querySelector('[role="alert"]').textContent, '此连接仍有已注册工作区，请先在下方解除注册。');
      await clickOn(page.button('取消')); assert.equal(page.dialog(), null);
      await clickOn(rows[0].querySelector('[data-menu-item-id="edit"]'));
      assert.equal(page.title(), '编辑'); assert.ok(page.dialog().textContent.includes('主机、用户、端口和跳板机确定连接身份'), 'an existing connection says its target cannot be changed');
      assert.equal(page.input('主机 / SSH 别名').disabled, true); assert.equal(page.input('用户名').disabled, true); assert.equal(page.input('端口').disabled, true); assert.equal(page.input('跳板机 ProxyJump（可选）').disabled, true);
      assert.equal(page.input('名称').disabled, false, 'while its name and key may be changed'); assert.equal(page.input('名称').value, 'box p1');
      await clickOn(page.button('取消'));
    } finally { await page.unmount(); }
  });
  test('a new connection is checked before anything is sent, then saved with what was typed, and the page says it was saved and shows it', async () => {
    const page = await openSettings({}, answered([]));
    try {
      await act(async () => { await sleep(5); });
      await clickOn(page.button('新建连接'));
      assert.equal(page.title(), '新建连接'); assert.equal(page.dialog().querySelector('.rssh-settings-muted').textContent, '留空时使用 SSH config 或 ssh-agent；不读取或上传私钥内容。', 'the key hint is shown while a key is the way to authenticate');
      await clickOn(page.button('保存'));
      assert.deepEqual(asked('saveProfile'), []); assert.equal(page.alerts()[0], '请填写主机、用户名及有效端口（1–65535）。', 'an empty form is refused before anything is sent');
      await typeInto(page.input('名称'), 'my box'); await typeInto(page.input('主机 / SSH 别名'), 'box.example'); await typeInto(page.input('用户名'), 'alice'); await typeInto(page.input('端口'), '2200');
      await typeInto(page.input('私钥路径（可选）'), '~/.ssh/id_work'); await typeInto(page.input('默认远端目录'), '/work');
      await choose(page.input('认证方式'), 'kerberos');
      assert.equal(page.input('私钥路径（可选）'), undefined, 'with Kerberos no key file is asked for');
      await choose(page.input('认证方式'), 'key');
      let finish = () => {}; answer('saveProfile', () => new Promise(resolve => { finish = resolve; }));
      await submit(page.dialog().querySelector('form'));
      assert.deepEqual(asked('saveProfile'), [{ name: 'my box', host: 'box.example', user: 'alice', port: 2200, authMethod: 'key', keyPath: '~/.ssh/id_work', remoteRoot: '/work', proxyJump: '' }], 'what is sent is the form as a connection, with no id for a new one');
      assert.equal(page.button('保存').getAttribute('aria-busy'), 'true', 'while it is saved the control waits'); assert.equal(page.button('保存').disabled, true);
      // Left while the save is still being made: when the Host answers, nothing is reopened or reported for the dialog that is gone.
      await clickOn(page.button('取消')); assert.equal(page.dialog(), null, 'the dialog can still be left');
      finish({ ok: true, profile: profile('late') }); await act(async () => { await sleep(5); });
      assert.deepEqual(page.changed, [], 'a save that completes after its dialog was left is not reported'); assert.equal(page.group('连接配置').querySelector('.rssh-settings-status'), null);
      assert.equal(page.group('连接配置').querySelectorAll('.rssh-settings-row').length, 0, 'and does not reload the list');
      await clickOn(page.button('新建连接')); await typeInto(page.input('主机 / SSH 别名'), 'box.example'); await typeInto(page.input('用户名'), 'alice');
      answer('saveProfile', { ok: true }); await submit(page.dialog().querySelector('form')); await act(async () => { await sleep(5); });
      assert.equal(page.dialog(), null, 'saved, the dialog closes'); assert.equal(page.group('连接配置').querySelector('.rssh-settings-status').textContent, '配置已保存');
      assert.deepEqual(page.changed, [{ ok: true }], 'the page is told the backend changed');
      assert.equal(asked('listProfiles').length, 2, 'and the list is read again');
      answer('saveProfile', { ok: false, error: { code: 'bad', message: 'the Host refused it' } });
      await clickOn(page.button('新建连接')); await typeInto(page.input('主机 / SSH 别名'), 'x'); await typeInto(page.input('用户名'), 'y');
      await clickOn(page.button('保存')); await act(async () => { await sleep(5); });
      assert.equal(page.alerts().at(-1), 'the Host refused it', 'a refusal is said in the dialog, which stays'); assert.equal(page.button('保存').disabled, false, 'and it can be tried again');
      await clickOn(page.dialog().querySelector('button.rssh-native-modal-close')); assert.equal(page.dialog(), null, 'the dialog\'s own close control closes it');
    } finally { await page.unmount(); }
  });
  test('a connection can be imported from the SSH config: its hosts are listed, and choosing one fills a new connection with what the config says of it', async () => {
    const page = await openSettings({}, { ...answered([]), listSshConfigHosts: { ok: true, warnings: ['one host had no hostname'], hosts: [
      { name: 'dev', user: 'dev', port: 2200, identityFile: '~/.ssh/dev', proxyJump: 'bastion' }, { name: 'kdc', user: 'root', gssapi: true }] } });
    try {
      await act(async () => { await sleep(5); });
      await clickOn(page.button('从 SSH config 导入'));
      assert.equal(page.title(), '导入 SSH config'); assert.equal(page.dialog().querySelector('.rssh-settings-warning').textContent, 'one host had no hostname', 'what the Host warns of is shown');
      await clickOn(page.button('kdc'));
      assert.equal(page.title(), '新建连接', 'the import hands over to a new connection');
      assert.equal(page.input('名称').value, 'kdc'); assert.equal(page.input('主机 / SSH 别名').value, 'kdc'); assert.equal(page.input('用户名').value, 'root'); assert.equal(page.input('端口').value, '22');
      assert.equal(page.input('认证方式').value, 'kerberos', 'a host using GSSAPI is a Kerberos connection'); assert.equal(page.input('端口').disabled, false);
      await clickOn(page.button('取消'));
      await clickOn(page.button('从 SSH config 导入')); await clickOn(page.button('dev'));
      assert.equal(page.input('认证方式').value, 'key'); assert.equal(page.input('私钥路径（可选）').value, '~/.ssh/dev'); assert.equal(page.input('跳板机 ProxyJump（可选）').value, 'bastion');
      await clickOn(page.button('取消'));
    } finally { await page.unmount(); }
    const none = await openSettings({}, { ...answered([]), listSshConfigHosts: { ok: true, hosts: [], warnings: [] } });
    try { await act(async () => { await sleep(5); }); await clickOn(none.button('从 SSH config 导入')); await act(async () => { await sleep(5); }); assert.equal(none.dialog().querySelector('p.rssh-settings-muted').textContent, 'SSH config 中没有可导入的具体主机。'); } finally { await none.unmount(); }
    const failed = await openSettings({}, { ...answered([]), listSshConfigHosts: { ok: false, error: { code: 'none', message: 'no config' } } });
    try {
      await act(async () => { await sleep(5); }); await clickOn(failed.button('从 SSH config 导入')); await act(async () => { await sleep(5); });
      assert.deepEqual(failed.alerts(), ['no config'], 'a failure to read the config is said'); assert.ok(failed.button('刷新'), 'with the way to try again');
      answer('listSshConfigHosts', { ok: true, hosts: [{ name: 'a', user: 'u' }], warnings: [] });
      await clickOn(failed.button('刷新')); await act(async () => { await sleep(5); });
      assert.deepEqual(failed.alerts(), []); assert.ok(failed.button('a'), 'and trying again lists the hosts');
    } finally { await failed.unmount(); }
  });
  test('a workspace is unregistered on request, an owned worktree only after it is confirmed, and deleting a connection that nothing uses asks first', async () => {
    const workspaces = [{ id: 'w1', profileId: 'p1', remotePath: '/srv/plain' }, { id: 'w2', profileId: 'p1', remotePath: '/srv/wt', worktree: { owned: true, branch: 'feat' } }];
    answer('deleteWorkspace', { ok: true }); answer('removeRemoteWorktree', { ok: true }); answer('deleteProfile', { ok: true });
    // Once the Host has forgotten them, it no longer lists them.
    // Once the Host has forgotten a workspace it no longer lists it; the other stays until it is forgotten too.
    const page = await openSettings({}, { ...answered([profile('p1')], workspaces), listWorkspaces: () => ({ ok: true, workspaces: asked('removeRemoteWorktree').length ? [] : asked('deleteWorkspace').length ? workspaces.slice(1) : workspaces }) });
    try {
      await act(async () => { await sleep(5); });
      const rows = [...page.group('远端工作区').querySelectorAll('.rssh-settings-row')];
      assert.deepEqual(rows.map(row => row.querySelector('.rssh-settings-row-title').textContent), ['/srv/plain', '/srv/wt']);
      assert.deepEqual(rows.map(row => row.querySelector('.rssh-settings-meta').textContent), ['box p1', 'box p1'], 'each says which connection it uses');
      assert.equal(rows[0].querySelector('.rssh-settings-muted + .rssh-settings-muted'), null, 'a plain directory says nothing of a worktree');
      assert.match(rows[1].textContent, /Owned worktree · feat/, 'an owned worktree says so, with its branch');
      assert.equal(rows[0].querySelector('[data-menu-item-id="worktree"]'), null, 'and only that one offers to remove a worktree');
      await clickOn(rows[0].querySelector('[data-menu-item-id="unregister"]'));
      assert.equal(page.title(), '解除工作区注册？'); assert.equal(page.dialog().querySelector('.rssh-settings-path').textContent, '/srv/plain');
      await clickOn(page.button('解除注册'));
      assert.deepEqual(asked('deleteWorkspace'), [{ id: 'w1' }], 'unregistering asks the Host to forget the workspace, and nothing more');
      await act(async () => { await sleep(5); });
      assert.equal(page.dialog(), null); assert.equal(page.group('远端工作区').querySelector('.rssh-settings-status'), null);
      await clickOn(rows[1].querySelector('[data-menu-item-id="worktree"]'));
      assert.equal(page.title(), '移除远端 worktree？');
      const remove = page.button('移除 owned worktree');
      assert.equal(remove.disabled, true, 'a worktree is not removed before it is confirmed');
      await clickOn(page.dialog().querySelector('.rssh-native-checkbox input'));
      assert.equal(remove.disabled, false); await clickOn(remove);
      assert.deepEqual(asked('removeRemoteWorktree'), [{ workspaceId: 'w2', confirm: true }], 'removal names the workspace and carries the confirmation');
      await act(async () => { await sleep(5); });
      await clickOn(page.group('连接配置').querySelector('[data-menu-item-id="delete"]'));
      assert.equal(page.title(), '删除连接配置？'); assert.equal(page.dialog().querySelector('.rssh-settings-destructive').disabled, false, 'a connection nothing uses can be deleted');
      await clickOn(page.button('删除连接'));
      assert.deepEqual(asked('deleteProfile'), [{ id: 'p1' }]); await act(async () => { await sleep(5); });
      assert.equal(page.dialog(), null); assert.equal(page.group('连接配置').querySelectorAll('.rssh-settings-row').length, 1, 'and the list is read again');
    } finally { await page.unmount(); }
  });
  test('the Host\'s own settings are changed one at a time, put back if the Host refuses, and the Kerberos credential is described as the Host reports it', async () => {
    let finish = () => {};
    answer('saveHostPreferences', args => new Promise(resolve => { finish = resolve; }));
    const kerberos = { enabled: true, managed: true, supported: true, credential: 'valid', expiresAt: '2031-01-02T03:04:05Z', lastRefreshedAt: '2031-01-01T00:00:00Z' };
    const page = await openSettings({}, answered([], [], prefs({ kerberosAutoRefresh: true, kerberos })));
    try {
      await act(async () => { await sleep(5); });
      const boxes = [...page.group('Host 运行设置').querySelectorAll('button[role="switch"]')];
      const status = () => [...page.group('Host 运行设置').querySelectorAll('.rssh-settings-info > div')].map(node => node.textContent).filter(value => /凭据|刷新|认证/.test(value));
      assert.ok(status().some(value => value.startsWith('凭据有效至')), 'a valid credential says until when it is valid');
      assert.ok(status().some(value => value.startsWith('最近自动刷新：')), 'and when it was last refreshed');
      await clickOn(boxes[0]);
      assert.deepEqual(asked('saveHostPreferences'), [{ preventHostSleep: false }], 'only the setting changed is sent');
      assert.equal((boxes[0].getAttribute('aria-checked')==='true'), false, 'the page shows the change at once'); assert.equal(boxes[0].disabled, true, 'and waits for the Host');
      await clickOn(boxes[0]); assert.equal(asked('saveHostPreferences').length, 1, 'not sending it twice while the first is still being saved');
      finish({ ok: true, preventHostSleep: false }); await act(async () => { await sleep(5); });
      assert.equal((boxes[0].getAttribute('aria-checked')==='true'), false); assert.equal(boxes[0].disabled, false);
      answer('saveHostPreferences', { ok: false, error: { code: 'asleep', message: 'the Host cannot stay awake' } });
      await clickOn(boxes[0]); await act(async () => { await sleep(5); });
      assert.equal((boxes[0].getAttribute('aria-checked')==='true'), false, 'a change the Host refuses is put back'); assert.equal(page.group('Host 运行设置').querySelector('[role="alert"]').textContent, 'the Host cannot stay awake');
      answer('saveHostPreferences', { ok: false, error: { message: '' } });
      await clickOn(boxes[1]); await act(async () => { await sleep(5); });
      assert.equal((boxes[1].getAttribute('aria-checked')==='true'), true, 'and a refusal that says nothing is put back too');
      assert.equal(page.group('Host 运行设置').querySelectorAll('.rssh-settings-row')[1].querySelector('[role="alert"]').textContent, '无法保存 Kerberos 设置，请重试。', 'in the plugin\'s own words, since the Host said nothing more');
    } finally { await page.unmount(); }
    // What is said of the credential, for each state the Host reports.
    const states = [
      [{ enabled: true, managed: false }, '添加 Kerberos 连接后启用本机凭据维护。'], [{ enabled: true, managed: true, supported: false }, '当前 Host 平台不支持；仅支持 macOS 系统 Heimdal。'],
      [{ enabled: true, managed: true, supported: true, phase: 'inspecting' }, '正在检查本机 Kerberos 凭据…'], [{ enabled: true, managed: true, supported: true, phase: 'renewing' }, '正在续期 Kerberos 票据…'],
      [{ enabled: true, managed: true, supported: true, phase: 'reacquiring' }, '正在使用系统安全凭据重建票据…'],
      [{ enabled: true, managed: true, supported: true, credential: 'valid', expiresAt: '2031-01-02T03:04:05Z', lastError: { code: 'kerberos_authentication_required' } }, '当前票据仍有效至'],
      [{ enabled: true, managed: true, supported: true, credential: 'invalid', lastError: { code: 'kerberos_authentication_required' } }, '需要重新认证。'],
      [{ enabled: true, managed: true, supported: true, credential: 'valid', expiresAt: '2031-01-02T03:04:05Z', lastError: { code: 'other' } }, '自动刷新失败；当前票据仍有效至'],
      [{ enabled: true, managed: true, supported: true, credential: 'invalid', lastError: { code: 'other' } }, '自动刷新失败；SSH 仍将使用现有认证流程。'],
      [{ enabled: false, credential: 'valid' }, null]];
    for (const [kerberos, expected] of states) {
      const view = await openSettings({}, answered([], [], prefs({ kerberosAutoRefresh: true, kerberos })));
      try {
        await act(async () => { await sleep(5); });
        const said = [...view.group('Host 运行设置').querySelectorAll('.rssh-settings-info [role="status"]')].map(node => node.textContent);
        if (expected === null) assert.deepEqual(said.filter(Boolean), [], 'a credential that is not enabled says nothing: ' + JSON.stringify(kerberos));
        else assert.ok(said.some(value => value.startsWith(expected)), JSON.stringify(kerberos) + ' → ' + JSON.stringify(said));
      } finally { await view.unmount(); }
    }
  });
  test('a change of the Host\'s settings comes back with what the Host then reports of Kerberos, and an answer to an earlier reading of the page is ignored', async () => {
    const kerberos = { enabled: true, managed: true, supported: true, credential: 'valid', expiresAt: '2031-01-02T03:04:05Z' };
    answer('saveHostPreferences', { ok: true, kerberosAutoRefresh: true, kerberos });
    const page = await openSettings({}, answered([], [], prefs()));
    try {
      await act(async () => { await sleep(5); });
      await clickOn(page.group('Host 运行设置').querySelectorAll('button[role="switch"]')[1]); await act(async () => { await sleep(5); });
      assert.deepEqual(asked('saveHostPreferences'), [{ kerberosAutoRefresh: true }]);
      assert.ok([...page.group('Host 运行设置').querySelectorAll('[role="status"]')].some(node => node.textContent.startsWith('凭据有效至')), 'the credential as the Host reports it after the change is shown');
    } finally { await page.unmount(); }
    // Two readings in flight — a refresh, then the reload after a save: the older answer, arriving later, changes nothing.
    const pending = []; answer('listProfiles', { ok: true, profiles: [] }); answer('listWorkspaces', { ok: true, workspaces: [] }); answer('getHostPreferences', prefs());
    const race = await openSettings();
    try {
      await act(async () => { await sleep(5); });
      answer('listProfiles', () => new Promise(resolve => pending.push(resolve)));
      await clickOn(race.labelled('刷新')); await act(async () => { await sleep(5); });
      assert.equal(pending.length, 1, 'a refresh reads the connections again');
      answer('saveProfile', { ok: true }); answer('listProfiles', { ok: true, profiles: [profile('new')] });
      await clickOn(race.button('新建连接')); await typeInto(race.input('主机 / SSH 别名'), 'x'); await typeInto(race.input('用户名'), 'y'); await clickOn(race.button('保存')); await act(async () => { await sleep(5); });
      assert.equal(race.group('连接配置').querySelectorAll('.rssh-settings-row').length, 1, 'the reading after the save shows the connections');
      pending[0]({ ok: false, error: { message: 'too late' } }); await act(async () => { await sleep(5); });
      assert.deepEqual(race.alerts(), [], 'an answer to the earlier refresh changes nothing'); assert.equal(race.group('连接配置').querySelectorAll('.rssh-settings-row').length, 1);
      assert.equal([...race.group('连接配置').querySelectorAll('[role="status"]')].some(node => node.textContent.includes('加载中')), false, 'and the page is not left saying it loads');
    } finally { await race.unmount(); }
  });
  test('the remote subagent settings save each switch, permission, workspace and number; bypass asks for confirmation and failures roll back', async () => {
    const remote = { claude: { enabled: true, permission: 'plan' }, codex: { enabled: true, permission: 'bypass' }, pi: { enabled: true }, defaultWorkspaceId: 'w1', maxDurationMinutes: 0, maxResultKiB: 0, maxConcurrent: 0, startTimeoutSeconds: 90 };
    const workspaces = [{ id: 'w1', profileId: 'p1', title: 'Repo', remotePath: '/srv/repo', mirrorPath: '/m' }];
    answer('saveRemoteSubagents', args => { const { confirmBypass, ...values } = args; return { ok: true, remoteSubagents: values }; });
    const page = await openSettings({}, answered([profile('p1')], workspaces, prefs({ remoteSubagents: remote })));
    const blur = input => use(input, new window.FocusEvent('focusout', { bubbles: true }));
    try {
      await act(async () => { await sleep(5); });
      const group = () => page.group('远端子代理');
      assert.equal(group().querySelector('h2').textContent, '远端子代理');
      assert.match(group().querySelector('.rssh-settings-description').textContent, /看不到本地对话/);
      const workspaceSelect = group().querySelector('.rssh-settings-remote-workspace select');
      assert.equal(workspaceSelect.value, 'w1');
      assert.deepEqual([...workspaceSelect.options].map(option => option.textContent), ['未选择', 'Repo · /srv/repo']);
      await choose(workspaceSelect, '');
      assert.equal(asked('saveRemoteSubagents').at(-1).defaultWorkspaceId, '');
      const switches = () => [...group().querySelectorAll('button[role="switch"]')];
      assert.deepEqual(switches().map(button => [button.getAttribute('aria-label'), button.getAttribute('aria-checked')]), [['Claude Code', 'true'], ['Codex', 'true'], ['Pi', 'true']]);
      await clickOn(switches()[0]);
      assert.equal(asked('saveRemoteSubagents').at(-1).claude.enabled, false);
      assert.equal(switches()[0].getAttribute('aria-checked'), 'false');
      const claudePermission = () => group().querySelector('select[aria-label="Claude Code 权限"]');
      await choose(claudePermission(), 'acceptEdits');
      assert.equal(asked('saveRemoteSubagents').at(-1).claude.permission, 'acceptEdits');
      const before = asked('saveRemoteSubagents').length;
      await choose(claudePermission(), 'bypass');
      assert.equal(asked('saveRemoteSubagents').length, before, 'choosing bypass sends nothing until confirmed');
      assert.equal(page.title(), '确认启用「完全权限（bypass）」？');
      assert.match(page.dialog().textContent, /自动允许/);
      await clickOn(page.button('取消')); assert.equal(page.dialog(), null); assert.equal(claudePermission().value, 'acceptEdits');
      await choose(claudePermission(), 'bypass');
      assert.equal(page.button('确认启用').disabled, true);
      await clickOn(page.dialog().querySelector('.rssh-native-checkbox input'));
      assert.equal(page.button('确认启用').disabled, false);
      await clickOn(page.button('确认启用')); await act(async () => { await sleep(5); });
      assert.equal(page.dialog(), null);
      assert.equal(asked('saveRemoteSubagents').at(-1).confirmBypass, true);
      assert.equal(asked('saveRemoteSubagents').at(-1).claude.permission, 'bypass');
      assert.equal(claudePermission().value, 'bypass');
      assert.equal(group().querySelector('select[aria-label="Pi 权限"]'), null);
      assert.match(group().textContent, /Pi 的工具权限由 Pi 自身策略决定/);
      const number = () => group().querySelector('input[aria-label="最长等待（分钟，0 = 不限）"]');
      await typeInto(number(), '5'); await blur(number()); await act(async () => { await sleep(5); });
      assert.equal(asked('saveRemoteSubagents').at(-1).maxDurationMinutes, 5);
      assert.equal(number().value, '5');
      const count = asked('saveRemoteSubagents').length;
      await typeInto(number(), '6'); await typeInto(number(), '5'); await keyOn(number(), 'Enter');
      assert.equal(asked('saveRemoteSubagents').length, count, 'an unchanged number sends nothing');
      await typeInto(number(), '-1'); await keyOn(number(), 'Enter');
      assert.equal(asked('saveRemoteSubagents').length, count);
      assert.equal(group().querySelector('[role="alert"]').textContent, '请输入范围内的整数：前三项与并发不小于 0，启动超时至少 1 秒。');
      assert.equal(number().value, '5');
      const timeout = () => group().querySelector('input[aria-label="启动超时（秒）"]');
      await typeInto(timeout(), '0'); await keyOn(timeout(), 'Enter');
      assert.equal(group().querySelector('[role="alert"]').textContent, '请输入范围内的整数：前三项与并发不小于 0，启动超时至少 1 秒。');
      answer('saveRemoteSubagents', { ok: false, error: { code: 'refused', message: 'the Host refused it' } });
      await clickOn(switches()[1]); await act(async () => { await sleep(5); });
      assert.equal(switches()[1].getAttribute('aria-checked'), 'true', 'a refused change is put back');
      assert.equal(group().querySelector('[role="alert"]').textContent, 'the Host refused it');
      answer('saveRemoteSubagents', { ok: false, error: { message: '' } });
      await clickOn(switches()[1]); await act(async () => { await sleep(5); });
      assert.equal(group().querySelector('[role="alert"]').textContent, '无法保存远端子代理设置，请重试。');
    } finally { await page.unmount(); }
  });
  test('the remote subagent group opens on the documented defaults and names a default workspace that is gone', async () => {
    const page = await openSettings({}, answered([profile('p1')]));
    try {
      await act(async () => { await sleep(5); });
      const group = () => page.group('远端子代理');
      assert.deepEqual([...group().querySelectorAll('button[role="switch"]')].map(button => button.getAttribute('aria-checked')), ['true', 'true', 'true']);
      assert.equal(group().querySelector('select[aria-label="Claude Code 权限"]').value, 'bypass');
      assert.equal(group().querySelector('input[aria-label="启动超时（秒）"]').value, '90');
    } finally { await page.unmount(); }
    const remote = { claude: { enabled: true, permission: 'bypass' }, codex: { enabled: true, permission: 'bypass' }, pi: { enabled: true }, defaultWorkspaceId: 'gone', maxDurationMinutes: 0, maxResultKiB: 0, maxConcurrent: 0, startTimeoutSeconds: 90 };
    const stale = await openSettings({}, answered([profile('p1')], [], prefs({ remoteSubagents: remote })));
    try {
      await act(async () => { await sleep(5); });
      const select = stale.group('远端子代理').querySelector('.rssh-settings-remote-workspace select');
      assert.equal(select.value, 'gone');
      assert.deepEqual([...select.options].map(option => option.textContent), ['未选择', '（已移除的工作区）']);
    } finally { await stale.unmount(); }
  });
  test('remote Runtime settings choose the default host and save both switches, rolling back a refusal', async () => {
    const hostRuntime = { defaultProfileId: 'p2', autoContinue: false, keepAwake: true };
    answer('saveHostPreferences', args => ({ ok: true, preventHostSleep: true, kerberosAutoRefresh: false, kerberos: null, hostRuntime: args.hostRuntime }));
    const page = await openSettings({}, answered([profile('p1'), profile('p2')], [], prefs({ hostRuntime })));
    try {
      await act(async () => { await sleep(5); });
      const group = () => page.group('远端 Runtime');
      const select = group().querySelector('select');
      assert.equal(select.value, 'p2', 'the saved default Runtime host is chosen');
      assert.deepEqual([...select.options].map(option => option.textContent), ['自动（第一个连接配置）', 'box p1', 'box p2']);
      const switches = () => [...group().querySelectorAll('button[role="switch"]')];
      assert.deepEqual(switches().map(button => button.getAttribute('aria-label')), ['锁屏时保持 Host 运行', 'Host 恢复后自动继续']);
      assert.deepEqual(switches().map(button => button.getAttribute('aria-checked')), ['true', 'false']);
      await clickOn(switches()[1]); await act(async () => { await sleep(5); });
      assert.deepEqual(asked('saveHostPreferences').at(-1), { hostRuntime: { defaultProfileId: 'p2', autoContinue: true, keepAwake: true } });
      assert.equal(switches()[1].getAttribute('aria-checked'), 'true');
      await clickOn(switches()[0]); await act(async () => { await sleep(5); });
      assert.deepEqual(asked('saveHostPreferences').at(-1), { hostRuntime: { defaultProfileId: 'p2', autoContinue: true, keepAwake: false } });
      assert.equal(switches()[0].getAttribute('aria-checked'), 'false');
      await choose(select, 'p1'); await act(async () => { await sleep(5); });
      assert.deepEqual(asked('saveHostPreferences').at(-1), { hostRuntime: { defaultProfileId: 'p1', autoContinue: true, keepAwake: false } });
      answer('saveHostPreferences', { ok: false, error: { code: 'refused', message: 'the Host refused it' } });
      await clickOn(switches()[1]); await act(async () => { await sleep(5); });
      assert.equal(switches()[1].getAttribute('aria-checked'), 'true', 'a refused change is put back');
      assert.equal(group().querySelector('[role="alert"]').textContent, 'the Host refused it');
    } finally { await page.unmount(); }
    const stale = await openSettings({}, answered([profile('p1')], [], prefs({ hostRuntime: { defaultProfileId: 'gone', autoContinue: true, keepAwake: false } })));
    try {
      await act(async () => { await sleep(5); });
      const select = stale.group('远端 Runtime').querySelector('select');
      assert.equal(select.value, 'gone');
      assert.deepEqual([...select.options].map(option => option.textContent), ['自动（第一个连接配置）', 'box p1', '已删除的连接配置']);
    } finally { await stale.unmount(); }
  });
  // ---- transcript-scroll.js: the one scrollport of a conversation ----
  const { useTranscriptScroll } = await import('../src/client/transcript-scroll.js');
  const settle = () => act(async () => { await sleep(5); });
  // A conversation's scrollport as a page holds it: the hook's viewport and content elements, with its handlers.
  function Scroller({ identity, items, ready = true, history, onHook }) {
    const hook = useTranscriptScroll(identity, items, ready, history);
    onHook(hook);
    return React.createElement('div', { ref: hook.viewportRef, tabIndex: 0, className: 'viewport', onScroll: hook.onScroll, onWheel: hook.onWheel, onKeyDown: hook.onKeyDown, onPointerDown: hook.onPointerDown,
      onTouchStart: hook.onTouchStart, onTouchMove: hook.onTouchMove, onTouchEnd: hook.onTouchEnd },
      React.createElement('div', { ref: hook.contentRef, className: 'content' }, items.map((item, index) => React.createElement('div', { key: index, 'data-transcript-anchor': 'k' + index, className: 'row' }, item))));
  }
  async function openScroller(history) {
    let hook; const page = await mount(Scroller, { identity: 'conv-1', items: ['one', 'two'], history, onHook: value => { hook = value; } });
    const viewport = page.container.querySelector('.viewport'), content = page.container.querySelector('.content');
    const set = (count) => page.rerender(Scroller, { identity: 'conv-1', items: Array.from({ length: count }, (_, index) => 'row ' + index), history, onHook: value => { hook = value; } });
    return { ...page, get hook() { return hook; }, setHook: value => { hook = value; }, viewport, content, set };
  }
  test('a conversation follows its newest content while the reader is at the end, and stops following when the reader scrolls up', async () => {
    const page = await openScroller();
    try {
      sizes(page.viewport, { scrollHeight: 1000, clientHeight: 200 });
      await flushFrames();
      assert.equal(page.viewport.scrollTop, 800, 'drawn at the end: the newest content is in view'); assert.equal(page.hook.following, true); assert.equal(page.hook.showLatest, false);
      await page.set(30); sizes(page.viewport, { scrollHeight: 1300 }); await flushFrames();
      assert.equal(page.viewport.scrollTop, 1100, 'new content keeps the end in view');
      // The reader scrolls up: the position is the reader\'s, and a way back to the end is offered.
      sizes(page.viewport, { scrollTop: 300 }); await scroll(page.viewport);
      assert.equal(page.hook.following, false); assert.equal(page.hook.showLatest, true, 'the way back to the newest content is offered');
      await page.set(40); sizes(page.viewport, { scrollHeight: 1600 }); await flushFrames();
      assert.equal(page.viewport.scrollTop, 300, 'new content no longer moves the reader');
      await clickOn(page.viewport.parentElement ? page.viewport : page.viewport); // the page itself is where the reader is
      sizes(page.viewport, { scrollTop: 1400 }); await scroll(page.viewport);
      assert.equal(page.hook.following, false, 'a scroll that reaches the end by itself does not start following: only a gesture downward does');
      await wheel(page.viewport, 100); await flushFrames();
      assert.equal(page.hook.following, true, 'a wheel downward at the end does'); assert.equal(page.viewport.scrollTop, 1400);
      await page.set(50); sizes(page.viewport, { scrollHeight: 1900 }); await flushFrames();
      assert.equal(page.viewport.scrollTop, 1700, 'and following resumes');
      // The button that asks for the newest content.
      sizes(page.viewport, { scrollTop: 100 }); await scroll(page.viewport);
      await act(async () => { page.hook.latest(); }); await flushFrames();
      assert.equal(page.viewport.scrollTop, 1700, 'asking for the newest content scrolls to it'); assert.equal(page.hook.following, true);
      await wheel(page.viewport, -100); await flushFrames();
      assert.equal(page.hook.following, false, 'a wheel upward stops following');
      await keyOn(page.viewport, 'ArrowDown'); await flushFrames();
      assert.equal(page.hook.following, true, 'a key down at the end starts it again');
      await keyOn(page.viewport, 'ArrowUp'); await flushFrames();
      assert.equal(page.hook.following, false);
      for (const event of [() => wheel(page.viewport, 0), () => wheel(page.viewport, 100, { ctrlKey: true }), () => keyOn(page.viewport, 'ArrowUp', { altKey: true }), () => keyOn(page.viewport, 'Shift')]) { await event(); await flushFrames(); }
      assert.equal(page.hook.following, false, 'a wheel that is a zoom, no movement, a key with Alt or a modifier key alone change nothing');
    } finally { await page.unmount(); }
  });
  test('history is loaded when the reader gestures upward near the top, and the reader is kept on what they were reading as earlier content is added', async () => {
    // The conversation's cursor into its earlier content: each page read moves it back, as the real one does.
    const loaded = []; let cursor = 40;
    const pageAt = () => ({ ready: true, identity: 'conv-1', hasEarlier: cursor > 0, beforeSeq: cursor });
    const history = { getPage: pageAt, load: async (page, beforeApply) => { loaded.push(page); cursor -= 5; beforeApply(); } };
    const page = await openScroller(history);
    try {
      sizes(page.viewport, { scrollHeight: 1000, clientHeight: 200, scrollTop: 50 }); await scroll(page.viewport);
      assert.deepEqual(loaded, [], 'nothing is loaded without the reader asking');
      await wheel(page.viewport, -100); await settle();
      assert.equal(loaded.length, 1, 'a wheel upward near the top loads earlier content');
      sizes(page.viewport, { scrollHeight: 1300 }); await flushFrames(); await settle();
      assert.equal(page.viewport.scrollTop, 350, 'the content read before stays under the reader: three hundred pixels were added above it');
      assert.equal(page.hook.history.loading, false, 'a page that comes at once is not announced as loading');
      await wheel(page.viewport, -100); await settle(); await flushFrames();
      assert.equal(loaded.length, 2, 'a further gesture loads a further page');
      // A page that takes long is announced, and one that fails is said with a way to try again.
      let finish = () => {}; const slow = { ...history, load: (p, beforeApply) => new Promise(resolve => { finish = () => { cursor -= 5; beforeApply(); resolve(); }; }) };
      await page.rerender(Scroller, { identity: 'conv-1', items: ['one', 'two'], history: slow, onHook: page.setHook });
      sizes(page.viewport, { scrollHeight: 1000, clientHeight: 200, scrollTop: 20 }); await scroll(page.viewport);
      await wheel(page.viewport, -100); await act(async () => { await sleep(220); });
      assert.equal(page.hook.history.loading, true, 'a page that is slow to come is said to be loading');
      finish(); await settle(); await flushFrames(); await settle(); await flushFrames(); await settle();
      assert.equal(page.hook.history.loading, false, 'and once it has come, that is no longer said');
    } finally { await page.unmount(); }
    let attempts = 0;
    const failing = { getPage: () => ({ ready: true, identity: 'conv-1', hasEarlier: true, beforeSeq: 10 }), load: async () => { attempts++; throw Object.assign(new Error('the Host could not read it'), { code: 'history_failed' }); } };
    const failed = await openScroller(failing);
    try {
      sizes(failed.viewport, { scrollHeight: 1000, clientHeight: 200, scrollTop: 10 }); await scroll(failed.viewport);
      await keyOn(failed.viewport, 'PageUp'); await settle(); await flushFrames(); await settle();
      assert.equal(failed.hook.history.error.code, 'history_failed', 'a page that cannot be read is said');
      await wheel(failed.viewport, -100); await settle();
      assert.equal(attempts, 1, 'and is not asked for again without the reader trying again');
      await act(async () => { failed.hook.loadEarlier(); }); await settle(); await flushFrames(); await settle();
      assert.equal(attempts, 2, 'trying again asks once more'); assert.ok(failed.hook.history.error, 'and the failure is said again when it fails again');
      assert.equal(typeof failed.viewport.focus, 'function', 'the way to try again is reached from the conversation itself');
    } finally { await failed.unmount(); }
    // Without earlier content, or before the conversation is ready, nothing is asked.
    const none = await openScroller({ getPage: () => ({ ready: true, identity: 'conv-1', hasEarlier: false }), load: () => { throw new Error('must not load'); } });
    try { sizes(none.viewport, { scrollTop: 0 }); await scroll(none.viewport); await wheel(none.viewport, -100); await settle(); } finally { await none.unmount(); }
    const notReady = await mount(Scroller, { identity: 'conv-1', items: [], ready: false, history: { getPage: () => ({ ready: true, identity: 'conv-1', hasEarlier: true }), load: () => { throw new Error('must not load'); } }, onHook: () => {} });
    try { await wheel(notReady.container.querySelector('.viewport'), -100); await settle(); } finally { await notReady.unmount(); }
  });
  test('a press on a control in the conversation, a touch and a scrollbar drag are each read as the reader\'s; leaving and returning to the conversation starts again at its end', async () => {
    const page = await openScroller();
    try {
      sizes(page.viewport, { scrollHeight: 1000, clientHeight: 200, scrollTop: 800 });
      await page.set(20); sizes(page.viewport, { scrollHeight: 1200 }); await flushFrames();
      assert.equal(page.viewport.scrollTop, 1000);
      // A pointer on the scrollbar, dragged down.
      const down = new window.Event('pointerdown', { bubbles: true }); Object.defineProperty(down, 'clientY', { value: 600 }); Object.defineProperty(down, 'button', { value: 0 });
      await use(page.viewport, down);
      await use(document, new window.Event('pointermove', { bubbles: true })); await use(document, new window.Event('pointerup', { bubbles: true }));
      await act(async () => { page.hook.loadEarlier(); }); await flushFrames();
      assert.equal(page.hook.following, false, 'asking for history again stops following');
      await act(async () => { page.hook.latest(); }); await flushFrames(); assert.equal(page.hook.following, true);
      // Touches: a finger moving down the screen reads upward; one moving up reads downward at the end.
      sizes(page.viewport, { scrollTop: 900 }); await scroll(page.viewport);
      await touch(page.viewport, 'touchstart', [{ clientX: 1, clientY: 100 }]); await touch(page.viewport, 'touchmove', [{ clientX: 1, clientY: 200 }]); await touch(page.viewport, 'touchend', []);
      assert.equal(page.hook.following, false, 'a finger moving down scrolls up, and stops following');
      sizes(page.viewport, { scrollTop: 1000 }); await scroll(page.viewport);
      await touch(page.viewport, 'touchstart', [{ clientX: 1, clientY: 300 }]); await touch(page.viewport, 'touchmove', [{ clientX: 1, clientY: 200 }]); await touch(page.viewport, 'touchend', [{ clientX: 1, clientY: 200 }]);
      assert.equal(page.hook.following, true, 'a finger moving up at the end follows again');
      // Another conversation: everything starts again at its end.
      let hook; await page.rerender(Scroller, { identity: 'conv-2', items: ['fresh'], onHook: value => { hook = value; } });
      sizes(page.viewport, { scrollHeight: 500 }); await flushFrames();
      assert.equal(hook.following, true); assert.equal(page.viewport.scrollTop, 300, 'a new conversation opens at its end'); assert.equal(hook.history.loading, false);
    } finally { await page.unmount(); }
  });
}
