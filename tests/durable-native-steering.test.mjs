import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('durable-native-steering.test.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { chmodSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The installed Electron runtime supplies its packaged DSH Session services. The
// socket relay replaces only SSH; no SSH process, remote Agent, or model is run.
if (!process.versions.electron) {
  test('installed DSH durable native steering integration', () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required for installed-version integration');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [fileURLToPath(import.meta.url)], {
      env, encoding: 'utf8', timeout: 70000,
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /tests [1-9][0-9]*/, 'ASAR-aware child must actually execute the integration tests');
    process.stdout.write(result.stdout);
  });
} else {
  const installed = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
  const { Context } = await import(installed.resolve('@deepseek-ai/cordis'));
  const { SessionStore } = await import(installed.resolve('@deepseek-ai/dsh-session-store'));
  const { SessionProjectionRegistry } = await import(installed.resolve('@deepseek-ai/dsh-session-projection'));
  const { ApiSessionList } = await import(pathToFileURL(join(dirname(installed.resolve('@deepseek-ai/dsh-api-session-controller/package.json')), 'lib/types/list.js')).href);
    const { AcpSession } = await import('../lib/acp.js');
    const { AcpStore } = await import('../lib/acp-store.js');
  const { createDurableBroker } = await import('../lib/durable-broker.js');
  const { createDurableLink } = await import('../lib/durable-link.js');
  const { createDurableSession } = await import('../lib/durable-session.js');
  const { RemoteTurnRecorder } = await import('../lib/remote-turn-recorder.js');
  const { createNativeSession } = await import('./helpers/native-session.mjs');

  const clone = value => JSON.parse(JSON.stringify(value));
  const gate = () => {
    let resolve;
    const promise = new Promise(resolveGate => { resolve = resolveGate; });
    return { promise, resolve };
  };
  async function waitFor(predicate, description, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const value = predicate();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error('Timed out waiting for ' + description);
  }
  const messageTexts = session => session.deriveMessages().map(message => message.content[0].text);

  async function fixture(t, name) {
    const ctx = new Context();
    await ctx.plugin(SessionStore);
    await ctx.plugin((await import(installed.resolve('@deepseek-ai/dsh-session-data-persisted'))).PersistedSessionDataService);
    await ctx.plugin(SessionProjectionRegistry);
    let nativeCalls = 0;
    await ctx.plugin((await import(installed.resolve('@deepseek-ai/dsh-session-query'))).SessionQueryEngine);
    const list = new ApiSessionList({
      sessionProjections: ctx.sessionProjections,
      sessionQuery: ctx.sessionQuery,
      agents: { get: () => undefined, prompt: () => { nativeCalls++; throw Error('Native model must not run'); } },
      attachments: { imageLimits: { maxImageBytes: 1, maxImagesPerMessage: 1, maxMessageImageBytes: 1, maxImagePixels: 1, maxImageDimension: 1, mediaTypes: ['image/png'] } },
      logger: ctx.logger,
    }, 5, 100);
    await list.initialize();

    const directory = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-native-steering-'));
    chmodSync(directory, 0o700);
    const socketPath = join(directory, 's');
    const profile = { id: 'offline-fixture', host: 'never-connect.invalid', user: 'fixture', authMethod: 'key' };
    const prompts = [], steers = [], relays = [], facades = [], recorders = [], failures = [];
    let broker, owner, starts = 0;

    const controller = {
      ready: Promise.resolve({
        sessionId: 'remote-' + name,
        protocolCwd: '/remote/work',
        initialize: { agentCapabilities: { promptCapabilities: { image: true } }, _meta: { steering: { supported: true } } },
        sessionResponse: { sessionId: 'remote-' + name, modes: { currentModeId: 'default', availableModes: [{ id: 'acceptEdits' }] } },
      }),
      async setMode() { return {}; },
      prompt(value) {
        const pending = gate();
        prompts.push({ value, ...pending });
        return pending.promise;
      },
      async steer(value) { steers.push(value); return { outcome: 'injected' }; },
      async cancel() { prompts.at(-1)?.resolve({ stopReason: 'cancelled' }); return true; },
      async dispose() {},
      async close() { prompts.at(-1)?.resolve({ stopReason: 'cancelled' }); },
    };

    function spawnBridge() {
      const child = new EventEmitter(), socket = net.createConnection(socketPath);
      relays.push({ child, socket });
      child.stdin = new PassThrough();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => socket.destroy();
      socket.on('error', () => {});
      socket.on('close', () => child.emit('close', 0));
      socket.pipe(child.stdout);
      let bootstrap = '';
      child.stdin.on('data', chunk => {
        if (bootstrap === null) { socket.write(chunk); return; }
        bootstrap += chunk;
        const end = bootstrap.indexOf('\n');
        if (end >= 0) {
          socket.write(bootstrap.slice(end + 1));
          bootstrap = null;
        }
      });
      return child;
    }

    async function buildDurableLaunchSpec(options) {
      if (!broker) {
        broker = createDurableBroker({
          directory,
          identity: { ...options.identity, epoch: 'owner-epoch-' + name },
          createSession(hooks) {
            owner = new AcpSession({
              ...options.sessionOptions,
              ...hooks,
              profile,
              connectImpl: () => { starts++; return controller; },
            });
            return owner;
          },
        });
        await broker.listen(socketPath);
        await broker.start();
      }
      return { command: 'offline-unix-byte-relay', args: [], bootstrap: {} };
    }

    const native = await createNativeSession(ctx, 'native-' + name);
    const common = {
      id: 'durable-' + name,
      profile,
      agent: 'claude',
      cwd: directory,
      remotePath: '/remote/work',
      dshSessionId: native.id,
      spawn: spawnBridge,
      buildDurableLaunchSpec,
      createDurableLink: options => createDurableLink({ ...options, retryDelays: [5], heartbeatMs: 10000 }),
    };
    function facade(previous, afterSeq = 0, extra = {}) {
      const restored = previous ? {
        eventSeq: afterSeq,
        generation: previous.generation,
        sessionId: previous.sessionId,
        remoteExecution: { ...clone(previous.remoteExecution), lastRemoteSeq: afterSeq },
        nativeAdmissions: [...previous.nativeAdmissions].map(([requestId, content]) => ({
          requestId,
          content: clone(content),
          ...(previous.nativeAdmissionFingerprints.has(requestId) ? { fingerprint: previous.nativeAdmissionFingerprints.get(requestId) } : {}),
        })).concat([...previous.nativeAdmissionTombstones].map(([requestId, tombstone]) => ({ requestId, ...tombstone }))),
      } : {};
      const session = createDurableSession({ ...common, ...restored, ...extra });
      facades.push(session);
      return session;
    }
    async function recorder() {
      const value = await RemoteTurnRecorder.create({
        sessions: ctx.sessions,
        sessionProjections: ctx.sessionProjections,
        onError: error => failures.push(error),
      });
      recorders.push(value);
      return value;
    }
    async function beginBase(session, writer, requestId, text) {
      session.registerNativeContent(requestId, [{ type: 'text', text }]);
      writer.attach(session, native);
      const pending = session.prompt(text, { requestId });
      pending.catch(() => {});
      await waitFor(() => messageTexts(native).includes(text), 'native base prompt');
      await writer.flush();
      return pending;
    }

    t.after(async () => {
      for (const value of recorders.reverse()) { try { await value.dispose(); } catch {} }
      for (const value of facades.reverse()) { try { await value.dispose(); } catch {} }
      try { await broker?.dispose(); } finally {
        for (const { socket } of relays) socket.destroy();
        await ctx.fiber.dispose();
        assert.equal(dirname(directory), realpathSync(tmpdir()));
        assert.ok(directory.includes('/dsh-native-steering-'));
        rmSync(directory, { recursive: true, force: true });
      }
    });
    return {
      native,
      directory,
      facade,
      recorder,
      beginBase,
      prompts,
      steers,
      failures,
      get broker() { return broker; },
      get owner() { return owner; },
      get starts() { return starts; },
      get nativeCalls() { return nativeCalls; },
    };
  }

  function assertHostStoppedBase(native) {
    const end = native.snapshotEvents().find(event => event.type === 'turn/end' && event.data.turn === 1);
    assert.deepEqual(end?.data.reason, {
      kind: 'aborted',
      reason: { kind: 'hook', reason: 'remote turn: cut off by the stop of this Host' },
    });
  }

  function assertCompletedContinuation(native, expectedMessages) {
    const events = native.snapshotEvents();
    assert.deepEqual(events.map(event => event.type), [
      'turn/start', 'user/message', 'turn/end',
      'turn/start', 'user/message', 'turn/end',
    ]);
    assert.deepEqual(events.filter(event => event.type === 'turn/start').map(event => event.data.turn), [1, 2]);
    assert.deepEqual(events.filter(event => event.type === 'turn/end').map(event => event.data.reason.kind), ['aborted', 'completed']);
    assert.deepEqual(messageTexts(native), expectedMessages);
    assertHostStoppedBase(native);
  }

  // What recordOf (lib/acp.js) keeps of a durable facade, fed to a real store by a persistMetadata that honours the
  // checkpoint contract the way the runtime does.
  function storedBy(store) {
    const recordOf = session => ({
      id: session.id, profileId: 'offline-fixture', workspaceId: '', recordVersion: 3, agent: session.agent, cwd: session.cwd, remotePath: session.remotePath, agentPath: '',
      remoteRuntimeDir: session.remoteRuntimeDir, configuredRemotePath: session.configuredRemotePath, sessionId: session.sessionId, dshSessionId: session.dshSessionId,
      permission: session.permissionMode, requestedPermission: session.requestedPermission, config: session.config, commands: session.commands,
      generation: session.generation, eventSeq: session.eventSeq, remoteExecution: session.remoteExecution,
      nativeAdmissions: [...session.nativeAdmissions].map(([requestId, content]) => ({ requestId, content, ...(session.nativeAdmissionFingerprints.has(requestId) ? { fingerprint: session.nativeAdmissionFingerprints.get(requestId) } : {}) }))
        .concat([...session.nativeAdmissionTombstones].map(([requestId, tombstone]) => ({ requestId, ...tombstone }))),
      requests: [...session.requests.values()].map(({ promise, ...request }) => request), createdAt: session.createdAt, updatedAt: Date.now(),
    });
    return (session, opts) => { if (opts?.critical === false) store.checkpoint(recordOf(session)); else store.upsert(recordOf(session)); };
  }

  test('a finished turn gives up its admitted content once the recorder confirms its native mirror; the same identity is never admitted or recorded again', { timeout: 30000 }, async t => {
    const f = await fixture(t, 'settled');
    const store = new AcpStore({ storePath: join(f.directory, 'sessions.json'), syncFile: () => {} });
    const first = f.facade(undefined, 0, { eventStore: store, persistMetadata: storedBy(store) });
    await first.start();
    const writer = await f.recorder();
    const fingerprint = 'a'.repeat(64);
    first.registerNativeContent('settle-base', [{ type: 'text', text: 'a prompt that completes' }], fingerprint);
    const pending = f.beginBase(first, writer, 'settle-base', 'a prompt that completes');
    await waitFor(() => first.activeTurn && f.owner.activeTurn, 'live owner turn');
    // While the turn runs, nothing is given up, whatever the mirror says.
    assert.equal(first.settleNativeAdmissions(() => true), 0);
    assert.equal(first.nativeAdmissionState('settle-base'), 'admitted');
    f.prompts[0].resolve({ stopReason: 'end_turn' });
    await pending;
    await writer.flush();
    assert.equal(first.requests.get('settle-base').status, 'completed');
    assert.deepEqual(messageTexts(f.native), ['a prompt that completes']);
    // A recorder that names no mirror, or another turn, keeps the content.
    assert.equal(first.settleNativeAdmissions(() => false), 0);
    assert.equal(first.settleNativeAdmissions(turnId => turnId !== first.requests.get('settle-base').turnId), 0);
    assert.equal(first.nativeAdmissionState('settle-base'), 'admitted');
    const settled = first.settleNativeAdmissions((turnId, requestId, kind) => writer.recordedTurn(f.native.id, first.id, turnId, requestId, kind));
    assert.equal(settled, 1);
    assert.equal(first.nativeAdmissionState('settle-base'), 'settled');
    assert.deepEqual(first.nativeContentFor({ requestId: 'settle-base', generation: first.generation }), undefined);
    assert.doesNotThrow(() => first.validateNativeContentInput('settle-base', fingerprint));
    assert.throws(() => first.validateNativeContentInput('settle-base', 'b'.repeat(64)), { code: 'request_conflict' });
    // The tombstone is what the store keeps, and a facade restored from the record knows the identity is settled.
    await store.flush();
    const kept = store.get(first.id).nativeAdmissions.find(entry => entry.requestId === 'settle-base');
    assert.equal(kept.content, undefined);
    assert.equal(kept.fingerprint, fingerprint);
    const second = f.facade(first, first.eventSeq, { eventStore: store, persistMetadata: storedBy(store) });
    assert.equal(second.nativeAdmissionState('settle-base'), 'settled');
    assert.equal(second.nativeAdmissions.has('settle-base'), false);
    second.registerNativeContent('settle-base', [{ type: 'text', text: 'a second admission' }], fingerprint);
    assert.equal(second.nativeAdmissionState('settle-base'), 'settled', 'a settled identity is not admitted again');
    assert.deepEqual(second.nativeContentFor({ requestId: 'settle-base', generation: second.generation }), undefined);
    await second.dispose();
    // The retry of the same identity is answered by the owner: no second prompt, no second native message, no new record.
    first.registerNativeContent('settle-base', [{ type: 'text', text: 'a second admission' }], fingerprint);
    const once = f.native.snapshotEvents();
    const retry = await first.prompt('a prompt that completes', { requestId: 'settle-base' });
    assert.equal(retry.stopReason, 'end_turn', 'the retry is answered with the original result');
    assert.equal(f.prompts.length, 1, 'the owner was not asked twice');
    assert.equal(f.steers.length, 0);
    assert.deepEqual(f.native.snapshotEvents(), once, 'the native record gained nothing');
    assert.equal(first.settleNativeAdmissions(() => true), 0, 'nothing is left to settle');
    await writer.flush();
    assert.deepEqual(f.failures, []);
    assert.equal(f.nativeCalls, 0);
  });

  test('live Host rebuild restores activeTurn before steering one native continuation', { timeout: 30000 }, async t => {
    const f = await fixture(t, 'live');
    const first = f.facade();
    await first.start();
    const firstRecorder = await f.recorder();
    const base = f.beginBase(first, firstRecorder, 'live-base', 'base before Host rebuild');
    await waitFor(() => first.activeTurn && f.owner.activeTurn, 'live owner turn');

    await firstRecorder.dispose();
    assertHostStoppedBase(f.native);
    const afterSeq = f.broker.headSeq;
    assert.ok(first.events.some(event => event.type === 'turn_start' && event.seq <= afterSeq));
    await first.dispose();
    await assert.rejects(base, { code: 'remote_detached' });
    assert.equal(f.owner.status, 'prompting', 'Host detach leaves the owner prompt running');
    assert.equal(f.prompts.length, 1);

    // No turn_start is replayed: recovery must come from the real broker's
    // attached snapshot, not from a fabricated Host event or a second prompt.
    const second = f.facade(first, afterSeq);
    await second.start();
    assert.equal(second.eventSeq, afterSeq);
    assert.equal(second.events.some(event => event.type === 'turn_start'), false);
    assert.deepEqual(second.activeTurn, {
      id: f.owner.activeTurn.id,
      requestId: 'live-base',
      settled: false,
      completionReceived: false,
    });
    assert.equal(f.starts, 1);

    const restoredRecorder = await f.recorder();
    restoredRecorder.attach(second, f.native);
    const steering = await second.steer('steered after Host rebuild', { requestId: 'live-steer' });
    assert.equal(steering.outcome, 'injected');
    await restoredRecorder.flush();
    assert.deepEqual(messageTexts(f.native), ['base before Host rebuild', 'steered after Host rebuild']);
    assert.deepEqual(f.native.snapshotEvents().map(event => event.type), [
      'turn/start', 'user/message', 'turn/end', 'turn/start', 'user/message',
    ]);
    assert.equal(restoredRecorder.inspect(f.native).open.turn, 2);
    assert.equal(f.prompts.length, 1, 'recovery never resubmits the original prompt');
    assert.equal(f.steers.length, 1);

    f.prompts[0].resolve({ stopReason: 'end_turn' });
    await waitFor(() => f.native.snapshotEvents().at(-1)?.data?.reason?.kind === 'completed', 'continuation completion');
    await restoredRecorder.flush();
    assert.equal(second.activeTurn, null);
    assertCompletedContinuation(f.native, ['base before Host rebuild', 'steered after Host rebuild']);
    assert.deepEqual(f.failures, []);
    assert.equal(f.nativeCalls, 0);
  });

  test('historical bounded replay applies steered then stop and is idempotent', { timeout: 30000 }, async t => {
    const f = await fixture(t, 'historical');
    const first = f.facade();
    await first.start();
    const firstRecorder = await f.recorder();
    const base = f.beginBase(first, firstRecorder, 'historical-base', 'Host-stopped historical base');
    await waitFor(() => first.activeTurn && f.owner.activeTurn, 'historical owner turn');
    const turnId = f.owner.activeTurn.id;

    await firstRecorder.dispose();
    assertHostStoppedBase(f.native);
    const afterSeq = f.broker.headSeq;
    for (let index = 0; index < 1005; index++) {
      f.owner._emit({ type: 'text', turnId, text: 'offline padding ' + index });
    }
    const steering = await first.steer('steered while no recorder was attached', { requestId: 'historical-steer' });
    assert.equal(steering.outcome, 'injected');
    f.prompts[0].resolve({ stopReason: 'end_turn' });
    assert.equal((await base).stopReason, 'end_turn');
    await first.dispose();
    assert.equal(f.owner.activeTurn, null);
    assert.equal(f.owner.busy, false);
    assert.deepEqual(messageTexts(f.native), ['Host-stopped historical base']);

    // Replay begins at the pre-padding head. The facade retains only 1000 events,
    // so the later recorder cannot see this turn's original turn_start.
    const second = f.facade(first, afterSeq);
    await second.start();
    assert.equal(second.eventSeq, f.broker.headSeq);
    assert.equal(second.activeTurn, null);
    const tail = second.eventsSince(null, { tail: true, limit: 1000 }).events;
    assert.equal(tail.length, 1000);
    assert.equal(tail.some(event => event.type === 'turn_start' && event.turnId === turnId), false);
    const steeredIndex = tail.findIndex(event => event.type === 'user_message' && event.requestId === 'historical-steer');
    const stopIndex = tail.findIndex(event => event.type === 'stop' && event.turnId === turnId);
    assert.ok(steeredIndex >= 0, 'bounded replay retains the steered input');
    assert.ok(stopIndex > steeredIndex, 'canonical stop follows the steered input');

    const replay = await f.recorder();
    const detach = replay.attach(second, f.native);
    await replay.flush();
    assertCompletedContinuation(f.native, ['Host-stopped historical base', 'steered while no recorder was attached']);
    assert.equal(replay.inspect(f.native).open, null, 'a replayed stop leaves no late turn open');
    assert.equal(second.activeTurn, null);
    assert.equal(f.prompts.length, 1);
    assert.equal(f.starts, 1);
    const once = f.native.snapshotEvents();

    await detach();
    await replay.dispose();
    const again = await f.recorder();
    again.attach(second, f.native);
    await again.flush();
    assert.deepEqual(f.native.snapshotEvents(), once, 'detach/attach replay adds no message, turn, or end');
    assert.equal(again.inspect(f.native).open, null, 'idempotent replay never reopens the stopped turn');
    assert.deepEqual(f.failures, []);
    assert.equal(f.nativeCalls, 0);
  });
}
