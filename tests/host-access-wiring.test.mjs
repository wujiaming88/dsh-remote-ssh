// The Host exposes search, the Git view, port forwards and the terminal launcher as thin routes, and ends them with itself.
// Runs against the installed DSH runtime, as the other Host contracts do.
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('host-access-wiring.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, realpath, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { isAccepted } from '../src/client/api.js';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
if (installed) registerHooks({ resolve(specifier, context, next) {
  return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
} });
const [cordis, sessionModule, fsModule, configModule, hostModule] = installed ? await Promise.all([
  import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-session-store'), import('@deepseek-ai/dsh-fs-local'), import('../lib/config.js'), import('../lib/index.js')
]) : [];
const projectionModule = installed ? await import('@deepseek-ai/dsh-session-projection') : null;
const installedRequire = installed ? createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json')) : null;
const nativeListModule = installed ? await import(pathToFileURL(join(dirname(installedRequire.resolve('@deepseek-ai/dsh-api-session-controller/package.json')), 'lib/types/list.js')).href) : null;
// What the Host's turn recorder needs of a real Session store.
async function nativeProjections(root) {
  await root.plugin((await import('@deepseek-ai/dsh-session-data-persisted')).PersistedSessionDataService); await root.plugin(projectionModule.SessionProjectionRegistry);
  // The app's session query, which registers the Session-list metadata projection the list and the Host read (DSH 0.3.0).
  await root.plugin((await import('@deepseek-ai/dsh-session-query')).SessionQueryEngine);
  const list = new nativeListModule.ApiSessionList({ sessionProjections: root.sessionProjections, sessionQuery: root.sessionQuery, agents: { get: () => undefined },
    attachments: { imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 1, maxMessageImageBytes: 1024, maxImagePixels: 1, maxImageDimension: 1, mediaTypes: ['image/png'] } }, logger: root.logger }, 5);
  await list.initialize(); return list;
}

const profile = { id: 'p1', name: 'box', host: '10.0.0.5', user: 'me', port: 22, authMethod: 'kerberos', remoteRoot: '~' };
const dataDirectory = directory => join(directory, 'data', 'remote-acp', 'v3');

async function fixture() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'dsh-access-')));
  const mirror = join(directory, 'workspaces', 'w1'); await mkdir(mirror, { recursive: true });
  const root = new cordis.Context(); await root.plugin(sessionModule.SessionStore);
  await nativeProjections(root);
  await root.plugin(fsModule.LocalFileSystem, { cwd: directory });
  const raw = { schemaVersion: 3, profiles: [profile], workspacesV3: [{ id: 'w1', profileId: 'p1', title: 'remote', remotePath: '~/proj', mirrorPath: mirror, shellWorkspaceId: 'native-w1', worktree: { owned: false } }] };
  const config = configModule.Config(raw);
  root.provide('profileContext', { dir: directory });
  root.provide('attachments', { admitPromptContent: async parts => parts });
  root.provide('sessionController', { resolveAgent: async () => ({ agent: { session: null } }) });
  root.provide('workspaceRegistry', { archivedSessionIds: [], get: () => null, create: async (path, title) => ({ id: 'new-native', path: path, title, setTitle: async () => {} }), delete: async () => true });
  root.provide('configEditor', { edit: async (_entry, change) => { const next = change(raw); Object.assign(raw, next); const refs = configModule.Config(next); for (const key of Object.keys(refs)) config[key] = refs[key]; } });
  const controller = { config: { shellCandidates: ['zsh'] } };
  root.provide('terminalController', controller);
  const pluginContext = root.extend({ fiber: Object.assign(Object.create(root.fiber), { entry: { id: 'offline-entry' } }) });
  const ran = [], spawned = [];
  const host = await hostModule.createHost(pluginContext, config, {
    runtimeFactory: () => ({ list: () => [], get: () => null, store: { get: () => null, list: () => [] }, shutdownSession: async () => {}, detachTransports: async () => {}, shutdown: async () => {} }),
    sshFactory: () => ({ run: async (target, command) => { ran.push({ target, command }); return { ok: true, exitCode: 0, stdout: '', stderr: '' }; }, shutdown() {} }),
    sleepInhibitorFactory: () => ({ update() {}, dispose() {}, get active() { return false; } }),
    kerberosManagerFactory: () => ({ state: () => ({ enabled: false, managed: false, supported: true, phase: 'disabled' }), update: async () => {}, beforeSsh: async () => ({ enabled: false }), dispose() {} }),
    // A stand-in for the process a forward starts: the routes are followed without opening a port.
    forwardSpawn: (file, args) => { const child = new EventEmitter(); child.stderr = new PassThrough(); spawned.push({ file, args }); setImmediate(() => { child.stderr.write('bind: Address already in use\n'); child.emit('exit', 255, null); }); return child; },
  });
  return { directory, mirror, controller, ran, spawned, host, async close() { await host.dispose(); await root.fiber.dispose(); } };
}

