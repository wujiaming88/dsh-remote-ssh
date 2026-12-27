// What referencing a conversation costs, measured on the installed DSH runtime against conversations in the app's own record format —
// written through the app's own Session, title and persistence services, as the app writes a person's conversations, with nothing in
// them from anyone's machine: every word is made here. Each test measures one thing, prints what it measured, and fails when a limit is
// exceeded. The limits are in LIMITS below: each is what this machine measured (see NOTES in the lead's report) with a margin for a
// slower one. Nothing is contacted and no model runs: the Agent is a stand-in that records what it is prompted with.
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('session-reference-performance.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, readdir, readFile, rm, realpath } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir, cpus, totalmem } from 'node:os';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { createNativeSession } from './helpers/native-session.mjs';
import { HTTP_BASE } from '../lib/protocol.js';
import { MAX_REFERENCE_BYTES, retainConversation } from '../lib/session-reference.js';

const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
if (!installed) {
  test('what referencing a conversation costs is measured and held to limits on the installed DSH runtime', () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 600000 });
    assert.equal(result.status, 0, result.stdout + result.stderr); process.stdout.write(result.stdout);
  });
} else {
  registerHooks({ resolve(specifier, context, next) {
    return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
  } });
  const [cordis, sessionModule, projectionModule, cacheModule, storage, storageJson, storageDomain, persistence, workspaceModule, agentModule, agentLoopModule, queryModule, titleModule, attachmentModule, configModule, hostModule, acpModule] = await Promise.all([
    import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-session-store'), import('@deepseek-ai/dsh-session-projection'), import('@deepseek-ai/dsh-session-projection-cache'),
    import('@deepseek-ai/dsh-storage'), import('@deepseek-ai/dsh-storage-json'), import('@deepseek-ai/dsh-storage-domain'), import('@deepseek-ai/dsh-session-persistence-jsonl'),
    import('@deepseek-ai/dsh-workspace'), import('@deepseek-ai/dsh-agent'), import('@deepseek-ai/dsh-agent-loop'), import('@deepseek-ai/dsh-session-query'), import('@deepseek-ai/dsh-session-title'),
    import('@deepseek-ai/dsh-attachment-local'), import('../lib/config.js'), import('../lib/index.js'), import('../lib/acp.js'),
  ]);
  const { LocalAttachmentStore } = attachmentModule;
  // The app's own list of a Session's state, which selecting a backend for a conversation reads.
  const installedRequire = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
  const nativeListModule = await import(pathToFileURL(join(dirname(installedRequire.resolve('@deepseek-ai/dsh-api-session-controller/package.json')), 'lib/types/list.js')).href);
  const { WorkspaceRegistry } = workspaceModule, { AgentRegistry } = agentModule, { AgentLoop } = agentLoopModule, { SessionQueryEngine } = queryModule, { SessionTitleService } = titleModule;
  const profile = { id: 'p1', name: 'fixture', host: 'example.invalid', user: 'fixture', port: 22, authMethod: 'key', keyPath: '', proxyJump: '', remoteRoot: '~' };
  const MODEL = { kind: 'model', provider: 'fixture', model: 'fixture' };
  const tick = () => new Promise(resolve => setImmediate(resolve));
  async function until(predicate, label, ms = 30000) {
    const end = Date.now() + ms;
    let value = await predicate();
    while (!value) { assert.ok(Date.now() < end, 'Timed out waiting for ' + label); await tick(); value = await predicate(); }
    return value;
  }
  /** The Agent's ACP connection: it records what it is prompted with and answers nothing until told to. */
  function agent(protocolCwd) {
    const connections = [];
    const connect = () => {
      const calls = { prompts: [] }, gates = [], sessionId = 'remote-' + (connections.length + 1);
      const connection = { calls, gates,
        controller: { adapter: { pid: 1 },
          ready: Promise.resolve({ sessionId, protocolCwd, initialize: {
            agentCapabilities: { sessionCapabilities: { fork: {}, title: {} }, promptCapabilities: { image: true, embeddedContext: true } } },
            sessionResponse: { modes: { currentModeId: 'plan', availableModes: ['default', 'plan'].map(id => ({ id, name: id })) }, configOptions: [] } }),
          prompt(blocks) { calls.prompts.push(blocks); const gate = Promise.withResolvers(); gates.push(gate); return gate.promise; },
          async setMode(id) { return { currentModeId: id }; }, async setConfig() { return { configOptions: [] }; },
          async cancel() { gates.at(-1)?.resolve({ stopReason: 'cancelled', response: { stopReason: 'cancelled' } }); return true; },
          async dispose() {}, async close() {} } };
      connections.push(connection);
      return connection.controller;
    };
    return { connections, connect, latest: () => connections.at(-1) };
  }

  async function fixture(t) {
    const directory = await mkdtemp(join(tmpdir(), 'session-reference-perf-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await mkdir(join(directory, 'workspaces'));
    const mirror = await realpath(await mkdtemp(join(directory, 'workspaces', 'mirror-')));
    const root = new cordis.Context();
    await root.plugin(sessionModule.SessionStore); await root.plugin((await import('@deepseek-ai/dsh-session-data-persisted')).PersistedSessionDataService); await root.plugin(projectionModule.SessionProjectionRegistry);
    // Kept as the app keeps a person's conversations by default: each write a zstd frame.
    await root.plugin(persistence, { root: join(directory, 'native-logs') });
    await root.plugin(storage.Storage); await root.plugin(storageJson, { root: join(directory, 'native-storage') }); await root.plugin(storageDomain, { backend: 'json' });
    await root.plugin(cacheModule.SessionProjectionCache, { writeEveryEvents: 1000, writeIntervalMs: 60000 });
    await root.plugin(WorkspaceRegistry);
    root.provide('llm', { stream() { throw Error('Native model must never run'); } });
    root.provide('tools', { list: () => [], register: () => () => {} });
    root.provide('systemPrompt', { variable: () => () => {} });
    await root.plugin(AgentRegistry); await root.plugin(AgentLoop, { maxParallelToolCalls: 1 });
    await root.plugin(SessionQueryEngine); await root.plugin(SessionTitleService, { fallbackMaxWords: 5, fallbackMaxBytes: 100, maxTitleBytes: 200 });
    await root.plugin(LocalAttachmentStore, { dshHome: directory });
    const list = new nativeListModule.ApiSessionList({ sessionProjections: root.sessionProjections, sessionQuery: root.sessionQuery, agents: { get: () => undefined },
      attachments: { imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 1, maxMessageImageBytes: 1024, maxImagePixels: 1, maxImageDimension: 1, mediaTypes: ['image/png'] } }, logger: root.logger }, 5, 100);
    await list.initialize();
    await root.plugin((await import('@deepseek-ai/dsh-fs-local')).LocalFileSystem, { cwd: directory });
    const shell = await root.workspaceRegistry.create(mirror, 'remote');
    const remotePath = '/remote/repo';
    const config = configModule.Config({ schemaVersion: 3, profiles: [profile], workspacesV3: [{ id: 'w1', profileId: profile.id, title: 'Remote repository', remotePath, mirrorPath: mirror, shellWorkspaceId: shell.id }] });
    const agentSide = agent(remotePath);
    const runtime = acpModule.createAcpRuntime({ store: new acpModule.AcpStore({ storePath: join(directory, 'acp', 'sessions.json') }), connectImpl: agentSide.connect, startTimeoutMs: 5000, getProfile: () => profile });
    runtime.probeRemote = async () => ({ cwd: remotePath, ok: true });
    root.provide('profileContext', { dir: directory });
    root.provide('sessionController', { resolveAgent: async id => ({ agent: { session: root.sessions.get(id) } }) });
    root.provide('configEditor', { edit: async () => { throw Error('This fixture never edits the configuration'); } });
    const routes = new Map();
    root.provide('webServer', { register: route => { routes.set(route.path, route); return () => {}; } });
    root.provide('connection', { admit: () => ({ peer: { principal: { kind: 'owner' } } }) });
    root.provide('remoteAccess', { decide: () => ({ kind: 'allow' }) });
    const ssh = { run: async () => ({ ok: false, exitCode: 1, stdout: '', stderr: '' }), open() { throw Error('No remote command is run by this fixture'); }, shutdown() {} };
    const pluginContext = root.extend({ fiber: Object.assign(Object.create(root.fiber), { entry: { id: 'session-reference-perf-entry' } }) });
    await hostModule.apply(pluginContext, config, { runtimeFactory: () => runtime, sshFactory: () => ssh,
      sleepInhibitorFactory: () => ({ update() {}, dispose() {}, get active() { return false; } }),
      kerberosManagerFactory: () => ({ state: () => ({ enabled: false, managed: false, supported: true, phase: 'disabled', credential: 'unknown' }), update: async () => {}, beforeSsh: async () => ({}), dispose() {} }) });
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
    async function call(path, { body } = {}) {
      const request = Readable.from([Buffer.from(JSON.stringify(body ?? {}))]);
      Object.assign(request, { method: 'POST', url: HTTP_BASE + path, headers: { 'x-requested-with': 'XMLHttpRequest' }, aborted: false });
      const response = new Answer();
      await routes.get(HTTP_BASE + '/api').handler(request, response);
      return response;
    }
    const post = async (method, body) => { const response = await call('/api/' + method, { body }); return { status: response.status, ...response.payload }; };
    return { directory, mirror, root, runtime, agent: agentSide, post,
      /** A remote conversation opened for a native Session, through the API, as the page opens one. */
      async open(title) {
        const native = await createNativeSession(root, title, { workspace: shell, meta: { cwd: mirror } });
        const selected = await post('selectSessionBackend', { sessionId: native.id, backend: { type: 'claude', permission: 'plan' } });
        assert.equal(selected.status, 200, JSON.stringify(selected));
        const started = await post('acpStart', { dshSessionId: native.id });
        assert.equal(started.session?.status, 'ready', JSON.stringify(started));
        return { native, id: started.session.id, base: { id: started.session.id, dshSessionId: native.id }, session: runtime.get(started.session.id) };
      },
      async close() { await pluginContext.fiber.dispose(); await root.fiber.dispose(); },
    };
  }

  /**
   * A conversation of the app's own, written as the app writes one and then left closed. `bytes` is roughly how many bytes its words take:
   * messages of about 16,000 bytes each, a person's and the assistant's by turns.
   */
  async function conversation(f, { id, title = 'Made here', messages = [], bytes = 0 }) {
    const handle = await f.root.agents.create({ sessionId: id, meta: { cwd: f.mirror } });
    const session = handle.agent.session;
    const said = [];
    for (const [role, text] of messages) said.push([role, text]);
    for (let index = 0, written = 0; written < bytes; index++, written += 16000) said.push([index % 2 ? 'assistant' : 'user', (index % 2 ? 'Answer ' : 'Question ') + index + ' ' + 'x'.repeat(15980)]);
    for (const [index, [role, text]] of said.entries()) {
      const turn = index + 1, step = { turn, step: 1 };
      session.append('turn/start', { turn });
      if (role === 'user') session.append('user/message', { id: 'm-' + index, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] }, { surfaceOp: 'append' });
      else { session.append('step/start', step); session.append('assistant/message', { ...step, stream: [], message: { id: 'm-' + index, role: 'assistant', source: MODEL, content: [{ type: 'text', text }] } }, { surfaceOp: 'append' }); session.append('step/end', step); }
      session.append('turn/end', { turn, reason: { kind: 'completed' } });
    }
    session.append('session/title', { title, messageSeqs: [], source: { kind: 'user' } });
    await f.root.sessions.flush(session);
    await handle.dispose();
    return id;
  }
  /** Where the app's persistence keeps one conversation's record. */
  async function record(f, id) {
    for (const name of await readdir(join(f.directory, 'native-logs'))) for (const file of ['session.v4.jsonl', 'session.v4.jsonl.zstd']) { const path = join(f.directory, 'native-logs', name, id, file); if (await readFile(path).then(() => true, () => false)) return path; }
    return null;
  }
  /** How long `work` took, and the most memory the process held while it ran, above what it held before. */
  async function measured(work) {
    if (global.gc) global.gc();
    const before = process.memoryUsage().rss;
    let peak = before;
    const sampler = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 2); sampler.unref?.();
    const started = performance.now();
    const value = await work();
    const ms = performance.now() - started;
    clearInterval(sampler);
    return { value, ms, peakBytes: Math.max(peak, process.memoryUsage().rss) - before };
  }
  const machine = () => `${cpus()[0]?.model.trim()} × ${cpus().length}, ${(totalmem() / 2 ** 30).toFixed(0)} GiB, Node ${process.versions.node}, ${process.versions.electron ? 'Electron ' + process.versions.electron : 'node'}`;

  /* ---- The limits ---- */
  // Each is what one machine measured (Apple M3 Pro, 12 cores, 36 GiB; the whole file run alone), times a margin for a slower or
  // busier one — the whole suite runs its files at the same time. This file takes this machine some 75s, near half of it closing the
  // fixture after a 67 MiB conversation was made in it (the same with no send at all: that is the app's services closing, not a measurement). Measured: a listing 47ms (limit 32x); the slowest listing with a
  // query 110ms (5x); reading a 67 MiB record 112ms and one send of it 120ms (64x; and a quarter of the bound after which a person is
  // told, READ_TIMEOUT_MS); the memory one send held 144MiB (11x); three against one 1.11x (to 4.5x); trimming one message of 66 MiB
  // 80ms (37x) holding 154MiB (7x).
  const LIMITS = {
    listMs: 1500, keystrokeMs: 600,
    readLargeMs: 7500, sendLargeMs: 7500, sendLargePeakBytes: 1.5 * 2 ** 30,
    threeOverOne: 4.5, trimHugeMs: 3000, trimHugePeakBytes: 2 ** 30,
  };
  const OWNER = { conversations: 200, largestRecordBytes: 66 * 2 ** 20 };
  const say = (what, numbers) => process.stdout.write(`PERF ${machine()} | ${what} | ${Object.entries(numbers).map(([key, value]) => `${key}=${typeof value === 'number' && key.endsWith('Ms') ? value.toFixed(0) + 'ms' : key.endsWith('Bytes') ? (value / 2 ** 20).toFixed(0) + 'MiB' : value}`).join(' ')}\n`);

  test('listing about two hundred conversations answers quickly and reads no conversation\'s record to do it', async t => {
    const f = await fixture(t);
    try {
      const opened = await f.open('listing');
      // Two hundred conversations, as the owner has; the three last are large, so that reading a record to list one would show.
      for (let index = 0; index < OWNER.conversations - 3; index++) await conversation(f, { id: 'c' + String(index).padStart(3, '0'), title: 'Conversation ' + index, messages: [['user', 'question ' + index], ['assistant', 'answer '.repeat(300)]] });
      for (const index of [1, 2, 3]) await conversation(f, { id: 'large-' + index, title: 'Large ' + index, bytes: 4 * 2 ** 20 });
      // A closed conversation's title reaches the app's cache a moment after it closes: the list is asked for once that has happened.
      const cached = await measured(() => until(async () => (await f.post('sessionReferenceCandidates', { sessionId: opened.base.dshSessionId, query: '' })).candidates.every(candidate => candidate.label !== candidate.sessionId), 'the app\'s cache to hold the titles', 150000));
      // Reading one large record through the app's own query, for comparison.
      const one = await measured(() => f.root.sessionQuery.readSurface('large-1'));
      // What the app's persistence is asked to open while the list is made: a listing reads headers alone.
      const persistenceOf = f.root.sessionQuery._corpus?._persistence;
      assert.equal(typeof persistenceOf?.open, 'function', 'the app keeps a persistence service behind its session query');
      const open = persistenceOf.open; let openedRecords = 0;
      persistenceOf.open = function (...args) { openedRecords++; return open.apply(this, args); };
      const listed = await measured(() => f.post('sessionReferenceCandidates', { sessionId: opened.base.dshSessionId, query: '' }));
      persistenceOf.open = open;
      assert.equal(listed.value.status, 200, JSON.stringify(listed.value).slice(0, 300));
      assert.equal(listed.value.candidates.length, 50, 'fifty are offered, the most of what one message may choose from');
      assert.equal(openedRecords, 0, 'no conversation\'s record was opened to list them: titles come from projections and the cache');
      say(`listing ${OWNER.conversations} conversations (three of 4 MiB) through the Host, after the app cached their titles (${cached.ms.toFixed(0)}ms)`, { listMs: listed.ms, readOne4MiBRecordMs: one.ms, peakBytes: listed.peakBytes });
      assert.ok(listed.ms < LIMITS.listMs, `listing took ${listed.ms.toFixed(0)}ms; the limit is ${LIMITS.listMs}ms`);
      assert.ok(listed.ms < one.ms, 'listing all of them is faster than reading one large record: it does not read the records');
    } finally { await f.close(); }
  });

  test('a listing with a query, asked for each keystroke against two hundred conversations, answers in a fraction of the time a person types', async t => {
    const f = await fixture(t);
    try {
      const opened = await f.open('keystrokes');
      for (let index = 0; index < OWNER.conversations; index++) await conversation(f, { id: 'k' + String(index).padStart(3, '0'), title: 'Conversation ' + index, messages: [['user', 'question ' + index]] });
      await until(async () => (await f.root.sessionQuery.listSessions()).filter(record => record.header.id.startsWith('k')).length, 'the app to list them all', 60000);
      await new Promise(resolve => setTimeout(resolve, 300));
      const keystrokes = ['c', 'co', 'con', 'conv', 'conve', 'conver', 'convers', 'conversa', 'conversat', 'conversat 1', 'conversat 12', 'k1', 'k12', 'k123', 'zz', 'zzz', 'k', 'k0', 'k09', ' Conversation 19'];
      const times = [];
      let found;
      for (const query of keystrokes) {
        const answered = await measured(() => f.post('sessionReferenceCandidates', { sessionId: opened.base.dshSessionId, query }));
        assert.equal(answered.value.status, 200, JSON.stringify(answered.value).slice(0, 300));
        assert.ok(answered.value.candidates.every(candidate => [candidate.sessionId, candidate.label, candidate.displayTitle, candidate.cwd].some(value => typeof value === 'string' && value.toLocaleLowerCase().includes(query.toLocaleLowerCase()))), query);
        if (query === 'k123') found = answered.value.candidates.map(candidate => candidate.sessionId);
        times.push(answered.ms);
      }
      const sorted = [...times].sort((a, b) => a - b), middle = sorted[Math.floor(sorted.length / 2)];
      say(`a listing with a query against ${OWNER.conversations} conversations, per keystroke (${keystrokes.length} keystrokes)`, { medianMs: middle, slowestMs: sorted.at(-1), fastestMs: sorted[0] });
      assert.deepEqual(found, ['k123'], 'the query narrows to what matches');
      assert.ok(sorted.at(-1) < LIMITS.keystrokeMs, `the slowest listing took ${sorted.at(-1).toFixed(0)}ms; the limit is ${LIMITS.keystrokeMs}ms`);
    } finally { await f.close(); }
  });

  test('one send reading a conversation as large as the owner\'s largest: how long, how much memory, and within the bound after which a person is told', async t => {
    const f = await fixture(t);
    try {
      const opened = await f.open('the largest');
      const made = await measured(() => conversation(f, { id: 'largest-record', title: 'As large as the largest', bytes: OWNER.largestRecordBytes }));
      const size = (await readFile(await record(f, 'largest-record'))).length;
      // What the app's own query takes to read it whole — it reads a record whole, in one piece; a streamed reading is not something the
      // app's session query offers — and then what the Host takes to keep only what fits.
      const read = await measured(() => f.root.sessionQuery.readSurface('largest-record'));
      assert.ok(read.value.events.length > 1000, 'the record holds many messages');
      const trimmed = await measured(() => retainConversation({ id: read.value.session.id, cwd: read.value.session.cwd ?? null, events: read.value.events }, 'As large as the largest', MAX_REFERENCE_BYTES));
      assert.ok([3, 4, 5].includes(trimmed.value.stats.retainedMessages), 'the newest messages alone fill the limit: ' + trimmed.value.stats.retainedMessages);
      // The whole of one send, as the page asks for it.
      const sent = await measured(async () => {
        const answer = await f.post('acpQueue', { ...opened.base, text: 'read the largest', requestId: 'r1', references: [{ sessionId: 'largest-record', label: 'As large as the largest' }] });
        assert.equal(answer.status, 200, JSON.stringify(answer).slice(0, 300));
        assert.equal(answer.outcome, 'started');
        return f.agent.latest().calls.prompts[0][1].text;
      });
      assert.ok(Buffer.byteLength(sent.value) <= MAX_REFERENCE_BYTES + 2048, 'what goes to the Agent is within the limit');
      const uncompressed = read.value.events.reduce((sum, event) => sum + Buffer.byteLength(JSON.stringify(event)), 0);
      say(`reading and trimming a record of ${(uncompressed / 2 ** 20).toFixed(0)} MiB uncompressed (${(size / 2 ** 20).toFixed(1)} MiB as kept) at one send; made in ${made.ms.toFixed(0)}ms`,
        { appReadMs: read.ms, appReadPeakBytes: read.peakBytes, keepMs: trimmed.ms, sendMs: sent.ms, sendPeakBytes: sent.peakBytes, surfaceEvents: read.value.events.length });
      assert.ok(uncompressed >= OWNER.largestRecordBytes * 0.9, `the record is as large as the owner's largest: ${(uncompressed / 2 ** 20).toFixed(0)} MiB`);
      assert.ok(read.ms < LIMITS.readLargeMs, `the app took ${read.ms.toFixed(0)}ms to read the record; the limit is ${LIMITS.readLargeMs}ms`);
      assert.ok(sent.ms < LIMITS.sendLargeMs, `one send took ${sent.ms.toFixed(0)}ms; the limit is ${LIMITS.sendLargeMs}ms`);
      assert.ok(sent.peakBytes < LIMITS.sendLargePeakBytes, `one send held ${(sent.peakBytes / 2 ** 20).toFixed(0)}MiB more than before; the limit is ${(LIMITS.sendLargePeakBytes / 2 ** 20).toFixed(0)}MiB`);
      // The Host gives up a read that takes longer than its bound, and tells the person instead of waiting (lib/session-reference.js).
      const { READ_TIMEOUT_MS } = await import('../lib/session-reference.js');
      assert.ok(sent.ms < READ_TIMEOUT_MS / 4, `a send of the largest record must take well under the bound of ${READ_TIMEOUT_MS}ms, or a slower machine would be told it failed`);
      f.agent.latest().gates.at(-1).resolve({ stopReason: 'end_turn' });
      await until(() => opened.session.status === 'ready', 'the turn to end');
    } finally { await f.close(); }
  });

  test('three conversations read in one send take about three times one, and no more than that', async t => {
    const f = await fixture(t);
    try {
      const opened = await f.open('three-or-one');
      const ids = [];
      for (const index of [1, 2, 3]) ids.push(await conversation(f, { id: 'triple-' + index, title: 'Triple ' + index, bytes: 2 ** 20 }));
      const send = async references => {
        const answer = await measured(async () => {
          const sent = await f.post('acpQueue', { ...opened.base, text: 'read', requestId: 'r-' + references.length + '-' + Math.random(), references });
          assert.equal(sent.status, 200, JSON.stringify(sent).slice(0, 300));
          return f.agent.latest().calls.prompts.at(-1).at(-1).text;
        });
        f.agent.latest().gates.at(-1).resolve({ stopReason: 'end_turn' });
        await until(() => opened.session.status === 'ready', 'the turn to end');
        return answer;
      };
      const reference = id => ({ sessionId: id, label: 'Triple ' + id.at(-1) });
      // Asked three times each, one after the other, the quickest taken.
      const quickest = async references => { const times = []; let last; for (let index = 0; index < 3; index++) { const answer = await send(references); times.push(answer.ms); last = answer.value; } return { ms: Math.min(...times), last }; };
      const alone = await quickest([reference(ids[0])]);
      const together = await quickest(ids.map(reference));
      const one = alone.ms, three = together.ms;
      assert.equal(JSON.parse(together.last.split('<referenced-sessions>\n')[1].split('\n</referenced-sessions>')[0]).length, 3, 'one text block holds the three');
      assert.equal(JSON.parse(alone.last.split('<referenced-sessions>\n')[1].split('\n</referenced-sessions>')[0]).length, 1);
      say('one send reading three 1 MiB conversations, against one', { oneMs: one, threeMs: three, ratio: +(three / one).toFixed(2) });
      assert.ok(three < one * LIMITS.threeOverOne + 150, `three took ${three.toFixed(0)}ms against ${one.toFixed(0)}ms for one`);
      assert.ok(three < LIMITS.sendLargeMs, `one send of three took ${three.toFixed(0)}ms; the limit is ${LIMITS.sendLargeMs}ms`);
    } finally { await f.close(); }
  });

  test('a conversation over the limit by a single message is trimmed quickly, however large that one message is', async t => {
    const sizes = [2 ** 20, 16 * 2 ** 20, 66 * 2 ** 20];
    const results = [];
    for (const bytes of sizes) {
      const text = 'huge '.repeat(Math.ceil(bytes / 5));
      const surface = { id: 'single', version: 4, cwd: null, capturedThroughSeq: 1, events: [
        { type: 'user/message', data: { id: 'u', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'small' }] } },
        { type: 'assistant/message', data: { turn: 1, step: 1, stream: [], message: { id: 'a', role: 'assistant', source: MODEL, content: [{ type: 'text', text }] } } }] };
      const kept = await measured(() => retainConversation(surface, 'One huge message', MAX_REFERENCE_BYTES));
      assert.equal(kept.value.data.conversation.length, 1, 'the older message goes first');
      assert.ok(Buffer.byteLength(JSON.stringify(kept.value.data).replaceAll('<', '\\u003c')) <= MAX_REFERENCE_BYTES);
      const words = kept.value.data.conversation[0].text.slice(0, kept.value.data.conversation[0].text.indexOf('\n[… omitted '));
      assert.ok(words.startsWith('huge huge') && words.endsWith('huge '), 'the head and the tail of the message are kept');
      assert.equal(kept.value.stats.omittedBytes, Buffer.byteLength(text) - Buffer.byteLength(words) + 'small'.length, 'what was left out is counted exactly');
      results.push({ bytes, ...kept });
    }
    say('trimming a conversation over the limit by one message', Object.fromEntries(results.flatMap(result => [[`of${result.bytes / 2 ** 20}MiB_ms`, result.ms], [`of${result.bytes / 2 ** 20}MiB_peakBytes`, result.peakBytes]])));
    const largest = results.at(-1);
    assert.ok(largest.ms < LIMITS.trimHugeMs, `trimming one message of 66 MiB took ${largest.ms.toFixed(0)}ms; the limit is ${LIMITS.trimHugeMs}ms`);
    assert.ok(largest.peakBytes < LIMITS.trimHugePeakBytes, `trimming one message of 66 MiB held ${(largest.peakBytes / 2 ** 20).toFixed(0)}MiB more than before; the limit is ${(LIMITS.trimHugePeakBytes / 2 ** 20).toFixed(0)}MiB`);
  });
}
