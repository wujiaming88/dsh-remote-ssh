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

if (!installed || !uiDeps) {
  test('the search in a remote workspace and its Git changes are used as a person uses them, rendered into a page', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs DSH_NODE_EXECUTABLE (the DSH\'s Electron) and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 300000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  const requireDeps = createRequire(join(uiDeps, 'package.json'));
  const { JSDOM } = requireDeps('jsdom');
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/' });
  // What a React root and the plugin's controls read from the page.
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDialogElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'CustomEvent', 'MutationObserver', 'getComputedStyle']) {
    if (dom.window[key] !== undefined) Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  }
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
  const { RemoteFilesSidebar } = await import('../src/client/files.js');
  const { messages: fileMessages } = await import('../src/client/files.js');
  const { messages: searchMessages } = await import('../src/client/files-search.js');
  const { messages: gitMessages } = await import('../src/client/files-git.js');
  // The plugin's words as the app shows them in Chinese, from the shipped tables; what is looked at is structure and behaviour.
  const { default: baseMessages } = await import('../src/client/zh.js');
  const table = { ...baseMessages, ...fileMessages.zh, ...searchMessages.zh, ...gitMessages.zh };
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
  const readFile = (path, content) => ({ ok: true, remotePath: '/home/me/proj/' + path, content, version: 'sha256:1', size: content.length });

  // ---- WorkspaceSearch --------------------------------------------------------------------------------------------

  async function openSearch(props = {}) {
    const opened = [];
    const page = await mount(WorkspaceSearch, { sessionId: 's1', onOpen: result => opened.push(result), ...props });
    const field = () => $('input.rssh-native-input', page.container);
    return { ...page, opened, field,
      root: () => $('.rssh-ws[aria-label="' + t('search.title') + '"]', page.container),
      summary: () => text('.rssh-ws-summary', page.container),
      alert: () => $('.rssh-ws-error', page.container)?.textContent ?? '',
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
      assert.equal(page.alert(), ''); assert.equal(page.note(), t('search.rules'), 'how the search works is said beside its results, and nothing of "none" or "failed"');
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
      assert.equal(page.alert(), t('search.failed') + '：' + 'ripgrep is not installed on the host', 'with the host\u2019s reason');
      assert.equal(page.note(), '', 'a failed search is not one that found nothing');
      assert.equal(page.root().getAttribute('aria-busy'), 'false');
      answer('workspaceSearch', found(content('a.txt', 1, 'quiet')));
      await typeInto(page.field(), 'quiet'); await waitOutThePause();
      assert.equal(page.alert(), ''); assert.equal(page.lines().length, 1, 'searching again replaces the failure');
    } finally { await page.unmount(); }
  });

  test('Enter opens the result that is selected, the arrow keys move the selection and stop at the ends, a click opens that line, and the pointer selects a row it passes', async () => {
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
      // A click opens the line clicked, wherever the selection was: the pointer is over a row before it can be clicked, and that selects it.
      await use(page.lines()[2], new window.MouseEvent('mouseover', { bubbles: true }));
      await clickOn(page.lines()[2]);
      assert.deepEqual(page.opened.at(-1), { path: 'docs/b.md', line: 1 });
      assert.equal(page.lines()[2].getAttribute('aria-selected'), 'true', 'and that is the row selected now');
      await use(page.lines()[1], new window.MouseEvent('mouseover', { bubbles: true }));
      assert.deepEqual(page.selected(), ['second'], 'the pointer selects the row it passes');
      await keyOn(page.field(), 'Enter');
      assert.deepEqual(page.opened.at(-1), { path: 'src/a.js', line: 9 }, 'and Enter opens what the pointer selected');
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
      assert.ok(page.note().includes(t('search.resultsTruncated', { count: 2 })), 'the cut is disclosed, with how many are shown');
      assert.ok(page.note().includes(t('search.rules')));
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
    const page = await mount(WorkspaceGit, { sessionId: 's1', onOpen: result => opened.push(result), ...props });
    const root = () => $('.rssh-ws', page.container);
    return { ...page, opened, root,
      rows: () => $$('.rssh-files-row', page.container),
      tabs: () => $$('[role="tab"]', page.container),
      tab: label => $$('[role="tab"]', page.container).find(button => button.textContent.trim().startsWith(label)),
      summary: () => text('.rssh-ws-summary', page.container),
      notes: () => $$('.rssh-ws-note', page.container).map(note => note.textContent).join(' | '),
      button: label => $$('button', page.container).find(button => button.textContent.trim() === label || button.getAttribute('aria-label') === label),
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
      assert.ok($('.rssh-ws-note svg.rssh-native-spinner', page.container));
      pending.resolve({ ok: false, error: { code: 'not_git_repository', message: 'not a repository' } }); await settle();
      assert.equal(page.root().getAttribute('aria-busy'), null);
      assert.equal(text('.rssh-ws-summary', page.container), t('git.notRepository'));
      assert.equal(page.tabs().length, 0, 'outside a repository there are no lists to switch between');
      assert.equal(page.button(t('git.refresh')).disabled, false);
      answer('gitStatus', () => failed('git_failed', 'git exited with 128')); await clickOn(page.button(t('git.refresh'))); await settle();
      const alert = $('.rssh-ws-summary[role="alert"]', page.container);
      assert.equal(alert.textContent, t('git.failed') + '：' + 'git exited with 128', 'the failure, and why');
      assert.equal(asked('gitStatus').length, 2);
      answer('gitStatus', { ok: true, unstaged: [], staged: [], branch: '' }); await clickOn(page.button(t('git.refresh'))); await settle();
      assert.equal($('.rssh-ws-summary[role="alert"]', page.container), null);
      assert.equal(text('.rssh-ws-summary', page.container), '', 'no branch reported: none named');
    } finally { await page.unmount(); }
  });

  test('what Git says about each file is listed — not staged and staged, with how much changed where Git counted it — and a file\u2019s changes open at a click as a diff, or are said to be binary, too large or the same', async () => {
    answer('gitStatus', { ok: true, branch: 'feature/search', unstaged: [
      { path: 'src/a.js', status: 'modified', additions: 3, deletions: 1 },
      { path: 'renamed.js', status: 'renamed', from: 'old-name.js' },
      { path: 'logo.png', status: 'modified', binary: true },
      { path: 'gone.txt', status: 'deleted', additions: 0, deletions: 12 },
    ], staged: [{ path: 'new.txt', status: 'added' }] });
    const diffs = { 'src/a.js': gitFile('src/a.js', 'const a = 1;\nconst b = 2;', 'const a = 1;\nconst c = 2;\nconst d = 3;\nconst e = 4;') };
    answer('gitFile', args => diffs[args.path] || failed('git_failed', 'could not diff'));
    const page = await openGit();
    try {
      await settle();
      assert.equal(page.root().getAttribute('aria-label'), t('git.title'));
      assert.deepEqual(page.tabs().map(tab => [tab.textContent.trim(), tab.getAttribute('aria-selected')]), [[t('git.unstaged') + ' 4', 'true'], [t('git.staged') + ' 1', 'false']], 'each list with how many files are in it');
      assert.equal(page.summary(), t('git.branch', { branch: 'feature/search' }));
      assert.ok(page.notes().includes(t('git.readOnly')), 'and that nothing is staged or committed here');
      assert.deepEqual(page.rows().map(row => [row.title, text('.rssh-ws-detail', row) || '', text('.rssh-ws-added', row) || '', text('.rssh-ws-deleted', row) || '', text('.rssh-ws-state', row)]), [
        ['src/a.js', '', '+3', '−1', t('git.status.modified')],
        ['renamed.js', t('git.renamedFrom', { from: 'old-name.js' }), '', '', t('git.status.renamed')],
        ['logo.png', t('git.binary'), '', '', t('git.status.modified')],
        ['gone.txt', '', '+0', '−12', t('git.status.deleted')],
      ], 'what happened to each file, and how much of it where Git could count');
      assert.equal(text('.rssh-file-type-icon svg text', page.rows()[0]), 'JS', 'each with the mark of its type');
      assert.equal($('.rssh-ws-error', page.container), null); assert.equal($('.rssh-ws-diff', page.container), null, 'no file is open yet');

      // A file's changes open at a click, read from the Host for the list it is in.
      const reading = deferred(); answer('gitFile', () => reading.promise);
      await clickOn(page.rows()[0]);
      assert.deepEqual(asked('gitFile').at(-1), { sessionId: 's1', path: 'src/a.js', staged: false });
      assert.equal(page.rows()[0].getAttribute('data-selected'), 'true');
      assert.equal($('.rssh-ws-results + p[role="status"] svg.rssh-native-spinner', page.container)?.getAttribute('data-state'), 'ongoing', 'that the changes are being read');
      assert.equal($('.rssh-ws-diff', page.container), null, 'and nothing is drawn as the diff before they are');
      reading.resolve(diffs['src/a.js']); await settle();
      answer('gitFile', args => diffs[args.path] || failed('git_failed', 'could not diff'));
      const diff = $('.rssh-ws-diff', page.container);
      assert.ok(diff.querySelector('.rssh-native-diff-block[data-diff]'), 'the changes as a diff');
      assert.deepEqual($$('.rssh-native-diff-line', diff).map(line => [line.getAttribute('data-kind'), text('.rssh-native-read-content', line)]), [['context', 'const a = 1;'], ['remove', 'const b = 2;'], ['add', 'const c = 2;'], ['add', 'const d = 3;'], ['add', 'const e = 4;']]);
      assert.equal(text('.rssh-native-text-status', diff), '+3 / −1', 'with how much was added and removed');
      assert.ok($('.rssh-ws-diff > div > button', diff), 'and a way to open the file itself');
      assert.equal(text('.rssh-ws-diff > div > button', diff), t('git.openFile'));
      await clickOn($('.rssh-ws-diff > div > button', diff));
      assert.deepEqual(page.opened, [{ path: 'src/a.js' }], 'opened without a line: Git named none');

      // Binary, too large, the same as before, and one that could not be read.
      diffs['logo.png'] = gitFile('logo.png', '', '', { oldBinary: true, newBinary: true });
      await clickOn(page.rows()[2]); await settle();
      assert.equal(text('.rssh-ws-diff p', page.container), t('git.binary')); assert.equal($('.rssh-native-diff-block', page.container), null);
      diffs['renamed.js'] = gitFile('renamed.js', '', '', { newTooLarge: true });
      await clickOn(page.rows()[1]); await settle();
      assert.equal(text('.rssh-ws-diff p', page.container), t('git.tooLarge'), 'over the limit: said, not drawn in part');
      diffs['gone.txt'] = gitFile('gone.txt', 'same', 'same');
      await clickOn(page.rows()[3]); await settle();
      assert.equal(text('.rssh-ws-diff p', page.container), t('git.same'));
      await clickOn(page.rows()[3]); await settle();
      answer('gitFile', () => failed('git_failed', 'could not diff')); await clickOn(page.rows()[3]); await settle();
      assert.equal(text('.rssh-ws-error', page.container), t('git.openFailed') + '：' + 'could not diff', 'the failure, and why, where the diff would be');
      assert.equal($('.rssh-ws-diff', page.container), null);
      answer('gitFile', () => ({ ok: false }));
      await clickOn(page.rows()[3]); await settle();
      assert.equal(text('.rssh-ws-error', page.container), t('git.openFailed') + '：' + 'Request failed', 'with no reason given, the usual words');

      // The staged list: its own files, read as staged, and the open diff of the other list is not kept.
      await clickOn(page.tab(t('git.staged'))); await settle();
      assert.equal(page.tab(t('git.staged')).getAttribute('aria-selected'), 'true');
      assert.deepEqual(page.rows().map(row => row.title), ['new.txt']); assert.equal(text('.rssh-ws-state', page.rows()[0]), t('git.status.added'));
      assert.equal($('.rssh-ws-diff', page.container), null); assert.equal($('.rssh-ws-error', page.container), null, 'the other list\u2019s open file is closed with the list');
      answer('gitFile', () => gitFile('new.txt', '', 'added'));
      await clickOn(page.rows()[0]); await settle();
      assert.deepEqual(asked('gitFile').at(-1), { sessionId: 's1', path: 'new.txt', staged: true }, 'read as what is staged');
      assert.deepEqual($$('.rssh-native-diff-line', page.container).map(line => line.getAttribute('data-kind')), ['add']);
      // The same list again is not a change.
      const count = asked('gitStatus').length;
      await clickOn(page.tab(t('git.staged'))); await settle();
      assert.equal($('.rssh-ws-diff', page.container) != null, true, 'the open diff stays'); assert.equal(asked('gitStatus').length, count);
      // Refreshing reads the status again, and closes what was open.
      await clickOn(page.button(t('git.refresh'))); await settle();
      assert.equal(asked('gitStatus').length, count + 1); assert.equal($('.rssh-ws-diff', page.container), null);
      assert.equal(page.tab(t('git.staged')).getAttribute('aria-selected'), 'true', 'the list the person was looking at stays the one shown');
      assert.deepEqual(page.rows().map(row => row.title), ['new.txt'], 'read again');
    } finally { await page.unmount(); }
    // A list with nothing in it says so.
    answer('gitStatus', { ok: true, unstaged: [], staged: [] });
    const empty = await openGit();
    try {
      await settle();
      assert.equal(empty.notes(), t('git.readOnly') + ' | ' + t('git.none'), 'a repository with nothing changed: the list says so, and stays read-only');
      assert.equal(empty.summary(), ''); assert.equal(empty.tab(t('git.unstaged')).textContent.trim(), t('git.unstaged') + ' 0');
    } finally { await empty.unmount(); }
    // A status whose kind is not known is listed as changed, not dropped.
    answer('gitStatus', { ok: true, unstaged: [{ path: 'odd.bin', status: 'future-kind' }], staged: [] });
    const odd = await openGit();
    try {
      await settle();
      assert.deepEqual(odd.rows().map(row => [row.title, text('.rssh-ws-state', row)]), [['odd.bin', t('git.status.modified')]]);
      assert.equal($('.rssh-ws-counts', odd.container), null, 'and no counts, as none were given');
    } finally { await odd.unmount(); }
  });

  test('a Git answer that arrives after the person has moved on is not shown: a status read for the conversation the tab showed before, and the changes of a file that is no longer the one selected', async () => {
    const slow = deferred(), fresh = deferred(); let asks = 0;
    answer('gitStatus', () => (++asks === 1 ? slow.promise : fresh.promise));
    const page = await openGit();
    try {
      // The tab moves to another conversation while the status of the first is still being read.
      await page.rerender(WorkspaceGit, { sessionId: 's2', onOpen: () => {} });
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

  // ---- A result opened in the file view ---------------------------------------------------------------------------

  // The files page with its three views, as the app mounts it; the Host answers a tree, files and searches from tables.
  async function openWorkspace({ files = {}, searches = {}, unreadable = [] } = {}) {
    answer('sessionFiles', args => args.action === 'read' ? (args.path in files ? readFile(args.path, files[args.path]) : failed('permission_denied', 'Permission denied')) : listing([entry('src', 'directory'), ...[...Object.keys(files), ...unreadable].filter(path => !path.includes('/')).map(name => entry(name, 'file', 10))]));
    answer('workspaceSearch', args => searches[args.query] || found());
    const page = await mount(RemoteFilesSidebar, { sessionId: 's1', useTabInfo: () => ({ tab: { id: 'files', navigation: { revision: 1, params: {} } } }) });
    await settle();
    const tab = label => $$('[role="tab"]', page.container).find(button => button.textContent.trim() === label);
    const field = () => $('input.rssh-native-input', page.container);
    return { ...page, tab, field,
      search: async query => { await clickOn(tab(t('files.view.search'))); await settle(); await typeInto(field(), query); await waitOutThePause(); await settle(); },
      enter: () => keyOn(field(), 'Enter'),
      view: () => $$('[role="tab"]', page.container).find(button => button.getAttribute('aria-selected') === 'true').textContent.trim(),
      editor: () => $('textarea.rssh-file-editor', page.container),
      marked: () => $$('.rssh-files-line-target', page.container),
      target: line => $('.rssh-files-code-line[data-line="' + line + '"]', page.container),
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
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's1', action: 'read', path: 'src/app.js' }, 'the file of the result is read');
      assert.ok($('.rssh-files-code-preview[data-language="javascript"]', page.container), 'as code');
      const target = page.target(3);
      assert.ok(target.classList.contains('rssh-files-line-target'), 'the line that was found is marked');
      assert.deepEqual(scrolledIntoView.at(-1), [target, { block: 'center' }], 'and brought into the middle of the view');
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
      assert.equal(scrolledIntoView.length, 1, 'a text area has no line elements to scroll');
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
      assert.equal(page.editor(), null, 'nothing is drawn as the file'); assert.ok($('.rssh-files-list', page.container), 'the listing is what remains');
      // Another file opened by hand from the listing: no line of the file that could not be read is looked for in it.
      await clickOn($$('.rssh-files-row', page.container).find(row => row.title === 'notes.txt')); await settle();
      assert.equal(page.editor().value, 'alpha\nbeta\ngamma\ndelta\nepsilon\n');
      assert.deepEqual([page.editor().selectionStart, page.editor().selectionEnd], [0, 0], 'nothing is selected in it');
      assert.equal(scrolledIntoView.length, 0); assert.equal(page.marked().length, 0);
      // From the Git view, a changed file opens in the file view with no line named.
      answer('gitStatus', { ok: true, unstaged: [{ path: 'notes.txt', status: 'modified', additions: 1, deletions: 0 }], staged: [] });
      answer('gitFile', () => gitFile('notes.txt', 'alpha\n', 'alpha\nbeta\n'));
      await clickOn(page.tab(t('files.view.git'))); await settle();
      await clickOn($$('.rssh-files-row', page.container)[0]); await settle();
      await clickOn($$('.rssh-ws-diff button', page.container).find(button => button.textContent.trim() === t('git.openFile')));
      assert.equal(page.view(), t('files.view.files'));
      assert.deepEqual(asked('sessionFiles').at(-1), { sessionId: 's1', action: 'read', path: 'notes.txt' });
      assert.equal(page.editor().value, 'alpha\nbeta\ngamma\ndelta\nepsilon\n');
      assert.deepEqual([page.editor().selectionStart, page.editor().selectionEnd], [0, 0], 'no line was named, so none is selected');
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
}