if (!installed) {
  test('host access routes are wired as the Host contracts say, on the installed DSH runtime', () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 60000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  test('search and the Git view are routes of their own, and run nothing on a host for a Session that is no remote workspace', async () => {
    const f = await fixture(); try {
      // What the Host does on its own when it starts is not these routes' doing.
      const baseline = f.ran.length;
      assert.equal(f.host.api.workspaceSearch, f.host.search.search); assert.equal(f.host.api.gitStatus, f.host.git.status); assert.equal(f.host.api.gitFile, f.host.git.file);
      for (const method of ['workspaceSearch', 'gitStatus']) await assert.rejects(f.host.api[method]({ sessionId: 'no-such-session', query: 'x' }), error => typeof error.code === 'string');
      await assert.rejects(f.host.api.gitFile({ sessionId: 'no-such-session', path: 'a.txt' }), error => typeof error.code === 'string');
      assert.deepEqual(f.ran.slice(baseline).map(call => call.command.slice(0, 80)), [], 'a Session that cannot be bound to a remote workspace sends nothing to any host');
    } finally { await f.close(); }
  });

  test('port forwards are routes: saved, started as a process of their own, reported by what that process did, ended with the Host', async () => {
    const f = await fixture(); try {
      assert.deepEqual(await f.host.api.listForwards(), { ok: true, forwards: [], warning: '' });
      // Every answer is one the client's `api()` accepts — the first version of the terminal and forward answers was not, and read as `HTTP 200` failures in the app.
      const saved = await f.host.api.setForward({ profileId: 'p1', direction: 'local', listenPort: 3000, targetPort: 4000 });
      assert.equal(isAccepted(saved), true, 'setForward'); assert.equal(saved.state, 'stopped');
      await assert.rejects(f.host.api.setForward({ profileId: 'p1', direction: 'reverse', listenPort: 8080, targetPort: 80 }), { code: 'confirmation_required' });
      const started = await f.host.api.startForward({ id: saved.id });
      assert.equal(isAccepted(started), true, 'startForward'); assert.equal(started.state, 'exited'); assert.equal(started.exitCode, 255); assert.equal(started.error, 'bind: Address already in use');
      assert.equal(f.spawned.length, 1); assert.equal(f.spawned[0].file, 'ssh'); assert.ok(f.spawned[0].args.includes('127.0.0.1:3000:127.0.0.1:4000'));
      const listed = await f.host.api.listForwards(); assert.deepEqual(listed.forwards.map(forward => [forward.state, forward.exitCode]), [['exited', 255]]);
      await assert.rejects(f.host.api.startForward({ id: '00000000-0000-4000-8000-000000000000' }), { code: 'forward_not_found' });
      const stopped = await f.host.api.stopForward({ id: saved.id }); assert.equal(isAccepted(stopped), true, 'stopForward'); assert.equal(stopped.state, 'exited');
      assert.equal(isAccepted(await f.host.api.removeForward({ id: saved.id })), true, 'removeForward'); assert.equal((await f.host.api.removeForward({ id: '00000000-0000-4000-8000-000000000000' })).removed, false);
      assert.equal((await f.host.api.listForwards()).forwards.length, 0);
      assert.equal(JSON.parse(await readFile(join(dataDirectory(f.directory), 'forwards.json'), 'utf8')).forwards.length, 0, 'the saved list follows');
    } finally { await f.close(); }
  });

  test('the terminal launcher is offered to the terminal controller, follows a saved change of the connection, and is withdrawn with the Host', async () => {
    const f = await fixture(); try {
      const launcher = f.host.terminal.launcher;
      assert.deepEqual(f.controller.config.shellCandidates, ['zsh', launcher], "offered after the person's own shells, once");
      assert.match(await readFile(launcher, 'utf8'), /^#!\/bin\/bash\n/);
      const file = join(dataDirectory(f.directory), 'terminal', 'workspace-w1.sh');
      const before = await readFile(file, 'utf8');
      // Each ssh argument on its own, quoted; the remote directory inside the command, quoted in turn.
      assert.ok(before.includes("'--' 'me@10.0.0.5' 'if cd -- ~/'\\''proj'\\'' 2>/dev/null;") && before.includes("'-o' 'BatchMode=yes' -") === false && before.includes("'BatchMode=yes'"), before);
      const terminal = await f.host.api.remoteTerminal(); assert.equal(isAccepted(terminal), true, 'remoteTerminal'); assert.equal(terminal.installed, true); assert.equal(terminal.launcher, f.host.terminal.status().launcher);
      // A connection's host cannot change once saved; a workspace registered through the route the settings page uses is followed by a file of its own.
      const created = await f.host.api.createRemoteWorkspace({ profileId: 'p1', remotePath: '~/other', title: 'other' });
      assert.equal(created.ok, true);
      // The files are brought in line after the change has been saved; wait for that, briefly.
      const expected = 'workspace-' + created.mirrorPath.split('/').pop() + '.sh';
      for (let wait = 0; wait < 100 && !(await readdir(join(dataDirectory(f.directory), 'terminal'))).includes(expected); wait++) await new Promise(resolve => setTimeout(resolve, 20));
      const files = (await readdir(join(dataDirectory(f.directory), 'terminal'))).sort();
      assert.deepEqual(files, ['remote-ssh', 'workspace-' + created.mirrorPath.split('/').pop() + '.sh', 'workspace-w1.sh']);
      const other = await readFile(join(dataDirectory(f.directory), 'terminal', 'workspace-' + created.mirrorPath.split('/').pop() + '.sh'), 'utf8');
      assert.ok(other.includes("'me@10.0.0.5' 'if cd -- ~/'\\''other'\\'' 2>/dev/null;"), other);
    } finally { await f.close(); }
    assert.deepEqual(f.controller.config.shellCandidates, ['zsh'], 'no longer offered once the Host is gone');
    assert.deepEqual(await readdir(join(dataDirectory(f.directory), 'terminal')).catch(() => []), [], 'and nothing of it is left behind');
  });
}
