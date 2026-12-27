import { mountNativeWorkspaces } from './helpers/native-workspaces.mjs';
// The overview page's two reads, through the plugin's Host itself (lib/index.js): that the whole picture is answered
// from what the Host holds, and that a host's resources are refused — not read — when no connection stands for it.
// The Host is started as the modern Host tests start it (tests/modern-host.test.mjs), against the installed DSH
// runtime, with a Session runtime of fixtures: nothing here reaches a remote host.
//
// Under plain node this file re-runs itself under the DSH's Electron (ELECTRON_RUN_AS_NODE=1, DSH_INSTALL_DIR set), as
// the app runs the Host; DSH_NODE_EXECUTABLE names that Electron.
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('overview-host.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
if (installed) registerHooks({ resolve(specifier, context, next) {
  return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
} });
const modules = installed ? await Promise.all([
  import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-session-store'), import('@deepseek-ai/dsh-fs-local'), import('../lib/config.js'), import('../lib/index.js'),
]) : [];
const [cordis, sessionModule, fsModule, configModule, hostModule] = modules;
const projectionModule = installed ? await import('@deepseek-ai/dsh-session-projection') : null;
const installedRequire = installed ? createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json')) : null;
const nativeListModule = installed ? await import(pathToFileURL(join(dirname(installedRequire.resolve('@deepseek-ai/dsh-api-session-controller/package.json')), 'lib/types/list.js')).href) : null;
// The app's own Session projections and query, which the Host requires be present (as tests/modern-host.test.mjs sets them up).
async function nativeProjections(root) {
  await root.plugin((await import('@deepseek-ai/dsh-session-data-persisted')).PersistedSessionDataService); await root.plugin(projectionModule.SessionProjectionRegistry);
  await root.plugin((await import('@deepseek-ai/dsh-session-query')).SessionQueryEngine);
  const list = new nativeListModule.ApiSessionList({ sessionProjections: root.sessionProjections, sessionQuery: root.sessionQuery,
    agents: { get: () => undefined }, attachments: { imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 1, maxMessageImageBytes: 1024, maxImagePixels: 1, maxImageDimension: 1, mediaTypes: ['image/png'] } }, logger: root.logger }, 5, 100);
  await list.initialize(); return list;
}

