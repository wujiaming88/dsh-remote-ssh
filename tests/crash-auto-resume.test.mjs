// A Host stop that never ran the plugin's dispose: the remote turn it left open, the application's real
// `session-auto-resume` service, and the real session controller on the installed DSH runtime. The application's
// service resumes the stored conversation with its native Agent; a remote-bound conversation must keep its work
// on the remote Agent: no native step, model call or tool may run, and the conversation must open remotely again.
//
// The unclean stop is a real process exit: this test spawns itself in a child, creates a remote conversation and a
// remote turn, and exits without disposing its Host. The parent then starts a new Host on the same temporary data.
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('crash-auto-resume.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, realpathSync, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { HTTP_BASE } from '../lib/protocol.js';

const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
if (!installed) {
  test('a remote conversation survives an unclean Host stop and the application\'s session auto-resume on the installed DSH runtime', () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 240000 });
    assert.equal(result.status, 0, result.stdout + result.stderr); process.stdout.write(result.stdout);
  });
} else {
  registerHooks({ resolve(specifier, context, next) {
    return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
  } });
  const [cordis, sessionModule, dataModule, projectionModule, cacheModule, storage, storageJson, storageDomain, persistence, workspaceModule, agentModule, agentLoopModule, queryModule, titleModule, attachmentModule, fsModule, controllerModule, hostModule, acpModule, autoResumeModule, promptModule, toolsModule, registryModule, defaultModelModule, llmModule] = await Promise.all([
    import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-session-store'), import('@deepseek-ai/dsh-session-data-persisted'), import('@deepseek-ai/dsh-session-projection'), import('@deepseek-ai/dsh-session-projection-cache'),
    import('@deepseek-ai/dsh-storage'), import('@deepseek-ai/dsh-storage-json'), import('@deepseek-ai/dsh-storage-domain'), import('@deepseek-ai/dsh-session-persistence-jsonl'),
    import('@deepseek-ai/dsh-workspace'), import('@deepseek-ai/dsh-agent'), import('@deepseek-ai/dsh-agent-loop'), import('@deepseek-ai/dsh-session-query'), import('@deepseek-ai/dsh-session-title'),
    import('@deepseek-ai/dsh-attachment-local'), import('@deepseek-ai/dsh-fs-local'), import('@deepseek-ai/dsh-api-session-controller'),
    import('../lib/index.js'), import('../lib/acp.js'), import('@deepseek-ai/dsh-session-auto-resume'), import('@deepseek-ai/dsh-system-prompt'), import('@deepseek-ai/dsh-tools'),
    import('@deepseek-ai/dsh-tool-registry-native'), import('@deepseek-ai/dsh-agent-default-model'), import('@deepseek-ai/dsh-llm'),
  ]);
  const { WorkspaceRegistry } = workspaceModule, { AgentRegistry } = agentModule, { AgentLoop } = agentLoopModule;
  const { createUserMessage } = llmModule;
  const { SessionQueryEngine } = queryModule, { SessionTitleService } = titleModule;
  const { LocalAttachmentStore } = attachmentModule, { LocalFileSystem } = fsModule;
  const profile = { id: 'p1', name: 'fixture', host: 'example.invalid', user: 'fixture', port: 22, authMethod: 'key', keyPath: '', proxyJump: '', remoteRoot: '~' };
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const emptyStream = () => (async function* () {})();
  const until = async (condition, id, ms = 5000) => { const end = Date.now() + ms; while (true) { const value = await condition(); if (value) return value; if (Date.now() > end) throw Error('timed out waiting for ' + id); await tick(); } };

  /** The remote Agent's ACP connection: what it is asked and what it answers, one connection per start. */
  function remoteAgent() {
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
   * One Host's world: the installed application's services, session controller, and (unless a test starts the
   * application's service alone) the plugin. `model.calls` records every native model stream request.
   */
  async function world(dir, { autoResume = true, autoResumeConfig = {}, stream = emptyStream } = {}) {
    mkdirSync(join(dir, 'mirror'), { recursive: true });
    const root = new cordis.Context(), routes = new Map();
    root.provide('webServer', { protocol: 'http:', port: 45678, register: route => { routes.set(route.path, route); return () => routes.delete(route.path); } });
    root.provide('connection', { admit: () => ({ peer: { principal: { kind: 'owner' } } }) });
    root.provide('connection:authentication', { register: () => () => {}, authenticate: () => undefined });
    await root.plugin(sessionModule.SessionStore); await root.plugin(dataModule.PersistedSessionDataService); await root.plugin(projectionModule.SessionProjectionRegistry);
    await root.plugin(persistence, { root: join(dir, 'native-logs'), compression: 'none' });
    await root.plugin(storage.Storage); await root.plugin(storageJson, { root: join(dir, 'native-storage') }); await root.plugin(storageDomain, { backend: 'json' });
    await root.plugin(cacheModule.SessionProjectionCache, { writeEveryEvents: 1000, writeIntervalMs: 60000 });
    await root.plugin(WorkspaceRegistry);
    await root.plugin(promptModule.default, {}); await root.plugin(toolsModule.default); await root.plugin(registryModule);
    const model = { calls: [] };
    root.provide('llm', { prepareCall: async config => ({ config, stream(request) { model.calls.push(request); return stream(request); } }), stream(request) { model.calls.push(request); return stream(request); } });
    await root.plugin(AgentRegistry); await root.plugin(AgentLoop, { maxParallelToolCalls: 1 });
    await root.plugin(SessionQueryEngine); await root.plugin(SessionTitleService, { fallbackMaxWords: 5, fallbackMaxBytes: 100, maxTitleBytes: 200 });
    await root.plugin(LocalAttachmentStore, { dshHome: dir }); await root.plugin(LocalFileSystem, { cwd: dir });
    root.provide('profileContext', { dir }); root.provide('configEditor', { edit: async () => { throw Error('never edits'); } });
    root.provide('remoteAccess', { decide: () => ({ kind: 'allow' }) });
    await root.plugin(defaultModelModule.default, { provider: 'fixture', model: 'native' });
    root.provide('typertGateway', {}); root.provide('typert', { resources: { register() {} }, lookups: { configure() {} }, contexts: { configureHost() {} } });
    root.provide('fileUploads', { registerAgentResolver() { return () => {}; }, bindPrompt() { return { commit() {}, [Symbol.dispose]() {} }; } });
    await root.plugin(controllerModule.default);
    if (autoResume) await root.plugin(autoResumeModule.default, { policy: 'resume', unsettledPolicy: 'ask', settleMs: 60000, ...autoResumeConfig });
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
    const agentSide = remoteAgent();
    async function addHost() {
      const shell = await root.workspaceRegistry.create(join(dir, 'mirror'), 'remote');
      const runtime = acpModule.createAcpRuntime({ store: new acpModule.AcpStore({ storePath: join(dir, 'acp', 'sessions.json') }), connectImpl: agentSide.connect, startTimeoutMs: 5000, getProfile: () => profile });
      runtime.probeRemote = async () => ({ cwd: '/remote/repo', ok: true });
      const replacements = { runtimeFactory: () => runtime, sshFactory: () => ({ run: async () => ({ ok: false, exitCode: 1, stdout: '', stderr: 'none' }), open() { throw Error('none'); }, shutdown() {} }),
        sleepInhibitorFactory: () => ({ update() {}, dispose() {}, get active() { return false; } }),
        kerberosManagerFactory: () => ({ state: () => ({ enabled: false, managed: false, supported: true, phase: 'disabled', credential: 'unknown' }), update: async () => {}, beforeSsh: async () => ({}), dispose() {} }) };
      await root.plugin({ ...hostModule, apply: (ctx, config) => hostModule.apply(ctx, config, replacements) },
        { schemaVersion: 3, profiles: [profile], workspacesV3: [{ id: 'w1', profileId: profile.id, title: 'Remote repository', remotePath: '/remote/repo', mirrorPath: join(dir, 'mirror'), shellWorkspaceId: shell.id }] });
      return shell;
    }
    return { root, post, agent: agentSide, model, addHost };
  }

  const waitForReady = async (host, id) => { await until(async () => (await host.post('acpList', { dshSessionId: id })).sessions[0]?.status === 'ready', 'the remote turn to end'); };
  const markerFile = dir => join(dir, 'native-storage', 'session_auto_resume.json');
  const readMarker = dir => { try { return JSON.parse(readFileSync(markerFile(dir), 'utf8')); } catch { return {}; } };

  if (process.env.CRASH_AUTO_RESUME_PHASE === 'open') {
    // The child Host: a settled application process starts a remote turn, then the process dies without dispose.
    const dir = process.env.CRASH_AUTO_RESUME_DIR;
    const first = await world(dir, { autoResumeConfig: { policy: 'resume', unsettledPolicy: 'resume', settleMs: 0 } });
    const shell = await first.addHost();
    const id = (await first.root.sessionController.commands.create({ workspaceId: shell.id })).sessionId;
    await first.post('selectSessionBackend', { sessionId: id, backend: { type: 'claude', permission: 'plan' } });
    const started = await first.post('acpStart', { dshSessionId: id });
    await first.post('acpQueue', { id: started.session.id, dshSessionId: id, text: 'remote work before the crash', requestId: 'r1', references: [] });
    const live = first.root.sessions.get(id);
    assert.ok(live.snapshotEvents().some(event => event.type === 'user/message' && event.data.id.startsWith('remote-acp-turn:')), 'the remote turn is recorded before the crash');
    await until(() => { const state = readMarker(dir); return state.tables?.running?.[id] !== undefined && state.global?.settled === true; }, 'the auto-resume marker of the remote turn');
    writeSync(1, 'CRASH_RESULT ' + JSON.stringify({ id, conversationId: started.session.id }) + '\n');
    process.exit(0); // an unclean Host stop: no fiber/host/recorder disposal, no turn closer
  }

  test('an unclean Host stop does not let session-auto-resume run a native turn in a remote conversation', async t => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'crash-auto-resume-')));
    const roots = []; t.after(async () => { for (const root of roots) { try { await root.fiber.dispose(); } catch {} } });
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', CRASH_AUTO_RESUME_PHASE: 'open', CRASH_AUTO_RESUME_DIR: dir };
    markRenderChild(env);
    const child = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 60000 });
    assert.equal(child.status, 0, child.stdout + child.stderr);
    const line = child.stdout.split('\n').find(value => value.startsWith('CRASH_RESULT '));
    assert.ok(line, 'the child reports the crashed conversation: ' + child.stdout);
    const { id, conversationId } = JSON.parse(line.slice('CRASH_RESULT '.length));
    assert.ok(readMarker(dir).tables.running[id], 'the crashed Host left the auto-resume marker of the open remote turn');
    // The new Host starts the application's auto-resume service before this plugin, as the profile lists it.
    const second = await world(dir); roots.push(second.root); await second.addHost();
    const live = await until(() => second.root.sessions.get(id), 'the application to resume the saved conversation');
    await until(() => second.root.agents.get(id)?.status === 'idle' && live.snapshotEvents().some(event => event.type === 'turn/end' && event.data.reason.kind === 'aborted' && event.data.reason.reason.kind === 'hook'), 'the application turn to be cancelled by hook');
    const events = live.snapshotEvents();
    const native = events.filter(event => event.type === 'user/message' && event.data.source.kind !== 'user');
    assert.equal(second.model.calls.length, 0, 'the native model is never asked to continue a remote conversation');
    assert.deepEqual(native, [], 'no native input is admitted');
    assert.equal(events.some(event => event.type === 'step/start' || event.type === 'assistant/message' || event.type === 'request/header'), false, 'no native step starts');
    assert.equal(events.filter(event => event.type === 'turn/end' && event.data.reason.kind === 'aborted' && event.data.reason.reason.kind === 'hook').length, 1, 'the application turn ends aborted by hook, not interrupted or disposed');
    await until(() => readMarker(dir).tables?.running?.[id] === undefined, 'the turn/end to clear the application auto-resume marker');
    const answer = await second.post('acpStart', { dshSessionId: id });
    assert.equal(answer.status, 200, JSON.stringify(answer.error ?? null)); assert.equal(answer.ok, true);
    assert.equal(answer.session.id, conversationId, 'the same remote conversation is opened'); assert.equal(answer.session.status, 'ready');
    assert.deepEqual(second.root.sessionProjections.getProjections(live, ['remoteSshRecordedTurns']).values.remoteSshRecordedTurns, { remote: true });
    const next = await second.post('acpQueue', { id: conversationId, dshSessionId: id, text: 'after the crash', requestId: 'r2', references: [] });
    second.agent.latest().gates.at(-1).resolve({ stopReason: 'end_turn' }); await waitForReady(second, id);
    assert.equal(next.ok, true, JSON.stringify(next.error ?? null));
    assert.equal(second.model.calls.length, 0, 'the recovered conversation keeps running on the remote Agent');
    assert.ok(live.deriveMessages().some(message => message.content.some(block => block.text === 'after the crash')), 'the next remote turn is recorded');
    await second.root.fiber.dispose();
    const third = await world(dir); roots.push(third.root); await third.addHost();
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(third.model.calls.length, 0, 'no application auto-resume turn starts after the marker was cleared');
    assert.equal(third.root.agents.get(id), undefined, 'the next Host does not resume the remote conversation with a native Agent');
    await third.root.fiber.dispose();
  });

  test('a native turn the application already started before this plugin loads is cancelled and the conversation opens', async t => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'crash-auto-resume-inflight-')));
    const roots = []; t.after(async () => { for (const root of roots) { try { await root.fiber.dispose(); } catch {} } });
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', CRASH_AUTO_RESUME_PHASE: 'open', CRASH_AUTO_RESUME_DIR: dir };
    markRenderChild(env);
    const child = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 60000 });
    assert.equal(child.status, 0, child.stdout + child.stderr);
    const { id, conversationId } = JSON.parse(child.stdout.split('\n').find(value => value.startsWith('CRASH_RESULT ')).slice('CRASH_RESULT '.length));
    // The application's service starts the native continuation on its own, before the plugin is loaded: its model
    // stream waits, so the turn is genuinely running with its message and first step committed.
    let started = 0;
    const second = await world(dir, { stream: request => (async function* () {
      started++;
      await new Promise(resolve => { if (request.signal.aborted) resolve(); else request.signal.addEventListener('abort', resolve, { once: true }); });
    })() });
    roots.push(second.root);
    const live = await until(() => second.root.sessions.get(id), 'the application to resume the saved conversation');
    await until(() => started === 1 && live.snapshotEvents().some(event => event.type === 'user/message' && event.data.source.kind === 'session-auto-resume') && live.snapshotEvents().some(event => event.type === 'step/start'), 'the native continuation turn to be running');
    await second.addHost();
    const agent = second.root.agents.get(id);
    await until(() => agent?.status === 'idle' && live.snapshotEvents().some(event => event.type === 'turn/end' && event.data.reason.kind === 'aborted' && event.data.reason.reason.kind === 'hook'), 'the running application turn to be cancelled by hook');
    assert.equal(started, 1, 'the already-started native model call is not repeated');
    const answer = await second.post('acpStart', { dshSessionId: id });
    assert.equal(answer.status, 200, JSON.stringify(answer.error ?? null));
    assert.equal(answer.session.id, conversationId); assert.equal(answer.session.status, 'ready');
    assert.equal(second.root.sessionProjections.getProjections(live, ['remoteSshRecordedTurns']).values.remoteSshRecordedTurns.remote, true);
    assert.equal(second.model.calls.length, 1, 'no further native model call happens after the plugin took ownership back');
    await second.root.fiber.dispose();
  });

  test('a native message sent through the application controller to a bound conversation is refused before its first step, and the log still opens', async t => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'native-turn-guard-bound-')));
    const roots = []; t.after(async () => { for (const root of roots) { try { await root.fiber.dispose(); } catch {} } });
    const first = await world(dir, { autoResume: false }); roots.push(first.root); const shell = await first.addHost();
    const id = (await first.root.sessionController.commands.create({ workspaceId: shell.id })).sessionId;
    const selected = await first.post('selectSessionBackend', { sessionId: id, backend: { type: 'claude', permission: 'plan' } });
    assert.equal(selected.ok, true, JSON.stringify(selected.error ?? null));
    const live = first.root.sessions.get(id);
    assert.equal(live.snapshotEvents().some(event => event.type === 'user/message'), false, 'a bound conversation that has recorded no remote message yet');
    const accepted = await first.root.sessionController.prompt({ sessionId: id, requestId: 'native-1', content: [{ type: 'text', text: 'a native message' }], mode: 'queue' }, new AbortController().signal);
    assert.equal(accepted.accepted, true);
    const agent = first.root.agents.get(id);
    await until(() => agent?.status === 'idle' && live.snapshotEvents().some(event => event.type === 'turn/end' && event.data.reason.kind === 'aborted' && event.data.reason.reason.kind === 'hook'), 'the native turn to be refused by hook');
    const events = live.snapshotEvents();
    assert.equal(first.model.calls.length, 0, 'the native model is never called');
    assert.equal(events.some(event => ['step/start', 'system/message', 'assistant/message', 'request/header'].includes(event.type)), false, 'no native step, system message or model request is recorded');
    assert.equal(events.some(event => event.type === 'user/message'), false, 'the refused native message is not recorded');
    assert.equal(agent.inbox.hasPending, false, 'the refused message is not left in the inbox');
    assert.equal(events.filter(event => event.type === 'turn/end' && event.data.reason.kind === 'aborted' && event.data.reason.reason.kind === 'hook').length, 1, 'the native turn ends aborted by hook');
    await first.root.fiber.dispose();
    // A fresh Host loads the stored log: a mid-log system/message would make this read refuse the conversation.
    const second = await world(dir, { autoResume: false }); roots.push(second.root); await second.addHost();
    const resolved = await second.root.sessionController.resolveAgent(id);
    assert.equal(resolved.error, undefined, String(resolved.error ?? ''));
    assert.equal(resolved.agent.status, 'idle');
    assert.equal(second.model.calls.length, 0, 'the next Host starts no native turn');
    await second.root.fiber.dispose();
  });

  test('a scheduled reminder delivered to a remote-recorded conversation is refused, and the remote Agent keeps working', async t => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'native-turn-guard-schedule-')));
    const roots = []; t.after(async () => { for (const root of roots) { try { await root.fiber.dispose(); } catch {} } });
    const first = await world(dir, { autoResume: false }); roots.push(first.root); const shell = await first.addHost();
    const id = (await first.root.sessionController.commands.create({ workspaceId: shell.id })).sessionId;
    await first.post('selectSessionBackend', { sessionId: id, backend: { type: 'claude', permission: 'plan' } });
    const started = await first.post('acpStart', { dshSessionId: id });
    assert.equal(started.ok, true, JSON.stringify(started.error ?? null));
    const queued = await first.post('acpQueue', { id: started.session.id, dshSessionId: id, text: 'remote work before the reminder', requestId: 'r1', references: [] });
    assert.equal(queued.ok, true, JSON.stringify(queued.error ?? null));
    first.agent.latest().gates.at(-1).resolve({ stopReason: 'end_turn' }); await waitForReady(first, id);
    const live = first.root.sessions.get(id);
    assert.ok(live.snapshotEvents().some(event => event.type === 'user/message' && event.data.id.startsWith('remote-acp-turn:')), 'the remote turn is recorded');
    const agent = first.root.agents.get(id);
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'a scheduled reminder' }], source: { kind: 'schedule' } }));
    await until(() => agent.status === 'idle' && live.snapshotEvents().some(event => event.type === 'turn/end' && event.data.reason.kind === 'aborted' && event.data.reason.reason.kind === 'hook'), 'the scheduled native turn to be refused by hook');
    const events = live.snapshotEvents();
    assert.equal(first.model.calls.length, 0, 'the native model is never called');
    assert.equal(events.some(event => event.type === 'step/start' || event.type === 'system/message' || event.type === 'request/header'), false, 'no native step or system message is recorded');
    assert.equal(events.some(event => event.type === 'user/message' && event.data.source?.kind === 'schedule'), false, 'the refused reminder is not recorded as a message');
    assert.equal(agent.inbox.hasPending, false, 'the refused reminder is not left in the inbox');
    const answer = await first.post('acpStart', { dshSessionId: id });
    assert.equal(answer.status, 200, JSON.stringify(answer.error ?? null)); assert.equal(answer.ok, true);
    assert.equal(answer.session.id, started.session.id, 'the same remote conversation is still opened');
    const next = await first.post('acpQueue', { id: started.session.id, dshSessionId: id, text: 'remote work after the reminder', requestId: 'r2', references: [] });
    assert.equal(next.ok, true, JSON.stringify(next.error ?? null));
    first.agent.latest().gates.at(-1).resolve({ stopReason: 'end_turn' }); await waitForReady(first, id);
    assert.equal(first.model.calls.length, 0, 'the conversation keeps running on the remote Agent');
    assert.ok(live.deriveMessages().some(message => message.content.some(block => block.text === 'remote work after the reminder')), 'the next remote turn is recorded: ' + JSON.stringify(live.snapshotEvents().map(event => [event.type, event.data?.turn, event.data?.source?.kind]).slice(-12)));
    await first.root.fiber.dispose();
    const second = await world(dir, { autoResume: false }); roots.push(second.root); await second.addHost();
    const resolved = await second.root.sessionController.resolveAgent(id);
    assert.equal(resolved.error, undefined, String(resolved.error ?? ''));
    await second.root.fiber.dispose();
  });
}
