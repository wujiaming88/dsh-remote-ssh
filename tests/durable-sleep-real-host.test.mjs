// A Session put to sleep on a real host and woken again, through the plugin's own durable path: the owner
// judges itself idle, releases the Agent, publishes `sleep.json` and exits; the helper confirms it is gone; a
// wake starts an owner that resumes the Agent session, and the Agent is asked for what it was told before.
// Opt in by naming the host and one Agent:
//   DSH_REAL_HOST='{"id":"devbox","host":"10.0.0.1","user":"me","authMethod":"kerberos","remoteRoot":"~"}' \
//   DSH_REAL_AGENT=claude node --test tests/durable-sleep-real-host.test.mjs
// Without the host one case is registered as skipped; with the host and no Agent nothing is registered. On the
// host the test makes one directory of its own, works only there, ends only the processes it can name and
// removes the directory at the end. What was observed is written to a directory of this machine, named in
// the output: the hibernate receipt, the sleeping record, the processes before and after, the events of both
// owners. The test fails when a step cannot be carried out or when the woken Agent does not remember the word.
import nodeTest from 'node:test';
import { realHostTest, realHostKeys } from './helpers/real-host-lock.mjs';

// Every test here works on the real host and holds it while it runs (tests/helpers/real-host-lock.mjs).
// One Agent: its lock alone, so that another Agent's tests run at the same time.
const test = realHostTest(nodeTest, { keys: realHostKeys(process.env.DSH_REAL_AGENT || 'claude') });
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSshExecutor } from '../lib/ssh.js';
import { withTimeout } from '../lib/acp-core.js';
import { ACP_AGENTS, AcpStore, createAcpRuntime } from '../lib/acp.js';
import { createDurableSession } from '../lib/durable-session.js';
import { closeFixtureExecution, durableRealHostFixture } from './helpers/durable-real-host-fixture.mjs';
import { profileFor, permissionFor, said, describe, allowEveryPermission } from './helpers/real-host-agents.mjs';

const target = process.env.DSH_REAL_HOST ? JSON.parse(process.env.DSH_REAL_HOST) : null;
const agentName = (process.env.DSH_REAL_AGENT || '').trim();
const autonomous = process.env.DSH_TEST_AUTONOMOUS_SLEEP === '1';
const START_LIMIT_MS = 300000, PROMPT_LIMIT_MS = 600000;
const nonce = () => randomBytes(4).toString('hex').toUpperCase();
const evidenceDirectory = () => mkdtempSync(join(tmpdir(), 'dsh-sleep-real-host-'));
const settle = async (read, what, limitMs = 120000) => {
  for (const end = Date.now() + limitMs; !read();) { if (Date.now() > end) assert.fail(what + ' was not reached in time'); await new Promise(resolve => setTimeout(resolve, 200)); }
};

