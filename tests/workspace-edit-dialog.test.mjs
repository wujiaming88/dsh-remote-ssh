// Rendered DOM tests for the Edit workspace dialog's mode block and native save behavior.
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('workspace-edit-dialog.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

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
if (installed && uiDeps) (await import('./helpers/ui-primitives.mjs')).installUiPrimitives();

if (!installed || !uiDeps) {
  test('the Edit workspace dialog is rendered in a real DOM', !process.env.DSH_NODE_EXECUTABLE || !uiDeps ? { skip: 'needs the DSH Electron runtime, DSH_INSTALL_DIR and DSH_UI_DEPS' } : {}, () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 180000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  const requireDeps = createRequire(join(uiDeps, 'package.json'));
  const { JSDOM } = requireDeps('jsdom');
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' });
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'location']) {
    Object.defineProperty(globalThis, key, { value: key === 'window' ? dom.window : dom.window[key], configurable: true, writable: true });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  for (const name of ['showModal', 'close']) dom.window.HTMLDialogElement.prototype[name] = function () {};
  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { act } = React;
  const h = React.createElement;
  const { WorkspaceEditDialog, installWorkspaceEdit, workspaceModeFor, messages } = await import('../src/client/workspace-edit.js');
  const { locale } = await import('../src/client/shared.js');
  locale.t = (key, values) => {
    let text = messages.zh[key] ?? key;
    for (const [name, value] of Object.entries(values || {})) text = text.replaceAll(`{${name}}`, String(value));
    return text;
  };

  function createStore(initial) {
    let value = initial;
    const listeners = new Set();
    return {
      getSnapshot: () => value,
      subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      set(next) { value = next; for (const listener of [...listeners]) listener(); },
    };
  }
  function fixture({ save, updateTitle } = {}) {
    const request = createStore('w-host');
    const environments = createStore([{ environmentId: 'env-1', resources: [{ kind: 'dir', path: '/Users/alice/project' }, { kind: 'dir', path: '/Users/alice/other' }] }]);
    const hostInfo = createStore({ home: '/Users/alice' });
    const unavailable = createStore(new Set());
    const directoryFlow = createStore(true);
    const workspaces = createStore({ items: [
      { workspaceId: 'w-host', defaultEnvironmentId: 'env-1', title: '✦ project', path: '/Users/alice/project' },
      { workspaceId: 'w-remote', defaultEnvironmentId: 'env-2', title: '↗ remote', path: '/Users/alice/remote' },
      { workspaceId: 'w-native', defaultEnvironmentId: 'env-3', title: 'native', path: '/Users/alice/native' },
    ] });
    const modes = { 'w-host': 'host-runtime', 'w-remote': 'remote', 'w-native': 'native' };
    const calls = { save: [], titles: [], settle: 0, check: [], factories: [] };
    const records = { 'w-host': { id: 'plugin-host', shellWorkspaceId: 'w-host' }, 'w-remote': { id: 'plugin-remote', shellWorkspaceId: 'w-remote' } };
    const native = {
      hooks: { editProjectRequest: request, environments, hostInfo, unavailableDirectories: unavailable, directoryFlow },
      saveProject: async (project, change) => { calls.save.push([project, change]); if (save) return save(project, change); },
      settleEditProject: () => { calls.settle++; request.set(null); },
      checkFolders: resources => { calls.check.push(resources); },
    };
    const props = {
      native, workspaces, modeStore: createStore(0), modeFor: id => modes[id] || 'native',
      workspaceFor: id => records[id], updateTitle: async (id, title) => { calls.titles.push([id, title]); if (updateTitle) return updateTitle(id, title); },
      useRemoteAccess: () => true,
      renderFactorySlot: (name, owner, options) => { calls.factories.push({ name, owner, options }); return h('div', { 'data-directory-flow': name }); },
    };
    return { request, environments, hostInfo, unavailable, directoryFlow, workspaces, modes, calls, native, props };
  }
  async function mount(element) {
    const container = document.createElement('div'); document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => { root.render(element); });
    return { container, async unmount() { await act(async () => { root.unmount(); }); container.remove(); } };
  }
  async function click(node) { await act(async () => { node.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })); }); }
  function buttonNamed(root, name) { return Array.from(root.querySelectorAll('button')).find(button => button.textContent.trim() === name || button.getAttribute('aria-label') === name); }
  async function typeInto(input, value) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    await act(async () => { setter.call(input, value); input.dispatchEvent(new window.Event('input', { bubbles: true })); });
  }
  function textOf(root, selector) { return root.querySelector(selector)?.textContent || ''; }

  test('a workspace id maps to its plugin mode, and to native when the catalog does not name it', () => {
    const catalog = [{ shellWorkspaceId: 'h', mode: 'host-runtime' }, { shellWorkspaceId: 'r', mode: undefined }];
    assert.equal(workspaceModeFor(catalog, 'h'), 'host-runtime');
    assert.equal(workspaceModeFor(catalog, 'r'), 'remote');
    assert.equal(workspaceModeFor(catalog, 'n'), 'native');
    assert.equal(workspaceModeFor(undefined, 'h'), 'native');
  });

  test('the Edit workspace dialog says which mode is being edited, in a read-only block above the native fields', async () => {
    const f = fixture();
    const view = await mount(h(WorkspaceEditDialog, f.props));
    try {
      const root = view.container;
      const dialog = root.querySelector('dialog.rssh-workspace-edit-dialog');
      assert.ok(dialog); assert.equal(textOf(root, '.rssh-native-modal-title'), '编辑工作区');
      const mode = root.querySelector('.rssh-workspace-edit-mode');
      assert.match(mode.textContent, /工作区模式/);
      assert.match(mode.textContent, /Host Runtime/);
      assert.match(mode.textContent, /本机目录 \+ 远端 Agent Runtime/);
      assert.match(mode.textContent, /模式创建后不可修改/);
      assert.equal(root.querySelector('.rssh-workspace-edit-modeTag').getAttribute('data-tone'), 'info');
      assert.ok(root.querySelector('.rssh-workspace-edit-modeTag svg'), 'the mode tag carries its icon');
      assert.equal(root.querySelector('input[aria-label="工作区名称"]').value, 'project', 'the title field shows the name without the mode glyph');
      assert.deepEqual(Array.from(root.querySelectorAll('.rssh-workspace-edit-folderName')).map(node => node.textContent), ['project', 'other']);
      assert.deepEqual(Array.from(root.querySelectorAll('.rssh-workspace-edit-folderParent')).map(node => node.textContent), ['~', '~']);
      assert.equal(textOf(root, '.rssh-workspace-edit-mainTag'), '主目录');
      assert.equal(buttonNamed(root, '添加文件夹').disabled, false);
      assert.match(textOf(root, '.rssh-workspace-edit-hint'), /已有会话从下一轮开始使用新的目录/);
      assert.equal(f.calls.factories.length, 1);
      assert.equal(f.calls.factories[0].name, 'directory.browser');
      assert.deepEqual(f.calls.factories[0].options, { fallback: null });
      assert.deepEqual(f.calls.check[0], [{ kind: 'dir', path: '/Users/alice/project' }, { kind: 'dir', path: '/Users/alice/other' }]);
    } finally { await view.unmount(); }
  });

  test('the mode follows the workspace being edited and a late catalog answer', async () => {
    const f = fixture();
    const view = await mount(h(WorkspaceEditDialog, f.props));
    try {
      await act(async () => { f.request.set('w-remote'); });
      assert.match(textOf(view.container, '.rssh-workspace-edit-mode'), /远端 SSH/);
      assert.equal(view.container.querySelector('input[aria-label="工作区名称"]').value, 'remote', 'the remote mode glyph is stripped from the name field');
      assert.match(textOf(view.container, '.rssh-workspace-edit-mode'), /模式创建后不可修改/);
      await act(async () => { f.request.set('w-native'); });
      assert.match(textOf(view.container, '.rssh-workspace-edit-mode'), /本机 DSH/);
      assert.equal(view.container.querySelector('input[aria-label="工作区名称"]').value, 'native');
      assert.equal(view.container.querySelector('.rssh-workspace-edit-modeTag').getAttribute('data-tone'), 'neutral');
      await act(async () => { f.request.set('w-host'); });
      assert.match(textOf(view.container, '.rssh-workspace-edit-mode'), /Host Runtime/);
      f.modes['w-host'] = 'remote';
      await act(async () => { f.props.modeStore.set(1); });
      assert.match(textOf(view.container, '.rssh-workspace-edit-mode'), /远端 SSH/);
      await act(async () => { f.request.set(null); });
      assert.equal(view.container.querySelector('.rssh-workspace-edit-mode'), null, 'closed when no workspace is requested');
      await act(async () => { f.request.set('missing'); });
      assert.equal(view.container.querySelector('.rssh-workspace-edit-mode'), null, 'nothing is drawn for a workspace not in the list');
    } finally { await view.unmount(); }
  });

  test('a folder outside the account home keeps its own parent', async () => {
    const f = fixture();
    f.environments.set([{ environmentId: 'env-1', resources: [{ kind: 'dir', path: '/opt/project' }] }]);
    const view = await mount(h(WorkspaceEditDialog, f.props));
    try {
      assert.equal(textOf(view.container, '.rssh-workspace-edit-folderName'), 'project');
      assert.equal(textOf(view.container, '.rssh-workspace-edit-folderParent'), '/opt');
    } finally { await view.unmount(); }
  });

  test('a generic save failure is shown as a save failure', async () => {
    const f = fixture({ updateTitle: async () => { throw new Error('boom'); } });
    const view = await mount(h(WorkspaceEditDialog, f.props));
    try {
      await typeInto(view.container.querySelector('input[aria-label="工作区名称"]'), 'changed');
      await click(buttonNamed(view.container, '保存'));
      assert.equal(textOf(view.container, '.rssh-workspace-edit-error'), '保存失败，请重试。');
    } finally { await view.unmount(); }
  });

  test('the dialog edits the name, removes, reorders and adds folders, and saves through the native actions', async () => {
    const f = fixture();
    const view = await mount(h(WorkspaceEditDialog, f.props));
    try {
      const root = view.container;
      await typeInto(root.querySelector('input[aria-label="工作区名称"]'), 'renamed');
      await click(buttonNamed(root, '保存'));
      assert.deepEqual(f.calls.titles, [['w-host', 'renamed']], 'a plugin workspace title is saved through the plugin so its stored name stays in sync');
      assert.deepEqual(f.calls.save, [], 'the native dialog does not rename the same workspace a second time');
      assert.equal(f.calls.settle, 1);
      assert.equal(root.querySelector('.rssh-workspace-edit-mode'), null, 'saving settles the edit request');

      await act(async () => { f.request.set('w-host'); });
      await click(buttonNamed(root, '移除 other'));
      await click(buttonNamed(root, '保存'));
      assert.deepEqual(f.calls.save.at(-1)[1], { resources: [{ kind: 'dir', path: '/Users/alice/project' }] });

      await act(async () => { f.request.set('w-host'); });
      await click(buttonNamed(root, '设为主目录'));
      await click(buttonNamed(root, '保存'));
      assert.deepEqual(f.calls.save.at(-1)[1], { resources: [{ kind: 'dir', path: '/Users/alice/other' }, { kind: 'dir', path: '/Users/alice/project' }] });

      await act(async () => { f.request.set('w-host'); });
      await click(buttonNamed(root, '添加文件夹'));
      assert.equal(f.calls.factories.at(-1).owner.open, true);
      await act(async () => { f.calls.factories.at(-1).owner.onPicked('/Users/alice/extra'); });
      assert.equal(f.calls.factories.at(-1).owner.open, false);
      await click(buttonNamed(root, '保存'));
      assert.deepEqual(f.calls.save.at(-1)[1], { resources: [{ kind: 'dir', path: '/Users/alice/project' }, { kind: 'dir', path: '/Users/alice/other' }, { kind: 'dir', path: '/Users/alice/extra' }] });
    } finally { await view.unmount(); }
  });

  test('unavailable folders are marked, save failures are shown, and Enter saves from the name field', async () => {
    const f = fixture({ updateTitle: async () => { throw Object.assign(new Error('refused'), { rpcError: { code: 'workspace/environment-resources-invalid' } }); } });
    f.unavailable.set(new Set(['/Users/alice/other']));
    const view = await mount(h(WorkspaceEditDialog, f.props));
    try {
      const root = view.container;
      const rows = root.querySelectorAll('.rssh-workspace-edit-folderRow');
      assert.equal(rows[1].hasAttribute('data-unavailable'), true);
      assert.match(rows[1].textContent, /不可用/);
      assert.equal(buttonNamed(root, '设为主目录').disabled, true, 'an unavailable folder cannot become the main folder');
      const input = root.querySelector('input[aria-label="工作区名称"]');
      await typeInto(input, 'will-fail');
      await act(async () => { input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
      assert.equal(f.calls.titles.length, 1, 'Enter saves from the name field');
      assert.equal(textOf(root, '.rssh-workspace-edit-error'), '标为「不可用」的文件夹不存在或不是文件夹，请移除后重试。');
      assert.equal(root.querySelector('.rssh-workspace-edit-error').getAttribute('role'), 'alert');
      assert.equal(f.calls.check.at(-1).length, 2, 'the folders are checked again after a refused list');
      assert.equal(root.querySelector('.rssh-workspace-edit-mode') !== null, true, 'the dialog stays open for a retry');
    } finally { await view.unmount(); }
  });

  test('a remote or native workspace name is saved with the right mode glyph', async () => {
    const f = fixture();
    const view = await mount(h(WorkspaceEditDialog, f.props));
    try {
      await act(async () => { f.request.set('w-remote'); });
      await typeInto(view.container.querySelector('input[aria-label="工作区名称"]'), 'renamed remote');
      await click(buttonNamed(view.container, '保存'));
      assert.deepEqual(f.calls.titles.at(-1), ['w-remote', 'renamed remote']);
      await act(async () => { f.request.set('w-native'); });
      await typeInto(view.container.querySelector('input[aria-label="工作区名称"]'), 'renamed native');
      await click(buttonNamed(view.container, '保存'));
      assert.equal(f.calls.save.at(-1)[1].title, 'renamed native', 'a native workspace has no plugin record and is renamed natively');
    } finally { await view.unmount(); }
  });

  test('cancel settles without saving, and a missing directory picker removes the add action', async () => {
    const f = fixture();
    f.directoryFlow.set(false);
    const view = await mount(h(WorkspaceEditDialog, f.props));
    try {
      const root = view.container;
      assert.equal(buttonNamed(root, '添加文件夹'), undefined, 'no add action without a directory picker');
      await click(buttonNamed(root, '取消'));
      assert.equal(f.calls.settle, 1);
      assert.equal(f.calls.save.length, 0);
    } finally { await view.unmount(); }
  });

  test('the plugin shadows the native edit-project overlay and can follow a late native registration', async () => {
    const f = fixture();
    const nativeEntry = { options: { id: 'workspace.edit-project' }, module: '@deepseek-ai/dsh-client-ui-workspace', component: () => null, inject: () => f.native };
    const entries = [nativeEntry];
    const listeners = new Set();
    let registered = null;
    const slots = {
      inject(name, callback) { assert.equal(name, 'shell.overlay'); return callback(); },
      entries(name) { return name === 'shell.overlay' ? entries : []; },
      subscribe(name, listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      register(options, component) { registered = { options, component }; return () => { registered = null; }; },
    };
    installWorkspaceEdit({ slots, workspaces: { list: f.workspaces } }, { modeFor: f.props.modeFor, modeStore: f.props.modeStore, workspaceFor: id => id === 'w-host' ? { id: 'plugin-host' } : undefined });
    assert.equal(registered.options.name, 'shell.overlay');
    assert.equal(registered.options.id, 'workspace.edit-project');
    assert.equal(registered.options.priority, -100);
    assert.equal(registered.component !== nativeEntry.component, true);
    const injected = registered.options.inject();
    assert.equal(injected.native, f.native);
    assert.equal(injected.workspaces, f.workspaces);
    const originalFetch = globalThis.fetch;
    const requests = [];
    globalThis.fetch = async (url, init) => { requests.push([String(url), JSON.parse(init.body)]); return { ok: true, status: 200, json: async () => ({ ok: true }) }; };
    try {
      await injected.updateTitle('w-host', 'renamed');
      assert.match(requests[0][0], /\/api\/updateWorkspace$/);
      assert.deepEqual(requests[0][1], { id: 'plugin-host', title: 'renamed' });
      await assert.rejects(injected.updateTitle('missing', 'x'), /Workspace not found/);
      globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: false, error: { message: 'refused' } }) });
      await assert.rejects(injected.updateTitle('w-host', 'x'), /refused/);
    } finally { globalThis.fetch = originalFetch; }

    entries.length = 0; registered = null;
    installWorkspaceEdit({ slots, workspaces: { list: f.workspaces } }, { modeFor: f.props.modeFor, modeStore: f.props.modeStore });
    assert.equal(registered, null, 'nothing is shadowed before the native dialog exists');
    entries.push(nativeEntry);
    for (const listener of [...listeners]) listener();
    assert.equal(registered.options.id, 'workspace.edit-project');
  });

  test('the installer disposes its shadow, survives a refused registration, and falls back if rendering throws', async () => {
    const f = fixture();
    const nativeEntry = { options: { id: 'workspace.edit-project' }, module: '@deepseek-ai/dsh-client-ui-workspace', component: () => null, inject: () => f.native };
    const entries = [nativeEntry];
    const listeners = new Set();
    let registered = null;
    let cleanup = null;
    const slots = {
      inject(name, callback) { cleanup = callback(); },
      entries(name) { return name === 'shell.overlay' ? entries : []; },
      subscribe(name, listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      register(options, component) { registered = { options, component }; return () => { registered = null; }; },
    };
    installWorkspaceEdit({ slots, workspaces: { list: f.workspaces } }, { modeFor: f.props.modeFor, modeStore: f.props.modeStore });
    assert.equal(registered.options.id, 'workspace.edit-project');
    cleanup();
    assert.equal(registered, null, 'the plugin lifetime disposes the shadow');
    assert.equal(listeners.size, 0, 'and its slot subscription');

    let subscribeCalls = 0;
    const refusing = {
      inject(name, callback) { callback(); },
      entries(name) { return name === 'shell.overlay' ? entries : []; },
      subscribe() { subscribeCalls++; return () => {}; },
      register() { throw new Error('refused'); },
    };
    const warn = console.warn; console.warn = () => {};
    try {
      assert.doesNotThrow(() => installWorkspaceEdit({ slots: refusing, workspaces: { list: f.workspaces } }, { modeFor: f.props.modeFor, modeStore: f.props.modeStore }));
    } finally { console.warn = warn; }
    assert.equal(subscribeCalls, 0, 'a refused registration leaves the native dialog in place');

    const broken = { hooks: { editProjectRequest: f.request }, saveProject: async () => {}, settleEditProject: () => {} };
    const brokenEntry = { options: { id: 'workspace.edit-project' }, module: '@deepseek-ai/dsh-client-ui-workspace', component: () => null, inject: () => broken };
    const brokenEntries = [brokenEntry];
    let brokenCleanup = null;
    const brokenSlots = {
      inject(name, callback) { brokenCleanup = callback(); },
      entries(name) { return name === 'shell.overlay' ? brokenEntries : []; },
      subscribe() { return () => {}; },
      register(options, component) { registered = { options, component }; return () => { registered = null; }; },
    };
    installWorkspaceEdit({ slots: brokenSlots, workspaces: { list: f.workspaces } }, { modeFor: f.props.modeFor, modeStore: f.props.modeStore });
    const props = { ...registered.options.inject(), useRemoteAccess: () => true, renderFactorySlot: () => null };
    const error = console.error; const warning = console.warn; console.error = () => {}; console.warn = () => {};
    const view = await mount(h(registered.component, props));
    try {
      assert.equal(registered, null, 'a render failure disposes the shadow so the native dialog can return');
    } finally {
      await view.unmount();
      console.error = error; console.warn = warning;
      brokenCleanup?.();
    }
  });
}
