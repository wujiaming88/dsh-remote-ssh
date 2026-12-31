// Host line coverage, part D: the modern Host's API and transfer routes and its
// Session actions, on the installed DSH runtime. The Host is the real one
// (lib/index.js), applied the way the app applies it, on the real Session,
// projection, persistence, storage, attachment, workspace, Agent, SessionQuery
// and title services. What is stood in is the remote side and the app around the Host:
// the Session runtime is the real one with only the Agent's ACP connection
// replaced, ssh runs each remote command on this machine, and admission, the
// access policy, the profile directory and the SessionController are
// stand-ins. Nothing is contacted and no model runs.
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('coverage-host-d.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm, realpath, chmod, open } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { Readable } from 'node:stream';
import { createReadStream } from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { RequestError } from '@agentclientprotocol/sdk';
import { HTTP_BASE, TRANSFER_RECEIPT_BYTES } from '../lib/protocol.js';
import { spawnShim } from './helpers/ssh-shim.mjs';
import { createNativeSession } from './helpers/native-session.mjs';

const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
if (!installed) {
  test('Host line coverage, part D, runs on the installed DSH runtime', () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 240000 });
    assert.equal(result.status, 0, result.stdout + result.stderr); process.stdout.write(result.stdout);
  });
} else {
  registerHooks({ resolve(specifier, context, next) {
    return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
  } });
  const [cordis, sessionModule, fsModule, projectionModule, storage, storageJson, storageDomain, persistence, workspaceModule, agentModule, agentLoopModule, queryModule, titleModule, attachmentModule, configModule, hostModule, acpModule] = await Promise.all([
    import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-session-store'), import('@deepseek-ai/dsh-fs-local'), import('@deepseek-ai/dsh-session-projection'),
    import('@deepseek-ai/dsh-storage'), import('@deepseek-ai/dsh-storage-json'), import('@deepseek-ai/dsh-storage-domain'), import('@deepseek-ai/dsh-session-persistence-jsonl'),
    import('@deepseek-ai/dsh-workspace'), import('@deepseek-ai/dsh-agent'), import('@deepseek-ai/dsh-agent-loop'), import('@deepseek-ai/dsh-session-query'), import('@deepseek-ai/dsh-session-title'),
    import('@deepseek-ai/dsh-attachment-local'), import('../lib/config.js'), import('../lib/index.js'), import('../lib/acp.js'),
  ]);
  const { LocalAttachmentStore } = attachmentModule;
  const { WorkspaceRegistry } = workspaceModule, { AgentRegistry } = agentModule, { AgentLoop } = agentLoopModule, { SessionQueryEngine } = queryModule, { SessionTitleService } = titleModule;
  const installedRequire = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
  const nativeListModule = await import(pathToFileURL(join(dirname(installedRequire.resolve('@deepseek-ai/dsh-api-session-controller/package.json')), 'lib/types/list.js')).href);

  const profile = { id: 'p1', name: 'fixture', host: 'example.invalid', user: 'fixture', port: 22, authMethod: 'key', keyPath: '', proxyJump: '', remoteRoot: '~' };
  const tick = () => new Promise(resolve => setImmediate(resolve));
  async function until(predicate, label, ms = 5000) {
    const end = Date.now() + ms;
    let value = await predicate();
    while (!value) { assert.ok(Date.now() < end, 'Timed out waiting for ' + label); await tick(); value = await predicate(); }
    return value;
  }

  /** The Agent's ACP connection: what it is asked and what it answers, one connection per start or resume. */
  function agent(protocolCwd) {
    const connections = [];
    const watches = [];
    const connect = options => {
      if (options.control?.watch === true) {
        const watch = { options, notifications: [], closed: 0 };
        let release;
        const initialize = {agentCapabilities: {providers: {}, auth: {status: {}}, quota: {}, sessionCapabilities: {list: {}}},
          _meta: {jetbrains: {air: {capabilities: ['sessionListSubscribe']}}}};
        watch.controller = {
          ready: Promise.resolve({protocolCwd, initialize}), initialize,
          exited: new Promise(resolve => { release = resolve; }),
          async request(method) {
            if (method === 'providers/list') return {providers: [{providerId: 'main', supported: ['anthropic'], required: false, current: {apiType: 'anthropic', baseUrl: 'https://api.anthropic.com'}}]};
            if (method === 'auth/status') return {state: 'authenticated', accounts: [{label: 'Claude subscription', active: true}]};
            if (method === 'quota/status') return {pools: []};
            if (method === '_session/list/subscribe') return {subscriptionId: 'sub-watch'};
            if (method === 'session/list') return {sessions: [{sessionId: 'remote-live', cwd: protocolCwd, title: 'Live', updatedAt: '2026-01-01T00:00:00.000Z'}], nextCursor: null};
            if (method === '_session/list/unsubscribe') return {};
            throw new Error('unexpected watch request ' + method);
          },
          async close() { watch.closed++; release(); }
        };
        watch.notify = (method, params) => {
          watch.notifications.push([method, params]);
          options.onControlNotification?.(method, params);
        };
        watches.push(watch);
        return watch.controller;
      }
      const calls = { prompts: [], steers: [], modes: [], configs: [], cancels: 0, closes: 0, disposes: 0, titles: [], options };
      const gates = [];
      const current = { mode: 'plan', model: 'm1', effort: 'high' };
      const select = (id, name, values) => ({ id, name, category: id === 'effort' ? 'thought_level' : id, type: 'select', options: values.map(value => ({ value, name: value })) });
      const advertised = () => [select('mode', 'Permission', ['default', 'plan', 'acceptEdits', 'bypassPermissions']), select('model', 'Model', ['m1', 'm2']), select('effort', 'Reasoning', ['high', 'low'])].map(option => ({ ...option, currentValue: current[option.id] }));
      const sessionId = 'remote-' + (connections.length + 1);
      const connection = { calls, gates, current, sessionId, cancelError: null,
        notifyControl(method, params) { options.onControlNotification?.(method, params); },
        controller: {
          adapter: { pid: 1 },
          // The directory the Agent reports it is working in is the conversation's remote path from then on.
          ready: Promise.resolve({ sessionId, protocolCwd, initialize: { agentCapabilities: { sessionCapabilities: { fork: {}, title: {} }, promptCapabilities: { image: true, audio: true, embeddedContext: true } }, _meta: { steering: { supported: true, priorities: ['now', 'later'] } } },
            sessionResponse: { modes: { currentModeId: current.mode, availableModes: ['default', 'plan', 'acceptEdits', 'bypassPermissions'].map(id => ({ id, name: id })) }, configOptions: advertised() } }),
          prompt(blocks) { calls.prompts.push(blocks); const gate = Promise.withResolvers(); gates.push(gate); return gate.promise; },
          async steer(blocks, options) { calls.steers.push({ blocks, options }); return { outcome: 'injected' }; },
          async cancel() { calls.cancels++; if (connection.cancelError) throw connection.cancelError; gates.at(-1)?.resolve({ stopReason: 'cancelled', response: { stopReason: 'cancelled' } }); return true; },
          async setMode(id) { calls.modes.push(id); current.mode = id; return { currentModeId: id }; },
          async setConfig(id, value) { calls.configs.push({ id, value }); current[id] = value; return { configOptions: advertised() }; },
          async setTitle(title) { calls.titles.push(title); return { title }; },
          async dispose() { calls.disposes++; },
          async close() { calls.closes++; },
        } };
      connections.push(connection);
      return connection.controller;
    };
    return { connections, connect, watches, latest: () => connections.at(-1) };
  }

  async function fixture(t, { remotePath = '/remote/repo', onCommand = null } = {}) {
    const directory = await mkdtemp(join(tmpdir(), 'host-d-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    // The mirror is one directory below the fixture's own, so that the path to it can be made unreachable.
    await mkdir(join(directory, 'workspaces'));
    const mirror = await realpath(await mkdtemp(join(directory, 'workspaces', 'mirror-')));
    const root = new cordis.Context();
    await root.plugin(sessionModule.SessionStore); await root.plugin((await import('@deepseek-ai/dsh-session-data-persisted')).PersistedSessionDataService); await root.plugin(projectionModule.SessionProjectionRegistry);
    await root.plugin(persistence, { root: join(directory, 'native-logs'), compression: 'none' });
    await root.plugin(storage.Storage); await root.plugin(storageJson, { root: join(directory, 'native-storage') }); await root.plugin(storageDomain, { backend: 'json' });
    await root.plugin(WorkspaceRegistry);
    root.provide('llm', { stream() { throw Error('Native model must never run'); } });
    root.provide('tools', { list: () => [], register: () => () => {} });
    root.provide('systemPrompt', { variable: () => () => {} });
    await root.plugin(AgentRegistry); await root.plugin(AgentLoop, { maxParallelToolCalls: 1 });
    await root.plugin(SessionQueryEngine); await root.plugin(SessionTitleService, { fallbackMaxWords: 5, fallbackMaxBytes: 100, maxTitleBytes: 200 });
    await root.plugin(LocalAttachmentStore, { dshHome: directory });
    // The list projection the sidebar reads a blank Session's metadata through.
    const list = new nativeListModule.ApiSessionList({ sessionProjections: root.sessionProjections, sessionQuery: root.sessionQuery, agents: { get: () => undefined },
      attachments: { imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 1, maxMessageImageBytes: 1024, maxImagePixels: 1, maxImageDimension: 1, mediaTypes: ['image/png'] } }, logger: root.logger }, 5, 100);
    await list.initialize();
    await root.plugin(fsModule.LocalFileSystem, { cwd: directory });
    const shell = await root.workspaceRegistry.create(mirror, 'remote');
    const raw = { schemaVersion: 3, profiles: [profile], workspacesV3: [{ id: 'w1', profileId: profile.id, title: 'Remote repository', remotePath, mirrorPath: mirror, shellWorkspaceId: shell.id }] };
    const config = configModule.Config(raw);
    const agentSide = agent(remotePath);
    const runtime = acpModule.createAcpRuntime({ store: new acpModule.AcpStore({ storePath: join(directory, 'acp', 'sessions.json') }), connectImpl: agentSide.connect, startTimeoutMs: 5000, getProfile: () => profile });
    // No SSH is started for a probe: each Agent answers for itself, as the remote runtime would.
    const probes = { pi: Object.assign(new Error('The remote runtime has not been prepared for Pi'), { code: 'remote_prepare_required' }), traecli: Object.assign(new Error('traecli was not found on the remote PATH'), { code: 'remote_agent_missing' }) };
    runtime.probeRemote = async options => { if (probes[options.agent]) throw probes[options.agent]; return { cwd: remotePath, ok: true }; };
    // The app around the Host. Admission and policy are the contracts the routes use: the policy is asked anew every time.
    const access = { allowed: Infinity, decisions: 0 };
    const routes = [];

    root.provide('profileContext', { dir: directory });
    root.provide('sessionController', { resolveAgent: async id => ({ agent: { session: root.sessions.get(id) } }) });
    root.provide('configEditor', { edit: async () => { throw Error('This fixture never edits the configuration'); } });
    root.provide('webServer', { register: route => { routes.push(route); return () => {}; } });
    root.provide('connection', { admit: () => ({ peer: { principal: { kind: 'owner' } } }) });
    root.provide('remoteAccess', { decide: () => { access.decisions++; return access.decisions <= access.allowed ? { kind: 'allow' } : { kind: 'deny' }; } });
    // Each remote command runs here, through the shell the ssh executor would use.
    const commands = [];
    // A file moves through real pipes: the stand-in for ssh is the one the plain tests use (tests/helpers/ssh-shim.mjs),
    // which can be told to misbehave (`faults.open`) the way a connection can.
    const faults = { open: '' }; const transfers = [];
    const ssh = { run: async (_profile, command, options = {}) => {
      commands.push(command);
      await onCommand?.(command);
      const result = spawnSync('bash', ['-c', command], { input: options.input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      return { ok: result.status === 0, exitCode: result.status, stdout: result.stdout, stderr: result.stderr, ...(result.status ? { code: 'ssh_failed', error: result.stderr.trim() || 'SSH command exited ' + result.status } : {}) };
    }, async open(_profile, command, { signal } = {}) {
      commands.push(command); await onCommand?.(command);
      const child = spawnShim(command, { fault: faults.open }); transfers.push(child); let stderr = '';
      child.stderr.on('data', chunk => { stderr += chunk; });
      const done = new Promise(resolve => child.on('close', code => resolve({ ok: code === 0, exitCode: code, stderr, ...(code ? { code: 'ssh_command_failed', error: stderr.trim() || 'SSH command exited ' + code } : {}) })));
      // As the executor does: a transfer cancelled through its signal has its ssh killed.
      signal?.addEventListener('abort', () => child.kill('SIGKILL'), { once: true });
      return { stdin: child.stdin, stdout: child.stdout, done, touched() {}, cancel() { child.kill('SIGKILL'); } };
    }, shutdown() {} };
    const pluginContext = root.extend({ fiber: Object.assign(Object.create(root.fiber), { entry: { id: 'host-d-entry' } }) });
    await hostModule.apply(pluginContext, config, { runtimeFactory: () => runtime, sshFactory: () => ssh,
      sleepInhibitorFactory: () => ({ update() {}, dispose() {}, get active() { return false; } }),
      kerberosManagerFactory: () => ({ state: () => ({ enabled: false, managed: false, supported: true, phase: 'disabled', credential: 'unknown' }), update: async () => {}, beforeSsh: async () => ({}), dispose() {} }) });
    const route = suffix => { const found = routes.find(item => item.path === HTTP_BASE + suffix); assert.ok(found, 'route ' + suffix); return found; };
    /** What a route answers with: written to as a stream is, and read back as what the browser would have received. */
    class Answer extends EventEmitter {
      constructor({ backpressure = false, leaveAfter = null } = {}) { super(); this.slow = backpressure; this.leaveAfter = leaveAfter; this.headersSent = false; this.destroyed = false; this.status = null; this.headers = null; this.writes = []; }
      writeHead(status, values) { this.status = status; this.headers = values; this.headersSent = true; }
      write(chunk) {
        this.writes.push(Buffer.from(chunk));
        if (this.writes.length === this.leaveAfter) setImmediate(() => this.destroy());
        if (!this.slow) return true; this.slow = false; setImmediate(() => this.emit('drain')); return false;
      }
      end(data) { if (data !== undefined && data !== null) this.write(data); this.ended = true; }
      destroy() { this.destroyed = true; this.emit('close'); }
      get body() { return this.writes.length ? Buffer.concat(this.writes) : null; }
      get payload() { return this.headers?.['content-type']?.startsWith('application/json') && this.body ? JSON.parse(this.body.toString('utf8')) : null; }
    }
    /** A request to a route, as the browser sends one, and what the route answers. `chunks` sends a body in several parts, `abortAfter` loses the page after that many of them,
     * `leaveAfter` loses it while the answer is being written, after that many writes. */
    async function call(path, { method = 'POST', body: value, bytes = null, chunks = null, abortAfter = null, headers = { 'x-requested-with': 'XMLHttpRequest' }, aborted = false, backpressure = false, leaveAfter = null } = {}) {
      const parts = chunks || (bytes ? [bytes] : [Buffer.from(JSON.stringify(value ?? {}))]);
      const request = Readable.from((async function* () { for (const [index, part] of parts.entries()) { yield part; if (index + 1 === abortAfter) request.destroy(new Error('The page went away')); } })());
      Object.assign(request, { method, url: HTTP_BASE + path, headers, aborted });
      const response = new Answer({ backpressure, leaveAfter });
      await (path.startsWith('/api/') ? route('/api') : route(path.split('?')[0])).handler(request, response);
      return response;
    }
    const post = async (method, body) => { const response = await call('/api/' + method, { body }); return { status: response.status, ...response.payload }; };
    return { directory, mirror, shell, gate: dirname(mirror), root, config, raw, runtime, agent: agentSide, access, post, call, commands, route, faults, transfers,
      native: async (title, meta = {}) => await createNativeSession(root, title, { workspace: shell, meta: { cwd: mirror, ...meta } }),
      /** A remote conversation started for a native Session through the API. */
      async start(title) {
        const native = title && typeof title === 'object' ? title : await this.native(title);
        assert.equal((await post('selectSessionBackend', { sessionId: native.id, backend: { type: 'claude', permission: 'plan' } })).status, 200);
        const started = await post('acpStart', { dshSessionId: native.id });
        assert.equal(started.status, 200, JSON.stringify(started));
        assert.equal(started.session.status, 'ready');
        const id = started.session.id;
        return { native, id, base: { id, dshSessionId: native.id }, session: runtime.get(id) };
      },
      async close() { await pluginContext.fiber.dispose(); await root.fiber.dispose(); } };
  }

  /* ------------------------------------------------------------------ *
   * Messages: queued, edited, removed, promoted; changes and refusals
   * ------------------------------------------------------------------ */

  test('while a turn runs, the messages waiting behind it are edited, removed and promoted through the API, and none is admitted once access is revoked', async t => {
    const f = await fixture(t);
    try {
      const { native, base, session } = await f.start('queued-messages');
      // The first message starts a turn at once; the Agent is still answering it.
      const first = await f.post('acpQueue', { ...base, text: 'first', requestId: 'r1' });
      assert.deepEqual([first.status, first.outcome, first.delivery, first.session.status], [200, 'started', 'accepted', 'prompting']);
      const second = await f.post('acpQueue', { ...base, text: 'second', requestId: 'r2' });
      assert.deepEqual([second.outcome, second.delivery, second.session.queuedMessages.map(message => message.requestId)], ['queued', 'queued', ['r2']]);
      const third = await f.post('acpQueue', { ...base, text: 'third', requestId: 'r3' });
      assert.equal(third.outcome, 'queued');
      assert.deepEqual(session.queuedMessages().map(message => message.requestId), ['r2', 'r3']);
      // Asked for again under the same identity, the same message is not admitted a second time.
      const again = await f.post('acpQueue', { ...base, text: 'second', requestId: 'r2' });
      assert.deepEqual([again.status, again.deduplicated, again.session.pendingTurns], [200, true, 3]);
      // Edited where it waits: it keeps its identity and its place in line.
      const edited = await f.post('acpUpdateQueued', { ...base, targetRequestId: 'r2', text: 'second, edited' });
      assert.deepEqual([edited.status, edited.updated, edited.targetRequestId], [200, true, 'r2']);
      assert.deepEqual(session.queuedMessages().map(message => [message.requestId, message.text]), [['r2', 'second, edited'], ['r3', 'third']]);
      const withoutText = await f.post('acpUpdateQueued', { ...base, targetRequestId: 'r2' });
      assert.deepEqual([withoutText.ok, withoutText.error.code, withoutText.error.message], [false, 'bad_request', 'Queued message text is required']);
      // Removed before it starts; what has started is not removed.
      const removed = await f.post('acpRemoveQueued', { ...base, targetRequestId: 'r3' });
      assert.deepEqual([removed.ok, removed.removed, removed.outcome], [true, true, 'removed']);
      assert.deepEqual([session.queuedMessages().map(message => message.requestId), session.pendingTurns], [['r2'], 2]);
      const missing = await f.post('acpRemoveQueued', { ...base, targetRequestId: 'no-such-message' });
      assert.deepEqual([missing.ok, missing.error.code], [false, 'queue_not_found']);
      // Promoted into the running turn: the Agent is steered with it, and it leaves the queue.
      const promoted = await f.post('acpPromoteQueued', { ...base, targetRequestId: 'r2' });
      assert.deepEqual([promoted.ok, promoted.promoted, promoted.outcome, promoted.steering, promoted.session.queuedMessages], [true, true, 'injected', true, []]);
      assert.deepEqual(f.agent.latest().calls.steers, [{ blocks: [{ type: 'text', text: 'second, edited' }], options: { priority: 'now', idempotencyKey: 'r2' } }]);
      const started = await f.post('acpRemoveQueued', { ...base, targetRequestId: 'r2' });
      assert.deepEqual([started.ok, started.error.code], [false, 'queue_already_started']);
      // Access revoked while a request was being prepared is refused at submission, each by the step it was waiting for.
      for (const [method, extra, step] of [['acpQueue', { text: 'never admitted', requestId: 'r4' }, 'Access was revoked before the request was admitted'], ['acpRemoveQueued', { targetRequestId: 'r1' }, 'Access was revoked before queue removal'],
        ['acpUpdateQueued', { targetRequestId: 'r1', text: 'never' }, 'Access was revoked before queue edit'], ['acpPromoteQueued', { targetRequestId: 'r1' }, 'Access was revoked before queue promotion']]) {
        // The route asks the policy twice before the API runs: once before reading the body, once after.
        f.access.allowed = f.access.decisions + 6;
        const refused = await f.post(method, { ...base, ...extra });
        assert.deepEqual([refused.status, refused.ok, refused.error.code, refused.error.message], [403, false, 'remote_access_denied', step], method);
      }
      f.access.allowed = Infinity;
      assert.equal(session.pendingTurns, 1, 'none of the refused requests reached the queue');
      // The journal says the same: one turn, with what was admitted to it.
      const messages = f.runtime.events(base.id, { generation: session.generation, seq: 0 }).events.filter(event => event.type === 'user_message');
      assert.deepEqual(messages.map(event => [event.requestId, event.text, event.delivery]), [['r1', 'first', 'accepted'], ['r2', 'second', 'queued'], ['r3', 'third', 'queued'], ['r2', 'second, edited', 'queued'], ['r2', 'second, edited', 'steered']]);
      f.agent.latest().gates[0].resolve({ stopReason: 'end_turn' });
      await until(() => session.status === 'ready', 'the turn to end');
      // The native Session holds the turn that ran, with both messages that were admitted to it.
      const recorded = native.snapshotEvents().filter(event => ['turn/start', 'user/message', 'turn/end'].includes(event.type));
      assert.deepEqual(recorded.map(event => [event.type, event.data.content?.[0]?.text]), [['turn/start', undefined], ['user/message', 'first'], ['user/message', 'second, edited'], ['turn/end', undefined]]);
    } finally { await f.close(); }
  });

  test('a change is answered with what the Agent confirmed, a change it cannot make is refused by its reason, and a cancel it could not take is reported as failed', async t => {
    const f = await fixture(t);
    try {
      const { base, session } = await f.start('confirmed-changes');
      const mode = await f.post('acpSetMode', { ...base, modeId: 'acceptEdits' });
      assert.deepEqual([mode.ok, mode.modeId, mode.permission, mode.session.permission, mode.session.config.mode], [true, 'acceptEdits', 'acceptEdits', 'acceptEdits', 'acceptEdits']);
      const model = await f.post('acpSetConfig', { ...base, configId: 'model', value: 'm2' });
      assert.deepEqual([model.ok, model.configId, model.value, model.session.config.model, model.session.config.models.currentValue], [true, 'model', 'm2', 'm2', 'm2']);
      assert.deepEqual(f.agent.latest().calls.modes, ['plan', 'acceptEdits'], 'the permission the conversation started with was set first');
      assert.deepEqual(f.agent.latest().calls.configs, [{ id: 'model', value: 'm2' }]);
      for (const [method, extra, code, message] of [
        ['acpSetConfig', { configId: 'model', value: 'no-such-model' }, 'bad_option', 'Config value not advertised'],
        ['acpSetConfig', { configId: 'no-such-option', value: 'x' }, 'config_unsupported', 'Config option not advertised: no-such-option'],
        ['acpSetMode', { modeId: 'no-such-mode' }, 'mode_unsupported', 'Adapter does not advertise mode: no-such-mode'],
        ['acpPermission', { requestId: 'no-such-request', optionId: 'allow' }, 'permission_not_found', null],
        ['acpElicitation', { requestId: 'no-such-request', action: 'accept' }, 'elicitation_not_found', null],
      ]) {
        const refused = await f.post(method, { ...base, ...extra });
        assert.deepEqual([refused.ok, refused.error.code], [false, code], method + ' ' + JSON.stringify(extra));
        if (message) assert.equal(refused.error.message, message);
      }
      // A cancel the Agent could not take is not reported as one that was taken.
      await f.post('acpQueue', { ...base, text: 'first', requestId: 'r1' });
      await f.post('acpQueue', { ...base, text: 'second', requestId: 'r2' });
      f.agent.latest().cancelError = new Error('session/cancel: the connection to the Agent was lost');
      const cancel = await f.post('acpCancel', base);
      assert.deepEqual([cancel.ok, cancel.error.code, cancel.error.message], [false, 'operation_failed', 'session/cancel: the connection to the Agent was lost']);
      assert.deepEqual([session.status, session.pendingTurns, f.agent.latest().calls.cancels], ['prompting', 1, 1], 'the running turn is still running and the queued message was dropped by the Host');
      f.agent.latest().cancelError = null;
      const taken = await f.post('acpCancel', base);
      assert.deepEqual([taken.ok, taken.sent, taken.session.status], [true, true, 'ready']);
    } finally { await f.close(); }
  });

  test('a reader or sender whose access was revoked is refused before a stream opens or a message is sent, with the status of a refusal', async t => {
    const f = await fixture(t);
    try {
      const { base } = await f.start('revoked-reader');
      // The route's own checks passed; the policy changed before the stream began.
      f.access.allowed = f.access.decisions + 6;
      const attach = await f.call('/api/acpAttach', { body: { ...base, cursor: { generation: 'g', seq: 0 } } });
      assert.deepEqual([attach.status, attach.headers['content-type'], attach.payload.ok, attach.payload.error.code, attach.payload.error.message], [403, 'application/json; charset=utf-8', false, 'remote_access_denied', 'Access was revoked before the request was admitted']);
      f.access.allowed = f.access.decisions + 6;
      const prompt = await f.call('/api/acpPrompt', { body: { ...base, text: 'never sent' } });
      assert.deepEqual([prompt.status, prompt.payload.ok, prompt.payload.error.code], [403, false, 'remote_access_denied']);
      assert.deepEqual(f.agent.latest().calls.prompts, [], 'nothing was sent to the Agent');
    } finally { await f.close(); }
  });

  /* ------------------------------------------------------------------ *
   * What the page is offered: Agents, a directory picker, turn boundaries
   * ------------------------------------------------------------------ */

  test('the Agents offered for a connection are those whose remote runtime answered, and each carries what it said', async t => {
    const f = await fixture(t);
    try {
      const offered = await f.post('acpAgents', { profileId: profile.id });
      assert.equal(offered.ok, true);
      assert.deepEqual(offered.agents.map(agent => [agent.id, agent.label ?? null, agent.installed, agent.needsPrepare === true, agent.code ?? null]), [
        ['claude', 'Claude Code', true, false, null], ['codex', 'Codex', true, false, null],
        // An Agent that is not installed carries why, not a name: the page names it from the catalog they share.
        ['pi', null, false, true, 'remote_prepare_required'], ['traecli', null, false, false, 'remote_agent_missing'],
        ['hermes', 'Hermes', true, false, null]]);
      assert.deepEqual(offered.agents[0].runtime, { cwd: '/remote/repo', ok: true });
      assert.match(offered.agents[2].error, /has not been prepared for Pi/);
      assert.match(offered.agents[3].error, /was not found on the remote PATH/);
      assert.equal(offered.authenticated, null);
    } finally { await f.close(); }
  });

  test('a native directory picker is asked only for the two things the Host offers', async t => {
    const f = await fixture(t);
    try {
      f.root.provide('directoryPicker', { capability: () => ({ kind: 'native', pick: async () => '/picked/elsewhere' }) });
      const capability = await f.post('directoryPicker', { action: 'capability' });
      assert.deepEqual([capability.status, capability.ok, capability.kind], [200, true, 'native']);
      const picked = await f.post('directoryPicker', { action: 'pick', path: f.mirror });
      assert.equal(picked.path, '/picked/elsewhere');
      const refused = await f.post('directoryPicker', { action: 'browse', path: '/anywhere' });
      assert.deepEqual([refused.ok, refused.error.code, refused.error.message], [false, 'unsupported_operation', 'Only the official directory-picker capability/pick operations are exposed here']);
    } finally { await f.close(); }
  });

  test('the turn boundaries of a conversation are read from its journal as it was written, and asked for by both of its identities', async t => {
    const f = await fixture(t);
    try {
      const { base, session } = await f.start('turn-boundaries');
      await f.post('acpQueue', { ...base, text: 'first', requestId: 'r1' });
      f.agent.latest().gates[0].resolve({ stopReason: 'end_turn' });
      await until(() => session.status === 'ready', 'the first turn to end');
      await f.post('acpQueue', { ...base, text: 'second', requestId: 'r2' });
      await f.post('acpCancel', base);
      await until(() => session.status === 'ready', 'the second turn to end');
      const ledger = await f.post('acpTurnBoundaries', base);
      assert.deepEqual(ledger.boundaries.map(boundary => [boundary.type, boundary.turnId === ledger.boundaries[0].turnId, boundary.stopReason ?? null]), [
        ['turn_start', true, null], ['stop', true, 'end_turn'], ['turn_start', false, null], ['stop', false, 'cancelled']]);
      assert.equal(ledger.lastSeq, session.eventSeq, 'the ledger is complete to the end of the journal');
      for (const body of [{}, { id: base.id }, { id: base.id, dshSessionId: '' }]) {
        const refused = await f.post('acpTurnBoundaries', body);
        assert.deepEqual([refused.ok, refused.error.code], [false, 'invalid_turn_boundary_request'], JSON.stringify(body));
      }
      const other = await f.post('acpTurnBoundaries', { id: base.id, dshSessionId: 'another-conversation' });
      assert.deepEqual([other.ok, other.error.code], [false, 'binding_mismatch']);
    } finally { await f.close(); }
  });

  test('the Session statistics API is pending until the step ledger catches up, then answers observed turns, steps, model/tool time, TTFT and TPS', async t => {
    const f = await fixture(t);
    try {
      const { base, session } = await f.start('session-metrics');
      const waitMs = ms => new Promise(resolve => setTimeout(resolve, ms));
      await f.post('acpQueue', { ...base, text: 'first', requestId: 'r1' });
      await until(() => f.agent.latest().gates.length === 1, 'the first prompt to reach the Agent');
      const emit = update => session._emitUpdate(update, { sessionId: session.sessionId });
      await waitMs(5);
      emit({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } });
      await waitMs(5);
      emit({ sessionUpdate: 'tool_call', toolCallId: 'call-1', status: 'pending', title: 'Bash' });
      emit({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'completed' });
      await waitMs(5);
      emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answer' } });
      await waitMs(5);
      f.agent.latest().gates[0].resolve({ stopReason: 'end_turn', response: { usage: { inputTokens: 100, outputTokens: 20 } } });
      await until(() => session.status === 'ready', 'the measured turn to end');

      let answer = await f.post('acpSessionMetrics', base);
      assert.equal(answer.ok, true);
      assert.equal(answer.state, 'pending', 'the first ask starts the journal scan and does not answer with a partial reading');
      for (let tries = 0; tries < 200 && answer.state === 'pending'; tries++) { await tick(); answer = await f.post('acpSessionMetrics', base); }
      assert.equal(answer.state, 'ready', JSON.stringify(answer));
      assert.equal(answer.metrics.turns, 1, 'one observed turn drives the native counts');
      assert.equal(answer.metrics.steps, 2, 'both observed steps are counted');
      assert.ok(answer.metrics.llmMs > 0, 'the observed model time is carried for the native dialog');
      assert.ok(answer.metrics.toolMs >= 0, 'tool time is present even when its measured wall is zero');
      assert.equal(answer.metrics.ttft.count, 2, 'both steps had a first streamed chunk');
      assert.ok(answer.metrics.ttft.averageMs > 0);
      assert.ok(answer.metrics.tps > 0, 'the decode window from the first token to each step end');
      const refused = await f.post('acpSessionMetrics', { id: base.id });
      assert.deepEqual([refused.ok, refused.error.code], [false, 'invalid_turn_boundary_request']);
      const other = await f.post('acpSessionMetrics', { id: base.id, dshSessionId: 'another-conversation' });
      assert.deepEqual([other.ok, other.error.code], [false, 'binding_mismatch']);

      // A step scan that cannot read its journal is named unavailable on the next settled turn, never passed off as numbers.
      await f.post('acpQueue', { ...base, text: 'second', requestId: 'r2' });
      await until(() => f.agent.latest().gates.length === 2, 'the second prompt to reach the Agent');
      emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'second answer' } });
      f.agent.latest().gates[1].resolve({ stopReason: 'end_turn', response: { usage: { inputTokens: 10, outputTokens: 5 } } });
      await until(() => session.status === 'ready', 'the second turn to end');
      const realScan = f.runtime.store.scanEvents.bind(f.runtime.store);
      f.runtime.store.scanEvents = async () => { throw Object.assign(new Error('disk'), { code: 'EIO' }); };
      let failed = await f.post('acpSessionMetrics', base);
      for (let tries = 0; tries < 100 && failed.state === 'pending'; tries++) { await tick(); failed = await f.post('acpSessionMetrics', base); }
      assert.deepEqual([failed.ok, failed.state], [true, 'unavailable']);
      f.runtime.store.scanEvents = realScan;
    } finally { await f.close(); }
  });

  /* ------------------------------------------------------------------ *
   * After a reload: a cold conversation is closed or resumed, and the
   * recorder finds the native Session the SessionController resolved
   * ------------------------------------------------------------------ */

  test('a conversation the Host no longer holds is resumed for its close, and ends with its history kept', async t => {
    const f = await fixture(t);
    try {
      const { native, base } = await f.start('cold-close');
      // The Host restarted: nothing of the conversation is live, only its record and journal.
      await f.runtime.detach(base.id, 'runtime_shutdown');
      assert.equal(!!f.runtime.get(base.id), false);
      const withoutConfirm = await f.post('acpClose', { ...base });
      assert.deepEqual([withoutConfirm.ok, withoutConfirm.error.code], [false, 'confirmation_required']);
      const ended = await f.post('acpClose', { ...base, confirm: true });
      assert.deepEqual([ended.ok, ended.closed, ended.historyPreserved, ended.session.status], [true, true, true, 'closed']);
      assert.equal(f.agent.latest().calls.closes, 1, 'the owner the resume reached was told to close');
      assert.ok(f.runtime.store.get(base.id).closedAt > 0);
      const state = await f.post('acpState', base);
      assert.deepEqual([state.ok, state.session.status, state.session.resumable], [true, 'closed', false]);
      const actions = await f.post('sessionActions', { sessionId: native.id });
      assert.deepEqual([actions.canFork, actions.busy], [false, false]);
    } finally { await f.close(); }
  });

  test('a conversation is resumed after the app reloaded with its native Session unloaded: the recorder attaches to the Session the SessionController resolved, and the next turn is recorded in it', async t => {
    const f = await fixture(t);
    try {
      // The native Session belongs to the native Agent the app made for it, as every Session with a history does.
      const nativeHandle = await f.root.agents.create({ sessionId: 'resumed-after-reload', meta: { cwd: f.mirror, agentPreset: 'fixture-preset' } });
      const native = nativeHandle.agent.session;
      await f.shell.attachSession(native.id);
      const { base, session } = await f.start(native);
      await f.post('acpQueue', { ...base, text: 'before the reload', requestId: 'r1' });
      f.agent.latest().gates[0].resolve({ stopReason: 'end_turn' });
      await until(() => session.status === 'ready', 'the turn to end');
      await f.root.sessions.flush(native);
      const before = native.snapshotEvents().length; // Test-only Session reader.
      // The app reloaded: the native Agent is gone, its Session is not in the Store, and the Host holds nothing
      // live. What is kept of the native Session is on disk, through the installed persistence.
      await nativeHandle.dispose();
      assert.equal(f.root.sessions.get(native.id), undefined);
      assert.ok((await f.root.get('sessionPersistence').stat(native.id))?.header, 'the native Session is kept on disk');
      await f.runtime.detach(base.id, 'runtime_shutdown');
      // What the SessionController does for a Session that is not loaded: it asks the Agent registry, which restores it.
      let failWith = null;
      f.root.sessionController.resolveAgent = async id => failWith ? { error: failWith } : { agent: (await f.root.agents.resume({ resumeSessionId: id })).agent };
      failWith = Object.assign(new Error('The native Session could not be restored'), { code: 'native_session_unavailable' });
      const refused = await f.post('acpResume', base);
      // The application's own reason for not restoring the Session is the whole answer, under a code the page can tell apart.
      assert.deepEqual([refused.status, refused.ok, refused.error.code, refused.error.message], [400, false, 'native_session_unreadable', "The application could not load this conversation's history, so its remote Agent was not started: The native Session could not be restored"]);
      failWith = null;
      const resumed = await f.post('acpResume', base);
      assert.equal(resumed.ok, true, JSON.stringify(resumed));
      const restored = f.root.sessions.get(native.id);
      assert.ok(restored, 'the native Session is loaded again');
      assert.deepEqual([resumed.session.status, resumed.session.nativeRecordingError], ['ready', null]);
      // The turn that runs now is recorded in the restored Session, after the turns it already held.
      await f.post('acpQueue', { ...base, text: 'after the reload', requestId: 'r2' });
      f.agent.latest().gates[0].resolve({ stopReason: 'end_turn' });
      await until(() => f.runtime.get(base.id).status === 'ready', 'the turn to end');
      await f.root.sessions.flush(restored);
      const recorded = restored.snapshotEvents().slice(before).filter(event => ['turn/start', 'user/message', 'turn/end'].includes(event.type));
      assert.deepEqual(recorded.map(event => event.type), ['turn/start', 'user/message', 'turn/end']);
      assert.equal(recorded[1].data.content[0].text, 'after the reload');
    } finally { await f.close(); }
  });

  /* ------------------------------------------------------------------ *
   * Files: uploaded for a message, attached by reference and by path, and
   * transferred to and from the workspace
   * ------------------------------------------------------------------ */

  test('a file uploaded for a message and a file of the workspace both reach the Agent with the message, and files move to and from the workspace only as asked', async t => {
    // The workspace's remote path is a directory here, so that each remote command runs on this machine.
    const remote = await realpath(await mkdtemp(join(tmpdir(), 'host-d-remote-')));
    t.after(() => rm(remote, { recursive: true, force: true }));
    let duringCommand = null;
    const f = await fixture(t, { remotePath: remote, onCommand: async () => duringCommand?.() });
    try {
      const { native, base, session } = await f.start('transfers');
      const attachmentPath = id => '/session-attachment-upload?sessionId=' + native.id + '&uploadId=' + id + '&name=notes.txt';
      // The browser uploads a file for this conversation. It is stored once, under the conversation and the upload's identity.
      const uploadId = randomUUID();
      const uploaded = await f.call(attachmentPath(uploadId), { bytes: Buffer.from('the notes, uploaded') });
      const descriptor = uploaded.payload.attachment;
      assert.equal(uploaded.status, 200, JSON.stringify(uploaded) + f.commands.map(command => command.slice(0, 200)).join('\n'));
      assert.deepEqual([uploaded.status, uploaded.payload.ok, descriptor.type, descriptor.name, descriptor.size], [200, true, 'remote_file', 'notes.txt', 19]);
      assert.match(descriptor.version, /^sha256:[0-9a-f]{64}$/);
      assert.ok(descriptor.remotePath.endsWith(uploadId + '/notes.txt'));
      assert.equal(await readFile(descriptor.remotePath, 'utf8'), 'the notes, uploaded');
      // Uploaded again under the same identity with other bytes, it is refused as a conflict and nothing is replaced.
      const again = await f.call(attachmentPath(uploadId), { bytes: Buffer.from('something else') });
      assert.deepEqual([again.status, again.payload.error.code], [409, 'file_conflict']);
      assert.equal(await readFile(descriptor.remotePath, 'utf8'), 'the notes, uploaded');
      const wrongMethod = await f.call(attachmentPath(uploadId), { method: 'GET' });
      assert.deepEqual([wrongMethod.status, wrongMethod.payload.error.code], [405, 'method_not_allowed']);
      // Cancelled while its body was arriving, or its access revoked before anything was written: nothing is written.
      const stored = async () => (await readdir(join(remote, '.dsh-attachments', createHash('sha256').update(native.id).digest('hex')))).sort();
      const before = await stored();
      const cancelled = await f.call(attachmentPath(randomUUID()), { bytes: Buffer.from('never written'), aborted: true });
      assert.deepEqual([cancelled.status, cancelled.payload.error.code, cancelled.payload.error.message], [400, 'upload_cancelled', 'Attachment upload was cancelled']);
      // The route asks the policy three times before the API runs; the upload asks again after the body and before it writes.
      f.access.allowed = f.access.decisions + 3;
      const revokedAfterBody = await f.call(attachmentPath(randomUUID()), { bytes: Buffer.from('never written') });
      assert.deepEqual([revokedAfterBody.status, revokedAfterBody.payload.error.code, revokedAfterBody.payload.error.message], [403, 'remote_access_denied', 'Session upload access was revoked']);
      // The body is forwarded as it arrives, so the check after the body is the one before publication: a refused
    // upload publishes nothing, and its staging file goes with the refusal.
    f.access.allowed = f.access.decisions + 3;
    const stagedThenRefused = randomUUID();
    const revokedBeforePublication = await f.call(attachmentPath(stagedThenRefused), { bytes: Buffer.from('staged, then refused') });
    assert.deepEqual([revokedBeforePublication.status, revokedBeforePublication.payload.error.code, revokedBeforePublication.payload.error.message], [403, 'remote_access_denied', 'Session upload access was revoked']);
    f.access.allowed = Infinity;
    assert.deepEqual(await stored(), before, 'an upload refused after its body publishes nothing and leaves no staging file');
      // A file of the workspace goes with the message by its path, read as it is now.
      await writeFile(join(remote, 'note.txt'), 'a note from the workspace');
      const sent = await f.post('acpQueue', { ...base, text: 'see these', requestId: 'r1', attachments: [descriptor, { path: 'note.txt' }] });
      assert.equal(sent.ok, true, JSON.stringify(sent));
      const prompt = f.agent.latest().calls.prompts.at(-1);
      const reference = 'Uploaded file (reference only; not automatically extracted or executed):\n' + JSON.stringify({ name: 'notes.txt', remotePath: descriptor.remotePath, size: 19 });
      // The uploaded file travels as a reference the Agent can open, never as its bytes; the workspace file as its text.
      assert.deepEqual(prompt.map(block => [block.type, block.text ?? block.resource.text]), [['text', 'see these'], ['text', reference], ['resource', 'a note from the workspace']]);
      // What the journal keeps of them is their name and kind, never their bytes.
      const message = f.runtime.events(base.id, { generation: session.generation, seq: 0 }).events.filter(event => event.type === 'user_message').at(-1);
      assert.deepEqual(message.attachments.map(item => [item.type, item.name, item.mimeType, item.size ?? null]), [['text', 'notes.txt', 'text/plain', 19], ['resource', 'note.txt', 'text/plain', null]]);
      // Another reader resumed the conversation while a message with a file was being prepared: it is not given to the owner that was replaced.
      duringCommand = async () => { duringCommand = null; await f.runtime.detach(base.id, 'replaced-while-preparing'); await f.runtime.resume(base.id); };
      const raced = await f.post('acpQueue', { ...base, text: 'sent to a replaced owner', requestId: 'r2', attachments: [{ path: 'note.txt' }] });
      assert.deepEqual([raced.ok, raced.error.code, raced.error.message], [false, 'binding_mismatch', 'ACP binding changed during queue preparation']);
      assert.equal(f.agent.connections.flatMap(connection => connection.calls.prompts).length, 1, 'nothing was sent to either owner');
      // A path outside the workspace opens read-only for the conversation; the workspace files API still refuses it.
      const outsideDir = await mkdtemp(join(tmpdir(), 'host-d-outside-'));
      t.after(() => rm(outsideDir, { recursive: true, force: true }));
      const outsideText = join(outsideDir, 'report.md'); await writeFile(outsideText, '# Beyond the workspace\n');
      const outsideRead = await f.post('sessionFileText', { sessionId: native.id, path: outsideText });
      assert.deepEqual([outsideRead.status, outsideRead.ok, outsideRead.content, outsideRead.binary], [200, true, '# Beyond the workspace\n', false]);
      const outsideGif = join(outsideDir, 'anim.gif');
      const gifBytes = Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff\x21\xf9\x04\x01\x00\x00\x00\x00\x2c\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02\x44\x01\x00\x3b', 'binary');
      await writeFile(outsideGif, gifBytes);
      const outsideMedia = await f.post('sessionFileMedia', { sessionId: native.id, path: outsideGif });
      assert.deepEqual([outsideMedia.status, outsideMedia.ok, outsideMedia.media, outsideMedia.mimeType, outsideMedia.data],
        [200, true, true, 'image/gif', gifBytes.toString('base64')], 'a GIF outside the workspace reaches the read-only image preview');
      const outsideWorkspaceRead = await f.post('sessionFiles', { sessionId: native.id, action: 'read', path: outsideText });
      assert.deepEqual([outsideWorkspaceRead.ok, outsideWorkspaceRead.error.code], [false, 'path_outside_workspace'], 'sessionFiles remains bounded to the workspace');
      // Files of the workspace itself: up, down, and never over what is there unless asked to.
      const transfer = (route, query, options) => f.call('/session-' + route + '?sessionId=' + native.id + '&' + query, options);
      // The page states the size of what it sends; the remote program waits for exactly that.
      const put = (query, text) => transfer('upload', query + '&size=' + Buffer.byteLength(text), { bytes: Buffer.from(text) });
      await mkdir(join(remote, 'docs'));
      const storedPlan = await put('path=docs%2Fplan.md', '# plan\n');
      assert.deepEqual([storedPlan.status, storedPlan.payload.ok, storedPlan.payload.size, storedPlan.payload.path, storedPlan.payload.sessionId], [200, true, 7, join(f.mirror, 'docs', 'plan.md'), native.id]);
      assert.match(storedPlan.payload.version, /^sha256:[0-9a-f]{64}$/);
      assert.equal(await readFile(join(remote, 'docs', 'plan.md'), 'utf8'), '# plan\n');
      const exists = await put('path=docs%2Fplan.md', '# plan, again\n');
      assert.deepEqual([exists.status, exists.payload.error.code], [409, 'file_exists']);
      assert.equal(await readFile(join(remote, 'docs', 'plan.md'), 'utf8'), '# plan\n');
      const replaced = await put('path=docs%2Fplan.md&overwrite=true', '# plan, revised\n');
      assert.equal(replaced.payload.ok, true);
      const fetched = await transfer('download', 'path=docs%2Fplan.md', { method: 'GET', bytes: Buffer.alloc(0) });
      assert.deepEqual([fetched.status, fetched.body.toString('utf8'), fetched.headers['content-type'], fetched.headers['content-disposition'], fetched.headers['content-length']], [200, '# plan, revised\n', 'application/octet-stream', "attachment; filename*=UTF-8''plan.md", 16]);
      const missing = await transfer('download', 'path=docs%2Fmissing.md', { method: 'GET', bytes: Buffer.alloc(0) });
      assert.deepEqual([missing.status, missing.payload.ok, missing.payload.error.code], [400, false, 'file_io_error']);
      const outside = await put('path=..%2Fescape.md', 'no');
      assert.deepEqual([outside.status, outside.payload.error.code, await readdir(remote).then(names => names.includes('escape.md'))], [400, 'path_outside_workspace', false]);
      const noDirectory = await put('path=nowhere%2Ffile.md', 'no');
      assert.deepEqual([noDirectory.status, noDirectory.payload.ok, /No such file or directory/.test(noDirectory.payload.error.message)], [400, false, true]);
      // An upload whose body is shorter than the page said, or that comes without a size at all.
      const short = await transfer('upload', 'path=docs%2Fplan.md&size=100&overwrite=true', { bytes: Buffer.from('too short') });
      assert.deepEqual([short.status, short.payload.error.code, await readFile(join(remote, 'docs', 'plan.md'), 'utf8')], [400, 'upload_interrupted', '# plan, revised\n']);
      assert.deepEqual((await transfer('upload', 'path=docs%2Fother.md', { bytes: Buffer.from('no size') })).payload.error.code, 'invalid_size');
      assert.deepEqual([(await transfer('download', 'path=docs%2Fplan.md', { bytes: Buffer.alloc(0) })).status], [405]);
    } finally { await f.close(); }
  });

  test('through the routes, a file far larger than 64 MiB moves to and from the workspace byte for byte: a download is streamed under its length and can end with a receipt the page checks; what does not arrive intact is never passed off as the file', { timeout: 180_000 }, async t => {
    const remote = await realpath(await mkdtemp(join(tmpdir(), 'host-d-remote-')));
    t.after(() => rm(remote, { recursive: true, force: true }));
    const f = await fixture(t, { remotePath: remote });
    try {
      const { native } = await f.start('large transfers');
      const SIZE = 96 * 1024 * 1024;
      // The remote file: 96 MiB written a chunk at a time, its digest taken from the same bytes.
      const source = join(remote, 'big.bin'); const hash = createHash('sha256'); const handle = await open(source, 'wx');
      for (let written = 0; written < SIZE; written += 4 * 1024 * 1024) { const chunk = randomBytes(4 * 1024 * 1024); hash.update(chunk); await handle.write(chunk); }
      await handle.close(); const version = 'sha256:' + hash.digest('hex');
      const transfer = (route, query, options) => f.call('/session-' + route + '?sessionId=' + native.id + '&' + query, options);
      const sha = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
      // Down, to a page that takes its time: the route waits for it, and the whole file arrives under the length it promised.
      const down = await transfer('download', 'path=big.bin&receipt=1', { method: 'GET', bytes: Buffer.alloc(0), backpressure: true });
      const file = down.body.subarray(0, down.body.length - TRANSFER_RECEIPT_BYTES);
      assert.deepEqual([down.status, String(down.headers['content-length']), down.body.length, sha(file)], [200, String(SIZE + TRANSFER_RECEIPT_BYTES), SIZE + TRANSFER_RECEIPT_BYTES, version]);
      assert.deepEqual(JSON.parse(down.body.subarray(SIZE).toString('utf8')), { ok: true, version }, 'the receipt says the Host checked what it forwarded');
      // As a link or an image takes it: the file and nothing after it.
      const plain = await transfer('download', 'path=big.bin', { method: 'GET', bytes: Buffer.alloc(0) });
      assert.deepEqual([plain.body.length, String(plain.headers['content-length']), sha(plain.body)], [SIZE, String(SIZE), version]);
      // Up: the same 96 MiB in the parts a request arrives in.
      const bytes = await readFile(source); const parts = []; for (let at = 0; at < SIZE; at += 3 * 1024 * 1024) parts.push(bytes.subarray(at, at + 3 * 1024 * 1024));
      const up = await transfer('upload', 'path=copy.bin&size=' + SIZE, { chunks: parts });
      assert.deepEqual([up.status, up.payload.ok, up.payload.size, up.payload.version], [200, true, SIZE, version]);
      let copy = createHash('sha256'); for await (const part of createReadStream(join(remote, 'copy.bin'))) copy.update(part);
      assert.equal('sha256:' + copy.digest('hex'), version, 'what the remote host holds is what the page sent, byte for byte');
      // A download whose bytes are changed on the way: with a receipt asked for, all of it arrives and the receipt says it is not the file; without one, the response is cut.
      f.faults.open = 'corrupt-down';
      const corrupt = await transfer('download', 'path=big.bin&receipt=1', { method: 'GET', bytes: Buffer.alloc(0) });
      assert.equal(corrupt.body.length, SIZE + TRANSFER_RECEIPT_BYTES);
      assert.deepEqual([JSON.parse(corrupt.body.subarray(SIZE).toString('utf8')).ok, JSON.parse(corrupt.body.subarray(SIZE).toString('utf8')).code, sha(corrupt.body.subarray(0, SIZE)) === version], [false, 'transfer_mismatch', false]);
      const cut = await transfer('download', 'path=big.bin', { method: 'GET', bytes: Buffer.alloc(0) });
      assert.deepEqual([cut.status, cut.destroyed, cut.body.length < SIZE], [200, true, true]);
      // An upload whose bytes are changed on the way: said so, and the file that was there is still the one there.
      await mkdir(join(remote, 'docs')); await writeFile(join(remote, 'docs', 'plan.md'), 'as it was');
      f.faults.open = 'corrupt-up';
      const altered = await transfer('upload', 'path=docs%2Fplan.md&size=' + SIZE + '&overwrite=true', { chunks: parts });
      assert.deepEqual([altered.status, altered.payload.error.code, await readFile(join(remote, 'docs', 'plan.md'), 'utf8')], [400, 'transfer_mismatch', 'as it was']);
      // The page goes away while a download is being sent, and while an upload is still coming: ssh is stopped, and no temporary file is left.
      f.faults.open = '';
      const leaving = transfer('download', 'path=big.bin', { method: 'GET', bytes: Buffer.alloc(0), leaveAfter: 2 });
      assert.equal((await leaving).destroyed, true);
      // The transfer's own process is the one started last; it is waited for, and it was killed.
      const stopped = f.transfers.at(-1); if (stopped.exitCode === null && stopped.signalCode === null) await once(stopped, 'close');
      assert.deepEqual([stopped.exitCode, stopped.signalCode], [null, 'SIGKILL']);
      const lost = await transfer('upload', 'path=copy.bin&size=' + SIZE + '&overwrite=true', { chunks: parts, abortAfter: 1 });
      assert.equal(lost.status, 400);
      const names = async () => (await readdir(remote)).concat(await readdir(join(remote, 'docs')));
      for (let tries = 0; tries < 200 && (await names()).some(name => name.startsWith('.dsh-upload-')); tries++) await new Promise(resolve => setTimeout(resolve, 25));
      assert.deepEqual((await names()).filter(name => name.startsWith('.dsh-upload-')), [], 'no temporary file is left behind');
      assert.equal(sha(await readFile(join(remote, 'copy.bin'))), version, 'and the file that was uploaded before is as it was');
    } finally { await f.close(); }
  });

  /* ------------------------------------------------------------------ *
   * A title given while the workspace cannot be reached
   * ------------------------------------------------------------------ */

  test('a title given to a conversation while its workspace cannot be reached is kept, and its remote rename is recorded as failed with the reason; a conversation without a remote one records nothing', async t => {
    const f = await fixture(t);
    const reachable = async mode => chmod(f.gate, mode);
    try {
      const { native } = await f.start('renamed-while-away');
      const local = await f.native('native-only');
      // The path to the workspace's mirror directory cannot be resolved any more: the directory above it lets nobody in.
      await reachable(0o000);
      try {
        f.root.sessionTitle.rename(native, 'Renamed while the workspace was away');
        f.root.sessionTitle.rename(local, 'A native conversation');
        assert.equal(f.root.sessionTitle.get(native).title, 'Renamed while the workspace was away', 'the title the person gave is the native title');
        // While the workspace is away, nothing can be said about the conversation's remote side either: the reason is the one the system gave.
        const away = await f.post('sessionActions', { sessionId: native.id });
        assert.deepEqual([away.status, away.ok, away.error?.code, /permission denied/.test(away.error?.message)], [400, false, 'EACCES', true], JSON.stringify(away));
      } finally { await reachable(0o700); }
      // Back again: the rename that could not reach the remote Session is recorded as failed, with the reason the system gave, and the native title stands.
      const actions = await until(async () => { const value = await f.post('sessionActions', { sessionId: native.id }); return value.titleSync?.status === 'failed' && value; }, 'the failed rename to be recorded');
      assert.deepEqual([actions.title, actions.titleSync.title, actions.titleSync.status, actions.titleSync.error], ['Renamed while the workspace was away', 'Renamed while the workspace was away', 'failed',
        { code: 'EACCES', message: actions.titleSync.error.message }]);
      assert.match(actions.titleSync.error.message, /permission denied, realpath/);
      assert.deepEqual(f.agent.latest().calls.titles, [], 'the Agent was not asked to rename anything');
      // A conversation without a remote one has no remote rename to keep track of.
      // A conversation of that workspace that has not chosen an Agent has no remote rename to keep track of: nothing is said about one.
      const nativeActions = await f.post('sessionActions', { sessionId: local.id });
      assert.deepEqual([nativeActions.ok, nativeActions.selectionRequired, Object.hasOwn(nativeActions, 'titleSync')], [true, true, false]);
      assert.equal(f.root.sessionTitle.get(local).title, 'A native conversation');
    } finally { await reachable(0o700); await f.close(); }
  });

  /* ------------------------------------------------------------------ *
   * A fork reservation left behind by an interrupted fork
   * ------------------------------------------------------------------ */

  test('a fork reservation left behind by an interrupted fork is released once it is stale, and is left alone while its fork may still be running or has a remote Session', async t => {
    const f = await fixture(t);
    try {
      const nativeHandle = await f.root.agents.create({ sessionId: 'fork-source', meta: { cwd: f.mirror, agentPreset: 'fixture-preset' } });
      const native = nativeHandle.agent.session;
      await f.root.workspaceRegistry.pinSession(native.id);
      await f.root.workspaceRegistry.get(f.raw.workspacesV3[0].shellWorkspaceId).attachSession(native.id);
      const { base, session } = await f.start(native);
      await f.post('acpQueue', { ...base, text: 'a completed turn', requestId: 'r1' });
      f.agent.latest().gates[0].resolve({ stopReason: 'end_turn' });
      await until(() => session.status === 'ready', 'the turn to end');
      // What a durable owner's state carries after the Host was interrupted between reserving the source for a fork
      // and releasing it. The stand-in answers a release the way the durable facade does: the owner is told, and the reservation is gone.
      const released = [];
      const reservedBy = reservation => { session.remoteForkReservation = reservation; session.forking = true; session.releaseFork = async operation => { released.push(operation.operationId); session.remoteForkReservation = null; session.forking = false; }; };
      const operations = new Map(), forkOperation = f.runtime.forkOperation;
      f.runtime.forkOperation = id => operations.get(id) ?? forkOperation(id);
      // Its fork was interrupted three minutes ago and never got a remote Session: it would block every fork from now on.
      operations.set('interrupted-fork', { operationId: 'interrupted-fork', createdAt: Date.now() - 3 * 60 * 1000 });
      reservedBy({ operationId: 'interrupted-fork', childId: 'child-never-made' });
      const forked = await f.post('sessionFork', { sessionId: native.id, operationId: 'fork-after-interruption' });
      assert.equal(forked.ok, true, JSON.stringify(forked));
      assert.deepEqual(released, ['interrupted-fork', 'fork-after-interruption'], 'the stale reservation was released first, the new fork\u2019s own when it was done');
      assert.deepEqual([forked.operation.phase, forked.operation.runState, forked.operation.recoverable, forked.operation.error], ['completed', 'completed', false, null], 'a completed fork has nothing left to recover');
      // The native child is seeded from the source, in the same workspace and with the same Agent preset.
      const child = f.root.sessions.get(forked.sessionId).header;
      assert.deepEqual([child.isSeeded, child.cwd, child.agentPreset, child.id === native.id], [true, f.mirror, 'fixture-preset', false]);
      // A reservation whose fork may still be waiting for its remote answer is left alone, and the new fork is refused.
      operations.set('recent-fork', { operationId: 'recent-fork', createdAt: Date.now() - 10000 });
      reservedBy({ operationId: 'recent-fork', childId: 'child-pending' }); released.length = 0;
      const recent = await f.post('sessionFork', { sessionId: native.id, operationId: 'fork-while-reserved' });
      assert.deepEqual([recent.ok, recent.error.code, released], [false, 'fork_busy', []]);
      // So is one whose remote Session is known to exist, however long ago it was made.
      operations.set('answered-fork', { operationId: 'answered-fork', createdAt: Date.now() - 3 * 60 * 1000, remoteSessionId: 'remote-child' });
      reservedBy({ operationId: 'answered-fork', childId: 'child-made' });
      const answered = await f.post('sessionFork', { sessionId: native.id, operationId: 'fork-after-answered' });
      assert.deepEqual([answered.ok, answered.error.code, released], [false, 'fork_busy', []]);
    } finally { await f.close(); }
  });

  /* ------------------------------------------------------------------ *
   * An owner whose last turn ended in a terminal error
   * ------------------------------------------------------------------ */

  /** Lets a turn end the way a terminal Agent error ends one: an error, then the stop of the same turn. */
  async function failTurn(f, base, session, failure = new RequestError(-32603, 'API Error 429: rate limited')) {
    await f.post('acpQueue', { ...base, text: 'answered with an error', requestId: 'r-failed' });
    const gate = f.agent.latest().gates.at(-1);
    gate.reject(failure);
    await until(() => f.runtime.store.readEvents(base.id, { tail: true, limit: 1 }).events[0]?.type === 'stop', 'the failed turn to be journalled');
    const stop = f.runtime.store.readEvents(base.id, { tail: true, limit: 1 }).events[0];
    // A durable owner reports how its last turn ended; the facade carries that in its state.
    session.remoteExecution = { id: 'owner-failed-turn', epoch: 'epoch-1', taskStatus: 'error', busy: false, pendingTurns: 0 };
    const state = session.state.bind(session);
    session.state = () => ({ ...state(), remoteExecution: session.remoteExecution });
    return { seq: stop.seq, turnId: stop.turnId, requestId: stop.requestId, code: failure.code ?? 'prompt_failed', closeOpId: 'terminal-recovery-close:owner-failed-turn:' + stop.seq };
  }

  test('a resumed conversation whose last turn ended in a terminal error has that owner closed once, and is resumed with the proof of it', async t => {
    const f = await fixture(t);
    try {
      const { base, session } = await f.start('terminal-error-recovery');
      const proof = await failTurn(f, base, session);
      const resumed = await f.post('acpResume', base);
      assert.equal(resumed.ok, true, JSON.stringify(resumed));
      assert.equal(resumed.session.status, 'ready');
      const [failed, replacement] = f.agent.connections;
      assert.deepEqual([failed.calls.closes, failed.calls.disposes], [1, 0], 'the owner of the failed turn was closed once');
      assert.deepEqual(f.runtime.get(base.id).opts.recover, proof, 'the resume that followed was given the proof of the failed turn');
      assert.deepEqual([proof.seq > 4, proof.requestId, proof.code, proof.closeOpId], [true, 'r-failed', -32603, 'terminal-recovery-close:owner-failed-turn:' + proof.seq]);
      assert.notEqual(f.runtime.get(base.id), session, 'the conversation is carried on by a new Session');
    } finally { await f.close(); }
  });

  test('a resumed conversation whose last turn ended with an ACP v2 agent_error recovers the failed owner once', async t => {
    const f = await fixture(t);
    try {
      const { base, session } = await f.start('terminal-agent-error-recovery');
      const proof = await failTurn(f, base, session, Object.assign(new Error('exceeded retry limit, last status: 429 Too Many Requests'), { code: 'agent_error' }));
      assert.equal(proof.code, 'agent_error');
      const resumed = await f.post('acpResume', base);
      assert.equal(resumed.ok, true, JSON.stringify(resumed));
      assert.equal(resumed.session.status, 'ready');
      const [failed, replacement] = f.agent.connections;
      assert.deepEqual([failed.calls.closes, failed.calls.disposes], [1, 0], 'the old failed owner is replaced once');
      assert.deepEqual(f.runtime.get(base.id).opts.recover, proof, 'the replacement receives the agent_error proof of the failed turn');
      assert.notEqual(f.runtime.get(base.id), session, 'the conversation continues on a new Session');
    } finally { await f.close(); }
  });

  test('a resumed conversation whose link had dropped is attached again, and the owner it reaches is not closed on the stale evidence of the one before', async t => {
    const f = await fixture(t);
    try {
      const { base, session } = await f.start('reattach-after-drop');
      await failTurn(f, base, session);
      // The ssh link to the owner dropped; the facade is still registered, and knows it is disconnected.
      session.transportState = 'disconnected';
      const resumed = await f.post('acpResume', base);
      assert.equal(resumed.ok, true, JSON.stringify(resumed));
      const replacement = f.runtime.get(base.id);
      assert.deepEqual([resumed.session.status, replacement.status, replacement === session], ['ready', 'ready', false]);
      assert.deepEqual([f.agent.connections[0].calls.closes, f.agent.connections[0].calls.disposes], [0, 1], 'the disconnected facade was let go, and nothing was closed on the stale proof');
      assert.equal(f.agent.latest().calls.options.recover, undefined, 'the owner reached is a new one: nothing of the failed turn is sent to it');
      // What the page is told about it: a conversation that is running, not one that is detached.
      const state = await f.post('acpState', base);
      assert.deepEqual([state.ok, state.session.status, state.session.lifecycle, state.session.detached], [true, 'ready', 'active', false]);
    } finally { await f.close(); }
  });

  test('the image routes apply registers reach their stores through the timer made in apply, not a timer that exists only inside createHost', async t => {
    const f = await fixture(t);
    try {
      const { native } = await f.start('image-route-timer');
      const before = (await f.post('hostMetrics', { sessionId: native.id })).latency?.['image.read']?.count ?? 0;
      for (const [path, code] of [
        ['/message-image?index=0', 'invalid_message_identity'],
        ['/output-image?fromSeq=1&throughSeq=1', 'invalid_image_request'],
        ['/tool-image?seq=1', 'invalid_image_request'],
      ]) {
        const answer = await f.call(path, { method: 'GET' });
        assert.equal(answer.status, 404, path);
        assert.equal(answer.payload.error.code, code, path + ': the handler reached the store, not an undefined timer');
      }
      const after = await f.post('hostMetrics', { sessionId: native.id });
      assert.equal((after.latency?.['image.read']?.count ?? 0) - before, 3, 'each read is timed by the wrapper the three routes share');
    } finally { await f.close(); }
  });

  test('the Agent metadata route streams status, quota and list changes and releases its watch when the page leaves', async t => {
    const f = await fixture(t);
    try {
      const native = await f.native('control-stream');
      const response = await f.call('/api/acpControlEvents', { body: { sessionId: native.id, agent: 'claude', topics: ['status', 'sessions'] } });
      const frames = () => response.writes.flatMap(chunk => String(chunk).split('\n').filter(Boolean).map(line => JSON.parse(line)));
      await until(() => frames().some(frame => frame.type === 'status') && frames().some(frame => frame.type === 'sessions'), 'initial control frames');
      assert.equal(frames().find(frame => frame.type === 'status').auth.state, 'authenticated');
      assert.equal(frames().find(frame => frame.type === 'sessions').sessions[0].sessionId, 'remote-live');
      const watch = f.agent.watches.at(-1);
      watch.notify('auth/status_update', { state: 'unauthenticated', accounts: [] });
      watch.notify('quota/status_update', { pools: [{ poolId: 'p', meters: [] }] });
      watch.notify('_session/list/changes', { subscriptionId: 'sub-watch', sessions: [{ sessionId: 'remote-live', title: 'Live 2', updatedAt: '2026-01-02T00:00:00.000Z' }], removed: [] });
      await until(() => frames().some(frame => frame.type === 'auth') && frames().some(frame => frame.type === 'quota') && frames().some(frame => frame.type === 'sessions_changed'), 'pushed control frames');
      assert.equal(frames().find(frame => frame.type === 'auth').auth.state, 'unauthenticated');
      assert.equal(frames().find(frame => frame.type === 'sessions_changed').sessions[0].title, 'Live 2');
      assert.ok(watch.notifications.length >= 3);
      response.destroy();
      await until(() => watch.closed > 0, 'watch closed after the page left');
    } finally { await f.close(); }
  });

  test('status metadata reuses the live Session connection and receives its auth and quota pushes', async t => {
    const f = await fixture(t);
    try {
      const { native, session } = await f.start('active-control');
      assert.equal(f.runtime.findActive(native.id), session);
      const connection = f.agent.connections.at(-1);
      connection.notifyControl('auth/status_update', { state: 'authenticated', accounts: [{ label: 'Claude subscription', active: true }] });
      connection.notifyControl('quota/status_update', { pools: [{ poolId: 'p', meters: [] }] });
      assert.equal(session.controlSnapshot().quota.pools[0].poolId, 'p');
      const response = await f.call('/api/acpControlEvents', { body: { sessionId: native.id, agent: 'claude', topics: ['status'] } });
      const frames = () => response.writes.flatMap(chunk => String(chunk).split('\n').filter(Boolean).map(line => JSON.parse(line)));
      await until(() => frames().some(frame => frame.type === 'status'), 'active status snapshot');
      const status = frames().find(frame => frame.type === 'status');
      assert.equal(f.agent.watches.length, 0, 'no second Agent process is opened for status');
      assert.equal(status.auth.accounts[0].label, 'Claude subscription');
      assert.deepEqual(status.quota.pools, [{ poolId: 'p', meters: [] }]);
      connection.notifyControl('quota/status_update', { pools: [{ poolId: 'p2', meters: [] }] });
      await until(() => frames().some(frame => frame.type === 'quota'), 'quota push');
      assert.equal(frames().find(frame => frame.type === 'quota').quota.pools[0].poolId, 'p2');
      response.destroy();
      await until(() => response.destroyed, 'stream closed');
    } finally { await f.close(); }
  });
}
