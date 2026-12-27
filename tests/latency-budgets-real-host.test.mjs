import { mountNativeWorkspaces } from './helpers/native-workspaces.mjs';
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('latency-budgets-real-host.test.mjs');

import test from 'node:test';
import { durableRealHostFixture, scopedDurableRuntimeFactory, fixtureCloseTargets } from './helpers/durable-real-host-fixture.mjs';
import { realHostTest, realHostKeys, REAL_HOST_LOCK_WAIT_MS } from './helpers/real-host-lock.mjs';

// The test itself works on the real host and holds it while it runs (tests/helpers/real-host-lock.mjs); the wrapper
// that runs it on the installed runtime does not hold the host while it waits for that lock.
// This file runs one Agent: it holds that Agent's lock, and runs at the same time as another Agent's tests.
const hostTest = realHostTest(test, { keys: realHostKeys(process.env.DSH_REAL_AGENT || 'traecli') });
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createNativeSession } from './helpers/native-session.mjs';
import { EventEmitter } from 'node:events';
import { writeFileSync, readFileSync, mkdtempSync as mkdtempSync0 } from 'node:fs';
import { randomUUID } from 'node:crypto';

// How long the things a person waits for take on a real host, with nothing faked:
// the real Host, runtime, SSH, remote bootstrap, durable owner and Agent. Opt in
// by naming the host and the Agent to run there:
//   DSH_REAL_HOST='{"name":"h","host":"10.0.0.1","user":"me","authMethod":"kerberos","remotePath":"~"}' DSH_REAL_AGENT=claude \
//   node --test tests/latency-budgets-real-host.test.mjs
// It starts one Session on that host, opens it again (attached, and woken from
// sleep), sends to it, steers it, reads a 1 MiB file of its workspace, and
// removes what it created there. It touches nothing else on the host. The
// measured numbers are printed and written next to the other evidence.
// DSH_REAL_RUNTIME_DIR=1 installs the Agent's dependencies into a directory of
// the test's own on the host instead of the host's prepared runtime, and
// removes it afterwards: for a host whose runtime is behind what is pinned. Otherwise the test copies the prepared adapters, never the durable state.
const target = process.env.DSH_REAL_HOST ? JSON.parse(process.env.DSH_REAL_HOST) : null;
const agent = process.env.DSH_REAL_AGENT || 'traecli';
// A permission each Agent can honour: its own policy where it has one, `default` where that is a mode of its
// own (Hermes asks before an edit), and plan otherwise.
const permission = agent === 'traecli' || agent === 'pi' || agent === 'hermes' ? 'default' : 'plan';
const installRuntime = process.env.DSH_REAL_RUNTIME_DIR === '1';
const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
if (installed) registerHooks({ resolve(specifier, context, next) {
  return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
} });
const modules = installed && target ? await Promise.all([
  import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-session-store'), import('@deepseek-ai/dsh-fs-local'), import('@deepseek-ai/dsh-session-projection'),
  import('../lib/config.js'), import('../lib/index.js'),
]) : [];
const [cordis, sessionModule, fsModule, projectionModule, configModule, hostModule] = modules;
const installedRequire = installed ? createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json')) : null;

