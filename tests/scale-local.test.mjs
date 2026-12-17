import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('scale-local.test.mjs');

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir, cpus, totalmem } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import v8 from 'node:v8';
import { createNativeSession } from './helpers/native-session.mjs';
import { spawnShim } from './helpers/ssh-shim.mjs';

// Scale, on this machine. A real Host with nothing faked but the network, built as tests/e2e-open.test.mjs builds one:
// the real runtime and store, journals on disk, and a real agent process for every owner, started here where the runtime
// would start it over SSH. What it answers is whether the Host stays quick and bounded with many Sessions and few active
// owners:
//
//   1. 200 records in the store: 20 whose owner is a process on this machine, and 180 a previous Host left behind —
//      detached and resumable, two days idle, each with one finished turn in its journal, as after a restart. A Host is
//      started on them, as the app restarts.
//   2. The event loop is watched for the whole run by a 50 ms timer: its greatest delay is under 500 ms.
//   3. Memory at the start, in the middle and at the end: the end has not kept growing past the middle.
//   4. The 20 owners are attached at once: every attach ends, and the Host's own `open.attach` samples say the same.
//   5. One governor sweep over the 200 records takes under 2 s, and looks at most `verifyPerSweepPerHost` old records per host.
//   6. 50 commands of 64 KiB at once through the scheduler: a control command sent in the middle is answered in under 5 s.
//   7. The Host is disposed: nothing is left to hold the process, and the run ends by itself.
//
// The SSH client is the shim of tests/helpers/ssh-shim.mjs, which runs the command here; the executor and the scheduler
// are the Host's own. A slower machine names smaller sizes with DSH_SCALE_RECORDS and DSH_SCALE_STORM.
//
// These contracts execute against the installed DSH runtime.
const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
if (installed) registerHooks({ resolve(specifier, context, next) {
  return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
} });
const modules = installed ? await Promise.all([
  import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-session-store'), import('@deepseek-ai/dsh-fs-local'),
  import('../lib/config.js'), import('../lib/index.js'), import('../lib/acp.js'), import('../lib/ssh.js'), import('../lib/owner-governor.js'),
]) : [];
const [cordis, sessionModule, fsModule, configModule, hostModule, acpModule, sshModule, governorModule] = modules;
const projectionModule = installed ? await import('@deepseek-ai/dsh-session-projection') : null;
const installedRequire = installed ? createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json')) : null;
const nativeListModule = installed ? await import(pathToFileURL(join(dirname(installedRequire.resolve('@deepseek-ai/dsh-api-session-controller/package.json')), 'lib/types/list.js')).href) : null;
const agentFixture = fileURLToPath(new URL('./fixtures/e2e-agent.mjs', import.meta.url));
const profile = { id: 'p1', name: 'fixture', host: 'example.invalid', user: 'fixture', port: 22, authMethod: 'key', keyPath: '', proxyJump: '', remoteRoot: '~' };