if (!target) {
  test('sleep and wake on a real host: skipped — name the host with DSH_REAL_HOST and the Agent with DSH_REAL_AGENT=claude to run it', { skip: true }, () => {});
} else if (agentName) {
  test(`${agentName} on a real host: a Session is put to sleep, its owner exits, and the woken owner resumes it and remembers what it was told`, { timeout: 900000 }, async t => {
    assert.ok(Object.hasOwn(ACP_AGENTS, agentName), 'DSH_REAL_AGENT names an Agent the catalog does not know: ' + agentName);
    const evidence = join(evidenceDirectory(), agentName);
    mkdirSync(evidence, { recursive: true });
    const record = { agent: agentName, host: target.host, beganAt: new Date().toISOString(), outcome: 'incomplete', steps: {} };
    const save = () => writeFileSync(join(evidence, 'record.json'), JSON.stringify(record, null, 2));
    const profile = profileFor(target), permission = permissionFor(agentName), ssh = createSshExecutor();
    const onHost = async (command, timeoutMs = 60000) => {
      const result = await ssh.run(profile, command, { timeoutMs });
      const out = result.stdout.replace(/\r\n/g, '\n');
      if (!result.ok) throw Object.assign(new Error('the command on the host failed: ' + (result.stderr || result.error || ('exit ' + result.exitCode)) + (out.trim() ? '\n' + out.trim() : '')), { stdout: out });
      return out;
    };
    const fixture = durableRealHostFixture({ onHost, localDirectory: evidence });
    const id = 'sleep-' + agentName;
    const runtime = createAcpRuntime({ store: new AcpStore({ storePath: join(evidence, 'sessions.json') }), getProfile: async () => profile, createSession: createDurableSession, startTimeoutMs: START_LIMIT_MS,
      ...(autonomous ? { resolveDetachedIdleMs: () => 2500 } : {}),
      // What the Host does around a hibernation (lib/index.js): the native record is completed first, then the
      // facade is let go. There is no native recorder here, so the first is a no-op.
      settleRecording: async () => {}, onHibernated: session => runtime.detach(session.id, 'hibernated') });
    const events = [];
    let session = null; const word = nonce();
    const list = async file => {
      const processes = await fixture.scan();
      writeFileSync(join(evidence, file), JSON.stringify(processes, null, 2));
      return processes;
    };
    try {
      await fixture.setup();
      const createAt = performance.now();
      session = await fixture.run(() => runtime.create({ id, profile, agent: agentName, remotePath: fixture.workspace, remoteRuntimeDir: fixture.runtime, permission }));
      const createMs = Math.round(performance.now() - createAt);
      session.subscribe(event => events.push(event), { replay: true });
      allowEveryPermission(session);
      record.steps.start = { ms: createMs, sessionId: session.sessionId, permission: session.permissionMode, epoch: session.remoteExecution.epoch };
      const first = await withTimeout(session.prompt(`Remember the word ${word}. Reply with only OK.`), PROMPT_LIMIT_MS, 'the first prompt');
      assert.equal(first.stopReason, 'end_turn', 'the first prompt ended as ' + first.stopReason);
      const firstEvents = events.slice();
      writeFileSync(join(evidence, 'first-owner-events.ndjson'), firstEvents.map(event => JSON.stringify(event)).join('\n') + '\n');
      record.steps.firstPrompt = { text: said(firstEvents).slice(0, 1000), toolCalls: firstEvents.filter(event => event.type === 'tool_call').map(event => event.toolCallId) };
      await settle(() => session.status === 'ready' && !session.busy, 'the Session becoming idle');
      const before = await list('processes-before-hibernate.txt');
      record.steps.before = { processes: before, memory: await fixture.measureMemory() };
      // Hibernation: the owner's own act, confirmed through the helper before the record says so.
      const hibernatedAt = Date.now();
      let hibernated;
      if (autonomous) {
        const ownerId = session.remoteExecution.id;
        assert.match(ownerId, /^[a-f0-9-]{36}$/);
        const ownerDir = `${fixture.runtime}/durable-runs/${ownerId}`;
        // In this path the last Host is detached and sends no hibernate RPC.
        await runtime.detach(id, 'fixture-disconnect');
        assert.equal(runtime.store.get(id).remoteExecution.sleeping, undefined);
        let observedExit = false;
        for (const deadline = Date.now() + 45_000; Date.now() < deadline;) {
          const gotReceipt = (await onHost(`test -f "${ownerDir}/sleep.json" && echo yes || echo no`)).trim() === 'yes';
          if (gotReceipt && !(await fixture.scan()).some(process => process.worker)) { observedExit = true; break; }
          await new Promise(resolve => setTimeout(resolve, 250));
        }
        assert.equal(observedExit, true, 'the Linux owner retires with no Host hibernate call');
        const discover = await runtime.resume(id, { wake: false });
        assert.equal(discover.remoteExecution.sleeping, true);
        hibernated = { ok: true, sleeping: true, headSeq: discover.eventSeq };
        await runtime.detach(id, 'observed-autonomous-sleep');
      } else hibernated = await withTimeout(fixture.run(() => session.hibernate()), 120000, 'hibernate');
      record.steps.hibernate = { ...hibernated, ms: Date.now() - hibernatedAt };
      assert.equal(hibernated.ok, true); assert.equal(hibernated.sleeping, true, 'the Host confirmed the owner is gone before it wrote sleeping');
      const sleeping = runtime.store.get(session.id).remoteExecution;
      assert.equal(sleeping.sleeping, true); assert.equal(sleeping.sleepHeadSeq, hibernated.headSeq);
      assert.equal(runtime.get(session.id), null, 'the Host holds no live facade of it any more');
      assert.equal(runtime.store.get(session.id).detachedReason, autonomous ? 'observed-autonomous-sleep' : 'hibernated', 'the record says why the Host let go');
      // The owner's directory is under the remote runtime directory the launch named (lib/durable-launch.js).
      const runtimeDir = fixture.runtime;
      const sleep = JSON.parse(await onHost(`f="${runtimeDir}/durable-runs/${sleeping.id}/sleep.json"; test -f "$f" && cat "$f"`));
      record.steps.sleep = sleep;
      assert.equal(sleep.v, 1); assert.equal(sleep.id, sleeping.id); assert.equal(sleep.epoch, sleeping.sleepingEpoch); assert.equal(sleep.headSeq, sleeping.sleepHeadSeq);
      assert.equal(sleep.sessionId, session.sessionId); assert.equal(sleep.resumeSessionId, session.sessionId, 'the record names the Agent session to resume');
      assert.ok(Number.isSafeInteger(sleep.pid) && sleep.pid > 1, 'the record names the owner process');
      assert.ok(Number.isSafeInteger(sleep.pidStart) && sleep.pidStart > 0, 'the record names when the owner process started, as a Linux host tells it');
      assert.equal((await onHost(`kill -0 ${sleep.pid} 2>/dev/null && echo alive || echo gone`)).trim(), 'gone', 'the owner process is gone');
      const after = await list('processes-after-hibernate.txt');
      record.steps.after = { processes: after, memory: await fixture.measureMemory() };
      if (autonomous) {
        assert.ok(record.steps.before.memory.pssKiB > 0, 'the isolated tree had measurable resident memory');
        assert.deepEqual(record.steps.after.memory, { pssKiB: 0, unavailable: 0, processes: 0 });
      }
      // The Agent's own process tree is released with the owner. A service an Agent keeps for itself beyond one
      // Session (Hermes' gateway, which exits on its own idle timer) is recorded here, not asserted.
      assert.ok(after.every(process => !process.worker), 'the old worker is gone');
      // A facade asked not to wake finds the sleeping owner through the helper and does not start anything.
      const quiet = await runtime.resume(session.id, { wake: false });
      assert.equal(quiet.remoteExecution.sleeping, true); assert.equal(quiet.status, 'detached');
      await assert.rejects(quiet.prompt('must not be sent', { requestId: 'sleeping-prompt' }), { code: 'owner_hibernated' });
      await runtime.detach(session.id, 'test');
      // The wake: a new owner, a new epoch, the same Agent session. Its journal is the Host's, replayed: nothing
      // of the first turn may be in it a second time, and no turn may be open before the person writes again.
      const wokenAt = Date.now();
      const woken = await withTimeout(fixture.run(() => runtime.resume(id)), START_LIMIT_MS, 'wake');
      // The facade's own journal, complete when the attach has replayed everything up to the Host's cursor.
      const wokenEvents = [];
      woken.subscribe(event => wokenEvents.push(event));
      // The attach replays the Host's journal asynchronously (rc.160): it is complete once the hibernation and the end
      // of the first turn are both in it, which a slow wake delivers a little later than the resume itself.
      const expectedStops = firstEvents.filter(event => event.type === 'stop').length;
      const replayLimit = Date.now() + 60000; let replayed = [];
      while (Date.now() < replayLimit) {
        replayed = woken.bufferedEvents();
        if (replayed.filter(event => event.type === 'stop').length >= expectedStops && replayed.some(event => event.type === 'lifecycle')) break;
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      writeFileSync(join(evidence, 'woken-owner-replayed-events.ndjson'), replayed.map(event => JSON.stringify(event)).join('\n') + '\n');
      // Complete: the first turn ended, and the hibernation the Host asked for is the last thing in it.
      assert.equal(replayed.filter(event => event.type === 'stop').length, firstEvents.filter(event => event.type === 'stop').length, 'the replayed journal holds the end of the first turn');
      // After the hibernation only the woken owner's reports about itself follow (its `session/resume` answer).
      const own = ['commands', 'config', 'mode', 'session', 'session_info', 'usage'];
      const afterHibernation = replayed.slice(replayed.map(event => event.type).lastIndexOf('lifecycle') + 1).map(event => event.type).filter(type => !own.includes(type));
      assert.deepEqual(afterHibernation, [], "nothing of the Agent's own before the person writes again");
      record.steps.wake = { ms: Date.now() - wokenAt, epoch: woken.remoteExecution.epoch, previousEpoch: sleeping.sleepingEpoch, status: woken.status, sleeping: woken.remoteExecution.sleeping ?? null,
        replayed: { turnStarts: replayed.filter(event => event.type === 'turn_start').length, userMessages: replayed.filter(event => event.type === 'user_message').map(event => event.text), toolCalls: replayed.filter(event => event.type === 'tool_call').map(event => event.toolCallId) } };
      assert.equal(woken.remoteExecution.sleeping, undefined, 'the record no longer says sleeping');
      assert.notEqual(woken.remoteExecution.epoch, sleeping.sleepingEpoch, 'the woken owner has a new epoch');
      assert.equal(woken.status, 'ready', woken.lastError || '');
      assert.equal(woken.sessionId, session.sessionId, 'the same Agent session');
      const count = (list, type) => list.filter(event => event.type === type).length;
      // The facade keeps the last `maxEvents` (1000) of a journal in memory: a first turn that streamed more than that is
      // replayed as its tail. What must hold either way: no turn, message or tool call of the first turn is in the replay twice,
      // nothing of the first turn is in it that was not in it before, and nothing of the Agent's own follows the hibernation.
      const kept = (list, type, key) => list.filter(event => event.type === type).map(event => event[key]);
      for (const [type, key] of [['turn_start', 'turnId'], ['user_message', 'text'], ['tool_call', 'toolCallId']]) {
        const before = kept(firstEvents, type, key), again = kept(replayed, type, key);
        assert.equal(new Set(again).size, again.length, 'no ' + type + ' of the first turn is replayed twice');
        assert.ok(again.every(item => before.includes(item)), 'no ' + type + ' is in the replay that was not in the first turn');
        if (again.length < before.length) assert.deepEqual(again, before.slice(before.length - again.length), 'the replay is the tail of the first turn, in order');
      }
      assert.ok(count(replayed, 'text') <= count(firstEvents, 'text'), 'and no answer beyond those of the first turn');
      const beforeSubmit = performance.now(); let firstTextMs = null;
      const unwatch = woken.subscribe(event => {
        if (firstTextMs === null && event.type === 'text' && typeof event.text === 'string' && event.text.trim()) firstTextMs = Math.round(performance.now() - beforeSubmit);
      });
      let second;
      try { second = await withTimeout(woken.prompt('What word did I ask you to remember? Reply with only the word.'), PROMPT_LIMIT_MS, 'the second prompt'); }
      finally { unwatch(); }
      assert.equal(second.stopReason, 'end_turn', 'the second prompt ended as ' + second.stopReason);
      const fresh = wokenEvents.slice(replayed.length);
      const answer = said(fresh);
      record.steps.secondPrompt = { firstTextMs, text: answer.slice(-1500), remembered: answer.toLowerCase().includes(word.toLowerCase()) };
      assert.equal(record.steps.secondPrompt.remembered, true, 'the woken Agent did not remember the word: ' + answer.slice(-600));
      assert.equal(count(fresh, 'user_message'), 1, 'exactly the question of this turn');
      writeFileSync(join(evidence, 'woken-owner-events.ndjson'), wokenEvents.map(event => JSON.stringify(event)).join('\n') + '\n');
      record.outcome = 'slept-and-remembered';
    } catch (error) {
      record.outcome = 'failed'; record.failure = describe(error);
      if (events.length) writeFileSync(join(evidence, 'events-at-failure.ndjson'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
      save();
      t.diagnostic('evidence: ' + evidence);
      throw error;
    } finally {
      save();
      record.steps.cleanup = await fixture.cleanup({
        close: () => !runtime.store.get(id) && !runtime.get(id) ? [] : [{ label: id, close: () => closeFixtureExecution(runtime, id, fixture) }],
        dispose: () => runtime.shutdown(),
      });
      ssh.shutdown();
      save();
      t.diagnostic('evidence: ' + evidence + ' outcome: ' + record.outcome);
      assert.deepEqual(record.steps.cleanup.failures, [], 'durable fixture cleanup completed without errors');
    }
  });
}
