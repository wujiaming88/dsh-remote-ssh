import { mountNativeWorkspaces } from './helpers/native-workspaces.mjs';
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('real-host-rebuild.test.mjs');

import test from 'node:test';
import { durableRealHostFixture, scopedDurableRuntimeFactory, fixtureCloseTargets } from './helpers/durable-real-host-fixture.mjs';
import { realHostTest, realHostKeys, REAL_HOST_LOCK_WAIT_MS } from './helpers/real-host-lock.mjs';
import { ending } from './helpers/real-host-agents.mjs';

// The test itself works on the real host and holds it while it runs (tests/helpers/real-host-lock.mjs); the wrapper
// that runs it on the installed runtime does not hold the host while it waits for that lock.
// One Agent: its lock alone, so that another Agent's tests run at the same time.
const hostTest = realHostTest(test, { keys: realHostKeys(process.env.DSH_REAL_AGENT || 'traecli') });
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createNativeSession } from './helpers/native-session.mjs';

// A Session on a real host, with nothing faked: the real Host, runtime, SSH,
// remote bootstrap, durable owner and Agent. Opt in by naming the host, and the
// Agent to run there:
//   DSH_REAL_HOST='{"name":"h","host":"10.0.0.1","user":"me","authMethod":"kerberos","remotePath":"~"}' DSH_REAL_AGENT=traecli \
//   node --test tests/real-host-rebuild.test.mjs
// It starts one Session on that host, ends its owner the way a restart does,
// and removes what it created there. It touches nothing else on the host.
// DSH_REAL_RUNTIME_DIR=1 installs the Agent's dependencies into a directory of
// the test's own on the host instead of the host's prepared runtime, and
// removes it afterwards: for a host whose runtime is behind what is pinned. Otherwise the test copies the prepared adapters, never the durable state.
const target = process.env.DSH_REAL_HOST ? JSON.parse(process.env.DSH_REAL_HOST) : null;
const agent = process.env.DSH_REAL_AGENT || 'traecli';
// A permission each Agent can honour: its own policy where it has one, `default` where that is a mode of its
// own (Hermes asks before an edit), and plan otherwise.
const permission = agent === 'traecli' || agent === 'pi' || agent === 'hermes' ? 'default' : 'plan';
const WORD = 'OTTER';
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
  test('on a real host: a Session whose owner is lost is refused, then rebuilt, and answers again', () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, ['--test', fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 280000 + REAL_HOST_LOCK_WAIT_MS, killSignal: 'SIGKILL' });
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

  hostTest('on a real host: a Session whose owner is lost is refused, then rebuilt, and answers again', { timeout: 240000 }, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'real-host-rebuild-'));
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
    // Every remote step says how long it took, and says so while one is still
    // pending: a check that hangs must tell where.
    const step = async (what, work) => { const began = Date.now(); const timer = setTimeout(() => t.diagnostic(`still waiting: ${what}`), 45000); try { return await work(); } finally { clearTimeout(timer); t.diagnostic(`${what}: ${((Date.now() - began) / 1000).toFixed(1)} s`); } };
    // The runtime and SSH are the real ones. Sleep and credential management are the DSH app's, not this plugin's.
    const pluginContext = world.root.extend({ fiber: Object.assign(Object.create(world.root.fiber), { entry: { id: 'real-host-entry' } }) });
    const startHost = () => hostModule.createHost(pluginContext, world.config, {
      runtimeFactory: scopedDurableRuntimeFactory(fixture),
      sleepInhibitorFactory: () => ({ update() {}, dispose() {}, get active() { return false; } }),
      kerberosManagerFactory: () => ({ state: () => ({ enabled: true, managed: false, supported: true, phase: 'ready', credential: 'external' }), update: async () => {}, beforeSsh: async () => ({}), dispose() {} }),
    });
    host = await fixture.run(startHost);
    const native = await createNativeSession(world.root, 'real-host-rebuild', { workspace: world.shell, meta: { cwd: world.mirror } });
    nativeIds.push(native.id);
    await host.api.selectSessionBackend({ sessionId: native.id, backend: { type: agent, permission } });
    if (installRuntime) await step('installing the dependencies', () => fixture.run(() => host.api.acpPrepareRuntime({ sessionId: native.id, confirm: true })));
    const started = await step('starting the Session', () => fixture.run(() => host.api.acpStart({ dshSessionId: native.id })));
    const id = started.session.id;
    const execution = started.session.remoteExecution.id;
    const oldSessionId = started.session.sessionId;
    assert.match(execution, /^[a-f0-9-]{36}$/);
    const runs = fixture.runtime + '/durable-runs';
    assert.equal(started.session.status, 'ready');
    t.diagnostic(`started ${id} on ${target.host}, owner ${execution}`);

    // The everyday path first: the app restarts, the owner keeps running, and the
    // next Host attaches to that same owner instead of starting another.
    const firstEpoch = started.session.remoteExecution.epoch;
    await step('the Host letting go', () => host.dispose());
    host = await fixture.run(startHost);
    const reattached = await step('the next Host attaching', () => fixture.run(() => host.api.acpResume({ id, dshSessionId: native.id })));
    assert.equal(reattached.session.status, 'ready');
    assert.equal(reattached.session.remoteExecution.epoch, firstEpoch, 'attached to the owner that kept running');
    assert.equal((await fixture.scan()).filter(p => p.worker).length, 1, 'one owner, not two');
    let talking = host.runtime.get(id), from = talking.events.length;
    await step('the Agent answering PING', () => ending(talking.prompt('The codeword is ' + WORD + '. Reply with exactly the word PING and nothing else.', { requestId: 'real-host-attach-1' }), talking, 'the Agent answering PING'));
    assert.match(talking.events.slice(from).filter(event => event.type === 'text').map(event => event.text).join(''), /PING/);
    t.diagnostic('after the restart the Agent answered through the same owner');
    if (agent === 'hermes') {
      // Beside a conversation that is answering, Hermes refuses the fork. Through the path the app uses — the owner that
      // holds the Agent — the refusal reaches the page as Hermes gave it: its code, its message and its reason, and not
      // "Fork must return a distinct remote session", which is what was answered before.
      const busy = talking.prompt('Count from 1 to 200, one number on each line, and write nothing else.', { requestId: 'real-host-busy-1' }).catch(error => error);
      for (const limit = Date.now() + 60000; talking.status !== 'prompting' && Date.now() < limit;) await new Promise(resolve => setTimeout(resolve, 200));
      assert.equal(talking.status, 'prompting', 'the conversation is answering');
      // The message may end with what the Agent wrote on its error output; its words and its reason come first.
      await step('the refused fork', () => assert.rejects(host.api.sideChatOpen({ dshSessionId: native.id }),
        error => error.code === -32603 && /^Internal error · session_busy/.test(error.message) && error.reason === 'session_busy'));
      assert.equal(host.runtime.get(id).status, 'prompting', 'the answering conversation was not interrupted');
      assert.equal(host.runtime.list().filter(record => record.side).length, 0, 'no side conversation was kept');
      const ended = await busy;
      assert.equal(ended?.stopReason, 'end_turn', 'the long answer came to its end');
      // The conversation is idle again before the steps that follow end its owner.
      for (const limit = Date.now() + 60000; (talking.status !== 'ready' || talking.busy || talking.pendingTurns) && Date.now() < limit;) await new Promise(resolve => setTimeout(resolve, 200));
      assert.equal(talking.status, 'ready', 'the conversation is idle again');
    }

    // The owner ends the way a restart or a kill ends it: with no record of how.
    const ended = await step('ending the owner', () => fixture.fault(execution, firstEpoch));
    assert.ok(ended.ended > 1, 'the verified owner was ended');
    assert.equal(onHost(`ls "${runs}/${execution}/terminal.json" 2>/dev/null | wc -l`).trim(), '0');

    // The Session the Host still holds learns of it from its own link, as it does
    // while the reader looks at it; until then the Host would hand it back as it is.
    const deadline = Date.now() + 90000; let held = host.runtime.get(id);
    while (held?.remoteExecution?.outcome !== 'unknown' && Date.now() < deadline) { await new Promise(resolve => setTimeout(resolve, 500)); held = host.runtime.get(id); }
    assert.equal(held?.remoteExecution?.outcome, 'unknown', 'the Session the Host holds keeps the refusal');
    t.diagnostic(`the held Session reported it ${((Date.now() - (deadline - 90000)) / 1000).toFixed(1)} s after the owner ended`);
    // Attaching to it is refused again, and nothing is resent.
    await step('the resume that is refused', () => assert.rejects(host.api.acpResume({ id, dshSessionId: native.id }), { code: 'remote_broker_lost' }));
    // The explicit rebuild is allowed for that, and only with its confirmation.
    await step('the rebuild without its confirmation', () => assert.rejects(host.api.acpRecreate({ id, dshSessionId: native.id }), { code: 'confirmation_required' }));
    const rebuilt = await step('the reboot rebuild', () => fixture.run(() => host.api.acpRecreate({ id, dshSessionId: native.id, confirm: true, resumeSession: true })));
    assert.equal(rebuilt.recreated, true);
    if (rebuilt.session.status !== 'ready') {
      const events = onHost(`for d in "${runs}/${execution}"*; do echo "== $d"; tail -n 6 "$d/broker-events.ndjson" 2>/dev/null | cut -c1-400; tail -n 12 "$d/worker.log" 2>/dev/null | cut -c1-300; done`);
      t.diagnostic('after the rebuild: ' + JSON.stringify({ status: rebuilt.session.status, error: rebuilt.session.error, lastError: rebuilt.session.lastError }) + '\n' + events);
    }
    assert.equal(rebuilt.session.status, 'ready');
    assert.notEqual(rebuilt.session.remoteExecution.epoch, started.session.remoteExecution.epoch, 'a new owner has an epoch of its own');
    assert.equal(rebuilt.session.sessionId, oldSessionId, 'the rebuilt owner resumed the old Agent session');

    // The Agent answers through the rebuilt owner and remembers what was said before the host lost it.
    const session = host.runtime.get(id);
    assert.equal(session.events.filter(event => event.type === 'notice' && event.title === 'A new Agent session').length, 0,
      'a successful resume does not warn that the Agent forgot');
    const before = session.events.length;
    await step('the Agent answering PONG', () => ending(session.prompt('In my previous message I gave a codeword. What was it? Reply with that word and PONG.', { requestId: 'real-host-rebuild-1' }), session, 'the Agent answering PONG'));
    const text = session.events.slice(before).filter(event => event.type === 'text').map(event => event.text).join('');
    if (!/PONG/.test(text)) t.diagnostic('the rebuilt Session: ' + JSON.stringify((({ status, busy, pendingTurns, activeTurn, remoteTaskStatus }) => ({ status, busy, pendingTurns, activeTurn, remoteTaskStatus }))(session.state())) + ' queued: ' + session.state().queuedMessages?.length);
    if (!/PONG/.test(text)) t.diagnostic('the rebuilt turn ended without that text: ' + JSON.stringify({ status: session.status, lastError: session.lastError,
      events: session.events.slice(before).map(event => event.type + (event.subtype ? ':' + event.subtype : '') + (event.stopReason ? ':' + event.stopReason : '')) }));
    assert.match(text, /PONG/);
    assert.match(text, new RegExp(WORD, 'i'), 'the resumed Agent session remembers the earlier word');
    t.diagnostic(`the Agent answered: ${JSON.stringify(text.trim().slice(0, 60))}`);

    // Closed through the normal path, the owner ends with a record.
    assert.equal((await step('closing the Session', () => fixture.run(() => host.api.acpClose({ id, dshSessionId: native.id, confirm: true })))).closed, true);
    assert.equal(onHost(`ls "${runs}/${execution}"*/terminal.json 2>/dev/null | wc -l`).trim(), '1');
  });

  hostTest('on a real host: a rebuild whose old Agent session cannot be resumed starts fresh and warns', { timeout: 240000 }, async t => {
    const directory = mkdtempSync(join(tmpdir(), 'real-host-rebuild-'));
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
    const step = async (what, work) => { const began = Date.now(); const timer = setTimeout(() => t.diagnostic('still waiting: ' + what), 45000); try { return await work(); } finally { clearTimeout(timer); t.diagnostic(what + ': ' + ((Date.now() - began) / 1000).toFixed(1) + ' s'); } };
    const pluginContext = world.root.extend({ fiber: Object.assign(Object.create(world.root.fiber), { entry: { id: 'real-host-entry' } }) });
    const startHost = () => hostModule.createHost(pluginContext, world.config, {
      runtimeFactory: scopedDurableRuntimeFactory(fixture),
      sleepInhibitorFactory: () => ({ update() {}, dispose() {}, get active() { return false; } }),
      kerberosManagerFactory: () => ({ state: () => ({ enabled: true, managed: false, supported: true, phase: 'ready', credential: 'external' }), update: async () => {}, beforeSsh: async () => ({}), dispose() {} }),
    });
    host = await fixture.run(startHost);
    const native = await createNativeSession(world.root, 'real-host-rebuild-fallback', { workspace: world.shell, meta: { cwd: world.mirror } });
    nativeIds.push(native.id);
    await host.api.selectSessionBackend({ sessionId: native.id, backend: { type: agent, permission } });
    if (installRuntime) await step('installing the dependencies', () => fixture.run(() => host.api.acpPrepareRuntime({ sessionId: native.id, confirm: true })));
    const started = await step('starting the Session', () => fixture.run(() => host.api.acpStart({ dshSessionId: native.id })));
    const id = started.session.id, execution = started.session.remoteExecution.id, firstEpoch = started.session.remoteExecution.epoch;
    const oldSessionId = started.session.sessionId;
    assert.equal(started.session.status, 'ready');
    // End the owner and wait for the Host to learn it is gone without a record.
    const ended = await step('ending the owner', () => fixture.fault(execution, firstEpoch));
    assert.ok(ended.ended > 1, 'the verified owner was ended');
    const deadline = Date.now() + 90000; let held = host.runtime.get(id);
    while (held?.remoteExecution?.outcome !== 'unknown' && Date.now() < deadline) { await new Promise(resolve => setTimeout(resolve, 500)); held = host.runtime.get(id); }
    assert.equal(held?.remoteExecution?.outcome, 'unknown', 'the Host learned the owner was lost without a record');
    // A new Host sees the stored record. Point its remembered Agent session at an id that cannot be resumed.
    await step('the Host letting go', () => host.dispose());
    host = await fixture.run(startHost);
    const record = host.runtime.store.get(id);
    const bogus = '00000000-0000-4000-8000-000000000000';
    assert.notEqual(record.sessionId, bogus);
    host.runtime.store.upsert({ ...record, sessionId: bogus, remoteExecution: { ...record.remoteExecution, outcome: 'unknown' } });
    const rebuilt = await step('the rebuild with an unresumable old session', () => fixture.run(() => host.api.acpRecreate({ id, dshSessionId: native.id, confirm: true, resumeSession: true })));
    assert.equal(rebuilt.recreated, true);
    assert.equal(rebuilt.session.status, 'ready');
    assert.notEqual(rebuilt.session.sessionId, bogus, 'the bogus session was not reported as resumed');
    assert.notEqual(rebuilt.session.sessionId, oldSessionId, 'a fresh Agent session was started');
    assert.notEqual(rebuilt.session.remoteExecution.epoch, firstEpoch, 'a new owner has an epoch of its own');
    const session = host.runtime.get(id);
    const notices = session.events.filter(event => event.type === 'notice' && event.title === 'A new Agent session');
    assert.equal(notices.length, 1, 'the reader is told the previous context was not restored');
    assert.match(notices[0].description, /could not resume its previous session/);
    assert.match(notices[0].description, /does not remember what came before/);
    const before = session.events.length;
    await step('the Agent answering after the fresh fallback', () => ending(session.prompt('Reply with exactly the word PONG and nothing else.', { requestId: 'real-host-rebuild-fallback-1' }), session, 'the Agent answering after the fresh fallback'));
    assert.match(session.events.slice(before).filter(event => event.type === 'text').map(event => event.text).join(''), /PONG/);
    assert.equal((await step('closing the Session', () => fixture.run(() => host.api.acpClose({ id, dshSessionId: native.id, confirm: true })))).closed, true);
  });
} else {
  test('on a real host: skipped — name the host with DSH_REAL_HOST (and DSH_REAL_AGENT) to run it', { skip: true }, () => {});
}
