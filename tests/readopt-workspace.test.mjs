// The plugin removed by the application's plugin manager and installed again, then a conversation of a managed remote workspace
// entered again, on the installed DSH runtime with the application's real workspace registry, session controller and Session store.
//
// Why this file exists. Installed as 3.0.0-rc.140 on DSH 0.3.0-rc.1, after the plugin had been removed and installed again, the owner
// entered a conversation of a managed remote workspace and saw 「无法读取远端会话配置 / This managed remote workspace was
// unregistered; it is not a local workspace / [重试]」 (`workspace_removed`). The plugin keeps the list of its managed workspaces in
// its own configuration, which the removal took away; its data directory (the mirror folders, the bindings of every conversation and
// the conversations themselves) stayed, and the application's registry kept the four folders as workspaces with their conversations.
//
// What is stood in here: the remote Agent (an ACP connection that records what it is asked), the access policy, the profile's config
// editor (it keeps in memory what the Host saves), the Web server (it keeps the routes), the owner's admission and three gateway
// faces of the application's session controller. Everything else is the application's own: its workspace registry and store, its
// session controller, its Session store and loader, its projections and its Agent loop.
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('readopt-workspace.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

// Under the application's own Electron the cases below run themselves; under any other Node this file only starts them there.
const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
if (!installed) {
  test('a managed remote workspace is taken up again after the plugin was removed and installed again, on the installed DSH runtime', () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 240000 });
    assert.equal(result.status, 0, result.stdout + result.stderr); process.stdout.write(result.stdout);
  });
} else {
const HTTP_BASE = '/remote-ssh/v3';

async function world() {
  registerHooks({ resolve(specifier, context, next) {
    return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
  } });
  const [cordis, sessionModule, dataModule, projectionModule, cacheModule, storage, storageJson, storageDomain, persistence, workspaceModule, agentModule, agentLoopModule, queryModule, titleModule, attachmentModule, fsModule, controllerModule, hostModule, acpModule, configModule] = await Promise.all([
    import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-session-store'), import('@deepseek-ai/dsh-session-data-persisted'), import('@deepseek-ai/dsh-session-projection'), import('@deepseek-ai/dsh-session-projection-cache'),
    import('@deepseek-ai/dsh-storage'), import('@deepseek-ai/dsh-storage-json'), import('@deepseek-ai/dsh-storage-domain'), import('@deepseek-ai/dsh-session-persistence-jsonl'),
    import('@deepseek-ai/dsh-workspace'), import('@deepseek-ai/dsh-agent'), import('@deepseek-ai/dsh-agent-loop'), import('@deepseek-ai/dsh-session-query'), import('@deepseek-ai/dsh-session-title'),
    import('@deepseek-ai/dsh-attachment-local'), import('@deepseek-ai/dsh-fs-local'), import('@deepseek-ai/dsh-api-session-controller'),
    import('../lib/index.js'), import('../lib/acp.js'), import('../lib/config.js'),
  ]);
  const { WorkspaceRegistry } = workspaceModule, { AgentRegistry } = agentModule, { AgentLoop } = agentLoopModule;
  const { SessionQueryEngine } = queryModule, { SessionTitleService } = titleModule;
  const { LocalAttachmentStore } = attachmentModule, { LocalFileSystem } = fsModule;
  const profile = { id: 'p1', name: 'fixture', host: 'example.invalid', user: 'fixture', port: 22, authMethod: 'key', keyPath: '', proxyJump: '', remoteRoot: '~' };

  /** The remote Agent's ACP connection: what it is asked and what it answers, one connection per start. */
  function agent() {
    const connections = [];
    const connect = () => {
      const calls = { prompts: [], closes: 0 }, gates = [], sessionId = 'remote-' + (connections.length + 1);
      connections.push({ calls, gates, sessionId });
      return { adapter: { pid: 1 },
        ready: Promise.resolve({ sessionId, protocolCwd: '/remote/repo', initialize: { agentCapabilities: { sessionCapabilities: { fork: {}, title: {} }, promptCapabilities: { image: true, audio: true, embeddedContext: true } }, _meta: { steering: { supported: true, priorities: ['now', 'later'] } } },
          sessionResponse: { modes: { currentModeId: 'plan', availableModes: ['default', 'plan'].map(id => ({ id, name: id })) }, configOptions: [] } }),
        prompt(blocks) { calls.prompts.push(blocks); const gate = Promise.withResolvers(); gates.push(gate); return gate.promise; },
        async steer() { return { outcome: 'injected' }; }, async setMode(id) { return { currentModeId: id }; }, async setConfig() { return { configOptions: [] }; },
        async cancel() { gates.at(-1)?.resolve({ stopReason: 'cancelled', response: { stopReason: 'cancelled' } }); return true; },
        async setTitle(title) { return { title }; }, async loadSession() { return {}; }, async dispose() {}, async close() { calls.closes++; } };
    };
    return { connections, connect, latest: () => connections.at(-1) };
  }

  /**
   * One start of the Host over one data directory, with the configuration the profile gives the plugin at that start.
   * `raw` is what the profile would have saved: the plugin's configuration editor keeps it in memory.
   */
  async function start(dir, raw) {
    const root = new cordis.Context(), routes = new Map(), saves = [];
    root.provide('webServer', { protocol: 'http:', port: 45678, register: route => { routes.set(route.path, route); return () => routes.delete(route.path); } });
    root.provide('connection', { admit: () => ({ peer: { principal: { kind: 'owner' } } }) });
    root.provide('connection:authentication', { register: () => () => {}, authenticate: () => undefined });
    await root.plugin(sessionModule.SessionStore); await root.plugin(dataModule.PersistedSessionDataService); await root.plugin(projectionModule.SessionProjectionRegistry);
    await root.plugin(persistence, { root: join(dir, 'native-logs'), compression: 'none' });
    await root.plugin(storage.Storage); await root.plugin(storageJson, { root: join(dir, 'native-storage') }); await root.plugin(storageDomain, { backend: 'json' });
    await root.plugin(cacheModule.SessionProjectionCache, { writeEveryEvents: 1000, writeIntervalMs: 60000 });
    await root.plugin(WorkspaceRegistry);
    root.provide('llm', { stream() { throw Error('The native model must never run in a remote conversation'); } }); root.provide('tools', { list: () => [], register: () => () => {} }); root.provide('systemPrompt', { variable: () => () => {} });
    await root.plugin(AgentRegistry); await root.plugin(AgentLoop, { maxParallelToolCalls: 1 });
    await root.plugin(SessionQueryEngine); await root.plugin(SessionTitleService, { fallbackMaxWords: 5, fallbackMaxBytes: 100, maxTitleBytes: 200 });
    await root.plugin(LocalAttachmentStore, { dshHome: dir }); await root.plugin(LocalFileSystem, { cwd: dir });
    const config = configModule.Config(raw);
    root.provide('profileContext', { dir }); root.provide('configEditor', { edit: async (_entry, change) => { saves.push('edit'); const next = change(raw); Object.assign(raw, next); const refs = configModule.Config(next); for (const key of Object.keys(refs)) config[key] = refs[key]; } });
    root.provide('remoteAccess', { decide: () => ({ kind: 'allow' }) });
    root.provide('agentDefaultModel', {}); root.provide('typertGateway', {}); root.provide('typert', { resources: { register() {} }, lookups: { configure() {} }, contexts: { configureHost() {} } });
    root.provide('fileUploads', { registerAgentResolver() { return () => {}; } });
    await root.plugin(controllerModule.default);
    const agentSide = agent();
    const runtime = acpModule.createAcpRuntime({ store: new acpModule.AcpStore({ storePath: join(dir, 'data', 'remote-acp', 'v3', 'sessions.json') }), connectImpl: agentSide.connect, startTimeoutMs: 5000, getProfile: () => profile });
    runtime.probeRemote = async () => ({ cwd: '/remote/repo', ok: true });
    const replacements = { runtimeFactory: () => runtime, sshFactory: () => ({ run: async () => ({ ok: false, exitCode: 1, stdout: '', stderr: 'none' }), open() { throw Error('none'); }, shutdown() {} }),
      sleepInhibitorFactory: () => ({ update() {}, dispose() {}, get active() { return false; } }),
      kerberosManagerFactory: () => ({ state: () => ({ enabled: false, managed: false, supported: true, phase: 'disabled', credential: 'unknown' }), update: async () => {}, beforeSsh: async () => ({}), dispose() {} }) };
    // The profile's loader gives a plugin its entry; a test gives it the same mark before the Host reads it.
    const plugin = await root.plugin({ name: 'fixture-remote-ssh-host', inject: hostModule.inject, apply(ctx) { Object.defineProperty(ctx.fiber, 'entry', { value: { id: 'fixture-entry' }, configurable: true }); return hostModule.apply(ctx, config, replacements); } });
    const post = async (method, body) => {
      const request = Readable.from([Buffer.from(JSON.stringify(body ?? {}))]); Object.assign(request, { method: 'POST', url: HTTP_BASE + '/api/' + method, headers: { 'x-requested-with': 'XMLHttpRequest' }, aborted: false });
      class Answer extends EventEmitter {
        constructor() { super(); this.writes = []; this.status = null; this.headers = null; this.headersSent = false; this.destroyed = false; }
        writeHead(status, values) { this.status = status; this.headers = values; this.headersSent = true; }
        write(chunk) { this.writes.push(Buffer.from(chunk)); return true; }
        get closed() { return this.destroyed; }
        end(data) { if (data !== undefined && data !== null) this.write(data); this.ended = true; }
        destroy() { this.destroyed = true; this.emit('close'); }
        get payload() { return this.headers?.['content-type']?.startsWith('application/json') ? JSON.parse(Buffer.concat(this.writes).toString('utf8')) : null; }
      }
      const response = new Answer(); await routes.get(HTTP_BASE + '/api').handler(request, response); return { status: response.status, ...response.payload };
    };
    const stateDir = join(dir, 'data', 'remote-acp', 'v3');
    const withPath = path => root.workspaceRegistry.list().filter(ws => root.workspaceRegistry.environments.mainDirectory(ws.defaultEnvironmentId) === path).map(ws => ws.id);
    return { root, post, plugin, agent: agentSide, saves, raw, withPath, stateDir };
  }
  return { start, untilReady, profile };
}
const untilReady = async (f, id) => { const end = Date.now() + 5000; while ((await f.post('acpList', { dshSessionId: id })).sessions[0]?.status !== 'ready') { if (Date.now() > end) throw Error('the remote turn did not end'); await new Promise(resolve => setTimeout(resolve, 10)); } };
/** What one installation leaves behind when the plugin is removed by the plugin manager. */
async function installation(t, afterConversation = () => {}) {
  const w = await world().catch(e => { if (e.skip) { t.skip(e.message); return null; } throw e; }); if (!w) return null;
  const { start, profile } = w;
  const data = realpathSync(mkdtempSync(join(tmpdir(), 'readopt-workspace-')));
  t.after(() => rmSync(data, { recursive: true, force: true }));
  const stateDir = join(data, 'data', 'remote-acp', 'v3');
  const first = await start(data, { schemaVersion: 3, profiles: [profile], workspacesV3: [] });
  const created = await first.post('createRemoteWorkspace', { profileId: profile.id, remotePath: '/remote/repo', title: 'devbox' });
  assert.equal(created.ok, true, 'the workspace is made');
  const mirror = created.mirrorPath;
  assert.ok(mirror.startsWith(join(stateDir, 'workspaces')), 'the mirror folder lies among the plugin\'s managed workspaces');
  const id = (await first.root.sessionController.commands.create({ workspaceId: created.workspaceId })).sessionId;
  assert.equal((await first.post('selectSessionBackend', { sessionId: id, backend: { type: 'claude', permission: 'plan' } })).ok, true);
  const started = await first.post('acpStart', { dshSessionId: id }); assert.equal(started.ok, true, 'the remote Agent starts');
  await first.post('acpQueue', { id: started.session.id, dshSessionId: id, text: 'remote work', requestId: 'r1', references: [] });
  first.agent.latest().gates.at(-1).resolve({ stopReason: 'end_turn' }); await untilReady(first, id);
  first.created = created; first.mirror = mirror;
  await afterConversation(first);
  // The plugin is removed by the plugin manager: its Host is disposed, the application goes on, then it is stopped too.
  await first.plugin.dispose();
  if (first.raw.workspacesV3.some(w => w.id === created.workspace.id)) assert.deepEqual(first.withPath(mirror), [created.workspace.shellWorkspaceId], 'removing the plugin leaves the workspace in the application\'s registry, with its conversation');
  await first.root.fiber.dispose();
  // The plugin keeps its conversation records in the v4 layout: an index and one file per Session beside the bindings.
  // Every file under the state directory is compared except two things that are not records of the
  // conversation: the terminal launchers, which each start rebuilds from the configuration and the
  // removal takes away, and the turn ledger's bare `through` watermark, a scan bookmark that moves
  // when a later read finds events a earlier one had not seen on disk yet.
  const files = dir => readdirSync(dir).sort().flatMap(name => { const path = join(dir, name); return statSync(path).isDirectory() ? files(path) : [path]; });
  const record = path => /\.turns(?:-v\d+)?$/.test(path) ? readFileSync(path, 'utf8').split('\n').filter(line => line && !/^\{"through":\d+\}$/.test(line)).join('\n') : readFileSync(path);
  const store = () => { const snapshot = Object.fromEntries(files(stateDir).filter(path => relative(stateDir, path) !== 'terminal' && !relative(stateDir, path).startsWith('terminal/')).map(path => [relative(stateDir, path), record(path)])); return { ...snapshot, bindings: snapshot['bindings.json'] }; };
  return { ...w, data, stateDir, start, id, mirror, workspaceId: created.workspace.id, shellId: created.workspace.shellWorkspaceId, saved: structuredClone(first.raw), store, stored: store() };
}

test('A profile that never had the plugin removed: the next start changes nothing', { timeout: 240000 }, async t => {
  const f = await installation(t); if (!f) return;
  const again = await f.start(f.data, f.saved);
  const answer = await again.post('sessionBackend', { sessionId: f.id });
  assert.equal(answer.status, 200); assert.equal(answer.remote, true); assert.equal(answer.workspace?.id, f.workspaceId);
  assert.deepEqual(again.withPath(f.mirror), [f.shellId], 'the application\'s registry holds the workspace once'); assert.deepEqual(again.raw, f.saved, 'nothing is saved'); assert.equal(again.saves.length, 0);
  assert.deepEqual(f.store(), f.stored, 'no record of the conversation is changed');
  await again.root.fiber.dispose();
});

test('a shared mirror is not membership and environment edits cannot redirect SSH', async t => {
  const f = await installation(t); if (!f) return;
  const again = await f.start(f.data, f.saved), { root } = again;
  try {
    const other = await root.workspaceRegistry.create(f.data);
    await root.workspaceRegistry.environments.setResources(other.defaultEnvironmentId, [{ kind: 'dir', path: f.mirror }]);
    const foreign = (await root.sessionController.commands.create({ workspaceId: other.id })).sessionId;
    assert.equal((await again.post('sessionBackend', { sessionId: foreign })).remote, false);
    const owned = root.workspaceRegistry.get(f.shellId);
    await owned.detachSession(f.id);
    assert.equal((await again.post('sessionBackend', { sessionId: f.id })).error.code, 'binding_mismatch');
    await owned.attachSession(f.id);
    await root.workspaceRegistry.archiveSession(f.id);
    const archived = await again.post('sessionBackend', { sessionId: f.id });
    assert.equal(archived.remote, true); assert.equal(archived.archived, true);
    await root.workspaceRegistry.environments.setResources(owned.defaultEnvironmentId, [{ kind: 'dir', path: f.data }]);
    assert.equal((await again.post('sessionBackend', { sessionId: f.id })).error.code, 'workspace_environment_changed');
  } finally { await root.fiber.dispose(); }
});

test('Installed again with its profile: the workspace is taken up again at the start, once, and its conversation resumes', { timeout: 240000 }, async t => {
  const f = await installation(t); if (!f) return;
  const again = await f.start(f.data, { schemaVersion: 3, profiles: [f.profile], workspacesV3: [] });
  const taken = again.raw.workspacesV3;
  assert.equal(taken.length, 1, 'the new configuration, which named no workspace, holds the workspace again after the start');
  assert.deepEqual(Object.keys(taken[0]).sort(), ['id', 'mirrorPath', 'profileId', 'remotePath', 'shellWorkspaceId', 'title'].sort());
  assert.deepEqual([taken[0].id, taken[0].profileId, taken[0].remotePath, taken[0].title, taken[0].mirrorPath, taken[0].shellWorkspaceId], [f.workspaceId, f.profile.id, '/remote/repo', 'devbox', f.mirror, f.shellId]);
  assert.equal(again.saves.length, 1, 'saved once, at the start');
  const answer = await again.post('sessionBackend', { sessionId: f.id });
  assert.equal(answer.status, 200); assert.equal(answer.remote, true); assert.equal(answer.workspace?.id, f.workspaceId); assert.equal(again.saves.length, 1, 'asking about the conversation saves nothing more');
  assert.deepEqual(again.withPath(f.mirror), [f.shellId], 'nothing is duplicated in the application\'s list of workspaces');
  assert.deepEqual(f.store(), f.stored, 'the take-up itself changes no record of the conversation');
  const listed = await again.post('acpList', { dshSessionId: f.id }); assert.equal(listed.sessions?.length, 1, 'the conversation is listed');
  const resumed = await again.post('acpStart', { dshSessionId: f.id }); assert.equal(resumed.ok, true, 'the remote Agent resumes'); assert.equal(resumed.session?.id, listed.sessions[0].id);
  assert.deepEqual(f.store().bindings, f.stored.bindings, 'resuming changes no binding');
  await again.root.fiber.dispose();
});

test('Installed again without the SSH profile: the conversation is said to belong to a known remote workspace whose profile is missing, not to an unregistered one', { timeout: 240000 }, async t => {
  const f = await installation(t); if (!f) return;
  const again = await f.start(f.data, { schemaVersion: 3, profiles: [], workspacesV3: [] });
  assert.equal(again.raw.workspacesV3.length, 1, 'the workspace is taken up again all the same');
  const answer = await again.post('sessionBackend', { sessionId: f.id });
  assert.equal(answer.status, 400); assert.equal(answer.error?.code, 'workspace_profile_missing');
  assert.match(answer.error?.message, /remote workspace \(devbox\).*SSH profile it ran with is no longer configured.*conversations are kept/);
  assert.deepEqual(again.withPath(f.mirror), [f.shellId]); assert.deepEqual(f.store(), f.stored);
  await again.root.fiber.dispose();
});

test('A managed folder that the plugin\'s own store does not know, and a workspace the owner removed through the plugin, are still refused as unregistered', { timeout: 240000 }, async t => {
  const f = await installation(t, async first => {
    // The owner removes the workspace through the plugin's own route while it is configured: the application's registry drops it.
    const removed = await first.post('deleteWorkspace', { id: first.created.workspace.id }); assert.equal(removed.ok, true, JSON.stringify(removed));
    assert.deepEqual(first.withPath(first.mirror), [], 'the application\'s registry no longer holds the folder');
    assert.match(readFileSync(join(first.mirror, '.remote-ssh-unregistered'), 'utf8'), /"workspaceId":"[0-9a-f-]+"/, 'the plugin leaves its mark in the folder');
  }); if (!f) return;
  const later = await f.start(f.data, { schemaVersion: 3, profiles: [f.profile], workspacesV3: [] });
  assert.equal(later.raw.workspacesV3.length, 0, 'a workspace the owner removed is not taken up again');
  const still = await later.post('sessionBackend', { sessionId: f.id });
  assert.equal(still.status, 400); assert.equal(still.error?.code, 'workspace_removed');
  const unknown = join(f.stateDir, 'workspaces', randomUUID()); mkdirSync(unknown);
  const stranger = (await later.root.sessionController.commands.create({ cwd: unknown })).sessionId;
  const refused = await later.post('sessionBackend', { sessionId: stranger });
  assert.equal(refused.status, 400); assert.equal(refused.error?.code, 'workspace_removed');
  assert.equal(later.saves.length, 0);
  await later.root.fiber.dispose();
});
}