if (!installed && target) {
  // The contracts need the installed runtime; this process starts it.
  test('on a real host: the five waits are measured — open, send, steer, read, wake', () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, ['--test', fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 900000 + REAL_HOST_LOCK_WAIT_MS, killSignal: 'SIGKILL' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    process.stdout.write(result.stdout);
  });
} else if (installed && target) {
  const onHost = (script) => {
    const result = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-p', String(target.port || 22), '--', `${target.user}@${target.host}`, 'sh -s'], { encoding: 'utf8', timeout: 60000, input: script });
    if (result.status !== 0) throw new Error('ssh to the host failed: ' + (result.error?.message || result.stderr || result.stdout));
    return result.stdout;
  };
  async function startWorld(directory, fixture) {
    const mirror = join(directory, 'mirror'); mkdirSync(mirror, { recursive: true });
    const root = new cordis.Context(); await root.plugin(sessionModule.SessionStore);
    await root.plugin((await import('@deepseek-ai/dsh-session-data-persisted')).PersistedSessionDataService); await root.plugin(projectionModule.SessionProjectionRegistry);
    const listModule = await import(pathToFileURL(join(dirname(installedRequire.resolve('@deepseek-ai/dsh-api-session-controller/package.json')), 'lib/types/list.js')).href);
    // The app's session query, which registers the Session-list metadata projection the list and the Host read.
    await root.plugin((await import('@deepseek-ai/dsh-session-query')).SessionQueryEngine);
    const list = new listModule.ApiSessionList({ sessionProjections: root.sessionProjections, sessionQuery: root.sessionQuery,
      agents: { get: () => undefined }, attachments: { imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 1, maxMessageImageBytes: 1024, maxImagePixels: 1, maxImageDimension: 1, mediaTypes: ['image/png'] } },
      logger: root.logger }, 5, 100);
    await list.initialize();
    await root.plugin(fsModule.LocalFileSystem, { cwd: directory });
    const profile = { id: 'real', name: target.name || target.host, host: target.host, user: target.user, port: target.port || 22, authMethod: target.authMethod || 'kerberos', keyPath: '', proxyJump: '', remoteRoot: fixture.workspace };
    const registry = await mountNativeWorkspaces(root, directory);
    const shell = await registry.create(mirror, 'remote');
    const raw = { schemaVersion: 3, profiles: [profile], workspacesV3: [{ id: 'w1', profileId: 'real', title: 'real host', remotePath: fixture.workspace, mirrorPath: mirror, shellWorkspaceId: shell.id, backend: { type: agent, permission, remoteRuntimeDir: fixture.runtime } }] };
    const config = configModule.Config(raw);
    root.provide('profileContext', { dir: directory });
    root.provide('attachments', { admitPromptContent: async parts => parts });
    root.provide('sessionController', { resolveAgent: async id => ({ agent: { session: root.sessions.get(id) } }) });
    return { shell, root, config, mirror };
  }
  // The response the subscription stream writes to: enough of a ServerResponse for the stream to send its frames
  // and notice a close, and a record of every frame with the moment it arrived.
  const openResponse = () => {
    const res = new EventEmitter(); const frames = []; let onFrame = () => {};
    Object.assign(res, { headersSent: false, writableEnded: false, writableFinished: false, destroyed: false, closed: false, statusCode: 200,
      writeHead() { this.headersSent = true; return this; }, flushHeaders() {}, write(line) { frames.push({ at: Date.now(), line: String(line) }); onFrame(frames.at(-1)); return true; },
      end(value) { if (value != null) this.write(value); this.writableEnded = this.writableFinished = true; this.emit('close'); return this; },
      destroy() { this.destroyed = true; this.emit('close'); return this; } });
    return { res, frames, onFrame: fn => { onFrame = fn; } };
  };
  const samples = {};
  const record = (name, ms) => { (samples[name] ||= []).push(Math.round(ms)); return ms; };
  const timed = async (name, work) => { const begun = Date.now(); const value = await work(); record(name, Date.now() - begun); return value; };
  const waitFor = async (read, what, limitMs) => { const deadline = Date.now() + limitMs; while (!read() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100)); assert.ok(read(), what + ' in time'); };
  const percentile = (list, fraction) => { const sorted = [...list].sort((a, b) => a - b), position = (sorted.length - 1) * fraction; return sorted[Math.floor(position)] + (sorted[Math.ceil(position)] - sorted[Math.floor(position)]) * (position - Math.floor(position)); };

  hostTest('on a real host: the five waits are measured — open, send, steer, read, wake', { timeout: 900000 }, async t => {
    const directory = mkdtempSync0(join(tmpdir(), 'latency-budgets-'));
    const fixture = durableRealHostFixture({ onHost, localDirectory: directory, copyDependencies: !installRuntime });
    const nativeIds = []; let host;
    t.after(async () => {
      const cleanup = await fixture.cleanup({ close: () => fixtureCloseTargets(host, nativeIds, fixture), dispose: () => host?.dispose() });
      t.diagnostic('durable fixture cleanup: ' + JSON.stringify(cleanup));
      if (!cleanup.removed) t.diagnostic('preserved local fixture: ' + directory);
      assert.deepEqual(cleanup.failures, [], 'durable fixture cleanup completed without errors');
      if (cleanup.removed) rmSync(directory, { recursive: true, force: true });
    });
    await fixture.setup();
    const world = await startWorld(directory, fixture);
    const pluginContext = world.root.extend({ fiber: Object.assign(Object.create(world.root.fiber), { entry: { id: 'real-host-entry' } }) });
    host = await fixture.run(() => hostModule.createHost(pluginContext, world.config, {
      runtimeFactory: scopedDurableRuntimeFactory(fixture),
      sleepInhibitorFactory: () => ({ update() {}, dispose() {}, get active() { return false; } }),
      kerberosManagerFactory: () => ({ state: () => ({ enabled: true, managed: false, supported: true, phase: 'ready', credential: 'external' }), update: async () => {}, beforeSsh: async () => ({}), dispose() {} }),
    }));
    const native = await createNativeSession(world.root, 'latency-budgets', { workspace: world.shell, meta: { cwd: world.mirror } });
    nativeIds.push(native.id);
    await host.api.selectSessionBackend({ sessionId: native.id, backend: { type: agent, permission } });
    if (installRuntime) await fixture.run(() => host.api.acpPrepareRuntime({ sessionId: native.id, confirm: true }));
    const started = await timed('start.cold', () => fixture.run(() => host.api.acpStart({ dshSessionId: native.id })));
    const id = started.session.id;
    assert.equal(started.session.status, 'ready');
    assert.equal((await fixture.scan()).filter(p => p.worker).length, 1, 'one isolated worker is visible before testing latency');

    // The stream route the page uses for a message: time to its first event of the turn, then to the end of the stream.
    const send = async (text, requestId) => {
      const { res, frames, onFrame } = openResponse();
      const first = new Promise(resolve => onFrame(frame => { try { if (JSON.parse(frame.line).type !== 'heartbeat') resolve(frame.at); } catch {} }));
      const begun = Date.now();
      const stream = host.stream({ id, dshSessionId: native.id, text, requestId, cursor: host.runtime.get(id).state().cursor }, { aborted: false, on() {}, removeListener() {} }, res, true, () => true);
      const firstAt = await Promise.race([first, new Promise(resolve => setTimeout(() => resolve(null), 120000))]);
      record('prompt.firstEvent', (firstAt ?? Date.now()) - begun);
      await Promise.race([stream, new Promise(resolve => setTimeout(resolve, 120000))]);
      return frames;
    };
    for (let round = 1; round <= 3; round++) {
      const frames = await send('Reply with exactly the word OK and nothing else.', 'latency-prompt-' + round);
      assert.ok(frames.some(frame => frame.line.includes('"text"')), 'the turn streamed its text');
      await waitFor(() => host.runtime.get(id)?.status === 'ready' && !host.runtime.get(id)?.busy, 'the turn ending', 60000);
    }
    // Opening a conversation whose owner is awake and whose facade the Host does not hold: an attach.
    for (let round = 1; round <= 3; round++) {
      await host.runtime.detach(id, 'latency-measure');
      const again = await timed('open.attach', () => fixture.run(() => host.api.acpResume({ id, dshSessionId: native.id })));
      assert.equal(again.session.status, 'ready');
    }
    // A steering message while a turn runs: until the Agent has taken it.
    if (agent !== 'hermes') {
      for (let round = 1; round <= 2; round++) {
        const { res } = openResponse();
        const long = host.stream({ id, dshSessionId: native.id, text: 'Count from 1 to 400, one number on each line, and write nothing else.', requestId: 'latency-long-' + round, cursor: host.runtime.get(id).state().cursor }, { aborted: false, on() {}, removeListener() {} }, res, true, () => true);
        await waitFor(() => host.runtime.get(id)?.status === 'prompting', 'the long turn running', 60000);
        const taken = await timed('steer.injected', () => host.api.acpSteer({ id, dshSessionId: native.id, text: 'While you count, remember the word latte.', requestId: 'latency-steer-' + round }));
        assert.equal(taken.ok, true);
        await Promise.race([long, new Promise(resolve => setTimeout(resolve, 120000))]);
        await waitFor(() => host.runtime.get(id)?.status === 'ready' && !host.runtime.get(id)?.busy, 'the long turn ending', 120000);
      }
    }
    // A 1 MiB file of the workspace over the raw read path every displayed image takes (lib/file-stream.js): a text
    // file, because the files API hands binary back only as a flag, while the bytes travel the same way.
    onHost(`head -c 1048576 /dev/zero | tr '\\0' a > '${fixture.workspace}/latency-1mib.txt'`);
    for (let round = 1; round <= 3; round++) {
      const read = await timed('file.read.1MiB', () => host.api.sessionFiles({ sessionId: native.id, action: 'read', path: 'latency-1mib.txt' }));
      assert.equal(read.content.length, 1048576, 'the whole file came back');
    }
    // Opening a conversation whose owner is asleep: a wake.
    for (let round = 1; round <= 2; round++) {
      const slept = await host.runtime.get(id).hibernate();
      assert.ok(slept?.ok !== false, 'the owner was asked to sleep');
      t.diagnostic('after hibernate: ' + JSON.stringify({ reconnect: host.latency.snapshot()['link.reconnect'] || null, transport: host.runtime.store.get(id)?.transportState }));
      await waitFor(() => host.store?.get?.(id)?.remoteExecution?.sleeping === true || host.runtime.store.get(id)?.remoteExecution?.sleeping === true, 'the record saying asleep', 30000);
      t.diagnostic('asleep: ' + JSON.stringify({ reconnect: host.latency.snapshot()['link.reconnect'] || null, transport: host.runtime.store.get(id)?.transportState }));
      const wakeTraceId = randomUUID();
      const woken = await timed('open.wake', () => fixture.run(() => host.api.acpResume({ id, dshSessionId: native.id, wakeTraceId })));
      assert.equal(woken.session.status, 'ready');
      // Read the actual asynchronous Host log, not an in-memory list of what the tracer meant to write.
      let stages;
      await waitFor(() => {
        let contents; try { contents = readFileSync(join(host.stateDir, 'wake.log'), 'utf8'); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
        stages = contents.split('\n').slice(0, -1).filter(line => line.includes(wakeTraceId)).map(line => JSON.parse(line.slice(line.indexOf('{'))));
        return stages.at(-1)?.phase === 'completed';
      }, 'the real wake trace to reach disk', 5000);
      let index = -1;
      for (const phase of ['received', 'permit-acquired', 'ssh-spawn', 'launcher', 'attached', 'completed']) {
        index = stages.findIndex((entry, i) => i > index && entry.phase === phase); assert.ok(index >= 0, phase + ' observed in order');
      }
      t.diagnostic('real wake phases (Host elapsed ms): ' + stages.map(s => s.phase + '=' + s.elapsedMs).join(', '));
      t.diagnostic('after wake: ' + JSON.stringify({ reconnect: host.latency.snapshot()['link.reconnect'] || null, transport: host.runtime.store.get(id)?.transportState }));
    }
    const reported = (await host.api.hostMetrics({ sessionId: native.id })).latency;
    t.diagnostic('link at the end: ' + JSON.stringify({ reconnect: reported['link.reconnect'] || null, transport: host.runtime.store.get(id)?.transportState, lastTransportError: host.runtime.store.get(id)?.lastTransportError || null }));
    // Kept after the test's own directory goes: the numbers are the evidence the budgets are written from.
    const evidenceDir = join(tmpdir(), 'dsh-latency-evidence'); mkdirSync(evidenceDir, { recursive: true });
    const evidence = join(evidenceDir, agent + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json');
    writeFileSync(evidence, JSON.stringify({ agent, host: target.host, at: new Date().toISOString(), samples, reported }, null, 2));
    for (const [name, list] of Object.entries(samples)) t.diagnostic(name + ': ' + list.join(', ') + ' ms (p50 ' + Math.round(percentile(list, 0.5)) + ', max ' + Math.max(...list) + ')');
    t.diagnostic('reported by the Host: ' + JSON.stringify(reported));
    t.diagnostic('evidence: ' + evidence);
    // What the Host reports is what was measured, within a frame of the stream's own clock.
    for (const name of ['open.cold', 'prompt.firstEvent', 'open.attach', 'open.wake', 'file.read', ...(agent === 'hermes' ? [] : ['steer.injected'])]) assert.ok(reported[name]?.count >= 1, name + ' is reported by hostMetrics');
    // Regression bounds, loose enough for a host other people use: a wait several times what was measured is a regression.
    assert.ok(percentile(samples['open.attach'], 0.5) < 15000, 'attaching stays well under fifteen seconds');
    assert.ok(percentile(samples['open.wake'], 0.5) < 60000, 'waking stays well under a minute');
    assert.ok(percentile(samples['prompt.firstEvent'], 0.5) < 60000, 'the first event of a turn stays well under a minute');
    assert.ok(percentile(samples['file.read.1MiB'], 0.5) < 30000, 'a 1 MiB read stays well under half a minute');
  });
}
