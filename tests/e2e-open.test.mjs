import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('e2e-open.test.mjs');

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { existsSync, statSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { createNativeSession } from './helpers/native-session.mjs';
import { HTTP_BASE } from '../lib/protocol.js';

// End to end, with nothing faked but the network: a real Host, the real ACP
// runtime and store, a journal on disk, the real client transport over real
// HTTP, and a real agent process. The agent is started on this machine where
// the runtime would start it over SSH, and does what a file says.
//
// These contracts execute against the installed DSH runtime.
const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
if (installed) registerHooks({ resolve(specifier, context, next) {
  return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
} });
const modules = installed ? await Promise.all([
  import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-session-store'), import('@deepseek-ai/dsh-fs-local'),
  import('../lib/config.js'), import('../lib/index.js'), import('../lib/acp.js')
]) : [];
const [cordis, sessionModule, fsModule, configModule, hostModule, acpModule] = modules;
const projectionModule = installed ? await import('@deepseek-ai/dsh-session-projection') : null;
const installedRequire = installed ? createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json')) : null;
const nativeListModule = installed ? await import(pathToFileURL(join(dirname(installedRequire.resolve('@deepseek-ai/dsh-api-session-controller/package.json')), 'lib/types/list.js')).href) : null;
const agentFixture = fileURLToPath(new URL('./fixtures/e2e-agent.mjs', import.meta.url));
const { api, stream } = await import('../src/client/api.js');
const { SessionClient } = await import('../src/client/session.js');
const { visibleTranscriptItem } = await import('../src/client/transcript-model.js');
const profile = { id: 'p1', name: 'fixture', host: 'example.invalid', user: 'fixture', port: 22, authMethod: 'key', keyPath: '', proxyJump: '', remoteRoot: '~' };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// A Host that has just stopped may still be writing derived files beside its
// journals; a removal that collides with one is tried again. Four concurrent
// files can leave a gzip seal pending for longer than the old 1.8 s budget.
async function removeDirectory(directory) {
  for (let attempt = 0; ; attempt++) {
    try { return await rm(directory, { recursive: true, force: true }); }
    catch (error) { if (attempt >= 39 || error.code !== 'ENOTEMPTY') throw error; await sleep(250); }
  }
}
// A killed fixture can still have a journal flush in flight. Waiting for its exit before removing
// the temporary store matters when several test files share the machine and the OS schedules the
// child later; otherwise rm races the last segment write and fails with ENOTEMPTY.
async function stopChildren(children) {
  const exits = [...children].filter(child => child.exitCode === null && child.signalCode === null)
    .map(child => new Promise(resolve => child.once('exit', resolve)));
  for (const child of children) child.kill('SIGKILL');
  await Promise.race([Promise.all(exits), sleep(5000)]);
}
async function until(predicate, label, timeout = 15000) {
  const started = performance.now();
  while (!predicate()) {
    if (performance.now() - started > timeout) throw new Error('Timed out waiting for ' + label);
    await sleep(5);
  }
  return performance.now() - started;
}
async function nativeProjections(root) {
  await root.plugin((await import('@deepseek-ai/dsh-session-data-persisted')).PersistedSessionDataService); await root.plugin(projectionModule.SessionProjectionRegistry);
  // The app's session query, which registers the Session-list metadata projection the list and the Host read (DSH 0.3.0).
  await root.plugin((await import('@deepseek-ai/dsh-session-query')).SessionQueryEngine);
  const list = new nativeListModule.ApiSessionList({ sessionProjections: root.sessionProjections, sessionQuery: root.sessionQuery,
    agents: { get: () => undefined }, attachments: { imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 1, maxMessageImageBytes: 1024, maxImagePixels: 1, maxImageDimension: 1, mediaTypes: ['image/png'] } }, logger: root.logger });
  await list.initialize(); return list;
}