if (!installed) {
  test('the overview reads execute against the installed DSH runtime', () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 60000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  const profile = { id: 'p1', name: 'fixture', host: 'example.invalid', user: 'fixture', port: 22, authMethod: 'key', keyPath: '', proxyJump: '', remoteRoot: '~' };
  // A Session runtime of fixtures: two Sessions kept, one running and one waiting for a person, and nothing on disk.
  function runtimeFixture({ idleOnly = false } = {}) {
    const saved = new Map();
    const record = (id, status, extra = {}) => ({ recordVersion: 1, id, profileId: 'p1', workspaceId: 'w1', agent: 'claude', cwd: '/mirror', remotePath: '/remote/repo', configuredRemotePath: '/remote/repo',
      remoteRuntimeDir: '/remote/.dsh', agentPath: 'claude', sessionId: 'remote-' + id, dshSessionId: 'dsh-' + id, permission: '', requestedPermission: '', generation: 'g', eventSeq: 0, createdAt: 1, updatedAt: 2,
      config: { model: 'default' }, commands: [], requests: [], status, lifecycle: 'active', ...extra });
    if (!idleOnly) {
      saved.set('acp_running', record('acp_running', 'prompting', { title: 'A running turn', pendingPermissions: [], busy: true, pendingTurns: 1 }));
      saved.set('acp_waiting', record('acp_waiting', 'prompting', { title: 'Waiting', agent: 'codex', agentLabel: 'Codex', pendingPermissions: [{ requestId: 'r1', createdAt: Date.now() - 5000, tool: { title: 'Write' } }], busy: true, pendingTurns: 1 }));
    }
    saved.set('acp_idle', record('acp_idle', 'ready', { title: 'Idle', remoteExecution: { sleeping: true }, status: 'detached', lifecycle: 'detached' }));
    return {
      store: { get: id => saved.get(id), upsert: value => saved.set(value.id, structuredClone(value)), readEvents: () => ({ events: [] }) },
      get: () => undefined, findActive: () => undefined, forkOperation: () => null, detach: async () => {},
      list: args => [...saved.values()].filter(s => !args?.dshSessionId || s.dshSessionId === args.dshSessionId),
      preparationPlan: () => ({}), probeRemote: async () => ({ cwd: '/remote/repo', ok: true }), prepareRemote: async () => ({ ok: true }),
      create: async () => { throw new Error('No Session is started by the overview'); }, resume: async () => { throw new Error('No Session is resumed by the overview'); },
      close: async () => ({ ok: true }), shutdownSession: async () => {}, shutdown: async () => {}, events: () => ({ events: [], cursor: { generation: 'g', seq: 0 }, reset: false, hasMore: false }),
    };
  }
  async function fixture(options = {}) {
    const directory = await mkdtemp(join(tmpdir(), 'overview-remote-host-')); const mirror = join(directory, 'mirror'); await mkdir(mirror);
    const root = new cordis.Context(); await root.plugin(sessionModule.SessionStore);
    await nativeProjections(root);
    await root.plugin(fsModule.LocalFileSystem, { cwd: directory });
    const registry = await mountNativeWorkspaces(root, directory);
    const shell = await registry.create(mirror, 'remote');
    const raw = { schemaVersion: 3, profiles: [profile], workspacesV3: [{ id: 'w1', profileId: 'p1', title: 'remote', remotePath: '/remote/repo', mirrorPath: mirror, shellWorkspaceId: shell.id, backend: { type: 'claude', permission: 'plan' } }] };
    const config = configModule.Config(raw);
    root.provide('profileContext', { dir: directory });
    root.provide('attachments', { admitPromptContent: async parts => parts });
    root.provide('sessionController', { resolveAgent: async id => ({ agent: { session: root.sessions.get(id) } }) });
    root.provide('configEditor', { edit: async () => {} });
    const pluginContext = root.extend({ fiber: Object.assign(Object.create(root.fiber), { entry: { id: 'offline-entry' } }) });
    // The fixture's one host cannot be reached: every command to it fails as ssh fails.
    const ssh = { calls: 0, run: async () => { ssh.calls++; return { ok: false, code: 'ssh_connect_failed', error: 'ssh: connect to host example.invalid port 22: No route to host' }; }, shutdown() {} };
    const host = await hostModule.createHost(pluginContext, config, { runtimeFactory: () => runtimeFixture(options), sshFactory: () => ssh,
      sleepInhibitorFactory: () => ({ update() {}, dispose() {}, get active() { return false; } }),
      kerberosManagerFactory: () => ({ state: () => ({ enabled: false, managed: false, supported: true, phase: 'disabled', credential: 'unknown' }), update: async () => {}, beforeSsh: async () => ({}), dispose() {} }) });
    return { host, ssh, async close() { await host.dispose(); await root.fiber.dispose(); } };
  }

  test('the whole picture comes from what the Host holds: hosts, what runs, the totals — and no command to any host', async t => {
    const { host, ssh, close } = await fixture();
    t.after(close);
    const snapshot = await host.api.overviewSnapshot({ range: '7d' });
    assert.equal(snapshot.ok, true);
    assert.equal(snapshot.range, '7d');
    assert.equal(snapshot.pending, 0, 'nothing is behind: the fixtures keep no journal');
    assert.deepEqual(snapshot.hosts.map(item => [item.id, item.name, item.state, item.sessions]), [['p1', 'fixture', 'online', { running: 1, waiting: 1, idle: 0, sleeping: 1, error: 0 }]], 'a host with a Session running is online without being asked');
    assert.deepEqual(snapshot.hosts[0].latest, { sessionId: 'acp_running', dshSessionId: 'dsh-acp_running', title: 'A running turn' }, 'the newest kept Session: the first of those read at the same moment');
    // A host with a Session running is not asked, by the page or by hand.
    assert.deepEqual(await host.api.overviewHostMetrics({ profileId: 'p1' }), { ok: true, reason: 'busy', metrics: null });
    assert.deepEqual(await host.api.overviewHostMetrics({ profileId: 'p1', refresh: true }), { ok: true, reason: 'busy', metrics: null });
    assert.deepEqual(snapshot.running.map(row => [row.sessionId, row.bucket, row.dshSessionId, row.title, row.waitingFor]), [['acp_running', 'running', 'dsh-acp_running', 'A running turn', null], ['acp_waiting', 'waiting', 'dsh-acp_waiting', 'Waiting', 'Write']]);
    assert.equal('attention' in snapshot, false, 'the removed Needs you list is not in the Host answer');
    assert.equal('attentionCount' in snapshot, false, 'the header count is gone too');
    assert.deepEqual(snapshot.recent, []);
    assert.equal(snapshot.stats.turns, 0, 'no journal, no turn — and that is a count of zero, not a figure made up');
    assert.equal(snapshot.stats.durations, null);
    await assert.rejects(host.api.overviewSnapshot({ range: '30d' }), { code: 'invalid_furnace_range' });
    assert.equal(ssh.calls, 0, 'the picture costs no command');
  });

  test('an idle host is asked for its resources and, when it does not answer, is known as one that cannot be reached; a host that is not known is named', async t => {
    const { host, ssh, close } = await fixture({ idleOnly: true });
    t.after(close);
    assert.deepEqual(await host.api.overviewHostMetrics({ profileId: 'p1' }), { ok: true, reason: 'unreachable', metrics: null, error: 'ssh: connect to host example.invalid port 22: No route to host' }, 'ssh\x27s words are the page\x27s');
    assert.equal(ssh.calls, 1, 'one command, on the plugin\x27s usual terms');
    const snapshot = await host.api.overviewSnapshot({ range: '7d' });
    assert.equal(snapshot.hosts[0].state, 'unreachable', 'and the host stands as unreachable in the picture');
    assert.equal('attention' in snapshot, false, 'an unreachable host no longer adds a Needs you item');
    await assert.rejects(host.api.overviewHostMetrics({ profileId: 'nope' }), { code: 'profile_not_found' });
  });
}
