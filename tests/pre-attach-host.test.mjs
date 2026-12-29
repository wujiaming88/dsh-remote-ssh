import { mountNativeWorkspaces } from './helpers/native-workspaces.mjs';
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('pre-attach-host.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, realpath } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { format } from 'node:util';
import { createNativeSession } from './helpers/native-session.mjs';

// The conversations used most recently, attached in advance by the Host of a remote Session (lib/pre-attach.js and
// its wiring in lib/index.js), as the app loads the plugin: through the plugin's own `apply`, in a scope of a real
// Cordis Context, with the installed DSH's SessionStore and projections — and otherwise what stands in for things is
// what tests/modern-host.test.mjs stands in with: the Session runtime (here one whose links can be held, lost and
// counted) and ssh. What is looked at is which conversations the Host attached, in what order, what it wrote to its
// log, and what it left alone.
//
// Opt in with DSH_NODE_EXECUTABLE, the DSH's own Electron, whose Node runs this against the installed runtime.

const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
if (installed) registerHooks({ resolve(specifier, context, next) {
  return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
} });
const modules = installed ? await Promise.all([
  import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-session-store'), import('@deepseek-ai/dsh-fs-local'),
  import('../lib/config.js'), import('../lib/index.js'), import('../lib/acp.js'), import('../lib/bindings.js')
]) : [];
const [cordis, sessionModule, fsModule, configModule, hostModule, acpModule, bindingModule] = modules;
const projectionModule = installed ? await import('@deepseek-ai/dsh-session-projection') : null;
const installedRequire = installed ? createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json')) : null;
const nativeListModule = installed ? await import(pathToFileURL(join(dirname(installedRequire.resolve('@deepseek-ai/dsh-api-session-controller/package.json')), 'lib/types/list.js')).href) : null;

if (!installed) {
  test('the Host attaches the conversations used most recently once it is ready, and only those it can attach without starting anything', !process.env.DSH_NODE_EXECUTABLE ? { skip: 'needs DSH_NODE_EXECUTABLE (the DSH\'s Electron) and DSH_INSTALL_DIR; see the note at the top of this file' } : {}, () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 120000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const until = async (predicate, what) => { for (const deadline = Date.now() + 5000; !predicate() && Date.now() < deadline;) await tick(); assert.ok(predicate(), what); };
  const hosts = {
    p1: { id: 'p1', name: 'fixture', host: 'example.invalid', user: 'fixture', port: 22, authMethod: 'key', keyPath: '', proxyJump: '', remoteRoot: '~' },
    p2: { id: 'p2', name: 'second', host: 'second.invalid', user: 'fixture', port: 22, authMethod: 'key', keyPath: '', proxyJump: '', remoteRoot: '~' },
  };
  const workspace = (id, profileId, mirror) => ({ id, profileId, title: id, remotePath: '/remote/repo', mirrorPath: mirror, shellWorkspaceId: 'native-' + id, backend: { type: 'claude', permission: 'plan' } });

  // The Session runtime: a record is resumed into a real AcpSession, slowly enough to be seen in progress; a record
  // marked `gone` has lost its owner, as a host reports after a restart. Nothing here can create an owner.
  function runtimeFixture({ hold = null } = {}) {
    const live = new Map(), saved = new Map(), resumed = [], waiting = new Set(); let inFlight = 0, most = 0, created = 0;
    const api = {
      store: { get: id => saved.get(id), upsert: value => saved.set(value.id, structuredClone(value)), list: () => [...saved.values()], readEvents: () => ({ events: [] }) },
      get: id => live.get(id), findActive: sid => [...live.values()].find(session => session.dshSessionId === sid),
      list: args => [...saved.values()].filter(record => !args?.dshSessionId || record.dshSessionId === args.dshSessionId),
      create: async () => { created++; throw new Error('Attaching a conversation must never create an owner'); },
      resume: async (id, options) => {
        const record = saved.get(id);
        if (!record) throw Object.assign(new Error('Fixture record is missing'), { code: 'session_not_found' });
        resumed.push({ id, host: options.profileId, at: Date.now() });
        if (record.gone) { await tick(); throw Object.assign(new Error('The remote owner is gone'), { code: 'remote_broker_lost' }); }
        inFlight++; most = Math.max(most, inFlight);
        await new Promise((resolve, reject) => {
          waiting.add(reject);
          const done = () => { waiting.delete(reject); resolve(); };
          if (hold && hold(id)) hold(id).then(done); else setImmediate(done);
        });
        inFlight--;
        const controller = { ready: Promise.resolve({ sessionId: 'remote-' + id, protocolCwd: '/remote/repo', initialize: { agentCapabilities: {} }, sessionResponse: { modes: { currentModeId: 'plan', availableModes: [{ id: 'plan' }, { id: 'acceptEdits' }] } } }),
          setMode: async () => ({}), prompt: async () => ({ stopReason: 'end_turn' }), steer: async () => ({ outcome: 'injected' }), cancel: async () => true, close: async () => {}, dispose: async () => {} };
        const session = new acpModule.AcpSession({ ...options, id, connectImpl: () => controller });
        await session.start(); live.set(id, session); return session;
      },
      detach: async id => { const session = live.get(id); if (session) await session.dispose(); live.delete(id); },
      shutdownSession: async id => { const session = live.get(id); if (session) await session.dispose(); live.delete(id); },
      // What the real runtime does to a link still being made when the Host lets go.
      detachTransports: async () => { for (const reject of waiting) reject(Object.assign(new Error('Durable session is detached'), { code: 'remote_detached' })); waiting.clear(); },
      shutdown: async () => { for (const session of live.values()) await session.dispose(); live.clear(); },
      events: () => ({ events: [], cursor: { generation: 'g', seq: 0 }, reset: false, hasMore: false }),
      preparationPlan: () => ({ nodeRequirement: '>=22', packages: ['@agentclientprotocol/sdk@2.16.1'], payload: { runtimeDir: '~/.local/share/dsh-remote-acp/v1' } }),
    };
    return { api, saved, live, resumed, most: () => most, created: () => created };
  }

  async function nativeProjections(root) {
    await root.plugin((await import('@deepseek-ai/dsh-session-data-persisted')).PersistedSessionDataService); await root.plugin(projectionModule.SessionProjectionRegistry);
    // The app's session query, which registers the Session-list metadata projection the list and the Host read.
    await root.plugin((await import('@deepseek-ai/dsh-session-query')).SessionQueryEngine);
    const list = new nativeListModule.ApiSessionList({ sessionProjections: root.sessionProjections, sessionQuery: root.sessionQuery,
      agents: { get: () => undefined }, attachments: { imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 1, maxMessageImageBytes: 1024, maxImagePixels: 1, maxImageDimension: 1, mediaTypes: ['image/png'] } }, logger: root.logger }, 5, 100);
    await list.initialize(); return list;
  }
  const sleepInhibitorFactory = () => ({ update() {}, dispose() {}, get active() { return false; } });
  const kerberosManagerFactory = () => ({ state: () => ({ enabled: false, managed: false, supported: true, phase: 'disabled' }), update: async () => {}, beforeSsh: async () => ({ enabled: false }), dispose() {} });

  /** A Host over a store of conversations that already have owners, as the Host finds them when the app loads. */
  async function fixture({ profiles = [hosts.p1], spaces = [['w1', 'p1']], hold = null } = {}) {
    const directory = await mkdtemp(join(tmpdir(), 'pre-attach-host-')), mirrors = {};
    const raw = { schemaVersion: 3, profiles, workspacesV3: [] };
    for (const [id, profileId] of spaces) {
      const mirror = join(directory, id); await mkdir(mirror); mirrors[id] = await realpath(mirror);
      raw.workspacesV3.push(workspace(id, profileId, mirrors[id]));
    }
    const root = new cordis.Context(); await root.plugin(sessionModule.SessionStore);
    await nativeProjections(root);
    await root.plugin(fsModule.LocalFileSystem, { cwd: directory });
    const registry = await mountNativeWorkspaces(root, directory);
    for (const spec of raw.workspacesV3) spec.shellWorkspaceId = (await registry.create(spec.mirrorPath, spec.title)).id;
    const config = configModule.Config(raw);
    const log = [];
    root.provide('profileContext', { dir: directory });
    root.provide('attachments', { admitPromptContent: async parts => parts });
    root.provide('sessionController', { resolveAgent: async id => ({ agent: { session: root.sessions.get(id) } }) });
    root.provide('configEditor', { edit: async () => {} });
    root.provide('connection', { admit: () => ({ peer: { principal: { kind: 'pre-attach-test' } } }) });
    // The Connection package provides this registry beside the service itself (dsh-client-connection: `connection:authentication`), and the plugin
    // declares it beside `connection`: its `admit` authenticates through it, on the context that called it.
    root.provide('connection:authentication', { register: () => () => {}, authenticate: () => undefined });
    root.provide('remoteAccess', { decide: () => ({ kind: 'allow' }) });
    root.provide('webServer', { register: () => () => {} });
    root.provide('tools', { register: () => () => {} });
    for (const service of ['sessionTitle', 'agents']) root.provide(service, { get: () => undefined });
    // The app's session query is the real one here; a conversation attached in advance must never make the Host observe a Session through it.
    root.sessionQuery.observeSession = async () => { throw new Error('not used'); };
    const runtime = runtimeFixture({ hold });
    const replacements = { runtimeFactory: () => runtime.api, sshFactory: () => ({ run: async () => { throw Error('Unexpected SSH'); }, shutdown() {} }), sleepInhibitorFactory, kerberosManagerFactory };
    return { directory, mirrors, raw, config, root, log, runtime, replacements,
      // A conversation of the store: bound to a native Session of one of the workspaces, with an owner that was started.
      async conversation(name, { space = 'w1', updatedAt = 1, patch = {}, archived: isArchived = false } = {}) {
        const native = await createNativeSession(root, 'native-' + name, { workspace: registry.get(raw.workspacesV3.find(w => w.id === space).shellWorkspaceId), meta: { cwd: mirrors[space] } });
        const id = 'c-' + name;
        const record = { id, profileId: raw.workspacesV3.find(w => w.id === space).profileId, workspaceId: space, recordVersion: 3, agent: 'claude', cwd: mirrors[space], remotePath: '/remote/repo',
          configuredRemotePath: '/remote/repo', sessionId: 'remote-' + id, dshSessionId: native.id, permission: 'plan', config: {}, commands: [], requests: [], capabilities: {},
          generation: 'g', eventSeq: 0, createdAt: 1, updatedAt, status: 'detached',
          remoteExecution: { protocol: 'dsh-acp-broker/1', id: 'owner-' + id, epoch: 'epoch-' + id, taskStatus: 'ready', busy: false, pendingTurns: 0, lastRemoteSeq: 0 } };
        // The binding a blank Session is given when its Agent is chosen for it.
        await new bindingModule.BackendBindings(join(directory, 'data', 'remote-acp', 'v3', 'bindings.json')).bind({ sessionId: native.id, workspaceId: space, profileId: record.profileId, cwd: mirrors[space], configuredRemotePath: '/remote/repo', backend: { type: 'claude', permission: 'plan' } });
        runtime.saved.set(id, { ...record, ...patch });
        if (isArchived) await registry.archiveSession(native.id);
        return id;
      },
      async start() {
        const pluginContext = root.extend({ fiber: Object.assign(Object.create(root.fiber), { entry: { id: 'pre-attach-entry' } }) });
        Object.defineProperty(pluginContext, 'logger', { value: { info() {}, warn: (...args) => log.push(format(...args)), error: (...args) => log.push(format(...args)) } });
        const host = await hostModule.createHost(pluginContext, config, replacements);
        return { host, async close() { await host.dispose(); await root.fiber.dispose(); } };
      },
    };
  }

  test('the four conversations used most recently are attached, one link at a time on their host; the others are left as they are', async t => {
    const f = await fixture();
    const ok = [];
    for (const [index, name] of ['r1', 'r2', 'r3', 'r4', 'r5'].entries()) ok.push(await f.conversation(name, { updatedAt: index + 1 }));
    await f.conversation('closed', { updatedAt: 9, patch: { closedAt: 5, remoteExecution: { protocol: 'dsh-acp-broker/1', id: 'owner-closed', epoch: 'e', taskStatus: 'closed' } } });
    await f.conversation('failed', { updatedAt: 9, patch: { remoteExecution: { protocol: 'dsh-acp-broker/1', id: 'owner-failed', epoch: 'e', taskStatus: 'error' } } });
    await f.conversation('archived', { updatedAt: 9, archived: true });
    // Never started, or an owner the Host knows is gone: attaching either would have to start an Agent, which this never does.
    await f.conversation('never-started', { updatedAt: 9, patch: { remoteExecution: undefined } });
    await f.conversation('gone', { updatedAt: 9, patch: { remoteExecution: { protocol: 'dsh-acp-broker/1', id: 'owner-gone', epoch: 'e', taskStatus: 'ready', outcome: 'unknown' } } });
    await f.conversation('side', { updatedAt: 9, patch: { side: { sourceId: 'c-r5', sourceSessionId: 'remote-c-r5', sourceDshSessionId: 'native', rules: 1, createdAt: 1 } } });
    const run = await f.start();
    try {
      assert.deepEqual(f.runtime.resumed, [], 'nothing is attached while the Host is still being started');
      assert.ok(Number.isFinite(run.host.performanceTimings.totalMs));
      await run.host.preAttach.start(); await run.host.preAttach.stop();
      assert.deepEqual(f.runtime.resumed.map(item => item.id), [ok[4], ok[3], ok[2], ok[1]], 'the four most recently used, most recent first');
      assert.equal(f.runtime.most(), 1, 'one link at a time on the host');
      assert.equal(f.runtime.created(), 0);
      assert.equal(f.runtime.live.size, 4, 'and the Host holds a link to each of them');
      assert.deepEqual(f.log, [], 'what was left alone is not a failure, and nothing is said about it');
      // Opening one afterwards is the ordinary path: the Host already holds its link.
      const opened = await run.host.api.acpResume({ id: ok[4], dshSessionId: f.runtime.saved.get(ok[4]).dshSessionId });
      assert.equal(opened.session.alive, true);
      assert.equal(f.runtime.resumed.length, 4, 'and no new link was made for it');
    } finally { await run.close(); }
    assert.equal(f.runtime.live.size, 0, 'the links go when the Host does');
  });

  test('a conversation whose DSH Session is gone is reported and nothing else is disturbed', async t => {
    const f = await fixture();
    const kept = await f.conversation('kept', { updatedAt: 2 });
    await f.conversation('orphan', { updatedAt: 3, patch: { dshSessionId: 'no-such-native-session' } });
    const run = await f.start();
    try {
      await run.host.preAttach.start(); await run.host.preAttach.stop();
      assert.deepEqual(f.runtime.resumed.map(item => item.id), [kept]);
      assert.equal(f.log.length, 1, f.log.join('\n'));
      assert.match(f.log[0], /^Recent conversation not attached in advance \(c-orphan\): DSH Session not found$/);
    } finally { await run.close(); }
  });

  test('an owner that is gone is not started again: that is written to the log, the conversation is left as a failed opening leaves it, and the rest are attached', async t => {
    const f = await fixture();
    await f.conversation('gone', { updatedAt: 3, patch: { gone: true } });
    const kept = await f.conversation('kept', { updatedAt: 2 });
    const run = await f.start();
    try {
      await run.host.preAttach.start(); await run.host.preAttach.stop();
      assert.deepEqual(f.runtime.resumed.map(item => item.id), ['c-gone', kept], 'the owner was asked for, once');
      assert.equal(f.runtime.created(), 0, 'and nothing was started in its place');
      assert.equal(f.runtime.live.has('c-gone'), false);
      assert.equal(f.runtime.saved.get('c-gone').remoteExecution.outcome, 'unknown', 'what a failed opening of it records');
      assert.equal(f.runtime.saved.get('c-gone').status, 'detached', 'and the conversation is not shown as failed on its own');
      assert.deepEqual(f.log, ['Recent conversation not attached in advance (c-gone): The remote owner is gone']);
      assert.equal(f.runtime.live.get(kept).alive, true);
    } finally { await run.close(); }
  });

  test('hosts do not wait for one another: one link at a time on each', async t => {
    const holding = new Map();
    let hold = null;
    const f = await fixture({ profiles: [hosts.p1, hosts.p2], spaces: [['w1', 'p1'], ['w2', 'p2']],
      hold: id => { const gate = (async () => hold)(); holding.set(id, gate); return gate; } });
    await f.conversation('a1', { space: 'w1', updatedAt: 1 }); await f.conversation('a2', { space: 'w1', updatedAt: 2 });
    await f.conversation('b1', { space: 'w2', updatedAt: 3 }); await f.conversation('b2', { space: 'w2', updatedAt: 4 });
    hold = new Promise(resolve => { holding.resolve = resolve; });
    const run = await f.start();
    try {
      run.host.preAttach.start();
      // The first link of each host is in the making, and held there.
      await until(() => f.runtime.resumed.length === 2, 'each host has begun with its most recent conversation');
      assert.deepEqual(f.runtime.resumed.map(item => item.id).sort(), ['c-a2', 'c-b2']);
      assert.equal(f.runtime.most(), 2, 'both at once, one per host');
      await tick(); await tick();
      assert.equal(f.runtime.resumed.length, 2, 'and neither host has begun a second link while its first is still being made');
      holding.resolve();
      await run.host.preAttach.stop();
      assert.deepEqual(f.runtime.resumed.map(item => item.id).sort(), ['c-a1', 'c-a2', 'c-b1', 'c-b2']);
      assert.equal(f.runtime.most(), 2, 'never two links at once on one host');
      assert.equal(f.runtime.live.size, 4);
    } finally { await run.close(); }
  });

  test('disposing the Host lets go of the link in the making and begins none of those still waiting', async t => {
    const f = await fixture();
    await f.conversation('first', { updatedAt: 2 }); await f.conversation('second', { updatedAt: 1 });
    const run = await f.start();
    run.host.preAttach.start();
    await until(() => f.runtime.resumed.length === 1, 'the first link is in the making');
    await run.host.dispose();
    assert.deepEqual(f.runtime.resumed.map(item => item.id), ['c-first'], 'the second was never begun');
    assert.deepEqual(f.log, [], 'and the Host letting go is not reported as a failure of the conversation');
    await f.root.fiber.dispose();
    run.host.preAttach.start(); await run.host.preAttach.stop();
    assert.equal(f.runtime.resumed.length, 1, 'a Host that is disposed attaches nothing more');
  });

  test('as the app loads the plugin, the conversations are attached once the Host is ready — never before — and let go with it', async () => {
    const f = await fixture();
    await f.conversation('recent', { updatedAt: 2 }); await f.conversation('older', { updatedAt: 1 });
    let readyAt = 0, total = 0;
    await f.root.plugin({ name: 'pre-attach-entry', inject: hostModule.inject, async apply(ctx) {
      ctx.fiber.entry = { id: 'pre-attach-entry' };
      Object.defineProperty(ctx, 'logger', { value: { info() {}, warn: (...args) => f.log.push(format(...args)), error: (...args) => f.log.push(format(...args)) }, configurable: true });
      await hostModule.apply(ctx, f.config, f.replacements); readyAt = performance.now();
    } });
    assert.deepEqual(f.runtime.resumed, [], 'not before the plugin has finished loading');
    await until(() => f.runtime.live.size === 2, 'both are attached afterwards');
    total = readyAt;
    assert.ok(f.runtime.resumed.every(item => item.at >= total), 'each link was begun after the Host was ready');
    assert.equal(f.runtime.live.size, 2);
    await f.root.fiber.dispose();
    assert.equal(f.runtime.live.size, 0, 'and let go with it');
  });
}