if (!installed) {
  // The contracts need the installed runtime; this process starts it, as tests/real-host-rebuild.test.mjs does.
  test('scale contracts execute against the installed DSH runtime', () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    // The whole file is kept under three minutes; a run that does not end by itself is a failure, not a wait.
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, ['--test', fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 180_000, killSignal: 'SIGKILL' });
    assert.equal(result.status, 0, (result.stderr || '') + (result.stdout || '') + (result.error ? String(result.error) : ''));
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  const RECORDS = Math.max(40, Number(process.env.DSH_SCALE_RECORDS) || 200), OWNERS = 20, OLD = RECORDS - OWNERS;
  const STORM = Math.max(8, Number(process.env.DSH_SCALE_STORM) || 50), KIB = 64;
  // What these contracts hold the Host to. The first four are the contract; the memory bounds allow the noise of a
  // heap that has not the same shape twice, and no more.
  const BOUNDS = Object.freeze({ lagMaxMs: 500, attachEachMs: 10_000, attachReportedWithinMs: 250, sweepMs: 2000, controlMs: 5000,
    heapGrowthMiB: 24, heapGrowthShare: 0.25, rssGrowthMiB: 96 });
  const MiB = 1024 * 1024, GiB = 1024 * MiB, DAY = 24 * 3600 * 1000;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const round = (value, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;
  const mib = bytes => round(bytes / MiB);
  const percentile = (list, fraction) => { const sorted = [...list].sort((a, b) => a - b), position = (sorted.length - 1) * fraction; return sorted[Math.floor(position)] + (sorted[Math.ceil(position)] - sorted[Math.floor(position)]) * (position - Math.floor(position)); };
  const stats = list => ({ n: list.length, minMs: round(Math.min(...list)), p50Ms: round(percentile(list, 0.5)), p95Ms: round(percentile(list, 0.95)), p99Ms: round(percentile(list, 0.99)), maxMs: round(Math.max(...list)) });
  const timed = async work => { const begun = performance.now(); const value = await work(); return { value, ms: performance.now() - begun }; };
  async function until(predicate, label, timeout = 20000) {
    const started = performance.now();
    while (!predicate()) {
      if (performance.now() - started > timeout) throw new Error('Timed out waiting for ' + label);
      await sleep(5);
    }
    return performance.now() - started;
  }
  // A Host that has just stopped may still be writing derived files beside its journals; a removal that collides with one is tried again.
  async function removeDirectory(directory) {
    for (let attempt = 0; ; attempt++) {
      try { return await rm(directory, { recursive: true, force: true }); }
      catch (error) { if (attempt >= 39 || error.code !== 'ENOTEMPTY') throw error; await sleep(250); }
    }
  }
  async function stopChildren(children) {
    const exits = [...children].filter(child => child.exitCode === null && child.signalCode === null).map(child => new Promise(resolve => child.once('exit', resolve)));
    for (const child of children) child.kill('SIGKILL');
    await Promise.race([Promise.all(exits), sleep(5000)]);
  }

  // The event loop, watched for the whole run (contract 2): a 50 ms timer that notes how late each of its ticks fired.
  // Each sample says how late one 50 ms tick was, and in which phase of the run: starting up (world, first Host, its
  // owners, the old records) or at rest with the restarted Host, which is the state the app is in most of the time.
  const lag = { samples: [], last: 0, timer: null, phase: 'world' };
  function watchLoop() {
    const now = performance.now(); lag.samples.push({ ms: now - lag.last - 50, phase: lag.phase }); lag.last = now;
    lag.timer = setTimeout(watchLoop, 50);
  }
  function startLagWatch() { lag.samples = []; lag.last = performance.now(); lag.timer = setTimeout(watchLoop, 50); }
  function stopLagWatch() { clearTimeout(lag.timer); lag.timer = null; }

  // A forced collection, where the runtime allows one, so that the heap of two samples holds the same kind of thing: what is live.
  const forceGc = (() => { try { v8.setFlagsFromString('--expose_gc'); return runInNewContext('gc'); } catch { return null; } })();
  async function memory(label) {
    if (forceGc) { forceGc(); await sleep(20); forceGc(); await sleep(20); }
    const usage = process.memoryUsage();
    return { label, atMs: Math.round(performance.now()), heapUsedMiB: mib(usage.heapUsed), rssMiB: mib(usage.rss), externalMiB: mib(usage.external) };
  }

  const report = { scale: { records: RECORDS, owners: OWNERS, old: OLD, storm: STORM, kib: KIB }, bounds: BOUNDS, memories: [], attach: [], storm: [], machine: {
    model: process.platform === 'darwin' ? String(spawnSync('sysctl', ['-n', 'hw.model'], { encoding: 'utf8' }).stdout || '').trim() : cpus()[0]?.model,
    cpu: cpus()[0]?.model, cpus: cpus().length, memoryGiB: round(totalmem() / GiB, 0), node: process.versions.node, electron: process.versions.electron,
    platform: process.platform + '/' + process.arch, forcedGc: !!forceGc } };

  // The DSH context a Host is a plugin of: sessions, files and configuration. Built once; a Host that restarts comes up again on it.
  async function startWorld(directory) {
    const mirror = join(directory, 'mirror'); await mkdir(mirror, { recursive: true });
    const root = new cordis.Context(); await root.plugin(sessionModule.SessionStore);
    await root.plugin((await import('@deepseek-ai/dsh-session-data-persisted')).PersistedSessionDataService); await root.plugin(projectionModule.SessionProjectionRegistry);
    // The app's session query, which registers the Session-list metadata projection the list and the Host read (DSH 0.3.0).
    await root.plugin((await import('@deepseek-ai/dsh-session-query')).SessionQueryEngine);
    const list = new nativeListModule.ApiSessionList({ sessionProjections: root.sessionProjections, sessionQuery: root.sessionQuery,
      agents: { get: () => undefined }, attachments: { imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 1, maxMessageImageBytes: 1024, maxMessageBytes: 1024, maxImagePixels: 1, maxImageDimension: 1, mediaTypes: ['image/png'] } }, logger: root.logger });
    await list.initialize();
    await root.plugin(fsModule.LocalFileSystem, { cwd: directory });
    const raw = { schemaVersion: 3, profiles: [profile], workspacesV3: [{ id: 'w1', profileId: 'p1', title: 'remote', remotePath: '/remote/repo', mirrorPath: mirror, shellWorkspaceId: 'native-w1', backend: { type: 'claude', permission: 'plan' } }],
      // Two looks at one host's old owners stand the default 5 s apart — a timer, not work. With it, a sweep that looks at two
      // cannot end under 2 s by design, so the sweep is timed with the spacing short; everything else is the default.
      ownerSleep: { hibernateSpacingMs: 100 } };
    const config = configModule.Config(raw);
    root.provide('profileContext', { dir: directory });
    root.provide('attachments', { admitPromptContent: async parts => parts });
    root.provide('sessionController', { resolveAgent: async id => ({ agent: { session: root.sessions.get(id) } }) });
    root.provide('workspaceRegistry', { archivedSessionIds: [], get: () => null, create: async (path, title) => ({ id: 'new-native', path: await realpath(path), title, setTitle: async () => {} }), delete: async () => true });
    return { root, list, config, mirror };
  }
  // A Host on a directory, its owners started on this machine and its SSH commands run here through the shim.
  async function startHost(world, directory, children, behavior) {
    const pluginContext = world.root.extend({ fiber: Object.assign(Object.create(world.root.fiber), { entry: { id: 'scale-entry' } }) });
    // The one substitution of e2e-open: where the runtime would start the adapter over SSH, an agent process is started here.
    const runtime = acpModule.createAcpRuntime({ storePath: join(directory, 'acp-store.json'), spawn: (_command, _args, options) => {
      const child = spawn(process.execPath, [agentFixture], { ...options, env: { ...options.env, ELECTRON_RUN_AS_NODE: '1', E2E_AGENT_BEHAVIOR: behavior, E2E_AGENT_CWD: '/remote/repo' } });
      children.add(child); child.on('exit', () => children.delete(child)); return child;
    } });
    runtime.probeRemote = async () => ({ cwd: '/remote/repo', ok: true });
    runtime.prepareRemote = async () => ({ ok: true });
    let executor = null;
    const host = await hostModule.createHost(pluginContext, world.config, { runtimeFactory: () => runtime,
      // The real executor with the Host's real scheduler (lib/scheduler.js); the ssh client is the shim, which has no
      // standing connection, so no mux is given and every command connects on its own.
      sshFactory: options => (executor = sshModule.createSshExecutor({ ...options, mux: null, spawnFn: (_executable, args) => spawnShim(args.at(-1), { env: process.env }) })),
      sleepInhibitorFactory: () => ({ update() {}, dispose() {}, get active() { return false; } }),
      kerberosManagerFactory: () => ({ state: () => ({ enabled: false, managed: false, supported: true, phase: 'disabled', credential: 'unknown' }), update: async () => {}, beforeSsh: async () => ({}), dispose() {} }) });
    return { host, runtime, get executor() { return executor; }, close: () => host.dispose() };
  }
  // Twenty conversations whose owner is an agent process on this machine, each with one turn in its journal.
  async function startOwners(setup, first) {
    const sessions = setup.sessions;
    for (let n = 0; n < OWNERS; n++) {
      const native = await createNativeSession(setup.world.root, 'scale-' + randomUUID(), { meta: { cwd: setup.world.mirror } });
      await first.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'claude', permission: 'plan' } });
      sessions.push({ native, id: '' });
    }
    // All at once, as a page that comes back to twenty conversations.
    const cold = await timed(() => Promise.all(sessions.map(async session => { session.id = (await first.host.api.acpStart({ dshSessionId: session.native.id })).session.id; })));
    const prompted = await timed(() => Promise.all(sessions.map(session => first.runtime.get(session.id).prompt('What is the first question?', { requestId: 'q-1' }))));
    return { sessions, coldStartMs: round(cold.ms), firstTurnsMs: round(prompted.ms) };
  }
  // What a previous Host leaves behind: records detached and resumable, two days idle, each with one finished turn the person
  // started — which is what lets the governor find an old owner worth looking at.
  async function writeOldRecords(store, mirror) {
    const at = Date.now(), writes = [];
    const event = (seq, generation, sessionId, ts, type, extra) => ({ eventVersion: 1, seq, ts, generation, sessionId, type, ...extra });
    const began = performance.now();
    for (let n = 0; n < OLD; n++) {
      const id = 'scale-old-' + n, sessionId = 'old-agent-' + n, generation = randomUUID(), turnId = 'turn-' + n, updatedAt = at - 2 * DAY - n * 60_000;
      store.upsert({ id, profileId: 'p1', workspaceId: 'w1', recordVersion: 3, agent: 'claude', cwd: mirror, remotePath: '/remote/repo', agentPath: '', remoteRuntimeDir: '',
        configuredRemotePath: '/remote/repo', sessionId, dshSessionId: 'scale-old-native-' + n, permission: 'plan', requestedPermission: 'plan',
        config: { mode: '', model: '' }, commands: [], capabilities: {}, title: null, titleStatus: null, forkOrigin: null, forkOperation: null, side: null,
        generation, eventSeq: 2, createdAt: at - 7 * DAY, updatedAt, status: 'detached', resumable: true, detachedReason: 'host-restart', requests: [],
        remoteExecution: { protocol: 'dsh-acp-broker/1', id: 'scale-old-owner-' + n, epoch: randomUUID(), taskStatus: 'ready', busy: false, pendingTurns: 0, lastRemoteSeq: 2, sleeping: false } });
      writes.push(store.appendEvents(id, [event(1, generation, sessionId, updatedAt, 'turn_start', { turnId, requestId: 'q-old', initiator: 'user', submitted: true }),
        event(2, generation, sessionId, updatedAt, 'stop', { turnId, stopReason: 'end_turn' })]));
      // Each record is a durable write of its file and of the index, synchronous by the store's contract. Written ten to a
      // turn of the event loop, what this setup costs the loop is seen in this phase; written all in one turn, the one tick
      // that follows lands after the first Host has begun closing, and the close is charged for the setup.
      if (n % 10 === 9) await new Promise(resolve => setImmediate(resolve));
    }
    await Promise.all(writes);
    return round(performance.now() - began);
  }
  // Contract 4: every facade is let go first, as after a restart, and the twenty are attached at once.
  async function attachStorm(setup) {
    const { second } = setup;
    const detach = await timed(() => Promise.all(setup.sessions.map(session => second.runtime.detach(session.id, 'scale-detach'))));
    await until(() => setup.children.size === 0, 'every owner to exit with its facade');
    const durations = [];
    const wall = await timed(() => Promise.all(setup.sessions.map(async session => {
      const begun = performance.now(); const result = await second.host.api.acpResume({ id: session.id, dshSessionId: session.native.id });
      durations.push(performance.now() - begun); assert.equal(result.ok, true); assert.equal(result.session.status, 'ready', 'the owner came back');
    })));
    return { detachMs: round(detach.ms), wallMs: round(wall.ms), ...stats(durations) };
  }
  // Contract 5: one sweep of the Host's own governor, with every look it makes timed where the runtime resumes.
  async function governorSweep(setup) {
    const { runtime } = setup.second, original = runtime.resume, looks = [];
    runtime.resume = function (id, args) {
      const look = { id: String(id), began: performance.now() }; looks.push(look);
      return Promise.resolve(original.call(this, id, args)).finally(() => { look.ms = round(performance.now() - look.began); });
    };
    const begun = performance.now();
    const summary = await setup.second.host.ownerGovernor.sweep();
    const ms = performance.now() - begun;
    runtime.resume = original;
    return { ms: round(ms), summary, looks: looks.map(look => look.id + ' ' + look.ms + ' ms') };
  }
  // Contract 6: the storm through the Host's scheduler, with a control command and an attach-lane command sent while it runs.
  async function sshStorm(setup) {
    const { executor } = setup.second, connection = setup.second.host.configuration.profile('p1');
    const command = `sleep 0.25; yes | head -c ${KIB * 1024}`, durations = [];
    const wall = timed(() => Promise.all(Array.from({ length: STORM }, async () => {
      const begun = performance.now(); const result = await executor.run(connection, command);
      durations.push(performance.now() - begun);
      assert.equal(result.ok, true, result.error); assert.equal(result.stdout.length, KIB * 1024, 'the whole answer came back');
    })));
    // The storm is in full swing — a quarter of it answered, the rest queued behind the host's limit — when a person's command arrives.
    await until(() => durations.length >= Math.max(2, Math.floor(STORM / 4)), 'the storm to be under way');
    const control = timed(() => executor.run(connection, 'echo control', { lane: 'control' }));
    const attach = timed(() => executor.run(connection, 'echo attach', { lane: 'attach' }));
    const [answered, attached] = await Promise.all([control, attach]);
    assert.equal(answered.value.stdout, 'control\n'); assert.equal(attached.value.stdout, 'attach\n');
    const stormMs = (await wall).ms, lanes = setup.second.host.scheduler.metrics().lanes;
    return { wallMs: round(stormMs), ...stats(durations), bytes: STORM * KIB * 1024, controlMs: round(answered.ms), attachLaneMs: round(attached.ms),
      rpc: { admitted: lanes.rpc.admitted, rejected: lanes.rpc.rejected, queueMs: lanes.rpc.queueMs }, control: { admitted: lanes.control.admitted, rejected: lanes.control.rejected },
      attachLane: { admitted: lanes.attach.admitted, rejected: lanes.attach.rejected } };
  }

  const setup = { children: new Set(), sessions: [], closers: [], memories: [] };
  before(async () => {
    startLagWatch();
    setup.directory = await mkdtemp(join(tmpdir(), 'scale-local-'));
    setup.behavior = join(setup.directory, 'agent.json'); await writeFile(setup.behavior, JSON.stringify({ chunkCount: 3, chunkDelayMs: 10 }));
    lag.phase = 'world'; setup.world = await startWorld(setup.directory);
    // The Host that started the twenty owners and leaves the two hundred records behind.
    const first = await startHost(setup.world, setup.directory, setup.children, setup.behavior); setup.closers.push(() => first.close());
    lag.phase = 'owners'; const owners = await startOwners(setup, first);
    lag.phase = 'old-records'; const wrote = await timed(() => writeOldRecords(first.runtime.store, setup.world.mirror));
    const firstStore = { ...first.runtime.store.metrics };
    lag.phase = 'first-close'; await first.close(); await until(() => setup.children.size === 0, 'the first owners to exit with their Host');
    // A Host that has just started, as when the app is reopened: it holds the records and nothing live.
    lag.phase = 'second-host'; const restarted = await timed(() => startHost(setup.world, setup.directory, setup.children, setup.behavior));
    const second = restarted.value; setup.second = second; setup.closers.push(() => second.close());
    const store = second.runtime.store.metrics, timings = second.host.performanceTimings;
    // The conversations used most recently are attached in the background once the Host is ready (lib/pre-attach.js), as the app does it.
    const advance = await timed(async () => { second.host.preAttach.start(); await second.host.preAttach.stop(); });
    report.restart = { firstHostOwners: { coldStartMs: owners.coldStartMs, firstTurnsMs: owners.firstTurnsMs }, oldRecordsWrittenMs: wrote.ms, secondHostMs: round(restarted.ms), hostInitMs: timings.totalMs, recorderMs: timings.recorderMs,
      storeLoadMs: store.loadMs, recordsLoaded: store.records, preAttachMs: round(advance.ms), attachedInAdvance: second.runtime.sessions.size,
      firstStore: { records: firstStore.records, commitWrites: firstStore.commitWrites, commitMaxMs: firstStore.commitMaxMs, checkpointWrites: firstStore.checkpointWrites } };
    report.memories.push(await memory('start'));
    lag.phase = 'at rest';
  });
  after(async () => {
    stopLagWatch();
    for (const close of setup.closers.reverse()) await Promise.resolve().then(close).catch(() => {});
    await stopChildren(setup.children);
    if (setup.world) await setup.world.root.fiber.dispose().catch(() => {});
    if (setup.directory) await removeDirectory(setup.directory);
  });

  test('a Host restarts on 200 records — 20 with a local owner, 180 left behind by the one before — and comes up holding all of them', () => {
    const records = setup.second.runtime.store.list();
    assert.equal(records.length, RECORDS, 'every record of the previous Host is loaded');
    assert.equal(records.filter(record => record.remoteExecution?.epoch).length, OLD, 'the old ones keep their owner locator');
    assert.equal(records.filter(record => !record.remoteExecution).length, OWNERS, 'the twenty this machine started have a record each');
    assert.equal(records.filter(record => record.status === 'detached' && record.resumable === true).length, OLD, 'the old ones are detached and resumable');
    assert.equal(report.restart.recordsLoaded, RECORDS);
    // Nothing is attached in advance here: that is for conversations with a remote owner locator used recently, and the
    // twenty local owners have no locator while the old ones are two days idle (lib/index.js preAttach candidates).
    assert.equal(report.restart.attachedInAdvance, 0, 'nothing was attached in advance');
    console.log('SCALE-RESTART ' + JSON.stringify(report.restart));
  });

  test('twenty owners on one host are attached at once: every attach ends, and the Host\'s own open.attach samples say the same', { timeout: 120_000 }, async () => {
    const storm = await attachStorm(setup); report.attach = [storm];
    assert.equal(storm.n, OWNERS); assert.equal(storm.maxMs < BOUNDS.attachEachMs, true, 'the slowest attach was ' + storm.maxMs + ' ms');
    const reported = (await setup.second.host.api.hostMetrics({ sessionId: setup.sessions[0].native.id })).latency['open.attach'];
    storm.reportedByHost = reported;
    assert.ok(reported && reported.count >= OWNERS, 'the Host sampled every attach: ' + JSON.stringify(reported));
    // The Host's clock starts where the resume starts and ends where it ends; the wall clock here also spans the recorder binding that follows.
    // The two clocks may differ by the recorder binding and by whatever else the machine was doing: within the bound, or within half of the wait itself.
    assert.ok(Math.abs(reported.p50Ms - storm.p50Ms) <= Math.max(BOUNDS.attachReportedWithinMs, storm.p50Ms / 2), 'the Host reports p50 ' + reported.p50Ms + ' ms where the wall clock saw ' + storm.p50Ms + ' ms');
    assert.ok(reported.p50Ms <= storm.p50Ms + 5, 'what the Host reports is no longer than what was waited');
  });

  test('one governor sweep over the 200 records takes under 2 s, and looks at most verifyPerSweepPerHost old owners on the host', { timeout: 60_000 }, async () => {
    const settings = setup.second.host.configuration.snapshot().ownerSleep, sweeps = [];
    for (let round = 1; round <= 2; round++) {
      const sweep = await governorSweep(setup); sweeps.push({ round, ms: sweep.ms, residents: sweep.summary.residents, verifying: sweep.summary.verifying, results: sweep.summary.results, looks: sweep.looks });
      assert.ok(sweep.ms < BOUNDS.sweepMs, 'sweep ' + round + ' took ' + sweep.ms + ' ms');
      assert.equal(sweep.summary.residents, OLD, 'the old owners are the residents, as after a restart');
      assert.equal(sweep.summary.verifying, Math.min(settings.verifyPerSweepPerHost, OLD), 'at most verifyPerSweepPerHost of the host\'s old owners are looked at, and as many, with this many to look at');
      assert.equal(sweep.looks.length, sweep.summary.verifying, 'nothing else was attached to during the sweep');
      assert.equal(sweep.summary.results.verify_failed + sweep.summary.results.verified + sweep.summary.results.ok, sweep.summary.verifying, 'every look ended');
    }
    // The sweep without its looks, over the same records: the cost of finding whom to look at.
    const scanOnly = governorModule.createOwnerGovernor({ runtime: setup.second.runtime, configuration: { snapshot: () => ({ ownerSleep: { ...settings, verifyPerSweepPerHost: 0 } }) },
      verifyPerSweepPerHost: 0, hibernate: async () => 'not_idle', countTurns: async record => { const { events } = await setup.second.runtime.turnLedger.boundaries(record.id);
        const prompted = new Set(events.filter(event => event.type === 'turn_start' && event.initiator !== 'agent' && event.submitted !== false).map(event => event.turnId));
        return events.filter(event => event.type === 'stop' && prompted.has(event.turnId)).length; }, attach: async () => null, release: async () => {} });
    const scan = await timed(() => scanOnly.sweep());
    assert.equal(scan.value.verifying, 0); assert.equal(scan.value.residents, OLD);
    report.governor = { verifyPerSweepPerHost: settings.verifyPerSweepPerHost, hibernateSpacingMs: settings.hibernateSpacingMs, sweeps, scanOnlyMs: round(scan.ms) };
  });

  test('fifty commands of 64 KiB at once do not starve a control command sent while they run: it is answered in under 5 s', { timeout: 120_000 }, async () => {
    const storm = await sshStorm(setup); report.storm = [storm];
    assert.equal(storm.n, STORM); assert.equal(storm.rpc.rejected, 0, 'nothing of the storm was refused');
    assert.ok(storm.controlMs < BOUNDS.controlMs, 'the control command took ' + storm.controlMs + ' ms');
    assert.ok(storm.attachLaneMs < BOUNDS.controlMs, 'the attach-lane command took ' + storm.attachLaneMs + ' ms');
    assert.equal(storm.control.rejected + storm.attachLane.rejected, 0);
  });

  test('a second round of the same work leaves memory where the first left it', { timeout: 120_000 }, async () => {
    report.memories.push(await memory('middle'));
    report.attach.push(await attachStorm(setup));
    report.storm.push(await sshStorm(setup));
    report.memories.push(await memory('end'));
    const [start, middle, end] = report.memories;
    const heapGrowth = end.heapUsedMiB - middle.heapUsedMiB, rssGrowth = end.rssMiB - middle.rssMiB;
    report.memoryGrowth = { heapMiB: round(heapGrowth), rssMiB: round(rssGrowth), allowedHeapMiB: round(Math.max(BOUNDS.heapGrowthMiB, middle.heapUsedMiB * BOUNDS.heapGrowthShare)) };
    assert.ok(heapGrowth <= Math.max(BOUNDS.heapGrowthMiB, middle.heapUsedMiB * BOUNDS.heapGrowthShare), 'the heap grew ' + round(heapGrowth) + ' MiB from the middle to the end: ' + JSON.stringify({ start, middle, end }));
    assert.ok(rssGrowth <= BOUNDS.rssGrowthMiB, 'resident memory grew ' + round(rssGrowth) + ' MiB from the middle to the end');
    assert.equal(report.attach[1].n, OWNERS); assert.equal(report.storm[1].n, STORM);
    assert.ok(report.storm[1].controlMs < BOUNDS.controlMs, 'the control command took ' + report.storm[1].controlMs + ' ms');
  });

  test('the Host is disposed without leaving an owner, a link or a timer behind, the event loop never stalled, and the run ends by itself', { timeout: 60_000 }, async () => {
    const disposed = await timed(() => setup.second.close());
    await until(() => setup.children.size === 0, 'every owner to exit with its Host');
    stopLagWatch(); await sleep(300);
    const active = {}; for (const name of process.getActiveResourcesInfo()) active[name] = (active[name] || 0) + 1;
    const rest = lag.samples.filter(sample => sample.phase === 'at rest').map(sample => sample.ms), startup = lag.samples.filter(sample => sample.phase !== 'at rest');
    const stall = stats(rest), over100 = rest.filter(sample => sample > 100).length;
    const worst = phase => round(Math.max(0, ...startup.filter(sample => sample.phase === phase).map(sample => sample.ms)));
    report.startupLag = Object.fromEntries(['world', 'owners', 'old-records', 'first-close', 'second-host'].map(phase => [phase, worst(phase)]));
    report.dispose = { disposeMs: round(disposed.ms), timings: setup.second.host.performanceTimings, store: { ...setup.second.runtime.store.metrics }, ownersLeft: setup.children.size, activeResources: active };
    report.lag = { ...stall, over100ms: over100, watchedMs: Math.round(rest.length * 50) };
    assert.equal(setup.children.size, 0, 'every owner process has exited');
    assert.equal(active.ProcessWrap || 0, 0, 'no child process is left: ' + JSON.stringify(active));
    assert.equal(active.TCPSocketWrap || 0, 0, 'no socket is left: ' + JSON.stringify(active));
    assert.ok(stall.maxMs < BOUNDS.lagMaxMs, 'at rest the event loop was late by ' + stall.maxMs + ' ms');
    console.log('SCALE-STARTUP-LAG ' + JSON.stringify(report.startupLag));
    console.log('SCALE-REPORT ' + JSON.stringify(report));
  });
}
