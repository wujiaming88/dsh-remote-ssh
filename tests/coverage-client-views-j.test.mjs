import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('coverage-client-views-j.test.mjs');

import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

// The screens of a remote Session around its conversation — choosing its Agent and permission (src/client/session-setup.js),
// making another Session beside it (src/client/new-session.js), a file shown as code (src/client/syntax-preview.js), and
// the messages waiting behind a running turn (src/client/native-queue-view.js) — drawn into a real DOM and used as a
// person uses them: their menus opened and chosen from, their confirmation read and answered, their rows rewritten,
// removed and sent. Nothing of the parts is replaced: each is given what the app gives it. What stands in for something
// is the Host: the page's own `api()` is used unchanged, and only the network is replaced, by a `fetch` that records
// every request and answers each from a table the test writes. What is looked at is what is drawn and what was sent.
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
  test('the screens around a remote conversation are drawn into a real DOM and used as a person uses them', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs DSH_NODE_EXECUTABLE (the DSH\'s Electron) and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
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
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLDialogElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'CustomEvent', 'MutationObserver', 'getComputedStyle', 'Range', 'DOMRect', 'FocusEvent', 'location', 'DOMParser']) {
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
  for (const name of ['showModal', 'close']) dom.window.HTMLDialogElement.prototype.showModal = dom.window.HTMLDialogElement.prototype.close = function () {};
  // This DOM knows no `:popover-open`, which a menu asks about when it is closed; a menu closed by a test is not open.
  dom.window.Element.prototype.matches = new Proxy(dom.window.Element.prototype.matches, { apply(target, self, args) { return args[0] === ':popover-open' ? false : Reflect.apply(target, self, args); } });
  // The plugin reads `isTrusted` to tell a person's gesture from a script's, and this DOM marks every event a test
  // dispatches as untrusted, in a way it does not let be changed. A browser's own events are trusted; the events a
  // test dispatches stand for a person's, so each is marked trusted as it passes the window on its way down.
  const implOf = event => { for (const symbol of Object.getOwnPropertySymbols(event)) { const value = event[symbol]; if (value && typeof value === 'object' && 'isTrusted' in value) return value; } return null; };
  for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'click', 'keydown', 'input', 'change', 'submit']) {
    dom.window.addEventListener(type, event => { const impl = implOf(event); if (impl) impl.isTrusted = true; }, true);
  }

  // ---- The Host ----
  // Every request the page makes is kept, and answered from `answers` (its method → an answer, or a function that gives one).
  const requests = [];
  let answers = {};
  globalThis.fetch = async (url, init = {}) => {
    const method = String(url).split('/').pop(), args = init.body ? JSON.parse(init.body) : {};
    requests.push({ method, args, signal: init.signal });
    const answer = answers[method]; const value = typeof answer === 'function' ? await answer(args, init.signal) : answer;
    if (value instanceof Error) throw value;
    if (value && value.ndjson === true) {
      return { ok: true, status: 200, headers: { get: name => String(name).toLowerCase() === 'content-type' ? 'application/x-ndjson' : null }, body: value.body };
    }
    const { status = 200 } = value && typeof value === 'object' && 'response' in value ? value.response : {};
    return { ok: status >= 200 && status < 300, status, headers: { get: () => 'application/json' }, json: async () => value && typeof value === 'object' && 'response' in value ? value.answer : value };
  };
  const answer = (method, value) => { answers[method] = value; };
  // A refusal, as the Host sends one (its `failure`): the code and the message under `error`.
  const refusal = (code, message) => ({ ok: false, error: { code, message } });
  const asked = method => requests.filter(request => request.method === method).map(request => request.args);
  beforeEach(() => { requests.length = 0; answers = { acpSessionOptions: { ok: true, supported: true, configOptions: [], availableCommands: [] } }; });

  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  // `act` comes from React itself (DSH 0.3.0 runs React 19, under which react-dom/test-utils is deprecated; React 18.3 exports it too).
  const { act } = await import('react');
  const { ui, locale, Select } = await import('../src/client/shared.js');
  const { messages: workspaceMessages } = await import('../src/client/workspaces.js');
  const { messages: setupMessages } = await import('../src/client/session-setup.js');
  const { messages: usageMessages } = await import('../src/client/usage.js');
  const { messages: transcriptMessages } = await import('../src/client/transcript.js');
  const { default: baseMessages } = await import('../src/client/zh.js');
  const { ACP_AGENT_IDS } = await import('../lib/acp-agents.js');
  // The words as the app shows them in Chinese, from the shipped tables, in the order the app merges them.
  const table = { ...baseMessages, ...workspaceMessages.zh, ...setupMessages.zh, ...usageMessages.zh, ...transcriptMessages.zh };
  const t = locale.t = (key, params = {}) => (table[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));

  // ---- Using the page ----
  // A page holding one part: its own root in its own element of the body, taken away when the test unmounts it.
  const mounted = [];
  // Nothing a test drew outlives it: a page still up when a test ends — because an assertion ended the test first —
  // is taken down afterwards.
  afterEach(async () => { for (const page of mounted.splice(0).reverse()) await page.unmount().catch(() => {}); });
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
  // A response body the test feeds one NDJSON event at a time, as the Host's streams do.
  function ndjsonChannel() {
    let controller; const encoder = new TextEncoder();
    const body = new ReadableStream({ start(value) { controller = value; } });
    return { ndjson: true, body, push(event) { controller.enqueue(encoder.encode(JSON.stringify(event) + '\n')); }, close() { controller.close(); } };
  }
  // Lets the page's own work run — a request answered, an event received — as a browser would between a person's actions.
  const settle = (ms = 15) => act(async () => { await sleep(ms); });
  async function use(element, event) { await act(async () => { element.dispatchEvent(event); }); }
  const clickOn = element => use(element, new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  const keyOn = (element, key, more = {}) => use(element, new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }));
  // Types into a field as a keyboard does: its value is set and the page is told it changed.
  async function typeInto(field, value) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(field.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype, 'value').set.call(field, value);
      field.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
  }
  const text = node => (node?.textContent || '');
  const all = (scope, selector) => [...scope.querySelectorAll(selector)];
  const one = (scope, selector) => scope.querySelector(selector);
  // A control is named by its words or, for one that has only an icon, by the name it gives what cannot see the icon.
  const buttonNamed = (scope, label) => all(scope, 'button').find(button => button.textContent.trim() === label || button.getAttribute('aria-label') === label);
  const buttonLabelled = (scope, label) => all(scope, 'button').find(button => button.getAttribute('aria-label') === label);
  // What a selector's trigger shows: the chosen option, or — with nothing chosen — only what the selector is.
  const shown = trigger => text(one(trigger, '.rssh-selector-label'));
  // Opens a menu from its trigger and picks an item, as a person does.
  const pick = async (trigger, id) => { await clickOn(trigger); await clickOn(one(document, `[data-menu-item-id="${id}"]`)); await settle(); };
  const itemLabel = id => text(one(document, `[data-menu-item-id="${id}"]`)).trim();

  const { SessionSetup } = await import('../src/client/session-setup.js');
  const { NewRemoteSession } = await import('../src/client/new-session.js');
  const { SyntaxPreview } = await import('../src/client/syntax-preview.js');
  const { NativeQueueView } = await import('../src/client/native-queue-view.js');
  const { ChatPane } = await import('../src/client/chat.js');
  const { composerConfiguration } = await import('../src/client/native-composer-model.js');
  const { composerSeats } = await import('../src/client/acp-model-select.js');
  const { applySnapshot } = await import('../src/client/events.js');
  const setup = page => ({ ...page,
    section: () => one(page.container, '.rssh-session-setup'),
    agent: () => one(page.container, '.rssh-session-setup-chips .rssh-selector:not(.rssh-session-setup-permission)'),
    permission: () => one(page.container, '.rssh-session-setup-permission'),
    start: () => buttonNamed(page.container, '开始会话'),
    form: () => one(page.container, 'form'),
    said: () => one(page.container, '.rssh-session-setup-panel [role="alert"]'),
    dialog: () => one(page.container, 'dialog.rssh-native-modal') });
  const queue = page => ({ ...page,
    dock: () => one(page.container, '.rssh-native-queue-dock'),
    heading: () => one(page.container, '.rssh-native-queue-header'),
    list: () => one(page.container, '.rssh-native-queue-list'),
    rows: () => all(page.container, '.rssh-native-queue-row'),
    editor: () => one(page.container, '.rssh-native-queue-editor-input'),
    said: () => one(page.container, '.rssh-native-queue-error') });

  test('a conversation without an Agent asks which one to run and with what permission: nothing is chosen for the person, nothing starts before they choose, and starting asks the Host', async () => {
    const given = [];
    answer('selectSessionBackend', { ok: true, session: { id: 'acp-1', agent: 'claude', permission: 'plan' } });
    const page = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-1', workspace: { remotePath: '/work/app' } }, onSelected: result => given.push(result) }));
    try {
      assert.equal(page.section().getAttribute('aria-label'), '新建远端会话', 'the screen is named');
      assert.equal(text(one(page.section(), 'h2')), '新建远端会话');
      assert.equal(text(one(page.section(), '.rssh-flow-muted')), '选择 Agent 和权限', 'and says what it is for');
      assert.deepEqual(all(page.section(), '.rssh-session-setup-field-label').map(text), ['Agent', '权限模式'], 'the two choices are labelled, and the labels remain when a choice is made');
      assert.equal(one(page.section(), '.rssh-session-setup-workspace').getAttribute('aria-label'), '远端工作区: /work/app', 'naming the workspace it is about');
      assert.equal(one(page.section(), '.rssh-session-setup-workspace').title, '/work/app');
      assert.equal(one(page.section(), '.rssh-session-setup-fixed'), null, 'the old fixed-Agent note is gone');
      assert.ok(one(page.section(), '.rssh-session-setup-panel .rssh-session-setup-workspace'), 'the workspace path heads the one card, above the fields');
      assert.equal(one(page.section(), '.rssh-session-setup-actions').children.length, 1, 'the footer now holds the start action alone');
      assert.ok(!text(page.section()).includes('开始后不可更换'), 'the removed sentence is not rendered anywhere on the page');
      assert.equal(shown(page.agent()), 'Agent 后端', 'no Agent is chosen to begin with: its seat shows only what it is');
      assert.equal(shown(page.permission()), '权限', 'nor any permission');
      assert.equal(page.permission().disabled, true, 'and there is none to choose before there is an Agent');
      assert.equal(page.start().disabled, true, 'and nothing can be started');
      assert.deepEqual(asked('selectSessionBackend'), [], 'opening the screen asks the Host for nothing');
      assert.ok(page.dialog() === null, 'and puts nothing on top of it');
      // The Agents there are, as the one catalog names them.
      await clickOn(page.agent());
      assert.deepEqual(ACP_AGENT_IDS.map(itemLabel), ['Claude Code', 'Codex', 'Pi', 'TRAE', 'Hermes'], 'the Agents the catalog knows, each by name');
      await clickOn(page.agent());
      // An Agent is chosen: its own permissions are offered, each as it names them, its default to begin with.
      await pick(page.agent(), 'claude');
      assert.equal(shown(page.agent()), 'Claude Code');
      assert.equal(page.permission().disabled, false, 'and its permissions can be chosen');
      assert.equal(shown(page.permission()), 'Accept edits · 默认', 'its default, as it names it');
      await clickOn(page.permission());
      assert.deepEqual(['plan', 'acceptEdits', 'bypass'].map(itemLabel), ['Plan · 只读规划', 'Accept edits · 默认', 'Bypass · 跳过审批'], 'only the permissions this Agent can honour, each named as it names it');
      assert.equal(all(one(document, '[data-menu-item-id="plan"]').closest('[role="menu"]'), '[data-menu-item-id]').length, 3, 'and no mode of another Agent\'s');
      await clickOn(page.permission());
      await pick(page.permission(), 'plan');
      assert.equal(shown(page.permission()), 'Plan · 只读规划', 'another of them can be chosen');
      assert.equal(page.start().disabled, false, 'and the Session can be started');
      await clickOn(page.start()); await settle();
      assert.deepEqual(asked('selectSessionBackend'), [{ sessionId: 'dsh-1', backend: { type: 'claude', permission: 'plan' } }], 'starting asks the Host to bind that Agent and that permission to this Session, and to nothing else');
      assert.deepEqual(given, [{ ok: true, session: { id: 'acp-1', agent: 'claude', permission: 'plan' } }], 'and the page is given what the Host answered');
      assert.ok(page.said() === null, 'with nothing to complain of');
    } finally { await page.unmount(); }
  });

  test('a full remote workspace path is shown whole, and can break instead of being clipped to one line', async () => {
    const path = '/home/wujiaming.ai/workspace/very-long-project-name-' + 'segment/'.repeat(12) + 'app';
    const page = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-long', workspace: { remotePath: path } }, onSelected: () => {} }));
    try {
      const workspace = one(page.section(), '.rssh-session-setup-workspace');
      assert.equal(workspace.title, path, 'the whole path stays on the workspace line');
      assert.equal(workspace.getAttribute('aria-label'), `远端工作区: ${path}`);
      const written = one(workspace, '.rssh-session-setup-workspace-path');
      assert.equal(text(written), path, 'the whole path is written, not an ellipsized prefix');
      assert.equal(written.getAttribute('dir'), 'ltr');
      const rules = text(one(page.section(), 'style'));
      assert.match(rules, /\.rssh-session-setup-workspace-path\{[^}]*overflow-wrap:anywhere/, 'the path can break inside a long segment instead of overflowing');
      assert.doesNotMatch(rules, /\.rssh-session-setup-workspace[^{]*\{[^}]*text-overflow:ellipsis/, 'the workspace line is not clipped with an ellipsis');
    } finally { await page.unmount(); }
  });

  test('a Host Runtime Session chooses its remote Runtime host from the saved default, preserves it across Agent switches and sends it with the selection', async () => {
    answer('listProfiles', { ok: true, profiles: [
      { id: 'p1', name: 'box one', host: 'one.example', user: 'me', remoteRoot: '~' },
      { id: 'p2', name: 'box two', host: 'two.example', user: 'me', remoteRoot: '~' }
    ] });
    answer('getHostPreferences', { ok: true, hostRuntime: { defaultProfileId: 'p2', autoContinue: false, keepAwake: true } });
    answer('selectSessionBackend', { ok: true, session: { id: 'acp-host', agent: 'claude', permission: 'acceptEdits' } });
    const given = [];
    const page = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-host', hostRuntime: true, workspace: { remotePath: '/local/project' } }, onSelected: result => given.push(result) }));
    try {
      await settle();
      const labels = all(page.section(), '.rssh-session-setup-field-label').map(text);
      assert.deepEqual(labels.slice(0, 3), ['远端 Runtime 主机', 'Agent', '权限模式'], 'the Runtime host is chosen before the Agent');
      const field = all(page.section(), '.rssh-session-setup-field').find(node => text(one(node, '.rssh-session-setup-field-label')) === '远端 Runtime 主机');
      assert.ok(field.classList.contains('rssh-session-setup-fieldWide'), 'the Runtime host spans the row so Agent and permission share the next one');
      const host = one(field, '.rssh-selector');
      const agentField = () => all(page.section(), '.rssh-session-setup-field').find(node => text(one(node, '.rssh-session-setup-field-label')) === 'Agent');
      const agentTrigger = () => one(agentField(), '.rssh-selector');
      assert.equal(shown(host), 'box two', 'the saved default Runtime host is chosen');
      assert.match(text(field), /Agent 在远端运行，工具仍在本机 DSH 执行。/);
      await clickOn(agentTrigger());
      assert.deepEqual(all(agentField(), '[data-menu-item-id]').map(node => node.getAttribute('data-menu-item-id')), ['claude', 'codex'], 'Host Runtime offers only Claude Code and Codex');
      await clickOn(one(agentField(), '[data-menu-item-id="claude"]')); await settle();
      assert.equal(page.start().disabled, false, 'a Runtime host, Agent and permission are enough to start');
      assert.equal(one(page.section(), '.rssh-session-setup-summary'), null, 'the footer repeats no selection already visible above');
      await pick(host, 'p1');
      assert.equal(shown(host), 'box one');
      await pick(agentTrigger(), 'codex');
      assert.equal(shown(agentTrigger()), 'Codex');
      assert.equal(shown(host), 'box one', 'switching the Agent keeps the chosen Runtime host');
      await clickOn(page.start()); await settle();
      assert.deepEqual(asked('selectSessionBackend'), [{ sessionId: 'dsh-host', backend: { type: 'codex', permission: 'acceptEdits', runtimeProfileId: 'p1' } }], 'the selected Runtime host travels with the Agent and permission');
      assert.deepEqual(given, [{ ok: true, session: { id: 'acp-host', agent: 'claude', permission: 'acceptEdits' } }]);
    } finally { await page.unmount(); }
  });


  test('a Host Runtime workspace\'s saved defaults prefill its new Session, remain editable and travel with the selection', async () => {
    answer('listProfiles', { ok: true, profiles: [
      { id: 'p1', name: 'box one', host: 'one.example', user: 'me', remoteRoot: '~' },
      { id: 'p2', name: 'box two', host: 'two.example', user: 'me', remoteRoot: '~' }
    ] });
    answer('getHostPreferences', { ok: true, hostRuntime: { defaultProfileId: 'p2', autoContinue: false, keepAwake: true } });
    answer('selectSessionBackend', { ok: true, session: { id: 'acp-host', agent: 'claude', permission: 'acceptEdits' } });
    const given = [];
    const page = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-defaults', hostRuntime: true, workspace: { remotePath: '/local/project', defaults: { agent: 'codex', permission: 'plan', profileId: 'p1' } } }, onSelected: result => given.push(result) }));
    try {
      await settle();
      const field = label => all(page.section(), '.rssh-session-setup-field').find(node => text(one(node, '.rssh-session-setup-field-label')) === label);
      const host = () => one(field('远端 Runtime 主机'), '.rssh-selector');
      const agent = () => one(field('Agent'), '.rssh-selector');
      assert.equal(shown(agent()), 'Codex', 'the saved default Agent is already chosen');
      assert.equal(shown(page.permission()), '仅可查看', 'and its saved permission');
      assert.equal(shown(host()), 'box one', 'and the saved Runtime host, ahead of the settings default');
      assert.equal(page.start().disabled, false);
      await pick(host(), 'p2');
      await pick(agent(), 'claude');
      assert.equal(shown(agent()), 'Claude Code');
      assert.equal(shown(page.permission()), 'Accept edits · 默认', 'switching the Agent keeps that Agent\'s safe default permission');
      assert.equal(shown(host()), 'box two', 'and keeps the Runtime host chosen for this Session');
      await clickOn(page.start()); await settle();
      assert.deepEqual(asked('selectSessionBackend'), [{ sessionId: 'dsh-defaults', backend: { type: 'claude', permission: 'acceptEdits', runtimeProfileId: 'p2' } }], 'what is finally chosen, not the saved default, is sent');
      assert.equal(given.length, 1);
    } finally { await page.unmount(); }
  });

  test('a Host Runtime workspace\'s unusable saved defaults are ignored, and the Session falls back to safe choices', async () => {
    answer('listProfiles', { ok: true, profiles: [
      { id: 'p1', name: 'box one', host: 'one.example', user: 'me', remoteRoot: '~' },
      { id: 'p2', name: 'box two', host: 'two.example', user: 'me', remoteRoot: '~' }
    ] });
    answer('getHostPreferences', { ok: true, hostRuntime: { defaultProfileId: 'p2', autoContinue: false, keepAwake: true } });
    const page = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-bad-defaults', hostRuntime: true, workspace: { remotePath: '/local/project', defaults: { agent: 'pi', permission: 'bypass', profileId: 'gone' } } }, onSelected: () => {} }));
    try {
      await settle();
      const agent = target => one(all(target.section(), '.rssh-session-setup-field').find(node => text(one(node, '.rssh-session-setup-field-label')) === 'Agent'), '.rssh-selector');
      assert.equal(shown(agent(page)), 'Agent 后端', 'an Agent outside Host Runtime is not pre-selected');
      assert.equal(page.permission().disabled, true, 'and no permission is chosen without an Agent');
      const field = all(page.section(), '.rssh-session-setup-field').find(node => text(one(node, '.rssh-session-setup-field-label')) === '远端 Runtime 主机');
      assert.equal(shown(one(field, '.rssh-selector')), 'box two', 'a Runtime host that no longer exists falls back to the settings default');
    } finally { await page.unmount(); }
    const bypass = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-bypass-default', hostRuntime: true, workspace: { remotePath: '/local/project', defaults: { agent: 'claude', permission: 'bypass' } } }, onSelected: () => {} }));
    try {
      await settle();
      const agent = target => one(all(target.section(), '.rssh-session-setup-field').find(node => text(one(node, '.rssh-session-setup-field-label')) === 'Agent'), '.rssh-selector');
      assert.equal(shown(agent(bypass)), 'Claude Code');
      assert.equal(shown(bypass.permission()), 'Accept edits · 默认', 'a saved bypass default is never enabled without the Session confirmation');
    } finally { await bypass.unmount(); }
  });

  test('a Host Runtime Session without any connection profile cannot be started, and says so', async () => {
    answer('listProfiles', { ok: true, profiles: [] });
    answer('getHostPreferences', { ok: true, hostRuntime: { defaultProfileId: '', autoContinue: false, keepAwake: true } });
    const page = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-no-host', hostRuntime: true, workspace: { remotePath: '/local/project' } }, onSelected: () => {} }));
    try {
      await settle();
      assert.match(text(page.section()), /尚无可用连接配置/, 'the missing connection profiles are named before starting');
      const agentTrigger = () => one(all(page.section(), '.rssh-session-setup-field').find(node => text(one(node, '.rssh-session-setup-field-label')) === 'Agent'), '.rssh-selector');
      await pick(agentTrigger(), 'claude');
      assert.equal(page.start().disabled, true, 'no Runtime host is available');
      await clickOn(page.start()); await settle();
      assert.deepEqual(asked('selectSessionBackend'), [], 'nothing is sent without a Runtime host');
    } finally { await page.unmount(); }
  });

  test('Hermes is offered with the three permissions it advertises, each as it describes it, and one plain notice under the choices; the other Agents have no such notice', async () => {
    const page = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-1', workspace: { remotePath: '/work/app' } }, onSelected: () => {} }));
    const notices = () => all(page.section(), '.rssh-session-setup-note[role="status"]').map(text);
    try {
      assert.deepEqual(notices(), [], 'nothing is said before an Agent is chosen');
      await pick(page.agent(), 'hermes');
      assert.equal(shown(page.agent()), 'Hermes');
      assert.equal(shown(page.permission()), 'Default · 修改前询问', 'its default, as it names it');
      await clickOn(page.permission());
      assert.deepEqual(['default', 'acceptEdits', 'bypass'].map(itemLabel), ['Default · 修改前询问', 'Accept Edits · 自动允许工作区内的文件修改', "Don't Ask · 本会话的文件修改不再询问"], 'only the three modes it advertises, each as it describes it');
      assert.equal(all(one(document, '[data-menu-item-id="default"]').closest('[role="menu"]'), '[data-menu-item-id]').length, 3, 'and no mode of another Agent\'s');
      await clickOn(page.permission());
      assert.deepEqual(notices(), ['Hermes 的权限模式只管文件修改；终端命令是否先询问，由 Hermes 自己的配置决定。'], 'one plain notice under the choices, saying what its modes cover');
      // The confirmation names the permission as Hermes does, and says only what the plugin does.
      await pick(page.permission(), 'bypass');
      assert.equal(text(one(page.dialog(), '.rssh-native-modal-title')), "确认启用「Don't Ask · 本会话的文件修改不再询问」？", 'which names the permission as this Agent names it');
      await clickOn(buttonNamed(page.dialog(), '取消'));
      // Choosing another Agent takes the notice away: it is Hermes' alone.
      for (const [agent, permission] of [['traecli', 'TRAE 自身的审批策略 · 修改前询问'], ['claude', 'Accept edits · 默认']]) {
        await pick(page.agent(), agent);
        assert.equal(shown(page.permission()), permission);
        assert.deepEqual(notices(), [], `no such notice for ${agent}`);
      }
      await pick(page.agent(), 'pi');
      assert.deepEqual(notices(), ['Pi 使用自身的工具策略；不提供 ACP 权限模式切换。'], 'Pi keeps its own note, and gets no other');
    } finally { await page.unmount(); }
  });

  test('the setup form previews model, thinking and extra mode options, sends system prompt modes, directories, MCP and resume IDs, lists/pages/deletes remote sessions and reads Agent status for v2 Agents while TRAE v1 keeps its own capabilities', async () => {
    const v2Features = { systemPrompt: true, systemPromptOverride: true, additionalDirectories: true, mcp: true, mcpHttp: true, mcpStdio: true, mcpAcp: true,
      list: true, resume: true, delete: true, status: true, options: true, providers: true, authStatus: true, quota: true, sessionRead: true, subagents: true };
    const traeFeatures = { systemPrompt: true, additionalDirectories: true, mcp: true, mcpHttp: true, list: true, resume: true };
    answer('acpSessionOptions', args => args.agent === 'traecli'
      ? { ok: true, supported: false, reason: 'acp_v1', configOptions: [], availableCommands: [], features: traeFeatures }
      : { ok: true, supported: true, features: v2Features, configOptions: [
          { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'm1', options: [{ value: 'm1', name: 'Model 1' }, { value: 'm2', name: 'Model 2' }] },
          { id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
          { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'acceptEdits', options: [{ value: 'acceptEdits', name: 'Accept edits' }, { value: 'default', name: 'Default' }, { value: 'auto', name: 'Auto' }] }
        ], availableCommands: [] });
    answer('acpRemoteSessions', args => args.agent === 'traecli'
      ? { ok: true, supported: true, sessions: [{ sessionId: 't1', cwd: '/work/app', title: 'TRAE older' }], nextCursor: null }
      : args.cursor === 'c2'
        ? { ok: true, supported: true, sessions: [{ sessionId: 'r2', cwd: '/work/app', title: 'Oldest' }], nextCursor: null }
        : { ok: true, supported: true, sessions: [{ sessionId: 'r1', cwd: '/work/app', title: 'Older', updatedAt: '2026-01-01T00:00:00.000Z' }], nextCursor: 'c2' });
    answer('acpDeleteRemoteSession', { ok: true });
    answer('acpSessionStatus', { ok: true, status: 'saved', state: 'idle' });
    answer('acpAgentStatus', { ok: true, supported: true, providers: { providers: [{ providerId: 'main', current: { apiType: 'anthropic', baseUrl: 'https://api.anthropic.com' } }] },
      auth: { state: 'authenticated', accounts: [{ label: 'Claude subscription', description: 'OAuth token', active: true }] }, quota: { pools: [] }, errors: {} });
    answer('selectSessionBackend', { ok: true, session: { id: 'acp-1', agent: 'claude', permission: 'acceptEdits' } });
    const page = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-1', workspace: { remotePath: '/work/app' } }, onSelected: () => {} }));
    try {
      await pick(page.agent(), 'claude');
      assert.deepEqual(all(page.section(), '.rssh-session-setup-field-label').map(text), ['Agent', '权限模式', '模型', '思考级别'], 'the main form keeps only the common fields');
      assert.equal(text(one(page.section(), '.rssh-session-setup-advancedSummary')), '未配置', 'advanced settings start empty');
      assert.equal(one(page.section(), 'textarea#rssh-session-system-prompt'), null, 'advanced fields stay out of the main form');
      await clickOn(buttonLabelled(page.section(), '模型: Model 1'));
      await clickOn(one(document, '[data-menu-item-id="m2"]')); await settle();
      assert.ok(buttonLabelled(page.section(), '模型: Model 2'), 'a previewed model can be chosen');
      await clickOn(buttonLabelled(page.section(), '思考级别: High'));
      await clickOn(one(document, '[data-menu-item-id="low"]')); await settle();
      assert.ok(buttonLabelled(page.section(), '思考级别: Low'), 'a previewed thinking level can be chosen');
      await clickOn(one(page.section(), '.rssh-session-setup-advanced')); await settle();
      assert.ok(page.dialog(), 'advanced settings open in a dialog');
      assert.equal(text(one(page.dialog(), '.rssh-native-modal-title')), '高级设置');
      assert.deepEqual(all(page.dialog(), '.rssh-session-setup-field-label').map(text), ['Agent 模式（可选）', '系统指令发送方式', '附加系统指令（append）', '额外工作目录', 'MCP servers（JSON）', '恢复远端会话 ID（可选）'], 'the dialog holds the advertised advanced fields');
      await clickOn(buttonLabelled(page.dialog(), 'Agent 模式（可选）: 跟随权限模式'));
      await clickOn(one(document, '[data-menu-item-id="auto"]')); await settle();
      assert.ok(buttonLabelled(page.dialog(), 'Agent 模式（可选）: Auto'), 'an advertised extra Agent mode can be chosen');
      await clickOn(buttonLabelled(page.dialog(), '系统指令发送方式: 追加（append）'));
      await clickOn(one(document, '[data-menu-item-id="override"]')); await settle();
      assert.ok(buttonLabelled(page.dialog(), '系统指令发送方式: 覆盖默认（override）'), 'the Agent that advertises override can be switched to it');
      await typeInto(one(page.dialog(), 'textarea#rssh-session-system-prompt'), 'Follow rules');
      const directoryInput = one(page.dialog(), 'input#rssh-session-additional-directory-input');
      await keyOn(directoryInput, 'Enter'); await settle();
      assert.deepEqual(all(page.dialog(), '.rssh-session-setup-directory-path'), [], 'an empty entry adds nothing');
      await typeInto(directoryInput, '/one');
      await clickOn(buttonNamed(page.dialog(), '添加')); await settle();
      await typeInto(directoryInput, '/two');
      await keyOn(directoryInput, 'Enter'); await settle();
      await typeInto(directoryInput, '/three');
      await keyOn(directoryInput, 'Enter'); await settle();
      assert.deepEqual(all(page.dialog(), '.rssh-session-setup-directory-path').map(text), ['/one', '/two', '/three'], 'directories are added as a list');
      await clickOn(buttonLabelled(page.dialog(), '移除 /three')); await settle();
      assert.deepEqual(all(page.dialog(), '.rssh-session-setup-directory-path').map(text), ['/one', '/two'], 'a directory can be removed');
      await typeInto(one(page.dialog(), 'textarea#rssh-session-mcp-servers'), '[{"name":"m","type":"http","url":"https://example.test"}]');
      await clickOn(buttonNamed(page.dialog(), '格式化 JSON')); await settle();
      assert.equal(one(page.dialog(), 'textarea#rssh-session-mcp-servers').value, JSON.stringify([{ name: 'm', type: 'http', url: 'https://example.test' }], null, 2), 'MCP JSON can be formatted in place');
      await typeInto(one(page.dialog(), 'input#rssh-session-resume-id'), 'remote-1');
      assert.equal(text(one(page.section(), '.rssh-session-setup-advancedSummary')), '已配置 5 项', 'the main form summarizes configured advanced settings');
      await clickOn(buttonNamed(page.dialog(), '完成')); await settle();
      assert.equal(page.dialog(), null, 'closing the dialog returns to the main form');
      assert.equal(buttonNamed(page.form(), '远端会话'), undefined, 'the main form no longer carries the remote-session entry');
      assert.equal(buttonNamed(page.form(), '登录与配额'), undefined, 'nor the sign-in & quota entry');
      assert.equal(one(page.section(), '.rssh-session-setup-tools'), null, 'and the tools row is not shown outside Advanced settings');
      await clickOn(one(page.section(), '.rssh-session-setup-advanced')); await settle();
      assert.deepEqual(all(page.dialog(), '.rssh-session-setup-tools button').map(node => text(node).trim()), ['远端会话', '登录与配额'], 'both entries now live inside the Advanced settings dialog');
      await clickOn(buttonNamed(page.dialog(), '远端会话')); await settle();
      assert.deepEqual(asked('acpRemoteSessions').map(args => args.agent), ['claude'], 'opening the list asks for the selected Agent');
      assert.ok(text(page.dialog()).includes('Older'), 'the remote session is shown with its title inside the dialog');
      await clickOn(buttonNamed(page.dialog(), '查询状态')); await settle();
      assert.ok(text(page.dialog()).includes('saved · idle'), 'the Agent-reported session status is shown');
      await clickOn(buttonNamed(page.dialog(), '加载更多')); await settle();
      assert.ok(text(page.dialog()).includes('Oldest'), 'the next page of remote sessions is appended');
      await clickOn(buttonNamed(page.dialog(), '删除')); await settle();
      assert.ok(buttonNamed(page.dialog(), '确认删除'), 'deleting asks for a second click');
      assert.deepEqual(asked('acpDeleteRemoteSession'), [], 'and sends nothing on the first');
      await clickOn(buttonNamed(page.dialog(), '确认删除')); await settle();
      assert.deepEqual(asked('acpDeleteRemoteSession'), [{ sessionId: 'dsh-1', agent: 'claude', remoteSessionId: 'r1' }]);
      assert.ok(!text(page.dialog()).includes('Older'), 'the deleted session leaves the list');
      await clickOn(buttonNamed(page.dialog(), '打开')); await settle();
      assert.equal(one(page.dialog(), 'input#rssh-session-resume-id').value, 'r2', 'opening a remote session fills its resume id while staying in the dialog');
      assert.ok(one(page.dialog(), '.rssh-session-setup-remoteList'), 'and keeps the list open when it was opened from the tools row');
      await clickOn(buttonNamed(page.dialog(), '从远端会话列表选择')); await settle();
      assert.ok(page.dialog(), 'choosing from the list no longer closes Advanced settings');
      assert.ok(one(page.dialog(), '.rssh-session-setup-remoteList'), 'the remote list stays inside the dialog');
      await clickOn(buttonNamed(page.dialog(), '打开')); await settle();
      assert.equal(one(page.dialog(), '.rssh-session-setup-remoteList'), null, 'picking a session closes the list');
      assert.equal(one(page.dialog(), 'input#rssh-session-resume-id').value, 'r2', 'and leaves the dialog open with the chosen id');
      await clickOn(buttonNamed(page.dialog(), '登录与配额')); await settle();
      assert.ok(text(page.dialog()).includes('已认证'), 'the Agent sign-in status is shown');
      assert.ok(text(page.dialog()).includes('anthropic'), 'the provider status is shown');
      assert.ok(text(page.dialog()).includes('Agent 未上报配额数据（不代表没有额度）'), 'an empty quota snapshot is stated');
      await clickOn(buttonNamed(page.dialog(), '完成')); await settle();
      await clickOn(page.start()); await settle();
      assert.deepEqual(asked('selectSessionBackend'), [{ sessionId: 'dsh-1', backend: { type: 'claude', permission: 'acceptEdits', model: 'm2', reasoningEffort: 'low', systemPrompt: 'Follow rules',
        modeId: 'auto', systemPromptMode: 'override', additionalDirectories: ['/one', '/two'], mcpServers: [{ name: 'm', type: 'http', url: 'https://example.test' }], resumeSessionId: 'r2' } }], 'the chosen configuration and system prompt travel with the selection');
    } finally { await page.unmount(); }
    const v1 = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-2', workspace: { remotePath: '/work/app' } }, onSelected: () => {} }));
    try {
      await pick(v1.agent(), 'traecli');
      assert.ok(text(v1.section()).includes('该 Agent 使用 ACP v1'), 'a v1 Agent says model preview is unavailable');
      assert.equal(one(v1.section(), 'textarea#rssh-session-system-prompt'), null, 'v1 advanced fields stay in the dialog');
      await clickOn(one(v1.section(), '.rssh-session-setup-advanced')); await settle();
      assert.ok(one(v1.dialog(), 'textarea#rssh-session-system-prompt'), 'TRAE v1 keeps its advertised systemPrompt field');
      assert.ok(one(v1.dialog(), 'input#rssh-session-additional-directory-input'), 'TRAE v1 keeps its advertised additionalDirectories field');
      assert.ok(one(v1.dialog(), 'textarea#rssh-session-mcp-servers'), 'TRAE v1 keeps its advertised MCP field');
      assert.ok(text(v1.dialog()).includes('该 Agent 的 ACP v1 仅支持 HTTP MCP servers'), 'TRAE v1 names its transport limit');
      await clickOn(buttonNamed(v1.dialog(), '远端会话')); await settle();
      assert.ok(text(v1.dialog()).includes('TRAE older'), 'TRAE v1 lists its remote sessions inside the Advanced settings dialog');
      assert.equal(buttonNamed(v1.dialog(), '删除'), undefined, 'TRAE v1 has no delete capability and no delete button');
    } finally { await v1.unmount(); }
  });

  test('the setup form reports validation failures and renders quota meters and partial Agent status', async () => {
    const features = { systemPrompt: true, systemPromptOverride: true, additionalDirectories: true, mcp: true, list: true, resume: true, delete: true, status: true, providers: true, authStatus: true, quota: true };
    answer('acpSessionOptions', { ok: true, supported: true, features, configOptions: [], availableCommands: [] });
    answer('acpRemoteSessions', { ok: true, supported: true, sessions: [{ sessionId: 'r1', title: 'One' }], nextCursor: null });
    answer('acpSessionStatus', refusal('status_failed', 'no status'));
    answer('acpAgentStatus', { ok: true, supported: true, providers: { providers: [{ providerId: 'main', current: { apiType: 'anthropic' } }] },
      auth: { state: 'authenticated', accounts: [] }, quota: { pools: [{ poolId: 'p1', label: 'Plan', state: 'available', meters: [
        { meterId: 'm1', label: '5-hour', usedPercent: 42 }, { meterId: 'm2', used: 3, limit: 10, remaining: 7, unit: 'tokens' }] }] }, errors: { quota: 'quota_partial' } });
    answer('selectSessionBackend', { ok: true, session: { id: 'acp-1', agent: 'claude', permission: 'acceptEdits' } });
    const page = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-1', workspace: { remotePath: '/work/app' } }, onSelected: () => {} }));
    try {
      await pick(page.agent(), 'claude');
      await clickOn(one(page.section(), '.rssh-session-setup-advanced')); await settle();
      await clickOn(buttonLabelled(page.dialog(), '系统指令发送方式: 追加（append）'));
      await clickOn(one(document, '[data-menu-item-id="override"]')); await settle();
      await clickOn(buttonNamed(page.dialog(), '完成')); await settle();
      await clickOn(page.start()); await settle();
      assert.ok(page.dialog(), 'an override error reopens advanced settings');
      assert.ok(text(page.dialog()).includes('覆盖默认系统提示时，请填写系统指令。'), 'override requires system instructions');
      await typeInto(one(page.dialog(), 'textarea#rssh-session-system-prompt'), 'Only this');
      const directoryInput = one(page.dialog(), 'input#rssh-session-additional-directory-input');
      await typeInto(directoryInput, 'relative');
      await clickOn(buttonNamed(page.dialog(), '添加')); await settle();
      assert.ok(text(page.dialog()).includes('额外工作目录必须是绝对路径'), 'invalid directories are refused before submission');
      assert.deepEqual(all(page.dialog(), '.rssh-session-setup-directory-path'), [], 'an invalid directory is not added');
      await typeInto(directoryInput, '/ok');
      await clickOn(buttonNamed(page.dialog(), '添加')); await settle();
      assert.deepEqual(all(page.dialog(), '.rssh-session-setup-directory-path').map(text), ['/ok']);
      await typeInto(one(page.dialog(), 'textarea#rssh-session-mcp-servers'), 'not json');
      await clickOn(buttonNamed(page.dialog(), '格式化 JSON')); await settle();
      assert.ok(text(page.dialog()).includes('MCP servers 必须是非空 JSON 数组'), 'formatting refuses invalid MCP JSON');
      await clickOn(buttonNamed(page.dialog(), '完成')); await settle();
      await clickOn(page.start()); await settle();
      assert.ok(page.dialog(), 'an MCP error reopens advanced settings');
      assert.ok(text(page.dialog()).includes('MCP servers 必须是非空 JSON 数组'), 'invalid MCP JSON is refused before submission');
      await typeInto(one(page.dialog(), 'textarea#rssh-session-mcp-servers'), '[{"name":"m","type":"http","url":"https://e"}]');
      await clickOn(buttonNamed(page.dialog(), '完成')); await settle();
      await clickOn(one(page.section(), '.rssh-session-setup-advanced')); await settle();
      await clickOn(buttonNamed(page.dialog(), '远端会话')); await settle();
      await clickOn(buttonNamed(page.dialog(), '查询状态')); await settle();
      assert.ok(text(page.dialog()).includes('状态查询失败: no status'), 'a failed session status query is stated');
      await clickOn(buttonNamed(page.dialog(), '登录与配额')); await settle();
      const content = text(page.dialog());
      assert.ok(content.includes('Plan · 可用 · 5-hour：已用 42%；m2：已用 3/10 tokens，剩余 7'), 'quota pools and meters are shown as reported');
      assert.ok(content.includes('部分信息不可用：配额：quota_partial'), 'partial status names what was unavailable');
      await clickOn(buttonNamed(page.dialog(), '完成')); await settle();
      await clickOn(page.start()); await settle();
      assert.deepEqual(asked('selectSessionBackend').at(-1).backend, { type: 'claude', permission: 'acceptEdits', systemPrompt: 'Only this',
        systemPromptMode: 'override', additionalDirectories: ['/ok'], mcpServers: [{ name: 'm', type: 'http', url: 'https://e' }] });
    } finally { await page.unmount(); }
  });

  test('advanced settings explain when an Agent offers none and reset configured fields', async () => {
    answer('acpSessionOptions', args => args.agent === 'traecli'
      ? { ok: true, supported: false, reason: 'acp_v1', features: {}, configOptions: [], availableCommands: [] }
      : { ok: true, supported: true, features: { systemPrompt: true, mcp: true }, configOptions: [], availableCommands: [] });
    const trae = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-1', workspace: { remotePath: '/work/app' } }, onSelected: () => {} }));
    try {
      await pick(trae.agent(), 'traecli');
      await clickOn(one(trae.section(), '.rssh-session-setup-advanced')); await settle();
      assert.ok(text(trae.dialog()).includes('当前 Agent 没有可配置的高级项。'), 'an Agent without advanced fields says so');
      assert.equal(buttonNamed(trae.dialog(), '重置高级设置').disabled, true, 'nothing to reset');
      await clickOn(buttonNamed(trae.dialog(), '完成')); await settle();
    } finally { await trae.unmount(); }
    const page = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-1', workspace: { remotePath: '/work/app' } }, onSelected: () => {} }));
    try {
      await pick(page.agent(), 'claude');
      await clickOn(one(page.section(), '.rssh-session-setup-advanced')); await settle();
      await typeInto(one(page.dialog(), 'textarea#rssh-session-system-prompt'), 'Temp');
      await typeInto(one(page.dialog(), 'textarea#rssh-session-mcp-servers'), '[]');
      assert.equal(text(one(page.section(), '.rssh-session-setup-advancedSummary')), '已配置 2 项', 'the summary counts configured fields');
      await clickOn(buttonNamed(page.dialog(), '重置高级设置')); await settle();
      assert.equal(one(page.dialog(), 'textarea#rssh-session-system-prompt').value, '');
      assert.equal(one(page.dialog(), 'textarea#rssh-session-mcp-servers').value, '');
      assert.equal(text(one(page.section(), '.rssh-session-setup-advancedSummary')), '未配置', 'reset clears the summary');
      assert.equal(buttonNamed(page.dialog(), '重置高级设置').disabled, true, 'nothing left to reset');
      await clickOn(buttonNamed(page.dialog(), '完成')); await settle();
    } finally { await page.unmount(); }
  });

  test('a labeled config Select names the option and explains it', async () => {
    const page = await mount(Select, { label: 'Collaboration mode', value: 'plan', showLabel: true,
      note: 'How Codex collaborates for subsequent turns', onChange: () => {},
      options: [{ id: 'default', label: 'Default' }, { id: 'plan', label: 'Plan', description: 'Plan before making changes' }] });
    try {
      const trigger = one(page.container, 'button.rssh-selector');
      assert.equal(text(trigger), 'Collaboration mode: Plan', 'the trigger names the option and its current value');
      assert.equal(trigger.getAttribute('title'), 'Collaboration mode: Plan — How Codex collaborates for subsequent turns');
      await clickOn(trigger); await settle();
      const items = all(document, '[data-menu-item-id]');
      assert.ok(items.some(item => item.textContent.includes('Plan') && item.textContent.includes('Plan before making changes')), 'the menu explains what the choice does');
      assert.ok(text(document.body).includes('How Codex collaborates for subsequent turns'), 'the option description is shown under the choices');
    } finally { await page.unmount(); }
  });

  test('uncommon config options stay behind one compact settings button and explain each choice', async () => {
    const actions = [];
    const configuration = composerConfiguration({ configOptions: [
      { id: 'ultracode', name: 'Ultracode', category: 'model_config', type: 'boolean', currentValue: false, description: 'Dynamic workflows on every task, at any effort level' },
      { id: 'collaboration_mode', name: 'Collaboration mode', category: 'collaboration_mode', type: 'select', currentValue: 'default', description: 'How Codex collaborates for subsequent turns',
        options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan', description: 'Plan before making changes' }] }
    ] }, t);
    const seats = composerSeats(configuration, (method, payload) => actions.push([method, payload]));
    assert.equal(seats.controls.length, 0, 'no always-visible extra chip');
    const page = await mount(seats.advanced);
    try {
      const trigger = one(page.container, 'button.rssh-advanced-config');
      assert.equal(trigger.getAttribute('aria-label'), '更多设置: Ultracode: 关闭 · Collaboration mode: Default');
      assert.equal(one(page.container, '.rssh-selector'), null, 'not a full-width chip');
      await clickOn(trigger); await settle();
      assert.ok(text(document.body).includes('Ultracode')); assert.ok(text(document.body).includes('Collaboration mode'));
      await clickOn(one(document, '[data-menu-item-id="collaboration_mode"]')); await settle();
      assert.ok(text(document.body).includes('Plan before making changes'), 'choice description is shown');
      assert.ok(text(document.body).includes('How Codex collaborates for subsequent turns'), 'option description is shown');
      await clickOn(one(document, '[data-menu-item-id="plan"]')); await settle();
      assert.deepEqual(actions, [['acpSetConfig', { configId: 'collaboration_mode', value: 'plan' }]]);
      await clickOn(trigger); await settle();
      await clickOn(one(document, '[data-menu-item-id="ultracode"]')); await settle();
      await clickOn(one(document, '[data-menu-item-id="true"]')); await settle();
      assert.deepEqual(actions.at(-1), ['acpSetConfig', { configId: 'ultracode', value: true }]);
    } finally { await page.unmount(); }
  });

  test('the Agent choice shows each Agent\'s own mark — in its trigger, in place of the app\'s generic one, and at the start of every row of its open menu: one-colour masks for Codex, Pi and TRAE, the official pictures for Claude and Hermes — while the names, the tick, the keys and the names read aloud are as they were', async () => {
    const page = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-1', workspace: { remotePath: '/work/app' } }, onSelected: () => {} }));
    // The trigger sets its icon straight in the button, before its name and its chevron.
    const markOfTrigger = () => one(page.agent(), ':scope > .rssh-agent-mark');
    const svgsOfTrigger = () => all(page.agent(), ':scope > svg');
    const row = id => one(document, `[data-menu-item-id="${id}"]`);
    const markOf = id => one(row(id), '.rssh-native-menu-item-icon > .rssh-agent-mark');
    const menu = () => one(page.section(), '[role="menu"]');
    const following = (first, second) => !!(first.compareDocumentPosition(second) & window.Node.DOCUMENT_POSITION_FOLLOWING);
    try {
      // Nothing is chosen to begin with: the trigger keeps the app's own mark of an Agent, and shows no Agent's.
      assert.equal(svgsOfTrigger().length, 2, 'the app\'s generic mark of an Agent, and the chevron');
      assert.ok(markOfTrigger() === null);
      // Hermes is chosen: its trigger carries Hermes' mark, the official picture, and no other icon.
      await pick(page.agent(), 'hermes');
      assert.equal(shown(page.agent()), 'Hermes');
      assert.equal(markOfTrigger().getAttribute('data-rssh-mark'), 'image', 'Hermes\' own mark, a picture');
      assert.equal(markOfTrigger().style.maskImage, '', 'not a mask: a drawn figure is not one colour');
      assert.equal(svgsOfTrigger().length, 1, 'and of the two drawings only the chevron is left');
      assert.ok(following(markOfTrigger(), one(page.agent(), '.rssh-selector-label')), 'with the mark before the name, where the icon was');
      assert.equal(page.agent().getAttribute('aria-label'), 'Agent 后端: Hermes', 'the trigger is named as before');
      assert.equal(markOfTrigger().getAttribute('aria-hidden'), 'true', 'and the mark itself says nothing to what reads the page');
      // The open menu: a row for each Agent, each starting with that Agent's own mark, before its name.
      await clickOn(page.agent());
      const rows = all(menu(), '[data-menu-item-id]');
      assert.deepEqual(rows.map(row => row.getAttribute('data-menu-item-id')), [...ACP_AGENT_IDS], 'a row for each Agent the catalog knows, in its order');
      assert.deepEqual(ACP_AGENT_IDS.map(itemLabel), ['Claude Code', 'Codex', 'Pi', 'TRAE', 'Hermes'], 'the Agents, each by name, as before');
      for (const [id, kind] of [['claude', 'image'], ['codex', 'mask'], ['pi', 'mask'], ['traecli', 'mask'], ['hermes', 'image']]) {
        const mark = markOf(id);
        assert.equal(mark?.getAttribute('data-rssh-mark'), kind, `${id}: its own mark at the start of its row`);
        assert.ok(following(mark, one(row(id), '.rssh-native-menu-item-label')), `${id}: before its name`);
        assert.equal(mark.parentNode.className, 'rssh-native-menu-item-icon', `${id}: in the box the app gives an icon in a menu row`);
        assert.equal(mark.textContent, '', `${id}: the row's words are the Agent's name alone`);
        if (kind === 'mask') assert.match(mark.style.maskImage, /^url\("data:image\/svg\+xml,/, `${id}: a one-colour mask of its own`);
        else { assert.equal(mark.style.maskImage, '', `${id}: a picture, not a mask`); assert.equal(mark.getAttribute('data-rssh-agent'), id, `${id}: drawn by its own Agent's rule`); }
      }
      assert.notEqual(markOf('codex').style.maskImage, markOf('pi').style.maskImage, 'each of the three masks is its own mark');
      assert.notEqual(markOf('codex').style.maskImage, markOf('traecli').style.maskImage, 'each of the three masks is its own mark');
      assert.equal(markOf('claude').style.maskImage, '');
      assert.equal(markOf('hermes').style.maskImage, '');
      // The tick is on the chosen row alone, and the keys move from row to row as before.
      assert.equal(all(menu(), '.rssh-native-menu-check').length, 1); assert.equal(row('hermes').getAttribute('aria-checked'), 'true');
      assert.ok(document.activeElement === row('hermes'), 'the menu opens on the chosen row');
      await keyOn(document.activeElement, 'ArrowDown');
      assert.ok(document.activeElement === row('claude'), 'and the down arrow moves to the next row');
      await keyOn(document.activeElement, 'End');
      assert.ok(document.activeElement === row('hermes'), 'and the end key to the last');
      await clickOn(page.agent());
      assert.ok(menu()?.hidden === true, 'the menu is closed again');
      // Claude is chosen: its trigger carries the official App icon picture, never a mask.
      await pick(page.agent(), 'claude');
      assert.equal(markOfTrigger().getAttribute('data-rssh-mark'), 'image'); assert.equal(markOfTrigger().getAttribute('data-rssh-agent'), 'claude');
      assert.equal(markOfTrigger().style.maskImage, '');
      assert.equal(page.agent().getAttribute('aria-label'), 'Agent 后端: Claude Code');
      await clickOn(page.agent());
      assert.equal(row('claude').getAttribute('aria-checked'), 'true', 'the tick has moved with the choice'); assert.equal(all(menu(), '.rssh-native-menu-check').length, 1);
      assert.equal(markOf('hermes').getAttribute('data-rssh-mark'), 'image', 'and Hermes\' row keeps its picture');
      await clickOn(page.agent());
    } finally { await page.unmount(); }
  });

  test('a permission that skips every approval is enabled only after a deliberate confirmation, named as the Agent names that permission; choosing another Agent starts the choice over', async () => {
    const page = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-1', workspace: { remotePath: '/work/app' } }, onSelected: () => {} }));
    try {
      const confirm = () => buttonNamed(page.dialog(), '确认启用');
      await pick(page.agent(), 'claude');
      await pick(page.permission(), 'bypass');
      assert.ok(page.dialog(), 'choosing it opens a confirmation first');
      assert.equal(text(one(page.dialog(), '.rssh-native-modal-title')), '确认启用「Bypass · 跳过审批」？', 'which names the permission as this Agent names it');
      assert.equal(text(one(page.dialog(), '.rssh-native-modal-description')), '启用后，Agent 的审批请求由插件自动允许，不再向你确认，高风险操作也会直接执行。仅对可信工作区使用。', 'and says what the plugin will then do');
      assert.equal(text(one(page.dialog(), '.rssh-native-checkbox')), '我理解风险，确认启用 Bypass · 跳过审批', 'with the risk to acknowledge, in the same words');
      assert.equal(confirm().disabled, true, 'which cannot be confirmed before the risk is acknowledged');
      assert.equal(shown(page.permission()), 'Accept edits · 默认', 'and the permission is not enabled meanwhile');
      // Given up, in each of the ways the dialog offers.
      await clickOn(buttonNamed(page.dialog(), '取消'));
      assert.ok(page.dialog() === null, 'Cancel closes it');
      await pick(page.permission(), 'bypass');
      await clickOn(one(page.dialog(), '.rssh-native-modal-close'));
      assert.ok(page.dialog() === null, 'so does its close button');
      await pick(page.permission(), 'bypass');
      await use(page.dialog(), new window.Event('cancel', { cancelable: true }));
      assert.ok(page.dialog() === null, 'and Escape');
      assert.equal(shown(page.permission()), 'Accept edits · 默认', 'with the permission unchanged each time');
      // Acknowledged, then confirmed.
      await pick(page.permission(), 'bypass');
      await clickOn(one(page.dialog(), 'input[type="checkbox"]'));
      assert.equal(one(page.dialog(), 'input[type="checkbox"]').checked, true);
      assert.equal(confirm().disabled, false, 'acknowledged, it can be confirmed');
      await clickOn(confirm());
      assert.ok(page.dialog() === null, 'and the confirmation closes');
      assert.equal(shown(page.permission()), 'Bypass · 跳过审批', 'with the permission enabled');
      // Choosing the permission that is already the confirmed choice, again, leaves it confirmed.
      await pick(page.permission(), 'bypass');
      assert.ok(page.dialog() === null, 'with no second confirmation asked for');
      assert.equal(shown(page.permission()), 'Bypass · 跳过审批', 'the permission still the one confirmed');
      assert.equal(page.start().disabled, false, 'and still one the Session can be started with');
      // Choosing another permission does change it, and the confirmation is not carried over.
      await pick(page.permission(), 'plan');
      assert.equal(shown(page.permission()), 'Plan · 只读规划');
      await pick(page.permission(), 'bypass');
      assert.ok(page.dialog(), 'so that Bypass asks to be confirmed again');
      assert.equal(buttonNamed(page.dialog(), '确认启用').disabled, true, 'from the beginning');
      await clickOn(buttonNamed(page.dialog(), '取消'));
      assert.equal(page.start().disabled, false, 'with the permission still the one last chosen');
      await pick(page.permission(), 'bypass');
      await clickOn(one(page.dialog(), 'input[type="checkbox"]'));
      await clickOn(buttonNamed(page.dialog(), '确认启用'));
      assert.ok(page.dialog() === null);
      // Starting is the last thing one screen does: the page then shows the conversation.
      answer('selectSessionBackend', { ok: true, session: { id: 'acp-1', agent: 'claude', permission: 'bypass' } });
      await clickOn(page.start()); await settle();
      assert.deepEqual(asked('selectSessionBackend'), [{ sessionId: 'dsh-1', backend: { type: 'claude', permission: 'bypass' }, confirmBypass: true }], 'and starting tells the Host that it was confirmed');
    } finally { await page.unmount(); }
    // Other Agents: each with its own permissions, in its own words, and a confirmation for its own name of the one that skips approvals.
    const other = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-1', workspace: { remotePath: '/work/app' } }, onSelected: () => {} }));
    try {
      assert.ok(one(other.container, '.rssh-session-setup-note[role="status"]') === null, 'no Agent chosen, no note about one');
      await pick(other.agent(), 'codex');
      assert.equal(shown(other.permission()), '工作区内修改', 'Codex\'s default, as it names it');
      assert.equal(other.start().disabled, false, 'with nothing to confirm for it');
      await clickOn(other.permission());
      assert.deepEqual(['plan', 'acceptEdits', 'bypass'].map(itemLabel), ['仅可查看', '工作区内修改', '完全权限'], 'its permissions in its own words');
      await clickOn(one(document, '[data-menu-item-id="bypass"]')); await settle();
      assert.equal(text(one(other.dialog(), '.rssh-native-modal-title')), '确认启用「完全权限」？', 'and a confirmation for its own name of it, not another Agent\'s');
      await clickOn(buttonNamed(other.dialog(), '取消'));
      assert.ok(other.dialog() === null);
      await pick(other.agent(), 'traecli');
      assert.equal(shown(other.permission()), 'TRAE 自身的审批策略 · 修改前询问', 'TRAE\'s default, as it names it');
      await clickOn(other.permission());
      assert.deepEqual(['default', 'plan', 'bypass'].map(itemLabel), ['TRAE 自身的审批策略 · 修改前询问', 'Plan · 只读规划', '完全访问 · 跳过审批'], 'and its permissions in its own words');
      await clickOn(other.permission());
      // Pi keeps a policy of its own and has no modes to switch: the screen says so, and offers no mode that is not its own.
      await pick(other.agent(), 'pi');
      assert.equal(other.permission().disabled, true, 'nothing is offered to choose');
      assert.equal(shown(other.permission()), 'Pi 自主工具策略', 'its one policy is named');
      assert.equal(text(one(other.container, '.rssh-session-setup-note[role="status"]')), 'Pi 使用自身的工具策略；不提供 ACP 权限模式切换。', 'and the screen says why');
      assert.equal(all(other.container, '.rssh-session-setup-note[role="status"]').length, 1, 'once');
      await pick(other.agent(), 'codex');
      assert.ok(one(other.container, '.rssh-session-setup-note[role="status"]') === null, 'and the note is not kept for an Agent it is not about');
      await pick(other.agent(), 'pi');
      answer('selectSessionBackend', { ok: true, session: { id: 'acp-1', agent: 'pi', permission: 'default' } });
      await clickOn(other.start()); await settle();
      assert.deepEqual(asked('selectSessionBackend').at(-1), { sessionId: 'dsh-1', backend: { type: 'pi', permission: 'default' } }, 'and starting asks for that policy, and no mode of another Agent\'s');
    } finally { await other.unmount(); }
  });

  test('changing the model or thinking level keeps a confirmed Bypass, so Start stays available', async () => {
    answer('acpSessionOptions', { ok: true, supported: true, features: {}, configOptions: [
      { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'm1', options: [{ value: 'm1', name: 'Model 1' }, { value: 'm2', name: 'Model 2' }] },
      { id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'high', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
    ], availableCommands: [] });
    answer('selectSessionBackend', { ok: true, session: { id: 'acp-1', agent: 'claude', permission: 'bypass' } });
    const given = [];
    const page = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-1', workspace: { remotePath: '/work/app' } }, onSelected: result => given.push(result) }));
    try {
      await pick(page.agent(), 'claude');
      await pick(page.permission(), 'bypass');
      await clickOn(one(page.dialog(), 'input[type="checkbox"]'));
      await clickOn(buttonNamed(page.dialog(), '确认启用'));
      assert.equal(shown(page.permission()), 'Bypass · 跳过审批');
      assert.equal(page.start().disabled, false, 'a confirmed Bypass can start');
      // These are the user-visible fields that silently withdrew the confirmation before the fix.
      await clickOn(buttonLabelled(page.section(), '思考级别: High'));
      await clickOn(one(document, '[data-menu-item-id="low"]')); await settle();
      assert.ok(buttonLabelled(page.section(), '思考级别: Low'));
      assert.equal(page.dialog(), null, 'changing the thinking level does not reopen the confirmation');
      assert.equal(page.start().disabled, false, 'nor withdraw the confirmed Bypass');
      await clickOn(buttonLabelled(page.section(), '模型: Model 1'));
      await clickOn(one(document, '[data-menu-item-id="m2"]')); await settle();
      assert.ok(buttonLabelled(page.section(), '模型: Model 2'));
      assert.equal(page.start().disabled, false, 'changing the model keeps it too');
      await clickOn(page.start()); await settle();
      assert.deepEqual(asked('selectSessionBackend'), [{ sessionId: 'dsh-1', backend: { type: 'claude', permission: 'bypass', model: 'm2', reasoningEffort: 'low' }, confirmBypass: true }], 'the chosen settings and the confirmation travel together');
      assert.deepEqual(given, [{ ok: true, session: { id: 'acp-1', agent: 'claude', permission: 'bypass' } }]);
    } finally { await page.unmount(); }
  });

  test('what the Host refuses is said on the screen and cleared by the next change; while the Host has not answered nothing is sent twice; an archived Session is not given an Agent', async () => {
    const waiting = deferred();
    answer('selectSessionBackend', () => waiting.promise);
    const page = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-1', workspace: { remotePath: '/work/app' } }, onSelected: () => {} }));
    try {
      assert.ok(page.said() === null, 'nothing is complained of to begin with');
      await pick(page.agent(), 'claude');
      await clickOn(page.start());
      assert.equal(page.form().getAttribute('aria-busy'), 'true', 'the form says it is waiting for the Host');
      assert.ok(one(page.start(), '.rssh-native-button-icon'), 'and so does its button, in place of an idle one');
      assert.equal(page.agent().disabled, true, 'the choice cannot be changed under a request on its way');
      assert.equal(page.start().disabled, true, 'nor started again');
      await use(page.form(), new window.Event('submit', { bubbles: true, cancelable: true })); await settle();
      assert.deepEqual(asked('selectSessionBackend'), [{ sessionId: 'dsh-1', backend: { type: 'claude', permission: 'acceptEdits' } }], 'a form sent again meanwhile reaches the Host once only');
      waiting.resolve(refusal('binding_taken', 'Another Agent is already bound to this Session')); await settle();
      assert.equal(text(page.said()), 'Another Agent is already bound to this Session', 'the Host\'s reason is said');
      assert.equal(page.form().getAttribute('aria-busy'), 'false');
      assert.ok(one(page.start(), '.rssh-native-button-icon') === null, 'and its button is idle again');
      assert.equal(page.start().disabled, false, 'and it can be tried again');
      await pick(page.agent(), 'codex');
      assert.ok(page.said() === null, 'the reason is cleared by the next change');
      // A refusal without words, and a request that does not get through, are not passed over in silence either.
      answer('selectSessionBackend', refusal('asleep', ''));
      await clickOn(page.start()); await settle();
      assert.equal(text(page.said()), 'Request failed', 'a refusal the Host gave no reason for still says that it failed');
      answer('selectSessionBackend', () => new TypeError('Failed to fetch'));
      await clickOn(page.start()); await settle();
      assert.equal(text(page.said()), 'Failed to fetch', 'and so does a request that did not get through');
    } finally { await page.unmount(); }
    const askedBefore = asked('selectSessionBackend').length;
    const archived = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-2', workspace: { remotePath: '/work/old' }, archived: true }, onSelected: () => {} }));
    try {
      assert.equal(text(one(archived.container, '.rssh-session-setup-panel .rssh-flow-warning[role="status"]')), '此会话已归档，请先取消归档再选择 Agent。', 'an archived Session says what has to happen first');
      assert.equal(one(archived.container, '.rssh-session-setup-workspace').getAttribute('aria-label'), '远端工作区: /work/old', 'for the workspace it is about');
      assert.equal(archived.agent().disabled, true, 'and offers no Agent');
      assert.equal(archived.start().disabled, true, 'nor a way to start');
      assert.equal(asked('selectSessionBackend').length, askedBefore, 'and asks the Host for nothing');
    } finally { await archived.unmount(); }
  });

  test('an answer that arrives after the screen has closed, or that belongs to a Session the screen is no longer about, is given to no one', async () => {
    const given = [], waiting = deferred();
    answer('selectSessionBackend', () => waiting.promise);
    const page = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-1', workspace: { remotePath: '/work/app' } }, onSelected: result => given.push(result) }));
    try {
      await pick(page.agent(), 'claude');
      await clickOn(page.start());
      // The app now shows another Session. It keys this screen by Session, so that is a new screen, with nothing carried over.
      await page.rerender(React.createElement(SessionSetup, { key: 'dsh-2', backend: { sessionId: 'dsh-2', workspace: { remotePath: '/work/other' } }, onSelected: result => given.push(result) }));
      assert.equal(page.form().getAttribute('aria-busy'), 'false', 'the new screen is not waiting for anything');
      assert.equal(shown(page.agent()), 'Agent 后端', 'and starts with nothing chosen');
      assert.equal(one(page.section(), '.rssh-session-setup-workspace').getAttribute('aria-label'), '远端工作区: /work/other', 'though it is about another workspace');
      waiting.resolve({ ok: true, session: { id: 'acp-1', agent: 'claude' } }); await settle();
      assert.deepEqual(given, [], 'and the late answer to the first Session is given to neither');
    } finally { await page.unmount(); }
    const later = deferred();
    answer('selectSessionBackend', () => later.promise);
    const closed = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-3', workspace: { remotePath: '/work/app' } }, onSelected: result => given.push(result) }));
    await pick(closed.agent(), 'pi');
    await clickOn(closed.start());
    await closed.unmount();
    later.resolve({ ok: true, session: { id: 'acp-3', agent: 'pi' } }); await settle();
    assert.deepEqual(given, [], 'nor is an answer to a screen that has been closed');
  });

  test('New session makes a separate Session in the same workspace and opens it; asked again it opens the one it made, and does not make another; what fails is said beside the control', async () => {
    const made = [], opened = [];
    let opening = async () => {};
    const page = await mount(NewRemoteSession, { workspaceId: 'ws-1', beginNavigation: () => ({ aborted: false }),
      createSession: async args => { made.push(args); return 'new-1'; }, openSession: id => { opened.push(id); return opening(id); } });
    try {
      const control = () => buttonNamed(page.container, '新建会话'), said = () => one(page.container, '.rssh-new-session-error');
      assert.equal(control().title, '在同一工作区新建独立会话，重新选择 Agent；当前会话保留。', 'the control says what it does, and that the current conversation stays');
      assert.ok(said() === null, 'with nothing to complain of');
      await clickOn(control()); await settle();
      assert.deepEqual(made, [{ workspaceId: 'ws-1' }], 'a Session is made in this workspace');
      assert.deepEqual(opened, ['new-1'], 'and opened, to choose its Agent afresh');
      assert.ok(said() === null);
      // Asked again, it opens the Session it made: another is not made for a second click.
      await clickOn(control()); await settle();
      assert.equal(made.length, 1, 'the Session made is not made a second time');
      assert.deepEqual(opened, ['new-1', 'new-1'], 'the one made is opened again');
      // Made, but not opened: the reason is said, and the next attempt opens the one that was made.
      opening = () => Promise.reject(new Error('open failed'));
      await clickOn(control()); await settle();
      assert.equal(text(said()), 'open failed', 'the reason is said beside the control');
      assert.equal(said().getAttribute('role'), 'alert');
      opening = async () => {};
      await clickOn(control()); await settle();
      assert.equal(made.length, 1, 'and it is still not made again');
      assert.deepEqual(opened.slice(-1), ['new-1'], 'but opened');
      assert.ok(said() === null, 'with the reason forgotten');
    } finally { await page.unmount(); }
    // Making it takes a moment: the control shows it is working, and asking again meanwhile makes nothing twice.
    const waiting = deferred(), inTheMaking = [], openedLater = [];
    const busy = await mount(NewRemoteSession, { workspaceId: 'ws-1', beginNavigation: () => ({ aborted: false }),
      createSession: args => { inTheMaking.push(args); return waiting.promise; }, openSession: async id => { openedLater.push(id); } });
    try {
      const control = () => buttonNamed(busy.container, '新建会话');
      // Idle or working is read from whether the control can be pressed: since the header was redrawn it carries its mark when idle too.
      assert.equal(control().disabled, false, 'idle to begin with'); assert.ok(control().querySelector('svg'), 'with its mark');
      await clickOn(control());
      assert.equal(control().disabled, true, 'the control shows it is working');
      await clickOn(control());
      assert.equal(inTheMaking.length, 1, 'and a second click asks for nothing more');
      waiting.resolve('new-2'); await settle();
      assert.deepEqual(openedLater, ['new-2'], 'and the Session is opened once it has been made');
      assert.equal(control().disabled, false, 'with the control idle again');
    } finally { await busy.unmount(); }
    // Making it fails: the reason is said, and the next attempt makes it again — nothing was made to open.
    const attempts = [], openedAfterFailure = [];
    let attempt = () => Promise.reject(new Error('The workspace is not reachable'));
    const failing = await mount(NewRemoteSession, { workspaceId: 'ws-1', beginNavigation: () => ({ aborted: false }),
      createSession: args => { attempts.push(args); return attempt(); }, openSession: async id => { openedAfterFailure.push(id); } });
    try {
      await clickOn(buttonNamed(failing.container, '新建会话')); await settle();
      assert.equal(text(one(failing.container, '.rssh-new-session-error')), 'The workspace is not reachable', 'the reason is said beside the control');
      assert.deepEqual(openedAfterFailure, [], 'and nothing is opened');
      attempt = async () => 'new-3';
      await clickOn(buttonNamed(failing.container, '新建会话')); await settle();
      assert.equal(attempts.length, 2, 'and the next attempt makes it again');
      assert.deepEqual(openedAfterFailure, ['new-3']);
      assert.ok(one(failing.container, '.rssh-new-session-error') === null, 'with the reason forgotten');
    } finally { await failing.unmount(); }
  });

  test('a Session made under a navigation the person has given up is not opened after them, and that is no failure; a control closed meanwhile opens nothing', async () => {
    // The person has navigated away while it was being made.
    const gone = [], goneOpened = [];
    const left = await mount(NewRemoteSession, { workspaceId: 'ws-1', beginNavigation: () => ({ aborted: true }),
      createSession: async args => { gone.push(args); return 'new-5'; }, openSession: async id => { goneOpened.push(id); } });
    try {
      await clickOn(buttonNamed(left.container, '新建会话')); await settle();
      assert.deepEqual(gone, [{ workspaceId: 'ws-1' }], 'the Session is made all the same');
      assert.deepEqual(goneOpened, [], 'but not opened under a navigation that was given up');
      assert.ok(one(left.container, '.rssh-new-session-error') === null, 'and that is not complained of');
    } finally { await left.unmount(); }
    // Nor is a failure to make it, under such a navigation.
    const late = [], lateOpened = [];
    const failing = await mount(NewRemoteSession, { workspaceId: 'ws-1', beginNavigation: () => ({ aborted: true }),
      createSession: async args => { late.push(args); throw new Error('made too late'); }, openSession: async id => { lateOpened.push(id); } });
    try {
      await clickOn(buttonNamed(failing.container, '新建会话')); await settle();
      assert.equal(late.length, 1, 'it was asked for');
      assert.ok(one(failing.container, '.rssh-new-session-error') === null, 'and its failure is not complained of either: no one is waiting for it');
    } finally { await failing.unmount(); }
    // Closed while its Session was being made: nothing is opened into a screen that is gone.
    const pending = deferred(), pendingOpened = [];
    const going = await mount(NewRemoteSession, { workspaceId: 'ws-1', beginNavigation: () => ({ aborted: false }),
      createSession: () => pending.promise, openSession: async id => { pendingOpened.push(id); } });
    await clickOn(buttonNamed(going.container, '新建会话'));
    await going.unmount();
    pending.resolve('new-9'); await settle();
    assert.deepEqual(pendingOpened, [], 'nothing is opened for a control that is no longer on screen');
  });

  test('a file shown as code keeps its lines, numbered, and marks each piece by what its language makes it — the language given, or the one its name says', async () => {
    const page = await mount(SyntaxPreview, { text: 'const answer = 42;\n\n// done', label: 'src/sum.js' });
    try {
      const preview = () => one(page.container, '.rssh-files-code-preview'), lines = () => all(preview(), '.rssh-files-code-line');
      const code = number => one(lines()[number - 1], 'code');
      assert.equal(preview().getAttribute('role'), 'region');
      assert.equal(preview().getAttribute('aria-label'), 'src/sum.js', 'named for the file it shows');
      assert.equal(preview().getAttribute('tabindex'), '0', 'and reachable with the keyboard');
      assert.equal(preview().getAttribute('data-language'), 'javascript', 'shown as the language its name says');
      assert.deepEqual(lines().map(line => line.getAttribute('data-line')), ['1', '2', '3'], 'each line with its number');
      assert.deepEqual(lines().map(line => text(one(line, '.rssh-files-code-number'))), ['1', '2', '3']);
      assert.ok(all(preview(), '.rssh-files-code-number').every(node => node.getAttribute('aria-hidden') === 'true'), 'which are for the eye: what is read aloud is the code');
      assert.equal(text(code(1)), 'const answer = 42;', 'the line as it is written');
      assert.equal(all(code(1), 'span').map(text).join(''), 'const answer = 42;', 'in pieces, which together are the line');
      assert.deepEqual([text(one(code(1), '.rssh-syntax-keyword')), text(one(code(1), '.rssh-syntax-number'))], ['const', '42'], 'with its keyword and its number marked as such');
      assert.equal(text(code(3)), '// done');
      assert.equal(one(code(3), 'span').className, 'rssh-syntax-comment', 'and a comment as a comment');
      assert.ok(all(preview(), 'code span').every(span => /^rssh-syntax-(keyword|plain|punctuation|number|comment)$/.test(span.className)), 'and each piece as one of the things the language makes it');
      assert.equal(code(2).textContent, '\u200b', 'an empty line is kept open, as a line');
      assert.equal(all(code(2), 'span').length, 0, 'with nothing in it presented as something');
      // Another text: drawn anew, for that text.
      await page.rerender(SyntaxPreview, { text: 'a\nb\nc\nd', label: 'src/sum.js' });
      assert.deepEqual(lines().map(line => text(one(line, 'code'))), ['a', 'b', 'c', 'd'], 'a file shown again shows its own lines, not the last one\'s');
    } finally { await page.unmount(); }
    const given = await mount(SyntaxPreview, { text: '{"ready": true}', language: 'json', label: 'state' });
    try {
      const preview = one(given.container, '.rssh-files-code-preview');
      assert.equal(preview.getAttribute('data-language'), 'json', 'the language given is the one used');
      assert.equal(text(one(preview, 'code')), '{"ready": true}', 'with the text as it is');
      assert.deepEqual([text(one(preview, '.rssh-syntax-key')), text(one(preview, '.rssh-syntax-literal'))], ['"ready"', 'true'], 'and its key and its literal marked as such');
    } finally { await given.unmount(); }
    const plain = await mount(SyntaxPreview, { text: 'hello', label: 'notes.unknown-ext' });
    try {
      const preview = one(plain.container, '.rssh-files-code-preview');
      assert.equal(preview.getAttribute('data-language'), 'plain', 'no language is guessed for a name that names none');
      assert.equal(text(one(preview, 'code')), 'hello');
      assert.equal(one(preview, 'code').children.length, 1, 'shown whole, as the plain text it is taken to be');
    } finally { await plain.unmount(); }
    const named = await mount(SyntaxPreview, { text: 'FROM scratch', label: 'Dockerfile' });
    try { assert.equal(one(named.container, '.rssh-files-code-preview').getAttribute('data-language'), 'docker', 'a name that is a language by itself is one'); } finally { await named.unmount(); }
  });

  test('the messages waiting behind a running turn are listed as they were queued — their text, and the files on them by name and size and never as pictures — and each can be rewritten, removed or sent into the turn now', async () => {
    const acted = [];
    const long = 'x'.repeat(600);
    const imageLoads = [];
    const imageContext = { id: 'acp-image', dshSessionId: 'session-image', loadImage: async url => { imageLoads.push(url); return 'blob:queue-thumb'; } };
    imageContext.loadImage.peek = () => null;
    const page = queue(await mount(NativeQueueView, { t, disabled: false, canSendNow: true, sendNowReason: '', onRemove: async id => { acted.push(['remove', id]); },
      onEdit: async (id, words) => { acted.push(['edit', id, words]); }, onSendNow: async id => { acted.push(['send now', id]); },
      imageContext,
      items: [
        { requestId: 'q1', text: 'first, waiting', attachments: [{ name: 'notes.txt', type: 'file', size: 2048 }] },
        { requestId: 'q2', turnId: 'turn-2', text: 'second, with a picture', attachments: [{ type: 'image', remotePath: '/work/app/shots/Screen Shot.png' }, { type: 'file', bytes: 72 }] },
        { requestId: 'q3', text: long, textTruncated: true }] }));
    try {
      const control = (row, label) => buttonLabelled(row, label), files = row => all(row, '.rssh-native-queue-file');
      assert.ok(page.dock(), 'with messages waiting, the list is drawn');
      assert.equal(page.heading().tagName, 'BUTTON', 'several of them are folded under a heading');
      assert.equal(text(one(page.heading(), '.rssh-native-queue-count')), '3 条排队消息', 'which says how many, in the app\u2019s own words (QueueDock.tsx:204, queue.count)');
      assert.equal(page.heading().getAttribute('aria-expanded'), 'false');
      assert.equal(page.list().hidden, true, 'and keeps them out of sight until it is opened');
      assert.equal(page.rows().length, 0, 'so nothing more is drawn than the count');
      await clickOn(page.heading());
      await settle();
      assert.equal(page.heading().getAttribute('aria-expanded'), 'true', 'the heading opens the list');
      assert.equal(page.list().hidden, false);
      assert.equal(page.list().getAttribute('aria-label'), '待发送消息', 'and the list is named for what it holds');
      assert.deepEqual(page.rows().map(row => text(one(row, '.rssh-native-queue-preview'))), ['first, waiting', 'second, with a picture', long], 'each message as it was queued');
      // The files on a queued message: named and sized as its record says — and no more than that.
      assert.deepEqual(files(page.rows()[0]).map(file => text(one(file, '.rssh-native-queue-fileName'))), ['notes.txt']);
      assert.equal(text(one(files(page.rows()[0])[0], '.rssh-native-queue-fileSize')), '2.0 KiB', 'a size shown as the record gives it');
      assert.equal(files(page.rows()[0])[0].title, 'notes.txt');
      assert.equal(one(files(page.rows()[0])[0], '.rssh-native-queue-fileIcon').getAttribute('aria-hidden'), 'true', 'with a mark for the eye only');
      assert.deepEqual(files(page.rows()[1]).map(file => text(one(file, '.rssh-native-queue-fileName'))), [t('acp.fileAttachment')], 'the unnamed file keeps its compact card beside the picture');
      assert.equal(text(one(files(page.rows()[1])[0], '.rssh-native-queue-fileSize')), '72 B', 'a size the record carries under another name is shown');
      assert.equal(files(page.rows()[1])[0].title, t('acp.fileAttachment'));
      const thumb = one(page.rows()[1], '.rssh-native-queue-thumb');
      assert.ok(thumb, 'the queued picture is a thumbnail, as QueueDock draws it');
      assert.equal(thumb.tagName, 'IMG');
      assert.equal(thumb.getAttribute('alt'), 'Screen Shot.png');
      assert.equal(thumb.getAttribute('src'), 'blob:queue-thumb');
      assert.equal(imageLoads.length, 1, 'one authorized image load, not a metadata URL');
      const requested = new URL(imageLoads[0], 'http://127.0.0.1');
      assert.equal(requested.pathname, '/remote-ssh/v3/message-image');
      assert.equal(requested.searchParams.get('id'), 'acp-image');
      assert.equal(requested.searchParams.get('dshSessionId'), 'session-image');
      assert.equal(requested.searchParams.get('turnId'), 'turn-2');
      assert.equal(requested.searchParams.get('index'), '0');
      assert.equal(requested.searchParams.has('steerRequestId'), false);
      assert.doesNotMatch(imageLoads[0], /Screen Shot|remotePath/);
      assert.equal(all(page.dock(), 'img').length, 1, 'only that queued picture is drawn, through the scoped route');
      assert.equal(files(page.rows()[2]).length, 0, 'and a message without files shows none');
      // Rewriting one, in place.
      await clickOn(control(page.rows()[0], '编辑排队消息'));
      assert.equal(page.editor().value, 'first, waiting', 'opened on the message');
      assert.equal(page.editor().getAttribute('aria-label'), '编辑排队消息');
      assert.equal(page.rows()[0].hasAttribute('data-editing'), true, 'with the row marked as the one being edited');
      assert.equal(control(page.rows()[0], '移除排队消息'), undefined, 'and its other actions given way meanwhile');
      assert.equal(control(page.rows()[0], '立即发送'), undefined);
      assert.equal(buttonLabelled(page.dock(), '保存修改').disabled, false);
      await typeInto(page.editor(), '   ');
      assert.equal(buttonLabelled(page.dock(), '保存修改').disabled, true, 'a message cannot be saved empty');
      await typeInto(page.editor(), 'first, reworded');
      // The app's InlineEditor (DSH 0.3.0-rc.1) saves on Enter; Shift+Enter only breaks the line.
      await keyOn(page.editor(), 'Enter', { shiftKey: true }); await settle();
      assert.deepEqual(acted, [], 'a line break does not save');
      assert.equal(page.editor().value, 'first, reworded', 'and the editor is left to the browser to break the line (this DOM inserts no text)');
      await typeInto(page.editor(), 'first, reworded again'); await keyOn(page.editor(), 'Enter'); await settle();
      assert.deepEqual(acted, [['edit', 'q1', 'first, reworded again']], 'saving sends the new wording of that message, and of that message only');
      assert.equal(page.editor(), null, 'and closes the editor');
      assert.equal(text(one(page.rows()[0], '.rssh-native-queue-preview')), 'first, waiting', 'while the list shows what the Agent has reported: it is the Agent that says otherwise');
      // A change given up, in each of the ways there are.
      await clickOn(control(page.rows()[1], '编辑排队消息'));
      await typeInto(page.editor(), 'changed my mind');
      await keyOn(page.editor(), 'Escape');
      assert.equal(page.editor(), null, 'Escape gives the change up');
      assert.equal(text(one(page.rows()[1], '.rssh-native-queue-preview')), 'second, with a picture', 'and the message is as it was');
      await clickOn(control(page.rows()[1], '编辑排队消息'));
      await clickOn(buttonLabelled(page.dock(), '取消编辑'));
      assert.equal(page.editor(), null, 'as does the cancel button');
      assert.equal(acted.length, 1, 'with nothing sent for either');
      // Removing one, and sending one into the turn now.
      await clickOn(control(page.rows()[1], '移除排队消息')); await settle();
      await clickOn(control(page.rows()[2], '立即发送')); await settle();
      assert.deepEqual(acted.slice(1), [['remove', 'q2'], ['send now', 'q3']], 'each asked of the Host for that message');
      assert.equal(page.rows().length, 3, 'and the list waits for the Agent to report the change, rather than dropping a row on its own');
      assert.equal(page.said(), null, 'with nothing failed');
      // A message the record carries only in part is shown as a preview: it can be sent or removed, but not rewritten, for its whole text is not here.
      const notHere = '这条排队消息较长，这里只有预览；为避免覆盖完整内容，暂不支持直接编辑，可删除后重新发送。';
      // QueueDock.tsx:217,293-306 (3.0.0-rc.151): as the app's edit action over a message it cannot rewrite, the control keeps the name of
      // the control and cannot be used; why is its `title`, since a disabled button raises no bubble and fires no hover events.
      assert.equal(control(page.rows()[2], '编辑排队消息').disabled, true, 'not rewritten, under the name of the control');
      assert.equal(control(page.rows()[2], '编辑排队消息').title, notHere, 'and saying why in its title');
      assert.equal(control(page.rows()[2], notHere), undefined, 'not offered under a second name');
      assert.equal(control(page.rows()[2], '移除排队消息').disabled, false, 'though it can be removed');
      assert.equal(text(one(page.rows()[2], '.rssh-native-queue-status')), '…', 'and the row is marked as a preview');
      assert.equal(one(page.rows()[2], '.rssh-native-queue-status').getAttribute('aria-label'), '这里只显示消息预览，完整内容已保留在队列中。');
      assert.equal(one(page.rows()[2], '.rssh-native-queue-preview').title, '这里只显示消息预览，完整内容已保留在队列中。');
      assert.equal(one(page.rows()[0], '.rssh-native-queue-status'), null, 'which a message carried whole is not');
      assert.equal(one(page.rows()[0], '.rssh-native-queue-preview').title, '');
    } finally { await page.unmount(); }
  });

  test('a queued thumbnail keeps the native empty placeholder until the scoped loader gives a URL, and falls back on error', async () => {
    const base = { t, onRemove: async () => {}, onEdit: async () => {}, onSendNow: async () => {} };
    const calls = []; const failing = async url => { calls.push(url); throw new Error('gone'); }; failing.peek = () => null;
    const page = queue(await mount(NativeQueueView, { ...base, items: [{ requestId: 'q1', turnId: 'turn-1', text: 'one', attachments: [{ type: 'image', name: 'shot.png' }] }], imageContext: { id: 'acp-image', dshSessionId: 'session-image', loadImage: failing } }));
    try {
      await settle();
      assert.equal(calls.length, 1); assert.match(calls[0], /turnId=turn-1/);
      assert.equal(all(page.dock(), 'img').length, 0, 'a failed load leaves no broken image');
      assert.equal(all(page.dock(), '.rssh-native-queue-thumb').length, 1);
      assert.equal(one(page.dock(), '.rssh-native-queue-thumb').getAttribute('aria-hidden'), 'true');
    } finally { await page.unmount(); }
    const without = queue(await mount(NativeQueueView, { ...base, items: [{ requestId: 'q1', turnId: 'turn-1', attachments: [{ type: 'image', name: 'shot.png' }] }] }));
    try {
      await settle();
      assert.equal(all(without.dock(), 'img').length, 0, 'without the session context metadata is never an image source');
      assert.equal(one(without.dock(), '.rssh-native-queue-thumb').getAttribute('aria-hidden'), 'true');
    } finally { await without.unmount(); }
    let loads = 0; const cached = async url => { loads++; return 'blob:fresh'; }; cached.peek = () => 'blob:cached';
    const page2 = queue(await mount(NativeQueueView, { ...base, items: [{ requestId: 'q3', turnId: 'turn-3', text: 'cached', attachments: [{ type: 'image', name: 'cached.png' }] }], imageContext: { id: 'acp-image', dshSessionId: 'session-image', loadImage: cached } }));
    try {
      await settle();
      const img = one(page2.dock(), 'img'); assert.equal(img.getAttribute('src'), 'blob:cached'); assert.equal(loads, 0, 'a cached blob is shown without reloading');
      await use(img, new window.Event('error'));
      assert.equal(all(page2.dock(), 'img').length, 0, 'a decoded image error returns to the empty placeholder');
    } finally { await page2.unmount(); }
  });

  test('each action of a queued message is named by a bubble after a hover, as the app\u2019s are, and one that cannot be used says why in its title alone', async () => {
    // QueueDock.tsx:263-344 with primitives' Tooltip.tsx (the plugin's copy, native-overlays.js): the bubble comes 500 ms after the pointer
    // rests on the action, with the action's own name; a disabled action gets no bubble, and its reason is its `title` (QueueDock.tsx:217).
    // This DOM has no pointer event and no resize observer: the first is a mouse event that says which pointer it was, the second is asked
    // for the bubble's size and answers as a browser would measure a short label.
    window.PointerEvent = class PointerEvent extends window.MouseEvent { constructor(type, init = {}) { super(type, init); this.pointerType = init.pointerType ?? ''; } };
    const measured = [];
    globalThis.ResizeObserver = class { constructor(callback) { this.callback = callback; measured.push(this); } observe(target) { this.target = target; } disconnect() {} };
    const page = queue(await mount(NativeQueueView, { t, disabled: false, canSendNow: false, sendNowReason: 'acp.queueSendNowNoTurn', onRemove: async () => {}, onEdit: async () => {}, onSendNow: async () => {}, items: [
      { requestId: 'q1', text: 'one' }, { requestId: 'q2', text: 'two', textTruncated: true }] }));
    try {
      await clickOn(page.heading());
      const [first, second] = page.rows();
      const bubbles = () => all(document, '[role="tooltip"]').map(node => text(node));
      const rest = async target => { await use(target, new window.PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' })); await settle(560); };
      const leave = target => use(target, new window.PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }));
      const edit = buttonLabelled(first, t('acp.queueEdit')), remove = buttonLabelled(first, t('acp.queueRemove')), sendNow = buttonLabelled(first, t('acp.queueSendNowNoTurnShort'));
      assert.equal(edit.title, '', 'an action that can be used carries no title: its bubble names it');
      assert.equal(remove.title, '');
      assert.equal(sendNow.title, t('acp.queueSendNowNoTurnShort'), 'the one that cannot be used says why in its title, as the app\u2019s steer button does');
      assert.equal(bubbles().length, 0, 'nothing is raised while the pointer rests nowhere');
      // Nothing before the delay has passed.
      await use(edit, new window.PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
      await settle(200);
      assert.equal(bubbles().length, 0, 'not before 500 ms have passed');
      await settle(400);
      assert.deepEqual(bubbles(), [t('acp.queueEdit')], 'then the bubble names the action');
      assert.equal(measured.at(-1).target, one(document, '[role="tooltip"]'), 'the bubble is measured before it is placed');
      assert.equal(edit.getAttribute('data-side'), null, 'the anchor itself is not the bubble');
      await leave(edit);
      assert.equal(bubbles().length, 0, 'and the pointer leaving takes it away');
      await rest(remove);
      assert.deepEqual(bubbles(), [t('acp.queueRemove')]);
      await leave(remove);
      await rest(sendNow);
      assert.equal(bubbles().length, 0, 'a disabled action raises no bubble, disabled buttons firing no hover events in a browser either');
      await leave(sendNow);
      // A truncated message cannot be rewritten: its edit action keeps the app's title and gets no bubble.
      const editTruncated = buttonLabelled(second, t('acp.queueEdit'));
      assert.equal(editTruncated.title, t('acp.queueEditTruncatedUnsupported'), 'the reason is the title, as QueueDock.tsx:217-219');
      assert.equal(editTruncated.disabled, true);
      await rest(editTruncated);
      assert.equal(bubbles().length, 0, 'and no bubble over it');
      await leave(editTruncated);
    } finally { await page.unmount(); delete window.PointerEvent; delete globalThis.ResizeObserver; }
  });

  test('while one request about the waiting messages is on its way the others wait, and each row says so; a request that fails is said in its reason\'s own words, and the message stays listed', async () => {
    const items = [{ requestId: 'q1', text: 'one' }, { requestId: 'q2', text: 'two' }];
    let refuse = null;
    const failing = async () => { if (refuse) throw refuse; };
    const props = extra => ({ items, t, canSendNow: true, onRemove: failing, onEdit: failing, onSendNow: failing, ...extra });
    const holding = deferred();
    const page = queue(await mount(NativeQueueView, props({ onRemove: () => holding.promise })));
    try {
      await clickOn(page.heading());
      await clickOn(buttonLabelled(page.rows()[0], '移除排队消息'));
      assert.equal(page.rows()[0].getAttribute('aria-busy'), 'true', 'the row says its request is on its way');
      // As in the app, a control's name follows what it is doing; a control carries no title (its bubble shows the name, Tooltip.tsx).
      assert.equal(buttonLabelled(page.rows()[0], '正在移除…').title, '', 'and so does the control that was asked of it, in its name');
      assert.equal(page.rows()[1].getAttribute('aria-busy'), 'false', 'while the other row does not');
      for (const label of ['移除排队消息', '编辑排队消息', '立即发送']) assert.equal(buttonLabelled(page.rows()[1], label).disabled, true, 'and its own controls wait: ' + label);
      assert.equal(page.heading().disabled, true, 'as does the heading');
      holding.resolve(); await settle();
      assert.equal(page.rows()[0].getAttribute('aria-busy'), 'false', 'once it has been answered');
      assert.equal(buttonLabelled(page.rows()[1], '移除排队消息').disabled, false);
      assert.equal(page.said(), null, 'with nothing failed');
      await page.rerender(NativeQueueView, props({})); await settle();
      // Each way sending into the turn now can fail is said as that failure is.
      const ways = [['queue_awaiting_turn', 'acp.queueSendNowNoTurn'], ['steering_not_injected', 'acp.queueSendNowNoTurn'], ['queue_already_started', 'acp.queueSendNowAlreadyStarted'],
        ['steering_unknown', 'acp.queueSendNowUnknown'], ['steering_failed', 'acp.queueSendNowFailed'], ['queue_promotion_in_progress', 'acp.queueSendNowBusy'], ['steer_content_unsupported', 'acp.queueSendNowContentUnsupported'], ['steering_unsupported', 'acp.queueSendNowUnsupported']];
      for (const [code, words] of ways) {
        refuse = Object.assign(new Error('failed'), { code });
        await clickOn(buttonLabelled(page.rows()[0], '立即发送')); await settle();
        // The row says in one sentence what became of the message; the sentence that explains it at length is the row's hover text.
        assert.equal(text(page.said()), t(words + 'Short'), 'a failure ' + code + ' is said in its own words, in one sentence');
        assert.equal(page.said().getAttribute('title'), t(words), 'with the full explanation as its hover text');
        assert.ok(text(page.said()).length < t(words).length, 'shorter than the explanation');
        assert.equal(text(one(page.rows()[0], '.rssh-native-queue-preview')), 'one', 'with the message still listed');
        assert.equal(buttonLabelled(page.rows()[0], '立即发送').disabled, false, 'and able to be tried again');
      }
      refuse = new Error('failed without a reason');
      await clickOn(buttonLabelled(page.rows()[0], '立即发送')); await settle();
      assert.equal(text(page.said()), '无法立即发送，消息仍在队列中。', 'and one with no known reason says at least that much');
      assert.equal(page.said().getAttribute('title'), '无法立即发送；消息仍在队列中，当前 turn 未被中断。');
      // Removing can fail, and says the queue may not have changed.
      refuse = new Error('the queue is locked');
      await clickOn(buttonLabelled(page.rows()[0], '移除排队消息')); await settle();
      assert.equal(text(page.said()), '无法移除消息，队列状态尚未更改；它可能已开始发送。请等待状态刷新后重试。');
      assert.equal(page.said().hasAttribute('title'), false, 'a removal\u2019s failure is not a 「立即发送」 sentence: shown as it is, with no hover text');
      assert.equal(text(one(page.rows()[0], '.rssh-native-queue-preview')), 'one', 'and the message is still listed');
      // So can saving a change: what was written is kept, and it can be tried again.
      await clickOn(buttonLabelled(page.rows()[0], '编辑排队消息'));
      await typeInto(page.editor(), 'reworded');
      assert.equal(page.said(), null, 'the last reason is cleared when something else is asked');
      await clickOn(buttonLabelled(page.dock(), '保存修改')); await settle();
      assert.equal(text(page.said()), '无法保存修改；队列内容未更改，请重试。', 'a change that could not be saved says the queue is unchanged');
      assert.equal(page.editor().value, 'reworded', 'with what was written kept');
      refuse = null;
      const saving = deferred();
      await page.rerender(NativeQueueView, props({ onEdit: () => saving.promise })); await settle();
      await clickOn(buttonLabelled(page.dock(), '保存修改'));
      assert.ok(buttonLabelled(page.dock(), '正在保存…'), 'while the change is being saved, the control says so');
      assert.equal(buttonLabelled(page.dock(), '正在保存…').disabled, true, 'and cannot be pressed again');
      assert.equal(buttonLabelled(page.dock(), '取消编辑').disabled, true, 'nor the change given up meanwhile');
      assert.equal(page.editor().disabled, true, 'nor the text changed');
      await keyOn(page.editor(), 'Escape');
      assert.ok(page.editor(), 'with the editor kept open');
      saving.resolve(); await settle();
      assert.equal(page.editor(), null, 'and closed once the change is saved');
      assert.equal(page.said(), null);
    } finally { await page.unmount(); }
  });

  test('an injected Host receipt with a native recording diagnosis stays successful and says the neutral sync warning once until it clears', async () => {
    const diagnostic = { code: 'native_flush_failed', message: 'native mirror unavailable', recoverable: true };
    const notices = [], listeners = new Set();
    const queuedMessages = [{ requestId: 'q1', text: 'while you work' }];
    let state = { binding: { id: 'acp-1', sessionId: 'native-acp', agent: 'claude', status: 'ready' },
      items: [], turns: {}, hasEarlier: false, oldestSeq: null, cursor: { generation: 'g1', seq: 0 },
      permissions: [], elicitations: [], queuedMessages, suggestions: [],
      config: {}, capabilities: { steering: { supported: true } }, commands: [],
      running: true, loading: false, resuming: false, connecting: false, connected: true, everConnected: true,
      failure: null, error: '', transportError: '', subscriptionDiagnostic: null };
    const session = nativeRecordingError => ({ ...state.binding, busy: true, status: 'prompting', cursor: state.cursor, queuedMessages, nativeRecordingError });
    const publish = nativeRecordingError => { state = applySnapshot(state, session(nativeRecordingError)); for (const listener of listeners) listener(); };
    const composerState = { draft: '', quotes: [], attachments: [], references: [], sending: false, readingFiles: false, uploads: {}, error: '', pendingKind: null };
    const composer = { getSnapshot: () => composerState, subscribe: () => () => {}, setDraft() {}, addQuote() {}, removeQuote() {}, setAttachments() {}, receiveFiles: async () => [] };
    const client = { viewKey: 'native-receipt', composer, imageLoader: { peek: () => null }, get state() { return state; },
      subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); }, getSnapshot: () => state,
      ensureConnected() {}, connect: async () => {}, history: async () => {},
      action: async method => { const result = { ok: true, outcome: method === 'acpPromoteQueued' ? 'injected' : 'queued', nativeRecordingError: diagnostic, session: session(diagnostic) }; state = applySnapshot(state, result.session); for (const listener of listeners) listener(); return result; } };
    const clients = { peek: () => client, acquire: () => ({ client, release() {} }) };
    const backend = { sessionId: 'dsh-1', remote: true, workspace: { id: 'w1', remotePath: '/work/app' }, backend: { type: 'claude' }, binding: state.binding, canonicalRemotePath: '/work/app' };
    const previousObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    const page = await mount(ChatPane, { backend, clients, preferences: { transcriptView: 'standard' }, busyEnter: 'queue',
      inputActions: { insertQuote() {} }, notify: (text, success, action) => notices.push({ text, success, action }) });
    try {
      const sendNow = () => buttonLabelled(page.container, '立即发送');
      await clickOn(sendNow()); await settle();
      assert.deepEqual(notices.map(notice => notice.text), [t('acp.nativeRecordingWarning')]);
      assert.equal(state.binding.nativeRecordingError, diagnostic, 'the real applySnapshot stores the diagnosis on binding');
      assert.equal(state.nativeRecordingError, undefined, 'there is no top-level nativeRecordingError to read');
      assert.equal(notices[0].success, undefined, 'the neutral warning is not painted as a successful injection');
      assert.equal(one(page.container, '.rssh-native-queue-error'), null, 'no queueSendNowFailed / remains-queued error is raised');
      assert.equal(text(one(page.container, '.rssh-native-queue-preview')), 'while you work');
      await clickOn(sendNow()); await settle();
      assert.equal(notices.length, 1, 'the same diagnostic is not announced for every receipt');
      await act(async () => publish(diagnostic));
      assert.equal(notices.length, 1, 'the state snapshot of that same receipt does not duplicate the notice');
      await act(async () => publish(null));
      assert.equal(notices.length, 1, 'recovery itself is silent');
      await act(async () => publish(diagnostic));
      assert.deepEqual(notices.map(notice => notice.text), [t('acp.nativeRecordingWarning'), t('acp.nativeRecordingWarning')], 'a new failure after recovery is announced once');
    } finally {
      await page.unmount();
      if (previousObserver === undefined) delete globalThis.ResizeObserver; else globalThis.ResizeObserver = previousObserver;
    }
  });

  test('an interrupted Host Runtime turn is shown and its continue action asks the Host to queue one new prompt', async () => {
    const interruptedTurn = { id: 'turn-1', requestId: 'req-1', submitted: true, unsafe: false };
    const state = { binding: { id: 'acp-host', sessionId: 'native-acp', agent: 'claude', status: 'ready', runtimeMode: 'host', interruptedTurn },
      items: [], turns: {}, hasEarlier: false, oldestSeq: null, cursor: { generation: 'g1', seq: 0 }, permissions: [], elicitations: [], queuedMessages: [], suggestions: [],
      config: {}, capabilities: {}, commands: [], running: false, loading: false, resuming: false, connecting: false, connected: true, everConnected: true,
      failure: null, error: '', transportError: '', subscriptionDiagnostic: null };
    const composerState = { draft: '', quotes: [], attachments: [], references: [], sending: false, readingFiles: false, uploads: {}, error: '', pendingKind: null };
    const composer = { getSnapshot: () => composerState, subscribe: () => () => {}, setDraft() {}, addQuote() {}, removeQuote() {}, setAttachments() {}, receiveFiles: async () => [] };
    let connects = 0;
    const client = { viewKey: 'interrupted', composer, imageLoader: { peek: () => null }, get state() { return state; }, subscribe: () => () => {}, getSnapshot: () => state,
      ensureConnected() {}, connect: async () => { connects++; }, history: async () => {}, action: async () => ({ ok: true }) };
    const clients = { peek: () => client, acquire: () => ({ client, release() {} }) };
    const backend = { sessionId: 'dsh-host', remote: true, hostRuntime: true, workspace: { id: 'w1', remotePath: '/local/app' }, backend: { type: 'claude' } };
    const previousObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    answer('acpContinue', { ok: true, continued: true, session: { id: 'acp-host', interruptedTurn: null } });
    const page = await mount(ChatPane, { backend, clients, preferences: { transcriptView: 'standard' }, busyEnter: 'queue', inputActions: { insertQuote() {} } });
    try {
      await settle();
      const notice = one(page.container, '.rssh-connection-bar[data-kind="interrupted"]');
      assert.ok(notice, 'the interrupted turn has its own notice');
      assert.equal(text(one(notice, '.rssh-connection-title')), '上一轮已中断');
      assert.match(text(notice), /不会重发原消息/);
      await clickOn(buttonNamed(notice, '继续上一轮')); await settle();
      assert.deepEqual(asked('acpContinue'), [{ id: 'acp-host', dshSessionId: 'dsh-host' }], 'the Host is asked for a manual continuation of this Session');
      assert.equal(connects, 1, 'the page reconnects to read the new state');
    } finally {
      await page.unmount();
      if (previousObserver === undefined) delete globalThis.ResizeObserver; else globalThis.ResizeObserver = previousObserver;
    }
  });

  test('a queued message that is only a file can still be rewritten, and a picture its record does not name is called a picture and nothing more; a request still on its way when the list is closed is let go', async () => {
    const imageContext = { id: 'acp-image', dshSessionId: 'session-image', loadImage: async () => 'blob:anonymous-picture' };
    imageContext.loadImage.peek = () => null;
    const page = queue(await mount(NativeQueueView, { t, imageContext, items: [{ requestId: 'q1', turnId: 'turn-1', text: '', attachments: [{ type: 'image' }] }], onEdit: async () => {}, onRemove: async () => {} }));
    try {
      await settle();
      const picture = one(page.rows()[0], '.rssh-native-queue-thumb');
      assert.equal(picture.tagName, 'IMG');
      assert.equal(picture.getAttribute('alt'), t('acp.imageAttachment'), 'a picture the record does not name is called a picture');
      assert.equal(picture.getAttribute('src'), 'blob:anonymous-picture');
      assert.equal(one(page.rows()[0], '.rssh-native-queue-file'), null, 'an image is a thumbnail, not a file card');
      assert.equal(one(page.rows()[0], '.rssh-native-queue-fileSize'), null, 'with no size invented for it');
      assert.equal(text(one(page.rows()[0], '.rssh-native-queue-preview')), '', 'a message that is only a file has no text to show, and shows none');
      assert.equal(buttonLabelled(page.rows()[0], '编辑排队消息').disabled, false, 'and can be rewritten: such text as it has is all here');
      await clickOn(buttonLabelled(page.rows()[0], '编辑排队消息'));
      assert.equal(page.editor().value, '', 'from nothing');
      assert.equal(buttonLabelled(page.dock(), '保存修改').disabled, true, 'with nothing to save until something is written');
      await typeInto(page.editor(), 'a caption');
      assert.equal(buttonLabelled(page.dock(), '保存修改').disabled, false);
      await clickOn(buttonLabelled(page.dock(), '取消编辑'));
      assert.equal(page.editor(), null);
    } finally { await page.unmount(); }
    // Closed while a request about it is still on its way.
    const held = deferred();
    const going = queue(await mount(NativeQueueView, { t, items: [{ requestId: 'q1', text: 'one' }], onRemove: () => held.promise }));
    await clickOn(buttonLabelled(going.rows()[0], '移除排队消息'));
    assert.equal(going.rows()[0].getAttribute('aria-busy'), 'true');
    await going.unmount();
    held.resolve(); await settle();
    assert.ok(one(document, '.rssh-native-queue-dock') === null, 'and nothing is drawn for it when the answer comes');
    assert.ok(one(document, '.rssh-native-queue-error') === null, 'nor anything complained of');
  });

  test('the list follows what the Agent reports: an editor closes when its message is gone and the list closes when the last one is; where the turn cannot take a message now, the control says so instead of offering what it cannot do', async () => {
    const props = extra => ({ t, onRemove: async () => {}, onEdit: async () => {}, onSendNow: async () => {}, ...extra });
    const page = queue(await mount(NativeQueueView, props({ items: [{ requestId: 'q1', text: 'one' }, { requestId: 'q2', text: 'two' }] })));
    try {
      await clickOn(page.heading());
      await clickOn(buttonLabelled(page.rows()[0], '编辑排队消息'));
      // The message being edited is removed elsewhere.
      await page.rerender(NativeQueueView, props({ items: [{ requestId: 'q2', text: 'two' }] })); await settle();
      assert.ok(page.editor() === null, 'the editor closes with the message it was editing');
      assert.deepEqual(page.rows().map(row => text(one(row, '.rssh-native-queue-preview'))), ['two'], 'and the list shows what remains');
      assert.equal(page.heading(), null, 'one message needs no heading');
      assert.equal(page.list().hidden, false, 'and is shown at once');
      assert.equal(one(page.rows()[0], '.rssh-native-queue-lead') && all(page.rows()[0], '.rssh-native-queue-lead').length, 1, 'with the mark of the queue itself');
      // The turn has ended: a message cannot be sent into it now, and the control says so.
      await page.rerender(NativeQueueView, props({ items: [{ requestId: 'q2', text: 'two' }], canSendNow: false, sendNowReason: 'acp.queueSendNowNoTurn' })); await settle();
      const sendNow = buttonLabelled(page.rows()[0], t('acp.queueSendNowNoTurnShort'));
      assert.ok(sendNow, 'the control is there, named by the one sentence that says what becomes of the message and why');
      assert.equal(sendNow.disabled, true, 'and cannot be used');
      assert.equal(sendNow.title, t('acp.queueSendNowNoTurnShort'), 'its hover text is that sentence: there is no turn running to send into, so it goes with the next one');
      assert.doesNotMatch(sendNow.title, /自动发送|未被中断/, 'the full explanation\u2019s further clauses are not in the hover text');
      assert.equal(buttonLabelled(page.rows()[0], t('acp.queueSendNowUnsupported')), undefined, 'named by the actual reason, not as an unsupported adapter');
      assert.equal(buttonLabelled(page.rows()[0], '立即发送'), undefined, 'and is not offered as if it could be');
      // The last message is gone.
      await page.rerender(NativeQueueView, props({ items: [] })); await settle();
      assert.ok(page.dock() === null, 'with no message waiting, nothing is drawn');
      // Messages that come later are folded under their heading again.
      await page.rerender(NativeQueueView, props({ items: [{ requestId: 'q3', text: 'three' }, { requestId: 'q4', text: 'four' }] })); await settle();
      assert.equal(page.heading().getAttribute('aria-expanded'), 'false');
      assert.equal(page.list().hidden, true);
      // Without a way to rewrite or to send, no such control is drawn; removing is always there.
      await page.rerender(NativeQueueView, { items: [{ requestId: 'q3', text: 'three' }], t }); await settle();
      const row = one(page.dock(), '.rssh-native-queue-row');
      assert.equal(row.querySelectorAll('button').length, 1, 'only removing');
      assert.equal(buttonLabelled(row, '移除排队消息').disabled, false);
      assert.equal(buttonLabelled(row, '编辑排队消息'), undefined, 'no rewriting without a way to rewrite');
      assert.equal(buttonLabelled(row, '立即发送'), undefined, 'and no sending without a way to send');
      // While the conversation cannot take input, nothing in the list can be used.
      await page.rerender(NativeQueueView, props({ items: [{ requestId: 'q3', text: 'three' }], disabled: true })); await settle();
      const controls = all(page.dock(), '.rssh-native-queue-row button');
      assert.equal(controls.length, 3, 'rewriting, removing and sending now');
      assert.ok(controls.every(button => button.disabled), 'and each of them waits');
      // What the Agent reports twice is listed once; what has no identity of its own is not listed.
      await page.rerender(NativeQueueView, { items: [{ requestId: 'q3', text: 'three' }, { requestId: 'q3', text: 'three, again' }, { text: 'no identity' }, null], t }); await settle();
      assert.deepEqual(page.rows().map(row => text(one(row, '.rssh-native-queue-preview'))), ['three'], 'listed once, by its identity');
    } finally { await page.unmount(); }
  });

  test('sign-in, quota and remote session lists follow their live Agent streams while their panels are open', async () => {
    const features = { systemPrompt: true, systemPromptOverride: true, additionalDirectories: true, mcp: true, list: true, resume: true, delete: true, status: true, options: true, providers: true, authStatus: true, quota: true, sessionRead: true, subagents: true, listSubscribe: true };
    answer('acpSessionOptions', { ok: true, supported: true, features, configOptions: [], availableCommands: [] });
    answer('acpRemoteSessions', { ok: true, supported: true, features, sessions: [{ sessionId: 'r1', cwd: '/work/app', title: 'One', updatedAt: '2026-01-01T00:00:00.000Z' }], nextCursor: null });
    answer('acpAgentStatus', { ok: true, supported: true, features, auth: { state: 'authenticated', accounts: [{ label: 'Claude subscription', description: 'OAuth token', active: true }] },
      providers: { providers: [{ providerId: 'main', current: { apiType: 'anthropic', baseUrl: 'https://api.anthropic.com' } }] }, quota: { pools: [] }, errors: {} });
    const channels = [];
    answer('acpControlEvents', args => { const channel = ndjsonChannel(); channels.push({ args, channel }); return channel; });
    const page = setup(await mount(SessionSetup, { backend: { sessionId: 'dsh-live', workspace: { remotePath: '/work/app' } }, onSelected: () => {} }));
    try {
      await pick(page.agent(), 'claude');
      await clickOn(one(page.section(), '.rssh-session-setup-advanced')); await settle();
      await clickOn(buttonNamed(page.dialog(), '登录与配额')); await settle();
      assert.equal(channels.length, 1);
      assert.deepEqual(channels[0].args, { sessionId: 'dsh-live', agent: 'claude', topics: ['status'] });
      channels[0].channel.push({ type: 'auth', auth: { state: 'unauthenticated', accounts: [] } }); await settle();
      assert.ok(text(page.dialog()).includes('未认证'), 'a pushed sign-in change replaces the fetched state');
      channels[0].channel.push({ type: 'quota', quota: { pools: [{ poolId: 'p', label: 'Plan', state: 'available', meters: [{ meterId: 'm', label: '5-hour', usedPercent: 50 }] }] } }); await settle();
      assert.ok(text(page.dialog()).includes('50%'), 'a pushed quota snapshot replaces the fetched quota');
      channels[0].channel.push({ type: 'error', code: 'stream_error', error: 'offline' }); await settle();
      assert.ok(text(page.dialog()).includes('实时更新已断开'), 'a broken stream says the result is the last one, not current');
      const statusSignal = requests.find(request => request.method === 'acpControlEvents').signal;
      await clickOn(buttonNamed(page.dialog(), '登录与配额')); await settle();
      assert.equal(statusSignal.aborted, true, 'closing the panel releases its watch');
      await clickOn(buttonNamed(page.dialog(), '远端会话')); await settle();
      assert.equal(channels.length, 2);
      assert.deepEqual(channels[1].args, { sessionId: 'dsh-live', agent: 'claude', topics: ['sessions'] });
      assert.ok(text(page.dialog()).includes('One'));
      channels[1].channel.push({ type: 'sessions', supported: true, sessions: [{ sessionId: 'r2', title: 'Live', updatedAt: '2026-01-02T00:00:00.000Z' }], nextCursor: null }); await settle();
      assert.ok(text(page.dialog()).includes('Live'), 'the subscribed snapshot replaces the list');
      channels[1].channel.push({ type: 'sessions_changed', sessions: [{ sessionId: 'r2', title: 'Live 2', updatedAt: '2026-01-03T00:00:00.000Z' }], removed: [] }); await settle();
      assert.ok(text(page.dialog()).includes('Live 2'), 'a pushed row change is shown in place');
      channels[1].channel.push({ type: 'sessions', supported: false, reason: 'subscribe_unsupported' }); await settle();
      assert.ok(text(page.dialog()).includes('Live 2'), 'an unsupported subscription keeps the list it already has');
      channels[1].channel.push({ type: 'error', code: 'stream_error', error: 'offline' }); await settle();
      assert.ok(text(page.dialog()).includes('实时更新已断开'), 'a broken list stream says the shown list is the last one');
      const remoteSignal = requests.filter(request => request.method === 'acpControlEvents').at(-1).signal;
      await clickOn(buttonNamed(page.dialog(), '远端会话')); await settle();
      assert.equal(remoteSignal.aborted, true, 'closing the list releases its watch');
      await clickOn(buttonNamed(page.dialog(), '远端会话')); await settle();
      await clickOn(buttonNamed(page.dialog(), '登录与配额')); await settle();
      const reopenedSignals = requests.filter(request => request.method === 'acpControlEvents').slice(-2).map(request => request.signal);
      assert.equal(reopenedSignals.length, 2);
      assert.ok(reopenedSignals.every(signal => signal.aborted === false), 'reopening the entries watches again');
      await clickOn(buttonNamed(page.dialog(), '完成')); await settle();
      assert.ok(reopenedSignals.every(signal => signal.aborted === true), 'closing Advanced settings releases both watches');
    } finally { await page.unmount(); }
  });
}
