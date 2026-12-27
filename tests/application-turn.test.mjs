// A remote conversation of this plugin in which DSH 0.3.0's own `session-auto-resume` service ran a native turn, on the installed
// DSH runtime, with the application's real session controller and Session loader.
//
// Why this file exists. Installed as 3.0.0-rc.138 on DSH 0.3.0-rc.1, a person who re-entered an ordinary remote conversation after
// reinstalling the plugin saw 「无法启动远端会话 / native_session_not_blank / A new remote binding requires a blank native Session;
// existing native history is preserved」. The conversation's stored record showed why: the recorder had closed one of its own remote
// turns with `{ kind: 'interrupted' }`, which on this release tells the application's `session-auto-resume` service that the Harness
// stopped a native turn; at the next start that service continued the conversation with the NATIVE Agent (its first message carries
// the source `session-auto-resume`). The fold then took that turn for a native history of the person's.
//
// What is stood in here: the remote Agent (an ACP connection that records what it is asked), the access policy, the profile's config
// editor, the Web server (it keeps the routes), the owner's admission, and three gateway faces of the application's session controller
// (`typert`, `typertGateway`, `fileUploads`). The controller itself, the Session store, the record's writer and its reader are the
// application's own. Nothing is contacted and no model runs.
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('application-turn.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { HTTP_BASE } from '../lib/protocol.js';

const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
if (!installed) {
  test('a remote conversation in which the application ran a turn by itself on the installed DSH runtime', () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 240000 });
    assert.equal(result.status, 0, result.stdout + result.stderr); process.stdout.write(result.stdout);
  });
} else {
  registerHooks({ resolve(specifier, context, next) {
    return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
  } });
  const [cordis, sessionModule, dataModule, projectionModule, cacheModule, storage, storageJson, storageDomain, persistence, workspaceModule, agentModule, agentLoopModule, queryModule, titleModule, attachmentModule, fsModule, controllerModule, hostModule, acpModule] = await Promise.all([
    import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-session-store'), import('@deepseek-ai/dsh-session-data-persisted'), import('@deepseek-ai/dsh-session-projection'), import('@deepseek-ai/dsh-session-projection-cache'),
    import('@deepseek-ai/dsh-storage'), import('@deepseek-ai/dsh-storage-json'), import('@deepseek-ai/dsh-storage-domain'), import('@deepseek-ai/dsh-session-persistence-jsonl'),
    import('@deepseek-ai/dsh-workspace'), import('@deepseek-ai/dsh-agent'), import('@deepseek-ai/dsh-agent-loop'), import('@deepseek-ai/dsh-session-query'), import('@deepseek-ai/dsh-session-title'),
    import('@deepseek-ai/dsh-attachment-local'), import('@deepseek-ai/dsh-fs-local'), import('@deepseek-ai/dsh-api-session-controller'),
    import('../lib/index.js'), import('../lib/acp.js'),
  ]);
  const { WorkspaceRegistry } = workspaceModule, { AgentRegistry } = agentModule, { AgentLoop } = agentLoopModule;
  const { SessionQueryEngine } = queryModule, { SessionTitleService } = titleModule;
  const { LocalAttachmentStore } = attachmentModule, { LocalFileSystem } = fsModule;
  const profile = { id: 'p1', name: 'fixture', host: 'example.invalid', user: 'fixture', port: 22, authMethod: 'key', keyPath: '', proxyJump: '', remoteRoot: '~' };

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
        async setTitle(title) { return { title }; }, async loadSession() { return {}; }, async dispose() { calls.disposes++; }, async close() { calls.closes++; } };
    };
    return { connections, connect, latest: () => connections.at(-1) };
  }

  /**
   * One start of the Host: the application's composition, then the plugin loaded under its own inject list.
   * `counts` receives every call by which the Host could take up a conversation again.
   */
  async function start(dir, counts = new Map()) {
    const root = new cordis.Context(), routes = new Map();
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
    root.provide('profileContext', { dir }); root.provide('configEditor', { edit: async () => { throw Error('never edits'); } });
    root.provide('remoteAccess', { decide: () => ({ kind: 'allow' }) });
    root.provide('agentDefaultModel', {}); root.provide('typertGateway', {}); root.provide('typert', { resources: { register() {} }, lookups: { configure() {} }, contexts: { configureHost() {} } });
    root.provide('fileUploads', { registerAgentResolver() { return () => {}; } });
    await root.plugin(controllerModule.default);
    const controller = root.sessionController, resolveAgent = controller.resolveAgent.bind(controller);
    controller.resolveAgent = sessionId => { counts.set('resolveAgent', (counts.get('resolveAgent') || 0) + 1); return resolveAgent(sessionId); };
    const open = root.sessionData.open.bind(root.sessionData);
    root.sessionData.open = (...args) => { counts.set('sessionData.open', (counts.get('sessionData.open') || 0) + 1); return open(...args); };
    root.on('session/event', (session, event) => counts.set('append ' + event.type, (counts.get('append ' + event.type) || 0) + 1));
    mkdirSync(join(dir, 'mirror'), { recursive: true }); const shell = await root.workspaceRegistry.create(join(dir, 'mirror'), 'remote');
    const agentSide = agent();
    const runtime = acpModule.createAcpRuntime({ store: new acpModule.AcpStore({ storePath: join(dir, 'acp', 'sessions.json') }), connectImpl: agentSide.connect, startTimeoutMs: 5000, getProfile: () => profile });
    runtime.probeRemote = async () => ({ cwd: '/remote/repo', ok: true });
    const replacements = { runtimeFactory: () => runtime, sshFactory: () => ({ run: async () => ({ ok: false, exitCode: 1, stdout: '', stderr: 'none' }), open() { throw Error('none'); }, shutdown() {} }),
      sleepInhibitorFactory: () => ({ update() {}, dispose() {}, get active() { return false; } }),
      kerberosManagerFactory: () => ({ state: () => ({ enabled: false, managed: false, supported: true, phase: 'disabled', credential: 'unknown' }), update: async () => {}, beforeSsh: async () => ({}), dispose() {} }) };
    await root.plugin({ ...hostModule, apply: (ctx, config) => hostModule.apply(ctx, config, replacements) },
      { schemaVersion: 3, profiles: [profile], workspacesV3: [{ id: 'w1', profileId: profile.id, title: 'Remote repository', remotePath: '/remote/repo', mirrorPath: join(dir, 'mirror'), shellWorkspaceId: shell.id }] });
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
    return { root, post, shell, agent: agentSide };
  }

  /** The application's own rule (dsh-session-auto-resume) for a latest turn it continues with its native Agent at the next start. */
  const applicationResumes = reason => reason.kind === 'interrupted' || (reason.kind === 'aborted' && reason.reason?.kind === 'disposed');
  const untilReady = async (f, id) => { const end = Date.now() + 5000; while ((await f.post('acpList', { dshSessionId: id })).sessions[0].status !== 'ready') { if (Date.now() > end) throw Error('the remote turn did not end'); await new Promise(resolve => setImmediate(resolve)); } };

  /** One start of the Host: a conversation made through the application's own controller, one remote turn recorded by the plugin. */
  async function conversation(t) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'application-turn-'))), counts = new Map();
    const first = await start(dir, counts);
    const id = (await first.root.sessionController.commands.create({ workspaceId: first.shell.id })).sessionId;
    await first.post('selectSessionBackend', { sessionId: id, backend: { type: 'claude', permission: 'plan' } });
    const started = await first.post('acpStart', { dshSessionId: id });
    await first.post('acpQueue', { id: started.session.id, dshSessionId: id, text: 'remote work', requestId: 'r1', references: [] });
    first.agent.latest().gates.at(-1).resolve({ stopReason: 'end_turn' }); await untilReady(first, id);
    return { dir, counts, first, id, conversationId: started.session.id };
  }

  /**
   * The records of the native turn the application runs in that conversation, in the order its stored record carries them: the turn
   * opens, a step and (when the application writes one) a system message precede its first message, which names its service.
   */
  const applicationTurn = (systemMessage) => [
    ['turn/start', { turn: 2 }], ['step/start', { turn: 2, step: 1 }],
    ...(systemMessage ? [['system/message', { turn: 2, step: 1, message: { role: 'system', content: [{ type: 'text', text: 'system' }], source: { kind: 'system-prompt', sections: [] }, id: 'system-1' } }, { surfaceOp: 'append' }]] : []),
    ['user/message', { id: 'native-2', role: 'user', source: { kind: 'session-auto-resume' }, content: [{ type: 'text', text: 'continue the previous work' }] }, { surfaceOp: 'append' }],
    ['step/end', { turn: 2, step: 1 }], ['turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'disposed' } } }],
  ];

  test('a bound conversation in which the application ran a turn by itself resumes its remote Agent after the Host starts again', async t => {
    const { dir, first, id, conversationId } = await conversation(t);
    const live = first.root.sessions.get(id);
    live.append(applicationTurn(false)); await first.root.sessions.flush(live);
    await first.root.fiber.dispose();
    // The Host starts again: nothing of the first start is in memory, the conversation is read from its stored record.
    const second = await start(dir);
    const answer = await second.post('acpStart', { dshSessionId: id });
    assert.equal(answer.status, 200); assert.equal(answer.ok, true);
    assert.equal(answer.session.id, conversationId, 'the same remote conversation is resumed');
    assert.equal(answer.session.status, 'ready');
    const types = second.root.sessions.get(id).snapshotEvents().map(event => event.type);
    assert.deepEqual(types.filter(type => ['turn/start', 'user/message', 'step/start', 'turn/end'].includes(type)), ['turn/start', 'user/message', 'turn/end', 'turn/start', 'step/start', 'user/message', 'turn/end'],
      'the application\'s turn stays in the record beside the remote one; nothing is removed');
    await second.root.fiber.dispose();
  });

  test('when the application cannot load the history, the page is told once in the application\'s words and nothing is retried', async t => {
    const { dir, first, id } = await conversation(t);
    const live = first.root.sessions.get(id);
    live.append(applicationTurn(true)); await first.root.sessions.flush(live);
    await first.root.fiber.dispose();
    const counts = new Map(), second = await start(dir, counts);
    const answer = await second.post('acpStart', { dshSessionId: id });
    assert.equal(answer.status, 400);
    // Not `native_session_not_blank`: this plugin has not seen that history and says only what the application said.
    assert.equal(answer.error.code, 'native_session_unreadable');
    assert.match(answer.error.message, /^The application could not load this conversation's history, so its remote Agent was not started: /);
    assert.match(answer.error.message, /system\/message requires a protected first surface head/);
    assert.equal(second.agent.latest()?.calls.prompts.length ?? 0, 0, 'no remote turn is started for a history that could not be loaded');
    const before = new Map(counts); await new Promise(resolve => setTimeout(resolve, 1500));
    assert.deepEqual([...counts].filter(([key, value]) => value > (before.get(key) || 0)), [], 'a refusal that is final is not retried by the Host');
    await second.post('acpStart', { dshSessionId: id });
    assert.equal((counts.get('resolveAgent') || 0) - (before.get('resolveAgent') || 0), 1, 'only the page\'s own new request takes up the conversation again');
    await second.root.fiber.dispose();
  });

  test('a remote turn cut off by the Host stopping is not left for the application to continue with its native Agent', async t => {
    const { dir, first, id } = await conversation(t);
    await first.post('acpQueue', { id: (await first.post('acpList', { dshSessionId: id })).sessions[0].id, dshSessionId: id, text: 'still running when the Host stops', requestId: 'r2', references: [] });
    const live = first.root.sessions.get(id);
    await first.root.fiber.dispose();
    await first.agent.latest().gates.at(-1).resolve({ stopReason: 'end_turn' });
    const ends = live.snapshotEvents().filter(event => event.type === 'turn/end');
    assert.ok(ends.length >= 1, 'the turn open at the stop was closed in the stored record');
    assert.deepEqual(ends.map(event => event.data.turn), [1, 2], 'the turn open at the stop was closed in the stored record: ' + ends.map(event => event.data.turn + ' ' + JSON.stringify(event.data.reason)).join(' | '));
    assert.equal(applicationResumes(ends.at(-1).data.reason), false, 'the application resumes neither an interrupted nor a disposed turn');
    const second = await start(dir);
    const answer = await second.post('acpStart', { dshSessionId: id });
    assert.equal(answer.status, 200, JSON.stringify(answer.error ?? null));
    assert.equal(answer.session.status, 'ready');
    const closed = second.root.sessions.get(id).snapshotEvents().filter(event => event.type === 'turn/end');
    assert.ok(closed.every(event => !applicationResumes(event.data.reason)), 'no end of a remote turn asks the application to continue it: ' + closed.map(event => JSON.stringify(event.data.reason)).join(' '));
    await second.root.fiber.dispose();
  });
}