if (!installed) {
  test('end-to-end open contracts execute against the installed DSH runtime', () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 240000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/); process.stdout.write(result.stdout);
  });
} else {
  // The DSH context a Host is a plugin of: sessions, files and configuration.
  // Built once; a Host that restarts comes up again on it.
  async function startWorld(directory) {
    const mirror = join(directory, 'mirror'); await mkdir(mirror, { recursive: true });
    const root = new cordis.Context(); await root.plugin(sessionModule.SessionStore);
    const list = await nativeProjections(root);
    await root.plugin(fsModule.LocalFileSystem, { cwd: directory });
    const raw = { schemaVersion: 3, profiles: [profile], workspacesV3: [{ id: 'w1', profileId: 'p1', title: 'remote', remotePath: '/remote/repo', mirrorPath: mirror, shellWorkspaceId: 'native-w1', backend: { type: 'claude', permission: 'plan' } }] };
    const config = configModule.Config(raw);
    root.provide('profileContext', { dir: directory });
    root.provide('attachments', { admitPromptContent: async parts => parts });
    root.provide('sessionController', { resolveAgent: async id => ({ agent: { session: root.sessions.get(id) } }) });
    root.provide('workspaceRegistry', { archivedSessionIds: [], get: () => null, create: async (path, title) => ({ id: 'new-native', path: await realpath(path), title, setTitle: async () => {} }), delete: async () => true });
    return { root, list, config, mirror };
  }
  // A Host on a directory, its agent started on this machine.
  async function startHost(world, directory, children, behavior) {
    const pluginContext = world.root.extend({ fiber: Object.assign(Object.create(world.root.fiber), { entry: { id: 'e2e-entry' } }) });
    // The one substitution: where the runtime would start the adapter over SSH,
    // an agent process is started here. Everything else is the runtime's own.
    const runtime = acpModule.createAcpRuntime({ storePath: join(directory, 'acp-store.json'), spawn: (_command, _args, options) => {
      const child = spawn(process.execPath, [agentFixture], { ...options, env: { ...options.env, ELECTRON_RUN_AS_NODE: '1', E2E_AGENT_BEHAVIOR: behavior, E2E_AGENT_CWD: '/remote/repo' } });
      children.add(child); child.on('exit', () => children.delete(child)); return child;
    } });
    // Installing the runtime over SSH is not what these tests are about.
    runtime.probeRemote = async () => ({ cwd: '/remote/repo', ok: true });
    runtime.prepareRemote = async () => ({ ok: true });
    const host = await hostModule.createHost(pluginContext, world.config, { runtimeFactory: () => runtime,
      sshFactory: () => ({ run: async () => { throw Error('Unexpected SSH'); }, shutdown() {} }),
      sleepInhibitorFactory: () => ({ update() {}, dispose() {}, get active() { return false; } }),
      kerberosManagerFactory: () => ({ state: () => ({ enabled: false, managed: false, supported: true, phase: 'disabled', credential: 'unknown' }), update: async () => {}, beforeSsh: async () => ({}), dispose() {} }) });
    // Only the Host is disposed: the context it is a plugin of stays, as it does
    // when the plugin alone stops.
    return { host, runtime, close: () => host.dispose() };
  }
  // The Host's API over HTTP, as the gateway offers it to the client transport.
  async function serve(host, log, hold = {}) {
    const server = http.createServer((req, res) => {
      const method = req.url.split('?')[0].slice(HTTP_BASE.length + '/api/'.length);
      let body = ''; req.setEncoding('utf8'); req.on('data', chunk => { body += chunk; });
      req.on('end', async () => {
        const args = body ? JSON.parse(body) : {};
        const entry = { method, asked: performance.now() }; log.push(entry);
        try {
          if (method === 'acpAttach' || method === 'acpPrompt') { entry.stream = true; return await host.stream(args, req, res, method === 'acpPrompt', () => true); }
          const result = await host.api[method](args);
          if (hold[method]) await sleep(hold[method]);
          entry.answered = performance.now();
          res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(result));
        } catch (error) {
          entry.answered = performance.now(); entry.error = error.code || error.message;
          if (res.headersSent) return res.destroy();
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: { code: error.code || 'request_failed', message: error.message } }));
        }
      });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    return { port: server.address().port, async close() { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); } };
  }
  // The real client transport, with a fetch that resolves relative URLs
  // against this server — which is all a browser does differently.
  function openClient(route, port) {
    const previous = globalThis.fetch;
    const realFetch = previous;
    globalThis.fetch = (url, options) => realFetch(url instanceof Request ? url : new URL(String(url), `http://127.0.0.1:${port}`), options);
    const client = new SessionClient(route, { api, stream });
    const restore = () => { globalThis.fetch = previous; };
    return { client, restore };
  }
  // What the reader is shown: the transcript leaves out what it always leaves out.
  const texts = state => state.items.filter(visibleTranscriptItem).map(item => `${item.type}:${item.text || ''}`.trim());

  // What the reader is shown, in the order it is shown, from the moment the
  // Session is opened. A listener is called with nothing and reads the client.
  function watch(client) {
    const timeline = [], started = performance.now();
    client.subscribe(() => { const state = client.state; timeline.push({ t: performance.now() - started, items: state.items.filter(visibleTranscriptItem).length, connecting: state.connecting, connected: state.connected,
      ready: client.ready, error: state.error, running: state.running, turns: Object.values(state.turns).map(turn => turn.status) }); });
    return timeline;
  }
  const served = (log, method) => log.filter(entry => entry.method === method);
  // Diagnostic: timers of a second or more that are still pending after the tests.
  const pending = new Set();
  for (const name of ['setTimeout', 'setInterval']) { const original = globalThis[name]; globalThis[name] = (fn, delay, ...rest) => { const timer = original(fn, delay, ...rest); if (delay >= 1000) { timer.trace = new Error(name + ' ' + delay).stack.split('\n').slice(2, 5).join(' | '); pending.add(timer); } return timer; }; }
  after(() => setTimeout(() => { for (const timer of pending) if (!timer._destroyed && !timer._called) console.log('PENDING TIMER', timer.trace); }, 2000).unref());

  test('a Session reopened on a Host that has just started shows its conversation while its owner is still being resumed', { timeout: 120_000 }, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'e2e-history-before-resume-'));
    const children = new Set(), log = [], closers = [];
    const behavior = join(directory, 'agent.json');
    try {
      await writeFile(behavior, JSON.stringify({ chunkCount: 3, chunkDelayMs: 10 }));
      const world = await startWorld(directory); closers.push(() => world.root.fiber.dispose());
      const first = await startHost(world, directory, children, behavior); closers.push(() => first.close());
      const native = await createNativeSession(world.root, 'e2e-reopened', { meta: { cwd: world.mirror } });
      await first.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'claude', permission: 'plan' } });
      const servedA = await serve(first.host, log); closers.push(() => servedA.close());
      // The first open: no binding yet, so the owner is started.
      const openedA = openClient(await first.host.sessionStatus(native.id), servedA.port);
      closers.push(() => openedA.client.dispose(), openedA.restore);
      await openedA.client.connect();
      assert.equal(openedA.client.ready, true, openedA.client.state.error);
      await openedA.client.submit({ text: 'What is the first question?', requestId: 'q-1', attachments: [] });
      await openedA.client.submit({ text: 'And the second?', requestId: 'q-2', attachments: [] });
      const written = texts(openedA.client.state);
      // The view that started it goes away before its Host does.
      openedA.client.dispose();
      assert.equal(written.filter(text => text.startsWith('user:')).length, 2, written.join(' | '));
      assert.ok(written.some(text => /^assistant:Working on it: answer 1 answer 2 answer 3$/.test(text)), written.join(' | '));
      await servedA.close();
      // The Host that started the Session goes away, as when the app is quit.
      await first.close();
      await until(() => children.size === 0, 'the first agent to exit with its Host');
      // A Host that has just started holds the journal and the record of the
      // Session, and nothing live. The owner is slow to come back.
      await writeFile(behavior, JSON.stringify({ chunkCount: 2, chunkDelayMs: 10, resumeDelayMs: 800 }));
      const second = await startHost(world, directory, children, behavior); closers.push(() => second.close());
      const servedB = await serve(second.host, log); closers.push(() => servedB.close());
      const route = await second.host.sessionStatus(native.id);
      assert.equal(typeof route.binding?.id, 'string', 'the routing answer carries the binding');
      const opened = openClient(route, servedB.port); closers.push(() => opened.client.dispose(), opened.restore);
      const timeline = watch(opened.client);
      const connecting = opened.client.connect();
      await until(() => opened.client.state.items.length > 0, 'the conversation');
      const page = served(log, 'acpEvents')[1], resume = served(log, 'acpResume')[0]; // the first page was the first open's
      const shown = timeline.find(point => point.items > 0);
      console.log(JSON.stringify({ toConversationMs: Math.round(shown.t), pageMs: Math.round(page.answered - page.asked), resumeMs: Math.round(resume.answered - resume.asked),
        shownWhile: { connecting: shown.connecting, connected: shown.connected, ready: shown.ready }, reopened: texts(opened.client.state) }));
      assert.equal(shown.connecting, true, 'the owner has not answered when the conversation is shown');
      assert.equal(shown.connected, false, 'nothing is subscribed yet'); assert.equal(shown.ready, false);
      assert.ok(shown.t < 400, `the conversation was shown after ${Math.round(shown.t)} ms; the resume takes 800`);
      await connecting;
      assert.equal(opened.client.ready, true, opened.client.state.error);
      assert.deepEqual(texts(opened.client.state), written, 'the reopened conversation is the one that was written');
      assert.equal(served(log, 'acpEvents').length, 2, 'one page per open'); assert.equal(served(log, 'acpResume').length, 1, 'one resume');
      await until(() => opened.client.state.connected, 'the subscription to be live');
      assert.equal(opened.client.state.everConnected, true); assert.equal(served(log, 'acpAttach').length, 2);
    } finally {
      for (const close of closers.reverse()) await Promise.resolve().then(close).catch(() => {});
      await stopChildren(children);
      await removeDirectory(directory);
    }
  });

  // A Session with a conversation in its journal, on a Host that is running.
  // Everything here is real: the owner is an agent process, the conversation
  // went through the real client transport and the real Host, and is on disk.
  async function conversed(world, setup, behavior, prompts, hold) {
    await writeFile(setup.behavior, JSON.stringify(behavior));
    const owner = await startHost(world, setup.directory, setup.children, setup.behavior); setup.closers.push(() => owner.close());
    const served = await serve(owner.host, setup.log, hold); setup.closers.push(() => served.close());
    const native = await createNativeSession(world.root, 'e2e-' + randomUUID(), { meta: { cwd: world.mirror } });
    await owner.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: 'claude', permission: 'plan' } });
    const first = openClient(await owner.host.sessionStatus(native.id), served.port);
    setup.closers.push(() => first.client.dispose(), first.restore);
    await first.client.connect();
    assert.equal(first.client.ready, true, first.client.state.error);
    for (const [index, text] of prompts.entries()) await first.client.submit({ text, requestId: 'q-' + index, attachments: [] });
    return { owner, served, native, first, written: texts(first.client.state) };
  }
  // The Host that started the Session has stopped; one that has just started
  // serves it now.
  async function restarted(world, setup, behavior, hold) {
    const owner = await startHost(world, setup.directory, setup.children, setup.behavior); setup.closers.push(() => owner.close());
    const served = await serve(owner.host, setup.log, hold); setup.closers.push(() => served.close());
    await writeFile(setup.behavior, JSON.stringify(behavior));
    return { owner, served };
  }
  // The reader's routing answer, as the interface hands it to a client.
  async function reopenedClient(setup, owner, served, native) {
    const opened = openClient(await owner.host.sessionStatus(native.id), served.port);
    setup.closers.push(() => opened.client.dispose(), opened.restore);
    return opened;
  }
  async function directoryFor(t) {
    const directory = await mkdtemp(join(tmpdir(), 'e2e-history-before-resume-'));
    const children = new Set(), log = [], closers = [], behavior = join(directory, 'agent.json');
    t.after(async () => {
      for (const close of closers.reverse()) await Promise.resolve().then(close).catch(() => {});
      await stopChildren(children);
      await removeDirectory(directory);
    });
    return { directory, children, log, closers, behavior };
  }
  // After the conversation first appears, it never leaves the screen.
  function staysOnScreen(timeline, written) {
    const first = timeline.findIndex(point => point.items >= written.length);
    assert.ok(first >= 0, 'the conversation is shown');
    assert.ok(Math.min(...timeline.slice(first).map(point => point.items)) >= written.length, 'the conversation never leaves the screen');
  }

  test('an owner that refuses to come back leaves the conversation on screen, and a later attempt brings it back', { timeout: 120_000 }, async t => {
    const setup = await directoryFor(t);
    const world = await startWorld(setup.directory); setup.closers.push(() => world.root.fiber.dispose());
    const first = await conversed(world, setup, { chunkCount: 2, chunkDelayMs: 10 }, ['What is the first question?', 'And the second?']);
    first.first.client.dispose(); await first.served.close(); await first.owner.close();
    // The owner is slow, and then says it cannot resume the Session.
    const second = await restarted(world, setup, { resumeDelayMs: 400, resumeFails: true });
    const opened = await reopenedClient(setup, second.owner, second.served, first.native);
    const timeline = watch(opened.client);
    await opened.client.connect();
    console.log(JSON.stringify({ refused: { error: opened.client.state.error, code: opened.client.state.failure && opened.client.state.failure.code, items: texts(opened.client.state).length },
      shownAtMs: Math.round(timeline.find(point => point.items > 0).t) }));
    assert.equal(opened.client.ready, false); assert.ok(opened.client.state.failure, 'the refusal is reported');
    assert.deepEqual(texts(opened.client.state), first.written, 'the conversation stays on screen');
    assert.equal(served(setup.log, 'acpAttach').length, 1, 'nothing was subscribed to');
    // The owner can come back now. The reader tries again.
    await writeFile(setup.behavior, JSON.stringify({ chunkCount: 2, chunkDelayMs: 10 }));
    await opened.client.connect();
    assert.equal(opened.client.ready, true, opened.client.state.error);
    await until(() => opened.client.state.connected, 'the subscription to be live');
    const after = texts(opened.client.state);
    assert.deepEqual(after.slice(0, first.written.length), first.written, 'the conversation is as it was written');
    assert.deepEqual(after.slice(first.written.length), ['error:The agent cannot resume this Session'], 'and the attempt that failed is on the record');
    assert.equal(served(setup.log, 'acpEvents').length, 3, 'one page per attempt'); assert.equal(served(setup.log, 'acpResume').length, 2, 'one resume per attempt');
    staysOnScreen(timeline, first.written);
  });

  test('the Host becoming unreachable between the page and the resume answer fails the attempt and keeps the conversation', { timeout: 120_000 }, async t => {
    const setup = await directoryFor(t);
    const world = await startWorld(setup.directory); setup.closers.push(() => world.root.fiber.dispose());
    const first = await conversed(world, setup, { chunkCount: 2, chunkDelayMs: 10 }, ['What is the first question?', 'And the second?']);
    first.first.client.dispose(); await first.served.close(); await first.owner.close();
    const second = await restarted(world, setup, { resumeDelayMs: 700 });
    const opened = await reopenedClient(setup, second.owner, second.served, first.native);
    const timeline = watch(opened.client);
    const connecting = opened.client.connect();
    await until(() => opened.client.state.items.length > 0, 'the conversation');
    await second.served.close(); // the connection to the Host is lost while the owner is being resumed
    await connecting;
    console.log(JSON.stringify({ unreachable: { error: opened.client.state.error, code: opened.client.state.failure && opened.client.state.failure.code, items: texts(opened.client.state).length } }));
    assert.equal(opened.client.ready, false); assert.equal(opened.client.state.connecting, false);
    assert.deepEqual(texts(opened.client.state), first.written, 'the conversation stays on screen');
    // The Host is reachable again: the reader opens it anew.
    const again = await serve(second.owner.host, setup.log); setup.closers.push(() => again.close());
    const retry = openClient({ sessionId: first.native.id, remote: true, workspace: { id: 'w1' }, backend: { type: 'claude', permission: 'plan' },
      binding: opened.client.state.binding }, again.port);
    setup.closers.push(() => retry.client.dispose(), retry.restore);
    await retry.client.connect();
    assert.equal(retry.client.ready, true, retry.client.state.error);
    await until(() => retry.client.state.connected, 'the subscription to be live');
    assert.deepEqual(texts(retry.client.state), first.written);
    assert.equal(served(setup.log, 'acpEvents').length, 3, 'one page per attempt'); assert.equal(served(setup.log, 'acpResume').length, 2);
  });

  test('the owner dying while attached is recovered without the conversation ever leaving the screen', { timeout: 120_000 }, async t => {
    const setup = await directoryFor(t);
    const world = await startWorld(setup.directory); setup.closers.push(() => world.root.fiber.dispose());
    const live = await conversed(world, setup, { chunkCount: 2, chunkDelayMs: 10 }, ['What is the first question?']);
    await until(() => live.first.client.state.connected, 'the subscription to be live');
    // The owner dies in the middle of a turn.
    await writeFile(setup.behavior, JSON.stringify({ dieOnPrompt: true }));
    await live.first.client.submit({ text: 'And then this', requestId: 'q-dies', attachments: [] }).catch(() => {});
    await until(() => live.first.client.state.binding.status === 'error' || live.first.client.state.error, 'the loss to be reported', 10000);
    console.log(JSON.stringify({ died: { status: live.first.client.state.binding.status, transport: live.first.client.state.binding.transportState, error: live.first.client.state.error, items: texts(live.first.client.state).length } }));
    // The owner can come back; the reader asks for it.
    const timeline = watch(live.first.client);
    await writeFile(setup.behavior, JSON.stringify({ chunkCount: 2, chunkDelayMs: 10 }));
    await live.first.client.connect();
    assert.equal(live.first.client.ready, true, live.first.client.state.error);
    await until(() => live.first.client.state.connected, 'the subscription to be live');
    assert.equal(live.first.client.state.binding.status, 'ready');
    assert.deepEqual(texts(live.first.client.state).filter(text => text.startsWith('assistant:')).slice(0, 1), live.written.filter(text => text.startsWith('assistant:')).slice(0, 1));
    staysOnScreen(timeline, live.written);
  });

  test('what the owner writes while its resume answer is on its way is neither missed nor repeated', { timeout: 120_000 }, async t => {
    const setup = await directoryFor(t);
    const world = await startWorld(setup.directory); setup.closers.push(() => world.root.fiber.dispose());
    // The owner is working, and keeps writing. Its resume is answered at once by
    // the Host, and takes 700 ms to arrive.
    const live = await conversed(world, setup, { busy: true }, [], { acpResume: 700 });
    live.first.client.submit({ text: 'Keep going', requestId: 'q-0', attachments: [] }).catch(() => {});
    const answering = client => client.state.items.filter(item => item.type === 'assistant').at(-1)?.text || '';
    await until(() => /part 3 /.test(answering(live.first.client)), 'the owner to be writing');
    const opened = await reopenedClient(setup, live.owner, live.served, live.native);
    const connecting = opened.client.connect();
    await until(() => opened.client.state.items.length > 0, 'the conversation');
    const whenShown = (answering(opened.client).match(/part \d+/g) || []).length;
    await connecting; await until(() => opened.client.state.connected, 'the subscription to be live');
    await sleep(500);
    const parts = text => (text.match(/part \d+/g) || []).map(part => Number(part.slice(5)));
    const seen = parts(answering(opened.client)), owners = parts(answering(live.first.client));
    console.log(JSON.stringify({ whenShown, seenByReopened: seen.length, seenByFirst: owners.length }));
    assert.deepEqual(seen, owners.slice(0, seen.length), 'the same parts, in the same order');
    assert.deepEqual(seen, seen.map((_, index) => index + 1), 'every part once, none twice, none skipped');
    assert.ok(whenShown < seen.length, 'the page was read while the owner was still writing');
    assert.equal(served(setup.log, 'acpEvents').length, 2, 'one page per open');
  });

  test('the largest real ledger is opened through the same path: its conversation shows while its owner is still being resumed', { timeout: 180_000 }, async t => {
    // A copy of one record and of its journal, from this machine's own store.
    // The original is read, never written: everything below happens to the copy.
    const source = join(process.env.HOME, '.dsh', 'profiles', 'desktop', 'data', 'remote-acp', 'v3');
    if (!existsSync(join(source, 'sessions.json'))) return t.skip('No real ledger on this machine');
    const setup = await directoryFor(t);
    const store = JSON.parse(readFileSync(join(source, 'sessions.json'), 'utf8'));
    const sessions = Array.isArray(store.sessions) ? Object.fromEntries(store.sessions.map(value => [value.id, value])) : store.sessions;
    const hex = id => Buffer.from(String(id)).toString('hex') + '.ndjson';
    const size = id => { try { return statSync(join(source, 'sessions.json.events', hex(id))).size; } catch { return 0; } };
    const [id, record] = Object.entries(sessions).sort((a, b) => size(b[0]) - size(a[0]))[0];
    assert.ok(size(id) > 50 * 1024 * 1024, 'a journal of some size');
    const world = await startWorld(setup.directory); setup.closers.push(() => world.root.fiber.dispose());
    const native = await createNativeSession(world.root, 'e2e-real-ledger', { meta: { cwd: world.mirror } });
    writeFileSync(join(setup.directory, 'acp-store.json'), JSON.stringify({ ...store, sessions: [{ ...record, dshSessionId: native.id, profileId: 'p1', workspaceId: 'w1', cwd: world.mirror, remotePath: '/remote/repo', configuredRemotePath: '/remote/repo' }], forkOperations: [] }));
    mkdirSync(join(setup.directory, 'acp-store.json.events'));
    copyFileSync(join(source, 'sessions.json.events', hex(id)), join(setup.directory, 'acp-store.json.events', hex(id)));
    // The owner takes 1.5 s to say it cannot come back: a stand-in is not put in
    // place of the Session's real owner.
    const owner = await restarted(world, setup, { resumeDelayMs: 1500, resumeFails: true });
    // As the reader selects a backend for the Session, its record is what is bound.
    await owner.owner.host.api.selectSessionBackend({ sessionId: native.id, backend: { type: record.agent, permission: 'plan' } });
    const opened = await reopenedClient(setup, owner.owner, owner.served, native);
    const timeline = watch(opened.client);
    const connecting = opened.client.connect();
    await until(() => opened.client.state.items.length > 0, 'the conversation', 30000);
    const page = served(setup.log, 'acpEvents')[0], shown = timeline.find(point => point.items > 0);
    console.log(JSON.stringify({ ledgerBytes: size(id), recordedEvents: record.eventSeq, itemsShown: opened.client.state.items.length, oldestSeq: opened.client.state.oldestSeq, hasEarlier: opened.client.state.hasEarlier,
      toConversationMs: Math.round(shown.t), pageMs: Math.round(page.answered - page.asked), shownWhile: { connecting: shown.connecting, connected: shown.connected, ready: shown.ready } }));
    assert.equal(shown.connecting, true, 'the owner has not answered'); assert.equal(shown.connected, false);
    assert.equal(opened.client.state.hasEarlier, true, 'the page is the tail of a longer conversation');
    await connecting;
    assert.equal(opened.client.ready, false); assert.ok(opened.client.state.failure, 'the refusal is reported');
    assert.ok(opened.client.state.items.length > 0, 'and the conversation stays');
    assert.equal(served(setup.log, 'acpEvents').length, 1, 'one page');
  });
}
