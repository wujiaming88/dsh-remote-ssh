// The plugin loaded as the app loads it — through cordis, under its own `inject` list — on the installed DSH runtime, with the app's real
// Connection, browser-token authentication and access decisions in front of its routes and the real Session services behind them.
//
// Why this file exists. Every other Host fixture applies the plugin's `apply` to a context extended from the root, which may read every
// service, and stands in the Connection. A plugin's own context may read only what it declares, and an app service called from it reads what
// it needs through that same context (cordis 4.2: a service's sub-service read as a property is resolved on the caller's context). Installed
// as 3.0.0-rc.137 on DSH 0.3.0-rc.1, the plugin's page said at load 「无法读取远端会话配置 — cannot get property
// "connection.authentication" without inject」: its first request (`sessionBackend`) was refused in the Host before any work was done.
//
// What is stood in here: the remote Agent (an ACP connection that records what it is asked), the SessionController, the
// profile's config editor, the Web server's two faces (it keeps the routes; the app's Web server admits a request itself and hands the
// admitted Peer to the handler) and the credential store (memory-only, this file's own secret). Nothing is contacted and no model runs.
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('plugin-as-loaded.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { createNativeSession } from './helpers/native-session.mjs';
import { HTTP_BASE } from '../lib/protocol.js';

const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
if (!installed) {
  test('the plugin loaded as the app loads it answers its page\'s requests on the installed DSH runtime', () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 240000 });
    assert.equal(result.status, 0, result.stdout + result.stderr); process.stdout.write(result.stdout);
  });
} else {
  registerHooks({ resolve(specifier, context, next) {
    return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
  } });
  const [cordis, sessionModule, projectionModule, cacheModule, storage, storageJson, storageDomain, persistence, workspaceModule, agentModule, agentLoopModule, queryModule, titleModule, attachmentModule, fsModule, connectionModule, tokenModule, hostModule, acpModule] = await Promise.all([
    import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-session-store'), import('@deepseek-ai/dsh-session-projection'), import('@deepseek-ai/dsh-session-projection-cache'),
    import('@deepseek-ai/dsh-storage'), import('@deepseek-ai/dsh-storage-json'), import('@deepseek-ai/dsh-storage-domain'), import('@deepseek-ai/dsh-session-persistence-jsonl'),
    import('@deepseek-ai/dsh-workspace'), import('@deepseek-ai/dsh-agent'), import('@deepseek-ai/dsh-agent-loop'), import('@deepseek-ai/dsh-session-query'), import('@deepseek-ai/dsh-session-title'),
    import('@deepseek-ai/dsh-attachment-local'), import('@deepseek-ai/dsh-fs-local'), import('@deepseek-ai/dsh-client-connection'), import('@deepseek-ai/dsh-host-authentication-token'),
    import('../lib/index.js'), import('../lib/acp.js'),
  ]);
  const { LocalAttachmentStore } = attachmentModule, { WorkspaceRegistry } = workspaceModule, { AgentRegistry } = agentModule, { AgentLoop } = agentLoopModule;
  const { SessionQueryEngine } = queryModule, { SessionTitleService } = titleModule;
  const profile = { id: 'p1', name: 'fixture', host: 'example.invalid', user: 'fixture', port: 22, authMethod: 'key', keyPath: '', proxyJump: '', remoteRoot: '~' };
  const ORIGIN = 'http://127.0.0.1:45678', HOST = '127.0.0.1:45678';

  /** The remote Agent's ACP connection: what it is asked and what it answers, one connection per start. */
  function agent() {
    const connections = [];
    const connect = () => {
      const calls = { prompts: [], closes: 0, disposes: 0 }, gates = [], sessionId = 'remote-' + (connections.length + 1);
      connections.push({ calls, gates, sessionId });
      return { adapter: { pid: 1 },
        ready: Promise.resolve({ sessionId, protocolCwd: '/remote/repo', initialize: { agentCapabilities: { sessionCapabilities: { fork: {}, title: {} }, promptCapabilities: { image: true, audio: true, embeddedContext: true } }, _meta: { steering: { supported: true, priorities: ['now', 'later'] } } },
          sessionResponse: { modes: { currentModeId: 'plan', availableModes: ['default', 'plan'].map(id => ({ id, name: id })) }, configOptions: [] } }),
        prompt(blocks) { calls.prompts.push(blocks); const gate = Promise.withResolvers(); gates.push(gate); return gate.promise; },
        async steer() { return { outcome: 'injected' }; }, async setMode(id) { return { currentModeId: id }; }, async setConfig() { return { configOptions: [] }; },
        async cancel() { gates.at(-1)?.resolve({ stopReason: 'cancelled', response: { stopReason: 'cancelled' } }); return true; },
        async setTitle(title) { return { title }; }, async dispose() { calls.disposes++; }, async close() { calls.closes++; } };
    };
    return { connections, connect, latest: () => connections.at(-1) };
  }

  /** The app's composition around the Host, then the plugin loaded under its own `inject` list, as the app loads a profile plugin. */
  async function world(t) {
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'plugin-as-loaded-')));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const mirror = await realpath(await mkdtemp(join(directory, 'mirror-')));
    const root = new cordis.Context(), routes = new Map();
    // How a browser is let in on DSH 0.4: the Connection service, then the token provider that authenticates a browser through it.
    root.provide('webServer', { protocol: 'http:', port: 45678, register: route => { routes.set(route.path, route); return () => routes.delete(route.path); } });
    root.provide('credentials', { modifyRecord: async (_key, change) => change(undefined) });
    await root.plugin(connectionModule); await root.plugin(tokenModule, { cookieMaxAgeDays: 1 });
    const entries = []; root.emit(root.webServer, 'webserver/entry-url', ORIGIN + '/', entries);
    const launch = new URL(entries[0].url);
    const exchange = { headers: {}, destroyed: false, writeHead(status, headers) { this.status = status; Object.assign(this.headers, headers || {}); }, end() {}, setHeader(name, value) { this.headers[name] = value; } };
    const launchSocket = new Socket(), launchRequest = new IncomingMessage(launchSocket); launchRequest.headers = { host: HOST }; launchRequest.method = 'GET'; launchRequest.url = launch.pathname + launch.search;
    await root.waterfall('webserver/request', launchRequest, exchange, async () => { assert.fail('the launch path is served by the token provider'); });
    assert.equal(exchange.status, 303);
    const cookie = String(exchange.headers['set-cookie']).split(';')[0];
    // The app's own Session services, as the other Host fixtures mount them.
    await root.plugin(sessionModule.SessionStore); await root.plugin((await import('@deepseek-ai/dsh-session-data-persisted')).PersistedSessionDataService); await root.plugin(projectionModule.SessionProjectionRegistry);
    await root.plugin(persistence, { root: join(directory, 'native-logs'), compression: 'none' });
    await root.plugin(storage.Storage); await root.plugin(storageJson, { root: join(directory, 'native-storage') }); await root.plugin(storageDomain, { backend: 'json' });
    await root.plugin(cacheModule.SessionProjectionCache, { writeEveryEvents: 1000, writeIntervalMs: 60000 });
    await root.plugin(WorkspaceRegistry);
    root.provide('llm', { stream() { throw Error('Native model must never run'); } });
    root.provide('tools', { list: () => [], register: () => () => {} });
    root.provide('systemPrompt', { variable: () => () => {} });
    await root.plugin(AgentRegistry); await root.plugin(AgentLoop, { maxParallelToolCalls: 1 });
    await root.plugin(SessionQueryEngine); await root.plugin(SessionTitleService, { fallbackMaxWords: 5, fallbackMaxBytes: 100, maxTitleBytes: 200 });
    await root.plugin(LocalAttachmentStore, { dshHome: directory }); await root.plugin(fsModule.LocalFileSystem, { cwd: directory });
    root.provide('profileContext', { dir: directory });
    root.provide('sessionController', { resolveAgent: async id => ({ agent: { session: root.sessions.get(id) } }) });
    root.provide('configEditor', { edit: async () => { throw Error('This fixture never edits the configuration'); } });
    await root.plugin((await import('@deepseek-ai/dsh-api-remote-access')).RemoteAccessService);
    const shell = await root.workspaceRegistry.create(mirror, 'remote');
    const agentSide = agent();
    const runtime = acpModule.createAcpRuntime({ store: new acpModule.AcpStore({ storePath: join(directory, 'acp', 'sessions.json') }), connectImpl: agentSide.connect, startTimeoutMs: 5000, getProfile: () => profile });
    runtime.probeRemote = async () => ({ cwd: '/remote/repo', ok: true });
    const ssh = { run: async () => ({ ok: false, exitCode: 1, stdout: '', stderr: 'No remote command is run by this fixture' }), open() { throw Error('No remote command is run by this fixture'); }, shutdown() {} };
    // Loaded as the app loads it: cordis validates the configuration against the plugin's own `Config` and starts it under the `inject`
    // list it declares, so nothing it has not declared can be read. What createHost starts is stood in through its own argument.
    const replacements = { runtimeFactory: () => runtime, sshFactory: () => ssh,
      sleepInhibitorFactory: () => ({ update() {}, dispose() {}, get active() { return false; } }),
      kerberosManagerFactory: () => ({ state: () => ({ enabled: false, managed: false, supported: true, phase: 'disabled', credential: 'unknown' }), update: async () => {}, beforeSsh: async () => ({}), dispose() {} }) };
    await root.plugin({ ...hostModule, apply: (ctx, config) => hostModule.apply(ctx, config, replacements) },
      { schemaVersion: 3, profiles: [profile], workspacesV3: [{ id: 'w1', profileId: profile.id, title: 'Remote repository', remotePath: '/remote/repo', mirrorPath: mirror, shellWorkspaceId: shell.id }] });
    // What this file depends on: the plugin declares the sub-service that the Connection's `admit` reads through its caller's context.
    assert.ok(hostModule.inject.includes('connection') && hostModule.inject.includes('connection:authentication'), 'the plugin declares `connection` and `connection:authentication`');
    assert.ok(routes.has(HTTP_BASE + '/api'), 'the plugin registered its API route');
    class Answer extends EventEmitter {
      constructor() { super(); this.headersSent = false; this.destroyed = false; this.status = null; this.headers = null; this.writes = []; }
      writeHead(status, values) { this.status = status; this.headers = values; this.headersSent = true; }
      write(chunk) { this.writes.push(Buffer.from(chunk)); return true; }
      get closed() { return this.destroyed; }
      end(data) { if (data !== undefined && data !== null) this.write(data); this.ended = true; }
      destroy() { this.destroyed = true; this.emit('close'); }
      get body() { return this.writes.length ? Buffer.concat(this.writes) : null; }
      get payload() { return this.headers?.['content-type']?.startsWith('application/json') && this.body ? JSON.parse(this.body.toString('utf8')) : null; }
    }
    /** A request as the browser sends one to the plugin's API, given to the handler the plugin registered: the owner's, or without its cookie. */
    async function post(method, body, { owner = true } = {}) {
      const request = Readable.from([Buffer.from(JSON.stringify(body ?? {}))]);
      Object.assign(request, { method: 'POST', url: HTTP_BASE + '/api/' + method, headers: { host: HOST, origin: ORIGIN, ...(owner ? { cookie } : {}), 'x-requested-with': 'XMLHttpRequest' }, aborted: false });
      const response = new Answer();
      await routes.get(HTTP_BASE + '/api').handler(request, response);
      return { status: response.status, ...response.payload };
    }
    const native = title => createNativeSession(root, title, { meta: { cwd: mirror }, workspace: shell });
    return { root, post, agent: agentSide, native,
      close: async () => { launchSocket.destroy(); await root.fiber.dispose(); } };
  }

  test('loaded under its own inject list, the plugin admits its owner\'s first request and opens, lists, copies, refers to and chats beside a conversation', async t => {
    const f = await world(t);
    try {
      // The request the page makes when a conversation opens, which 3.0.0-rc.137 refused with
      // `cannot get property "connection.authentication" without inject`.
      const blank = await f.native('blank');
      const backend = await f.post('sessionBackend', { sessionId: blank.id });
      assert.equal(backend.status, 200, JSON.stringify(backend).slice(0, 300));
      // The workspaces the page lists at start, the Agent choices of the new-conversation screen and the remote conversations of this one.
      const workspaces = await f.post('listWorkspaces', {});
      assert.equal(workspaces.status, 200, JSON.stringify(workspaces).slice(0, 300));
      assert.ok(JSON.stringify(workspaces).includes('"w1"'), 'the configured workspace is listed');
      for (const [method, body] of [['acpAgents', { profileId: 'p1' }], ['acpList', { dshSessionId: blank.id }]]) {
        const answer = await f.post(method, body);
        assert.equal(answer.status, 200, method + ': ' + JSON.stringify(answer).slice(0, 300));
      }
      // An Agent and a permission chosen for the native Session, as the new-conversation screen chooses them.
      assert.equal((await f.post('selectSessionBackend', { sessionId: blank.id, backend: { type: 'claude', permission: 'plan' } })).status, 200);
      // Asked what it would install on the remote host for that Agent (nothing is installed unless confirmed); then the conversation is started.
      const prepared = await f.post('acpPrepareRuntime', { sessionId: blank.id, confirm: false });
      assert.equal(prepared.status, 200, JSON.stringify(prepared).slice(0, 300));
      const started = await f.post('acpStart', { dshSessionId: blank.id });
      assert.equal(started.session?.status, 'ready', JSON.stringify(started).slice(0, 300));
      assert.equal((await f.post('acpList', { dshSessionId: blank.id })).sessions?.length, 1, 'the conversation is listed for its Session');
      // What a message of this conversation may refer to: the app's own conversations, ranked by the directory this one is written in.
      const candidates = await f.post('sessionReferenceCandidates', { sessionId: blank.id, query: '' });
      assert.equal(candidates.ok, true, JSON.stringify(candidates).slice(0, 300));
      // A side conversation beside it: asked for first, as the side chat does before it opens one.
      assert.equal((await f.post('sideChatLookup', { dshSessionId: blank.id })).status, 200);
      // It opens only beside a conversation that has run: one turn is sent and ends.
      const turn = await f.post('acpQueue', { id: started.session.id, dshSessionId: blank.id, text: 'the first words', requestId: 'turn-1', references: [] });
      assert.equal(turn.outcome, 'started', JSON.stringify(turn).slice(0, 300));
      f.agent.latest().gates.at(-1).resolve({ stopReason: 'end_turn' });
      const end = Date.now() + 5000; while ((await f.post('acpList', { dshSessionId: blank.id })).sessions[0].status !== 'ready') { assert.ok(Date.now() < end, 'the turn did not end'); await new Promise(resolve => setImmediate(resolve)); }
      const side = await f.post('sideChatOpen', { dshSessionId: blank.id });
      assert.equal(side.status, 200, JSON.stringify(side).slice(0, 300));
      // Copied to a new conversation: the new conversation's Agent is created in the application's root, not in the plugin's own context.
      const copied = await f.post('sessionCopyToNew', { sessionId: blank.id, operationId: 'copy-once' });
      assert.equal(copied.ok, true, JSON.stringify(copied).slice(0, 300));
      const nativeCopy = f.root.sessions.get(copied.sessionId);
      assert.ok(nativeCopy, 'the copied conversation is a native Session the app knows');
      const copyAgent = f.root.agents.get(copied.sessionId);
      assert.equal(copyAgent?.session, nativeCopy, 'the real AgentRegistry owns the copied Session');
      assert.equal(copyAgent.inbox.hasPending, false, 'copying starts no native turn');
      assert.equal(f.root.workspaceRegistry.resolveBySession(copied.sessionId)?.id, f.root.workspaceRegistry.resolveBySession(blank.id).id, 'the copy is an explicit member of the source workspace');
      // A request without the owner's cookie is refused through the app's Connection: nothing of the plugin's own work is reached.
      const refused = await f.post('sessionBackend', { sessionId: blank.id }, { owner: false });
      assert.equal(refused.status, 401, JSON.stringify(refused).slice(0, 300));
    } finally { await f.close(); }
  });
}
