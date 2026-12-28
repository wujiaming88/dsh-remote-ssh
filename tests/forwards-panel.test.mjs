import { mountNativeWorkspaces } from './helpers/native-workspaces.mjs';
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('forwards-panel.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { mkdtemp, realpath, mkdir } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { createServer } from 'node:http';
import { spawnSync, spawn } from 'node:child_process';
import { createNativeSession } from './helpers/native-session.mjs';

// Two pieces of the app's interface, used as a person uses them: the port forwards panel and the dialog that
// adds a workspace. Each is rendered into a real DOM, its buttons clicked and its form filled, and every
// request is carried by the client's own `api()` to the plugin's own HTTP handler, which answers from the
// Host. What is not real here is what surrounds them in the app — the window and its styles, DSH's locale —
// and what runs elsewhere: the ssh process a forward starts is a stand-in that stays up until it is told to
// stop, as the real one was measured to (ssh -N on the devbox, stopped with SIGTERM: exit code 0), and the
// directories a listing shows are a stand-in's answers in the form the Host's script prints.
//
// Opt in with two variables. DSH_UI_DEPS names a directory whose node_modules hold react, react-dom and
// jsdom — this repository depends on neither, and the panel cannot be rendered without them:
//   mkdir -p /tmp/ui-deps && npm install --prefix /tmp/ui-deps --no-audit --no-fund --ignore-scripts react@18 react-dom@18 jsdom
// DSH_NODE_EXECUTABLE names the DSH's own Electron: the Host runs on its installed runtime.

const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
const uiDeps = process.env.DSH_UI_DEPS ? realpathSync(process.env.DSH_UI_DEPS) : '';
if (installed && uiDeps) registerHooks({
  // React and the DOM come from the directory named; DSH's own packages from the installation, as the other Host tests do.
  resolve(specifier, context, next) {
    if (specifier.endsWith('.css')) return next(specifier, context);
    if (/^(react|react-dom|scheduler)(\/|$)/.test(specifier)) return next(specifier, { ...context, parentURL: pathToFileURL(join(uiDeps, 'package.json')).href });
    return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
  },
  // A style sheet has nothing to give a test; the app loads them separately too.
  load(url, context, next) { return url.endsWith('.css') ? { format: 'module', source: 'export default "";', shortCircuit: true } : next(url, context); },
});
// The app's interface primitives, which the page asks for by name while it runs (src/client/ui-primitives.js): answered with the
// real package, after the hooks above so that it answers first (tests/helpers/ui-primitives.mjs). Nothing is loaded until a module asks.
if (installed && uiDeps) (await import('./helpers/ui-primitives.mjs')).installUiPrimitives();

if (!installed || !uiDeps) {
  test('the port forwards panel is used as a person uses it, rendered, through the real HTTP handler', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs DSH_NODE_EXECUTABLE (the DSH\'s Electron) and DSH_UI_DEPS (a directory with react, react-dom and jsdom); see the note at the top of this file' } : {}, () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 120000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  const requireDeps = createRequire(join(uiDeps, 'package.json'));
  const { JSDOM } = requireDeps('jsdom');
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/' });
  // What a React root and the copied native controls read from the page.
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'DOMParser']) {
    Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  }
  // A loader's clock asks the page for one frame when a loader is drawn (ongoing-loader-clock.js); jsdom paints none,
  // and no test here needs one painted, so the request is answered with a frame that never runs.
  globalThis.requestAnimationFrame ??= () => 1;
  globalThis.cancelAnimationFrame ??= () => {};
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  // The panel's menus open with the browser's own popover. The DOM here has none of it; a menu's items are in
  // the document whether or not it is shown, so the calls are made to do nothing.
  for (const name of ['showPopover', 'hidePopover', 'togglePopover']) dom.window.HTMLElement.prototype[name] = function () {};
  // Its dialogs open as modal dialogs of the browser, in the same way.
  for (const name of ['showModal', 'close']) dom.window.HTMLDialogElement.prototype[name] = function () {};
  // What a disclosure tells the page is an event of the page: in a browser the one global CustomEvent is the page's own.
  globalThis.CustomEvent = dom.window.CustomEvent;

  const [cordis, sessionModule, fsModule, configModule, hostModule] = await Promise.all([
    import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-session-store'), import('@deepseek-ai/dsh-fs-local'), import('../lib/config.js'), import('../lib/index.js')
  ]);
  const projectionModule = await import('@deepseek-ai/dsh-session-projection');
  const installedRequire = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
  const nativeListModule = await import(pathToFileURL(join(dirname(installedRequire.resolve('@deepseek-ai/dsh-api-session-controller/package.json')), 'lib/types/list.js')).href);
  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  // `act` comes from React itself (DSH 0.3.0 runs React 19, under which react-dom/test-utils is deprecated; React 18.3 exports it too).
  const { act } = await import('react');
  // The panel's style sheet is put into the page by the app, not by the panel; it is read from what the panel exports.
  const { ForwardsPanel, messages: forwardsMessages, css: forwardsCss } = await import('../src/client/forwards.js');
  const { messages: settingsMessages } = await import('../src/client/settings.js');
  const { RemoteWorkspaceFlow, messages: workspaceMessages } = await import('../src/client/workspaces.js');
  const { NativeUserMessage } = await import('../src/client/native-message-view.js');
  const { locale } = await import('../src/client/shared.js');
  const { HTTP_BASE } = await import('../lib/protocol.js');

  // The panel's words as the app shows them in Chinese: what the locale of DSH looks up, from the shipped tables.
  const { default: baseMessages } = await import('../src/client/zh.js');
  const { sideChatMessages } = await import('../src/client/side-chat.js');
  const { messages: flowMessages } = await import('../src/client/transcript.js');
  const { headerMessages } = await import('../src/client/conversation-header-model.js');
  const table = { ...baseMessages, ...settingsMessages.zh, ...forwardsMessages.zh, ...workspaceMessages.zh, ...sideChatMessages.zh, ...flowMessages.zh, ...headerMessages.zh };
  locale.t = (key, params = {}) => (table[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name]));

  // What the Host's turn recorder needs of a real Session store.
  async function nativeProjections(root) {
    await root.plugin((await import('@deepseek-ai/dsh-session-data-persisted')).PersistedSessionDataService); await root.plugin(projectionModule.SessionProjectionRegistry);
    // The app's session query, which registers the Session-list metadata projection the list and the Host read.
    await root.plugin((await import('@deepseek-ai/dsh-session-query')).SessionQueryEngine);
    const list = new nativeListModule.ApiSessionList({ sessionProjections: root.sessionProjections, sessionQuery: root.sessionQuery, agents: { get: () => undefined },
      attachments: { imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 1, maxMessageImageBytes: 1024, maxImagePixels: 1, maxImageDimension: 1, mediaTypes: ['image/png'] } }, logger: root.logger }, 5, 100);
    await list.initialize(); return list;
  }
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  // The panel asks the Host again every 3 s on its own. A state that follows an action is required sooner
  // than that — within 1.5 s — so that only the action's own refresh can satisfy the wait, and a failure the
  // panel shows ends the wait at once: an action that failed while its result arrived by polling is a failure.
  async function until(read, wanted, what, limitMs = 5000, failure) {
    const end = Date.now() + limitMs;
    for (;;) {
      if (failure) { const shown = failure(); if (shown) assert.fail(what + ': the panel showed a failure instead: ' + JSON.stringify(shown)); }
      const value = read();
      if (wanted(value)) return value;
      if (Date.now() > end) assert.fail(what + ' was not reached in time. The panel showed: ' + JSON.stringify(read(true)));
      await act(async () => { await sleep(25); });
    }
  }
  // For a reading that is itself a request — through the forward — every try is awaited before it is judged.
  async function settles(read, wanted, what, limitMs) {
    const end = Date.now() + limitMs;
    for (;;) {
      const value = await read();
      if (wanted(value)) return value;
      if (Date.now() > end) assert.fail(what + ' was not reached in time; the last answer was ' + JSON.stringify(value));
      await sleep(200);
    }
  }
  async function use(element, event) { await act(async () => { element.dispatchEvent(event); }); }
  const clickOn = element => use(element, new window.MouseEvent('click', { bubbles: true, cancelable: true }));
  // Removing sits behind the page's "more" mark, as it does in the rows beside this panel.
  async function removeForward(container) {
    await clickOn(container.querySelector('button[aria-label^="更多操作"]'));
    await until(() => container.querySelector('[data-menu-item-id="remove"]'), Boolean, "the row's other actions");
    // Removing a forward is destructive: its row says so, as a destructive row of the app's own menu does (MenuRow.tsx, danger).
    assert.equal(container.querySelector('[data-menu-item-id="remove"]').getAttribute('data-danger'), '', "the remove row is a destructive one");
    await clickOn(container.querySelector('[data-menu-item-id="remove"]'));
  }
  // A native select is used as a browser lets one be: a value is chosen, and the change is told.
  async function choose(select, value) {
    await act(async () => { select.value = value; select.dispatchEvent(new window.Event('change', { bubbles: true })); });
  }
  async function typeInto(input, value) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
  }

  // A Host as the app's is, with its API route captured and served over HTTP, as the app's web server serves it.
  // Who may call is answered by stand-ins that allow everything: whose call is allowed is DSH's own question,
  // answered for this plugin by another test.
  // With DSH_REAL_HOSTS naming a host, the forward is a real ssh process to it; without, a stand-in.
  const REAL = { devbox: '10.37.91.120', devbox2: '10.37.34.107', devbox_sg: '10.251.254.29' };
  const realHost = (process.env.DSH_REAL_HOSTS || '').split(',').map(name => name.trim()).find(name => REAL[name]);
  async function start({ real = false, sshRun, runtimeFactory } = {}) {
    const live = real && realHost; const directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-forwards-panel-')));
    const connection = live ? { id: 'p1', name: realHost, host: REAL[realHost], user: 'wujiaming.ai', port: 22, authMethod: 'kerberos', remoteRoot: '~' }
      : { id: 'p1', name: 'box', host: '10.0.0.5', user: 'me', port: 22, authMethod: 'kerberos', remoteRoot: '~' };
    const mirror = join(directory, 'workspaces', 'w1'); await mkdir(mirror, { recursive: true });
    const root = new cordis.Context(); await root.plugin(sessionModule.SessionStore);
    await nativeProjections(root);
    await root.plugin(fsModule.LocalFileSystem, { cwd: directory });
    const registry = await mountNativeWorkspaces(root, directory);
    const shell = await registry.create(mirror, 'remote');
    const raw = { schemaVersion: 3, profiles: [connection],
      workspacesV3: [{ id: 'w1', profileId: 'p1', title: 'remote', remotePath: '~/proj', mirrorPath: mirror, shellWorkspaceId: shell.id, worktree: { owned: false } }] };
    const config = configModule.Config(raw);
    root.provide('profileContext', { dir: directory });
    root.provide('attachments', { admitPromptContent: async parts => parts });
    root.provide('sessionController', { resolveAgent: async () => ({ agent: { session: null } }) });
    // A change of the configuration is kept, as the real editor keeps it: adding a workspace writes one.
    root.provide('configEditor', { edit: async (_entry, change) => { Object.assign(raw, change(raw)); const refs = configModule.Config(raw); for (const key of Object.keys(refs)) config[key] = refs[key]; } });
    root.provide('terminalController', { config: { shellCandidates: ['zsh'] } });
    root.provide('connection', { admit: () => ({ peer: { principal: { kind: 'panel-test' } } }) });
    // The Connection package provides this registry beside the service itself (dsh-client-connection: `connection:authentication`), and the plugin
    // declares it beside `connection`: its `admit` authenticates through it, on the context that called it.
    root.provide('connection:authentication', { register: () => () => {}, authenticate: () => undefined });
    root.provide('remoteAccess', { decide: () => ({ kind: 'allow' }) });
    const routes = []; root.provide('webServer', { register: route => { routes.push(route); return () => {}; } });
    // The plugin also offers a tool of its own to Sessions, and shows a page of settings; neither is what is looked at here.
    root.provide('tools', { register: () => () => {} });
    // Declared by the plugin, so required of a scope of its own; nothing here asks them anything.
    for (const service of ['sessionTitle', 'agents']) root.provide(service, { get: () => undefined });
    // The stand-in for ssh: it stays up until it is told to stop, and then ends as the real one did (code 0) —
    // or, when `failing` is set, says what ssh says of a port already taken and ends with 255, at once.
    const processes = []; let failing = false;
    // The plugin's own apply, in a scope of its own as when the app loads it — so that a change of the
    // configuration knows which entry makes it. It creates the Host and registers the routes the app serves.
    await root.plugin({ name: 'panel-entry', inject: hostModule.inject, async apply(ctx) {
      // The app's loader marks each plugin scope with its entry; a change of the configuration is written under that mark.
      ctx.fiber.entry = { id: 'panel-entry' };
      await hostModule.apply(ctx, config, {
      // The Session runtime is a stand-in, unless the test brings the real one with a stood-in Agent.
      runtimeFactory: runtimeFactory || (() => ({ list: () => [], get: () => null, store: { get: () => null, list: () => [] }, shutdownSession: async () => {}, detachTransports: async () => {}, shutdown: async () => {} })),
      // What the connections answer: nothing, unless the test gives its own answers.
      sshFactory: () => ({ run: sshRun || (async () => ({ ok: true, exitCode: 0, stdout: '', stderr: '' })), shutdown() {} }),
      sleepInhibitorFactory: () => ({ update() {}, dispose() {}, get active() { return false; } }),
      kerberosManagerFactory: () => ({ state: () => ({ enabled: false, managed: false, supported: true, phase: 'disabled' }), update: async () => {}, beforeSsh: async () => ({ enabled: false }), dispose() {} }),
      // To a real host the process is the real one; nothing stands in for it.
      ...(live ? {} : { forwardSpawn: (file, args) => {
        const child = new EventEmitter(); child.stderr = new PassThrough(); const record = { file, args, child, told: [] }; processes.push(record);
        child.kill = signal => { record.told.push(signal); setImmediate(() => child.emit('exit', 0, null)); return true; };
        if (failing) setImmediate(() => { child.stderr.write('bind: Address already in use\n'); child.emit('exit', 255, null); });
        return child;
      } }),
    }); } });
    const route = routes.find(route => route.path === HTTP_BASE + '/api'); assert.ok(route, 'the API route is registered');
    // Every request the panel sends is kept as it was sent, for a test to read what the panel asked for.
    const calls = [];
    const server = createServer((request, response) => {
      void (async () => {
        const chunks = []; for await (const chunk of request) chunks.push(chunk);
        const body = Buffer.concat(chunks).toString('utf8'); calls.push({ url: request.url, body });
        const replay = Object.assign(Readable.from([Buffer.from(body)]), { method: request.method, url: request.url, headers: request.headers });
        await route.handler(replay, response);
      })().catch(error => { response.writeHead(500); response.end(String(error)); });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return { directory, mirror, shell, root, processes, calls, route, server, port: server.address().port, name: connection.name, fail() { failing = true; }, async close() { await root.fiber.dispose(); } };
  }

  // A page holding the panel, with the client's requests carried to the Host's own route.
  // What the page holds, with every style sheet of the plugin, for a browser that lays pages out — this DOM does not.
  async function snapshot(file) {
    const { writeFileSync, readFileSync, readdirSync } = await import('node:fs');
    const dir = new URL('../src/client/', import.meta.url);
    const sheets = readdirSync(dir).filter(name => name.endsWith('.css')).map(name => readFileSync(new URL(name, dir), 'utf8'));
    for (const name of readdirSync(dir).filter(name => name.endsWith('.js'))) {
      const found = readFileSync(new URL(name, dir), 'utf8').match(/export const css = `([^`]*)`/); if (found) sheets.push(found[1]);
    }
    // The app's theme is not here: its colours are given stand-ins close to the owner's screenshots, for seeing the layout by.
    const colours = { 'label-primary': '#1f2329', 'label-secondary': '#646a73', 'label-tertiary': '#8f959e', 'label-on-color': '#ffffff', 'bg-layer-1': '#f7f8fa', 'bg-layer-2': '#ffffff',
      'border-l1': '#dee0e3', 'border-l2': '#e5e6eb', 'fill-l2': '#f2f3f5', 'state-error-primary': '#f54a45', 'state-error-label': '#f54a45', 'state-warn-label': '#c47b00', 'fill-primary': '#1f2329', 'fill-secondary': '#f2f3f5' };
    const tokens = ':root{' + Object.entries(colours).map(([name, value]) => '--dsw-alias-' + name + ':' + value).join(';') + ';--dsw-radius-panel:12px;--dsw-specific-bubble:#eef1fb}';
    for (const dialog of document.querySelectorAll('dialog')) dialog.setAttribute('open', '');
    writeFileSync(file, '<!doctype html><html lang="zh"><head><meta charset="utf-8"><style>' + tokens + sheets.join('\n') + '</style></head><body style="margin:24px;background:#f2f3f5">' +
      document.body.innerHTML + '</body></html>');
  }
  async function openPanel(f) {
    const nativeFetch = globalThis.fetch;
    globalThis.fetch = (url, init) => nativeFetch(new URL(String(url), 'http://127.0.0.1:' + f.port).href, init);
    const container = document.getElementById('root'); const root = createRoot(container);
    await act(async () => { root.render(React.createElement(ForwardsPanel, { profiles: [{ id: 'p1', name: f.name }] })); });
    const text = () => container.textContent;
    const alert = () => container.querySelector('[role="alert"]')?.textContent || '';
    const buttonNamed = label => [...container.querySelectorAll('button')].find(button => button.textContent.trim() === label);
    const field = label => container.querySelector('input[aria-label="' + label + '"]');
    const submit = () => use(container.querySelector('form'), new window.Event('submit', { bubbles: true, cancelable: true }));
    return { container, root, text, alert, buttonNamed, field, submit,
      async close() { await act(async () => { root.unmount(); }); globalThis.fetch = nativeFetch; } };
  }
  async function addForward(page, listenPort, targetPort) {
    await clickOn(page.buttonNamed('添加'));
    await until(() => page.container.querySelector('dialog.rssh-forwards-dialog'), Boolean, 'the dialog', 1500, page.alert);
    await until(() => page.field('本机监听端口'), Boolean, 'the form', 1500, page.alert);
    await typeInto(page.field('本机监听端口'), String(listenPort));
    await typeInto(page.field('目标（远端可达的服务）'), '127.0.0.1:' + targetPort);
    await page.submit();
    await until(page.text, value => value.includes('已停止'), 'the saved forward', 1500, page.alert);
  }

  test('a forward is added, started, shown running, stopped, shown as it ended, and removed — each step through the panel, the real api() and the real route', async () => {
    const f = await start();
    const nativeFetch = globalThis.fetch;
    // The page's own origin, which the app's web server gives to the client's relative URLs.
    globalThis.fetch = (url, init) => nativeFetch(new URL(String(url), 'http://127.0.0.1:' + f.port).href, init);
    const container = document.getElementById('root'); const root = createRoot(container);
    const text = () => container.textContent;
    const buttonNamed = label => [...container.querySelectorAll('button')].find(button => button.textContent.trim() === label);
    const field = label => container.querySelector('input[aria-label="' + label + '"]');
    try {
      await act(async () => { root.render(React.createElement(ForwardsPanel, { profiles: [{ id: 'p1', name: 'box' }] })); });
      const alert = () => container.querySelector('[role="alert"]')?.textContent || '';
      await until(text, value => value.includes('还没有端口转发'), 'the empty list', 5000, alert);
      assert.equal(alert(), ''); assert.doesNotMatch(text(), /undefined|null/, 'nothing is drawn that the Host has not said');

      // Add: the form opens from the toolbar's button, and is sent by its own.
      await clickOn(buttonNamed('添加'));
      await until(() => field('本机监听端口'), Boolean, 'the form');
      // Adding is a dialog, as adding a workspace is: every field is named on a line of its own, in the app's own controls.
      await until(() => container.querySelector('dialog.rssh-forwards-dialog'), Boolean, 'the dialog', 1500, alert);
      const dialog = container.querySelector('dialog.rssh-forwards-dialog');
      assert.equal(container.querySelectorAll('dialog').length, 1, 'one dialog');
      assert.equal(dialog.querySelectorAll('select').length, 2, 'the connection and the direction are native selects');
      assert.equal(dialog.querySelectorAll('input').length, 2, 'the port to listen on and the target are native inputs');
      assert.deepEqual([...dialog.querySelectorAll('label.rssh-forwards-field > span:first-child')].map(span => span.textContent), ['连接', '方向', '本机监听端口', '目标（远端可达的服务）']);
      assert.equal(container.querySelector('form.rssh-forwards-form'), null, 'no form stands in the page itself');
      assert.equal(field('目标（远端可达的服务）').value, '', 'the target starts empty, with what it must look like as its hint');
      assert.equal(buttonNamed('添加'), undefined, 'the one action of the group gives way while the dialog is open');
      assert.equal(dialog.querySelector('.rssh-forwards-confirm'), null, 'nothing of a confirmation is asked for a local forward');
      if (process.env.DSH_PANEL_SNAPSHOT) await snapshot(process.env.DSH_PANEL_SNAPSHOT.replace(/\.html$/, '-local.html'));
      await typeInto(field('本机监听端口'), '30123');
      await typeInto(field('目标（远端可达的服务）'), '127.0.0.1:80');
      await act(async () => { container.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
      await until(text, value => value.includes('已停止'), 'the saved forward', 1500, alert);
      assert.ok(text().includes('本机 → 远端'), text()); assert.ok(text().includes('127.0.0.1:30123 → 127.0.0.1:80'), text()); assert.ok(text().includes('box'), text());
      assert.equal(f.processes.length, 0, 'a saved forward is not started by itself');
      assert.equal(container.querySelector('form'), null, 'the form closes once the forward is saved, so that it is not saved twice');
      assert.equal(buttonNamed('添加').disabled, false, 'another can be added');
      const deep = await (await fetch('http://127.0.0.1:' + f.port + HTTP_BASE + '/api/listForwards', { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' }, body: '{}' })).json();
      assert.deepEqual(deep.forwards.map(forward => [forward.direction, forward.listenPort, forward.targetHost, forward.targetPort, forward.state]), [['local', 30123, '127.0.0.1', 80, 'stopped']]);

      // Start.
      await clickOn(buttonNamed('启动'));
      await until(text, value => value.includes('运行中'), 'the running state', 1500, alert);
      if (process.env.DSH_PANEL_SNAPSHOT) await snapshot(process.env.DSH_PANEL_SNAPSHOT.replace(/\.html$/, '-panel.html'));
      assert.equal(f.processes.length, 1); assert.equal(f.processes[0].file, 'ssh');
      assert.ok(f.processes[0].args.includes('127.0.0.1:30123:127.0.0.1:80'), f.processes[0].args.join(' '));
      assert.ok(f.processes[0].args.includes('-N'), 'a forward is ssh -N');
      await until(() => buttonNamed('停止'), Boolean, 'the stop button', 1500, alert); assert.equal(container.querySelectorAll('button[aria-label^="更多操作"]').length, 0, 'a running forward is not removed');

      // Stop: what is shown is what became of the process.
      await clickOn(buttonNamed('停止'));
      await until(text, value => value.includes('已退出（代码 0）'), 'the ended state', 1500, alert);
      assert.deepEqual(f.processes[0].told, ['SIGTERM'], 'the process was told to stop, and ended as the real one did');
      assert.equal(buttonNamed('启动')?.textContent.trim(), '启动', 'a forward that has ended can be started again');

      // Remove.
      await removeForward(container);
      await until(text, value => value.includes('还没有端口转发'), 'the empty list again', 1500, alert);
      assert.match(text(), /还没有端口转发/); assert.doesNotMatch(text(), /30123/);
    } finally {
      await act(async () => { root.unmount(); }); globalThis.fetch = nativeFetch;
      await new Promise(resolve => f.server.close(resolve)); await f.close();
    }
  });

  test('a forward that cannot be set up says what ssh said, in the panel; a port that is not a port is refused before anything is asked', async () => {
    const f = await start(); f.fail();
    const nativeFetch = globalThis.fetch;
    globalThis.fetch = (url, init) => nativeFetch(new URL(String(url), 'http://127.0.0.1:' + f.port).href, init);
    const container = document.getElementById('root'); const root = createRoot(container);
    const text = () => container.textContent;
    const buttonNamed = label => [...container.querySelectorAll('button')].find(button => button.textContent.trim() === label);
    const field = label => container.querySelector('input[aria-label="' + label + '"]');
    try {
      await act(async () => { root.render(React.createElement(ForwardsPanel, { profiles: [{ id: 'p1', name: 'box' }] })); });
      await until(text, value => value.includes('还没有端口转发'), 'the empty list', 5000);
      await clickOn(buttonNamed('添加'));
      await until(() => field('本机监听端口'), Boolean, 'the form');
      // A target that is not written as an address is the panel's own refusal, and says what it must look like; nothing is asked of the Host.
      await typeInto(field('本机监听端口'), '30124'); await typeInto(field('目标（远端可达的服务）'), 'localhost');
      await act(async () => { container.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
      await until(text, value => value.includes('目标要写成「主机:端口」'), 'what a target must look like', 1500);
      assert.equal(f.calls.filter(call => call.url.endsWith('/setForward')).length, 0, 'nothing was asked for a target without a port');
      // A port out of range is the panel's own refusal too.
      await typeInto(field('本机监听端口'), '70000'); await typeInto(field('目标（远端可达的服务）'), '127.0.0.1:80');
      await act(async () => { container.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
      await until(text, value => value.includes('请填写 1 到 65535 之间的端口'), 'the refusal');
      assert.equal(f.processes.length, 0);
      // A port ssh cannot bind: saved, started, and reported by what ssh said.
      await typeInto(field('本机监听端口'), '30124');
      await act(async () => { container.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
      const alert = () => { const shown = container.querySelector('[role="alert"]')?.textContent || ''; return shown === '请填写 1 到 65535 之间的端口' ? '' : shown; };
      await until(text, value => value.includes('已停止'), 'the saved forward', 1500, alert);
      await clickOn(buttonNamed('启动'));
      // Starting succeeded — the process did; what it then did is the forward's state, not a failed action.
      await until(text, value => value.includes('已退出（代码 255）'), 'the failed start', 1500, alert);
      assert.ok(text().includes('bind: Address already in use'), text());
    } finally {
      await act(async () => { root.unmount(); }); globalThis.fetch = nativeFetch;
      await new Promise(resolve => f.server.close(resolve)); await f.close();
    }
  });

  test('to a real host, a forward added and started from the panel carries a request to a service of that host, and carries nothing once stopped from the panel', { skip: !realHost && 'name the host with DSH_REAL_HOSTS (devbox, devbox2 or devbox_sg) to run it' }, async () => {
    const f = await start({ real: true });
    const servicePort = 24000 + Math.floor(Math.random() * 8000);
    const remoteDirectory = '/tmp/dsh-panel-' + process.pid.toString(36) + '-' + Date.now().toString(36);
    const marker = 'through the panel ' + remoteDirectory;
    const quoted = value => "'" + value.replace(/'/g, "'\\''") + "'";
    // A command on the host, over the same connection the forward uses.
    const onHost = async command => new Promise((resolve, reject) => {
      const child = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', REAL[realHost] ? realHost : '', command], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '', err = ''; child.stdout.on('data', chunk => out += chunk); child.stderr.on('data', chunk => err += chunk);
      child.once('exit', code => code === 0 ? resolve(out) : reject(new Error('ssh ' + realHost + ' ended ' + code + ': ' + err.trim().slice(0, 200))));
    });
    // A port of this machine that is free now: asked of the system, then given up for the forward to take.
    const probe = createServer(); await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve)); const listenPort = probe.address().port; await new Promise(resolve => probe.close(resolve));
    const through = () => fetch('http://127.0.0.1:' + listenPort + '/match.txt').then(response => response.text(), () => null);
    const page = await openPanel(f);
    try {
      // A service of the host, in a directory of this test's own, listening on the host's loopback only.
      const setup = 'mkdir -- ' + quoted(remoteDirectory) + ' && printf %s ' + quoted(marker) + ' > ' + quoted(remoteDirectory + '/match.txt') + ' && cd -- ' + quoted(remoteDirectory)
        // The service's process number is written beside it: it is how the service is told to stop when the test ends.
        + ' && (nohup python3 -m http.server ' + servicePort + ' --bind 127.0.0.1 >/dev/null 2>&1 & echo $! > server.pid) && sleep 1 && python3 -c ' + quoted("import urllib.request;print(urllib.request.urlopen('http://127.0.0.1:" + servicePort + "/match.txt').read().decode())");
      assert.equal((await onHost(setup)).trim(), marker, 'the service answers on the host');
      assert.equal(await through(), null, 'nothing is listening on this machine before the forward');

      await addForward(page, listenPort, servicePort);
      assert.equal(await through(), null, 'a saved forward that is not started carries nothing');
      await clickOn(page.buttonNamed('启动'));
      await until(page.text, value => value.includes('运行中'), 'the running state', 1500, page.alert);
      assert.ok(page.text().includes(realHost), page.text());
      // What comes through is the host's own file, by way of the process the panel started.
      const fetched = await settles(through, value => value !== null, 'the file through the forward', 20000);
      assert.equal(fetched, marker); assert.equal(page.alert(), '');

      await clickOn(page.buttonNamed('停止'));
      await until(page.text, value => value.includes('已退出（代码 0）'), 'the ended state', 1500, page.alert);
      assert.equal(await settles(through, value => value === null, 'the closed port', 5000), null);
      assert.equal(page.alert(), '');
      await removeForward(page.container);
      await until(page.text, value => value.includes('还没有端口转发'), 'the empty list again', 1500, page.alert);
    } finally {
      await page.close(); await new Promise(resolve => f.server.close(resolve)); await f.close();
      // What this test made on the host is removed: the service it started there, by the process number it wrote down — a search by command line
      // would also find the shell that searches, and end it first (seen once on the devbox: the directory gone, the service still up) — and its directory.
      const pidFile = quoted(remoteDirectory + '/server.pid');
      const stopped = await onHost('pid=$(cat ' + pidFile + ' 2>/dev/null) && kill $pid 2>/dev/null; for i in 1 2 3 4 5 6 7 8 9 10; do kill -0 $pid 2>/dev/null || break; sleep 0.2; done; kill -0 $pid 2>/dev/null && echo still-running || echo stopped').catch(error => 'could not be told to stop: ' + error.message);
      assert.equal(stopped.trim(), 'stopped', 'the service of the test is stopped on the host');
      await onHost('rm -rf -- ' + quoted(remoteDirectory)).catch(error => process.stderr.write('could not remove ' + remoteDirectory + ': ' + error.message + '\n'));
    }
  });

  test('a reverse forward is saved only after its confirmation: the direction is chosen in the dialog\'s own select, the dialog\'s button stays unusable until the box is ticked, and the Host is asked with the confirmation', async () => {
    const f = await start(); const page = await openPanel(f);
    try {
      await until(page.text, value => value.includes('还没有端口转发'), 'the empty list', 5000, page.alert);
      await clickOn(page.buttonNamed('添加'));
      await until(() => page.field('本机监听端口'), Boolean, 'the form');
      // The direction is chosen in the form's own select.
      const direction = () => page.container.querySelector('select[aria-label="方向"]');
      assert.equal(direction().value, 'local');
      await choose(direction(), 'reverse');
      // The dialog's words follow the direction: the port to listen on by where it listens, the target by where it is.
      await until(() => page.field('远端监听端口'), Boolean, 'the form of a reverse forward', 1500, page.alert);
      assert.ok(page.field('目标（本机的服务）'), page.text());
      // A reverse forward opens a port on the remote host: the same dialog says so, and cannot save it until the box is ticked.
      await until(() => page.container.querySelector('.rssh-forwards-confirm'), Boolean, 'the confirmation, in the dialog', 1500, page.alert);
      assert.equal(page.container.querySelectorAll('dialog').length, 1, 'no second dialog is opened to ask');
      // The box of the confirmation is not a field: no rule of the dialog's may give it a field's width.
      assert.doesNotMatch(forwardsCss, /\.rssh-forwards-dialog input|\.rssh-forwards-dialog-form input|\.rssh-forwards-confirm input/, 'a rule that would stretch the box of the confirmation');
      assert.equal(page.container.querySelector('.rssh-forwards-confirm').closest('.rssh-forwards-field'), null, 'the confirmation is not inside a field');
      // With DSH_PANEL_SNAPSHOT naming a file, what was rendered is written out with the plugin's style sheets, to be drawn by a real browser.
      if (process.env.DSH_PANEL_SNAPSHOT) await snapshot(process.env.DSH_PANEL_SNAPSHOT);
      await typeInto(page.field('远端监听端口'), '30125'); await typeInto(page.field('目标（本机的服务）'), '127.0.0.1:8080');
      const save = () => page.buttonNamed('保存');
      assert.equal(save().disabled, true, 'saving waits for the confirmation');
      await clickOn(save());
      assert.equal(f.calls.filter(call => call.url.endsWith('/setForward')).length, 0, 'nothing is asked before the confirmation');
      assert.ok(page.container.querySelector('dialog.rssh-forwards-dialog'), 'the dialog stays');
      await clickOn(page.container.querySelector('input[type="checkbox"]'));
      await until(save, button => button.disabled === false, 'the confirmation given');
      await clickOn(save());
      await clickOn(save());
      // The row of the saved forward is what is waited for; the form's own selector shows the direction's words too.
      await until(page.text, value => value.includes('127.0.0.1:30125 → 127.0.0.1:8080') && value.includes('已停止'), 'the saved reverse forward', 1500, page.alert);
      assert.ok(page.text().includes('已停止'), page.text()); assert.equal(page.container.querySelector('dialog'), null, 'the dialog closes once saved');
      // What was asked of the Host is the confirmation itself, not the panel's word for it.
      const asked = f.calls.filter(call => call.url.endsWith('/setForward')).map(call => JSON.parse(call.body));
      assert.deepEqual(asked, [{ profileId: 'p1', direction: 'reverse', listenPort: 30125, targetHost: '127.0.0.1', targetPort: 8080, confirm: true }]);
      assert.equal(f.calls.some(call => call.url.endsWith('/startForward')), false, 'saving starts nothing');
    } finally { await page.close(); await new Promise(resolve => f.server.close(resolve)); await f.close(); }
  });

  test('the dialog that adds a workspace opens on the connection\'s directory, lists its folders, and a folder, a step of the path or a typed path becomes the directory of the workspace', async () => {
    // Directories the stand-in connection answers with, keyed by what was asked; the first is the connection's own.
    const tree = {
      '~': { path: '/home/me', names: ['lifecycle-templates', 'nfr', 'services', 'src'] },
      '/home': { path: '/home', names: ['me'] }, '/home/me': { path: '/home/me', names: ['lifecycle-templates', 'nfr', 'services', 'src'] },
      '/home/me/services': { path: '/home/me/services', names: ['api', 'web'] },
      '/home/me/services/api': { path: '/home/me/services/api', names: [] },
    };
    const quote = value => "'" + value.replace(/'/g, "'\\''") + "'";
    const listed = [];
    const f = await start({ sshRun: async (_target, command) => {
      const asked = Object.keys(tree).find(path => command.includes("'list' " + quote(path) + " "));
      if (!asked) return { ok: true, exitCode: 0, stdout: '', stderr: '' };
      listed.push(asked); const { path, names } = tree[asked];
      return { ok: true, exitCode: 0, stderr: '', stdout: JSON.stringify({ ok: true, path, truncated: false, entries: names.map(name => ({ name, path: path + '/' + name, type: 'directory', size: 4096 })) }) };
    } });
    const nativeFetch = globalThis.fetch;
    globalThis.fetch = (url, init) => nativeFetch(new URL(String(url), 'http://127.0.0.1:' + f.port).href, init);
    const page = document.createElement('div'); document.body.appendChild(page); const root = createRoot(page);
    const picked = [];
    try {
      await act(async () => { root.render(React.createElement(RemoteWorkspaceFlow, { open: true, busy: false, onCancel: () => {}, onError: () => {}, onBackendChanged: () => {}, onPicked: path => picked.push(path) })); });
      const dialog = () => page.querySelector('dialog.rssh-flow-dialog');
      const text = () => dialog()?.textContent || '';
      const pathField = () => dialog().querySelector('input[aria-label="远端目录"]');
      const tile = label => [...dialog().querySelectorAll('.rssh-flow-folder')].find(button => button.textContent.trim() === label);
      const crumbs = () => [...dialog().querySelectorAll('.rssh-flow-crumb')].map(button => button.textContent.trim());
      const alert = () => dialog()?.querySelector('[role="alert"]')?.textContent || '';
      await until(dialog, Boolean, 'the dialog');
      assert.ok(dialog().classList.contains('rssh-flow-dialog'), 'the dialog carries the width set for it alone');
      assert.ok(page.textContent.includes('.rssh-flow-dialog{width:min(720px'), 'and that width is 720px at most');

      // It opens on the connection's own directory: nothing has to be asked for before the folders can be seen.
      await until(text, value => value.includes('services') && value.includes('src'), "the connection's directory", 5000, alert);
      assert.deepEqual(listed, ['~']);
      assert.equal(pathField().value, '/home/me', 'the path is the one the Host resolved');
      assert.deepEqual(crumbs(), ['/', 'home', 'me'], 'every directory above is a step');
      assert.ok(tile('上一级'), 'the directory above is one step away, as a folder is');
      assert.deepEqual([...dialog().querySelectorAll('.rssh-flow-folder-name')].map(span => span.textContent), ['lifecycle-templates', 'nfr', 'services', 'src'], 'folders are shown by name');

      // A folder is entered, and is the directory of the workspace from then on.
      await clickOn(tile('services'));
      await until(() => pathField()?.value, value => value === '/home/me/services', 'the folder entered', 1500, alert);
      await until(text, value => value.includes('api') && value.includes('web'), 'the folders inside it', 1500, alert);
      assert.deepEqual(crumbs(), ['/', 'home', 'me', 'services']);
      assert.equal(listed.at(-1), '/home/me/services');

      // A step of the path takes one back in one click, to any directory above.
      await clickOn([...dialog().querySelectorAll('.rssh-flow-crumb')].find(button => button.textContent.trim() === 'home'));
      await until(() => pathField()?.value, value => value === '/home', 'the step taken', 1500, alert);
      assert.deepEqual(crumbs(), ['/', 'home']);
      await clickOn(tile('me'));
      await until(() => pathField()?.value, value => value === '/home/me', 'a folder entered again', 1500, alert);

      // A path typed by hand leaves the listing of another directory; Enter lists it, and creates nothing.
      await typeInto(pathField(), '/home/me/services/api');
      assert.equal(dialog().querySelector('.rssh-flow-browser'), null, 'the listing of another directory is gone');
      await act(async () => { pathField().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
      await until(text, value => value.includes('此目录没有子目录'), 'the typed path listed', 1500, alert);
      assert.equal(listed.at(-1), '/home/me/services/api');
      assert.equal(f.calls.filter(call => call.url.endsWith('/createRemoteWorkspace')).length, 0, 'listing creates nothing');

      // What is created is the workspace of the directory that stands in the field.
      const create = [...dialog().querySelectorAll('button')].find(button => button.textContent.trim() === '创建远端工作区');
      await clickOn(create);
      await until(() => picked.length, value => value === 1, 'the workspace created', 5000, alert);
      assert.deepEqual(JSON.parse(f.calls.find(call => call.url.endsWith('/createRemoteWorkspace')).body), { profileId: 'p1', remotePath: '/home/me/services/api' });
      assert.ok(typeof picked[0] === 'string' && picked[0], 'the local path of the new workspace is what the dialog gives back');
    } finally {
      await act(async () => { root.unmount(); }); page.remove(); globalThis.fetch = nativeFetch;
      await new Promise(resolve => f.server.close(resolve)); await f.close();
    }
  });

  test('a message that quotes shows what it quotes as a card above what its user wrote, and the marks of the text are not shown', async () => {
    const page = document.createElement('div'); document.body.appendChild(page); const root = createRoot(page);
    const render = async props => { await act(async () => { root.render(React.createElement(NativeUserMessage, { label: '你', ...props })); }); };
    const cards = () => [...page.querySelectorAll('blockquote.rssh-native-user-quote')];
    const bubble = () => page.querySelector('.rssh-native-user-bubble');
    try {
      // The owner's message, as the Agent reads it.
      await render({ text: '> 建议：把阶段识别、雷达图格式化等确定性逻辑移到模型外；压缩 instruction（约 13KB）；开启流式输出；评估更快的模型。目标先降到 30s 内。\n\n这是什么意思' });
      assert.deepEqual(cards().map(card => card.querySelector('.rssh-native-user-quoteText').textContent),
        ['建议：把阶段识别、雷达图格式化等确定性逻辑移到模型外；压缩 instruction（约 13KB）；开启流式输出；评估更快的模型。目标先降到 30s 内。']);
      assert.equal(bubble().textContent, '这是什么意思', 'the bubble holds what the user wrote, and nothing else');
      assert.ok(cards()[0].compareDocumentPosition(bubble()) & window.Node.DOCUMENT_POSITION_FOLLOWING, 'the card stands above the bubble');
      assert.equal(page.textContent.includes('>'), false, 'the mark of the text is not shown');
      assert.ok(cards()[0].title.includes('建议'), 'the whole quote is at hand for the asking');
      if (process.env.DSH_PANEL_SNAPSHOT) await snapshot(process.env.DSH_PANEL_SNAPSHOT.replace(/\.html$/, '-quote.html'));
      // A message that quotes nothing is as it was.
      await render({ text: 'a > b\n\nand c' });
      assert.equal(cards().length, 0); assert.equal(bubble().textContent, 'a > b\n\nand c');
      // What the user wrote between two quotes stays in the bubble, and nothing of the quotes does.
      await render({ text: '> 一\n\n中间的话\n\n> 二' });
      assert.deepEqual(cards().map(card => card.textContent), ['“一', '“二']); assert.equal(bubble().textContent, '中间的话');
      // A message that is only a quote has no bubble.
      await render({ text: '> 只有一段引用' });
      assert.equal(cards().length, 1); assert.equal(bubble(), null);
    } finally { await act(async () => { root.unmount(); }); page.remove(); }
  });

  // A textarea is written to as a browser lets one be: its value is set, and the input is told.
  async function type(textarea, value) {
    await act(async () => { Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set.call(textarea, value); textarea.dispatchEvent(new window.Event('input', { bubbles: true })); });
  }
  test("the side chat of a conversation is used from its panel: a typed question starts it and is answered, text offered by the selection toolbar is quoted with the next one, and it lasts until its tab is closed", async () => {
    const { AcpStore, createAcpRuntime } = await import('../lib/acp.js');
    const { SideChatSidebar } = await import('../src/client/side-chat.js');
    const { createSideChatBridge } = await import('../src/client/side-chat-model.js');
    const { SIDE_CHAT_RULES } = await import('../lib/side-chats.js');
    // The Session runtime is the real one. Every connection to an Agent is a new stand-in that answers
    // every question with the same sentence, and says when it was asked to fork, to resume or to go away.
    const agent = [];
    const connectImpl = opts => {
      const n = agent.filter(call => call[0] === 'open').length; agent.push(['open', n]);
      const controller = { async prompt(blocks) { agent.push(['prompt', n, blocks]);
          // A turn that thinks before it answers, as the Agents do.
          // A thought is reported as a block of text, as the adapters report it.
          opts.onUpdate?.({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '先想一想：端口转发是什么。' } }, {});
          opts.onUpdate?.({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '它把远端的一个端口转到本地。' } }, {});
          return { stopReason: 'end_turn' }; },
        async setMode(modeId) { agent.push(['setMode', n, modeId]); return {}; },
        // A model set is confirmed the way an adapter confirms one: with the option as it now stands.
        async setConfig(id, value) { agent.push(['setConfig', n, id, value]); return { configOptions: [{ id, category: 'model', type: 'select', currentValue: value, options: [{ value: 'glm-5-4-261123' }, { value: 'kimi-k3-1-pro' }] }] }; }, async cancel() { return true; }, async close() { agent.push(['close', n]); }, async dispose() { agent.push(['dispose', n]); } };
      controller.ready = Promise.resolve().then(() => {
        // What an adapter reports of a conversation: its permission modes, and the model it runs with. A fork would start in the
        // adapter's own first mode; the side conversation is given the permission mode of the main conversation instead.
        const response = sessionId => ({ sessionId, modes: { currentModeId: 'default', availableModes: ['default', 'plan', 'bypassPermissions'].map(id => ({ id, name: id })) },
          configOptions: [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'glm-5-4-261123', options: [{ value: 'glm-5-4-261123', name: 'glm-5-4-261123' }, { value: 'kimi-k3-1-pro', name: 'kimi-k3-1-pro' }] }] });
        const initialize = { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { fork: {}, resume: {} } } };
        if (opts.forkSessionId) { agent.push(['fork', n, opts.forkSessionId]); const result = response('remote-side'); opts.onForkSubmitted?.(); opts.onForkResponse?.(result); return { sessionId: result.sessionId, sessionResponse: result, initialize, protocolCwd: '~/proj' }; }
        if (opts.resumeSessionId) { agent.push(['resume', n, opts.resumeSessionId]); return { sessionId: opts.resumeSessionId, sessionResponse: response(opts.resumeSessionId), initialize, protocolCwd: '~/proj' }; }
        const result = response('remote-main'); return { sessionId: result.sessionId, sessionResponse: result, initialize, protocolCwd: '~/proj' };
      });
      return controller;
    };
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-side-chat-panel-')));
    const runtime = createAcpRuntime({ store: new AcpStore({ storePath: join(directory, 'sessions.json') }), connectImpl, startTimeoutMs: 1000,
      getProfile: async () => ({ id: 'p1', name: 'box', host: '10.0.0.5', user: 'me', port: 22, authMethod: 'kerberos', remoteRoot: '~' }) });
    // Nothing leaves this machine: the main conversation's start-up check is answered, not asked.
    runtime.probeRemote = async () => ({ cwd: '~/proj', ok: true }); runtime.prepareRemote = async () => ({ ok: true });
    const f = await start({ runtimeFactory: () => runtime });
    // The page's own requests are carried to the Host's route, as they are in the app.
    const nativeFetch = globalThis.fetch;
    globalThis.fetch = (url, init) => nativeFetch(new URL(String(url), 'http://127.0.0.1:' + f.port).href, init);
    const container = document.getElementById('root'); const opened = []; const root = createRoot(container); opened.push(root); const bridge = createSideChatBridge();
    // What the app hands a surface for drawing a thought's body: it is passed to the page here, as the app passes it.
    const factory = (name, props) => React.createElement('div', { 'data-factory': name }, props.text);
    const render = () => act(async () => { root.render(React.createElement(SideChatSidebar, { sessionId: native.id, bridge, openRemoteFile() {}, renderFactorySlot: factory, useChatPreferences: select => select({ value: { transcriptView: 'verbose' } }) })); });
    const native = await createNativeSession(f.root, 'side-panel', { workspace: f.shell, meta: { cwd: f.mirror } });
    const request = async (method, args) => (await nativeFetch('http://127.0.0.1:' + f.port + HTTP_BASE + '/api/' + method, { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' }, body: JSON.stringify(args) })).json();
    const text = () => container.textContent;
    const alert = () => container.querySelector('[role="alert"]')?.textContent || '';
    const composer = () => container.querySelector('textarea.rssh-native-composer-input');
    const send = () => clickOn(container.querySelector('.rssh-native-composer-primary'));
    const answers = () => [...container.querySelectorAll('.rssh-native-assistant-body')].filter(node => node.textContent.includes('它把远端的一个端口转到本地')).length;
    try {
      assert.equal((await request('selectSessionBackend', { sessionId: native.id, backend: { type: 'claude', permission: 'plan' } })).ok, true);
      assert.equal((await request('acpStart', { dshSessionId: native.id })).ok, true);
      // The main conversation has begun: a side chat is asked beside work that has started, never beside an empty conversation.
      const mainId = (await request('acpList', { dshSessionId: native.id })).sessions[0].id;
      await (await nativeFetch('http://127.0.0.1:' + f.port + HTTP_BASE + '/api/acpPrompt', { method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' },
        body: JSON.stringify({ id: mainId, dshSessionId: native.id, text: '先前做过的事' }) })).text();

      // Looked at, the panel has started nothing.
      await render();
      await until(text, value => value.includes('在旁边提问'), 'the panel of a conversation without a side chat');
      assert.ok(text().includes('只把它们当作参考'), 'what the Agent is told is said in words of the interface, once, in the invitation');
      // The panel has no heading of its own — its tab names it — and no card above the conversation: before the first message
      // there is one invitation, in the middle of the space above the composer, with questions to start from.
      assert.equal(container.querySelectorAll('.rssh-side-chat-header, .rssh-side-chat-rules').length, 0, 'no heading and no card');
      const starters = () => [...container.querySelectorAll('.rssh-side-chat-suggestion')].map(node => node.textContent);
      assert.deepEqual(starters(), ['主对话目前做到哪一步了？', '刚才那一步为什么要这样做？', '有没有遗漏的风险或更好的做法？'], 'questions to start from');
      assert.ok(container.querySelector('.rssh-transcript-column.rssh-side-chat-column--start'), 'the invitation stands in the middle of the space above the composer');
      if (process.env.DSH_PANEL_SNAPSHOT) await snapshot(process.env.DSH_PANEL_SNAPSHOT.replace(/\.html$/, '-side-chat-start.html'));
      assert.equal(agent.filter(call => call[0] === 'fork').length, 0, 'nothing is started by looking at the panel');

      // Before the side chat has an Agent, its composer already shows what the first message will be sent with: the
      // permission mode and the model of the main conversation, which a side chat starts with. A choice made here goes to
      // nothing yet: it is applied the moment the side chat starts, ahead of the first message.
      const seats = () => container.querySelector('.rssh-side-chat-composer');
      const modeLabel = () => seats()?.querySelector('.rssh-permission-select .rssh-selector-label')?.textContent || '';
      const option = name => [...document.querySelectorAll('[role="menuitemradio"]')].find(node => node.textContent.trim() === name);
      assert.equal(modeLabel(), 'plan', 'the permission mode the side chat will start with: that of the main conversation');
      assert.ok(seats().querySelector('.rssh-model-select')?.textContent.includes('glm-5-4-261123'), 'and its model');
      await clickOn(seats().querySelector('.rssh-permission-select'));
      await until(() => !!option('default'), value => value, 'the list of permission modes', 3000, alert);
      await clickOn(option('default'));
      await until(modeLabel, value => value === 'default', 'the seat showing the choice made before the start', 3000);
      assert.equal(agent.some(call => call[0] === 'setMode' && call[1] === 1), false, 'nothing was asked of any Agent yet: there is none');

      // A question typed in the panel starts the side chat, and is answered.
      await type(composer(), '端口转发是什么？'); await send();
      await until(text, value => value.includes('它把远端的一个端口转到本地'), 'the answer in the panel', 15000, alert);
      assert.deepEqual(agent.find(call => call[0] === 'fork'), ['fork', 1, 'remote-main'], 'the side chat was forked from the main conversation');
      assert.equal(container.querySelector('.rssh-side-chat-start'), null, 'the invitation went with the first message: the space is the conversation\'s now');
      // The choice made before the start was applied first, ahead of the first message: the first answer already ran with it.
      const firstPrompt = agent.findIndex(call => call[0] === 'prompt' && call[1] === 1);
      const setBefore = agent.slice(0, firstPrompt).filter(call => call[0] === 'setMode' && call[1] === 1);
      assert.equal(setBefore[0]?.[2], 'plan', 'the side chat first takes the permission mode of the main conversation, as a fork does');
      assert.equal(setBefore.at(-1)?.[2], 'default', 'and the mode chosen before the start is the last one set before the first message went out');

      // A thought of the turn opens in the panel: its body is drawn by the app's view of reasoning, and the panel stays.
      // The page is read in the detailed view, where a finished turn lists its thought with a toggle of its own.
      const unfold = async () => { const summary = container.querySelector('button.rssh-turn-summary[aria-expanded="false"]'); if (summary) await clickOn(summary); };
      await until(() => container.querySelector('.rssh-thought-toggle'), value => value, 'the thought of the turn, listed with its process', 3000, alert);
      await clickOn(container.querySelector('.rssh-thought-toggle'));
      const openedThought = () => container.querySelector('[data-factory="conversation.chat.reasoning.content"]');
      await until(() => openedThought()?.textContent, value => value.includes('先想一想：端口转发是什么。'), 'the body of the thought', 3000, alert);
      assert.ok(text().includes('它把远端的一个端口转到本地'), 'the answer is still shown beside the opened thought');
      // A view of reasoning that fails to draw takes nothing else with it: it is said where the conversation is, and the composer stays.
      const show = renderFactorySlot => act(async () => { root.render(React.createElement(SideChatSidebar, { sessionId: native.id, bridge, openRemoteFile() {}, renderFactorySlot, useChatPreferences: select => select({ value: { transcriptView: 'verbose' } }) })); });
      await show(() => { throw new Error('the view of reasoning failed'); });
      // (Waited for without the page's alert as a reason to stop: the notice is itself an alert.)
      await until(text, value => value.includes('有一部分内容没能显示'), 'the failure of that view, said in place of it', 3000);
      assert.ok(composer(), 'the composer is still there to write in');
      // Given a view that draws, and asked to try again, the conversation is back as if nothing had happened.
      await show(factory);
      await clickOn(container.querySelector('.rssh-side-chat-renderRetry'));
      await until(text, value => value.includes('它把远端的一个端口转到本地'), 'the conversation, shown again', 3000);
      // What was closed is closed again, as on arrival: the thought is opened anew.
      await clickOn(container.querySelector('.rssh-thought-toggle'));
      await until(() => container.querySelector('[data-factory="conversation.chat.reasoning.content"]')?.textContent, value => !!value && value.includes('先想一想：端口转发是什么。'), 'the thought, drawn on the second attempt', 3000, alert);
      assert.equal(container.querySelector('.rssh-side-chat-renderFailure'), null, 'the notice is gone once the conversation is shown');
      // This page was given no view of reasoning: a thought then shows its words as the Agent wrote them, and nothing else changes.
      await show(undefined);
      await clickOn(container.querySelector('.rssh-thought-toggle'));
      await until(() => container.querySelector('.rssh-thought-plain')?.textContent, value => !!value && value.includes('先想一想：端口转发是什么。'), 'the thought shown as it was written', 3000, alert);
      assert.equal(container.querySelector('[data-factory]'), null, 'no view of reasoning was given to this page, and none was invented');
      assert.ok(text().includes('它把远端的一个端口转到本地'), 'the conversation is still shown with the thought open');
      await show(factory);

      // What the side chat runs with is shown where its message is written, as the main conversation shows it: the
      // permission mode and the model its Agent reports. Nothing is shown for what was not reported.
      assert.equal(modeLabel(), 'default', 'the permission mode the side chat Agent reports: the one chosen before the start');
      assert.ok(seats().querySelector('.rssh-model-select')?.textContent.includes('glm-5-4-261123'), 'the model of the side chat');
      // A change made there goes to the side chat, and to nothing else.
      const mainModes = () => agent.filter(call => call[0] === 'setMode' && call[1] === 0).length, mainModesBefore = mainModes();
      await clickOn(seats().querySelector('.rssh-permission-select'));
      const choice = () => option('bypassPermissions');
      await until(() => !!choice(), value => value, 'the list of permission modes', 3000, alert);
      await clickOn(choice());
      await until(() => agent.some(call => call[0] === 'setMode' && call[1] === 1 && call[2] === 'bypassPermissions'), value => value, 'the mode of the side conversation being changed', 5000, alert);
      assert.equal(mainModes(), mainModesBefore, 'the main conversation was left as it was');
      await until(modeLabel, value => value === 'bypassPermissions', 'the seat showing the mode the Agent now reports', 5000, alert);
      // The side chat's own connection is the second one; the first belongs to the main conversation.
      assert.deepEqual(agent.find(call => call[0] === 'prompt' && call[1] === 1)[2], [{ type: 'text', text: SIDE_CHAT_RULES }, { type: 'text', text: '端口转发是什么？' }], 'the standing instructions went ahead of the question');
      assert.ok(text().includes('端口转发是什么？'), 'the question is shown as it was written');
      assert.equal(text().includes('reference material only'), false, 'the instructions are not shown as something the user wrote');
      const sideId = (await request('sideChatLookup', { dshSessionId: native.id })).sideChat.id;
      assert.ok(runtime.get(sideId)?.alive, 'the side chat is running while its panel is open');

      // Text the selection toolbar offered waits in the composer, and is quoted with the next question.
      await act(async () => { bridge.offer(native.id, 'listen 8080'); });
      await until(() => container.querySelector('.rssh-native-composer-quoteText')?.textContent, value => value === 'listen 8080', 'the offered text, quoted in the composer');
      const before = answers();
      await type(composer(), '这句话什么意思');
      if (process.env.DSH_PANEL_SNAPSHOT) await snapshot(process.env.DSH_PANEL_SNAPSHOT.replace(/\.html$/, '-side-chat-draft.html'));
      await send();
      await until(answers, count => count > before, 'the second answer', 15000, alert);
      // A message without the instructions goes as it was written: one piece of text.
      const second = agent.filter(call => call[0] === 'prompt' && call[1] === 1).at(-1)[2], sent = typeof second === 'string' ? second : second.map(block => block.text).join('');
      assert.equal(sent.includes(SIDE_CHAT_RULES), false, 'the standing instructions go with the first message only');
      assert.ok(sent.includes('> listen 8080') && sent.includes('这句话什么意思'), 'the quoted text and the question went together: ' + sent);
      assert.ok([...container.querySelectorAll('blockquote.rssh-native-user-quote')].some(card => card.textContent.includes('listen 8080')), 'the quote is shown as a card');
      if (process.env.DSH_PANEL_SNAPSHOT) await snapshot(process.env.DSH_PANEL_SNAPSHOT.replace(/\.html$/, '-side-chat.html'));

      // Leaving the screen — here for another Session — releases the side chat's Agent, and keeps what was said.
      await act(async () => { root.unmount(); });
      await until(() => runtime.get(sideId), value => value === null, 'the side chat released after its panel left the screen');
      assert.ok(agent.some(call => call[0] === 'dispose' && call[1] === 1), 'its connection was closed');
      assert.equal(runtime.store.get(sideId)?.sessionId, 'remote-side', 'what was said stays: its record is kept');
      const after = await request('sideChatLookup', { dshSessionId: native.id });
      assert.deepEqual({ id: after.sideChat?.id, running: after.sideChat?.running }, { id: sideId, running: false }, 'and there it is, not running');

      // Back in the Session, the panel shows the conversation as it was, and resumes it; nothing is forked again.
      const again = createRoot(container); opened.push(again);
      await act(async () => { again.render(React.createElement(SideChatSidebar, { sessionId: native.id, bridge, openRemoteFile() {}, renderFactorySlot: factory, useChatPreferences: select => select({ value: { transcriptView: 'verbose' } }) })); });
      await until(text, value => value.includes('它把远端的一个端口转到本地') && value.includes('这句话什么意思'), 'the earlier conversation, back', 15000, alert);
      assert.equal(agent.filter(call => call[0] === 'fork').length, 1, 'not forked again');
      assert.ok(agent.some(call => call[0] === 'resume' && call[2] === 'remote-side'), 'resumed');
      await act(async () => { again.unmount(); });
      await until(() => runtime.get(sideId), value => value === null, 'released again with the panel gone');

      // Its tab closed, the side chat ends and nothing of it is kept: opened again, it is a new one.
      assert.deepEqual(await request('sideChatEnd', { dshSessionId: native.id, id: sideId }), { ok: true, sideChat: null });
      assert.equal(runtime.store.get(sideId), null, 'nothing of it is kept: no record');
      const third = createRoot(container); opened.push(third);
      await act(async () => { third.render(React.createElement(SideChatSidebar, { sessionId: native.id, bridge, openRemoteFile() {}, renderFactorySlot: factory, useChatPreferences: select => select({ value: { transcriptView: 'verbose' } }) })); });
      await until(text, value => value.includes('在旁边提问'), 'the panel, empty', 15000, alert);
      assert.equal(text().includes('它把远端的一个端口转到本地'), false, 'nothing of the side chat that ended is shown');
      // With text offered to it, the questions offered are about that text; one of them is asked as it is written, with the text quoted.
      await act(async () => { bridge.offer(native.id, 'listen 8080'); });
      await until(() => container.querySelector('.rssh-native-composer-quoteText')?.textContent, value => value === 'listen 8080', 'the offered text, quoted in the composer');
      assert.deepEqual(starters(), ['这段话是什么意思？', '这段话有什么问题？', '它和主对话的进展有什么关系？'], 'questions about the text offered');
      if (process.env.DSH_PANEL_SNAPSHOT) await snapshot(process.env.DSH_PANEL_SNAPSHOT.replace(/\.html$/, '-side-chat-start-quoted.html'));
      await clickOn(container.querySelectorAll('.rssh-side-chat-suggestion')[0]);
      await until(answers, count => count === 1, 'the answer of the new side chat', 15000, alert);
      assert.equal(agent.filter(call => call[0] === 'fork').length, 2, 'a new side chat was forked from the main conversation');
      const offered = agent.filter(call => call[0] === 'prompt').at(-1)[2], asked = typeof offered === 'string' ? offered : offered.map(block => block.text).join('');
      assert.ok(asked.includes('这段话是什么意思？') && asked.includes('listen 8080'), 'the question offered was asked as written, with the text offered: ' + asked);
      assert.equal(agent.filter(call => call[0] === 'resume').length, 1, 'the new one is forked, not resumed: the one before is gone');
    } finally {
      for (const page of opened) await act(async () => { page.unmount(); });
      globalThis.fetch = nativeFetch; await f.close();
      // This test's page held streams to the Host, as the app's does. They are let go of here so that this test's own server can close.
      f.server.closeAllConnections?.(); await new Promise(resolve => f.server.close(resolve));
    }
  });

  test('a part that throws while it is drawn is left out, the rest of the page stays, and the failure is reported', async () => {
    const { Guard, guarded } = await import('../src/client/guard.js');
    const page = document.createElement('div'); document.body.appendChild(page); const root = createRoot(page);
    const failures = [];
    // The error measured in the owner's window on 2026-12-08.
    const Broken = () => { throw new TypeError("Cannot read properties of null (reading 'attempt')"); };
    const Kept = () => React.createElement('p', { className: 'kept' }, 'kept');
    const Entry = guarded(Broken, (error, props) => failures.push([error.message, props.id]));
    const Sound = guarded(Kept);
    try {
      await act(async () => { root.render(React.createElement('div', null, React.createElement(Guard, null, React.createElement(Broken)), React.createElement(Kept), React.createElement(Entry, { id: 'one' }), React.createElement(Sound))); });
      assert.equal(page.querySelectorAll('.kept').length, 2, 'what stands outside the failing part, and a guarded part that does not fail, are drawn');
      assert.deepEqual(failures, [["Cannot read properties of null (reading 'attempt')", 'one']], 'the failure, and the entry it belonged to, are reported');
      // The same guard draws again once what it is about has changed.
      await act(async () => { root.render(React.createElement(Guard, { resetKey: 'next' }, React.createElement(Kept))); });
      assert.equal(page.querySelectorAll('.kept').length, 1, 'the guard that was reset draws again');
    } finally { await act(async () => { root.unmount(); }); page.remove(); }
  });

  const { ConversationBar } = await import('../src/client/conversation-header.js');
  // What a host said when it was asked for the header of a conversation: one line per number.
  const HOST_READING = ['cpu_percent=7', 'cpu_cores=8', 'memory_percent=38', 'memory_total_bytes=17179869184', 'memory_used_bytes=6528350208',
    'disk_percent=61', 'disk_total_bytes=536870912000', 'disk_avail_bytes=209379614720'].join('\n') + '\n';
  const subagentItem = (identity, state, extra = {}) => ({ type: 'subagent', identity, subagent: { title: identity, state, ...extra } });

  test('the header of a conversation states what the Session, its Agent and its host report — read over ssh through the real route — and nothing that was not reported', async () => {
    const readings = []; let unreachable = false;
    const f = await start({ sshRun: async (profile, command) => {
      readings.push(command.split('\n')[0]);
      return unreachable ? { ok: false, exitCode: 255, stdout: '', stderr: 'permission denied', code: 'ssh_authentication_failed', error: 'permission denied' }
        : { ok: true, exitCode: 0, stdout: HOST_READING, stderr: '' };
    } });
    // The page's requests are carried to the Host's own route, as the app's are.
    const nativeFetch = globalThis.fetch;
    globalThis.fetch = (url, init) => nativeFetch(new URL(String(url), 'http://127.0.0.1:' + f.port).href, init);
    let root = null;
    try {
      const native = await createNativeSession(f.root, 'header', { workspace: f.shell, meta: { cwd: f.mirror } });
      // What the app and the Agent report of the Session, stood in for: the reading of the host is not.
      // As the real client keeps one state object until it changes, so does this one.
      let reported = { items: [ { type: 'text', text: 'an answer' }, subagentItem('review the cache', 'in_progress'), subagentItem('tidy the docs', 'running', { background: true }), subagentItem('count the tests', 'completed') ], binding: { createdAt: Date.now() - 3 * 3600000 } };
      let statuses = { byId: { [native.id]: { sessionId: native.id, status: 'running' } } };
      let sessions = { byId: { [native.id]: { updatedAt: Date.now() - 5 * 60000 } } };
      const listeners = new Set();
      const client = { subscribe: notify => { listeners.add(notify); return () => listeners.delete(notify); }, getSnapshot: () => reported };
      const clients = { peek: () => client, subscribe: notify => { listeners.add(notify); return () => listeners.delete(notify); } };
      const useRemoteSessionStatuses = select => select(statuses), useSessions = select => select(sessions);
      let opened = 0, filed = 0, terminalFailure = '';
      const container = document.getElementById('root');
      // The host is read again quickly here, and a reading is said to be too old after half a second, so that what happens when the host
      // stops answering does not take three quarters of a minute to see.
      root = createRoot(container);
      const render = (props = {}) => act(async () => { root.render(React.createElement(ConversationBar, { title: 'coze 迁移优化', sessionId: native.id, active: true, backend: { sessionId: native.id }, clients,
        useRemoteSessionStatuses, useSessions, timing: { delay: () => 40, maxAge: 500 },
        onTerminal: async (sessionId, report) => { opened++; if (terminalFailure) report(terminalFailure); }, onFiles: () => { filed++; },
        // Stood in for, in the shape of the app's own controls: an icon and a name.
        newSession: React.createElement('button', { 'data-new': '', 'aria-label': '新建会话', className: 'rssh-header-control' }, React.createElement('svg')), ...props })); });
      const facts = () => [...container.querySelectorAll('.rssh-header-fact, .rssh-header-status')];
      // What each thing states: the name of a mark, or the words of an item.
      const stated = () => facts().map(fact => fact.getAttribute('aria-label') || fact.textContent);
      const normalize = list => list.map(fact => /^延迟 \d+ ms$/.test(fact) ? '延迟 N ms' : fact);
      const buttons = () => [...container.querySelectorAll('.rssh-header-actions button')];
      const names = () => buttons().map(button => button.getAttribute('aria-label') || button.textContent.trim());
      const tell = () => act(async () => { for (const notify of listeners) notify(); });
      const groups = () => [...container.querySelectorAll('.rssh-header-group')].map(group => group.dataset.group);
      // The words of a moment depend on when the test runs; they are not what is looked at here.
      const isTime = fact => /^(最近活动 |active )/.test(fact);

      await render();
      // Before the host has answered, everything it did not report is left out.
      assert.deepEqual(stated(), ['运行中', '1 个子 Agent', '1 个后台任务', '最近活动 5 分钟前']);
      await until(stated, list => list.some(fact => fact.includes('CPU 7%')), 'the reading of the host to be stated', 8000);
      assert.deepEqual(normalize(stated()), ['运行中', '1 个子 Agent', '1 个后台任务', 'CPU 7%', '内存 38%', '磁盘 61%', '延迟 N ms', '最近活动 5 分钟前']);
      assert.equal(readings.length, 2, 'asked of the host once, then one no-op probe for its round trip');
      assert.ok(readings[0].startsWith('P='), 'for the directory of the Session: ' + readings[0]);
      assert.equal(readings[1], ':', 'the round trip is measured by one empty command');
      // Three groups in one order — the state, the host, the time — and one rule before each group that follows another: two rules, no other.
      assert.deepEqual(groups(), ['state', 'host', 'time']);
      assert.equal(container.querySelectorAll('.rssh-header-group + .rssh-header-group').length, 2, 'a rule before each group but the first');
      assert.equal(container.querySelector('.rssh-header-fact + .rssh-header-fact') && container.querySelector('[data-item="disk"]').previousElementSibling.dataset.item, 'memory', 'the host\'s items in their order');
      assert.equal(container.querySelector('.rssh-header-facts').children.length, 3, 'and nothing else between the title and the actions');
      // The details are on what they belong to.
      const detail = fact => facts().find(item => (item.getAttribute('aria-label') || item.textContent).startsWith(fact))?.getAttribute('title');
      assert.equal(detail('1 个子 Agent'), '运行中：review the cache');
      assert.equal(detail('1 个后台任务'), '运行中：tidy the docs');
      // Each part of the host carries its own amounts; a part carries nothing of another's.
      assert.equal(detail('CPU 7%'), 'CPU 7%\n8 核\n远端主机当前的使用情况和往返延迟。只在查看这个会话时读取，每 10 秒一次。');
      assert.equal(detail('内存 38%'), '内存 38%\n内存已用 6.1 GB / 16 GB\n远端主机当前的使用情况和往返延迟。只在查看这个会话时读取，每 10 秒一次。');
      assert.equal(detail('磁盘 61%'), '磁盘 61%\n磁盘已用 305 GB / 500 GB\n远端主机当前的使用情况和往返延迟。只在查看这个会话时读取，每 10 秒一次。');
      assert.match(detail('延迟'), /^远端主机往返延迟：\d+ ms（通过 SSH 执行一次空命令测得）\n远端主机当前的使用情况和往返延迟。只在查看这个会话时读取，每 10 秒一次。$/);
      const time = facts().find(fact => isTime(fact.getAttribute('aria-label') || ''));
      assert.match(time.textContent, /^5 分钟前$/, 'the header says how long ago; not also when it was created');
      assert.equal(time.getAttribute('aria-label'), '最近活动 5 分钟前', 'said in full to what cannot see the clock');
      assert.match(time.getAttribute('title'), /^最近一次活动：.+\n创建于 .+$/, 'when it was created is said on hover');
      // The ways into the workspace: a terminal where the app has one, the files, a new conversation — one kind of control, each with an icon and a name.
      // The Session's own menu comes last (DSH 0.3.0-rc.1 ConversationSession.tsx:218-224); with neither the app's factories nor the app's menu service at hand, it is not drawn.
      assert.deepEqual(names(), ['打开远端终端', '文件', '新建会话']);
      assert.equal(container.querySelector('[data-factory-slot="contextMenu.button"]'), null, 'the app\u2019s own control is asked of the app\u2019s factories, which were not given here');
      assert.ok(buttons().every(button => button.classList.contains('rssh-header-control') && button.querySelector('svg') && button.textContent.trim() === ''), 'icon controls, no words: ' + names().join('|'));
      assert.equal(container.querySelector('.rssh-conversation-title').textContent, 'coze 迁移优化');
      await clickOn(buttons()[0]); assert.equal(opened, 1, 'the terminal of the host is asked for');
      await clickOn(buttons()[1]); assert.equal(filed, 1, 'the files are shown');
      await snapshot(process.env.DSH_PANEL_SNAPSHOT ? join(dirname(process.env.DSH_PANEL_SNAPSHOT), 'header-full.html') : join(tmpdir(), 'rssh-header-full.html'));

      // A terminal that cannot be opened says why, next to its control, and the words go away after a while.
      terminalFailure = '终端不可用'; await clickOn(buttons()[0]);
      await until(() => container.querySelector('.rssh-header-notice')?.textContent || '', text => text === '终端不可用', 'the failure of the terminal to be said');
      terminalFailure = '';
      // Where the app has no terminal, the control is not there.
      await render({ onTerminal: undefined });
      assert.deepEqual(names(), ['文件', '新建会话']);
      // The Session's menu, last: the app's own `contextMenu.button` over the app's `sessionHeader` menu where the app's factories are at hand; else the plugin's own
      // control, opening the same menu through the app's service, below itself.
      const menus = [];
      await render({ openMenu: (target, point) => menus.push({ target, point }) });
      assert.deepEqual(names(), ['打开远端终端', '文件', '新建会话', '更多操作']);
      const more = buttons().at(-1);
      assert.equal(more.getAttribute('aria-haspopup'), 'menu'); assert.ok(more.querySelector('svg') && more.textContent.trim() === '', 'one of the header\u2019s icon controls, with no words');
      await clickOn(more);
      assert.deepEqual([menus.at(-1).target.kind, menus.at(-1).target.value.sessionId, menus.at(-1).point.y >= 0], ['sessionHeader', native.id, true], 'opened for this Session, on the menu the app\u2019s own header opens, below the control');
      const factoryCalls = [];
      await render({ openMenu: undefined, renderFactorySlot: (name, props) => { factoryCalls.push([name, props]); return React.createElement('button', { 'data-factory-slot': name, 'aria-label': props.label }); } });
      // The header is drawn again whenever its host answers; each drawing asks the app's control the same way.
      assert.deepEqual([...new Set(factoryCalls.map(call => JSON.stringify(call)))].map(JSON.parse), [['contextMenu.button', { target: { kind: 'sessionHeader', value: { sessionId: native.id } }, label: '更多操作', size: 'sm' }]], 'the app\u2019s own control is asked for, by name, with the app\u2019s own label and size');
      assert.deepEqual(names(), ['打开远端终端', '文件', '新建会话', '更多操作']);
      await render({ openMenu: undefined, renderFactorySlot: () => null });
      assert.deepEqual(names(), ['打开远端终端', '文件', '新建会话'], 'where the app\u2019s control finds no menu registered it draws nothing, and the plugin draws none beside it');

      // What the Agent reports changes: a sub-agent that is done is no longer running, and nothing running is nothing shown.
      reported = { ...reported, items: [...reported.items, subagentItem('review the cache', 'completed'), subagentItem('tidy the docs', 'completed')] }; await tell();
      assert.deepEqual(normalize(stated()), ['运行中', 'CPU 7%', '内存 38%', '磁盘 61%', '延迟 N ms', '最近活动 5 分钟前'], 'with nothing running, neither kind is shown: ' + stated().join('|'));
      // What the app reports: the state is the app's own mark with its word as the mark's name — never the word on the screen.
      const status = () => container.querySelector('.rssh-header-status');
      assert.equal(status().getAttribute('role'), 'img'); assert.equal(status().getAttribute('aria-label'), '运行中'); assert.equal(status().getAttribute('title'), '运行中');
      assert.equal(status().textContent, '', 'the state is not written out'); assert.equal(status().querySelector('.rssh-native-spinner[data-state="ongoing"]') !== null, true, 'running: the app\'s spinner');
      statuses = { byId: { [native.id]: { sessionId: native.id, status: 'idle' } } }; await render();
      // A Session at rest states nothing: no grey dot, no word, no group and no rule — as the app's own header draws no state (its list keeps the grey dot for a row's hover card).
      assert.equal(status(), null, 'idle: no mark at all'); assert.ok(!stated().includes('空闲'), 'and no word');
      assert.deepEqual(groups(), ['host', 'time'], 'the group of the state is gone with its rule');
      assert.equal(container.querySelectorAll('.rssh-header-group + .rssh-header-group').length, 1, 'one rule is left, before the time');
      // A completion that was seen is the same rest.
      statuses = { byId: { [native.id]: { sessionId: native.id, status: 'completed', completionUnread: false } } }; await render();
      assert.equal(status(), null, 'a completion that was seen: no mark');
      // A dot of the app's for the states its list knows; an icon of its icon set for a detached Agent and a cancelled turn, which its list leaves bare.
      for (const [state, aria, mark] of [['running', '运行中', '.rssh-native-spinner'], ['waiting', '等待确认', '.rssh-native-dot[data-state="warning"]'], ['completed', '已完成', '.rssh-native-dot[data-state="done"]'],
        ['error', '出错', '.rssh-native-dot[data-state="error"]'], ['disconnected', '未连接', ':scope > svg'], ['stopped', '已停止', ':scope > svg']]) {
        statuses = { byId: { [native.id]: { sessionId: native.id, status: state, waitingFor: state === 'waiting' ? 'permission' : undefined, completionUnread: state === 'completed' } } }; await render();
        assert.equal(status().getAttribute('aria-label'), aria, state); assert.equal(status().querySelector(mark) !== null, true, state + ': its mark');
        assert.equal(status().querySelectorAll('svg, .rssh-native-dot, .rssh-native-spinner').length, 1, state + ': one mark, never a dot and an icon');
        assert.equal(status().textContent, '', state + ': not written out');
      }
      statuses = { byId: {} }; sessions = { byId: {} }; await render();
      assert.deepEqual(normalize(stated()), ['CPU 7%', '内存 38%', '磁盘 61%', '延迟 N ms'], 'a state and a moment nothing is reported of are not shown: ' + stated().join('|'));
      assert.deepEqual(groups(), ['host'], 'with them, their group and its rule: ' + groups().join('|'));
      assert.equal(container.querySelector('.rssh-header-group + .rssh-header-group'), null, 'no rule is left behind');

      // A part the host did not report leaves no separator behind and nothing to explain.
      await render({ sessionId: native.id, active: true });
      // The host stops answering: its last reading stands while it is still fresh — a failure takes nothing off the screen — and leaves once it is too old.
      unreachable = true;
      const before = readings.length;
      await until(stated, list => !list.some(fact => fact.includes('CPU')), 'the reading of a host that stopped answering to leave once it is too old', 8000);
      assert.deepEqual(stated(), []);
      // And it is not brought back while the host does not answer. The Host itself stands by its last reading for four seconds and asks ssh again only then, in vain.
      await until(() => readings.length, count => count >= before + 3, 'the host to be asked again', 8000);
      assert.deepEqual(stated(), [], 'nothing is shown for a host that does not answer');
      // It answers again: the reading comes back.
      unreachable = false;
      await until(stated, list => list.some(fact => fact.includes('CPU 7%')), 'the reading to come back', 8000);
      assert.deepEqual(normalize(stated()), ['CPU 7%', '内存 38%', '磁盘 61%', '延迟 N ms']);
      await snapshot(process.env.DSH_PANEL_SNAPSHOT ? join(dirname(process.env.DSH_PANEL_SNAPSHOT), 'header-host-only.html') : join(tmpdir(), 'rssh-header-host-only.html'));

      // A conversation that is not on screen does not keep asking its host, and shows nothing it is not looking at.
      const asked = readings.length;
      await render({ active: false });
      assert.deepEqual(stated(), [], 'nothing is stated for a conversation that is not on screen');
      await new Promise(resolve => setTimeout(resolve, 250));
      assert.equal(readings.length, asked, 'the host is not asked');
      // Looked at again: what its host said last is there at once, while it is fresh, and the host is not asked again before the interval has passed.
      await render({ active: true, timing: { delay: () => 60000, maxAge: 45000 } });
      assert.deepEqual(normalize(stated()), ['CPU 7%', '内存 38%', '磁盘 61%', '延迟 N ms'], 'the last reading, shown at once');
      await new Promise(resolve => setTimeout(resolve, 250));
      assert.equal(readings.length, asked, 'the reading is younger than the interval: the host is not asked again');
      // And with nothing at all reported, the header is the title and what can be done.
      sessions = { byId: {} }; statuses = { byId: {} }; reported = { ...reported, items: [] };
      // A page of its own, so that the words of the terminal's failure above are not what is looked at here.
      await act(async () => { root.unmount(); }); root = createRoot(container);
      await render({ active: false, backend: null });
      assert.deepEqual(stated(), []);
      assert.equal(container.querySelector('.rssh-conversation-title').textContent, 'coze 迁移优化');
      assert.deepEqual(names(), ['打开远端终端', '文件', '新建会话'], 'the ways into the workspace are still there');
      await snapshot(process.env.DSH_PANEL_SNAPSHOT ? join(dirname(process.env.DSH_PANEL_SNAPSHOT), 'header-bare.html') : join(tmpdir(), 'rssh-header-bare.html'));
      await act(async () => { root.unmount(); });
    } finally {
      // This test's page held requests to the Host, as the app's does. They are let go of here so that this test's own server can close.
      // The page is taken down first: it would otherwise keep asking the host.
      if (root) await act(async () => { root.unmount(); });
      f.server.closeAllConnections?.(); await new Promise(resolve => f.server.close(resolve));
      globalThis.fetch = nativeFetch;
    }
  });
}
