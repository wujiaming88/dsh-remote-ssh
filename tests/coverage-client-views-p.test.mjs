import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('coverage-client-views-p.test.mjs');

import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// Two views of a conversation's remote workspace — the search in it (src/client/files-search.js) and what Git says has
// changed (src/client/files-git.js) — used as a person uses them: text typed, keys pressed, results clicked, and a result
// opened in the file view beside them at the line it named. Drawn into a real DOM, with every request carried by the
// client's own `api()` to a stand-in for the Host's API that answers from a table each test writes. The search waits a
// short pause after typing before it asks, as it does for a person: the test waits that pause too, with the real clock.
// What is not real here is what surrounds the page in the app — the window and its styles, DSH's locale — and the Host
// itself. This DOM lays nothing out: the call the file view makes to bring a line into view is recorded in its place.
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
  test('the search in a remote workspace and its Git changes are used as a person uses them, rendered into a page', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs DSH_NODE_EXECUTABLE (the DSH\'s Electron) and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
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
  for (const name of ['showModal', 'close']) dom.window.HTMLDialogElement.prototype[name] = function () {};
  // This DOM lays nothing out: the one call the file view makes to bring a line into view is recorded, in its place.
  const scrolledIntoView = [];
  dom.window.Element.prototype.scrollIntoView = function (options) { scrolledIntoView.push([this, options]); };

  // ---- The Host's answers ----
  // Each request the page makes is answered from `answers` (its method → an answer, or a function) and is kept.
  const requests = [];
  let answers = {};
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
  beforeEach(() => { requests.length = 0; answers = {}; scrolledIntoView.length = 0; });
  const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { flushSync } = await import('react-dom');
  const { act } = await import('react');
  const { ui, locale } = await import('../src/client/shared.js');
  const { WorkspaceSearch } = await import('../src/client/files-search.js');
  const { WorkspaceGit } = await import('../src/client/files-git.js');
  const { RemoteFilesSidebar, useWorkspaceViews, useGitStatus } = await import('../src/client/files.js');
  const { createMenuService } = await import('./helpers/context-menu.mjs');
  const { pathMenuActions, pathMenuPage } = await import('../src/client/workspace-path-menu.js');
  // A right-click on an element, as a browser makes it.
  const rightClickOn = element => act(async () => { element.dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 20 })); });
  // The target of the menu a right-click on the element opens.
  const targetOf = async (menus, element) => { await rightClickOn(element); return menus.opened.at(-1).target; };
  const { messages: fileMessages } = await import('../src/client/files.js');
  const { messages: searchMessages } = await import('../src/client/files-search.js');
  const { messages: gitMessages } = await import('../src/client/files-git.js');
  const { headerMessages, moment } = await import('../src/client/conversation-header-model.js');
  // The plugin's words as the app shows them in Chinese, from the shipped tables; what is looked at is structure and behaviour.
  const { default: baseMessages } = await import('../src/client/zh.js');
  const table = { ...baseMessages, ...headerMessages.zh, ...fileMessages.zh, ...searchMessages.zh, ...gitMessages.zh };
  locale.t = (key, params = {}) => (table[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
  const t = locale.t;

  // ---- Using the page ----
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
  const settle = async (ms = 15) => { await act(async () => { await sleep(ms); }); };
  // The pause the search keeps after typing, and a little more.
  const PAUSE = 460;
  const waitOutThePause = () => settle(PAUSE);
  async function use(element, event) { await act(async () => { element.dispatchEvent(event); }); }
  const clickOn = element => use(element, new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  const keyOn = (element, key) => use(element, new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  async function typeInto(field, value) {
    await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(field, value); field.dispatchEvent(new window.Event('input', { bubbles: true })); });
  }
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const text = (selector, root) => $(selector, root)?.textContent ?? '';
  const entry = (name, type, size) => ({ name, type, ...(size === undefined ? {} : { size }) });
  const listing = entries => ({ ok: true, remotePath: '/home/me/proj', entries });
  // The listing of one folder of the workspace, from the paths the test gave: what lies directly in that folder is an entry of it, and what lies deeper makes a folder.
  const folderListing = (path, names) => {
    const prefix = path === '.' ? '' : path + '/', direct = new Set();
    for (const name of names) { if (!name.startsWith(prefix)) continue; const rest = name.slice(prefix.length); if (rest) direct.add(rest.split('/')[0]); }
    // What has something under it is a folder; so is `src`, which the tests name even where they give nothing under it.
    return listing([...direct].map(name => entry(name, name === 'src' || [...direct].some(other => other.startsWith(name + '/')) ? 'directory' : 'file', 10)));
  };
  const readFile = (path, content) => ({ ok: true, remotePath: '/home/me/proj/' + path, content, version: 'sha256:1', size: content.length });

  // ---- WorkspaceSearch --------------------------------------------------------------------------------------------

  // Each view with the page's own store under it (useWorkspaceViews, src/client/files.js), as RemoteFilesSidebar holds it.
  // What the page gives a view for the app's refresh: the place it leaves its way to read again.
  const searchHandle = { current: null }, gitHandle = { current: null };
  // The way a row of either view gets the bindings of its menu (src/client/workspace-path-menu.js): the page's; here one that gives none.
  const noMenu = () => ({});
  function SearchHost(props) { const store = useWorkspaceViews(props.sessionId); return React.createElement(WorkspaceSearch, { contextMenu: noMenu, ...props, view: store.views.search, onView: store.search, scroll: store.searchScroll, handle: searchHandle }); }
  // The Git view reads the status by the page's own way (useGitStatus, src/client/files.js), handed to it as the page hands it.
  function GitHost(props) {
    const store = useWorkspaceViews(props.sessionId); const shown = React.useRef(props.sessionId); shown.current = props.sessionId;
    return React.createElement(WorkspaceGit, { contextMenu: noMenu, ...props, onRead: useGitStatus(props.sessionId, store.git, () => shown.current), view: store.views.git, onView: store.git, handle: gitHandle });
  }
  async function openSearch(props = {}) {
    const opened = [];
    const page = await mount(SearchHost, { sessionId: 's1', onOpen: result => opened.push(result), ...props });
    const field = () => $('input.rssh-native-input', page.container);
    return { ...page, opened, field, refresh: () => searchHandle.current?.(),
      root: () => $('.rssh-ws[aria-label="' + t('search.title') + '"]', page.container),
      summary: () => text('.rssh-ws-summary', page.container),
      alert: () => $('.rssh-ws-error > span', page.container)?.textContent ?? '',
      retry: () => page.button(t('search.retry')),
      note: () => $$('.rssh-ws-note', page.container).map(note => note.textContent).join(' | '),
      lines: () => $$('.rssh-ws-line', page.container),
      files: () => $$('.rssh-files-row', page.container),
      selected: () => $$('.rssh-ws-line, .rssh-files-row', page.container).filter(row => row.getAttribute('data-selected') === 'true').map(row => row.title),
      toggle: label => $$('button.rssh-ws-toggle', page.container).find(button => button.textContent.trim() === label),
      caseToggle: () => $('.rssh-ws-toggle[title="' + t('search.case') + '"]', page.container),
    };
  }
  const content = (path, line, match) => ({ path, line, text: match });
  const found = (...results) => ({ ok: true, results });

  test('a search is asked for on the host after a pause in typing, with what was typed; nothing is shown as found before the answer, and then results are grouped by file with each line\u2019s number and the matched text emphasised', async () => {
    const pending = deferred();
    answer('workspaceSearch', () => pending.promise);
    const page = await openSearch();
    try {
      assert.equal(page.field().getAttribute('aria-label'), t('search.title')); assert.equal(page.field().getAttribute('placeholder'), t('search.placeholder'));
      assert.equal(asked('workspaceSearch').length, 0, 'nothing is asked before anything is typed');
      assert.equal(page.summary(), ''); assert.equal(page.lines().length, 0, 'and nothing is drawn as found');
      assert.equal($('.rssh-ws-note', page.container), null, 'and nothing is said before there is anything to say it about');
      await typeInto(page.field(), 'needle');
      assert.equal(page.field().value, 'needle');
      await settle(120);
      assert.equal(asked('workspaceSearch').length, 0, 'the pause after typing is kept');
      await waitOutThePause();
      assert.deepEqual(asked('workspaceSearch'), [{ sessionId: 's1', query: 'needle', kind: 'content', caseSensitive: false }], 'asked of the host, for this workspace');
      assert.equal(page.root().getAttribute('aria-busy'), 'true'); assert.equal(page.summary(), t('search.running'));
      assert.equal(page.lines().length, 0, 'nothing is shown as found until the host has answered');
      assert.equal(page.field().disabled, false, 'the field stays ours to change meanwhile');
      assert.ok($('.rssh-ws-clear', page.container), 'and what was typed can be cleared');

      pending.resolve(found(content('src/a.js', 3, 'a needle here'), content('src/a.js', 9, 'needle again'), content('docs/b.md', 1, 'the needle in docs'))); await settle();
      assert.equal(page.root().getAttribute('aria-busy'), 'false'); assert.equal(page.summary(), t('search.summary', { matches: 3, files: 2 }));
      const groups = $$('.rssh-ws-results > div', page.container);
      assert.equal(groups.length, 2, 'one group for each file');
      assert.equal($('.rssh-files-row', groups[0]).getAttribute('title'), 'src/a.js'); assert.equal(text('.rssh-ws-count', groups[0]), '2', 'a file heads the lines found in it, with how many');
      assert.equal(groups[0].querySelector('.rssh-ws-line').closest('.rssh-ws-results'), $('.rssh-ws-results', page.container), 'its lines under it');
      assert.deepEqual($$('.rssh-ws-line', groups[0]).map(line => [line.getAttribute('role'), text('.rssh-ws-line-number', line), text('.rssh-ws-line-text', line), line.title]), [
        ['option', '3', 'a needle here', 'a needle here'], ['option', '9', 'needle again', 'needle again'],
      ]);
      assert.deepEqual($$('.rssh-ws-hit', groups[0]).map(hit => hit.textContent), ['needle', 'needle'], 'the matched text stands out');
      assert.equal($('.rssh-ws-results', page.container).getAttribute('role'), 'listbox');
      assert.deepEqual(page.selected(), ['a needle here'], 'the first result is the one Enter opens');
      assert.equal(page.alert(), ''); assert.equal(page.note(), '', 'nothing else is said with the results: neither how the search works, nor anything of "none" or "failed"');
      assert.equal(page.field().title, t('search.rules'), 'how the search works is said to whoever rests on the search field, not on a line of the results');
      // The file that heads its matching lines is named whole — nothing in that name was matched — and opens at a click.
      const heading = $('.rssh-files-row', groups[0]);
      assert.deepEqual([heading.tagName, $$('.rssh-ws-hit', heading).length, text('.rssh-files-name', heading)], ['BUTTON', 0, 'src/a.js']);
      await clickOn(heading);
      assert.deepEqual(page.opened.map(result => [result.path, result.line]), [['src/a.js', undefined]], 'opened as its file, at no line in particular');
      // A long line is cut to a window around its match, and says so on both sides.
      answer('workspaceSearch', found(content('long.txt', 2, 'x'.repeat(200) + 'target' + 'y'.repeat(200))));
      await typeInto(page.field(), 'target'); await waitOutThePause();
      const line = page.lines()[0];
      assert.equal(line.getAttribute('title').length, 406, 'the host found the whole line');
      assert.ok(text('.rssh-ws-line-text', line).length <= 122, 'cut to a window around the match: ' + text('.rssh-ws-line-text', line).length + ' characters');
      assert.deepEqual($$('.rssh-ws-line-text > [aria-hidden]', line).map(mark => mark.textContent), ['…', '…'], 'with an ellipsis where it was cut, on each side');
      // A line that does not need cutting has none.
      answer('workspaceSearch', found(content('short.txt', 4, 'needle')));
      await typeInto(page.field(), 'need'); await waitOutThePause();
      assert.deepEqual($$('.rssh-ws-line-text > [aria-hidden]', page.lines()[0]), []);
    } finally { await page.unmount(); }
  });

  test('a search that finds nothing says so; one that did not finish says why, and a change to the text searches again', async () => {
    answer('workspaceSearch', found());
    const page = await openSearch();
    try {
      await typeInto(page.field(), 'quiet'); await waitOutThePause();
      assert.equal(page.note(), t('search.none'), 'no result is a result, and is said');
      assert.equal(page.summary(), ''); assert.equal(page.lines().length, 0);
      answer('workspaceSearch', { ok: false, error: { code: 'rg_failed', message: 'ripgrep is not installed on the host' } });
      await typeInto(page.field(), 'quietly'); await waitOutThePause();
      assert.equal(page.alert(), t('search.failed') + '： ' + 'ripgrep is not installed on the host', 'with the host\u2019s reason, set apart from the words before it');
      assert.equal(page.note(), '', 'a failed search is not one that found nothing');
      assert.equal(page.root().getAttribute('aria-busy'), 'false');
      // With a way to try again, which searches for the same words.
      const retry = $$('button', page.container).find(button => button.textContent.trim() === t('search.retry'));
      assert.equal(retry.closest('[role="alert"]') !== null, true, 'the way to try again is beside what failed');
      answer('workspaceSearch', found(content('a.txt', 1, 'quietly')));
      await clickOn(retry); await settle();
      assert.deepEqual([asked('workspaceSearch').at(-1), page.alert(), page.lines().map(line => line.title)], [{ sessionId: 's1', query: 'quietly', kind: 'content', caseSensitive: false }, '', ['quietly']], 'asking again searches for the same words, and replaces the failure');
      // A failure whose reason is in Chinese needs no space to be set apart.
      answer('workspaceSearch', { ok: false, error: { code: 'rg_failed', message: '远端主机没有安装 ripgrep' } });
      await typeInto(page.field(), 'quieter'); await waitOutThePause();
      assert.equal(page.alert(), t('search.failed') + '：远端主机没有安装 ripgrep');
      answer('workspaceSearch', found(content('a.txt', 1, 'quiet')));
      await typeInto(page.field(), 'quiet'); await waitOutThePause();
      assert.equal(page.alert(), ''); assert.equal(page.lines().length, 1, 'searching again replaces the failure');
    } finally { await page.unmount(); }
  });

  test('Enter opens the result that is selected, the arrow keys move the selection and stop at the ends, and a click opens that line; the pointer resting on a row selects nothing', async () => {
    answer('workspaceSearch', found(content('src/a.js', 3, 'first'), content('src/a.js', 9, 'second'), content('docs/b.md', 1, 'third')));
    const page = await openSearch();
    try {
      await typeInto(page.field(), 'needle'); await waitOutThePause();
      assert.equal(page.lines().length, 3, 'the results of the search whose pause has ended are on screen');
      await keyOn(page.field(), 'Enter');
      assert.deepEqual(page.opened, [{ path: 'src/a.js', line: 3 }], 'Enter opens the selected line, and does not run the search again instead');
      assert.equal(asked('workspaceSearch').length, 1, 'nothing more is asked of the host');
      await keyOn(page.field(), 'ArrowDown'); await keyOn(page.field(), 'ArrowDown');
      assert.deepEqual(page.selected(), ['third']);
      await keyOn(page.field(), 'ArrowDown'); assert.deepEqual(page.selected(), ['third'], 'the last result is as far as it goes');
      assert.deepEqual(page.opened.length, 1, 'the arrows only move');
      await keyOn(page.field(), 'ArrowUp'); await keyOn(page.field(), 'ArrowUp'); await keyOn(page.field(), 'ArrowUp');
      assert.deepEqual(page.selected(), ['first'], 'and the first is as far back');
      await keyOn(page.field(), 'Enter');
      assert.deepEqual(page.opened.at(-1), { path: 'src/a.js', line: 3 });
      // A click opens the line clicked, wherever the selection was. The pointer resting on a row selects nothing: only the
      // arrow keys and a click do, so a selection is never moved by the pointer on its way somewhere else.
      await use(page.lines()[2], new window.MouseEvent('mouseover', { bubbles: true }));
      assert.deepEqual(page.selected(), ['first'], 'the pointer resting on a row does not select it');
      await clickOn(page.lines()[2]);
      assert.deepEqual(page.opened.at(-1), { path: 'docs/b.md', line: 1 });
      assert.equal(page.lines()[2].getAttribute('aria-selected'), 'true', 'and that is the row selected now');
      await use(page.lines()[1], new window.MouseEvent('mouseover', { bubbles: true }));
      assert.deepEqual(page.selected(), ['third'], 'the pointer passing over another row leaves the selection where it is');
      await keyOn(page.field(), 'Enter');
      assert.deepEqual(page.opened.at(-1), { path: 'docs/b.md', line: 1 }, 'and Enter opens the row that is selected, not the one under the pointer');
    } finally { await page.unmount(); }
  });

  test('a result moved to with the arrow keys is brought into view; a row the pointer passes over is neither selected nor scrolled to', async () => {
    answer('workspaceSearch', found(...Array.from({ length: 12 }, (_, index) => content('src/a.js', index + 1, 'needle ' + index))));
    const page = await openSearch();
    try {
      await typeInto(page.field(), 'needle'); await waitOutThePause();
      assert.deepEqual([page.lines().length, page.selected(), scrolledIntoView.length], [12, ['needle 0'], 0], 'twelve results, the first selected, and nothing scrolled to before the person moves the selection');
      await keyOn(page.field(), 'ArrowDown'); await keyOn(page.field(), 'ArrowDown');
      assert.deepEqual([page.selected(), scrolledIntoView.map(([element, options]) => [element.title, options.block])], [['needle 2'], [['needle 1', 'nearest'], ['needle 2', 'nearest']]], 'each result the selection moves to is brought into view, by as little as needed');
      assert.equal(scrolledIntoView.at(-1)[0].classList.contains('rssh-ws-line'), true);
      // The pointer passing over a row selects nothing, and so scrolls to nothing.
      const row = page.lines()[7];
      await use(row, new window.MouseEvent('mouseover', { bubbles: true })); await use(row, new window.MouseEvent('mouseenter', { bubbles: true })); await settle();
      assert.deepEqual([page.selected(), scrolledIntoView.length], [['needle 2'], 2], 'the selection, and the view, stay where the arrow keys left them');
      // A result opened by a click is selected by that click, as before.
      await clickOn(row);
      assert.deepEqual([page.selected(), page.opened.at(-1)], [['needle 7'], { path: 'src/a.js', line: 8 }]);
    } finally { await page.unmount(); }
  });

  test('a field cleared by hand or by Escape clears what was found and asks nothing more; Enter during the pause searches at once', async () => {
    answer('workspaceSearch', found(content('a.txt', 2, 'needle')));
    const page = await openSearch();
    try {
      await typeInto(page.field(), 'needle'); await waitOutThePause();
      assert.equal(page.lines().length, 1);
      await keyOn(page.field(), 'Escape');
      assert.equal(page.field().value, '', 'Escape clears the field');
      assert.equal(page.lines().length, 0); assert.equal(page.summary(), ''); assert.equal($('.rssh-ws-clear', page.container), null, 'and the way to clear it');
      assert.equal(asked('workspaceSearch').length, 1, 'and nothing more is asked');
      await keyOn(page.field(), 'Escape');
      // The clear button does the same.
      await typeInto(page.field(), 'needle'); await waitOutThePause();
      await clickOn($('.rssh-ws-clear', page.container));
      assert.equal(page.field().value, ''); assert.equal(page.lines().length, 0);
      // Typing, then Enter at once: the search is not kept waiting for the pause.
      await typeInto(page.field(), 'now');
      await keyOn(page.field(), 'Enter');
      assert.deepEqual(asked('workspaceSearch').at(-1), { sessionId: 's1', query: 'now', kind: 'content', caseSensitive: false }, 'asked at once');
      const count = asked('workspaceSearch').length;
      await waitOutThePause();
      assert.equal(asked('workspaceSearch').length, count, 'and not once more when the pause would have ended');
      // Enter with nothing to open opens nothing.
      await typeInto(page.field(), '   ');
      assert.equal(asked('workspaceSearch').length, count, 'blank text is no search');
    } finally { await page.unmount(); }
  });

  test('files can be searched by their names, which then are themselves the results; whether case matters is sent as chosen, and changing either searches again at once', async () => {
    answer('workspaceSearch', found(content('needle.txt', undefined, undefined), content('docs/Needle-Notes.md', undefined, undefined)));
    const page = await openSearch();
    try {
      await typeInto(page.field(), 'needle'); await waitOutThePause();
      assert.equal(page.toggle(t('search.content')).getAttribute('aria-pressed'), 'true');
      await clickOn(page.toggle(t('search.names'))); await settle();
      assert.deepEqual(asked('workspaceSearch').at(-1), { sessionId: 's1', query: 'needle', kind: 'names', caseSensitive: false }, 'asked again at once for names');
      assert.equal(page.toggle(t('search.names')).getAttribute('aria-pressed'), 'true'); assert.equal(page.toggle(t('search.content')).getAttribute('aria-pressed'), 'false');
      assert.equal(page.files().length, 2, 'a file found by its name is a row of its own');
      assert.deepEqual(page.files().map(row => row.title), ['needle.txt', 'docs/Needle-Notes.md']);
      assert.deepEqual($$('.rssh-ws-hit', page.container).map(hit => hit.textContent), ['needle', 'Needle'], 'the part of each name that matched stands out, as each name is written');
      assert.equal(page.lines().length, 0, 'no lines under them: the file is the result');
      assert.equal(page.summary(), t('search.summaryNames', { files: 2 }));
      await keyOn(page.field(), 'ArrowDown'); await keyOn(page.field(), 'Enter');
      await clickOn(page.files()[1]);
      assert.deepEqual(page.opened.map(({ path, line }) => ({ path, line: line ?? null })), [{ path: 'docs/Needle-Notes.md', line: null }, { path: 'docs/Needle-Notes.md', line: null }], 'opened without a line, by Enter or by a click');
      assert.equal(page.caseToggle().getAttribute('aria-pressed'), 'false');
      await clickOn(page.caseToggle()); await settle();
      assert.deepEqual(asked('workspaceSearch').at(-1), { sessionId: 's1', query: 'needle', kind: 'names', caseSensitive: true }, 'and again with the case mattering');
      assert.equal(page.caseToggle().getAttribute('aria-pressed'), 'true');
      answer('workspaceSearch', found(content('needle.txt', undefined, undefined)));
      await clickOn(page.caseToggle()); await settle();
      assert.deepEqual(asked('workspaceSearch').at(-1), { sessionId: 's1', query: 'needle', kind: 'names', caseSensitive: false });
      assert.deepEqual(page.files().map(row => row.title), ['needle.txt'], 'only what the host found this time');
      // The same choice again is not a new search.
      const count = asked('workspaceSearch').length;
      await clickOn(page.caseToggle()); await settle(); await clickOn(page.caseToggle()); await settle();
      assert.equal(asked('workspaceSearch').length, count + 2, 'each change of the choice is one search');
    } finally { await page.unmount(); }
  });

  test('while a new search is looked for the last one stays on screen; an older answer that arrives late is not shown; and many results say they were cut', async () => {
    const first = deferred(), second = deferred(); let asks = 0;
    answer('workspaceSearch', () => (++asks === 1 ? first.promise : second.promise));
    const page = await openSearch();
    try {
      await typeInto(page.field(), 'n'); await waitOutThePause();
      await typeInto(page.field(), 'ne'); await waitOutThePause();
      assert.equal(asks, 2, 'each pause in typing is one search');
      assert.ok(requests[0].signal.aborted, 'the first is cancelled when the second is asked');
      second.resolve(found(content('b.js', 5, 'ne here'))); await settle();
      assert.deepEqual(page.lines().map(line => line.title), ['ne here']);
      // A late answer to the cancelled search does not replace what was found since.
      first.resolve(found(content('a.js', 1, 'n here'), content('a.js', 2, 'n there'))); await settle();
      assert.deepEqual(page.lines().map(line => line.title), ['ne here']);
      assert.equal(page.summary(), t('search.summary', { matches: 1, files: 1 }));
      // Typing on keeps what was found on screen while the next answer is waited for — and the view does not fail doing so.
      const third = deferred(); answer('workspaceSearch', () => third.promise);
      await typeInto(page.field(), 'nex'); await waitOutThePause(); await settle(30);
      assert.equal(page.root().getAttribute('aria-busy'), 'true'); assert.equal(page.summary(), t('search.running'));
      assert.deepEqual(page.lines().map(line => line.title), ['ne here'], 'the list does not blink');
      assert.deepEqual($$('.rssh-ws-hit', page.container).map(hit => hit.textContent), ['ne'], 'still marked as the match of the search it answers');
      third.resolve({ ok: true, truncated: true, results: [content('c.js', 1, 'nex'), content('c.js', 2, 'nex')] }); await settle();
      const notes = $$('.rssh-ws-note', page.container);
      assert.deepEqual(notes.map(note => note.textContent), [t('search.resultsTruncated', { count: 2 })], 'the cut is disclosed with how many are shown, and nothing else is said with the results');
      assert.equal(notes[0].closest('.rssh-ws-results'), $('.rssh-ws-results', page.container), 'said inside the list');
      assert.ok(page.lines().every(line => line.compareDocumentPosition(notes[0]) & window.Node.DOCUMENT_POSITION_FOLLOWING), 'after the last of them, where the list ends');
      assert.equal(notes[0].nextElementSibling, null);
      assert.equal(page.lines().length, 2);
      // An answer to the text just before the last change, arriving while the next search still waits for its pause: it is not shown for the new text.
      const stale = deferred(); answer('workspaceSearch', () => stale.promise);
      await typeInto(page.field(), 'next'); await waitOutThePause(); await settle();
      assert.equal(page.root().getAttribute('aria-busy'), 'true', 'the new text is being looked for');
      await typeInto(page.field(), 'next-'); await settle();
      assert.equal(requests.at(-1).signal.aborted, false, 'the search for the text before is still waiting for its answer while the pause runs');
      stale.resolve(found(content('d.js', 3, 'next!'))); await settle();
      assert.deepEqual(page.lines().map(line => line.title), ['nex', 'nex'], 'what it found is not passed off as found for the new text');
      assert.equal(page.root().getAttribute('aria-busy'), 'true', 'and the new text is still being looked for');
    } finally { await page.unmount(); }
    // Leaving the view ends a search that is waiting for its answer.
    const late = deferred(); answer('workspaceSearch', () => late.promise);
    const left = await openSearch();
    await typeInto(left.field(), 'gone'); await waitOutThePause();
    const signal = requests.at(-1).signal;
    await left.unmount();
    assert.equal(signal.aborted, true, 'the request is cancelled with the view');
  });

  // ---- WorkspaceGit -----------------------------------------------------------------------------------------------

  async function openGit(props = {}) {
    const opened = [];
    const page = await mount(GitHost, { sessionId: 's1', onOpen: result => opened.push(result), ...props });
    const root = () => $('.rssh-ws', page.container);
    return { ...page, opened, root, refresh: () => gitHandle.current?.(),
      rows: () => $$('.rssh-files-row', page.container),
      tabs: () => $$('[role="tab"]', page.container),
      tab: label => $$('[role="tab"]', page.container).find(button => button.textContent.trim().startsWith(label)),
      summary: () => text('.rssh-ws-summary', page.container),
      notes: () => $$('.rssh-ws-note', page.container).map(note => note.textContent).join(' | '),
      button: label => $$('button', page.container).find(button => button.textContent.trim() === label || button.getAttribute('aria-label') === label),
      control: label => $$('button', page.container).find(button => button.textContent.trim() === label || button.getAttribute('aria-label') === label),
      // The diff on show, line by line, as the file has them and had them.
      lines: () => $$('.rssh-native-read-content', $('.rssh-ws-diff', page.container)).map(line => line.textContent).filter(Boolean).join('|'),
    };
  }
  const gitFile = (path, oldText, newText, extra = {}) => ({ ok: true, path, old: oldText, new: newText, ...extra });
  const failed = (code, message) => ({ ok: false, error: { code, message } });

  test('the Git changes are read when the view opens: while it reads that is all it says; a workspace outside a repository and a status that could not be read are each said so, with a way to read again', async () => {
    const pending = deferred();
    answer('gitStatus', () => pending.promise);
    const page = await openGit();
    try {
      assert.deepEqual(asked('gitStatus'), [{ sessionId: 's1' }]);
      assert.equal(page.root().getAttribute('aria-busy'), 'true'); assert.equal(text('.rssh-ws-note', page.container).trim(), t('git.loading'));
      assert.equal(page.rows().length, 0, 'nothing is listed before the answer');
      assert.ok($('.rssh-ws-note span.rssh-native-spinner', page.container));
      pending.resolve({ ok: false, error: { code: 'not_git_repository', message: 'not a repository' } }); await settle();
      assert.equal(page.root().getAttribute('aria-busy'), null);
      assert.equal(text('.rssh-ws-summary', page.container), t('git.notRepository'));
      assert.equal(page.tabs().length, 0, 'outside a repository there are no lists to switch between');
      assert.equal(page.button(t('git.refresh')).disabled, false);
      answer('gitStatus', () => failed('git_failed', 'git exited with 128')); await clickOn(page.button(t('git.refresh'))); await settle();
      const alert = $('.rssh-ws-summary[role="alert"]', page.container);
      assert.equal(alert.textContent, t('git.failed') + '： ' + 'git exited with 128', 'the failure, and why, set apart from the words before it');
      assert.equal(asked('gitStatus').length, 2);
      // With a way to read again beside it, which does read again.
      assert.equal(page.button(t('git.retry'))?.closest('.rssh-ws-bar') !== null, true, 'the way to read again is in the heading');
      await clickOn(page.button(t('git.retry'))); await settle();
      assert.equal(asked('gitStatus').length, 3, 'asking again reads the status again'); assert.equal($('.rssh-ws-summary[role="alert"]', page.container) !== null, true, 'which fails the same way until the Host answers otherwise');
      answer('gitStatus', { ok: true, unstaged: [], staged: [], branch: '' }); await clickOn(page.button(t('git.refresh'))); await settle();
      // The app's own refresh reads the status again too.
      await act(async () => { page.refresh(); }); await settle();
      assert.equal(asked('gitStatus').length, 5);
      assert.equal($('.rssh-ws-summary[role="alert"]', page.container), null);
      assert.equal(text('.rssh-ws-summary', page.container), '', 'no branch reported: none named');
    } finally { await page.unmount(); }
  });

  test('while the Git status is read again the heading and the list stay in place, and the list says that it is being read; a file Git still reports stays selected and its changes are read again against the report on hand; a list the Host could not complete says so where it ends', async () => {
    let reads = 0; const slow = deferred();
    answer('gitStatus', () => ++reads === 1 ? { ok: true, branch: 'main', unstaged: [{ path: 'a.js', status: 'modified' }], staged: [] } : slow.promise);
    let fileReads = 0; answer('gitFile', () => { fileReads++; return gitFile('a.js', 'old\n', 'new ' + fileReads + '\n'); });
    const page = await openGit();
    const saying = () => $('.rssh-ws-results > p[role="status"]', page.container);
    const area = () => $('.rssh-ws-diff-area', page.container);
    // The lines of the diff on show, as the file has them and had them.
    const changed = () => $$('.rssh-native-read-content', $('.rssh-ws-diff', page.container)).map(line => line.textContent).filter(Boolean).join('|');
    try {
      await settle();
      assert.deepEqual(page.tabs().map(tab => tab.textContent.trim()), [t('git.all') + ' 1', t('git.unstaged') + ' 1', t('git.staged') + ' 0'], 'one list with three ways to filter it, each counted from what Git reported');
      await clickOn(page.rows()[0]); await settle();
      assert.deepEqual([area() !== null, changed()], [true, 'old|new 1'], 'the changes of a file are open, in an area of their own');
      const readBefore = fileReads;
      await clickOn(page.button(t('git.refresh'))); await settle();
      assert.equal(page.root().getAttribute('aria-busy'), 'true');
      assert.deepEqual([page.tabs().map(tab => tab.textContent.trim()), page.summary(), page.rows().map(row => row.title)], [[t('git.all') + ' 1', t('git.unstaged') + ' 1', t('git.staged') + ' 0'], t('git.branch', { branch: 'main' }), ['a.js']], 'the heading and the list stay as they were while it is read again');
      assert.deepEqual([area() !== null, changed(), fileReads], [true, 'old|new 1', readBefore], 'and so does what was open in the list, as it was read: it belongs to the report on hand until another is');
      assert.equal(saying()?.textContent.trim(), t('git.loading'), 'and the list says that it is being read');
      assert.equal(saying()?.querySelector('span.rssh-native-spinner')?.getAttribute('data-state'), 'ongoing');
      assert.equal(saying()?.nextElementSibling.classList.contains('rssh-files-row'), true, 'said at the head of the list, over the rows that stay');
      slow.resolve({ ok: true, truncated: true, branch: 'main', unstaged: [{ path: 'a.js', status: 'modified' }, { path: 'b.js', status: 'added' }], staged: [] }); await settle();
      assert.deepEqual([page.root().getAttribute('aria-busy'), saying() !== null], [null, false], 'and stops saying so once the answer is on hand');
      assert.deepEqual([page.rows().map(row => [row.title, row.getAttribute('data-selected')]), page.rows()[1].getAttribute('data-selected'), page.tabs().map(tab => tab.textContent.trim())], [[['a.js', 'true'], ['b.js', 'false']], 'false', [t('git.all') + ' 2', t('git.unstaged') + ' 2', t('git.staged') + ' 0']], 'with what was read now; the file Git still reports stays selected, and the other is not');
      assert.deepEqual([fileReads, changed()], [readBefore + 1, 'old|new ' + fileReads], 'and its changes are read again, against the report on hand: what is shown is that reading');
      const notes = $$('.rssh-ws-results > .rssh-ws-note', page.container);
      assert.deepEqual(notes.map(note => note.textContent), [t('git.truncated')], 'that the Host could not list every change is said, and it is the Host that says so');
      assert.equal(notes[0].nextElementSibling, null, 'where the list ends');
      assert.equal(page.rows().every(row => row.compareDocumentPosition(notes[0]) & window.Node.DOCUMENT_POSITION_FOLLOWING), true, 'after every row');
      // A list the Host completed says nothing of the kind; one with nothing in it says only that.
      answer('gitStatus', { ok: true, truncated: false, branch: 'main', unstaged: [{ path: 'b.js', status: 'added' }], staged: [] }); await clickOn(page.button(t('git.refresh'))); await settle();
      assert.equal($('.rssh-ws-results > .rssh-ws-note', page.container) !== null, false, 'nothing is said of a cut there was none of');
      assert.deepEqual([page.rows().map(row => [row.title, row.getAttribute('data-selected')]), area()], [[['b.js', 'false']], null], 'and a file Git no longer reports is no longer selected: its changes, read against the report before, are gone with it');
      await clickOn(page.tab(t('git.staged'))); await settle();
      assert.equal(text('.rssh-ws-results > .rssh-ws-note', page.container), t('git.none'));
    } finally { await page.unmount(); }
  });
  test('what Git says about each file is listed in one list — each file once, with what Git said of it in each list it is in — and the list is filtered to every file, those not staged yet, or those staged, counted from what Git reported; what was uploaded to the conversation is folded into one row', async () => {
    const report = { ok: true, branch: 'feature/search', unstaged: [
      { path: 'src/a.js', status: 'modified', additions: 3, deletions: 1 },
      { path: 'both.js', status: 'modified', additions: 2, deletions: 0 },
      { path: 'renamed.js', status: 'renamed', from: 'old-name.js' },
      { path: 'logo.png', status: 'modified', binary: true },
      { path: 'gone.txt', status: 'deleted', additions: 0, deletions: 12 },
      { path: '.dsh-attachments/clip.mp4', status: 'untracked' },
      { path: '.dsh-attachments/shot.png', status: 'untracked' },
    ], staged: [{ path: 'both.js', status: 'modified', additions: 5, deletions: 4 }, { path: 'new.txt', status: 'added' }] };
    answer('gitStatus', report);
    answer('gitFile', () => gitFile('x', '', ''));
    const page = await openGit();
    const row = title => page.rows().find(row => row.title === title);
    try {
      await settle();
      assert.equal(page.root().getAttribute('aria-label'), t('git.title'));
      assert.deepEqual(page.tabs().map(tab => [tab.textContent.trim(), tab.getAttribute('aria-selected')]), [[t('git.all') + ' 8', 'true'], [t('git.unstaged') + ' 7', 'false'], [t('git.staged') + ' 2', 'false']], 'one list, with three ways to filter it, each counted from what Git reported: eight files, a file in both lists being one of them, and what was uploaded among them');
      assert.equal(page.summary(), t('git.branch', { branch: 'feature/search' }));
      assert.equal($('.rssh-ws-bar', page.container).title, t('git.readOnly'), 'and that nothing is staged or committed here is said to whoever rests on the heading of the list');
      assert.equal(page.notes(), '', 'not on a line of its own above it');
      // What was uploaded is one row, first as Git lists that folder; every other file follows once, in Git's order.
      assert.equal(text('.rssh-ws-bar', page.container).includes(t('git.readOnly')), false, 'and not in the heading\u2019s words either');
      assert.deepEqual(page.rows().map(row => row.title), ['.dsh-attachments/', 'src/a.js', 'both.js', 'renamed.js', 'logo.png', 'gone.txt', 'new.txt']);
      assert.deepEqual([text('.rssh-files-name', page.rows()[0]), page.rows()[0].getAttribute('aria-expanded')], [t('git.attachments', { count: 2 }), 'false'], 'standing for the two files Git reported there, folded');
      const says = (title, selector) => text(selector, row(title)) || '';
      assert.deepEqual([says('src/a.js', '.rssh-ws-detail'), says('src/a.js', '.rssh-ws-added'), says('src/a.js', '.rssh-ws-deleted'), says('src/a.js', '.rssh-ws-state'), $('.rssh-files-marks[data-list="staged"]', row('src/a.js'))], ['', '+3', '−1', t('git.status.modified'), null], 'what happened to the file, and how much of it where Git could count');
      assert.equal(text('.rssh-file-type-icon svg text', row('src/a.js')), 'JS', 'each with the mark of its type');
      // A file in both lists: one row, saying what Git said of it in each.
      assert.deepEqual($$('.rssh-files-marks', row('both.js')).map(mark => [mark.getAttribute('data-list'), mark.textContent]), [['unstaged', t('git.status.modified') + '+2−0'], ['staged', t('git.staged') + t('git.status.modified') + '+5−4']]);
      assert.deepEqual([says('renamed.js', '.rssh-ws-detail'), says('renamed.js', '.rssh-ws-state'), says('logo.png', '.rssh-ws-detail'), says('logo.png', '.rssh-ws-state')], [t('git.renamedFrom', { from: 'old-name.js' }), t('git.status.renamed'), t('git.binary'), t('git.status.modified')]);
      assert.deepEqual([says('gone.txt', '.rssh-ws-added'), says('gone.txt', '.rssh-ws-deleted'), says('gone.txt', '.rssh-ws-state'), says('new.txt', '.rssh-ws-state'), $('.rssh-files-marks[data-list="unstaged"]', row('new.txt'))], ['+0', '−12', t('git.status.deleted'), t('git.status.added'), null]);
      // The filters: each list as Git reported it, counted as it reported it.
      await clickOn(page.tab(t('git.staged'))); await settle();
      assert.deepEqual([page.tab(t('git.staged')).getAttribute('aria-selected'), page.rows().map(row => row.title), $$('.rssh-files-marks', row('both.js')).map(mark => mark.getAttribute('data-list'))], ['true', ['both.js', 'new.txt'], ['unstaged', 'staged']], 'what is staged, in Git\u2019s order; a file in both lists still says all that Git did of it');
      await clickOn(page.tab(t('git.unstaged'))); await settle();
      assert.deepEqual([page.rows().map(row => row.title), row('new.txt')], [['.dsh-attachments/', 'src/a.js', 'both.js', 'renamed.js', 'logo.png', 'gone.txt'], undefined], 'what is not staged yet: a file only staged is not in it');
      await clickOn(page.tab(t('git.all'))); await settle();
      assert.equal(asked('gitStatus').length, 1, 'and showing another list of the report on hand asks nothing: it is the same report, seen another way');
      // The row of what was uploaded opens to show the files Git reported, and folds them again.
      await clickOn(page.rows()[0]); await settle();
      assert.deepEqual([page.rows().map(row => row.title), page.rows()[0].getAttribute('aria-expanded'), text('.rssh-files-name', page.rows()[0])], [['.dsh-attachments/', '.dsh-attachments/clip.mp4', '.dsh-attachments/shot.png', 'src/a.js', 'both.js', 'renamed.js', 'logo.png', 'gone.txt', 'new.txt'], 'true', t('git.attachments', { count: 2 })], 'the count stays what Git reported, folded or not');
      assert.equal(text('.rssh-ws-state', row('.dsh-attachments/shot.png')), t('git.status.untracked'));
      await clickOn(page.rows()[0]); await settle();
      assert.equal(page.rows().length, 7, 'folded again');
      // Coming back to the view shows the list as it was left: the filter chosen, and the fold — kept by the page, above the view.
      const whole = await openWorkspace({ git: { status: report } });
      const filter = label => $$('[role="tab"]', whole.container).find(tab => tab.textContent.trim().startsWith(label));
      try {
        await clickOn(whole.tab(t('files.view.git'))); await settle();
        await clickOn(whole.rows()[0]); await settle(); await clickOn(filter(t('git.unstaged'))); await settle();
        await clickOn(whole.tab(t('files.view.files'))); await settle();
        await clickOn(whole.tab(t('files.view.git'))); await settle();
        assert.deepEqual([filter(t('git.unstaged')).getAttribute('aria-selected'), whole.rows().map(row => row.title)], ['true', ['.dsh-attachments/', '.dsh-attachments/clip.mp4', '.dsh-attachments/shot.png', 'src/a.js', 'both.js', 'renamed.js', 'logo.png', 'gone.txt']], 'with what was uploaded still open, as it was left');
        assert.equal(asked('gitStatus').length, 1 + 1, 'and the report on hand is what is shown: one read for each page, none for coming back');
      } finally { await whole.unmount(); }
    } finally { await page.unmount(); }
    // Nothing was uploaded: no row for it. A repository with nothing changed: the list says so. A status whose kind is not known is listed as changed, not dropped.
    answer('gitStatus', { ok: true, unstaged: [{ path: 'odd.bin', status: 'future-kind' }], staged: [] });
    const odd = await openGit();
    try {
      await settle();
      assert.deepEqual(odd.rows().map(row => [row.title, text('.rssh-ws-state', row)]), [['odd.bin', t('git.status.modified')]]);
      assert.equal($('.rssh-ws-counts', odd.container), null, 'and no counts, as none were given');
      assert.equal(odd.tab(t('git.all')).textContent.trim(), t('git.all') + ' 1');
      await clickOn(odd.tab(t('git.staged'))); await settle();
      assert.equal(text('.rssh-ws-results > .rssh-ws-note', odd.container), t('git.none'), 'a filter with nothing in it says so');
    } finally { await odd.unmount(); }
  });
  test('a Git answer that arrives after the person has moved on is not shown: a status read for the conversation the tab showed before, and the changes of a file that is no longer the one selected', async () => {
    const slow = deferred(), fresh = deferred(); let asks = 0;
    answer('gitStatus', () => (++asks === 1 ? slow.promise : fresh.promise));
    const page = await openGit();
    try {
      // The tab moves to another conversation while the status of the first is still being read.
      await page.rerender(GitHost, { sessionId: 's2', onOpen: () => {} });
      fresh.resolve({ ok: true, unstaged: [{ path: 'b.js', status: 'modified', additions: 1, deletions: 0 }], staged: [] }); await settle();
      assert.deepEqual(page.rows().map(row => row.title), ['b.js']);
      slow.resolve({ ok: true, unstaged: [{ path: 'a.js', status: 'modified', additions: 1, deletions: 0 }], staged: [] }); await settle();
      assert.deepEqual(page.rows().map(row => row.title), ['b.js'], 'the status of the conversation before is not shown over it');
      assert.deepEqual(asked('gitStatus'), [{ sessionId: 's1' }, { sessionId: 's2' }], 'each conversation’s was asked for once');
      // Two files opened one after the other: the answer for the first is slow, the second is shown — and the first is not shown over it.
      const firstFile = deferred();
      answer('gitStatus', { ok: true, unstaged: [{ path: 'b.js', status: 'modified', additions: 1, deletions: 0 }, { path: 'c.js', status: 'modified', additions: 1, deletions: 0 }], staged: [] });
      answer('gitFile', args => args.path === 'b.js' ? firstFile.promise : gitFile('c.js', 'old\n', 'new\n'));
      await clickOn(page.button(t('git.refresh'))); await settle();
      await clickOn(page.rows()[0]); await settle();
      await clickOn(page.rows()[1]); await settle();
      assert.ok(text('.rssh-ws-diff', page.container).includes('new'), 'the changes of the file selected now');
      firstFile.resolve(gitFile('b.js', 'before\n', 'after\n')); await settle();
      assert.equal(text('.rssh-ws-diff', page.container).includes('after'), false, 'the changes of the file opened before are not shown over them');
      assert.deepEqual(asked('gitFile'), [{ sessionId: 's2', path: 'b.js', staged: false }, { sessionId: 's2', path: 'c.js', staged: false }]);
    } finally { await page.unmount(); }
  });

  test('a diff still being read when the person moves to another list is not shown in a list that has not the file, and nothing of it waits there; in one that has it, it is shown', async () => {
    answer('gitStatus', { ok: true, unstaged: [{ path: 'a.js', status: 'modified' }], staged: [{ path: 'b.js', status: 'added' }] });
    const slow = deferred(); answer('gitFile', () => slow.promise);
    const page = await openGit();
    const area = () => $('.rssh-ws-diff-area', page.container);
    try {
      await settle(); await clickOn(page.rows()[0]); await settle();
      assert.deepEqual([page.rows()[0].getAttribute('data-selected'), $('.rssh-ws-diff-area > .rssh-ws-diff-scroll > p[role="status"]', page.container) !== null], ['true', true], 'the diff of a.js is being read');
      // A list that has the file: it stays selected, with its changes being read.
      await clickOn(page.tab(t('git.unstaged'))); await settle();
      assert.deepEqual([page.rows().map(row => row.title), page.rows()[0].getAttribute('data-selected'), area() !== null], [['a.js'], 'true', true]);
      // A list that has it not: nothing of it is kept there.
      await clickOn(page.tab(t('git.staged'))); await settle();
      slow.resolve(gitFile('a.js', 'old\n', 'new\n')); await settle();
      assert.deepEqual([page.rows().map(row => row.title), page.rows()[0].getAttribute('data-selected'), $('.rssh-ws-diff', page.container) !== null, $('.rssh-ws-diff-area', page.container) !== null],
        [['b.js'], 'false', false, false], 'the other list, with nothing of the diff that was being read for a file it has not');
      assert.equal(asked('gitFile').length, 1, 'and nothing more is asked for it');
    } finally { await page.unmount(); }
  });

  test('the changes of a file are shown in an area of their own under the list, taking a fixed share of the view and scrolling on their own, with the way into the editor fixed at their foot; the number of a line goes to that line in the file; a file in both lists has its two diffs to choose between', async () => {
    const { css: gitCss } = await import('../src/client/files-git.js');
    answer('gitStatus', { ok: true, branch: 'main', unstaged: [{ path: 'src/a.js', status: 'modified', additions: 3, deletions: 1 }, { path: 'both.js', status: 'modified', additions: 1, deletions: 0 }], staged: [{ path: 'both.js', status: 'modified', additions: 2, deletions: 2 }] });
    const diffs = { 'src/a.js': gitFile('src/a.js', 'const a = 1;\nconst b = 2;', 'const a = 1;\nconst c = 2;\nconst d = 3;\nconst e = 4;') };
    answer('gitFile', args => args.path === 'both.js' ? gitFile('both.js', args.staged ? 'staged old\n' : 'unstaged old\n', args.staged ? 'staged new\n' : 'unstaged new\n') : diffs[args.path] || failed('git_failed', 'could not diff'));
    const page = await openGit();
    const row = title => page.rows().find(row => row.title === title);
    const area = () => $('.rssh-ws-diff-area', page.container), diff = () => $('.rssh-ws-diff', page.container);
    try {
      await settle();
      assert.deepEqual([$('.rssh-ws-split', page.container) !== null, area()], [true, null], 'no file is open yet: the list has the view to itself');
      // A file's changes open at a click, read from the Host for the list it is in.
      const reading = deferred(); answer('gitFile', () => reading.promise);
      await clickOn(row('src/a.js'));
      assert.deepEqual(asked('gitFile').at(-1), { sessionId: 's1', path: 'src/a.js', staged: false });
      assert.equal(row('src/a.js').getAttribute('data-selected'), 'true');
      assert.equal($('.rssh-ws-diff-scroll > p[role="status"] span.rssh-native-spinner', area())?.getAttribute('data-state'), 'ongoing', 'that the changes are being read');
      assert.equal(diff(), null, 'and nothing is drawn as the diff before they are');
      assert.equal(text('.rssh-ws-diff-foot button', page.container), t('git.openFile'), 'while the way into the editor is already there, the file being known');
      reading.resolve(diffs['src/a.js']); await settle();
      answer('gitFile', args => args.path === 'both.js' ? gitFile('both.js', args.staged ? 'staged old\n' : 'unstaged old\n', args.staged ? 'staged new\n' : 'unstaged new\n') : diffs[args.path] || failed('git_failed', 'could not diff'));
      // The list and the changes share the height of the view; the changes are in the second part, the way into the editor at its foot, apart from what scrolls.
      assert.deepEqual([$('.rssh-ws-split', page.container).children[0].classList.contains('rssh-ws-results'), $('.rssh-ws-split', page.container).children[1], area()], [true, area(), area()]);
      assert.deepEqual([area().getAttribute('data-file'), $('.rssh-ws-diff-scroll', area()).contains(diff()), $('.rssh-ws-diff-foot', area()).contains(diff()), $('.rssh-ws-diff-foot', area()).querySelector('button').textContent], ['src/a.js', true, false, t('git.openFile')]);
      // So in the page's own words: the changes take a fixed share of the height and scroll within it, and their foot yields none.
      assert.match(gitCss, /\.rssh-ws-split\{display:flex;flex:1 1 0;flex-direction:column;min-height:0\}/);
      assert.match(gitCss, /\.rssh-ws-diff-area\{flex:0 0 46%;display:flex;flex-direction:column;min-height:6rem;/);
      assert.match(gitCss, /\.rssh-ws-diff-scroll\{flex:1 1 0;min-height:0;overflow:auto;/);
      assert.match(gitCss, /\.rssh-ws-diff-foot\{display:flex;flex:none;/);
      assert.equal(gitCss.includes('.rssh-ws-diff{display:flex;flex-direction:column;gap:6px;padding:8px 10px}'), true, 'and the changes themselves have no share of the height to hold: they are as long as they are, within what scrolls');
      assert.ok(diff().querySelector('.rssh-native-diff-block[data-diff]'), 'the changes as a diff');
      assert.deepEqual($$('.rssh-native-diff-line', diff()).map(line => [line.getAttribute('data-kind'), text('.rssh-native-read-content', line)]), [['context', 'const a = 1;'], ['remove', 'const b = 2;'], ['add', 'const c = 2;'], ['add', 'const d = 3;'], ['add', 'const e = 4;']]);
      assert.equal(text('.rssh-native-text-status', diff()), '+3 / −1', 'with how much was added and removed');
      assert.equal($('.rssh-ws-basis', area()), null, 'a file in one list has one diff: nothing to choose');
      await clickOn(page.control(t('git.openFile')));
      assert.deepEqual(page.opened, [{ path: 'src/a.js' }], 'opened without a line: none was named');
      // The number of a line of the file as it is now goes to that line; the number a line only the text before had goes nowhere.
      const gone = $$('.rssh-native-diff-goto', diff());
      assert.deepEqual(gone.map(button => [button.textContent, button.getAttribute('aria-label'), button.type]), [['1', t('git.openLine', { line: 1 }), 'button'], ['2', t('git.openLine', { line: 2 }), 'button'], ['3', t('git.openLine', { line: 3 }), 'button'], ['4', t('git.openLine', { line: 4 }), 'button']], 'every line the file has now, numbered as the file has them, each named for the line it goes to');
      assert.deepEqual($$('.rssh-native-diff-line[data-kind="remove"] .rssh-native-read-gutter', diff()).map(gutter => [gutter.tagName, gutter.textContent]), [['SPAN', '2'], ['SPAN', '']], 'and the line that was removed keeps its number in the text before, as a number and not a way');
      await clickOn(gone[1]);
      assert.deepEqual(page.opened.at(-1), { path: 'src/a.js', line: 2 }, 'the file, at the line whose number was clicked');
      // A file in both lists: read for the list shown first, with the other one to choose, and the choice is remembered.
      await clickOn(row('both.js')); await settle();
      assert.deepEqual([asked('gitFile').at(-1), $$('.rssh-native-read-content', diff()).map(line => line.textContent).filter(Boolean).join('|')], [{ sessionId: 's1', path: 'both.js', staged: false }, 'unstaged old|unstaged new']);
      const basis = $('.rssh-ws-basis', area());
      assert.deepEqual([basis.getAttribute('aria-label'), $$('[role="tab"]', basis).map(tab => [tab.textContent.trim(), tab.getAttribute('aria-selected')])], [t('git.whichChanges'), [[t('git.unstaged'), 'true'], [t('git.staged'), 'false']]]);
      await clickOn($$('[role="tab"]', basis)[1]); await settle();
      assert.deepEqual([asked('gitFile').at(-1), $$('.rssh-native-read-content', diff()).map(line => line.textContent).filter(Boolean).join('|'), $$('[role="tab"]', basis).map(tab => tab.getAttribute('aria-selected'))], [{ sessionId: 's1', path: 'both.js', staged: true }, 'staged old|staged new', ['false', 'true']], 'read as what is staged, and shown');
      const before = asked('gitFile').length;
      await clickOn($$('[role="tab"]', basis)[1]); await settle();
      assert.equal(asked('gitFile').length, before, 'the same choice again is not a change');
    } finally { await page.unmount(); }
    // A file only staged: read as staged, with nothing to choose.
    answer('gitStatus', { ok: true, unstaged: [], staged: [{ path: 'new.txt', status: 'added' }] });
    answer('gitFile', () => gitFile('new.txt', '', 'added\n'));
    const staged = await openGit();
    try {
      await settle(); await clickOn(staged.rows()[0]); await settle();
      assert.deepEqual([asked('gitFile').at(-1), text('.rssh-native-read-content', $('.rssh-ws-diff', staged.container)), $('.rssh-ws-basis', staged.container)], [{ sessionId: 's1', path: 'new.txt', staged: true }, 'added', null]);
      assert.equal(text('.rssh-ws-diff-foot button', staged.container), t('git.openFile'));
    } finally { await staged.unmount(); }
    // A file that is gone has nothing to open in the editor: the way is not offered, and nothing is put in its place.
    answer('gitStatus', { ok: true, unstaged: [{ path: 'gone.txt', status: 'deleted', additions: 0, deletions: 12 }], staged: [] });
    answer('gitFile', () => gitFile('gone.txt', 'was here', ''));
    const gone = await openGit();
    try {
      await settle(); await clickOn(gone.rows()[0]); await settle();
      assert.deepEqual([$$('.rssh-native-diff-line', gone.container).map(line => line.getAttribute('data-kind')), $('.rssh-ws-diff-foot', gone.container) !== null, $('.rssh-ws-diff-foot button', gone.container), $$('.rssh-native-diff-goto', gone.container).length], [['remove'], true, null, 0], 'its changes are shown, and no way is offered that could lead nowhere');
    } finally { await gone.unmount(); }
  });

  test('the changes of a file are said to be binary, too large or the same as before where the diff would be; one that could not be read is said with its reason and a way to try again, which reads that file\u2019s changes once more', async () => {
    answer('gitStatus', { ok: true, unstaged: [{ path: 'logo.png', status: 'modified', binary: true }, { path: 'renamed.js', status: 'renamed' }, { path: 'same.txt', status: 'modified' }], staged: [] });
    const diffs = { 'logo.png': gitFile('logo.png', '', '', { oldBinary: true, newBinary: true }), 'renamed.js': gitFile('renamed.js', '', '', { newTooLarge: true }), 'same.txt': gitFile('same.txt', 'same', 'same') };
    answer('gitFile', args => diffs[args.path] || failed('git_failed', 'could not diff'));
    const page = await openGit();
    const row = title => page.rows().find(row => row.title === title);
    const area = () => $('.rssh-ws-diff-area', page.container);
    try {
      await settle();
      await clickOn(row('logo.png')); await settle();
      assert.deepEqual([text('.rssh-ws-diff p', page.container), $('.rssh-native-diff-block', page.container), text('.rssh-ws-diff-foot button', page.container)], [t('git.binary'), null, t('git.openFile')], 'binary: said, not drawn — and the file itself can still be opened');
      await clickOn(row('renamed.js')); await settle();
      assert.equal(text('.rssh-ws-diff p', page.container), t('git.tooLarge'), 'over the limit: said, not drawn in part');
      await clickOn(row('same.txt')); await settle();
      assert.equal(text('.rssh-ws-diff p', page.container), t('git.same'));
      answer('gitFile', () => failed('git_failed', 'could not diff')); await clickOn(row('same.txt')); await settle();
      assert.deepEqual([text('.rssh-ws-error > span', page.container), $('.rssh-ws-diff', page.container), $('.rssh-ws-error', area()) !== null, $('.rssh-ws-diff-foot button', page.container) !== null], [t('git.openFailed') + '： could not diff', null, true, true], 'the failure, and why, where the diff would be — in its area, with the way into the editor still at the foot');
      answer('gitFile', () => ({ ok: false }));
      await clickOn(row('same.txt')); await settle();
      assert.equal(text('.rssh-ws-error > span', page.container), t('git.openFailed') + '： Request failed', 'with no reason given, the usual words');
      // With a way to try again beside it, which reads that file's changes once more.
      answer('gitFile', () => gitFile('same.txt', 'same', 'same')); await clickOn(page.button(t('git.retry'))); await settle();
      assert.equal(text('.rssh-ws-diff p', page.container), t('git.same')); assert.equal($('.rssh-ws-error', page.container), null);
    } finally { await page.unmount(); }
  });

  // ---- A result opened in the file view ---------------------------------------------------------------------------

  // The files page with its three views, as the app mounts it; the Host answers a tree, files, searches and Git from tables.
  // `menus` is the app's context-menu service the page gets its bindings from; a test that looks at what a row's menu holds passes its own.
  async function openWorkspace({ files = {}, searches = {}, unreadable = [], git = {}, menus = createMenuService() } = {}) {
    answer('sessionFiles', args => args.action === 'read' ? (args.path in files ? readFile(args.path, files[args.path]) : failed('permission_denied', 'Permission denied')) : folderListing(args.path, ['src', ...Object.keys(files), ...unreadable]));
    answer('workspaceSearch', args => searches[args.query] || found());
    answer('gitStatus', () => git.status || { ok: true, unstaged: [], staged: [] });
    answer('gitFile', args => git.files?.[args.path] || failed('git_failed', 'could not diff'));
    const page = await mount(RemoteFilesSidebar, { sessionId: 's1', useTabInfo: () => ({ tab: { id: 'files', navigation: { revision: 1, params: {} } } }), useContextMenu: menus.useContextMenu });
    await settle();
    const tab = label => $$('[role="tab"]', page.container).find(button => button.textContent.trim() === label);
    const field = () => $('input.rssh-native-input', page.container);
    return { ...page, tab, field, menus,
      search: async query => { await clickOn(tab(t('files.view.search'))); await settle(); await typeInto(field(), query); await waitOutThePause(); await settle(); },
      enter: () => keyOn(field(), 'Enter'),
      view: () => $$('[role="tab"]', page.container).find(button => button.getAttribute('aria-selected') === 'true').textContent.trim(),
      editor: () => $('textarea.rssh-file-editor', page.container),
      marked: () => $$('.rssh-files-line-target', page.container),
      target: line => $('.rssh-files-code-line[data-line="' + line + '"]', page.container),
      lines: () => $$('.rssh-ws-line', page.container),
      selected: () => $$('.rssh-ws-line, .rssh-files-row', page.container).filter(row => row.getAttribute('data-selected') === 'true').map(row => row.title),
      rows: () => $$('.rssh-files-row', page.container),
      control: label => $$('button', page.container).find(button => button.getAttribute('aria-label') === label || button.textContent.trim() === label),
      toggle: label => $$('button.rssh-ws-toggle', page.container).find(button => button.textContent.trim() === label),
    };
  }

  test('a result opened from the search shows the file view with that file, brought to the line that was found: scrolled to and marked in a code preview, selected in a plain editor', async () => {
    const code = 'const one = 1;\nconst two = 2;\n// needle\nconst four = 4;\n';
    const page = await openWorkspace({ files: { 'src/app.js': code, 'notes.txt': 'alpha\nbeta needle\ngamma\n' }, searches: { needle: found(content('src/app.js', 3, 'needle'), content('notes.txt', 2, 'beta needle')) } });
    try {
      assert.equal(page.view(), t('files.view.files'));
      await page.search('needle');
      assert.equal(page.view(), t('files.view.search'));
      assert.equal(asked('sessionFiles').length, 1, 'searching reads no file');
      await page.enter();
      assert.equal(page.view(), t('files.view.files'), 'the file view is shown again');
      assert.deepEqual(asked('sessionFiles').find(args => args.action === 'read'), { sessionId: 's1', action: 'read', path: 'src/app.js' }, 'the file of the result is read');
      assert.deepEqual(asked('sessionFiles').filter(args => args.action === 'list').map(args => args.path), ['.', 'src'], 'and the folders on its way are opened and listed for the tree');
      // The tree shows the file where it is: its folder open, and the file the current row of the tree.
      assert.deepEqual(page.rows().map(row => [row.title, row.getAttribute('aria-expanded'), row.getAttribute('aria-current')]), [['src', 'true', null], ['src/app.js', null, 'page'], ['notes.txt', null, null]]);
      assert.ok($('.rssh-files-code-preview[data-language="javascript"]', page.container), 'as code');
      const target = page.target(3);
      assert.ok(target.classList.contains('rssh-files-line-target'), 'the line that was found is marked');
      assert.deepEqual(scrolledIntoView.find(([element]) => element === target), [target, { block: 'center' }], 'and brought into the middle of the view');
      assert.deepEqual(scrolledIntoView.find(([element]) => element === page.rows()[1]), [page.rows()[1], { block: 'nearest' }], 'and the file\u2019s row is brought into view in the tree');
      assert.equal(page.target(2).classList.contains('rssh-files-line-target'), false, 'only that line');
      // The mark goes away by itself.
      await settle(1900);
      assert.equal(page.marked().length, 0);
      // A result in a plain text file: the line is selected in the editor, which takes the focus.
      // Another file is open on the page meanwhile: the line is still brought into view once its own file is shown.
      assert.ok($('.rssh-files-code-preview', page.container), 'the code file is still what the file view shows');
      await page.search('needle'); await clickOn($$('.rssh-ws-line', page.container)[1]);
      assert.equal(page.view(), t('files.view.files'));
      assert.equal(page.editor().value, 'alpha\nbeta needle\ngamma\n');
      assert.deepEqual([page.editor().selectionStart, page.editor().selectionEnd], [6, 17], 'the line that was found is selected, to bring it into view');
      assert.equal(document.activeElement, page.editor());
      assert.equal(scrolledIntoView.filter(([, options]) => options.block === 'center').length, 1, 'a text area has no line elements to scroll: the one line brought into view is the code file\u2019s');
      assert.equal(page.marked().length, 0);
      assert.equal($('.rssh-files-feedback', page.container), null, 'nothing failed on the way');
    } finally { await page.unmount(); }
  });

  test('a result whose file cannot be read is said so over the listing and no line is kept waiting for whichever file is opened next; a changed file opened from the Git view opens without a line', async () => {
    const page = await openWorkspace({ files: { 'notes.txt': 'alpha\nbeta\ngamma\ndelta\nepsilon\n' }, searches: { lost: found(content('missing.txt', 5, 'lost')) }, unreadable: ['missing.txt'] });
    try {
      await page.search('lost');
      await page.enter();
      assert.equal(page.view(), t('files.view.files'), 'the file view is shown for it');
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's1', action: 'read', path: 'missing.txt' }, 'the file was asked for');
      await settle();
      assert.equal(text('.rssh-files-feedback > span', page.container), 'Permission denied', 'and that it could not be read is said');
      assert.equal(page.editor(), null, 'nothing is drawn as the file'); assert.ok($('.rssh-files-tree', page.container), 'the tree is what remains');
      // Another file opened by hand from the listing: no line of the file that could not be read is looked for in it.
      await clickOn($$('.rssh-files-row', page.container).find(row => row.title === 'notes.txt')); await settle();
      assert.equal(page.editor().value, 'alpha\nbeta\ngamma\ndelta\nepsilon\n');
      assert.deepEqual([page.editor().selectionStart, page.editor().selectionEnd], [0, 0], 'nothing is selected in it');
      // The only call to bring something into view is the tree\u2019s, for the row of the file opened; no line was looked for.
      assert.deepEqual(scrolledIntoView.map(([element, options]) => [element.title, options]), [['notes.txt', { block: 'nearest' }]]); assert.equal(page.marked().length, 0);
      // From the Git view, a changed file opens in the file view with no line named.
      answer('gitStatus', { ok: true, unstaged: [{ path: 'notes.txt', status: 'modified', additions: 1, deletions: 0 }], staged: [] });
      answer('gitFile', () => gitFile('notes.txt', 'alpha\n', 'alpha\nbeta\n'));
      await clickOn(page.tab(t('files.view.git'))); await settle();
      await clickOn($$('.rssh-files-row', page.container)[0]); await settle();
      await clickOn(page.control(t('git.openFile')));
      assert.equal(page.view(), t('files.view.files'));
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's1', action: 'read', path: 'notes.txt' });
      assert.equal(page.editor().value, 'alpha\nbeta\ngamma\ndelta\nepsilon\n');
      assert.deepEqual([page.editor().selectionStart, page.editor().selectionEnd], [0, 0], 'no line was named, so none is selected');
      assert.equal($('.rssh-files-marks[data-list="unstaged"]', page.rows().find(row => row.title === 'notes.txt'))?.textContent, '修改+1−0', 'and in the tree the file shows what Git reported of it, the report having been read');
      assert.equal($('.rssh-files-marks', page.rows().find(row => row.title === 'missing.txt')), null, 'while a file Git did not report shows nothing');
    } finally { await page.unmount(); }
  });

  test('a result whose line the file no longer has — the file changed after the search — opens the file and selects nothing that is not there', async () => {
    const page = await openWorkspace({ files: { 'notes.txt': 'alpha\nbeta\n' }, searches: { beta: found(content('notes.txt', 40, 'beta')) } });
    try {
      await page.search('beta');
      await clickOn($$('.rssh-ws-line', page.container)[0]); await settle();
      assert.equal(page.view(), t('files.view.files'));
      assert.equal(page.editor().value, 'alpha\nbeta\n', 'the file is shown as the Host read it');
      const [start, end] = [page.editor().selectionStart, page.editor().selectionEnd];
      assert.equal(start, end, 'nothing is selected: the file ends before the line that was found');
      assert.equal(start, 'alpha\nbeta\n'.length, 'the writing position is at the end of what is there');
      assert.equal(document.activeElement, page.editor(), 'and the editor has taken the focus');
      assert.equal($('.rssh-files-feedback', page.container), null, 'nothing failed on the way');
    } finally { await page.unmount(); }
  });
  // ---- Coming back to a view ----------------------------------------------------------------------------------------
  // What each view keeps is kept by the page, above the views (useWorkspaceViews, src/client/files.js), so it is looked at
  // through the page: a view is left for another, and returned to.

  test('coming back to the search from a file shows it as it was left — the text and the choices, what was found, the result selected and where the list was scrolled — and asks nothing again', async () => {
    const page = await openWorkspace({ files: { 'src/a.js': 'one\ntwo needle\nthree\nfour needle\nfive\n', 'docs/b.md': 'needle here\n' },
      searches: { needle: found(content('src/a.js', 2, 'two needle'), content('src/a.js', 4, 'four needle'), content('docs/b.md', 1, 'needle here')) } });
    try {
      await page.search('needle');
      assert.equal(page.lines().length, 3);
      await keyOn(page.field(), 'ArrowDown');
      assert.deepEqual(page.selected(), ['four needle']);
      // The person scrolls the list; where it is left is where it is found again.
      const list = $('.rssh-ws-results', page.container);
      list.scrollTop = 137; await use(list, new window.Event('scroll', { bubbles: true }));
      await page.enter();
      assert.equal(page.view(), t('files.view.files'), 'Enter opened the result selected: the file view is shown');
      await settle();
      await clickOn(page.tab(t('files.view.search'))); await settle();
      assert.equal(page.view(), t('files.view.search'));
      assert.equal(page.field().value, 'needle', 'the text as it was typed');
      assert.equal(page.toggle(t('search.content')).getAttribute('aria-pressed'), 'true', 'and the choices as they were made');
      assert.deepEqual(page.lines().map(line => line.title), ['two needle', 'four needle', 'needle here'], 'what was found');
      assert.deepEqual(page.selected(), ['four needle'], 'the result selected');
      assert.equal($('.rssh-ws-results', page.container).scrollTop, 137, 'and where the list was left');
      assert.equal(asked('workspaceSearch').length, 1, 'nothing is asked again: the answer on hand answers the search as it stands');
      assert.equal(text('.rssh-ws-summary', page.container), t('search.summary', { matches: 3, files: 2 }));
      // Enter opens the result selected, as it would have before leaving.
      await page.enter(); await settle();
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's1', action: 'read', path: 'src/a.js' }, 'the file of that result');
      assert.deepEqual(scrolledIntoView.at(-1), [page.target(4), { block: 'center' }], 'brought to the line of that result');
    } finally { await page.unmount(); }
  });

  test('a search left before its answer came is asked for again on coming back, and the answer to the request that was cancelled is not shown over it; a search that failed is left as it was, with its reason', async () => {
    const page = await openWorkspace({ files: { 'a.txt': 'needle\n' }, searches: { needle: found(content('a.txt', 1, 'needle')) } });
    try {
      await page.search('needle');
      const before = asked('workspaceSearch').length;
      const late = deferred(); answer('workspaceSearch', () => late.promise);
      await typeInto(page.field(), 'needles'); await waitOutThePause();
      assert.equal(asked('workspaceSearch').length, before + 1, 'asked for');
      // The person goes to the file view before its answer comes.
      await clickOn(page.tab(t('files.view.files'))); await settle();
      assert.equal(requests.at(-1).signal.aborted, true, 'the request is cancelled with the view');
      answer('workspaceSearch', found(content('a.txt', 2, 'needles here')));
      await clickOn(page.tab(t('files.view.search'))); await settle();
      assert.equal(page.field().value, 'needles');
      assert.deepEqual(asked('workspaceSearch').at(-1), { sessionId: 's1', query: 'needles', kind: 'content', caseSensitive: false }, 'asked for again at once: no answer on hand is an answer to it');
      late.resolve(found(content('a.txt', 1, 'needle'))); await settle();
      assert.deepEqual(page.lines().map(line => line.title), ['needles here'], 'and what the cancelled request found is not shown over it');
      // A search that failed is as it was on coming back — its reason is still said — and is not asked for again on its own.
      answer('workspaceSearch', () => ({ ok: false, error: { code: 'rg_failed', message: 'ripgrep is not installed on the host' } }));
      await typeInto(page.field(), 'again'); await waitOutThePause();
      const reason = t('search.failed') + '： ripgrep is not installed on the host';
      assert.equal(text('.rssh-ws-error > span', page.container), reason);
      const soFar = asked('workspaceSearch').length;
      await clickOn(page.tab(t('files.view.files'))); await settle(); await clickOn(page.tab(t('files.view.search'))); await settle();
      assert.deepEqual([text('.rssh-ws-error > span', page.container), asked('workspaceSearch').length], [reason, soFar], 'the failure and its reason are still there, with the way to try again');
      assert.equal($$('button', page.container).some(button => button.textContent.trim() === t('search.retry')), true);
    } finally { await page.unmount(); }
  });

  test('coming back to the Git changes from the editor shows what Git reported, the file selected in it and its diff as they were; the status is read again only when asked', async () => {
    const page = await openWorkspace({ files: { 'src/app.js': 'const one = 2;\n' },
      git: { status: { ok: true, branch: 'feature/search', unstaged: [{ path: 'src/app.js', status: 'modified', additions: 1, deletions: 0 }], staged: [] }, files: { 'src/app.js': gitFile('src/app.js', 'const one = 1;\n', 'const one = 2;\n') } } });
    try {
      await clickOn(page.tab(t('files.view.git'))); await settle();
      await clickOn(page.rows()[0]); await settle();
      assert.equal(text('.rssh-ws-diff', page.container).includes('const one = 2;'), true, 'the diff of the file selected');
      // To the editor, and back.
      await clickOn(page.control(t('git.openFile')));
      assert.equal(page.view(), t('files.view.files')); await settle();
      await clickOn(page.tab(t('files.view.git'))); await settle();
      assert.deepEqual([asked('gitStatus').length, asked('gitFile').length], [1, 1], 'neither the status nor the diff is read again for coming back');
      assert.deepEqual(page.rows().map(row => [row.title, row.getAttribute('data-selected')]), [['src/app.js', 'true']], 'the file selected in the list, as it was');
      assert.equal(text('.rssh-ws-diff', page.container).includes('const one = 2;'), true, 'and its diff, still open');
      assert.equal(text('.rssh-ws-summary', page.container), t('git.branch', { branch: 'feature/search' }));
      // Asked for: read again; the file, which Git still reports, stays selected and its changes are read against the report on hand.
      await clickOn(page.control(t('git.refresh'))); await settle();
      assert.deepEqual([asked('gitStatus').length, page.rows().map(row => [row.title, row.getAttribute('data-selected')]), asked('gitFile').length, $$('.rssh-native-read-content', $('.rssh-ws-diff', page.container)).map(line => line.textContent).filter(Boolean).join('|')], [2, [['src/app.js', 'true']], 2, 'const one = 1;|const one = 2;'], 'read again: what Git reported, the file still selected, its changes read once more');
    } finally { await page.unmount(); }
  });

  test('a diff whose answer had not come when the person left the Git changes is read again on coming back, and the answer to the read before is not shown over it', async () => {
    const slow = deferred();
    const page = await openWorkspace({ files: { 'a.txt': 'x\n' }, git: { status: { ok: true, unstaged: [{ path: 'a.txt', status: 'modified', additions: 1, deletions: 0 }], staged: [] } } });
    try {
      answer('gitFile', () => slow.promise);
      await clickOn(page.tab(t('files.view.git'))); await settle();
      await clickOn(page.rows()[0]); await settle();
      assert.deepEqual([asked('gitFile').length, $('.rssh-ws-diff', page.container) !== null], [1, false], 'nothing is drawn as the diff before its answer');
      await clickOn(page.tab(t('files.view.files'))); await settle();
      answer('gitFile', () => gitFile('a.txt', 'x\n', 'x\ny\n'));
      await clickOn(page.tab(t('files.view.git'))); await settle();
      assert.equal(asked('gitFile').length, 2, 'read again on coming back');
      assert.match(text('.rssh-native-diff-line[data-kind="add"]', page.container), /y$/, 'and shown from the answer that came: the line it says was added');
      slow.resolve(gitFile('a.txt', 'x\n', 'STALE\n')); await settle();
      assert.equal(text('.rssh-ws-diff', page.container).includes('STALE'), false, 'not from the answer to the read that was left behind');
    } finally { await page.unmount(); }
  });

  test('a result that names the file whose unsaved edits are on the page brings that file to its line as it is: nothing is read again, the edit stays, and nothing is said against it', async () => {
    const page = await openWorkspace({ files: { 'notes.txt': 'alpha\nbeta\n' }, searches: { beta: found(content('notes.txt', 2, 'beta')) } });
    try {
      await clickOn($$('.rssh-files-row', page.container).find(row => row.title === 'notes.txt')); await settle();
      await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(page.editor(), 'alpha\nbeta\nedited'); page.editor().dispatchEvent(new window.Event('input', { bubbles: true })); });
      const reads = asked('sessionFiles').length;
      await page.search('beta'); await page.enter(); await settle();
      assert.equal(page.view(), t('files.view.files'));
      assert.deepEqual([asked('sessionFiles').length, page.editor().value, text('.rssh-files-feedback > span', page.container), text('.rssh-files-dirty', page.container)], [reads, 'alpha\nbeta\nedited', '', t('files.modified')], 'the file as it is on the page, edit and all: not read again');
      const [start, end] = [page.editor().selectionStart, page.editor().selectionEnd];
      assert.deepEqual([page.editor().value.slice(start, end), start], ['beta', 'alpha\n'.length], 'and brought to the line that was found');
    } finally { await page.unmount(); }
  });

  test('nothing of the search or the Git changes outlives the conversation: for another conversation the page has nothing asked, answered or selected', async () => {
    const page = await openWorkspace({ files: { 'a.txt': 'needle\n' }, searches: { needle: found(content('a.txt', 1, 'needle')) },
      git: { status: { ok: true, unstaged: [{ path: 'a.txt', status: 'modified', additions: 1, deletions: 0 }], staged: [] }, files: { 'a.txt': gitFile('a.txt', 'needle\n', 'needle\nmore\n') } } });
    try {
      await page.search('needle');
      await clickOn(page.tab(t('files.view.git'))); await settle(); await clickOn(page.rows()[0]); await settle();
      assert.equal($('.rssh-ws-diff', page.container) !== null, true);
      const searches = asked('workspaceSearch').length;
      // The tab moves to another conversation while its Git changes are shown; the status of that conversation takes a moment to come.
      const theirs = deferred(); answer('gitStatus', () => theirs.promise);
      await page.rerender(RemoteFilesSidebar, { sessionId: 's2', useTabInfo: () => ({ tab: { id: 'files', navigation: { revision: 1, params: {} } } }), useContextMenu: createMenuService().useContextMenu }); await settle();
      assert.deepEqual([asked('gitStatus').at(-1), asked('gitStatus').length], [{ sessionId: 's2' }, 2], 'the status of the new conversation is what is read now');
      assert.deepEqual([$('.rssh-files-row', page.container) !== null, $('.rssh-ws-when', page.container) !== null, $('.rssh-ws-diff', page.container) !== null], [false, false, false],
        'and nothing of the conversation before is shown while it is read: no list, no moment of a report, no diff');
      theirs.resolve({ ok: true, unstaged: [{ path: 'a.txt', status: 'modified', additions: 1, deletions: 0 }], staged: [] }); await settle();
      assert.deepEqual([page.rows().map(row => row.getAttribute('data-selected')), $('.rssh-ws-diff', page.container) !== null, asked('gitFile').length], [['false'], false, 1],
        'what it reported is listed with nothing selected, and no diff of the conversation before is open');
      assert.equal(text('.rssh-ws-when', page.container), t('git.readAt', { ago: t('header.justNow') }), 'and the moment said is that of this conversation\u2019s report');
      await clickOn(page.tab(t('files.view.search'))); await settle();
      assert.deepEqual([page.field().value, page.lines().length, asked('workspaceSearch').length], ['', 0, searches], 'the search starts over, and asks nothing on its own');
    } finally { await page.unmount(); }
  });

  test('the heading of the Git changes says when the report on hand was read, in words of how long ago; the words follow the clock at the heading\u2019s next look, and nothing is said while no report is kept', async context => {
    // The clock is moved by hand: the page reads it, and its heading looks again every quarter minute.
    context.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.UTC(2026, 11, 10, 3, 0, 0) });
    const at = Date.now();
    const first = deferred(); answer('gitStatus', () => first.promise);
    const page = await openGit();
    try {
      assert.equal($('.rssh-ws-when', page.container), null, 'nothing is said while the first read is under way');
      first.resolve({ ok: true, unstaged: [], staged: [], branch: 'main' }); await settle();
      const when = () => $('.rssh-ws-when', page.container);
      assert.equal(when().textContent, t('git.readAt', { ago: t('header.justNow') }), 'the moment the answer came, by the page\u2019s clock');
      assert.equal(when().title, t('git.readAtFull', { time: moment(at, Date.now()) }), 'and the moment itself, for whoever rests on the words');
      // Three minutes pass without the heading looking again: its words wait for its next look.
      context.mock.timers.setTime(at + 3 * 60000);
      assert.equal(when().textContent, t('git.readAt', { ago: t('header.justNow') }), 'not before the heading looks again');
      await act(async () => { context.mock.timers.tick(15000); await sleep(5); });
      assert.equal(when().textContent, t('git.readAt', { ago: t('header.minutesAgo', { count: 3 }) }), 'three minutes on, at the next look');
      // Read again on request: the moment of the new answer is the one said, not that of the report it replaced.
      context.mock.timers.setTime(at + 20 * 60000);
      await clickOn(page.button(t('git.refresh'))); await settle();
      assert.equal(when().textContent, t('git.readAt', { ago: t('header.justNow') }), 'a report read again is dated by the moment its answer came');
      assert.equal(when().title, t('git.readAtFull', { time: moment(at + 20 * 60000, Date.now()) }));
    } finally { await page.unmount(); }
  });
  // ---- The menu of a path, on the rows of the search and of the Git view -----------------------------------------------------------------

  test('every row the search shows has the menu of its file — a file found by its name, the file that heads the lines found in its content, and each of those lines — naming the file as the search reported it, for the conversation and the tab it is shown in', async () => {
    const page = await openWorkspace({ files: { 'src/a.js': 'one\nneedle\n', 'docs/b.md': 'needle\n' }, searches: { needle: found(content('src/a.js', 2, 'needle'), content('docs/b.md', 1, 'the needle')) } });
    // (The tab named is the app's tab that shows the page, here the one holding all three views.)
    const of = path => ({ kind: 'remote-workspace-path', value: { sessionId: 's1', tab: 'files', path, entry: 'file', changes: [] } });
    try {
      // Found by content: a file heads the lines found in it.
      await page.search('needle');
      const headings = $$('.rssh-ws-results > div .rssh-files-row', page.container);
      assert.deepEqual(headings.map(row => row.title), ['src/a.js', 'docs/b.md']);
      assert.deepEqual([page.menus.opened.length, await targetOf(page.menus, headings[0]), await targetOf(page.menus, page.lines()[0]), await targetOf(page.menus, page.lines()[1])],
        [0, of('src/a.js'), of('src/a.js'), of('docs/b.md')], 'a line\u2019s row has the menu of its file: it is the file that is copied, referenced and asked about');
      // Found by name: each file is a row of its own.
      answer('workspaceSearch', found(content('docs/b.md', undefined, undefined)));
      await clickOn(page.toggle(t('search.names'))); await settle();
      assert.deepEqual([page.rows().map(row => row.title), (await targetOf(page.menus, page.rows()[0])).value.path, page.menus.opened.at(-1).point], [['docs/b.md'], 'docs/b.md', { x: 10, y: 20 }]);
    } finally { await page.unmount(); }
  });

  test('every row of the Git view has the menu of its path as Git reported it: a change carries what Git said of it in each list — its status there, and each count where Git counted it — and the row standing for the files uploaded to the conversation is a folder; the menu\u2019s way into the editor opens the file in the view below the tree', async () => {
    const page = await openWorkspace({ files: { 'src/app.js': 'one\ntwo\n', 'notes/new.txt': 'new\n', 'gone.txt': '' },
      git: { status: { ok: true, branch: 'main', unstaged: [{ path: 'src/app.js', status: 'modified', additions: 3, deletions: 1 }, { path: 'notes/new.txt', status: 'untracked' }, { path: 'gone.txt', status: 'deleted' }, { path: '.dsh-attachments/shot.png', status: 'untracked' }],
        staged: [{ path: 'src/app.js', status: 'added', additions: 12 }] } } });
    const rowOf = path => page.rows().find(row => row.title === path);
    try {
      await clickOn(page.tab(t('files.view.git'))); await settle();
      // The files uploaded to the conversation stand as one folder.
      assert.deepEqual(await targetOf(page.menus, rowOf('.dsh-attachments/')), { kind: 'remote-workspace-path', value: { sessionId: 's1', tab: 'files', path: '.dsh-attachments/', entry: 'directory', changes: [] } });
      // A change in both lists: what Git said of it in each.
      const both = await targetOf(page.menus, rowOf('src/app.js'));
      assert.deepEqual(both, { kind: 'remote-workspace-path', value: { sessionId: 's1', tab: 'files', path: 'src/app.js', entry: 'change', changes: [{ list: 'unstaged', status: 'modified', additions: 3, deletions: 1 }, { list: 'staged', status: 'added', additions: 12 }] } });
      assert.deepEqual((await targetOf(page.menus, rowOf('notes/new.txt'))).value.changes, [{ list: 'unstaged', status: 'untracked' }], 'no count is carried that Git did not give');
      assert.deepEqual((await targetOf(page.menus, rowOf('gone.txt'))).value.changes, [{ list: 'unstaged', status: 'deleted' }]);
      // What the menu offers follows: a change that is gone has no way into the editor; one that is there has.
      const items = async path => { await rightClickOn(rowOf(path)); const { target } = page.menus.opened.at(-1); return pathMenuActions(target, { t: locale.t, page: pathMenuPage(target), notify: page.menus.notify }); };
      assert.deepEqual([(await items('gone.txt')).map(item => item.id), (await items('src/app.js')).map(item => item.id)], [['copyPath', 'copyRelativePath', 'reference'], ['open', 'copyPath', 'copyRelativePath', 'reference']]);
      // The way into the editor is the one under the diff: the file is opened in the view below the tree, and nothing is staged or committed.
      const askedBefore = asked('gitStatus').length;
      await act(async () => { await page.menus.choose((await items('notes/new.txt'))[0]); }); await settle();
      assert.deepEqual([page.view(), asked('sessionFiles').filter(args => args.action === 'read').at(-1), page.editor().value, asked('gitStatus').length - askedBefore],
        [t('files.view.files'), { sessionId: 's1', action: 'read', path: 'notes/new.txt' }, 'new\n', 0]);
      assert.deepEqual([...new Set(requests.map(request => request.method))].filter(method => /^git/.test(method)).sort(), ['gitStatus'], 'the Host is asked nothing of Git but the status it was asked for to draw the view');
    } finally { await page.unmount(); }
  });
}
