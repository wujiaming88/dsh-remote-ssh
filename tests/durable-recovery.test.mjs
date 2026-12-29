import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, chmodSync, realpathSync, readFileSync, writeFileSync, existsSync, symlinkSync, rmSync, watch, statSync, readdirSync, renameSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { RollingNdjsonJournal } from '../lib/rolling-ndjson.js';
import { durableRemoteHelper } from '../lib/durable-launch.js';

const require = createRequire(import.meta.url);
const hostFixture = fileURLToPath(new URL('./fixtures/durable-host.mjs', import.meta.url));
const adapterFixture = fileURLToPath(new URL('./fixtures/durable-adapter.mjs', import.meta.url));
const workerBundle = fileURLToPath(new URL('../lib/durable-worker-bundle.js', import.meta.url));
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const readLines = path => {
  try { return readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
};
const readEventJournal = directory => {
  const journal = new RollingNdjsonJournal({ path: join(directory, 'broker-events.ndjson') });
  return journal.segments().flatMap(segment => journal.readSegment(segment).toString('utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)));
};
function untilFile(directory, predicate, label) {
  return new Promise((resolve, reject) => {
    let watcher, timer;
    const check = () => {
      try { const result = predicate(); if (result) { watcher?.close(); clearTimeout(timer); resolve(result); return true; } }
      catch (error) { watcher?.close(); clearTimeout(timer); reject(error); return true; }
      return false;
    };
    if (check()) return;
    watcher = watch(directory, check);
    watcher.on('error', reject);
    timer = setTimeout(() => { watcher.close(); reject(Error('Timed out waiting for ' + label)); }, 15000);
    check();
  });
}
async function startHost(f, locatorPath = f.locatorPath) {
  const child = spawn(process.execPath, [hostFixture, locatorPath], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  const messages = [], waiters = []; let stderr = '';
  child.stderr.setEncoding('utf8'); child.stderr.on('data', data => { stderr = (stderr + data).slice(-4000); });
  child.stdout.resume();
  child.on('message', message => {
    messages.push(message);
    if (message.type === 'helper') f.helpers.add(message.pid);
    for (const waiter of [...waiters]) if (waiter.predicate(message)) { clearTimeout(waiter.timer); waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(message); }
  });
  const host = {
    child, messages,
    next(predicate) {
      const found = messages.find(predicate); if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, timer: setTimeout(() => {
          waiters.splice(waiters.indexOf(waiter), 1);
          reject(Error('Host message timeout: ' + JSON.stringify(messages.map(m => ({ type: m.type, state: typeof m.state === 'string' ? m.state : m.state?.status, error: m.error, code: m.code, correlation: m.correlation, event: m.event?.type }))) + '\n' + stderr));
        }, 15000) }; waiters.push(waiter);
      });
    },
    send(message) { child.send(message); },
    async request(message) {
      const correlation = randomUUID(); child.send({ ...message, correlation });
      return host.next(m => m.correlation === correlation);
    },
    async kill() { if (child.exitCode == null && child.signalCode == null) { const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited; } },
    async detach() {
      if (child.exitCode != null || child.signalCode != null) return;
      const exited = once(child, 'exit'); await host.request({ action: 'detach' }); await exited;
    },
  };
  f.hosts.push(host);
  const ready = await host.next(m => m.type === 'ready' || m.type === 'fatal');
  assert.equal(ready.type, 'ready', JSON.stringify(ready) + stderr); host.ready = ready.attached;
  return host;
}
function ownedKill(pid, expectedCommand) {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) throw Error('Unsafe test process id');
  const result = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
  if (result.status === 1 && !result.stdout.trim()) return;
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(expectedCommand), 'Refuse to kill a process whose fixture identity changed: ' + result.stdout);
  try { process.kill(pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
}
async function fixture(t) {
  assert.equal(existsSync(workerBundle), true, 'Run node build-remote.mjs before durable recovery tests');
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-recovery-')); chmodSync(root, 0o700);
  const runtime = join(root, 'runtime'), workspace = join(root, 'workspace');
  mkdirSync(runtime, { mode: 0o700 }); mkdirSync(workspace, { mode: 0o700 });
  const marker = randomUUID(), id = randomUUID(), generation = randomUUID();
  writeFileSync(join(workspace, 'fixture-marker'), marker, { mode: 0o600 });
  const packages = join(runtime, 'node_modules', '@agentclientprotocol'); mkdirSync(packages, { recursive: true, mode: 0o700 });
  const sdk = resolve(dirname(require.resolve('@agentclientprotocol/sdk')), '../../..');
  assert.equal(readJson(join(sdk, 'package.json')).version, '2.16.1');
  symlinkSync(sdk, join(packages, 'sdk'));
  const adapter = join(packages, 'claude-agent-acp'); mkdirSync(join(adapter, 'dist'), { recursive: true, mode: 0o700 });
  writeFileSync(join(adapter, 'package.json'), JSON.stringify({ name: '@agentclientprotocol/claude-agent-acp', version: '0.120.1', type: 'module' }), { mode: 0o600 });
  writeFileSync(join(adapter, 'dist', 'index.js'), readFileSync(adapterFixture), { mode: 0o600 });
  const binding = { agent: 'claude', cwd: workspace, remotePath: workspace, remoteRuntimeDir: runtime, agentPath: process.execPath, workspaceId: marker, dshSessionId: marker, generation };
  const locatorPath = join(root, 'host-locator.json');
  writeFileSync(locatorPath, JSON.stringify({ marker, workspace, runtime, cursor: 0, eventBlockBytes: 1024, eventMaxSealBytes: 8192, events: join(root, 'host-events.ndjson'), identity: { id, token: randomBytes(32).toString('hex'), binding }, sessionOptions: { ...binding, id, permission: 'default', eventSeq: 0 } }), { mode: 0o600 });
  const directory = join(runtime, 'durable-runs', id), tracePath = join(workspace, 'adapter-trace.ndjson');
  const f = { root, runtime, workspace, marker, id, directory, locatorPath, tracePath, hosts: [], helpers: new Set() };
  t.after(async () => {
    for (const host of f.hosts) { await Promise.race([host.detach(), new Promise(resolve => setTimeout(resolve, 5000))]); await host.kill(); }
    for (const pid of f.helpers) ownedKill(pid, marker);
    const adapterOwner = join(workspace, 'adapter-owner.json');
    if (existsSync(adapterOwner)) {
      const owner = readJson(adapterOwner); assert.equal(owner.marker, marker);
      ownedKill(owner.pid, 'dsh-durable-test-adapter:' + marker);
    }
    const ownerPath = join(directory, 'broker-owner.json'), launchPath = join(directory, 'launch.json');
    if (existsSync(ownerPath) && existsSync(launchPath)) {
      const owner = readJson(ownerPath), launch = readJson(launchPath);
      assert.equal(owner.id, id); assert.equal(owner.binding.workspaceId, marker); assert.equal(owner.epoch, launch.epoch);
      ownedKill(owner.pid, join(runtime, 'durable-workers', launch.workerHash + '.mjs'));
      const socketDirectory = dirname(launch.socketPath);
      assert.equal(dirname(socketDirectory), realpathSync('/tmp')); assert.ok(socketDirectory.startsWith(join(realpathSync('/tmp'), 'dsh-acp-')));
      assert.equal(statSync(socketDirectory).uid, process.getuid());
      rmSync(socketDirectory, { recursive: true, force: true });
    }
    assert.equal(dirname(root), realpathSync(tmpdir())); assert.ok(root.startsWith(join(realpathSync(tmpdir()), 'dsh-recovery-')));
    rmSync(root, { recursive: true, force: true });
  });
  return f;
}

test('unsafe writable private execution registry is rejected before creating an execution owner', async t => {
  const f = await fixture(t), runs = join(f.runtime, 'durable-runs');
  mkdirSync(runs, { mode: 0o700 });
  chmodSync(runs, 0o777);
  await assert.rejects(() => startHost(f), /remote_private_directory/);
  assert.equal(existsSync(f.directory), false);
  chmodSync(runs, 0o700);
});

test('missing active owner without terminal evidence is never recreated', { timeout: 30000 }, async t => {
  const f = await fixture(t), host = await startHost(f);
  const owner = readJson(join(f.directory, 'broker-owner.json')), launch = readJson(join(f.directory, 'launch.json'));
  assert.equal(owner.id, f.id); assert.equal(owner.binding.workspaceId, f.marker);
  ownedKill(owner.pid, join(f.runtime, 'durable-workers', launch.workerHash + '.mjs'));
  const lost = await host.next(message => message.type === 'connection' && message.state === 'error');
  assert.equal(lost.code, 'remote_broker_lost');
  assert.equal(existsSync(join(f.directory, 'terminal.json')), false);
  const trace = readLines(f.tracePath);
  assert.equal(trace.filter(event => event.type === 'initialize').length, 1);
  assert.equal(trace.filter(event => event.type === 'new').length, 1);
  assert.equal(trace.filter(event => event.type === 'prompt').length, 0);
});

test('a legacy terminal Agent error owner upgrades in place without replaying its failed request', { timeout: 30000 }, async t => {
  const f=await fixture(t),currentWorker=readFileSync(workerBundle,'utf8');
  // esbuild renames a bundled binding (error -> error2) whenever another module adds a top-level `error`; the
  // legacy fixture must not depend on that incidental name, and must fail here, not 15 seconds later, if the text moves.
  const legacyWorker=currentWorker.replace(/\berror\d* instanceof RequestError && error\d*\.code !== -32600 && !this\.steeringUncertain/,'false').replace('if (frame.method === "close" && frame.recover) {','if (false) {');
  assert.notEqual(legacyWorker,currentWorker);assert.ok(!legacyWorker.includes('if (frame.method === "close" && frame.recover)'),'legacy fixture must retain unconditional close behavior');
  assert.ok(!/instanceof RequestError && error\d*\.code !== -32600 && !this\.steeringUncertain/.test(legacyWorker),'legacy fixture must drop the terminal Agent error recovery');
  const locator=readJson(f.locatorPath);locator.workerSource=legacyWorker;writeFileSync(f.locatorPath,JSON.stringify(locator),{mode:0o600});
  writeFileSync(join(f.workspace,'fail-prompt'),'',{mode:0o600});
  const first=await startHost(f),oldLaunch=readJson(join(f.directory,'launch.json'));
  const failed=await first.request({action:'call',method:'prompt',opId:'legacy-request',args:{text:'legacy failed prompt',requestId:'legacy-request'}});
  assert.equal(failed.error.code,'-32603');
  const failedState=await first.next(message=>message.type==='state'&&message.state?.status==='error');
  const events=readLines(join(f.root,'host-events.ndjson')),stop=events.at(-1),failure=events.at(-2);
  assert.equal(stop.type,'stop');assert.equal(stop.stopReason,'error');assert.equal(failure.code,-32603);
  const closeOpId='terminal-recovery-close:'+f.id+':'+stop.seq;
  const recoveryProof={seq:stop.seq,turnId:stop.turnId,requestId:stop.requestId,code:-32603,closeOpId};
  const closed=await first.request({action:'call',method:'close',opId:closeOpId,args:{},recover:recoveryProof});assert.equal(closed.error,undefined,JSON.stringify(closed));
  await first.detach();
  const recovered=readJson(f.locatorPath);
  recovered.recover=recoveryProof;
  recovered.sessionOptions={...recovered.sessionOptions,eventSeq:stop.seq,requests:failedState.requests,resumeSessionId:'same-remote-session'};
  recovered.workerSource=currentWorker;writeFileSync(f.locatorPath,JSON.stringify(recovered),{mode:0o600});
  writeFileSync(join(f.workspace,'allow-resume'),'',{mode:0o600});rmSync(join(f.workspace,'fail-prompt'));writeFileSync(join(f.workspace,'fast-prompt'),'',{mode:0o600});
  recovered.recover.code=-32601;writeFileSync(f.locatorPath,JSON.stringify(recovered),{mode:0o600});
  await assert.rejects(startHost(f),/remote_recovery_not_terminal/);
  recovered.recover.code=-32603;writeFileSync(f.locatorPath,JSON.stringify(recovered),{mode:0o600});
  renameSync(f.directory,f.directory+'.recovery-interrupted');mkdirSync(f.directory,{mode:0o700});
  const staleLock=f.directory+'.recovery-lock';mkdirSync(staleLock,{mode:0o700});writeFileSync(join(staleLock,'owner.json'),JSON.stringify({pid:999999,createdAt:Date.now()}),{mode:0o600});
  await assert.rejects(startHost(f),/remote_recovery_in_progress/);
  rmSync(staleLock,{recursive:true}); // Explicit operator unlock after proving no recovery process is alive.
  const attempts=await Promise.allSettled([startHost(f),startHost(f)]);
  assert.equal(attempts.filter(attempt=>attempt.status==='fulfilled').length,1);assert.equal(attempts.filter(attempt=>attempt.status==='rejected').length,1);
  const second=attempts.find(attempt=>attempt.status==='fulfilled').value;assert.equal(second.ready.state.status,'ready',JSON.stringify(second.ready));
  const staleClose=await second.request({action:'call',method:'close',opId:closeOpId,args:{},recover:recoveryProof});
  assert.equal(staleClose.error.code,'remote_recovery_not_terminal','a stale queued close must not terminate the recovered owner');
  const newLaunch=readJson(join(f.directory,'launch.json'));assert.equal(newLaunch.epoch,oldLaunch.epoch);assert.notEqual(newLaunch.workerHash,oldLaunch.workerHash);
  assert.equal(readdirSync(dirname(f.directory)).filter(name=>name.startsWith(f.id+'.recovery-')).length,1);
  const replay=await second.request({action:'call',method:'prompt',opId:'legacy-request',args:{text:'legacy failed prompt',requestId:'legacy-request'}});
  assert.equal(replay.error.code,'request_outcome_unknown');
  const fresh=await second.request({action:'call',method:'prompt',opId:'fresh-request',args:{text:'fresh prompt',requestId:'fresh-request'}});
  assert.equal(fresh.value.stopReason,'end_turn');
  const trace=readLines(f.tracePath);
  assert.equal(trace.filter(event=>event.type==='new').length,1,JSON.stringify(trace));assert.equal(trace.filter(event=>event.type==='resume').length,1);
  assert.equal(trace.filter(event=>event.type==='prompt').length,2);assert.equal(trace.filter(event=>event.type==='initialize').length,2);
  assert.equal(trace.filter(event=>event.type==='close').length,0,'legacy recovery must not close the upstream Claude session');
})

test('real remote owner survives killed Host, helper reconnects, permissions/forms replay without a second prompt', { timeout: 90000 }, async t => {
  const f = await fixture(t), first = await startHost(f);
  assert.equal(first.ready.state.status, 'ready', first.ready.state.lastError || JSON.stringify(first.ready.state));
  // Abrupt SSH-helper death must reconnect the link without touching the owner.
  const helpersBefore = first.messages.filter(m => m.type === 'helper').length;
  await first.request({ action: 'cut_helper' });
  await first.next(m => m.type === 'helper' && first.messages.filter(n => n.type === 'helper').indexOf(m) >= helpersBefore);
  const reconnected = () => first.messages.filter(m => m.type === 'connection' && m.state === 'connected').length >= 2;
  if (!reconnected()) await first.next(m => m.type === 'connection' && m.state === 'connected' && reconnected());
  const promptId = 'one-and-only-prompt';
  first.send({ action: 'call', correlation: 'original-prompt', opId: promptId, method: 'prompt', args: { text: 'do one remote task', requestId: promptId }, dropAccepted: true });
  await first.next(m => m.type === 'ack_dropped' && m.opId === promptId);
  await first.next(m => m.type === 'event' && m.event.type === 'turn_start');
  // Query after ACK loss must find the original pending operation, not resend it.
  const connectedCount = () => first.messages.filter(m => m.type === 'connection' && m.state === 'connected').length;
  if (connectedCount() < 3) await first.next(m => m.type === 'connection' && m.state === 'connected' && connectedCount() >= 3);
  const pending = await first.request({ action: 'query', opIds: [promptId] });
  assert.equal(pending.value[0].status, 'pending');
  assert.equal(readLines(f.tracePath).filter(e => e.type === 'prompt').length, 1);
  await first.kill();
  assert.equal(readJson(f.locatorPath).identity.id, f.id);
  assert.equal(typeof readJson(f.locatorPath).identity.epoch, 'string');
  assert.equal(statSync(f.locatorPath).mode & 0o777, 0o600);

  writeFileSync(join(f.workspace, 'release-permission'), '', { mode: 0o600 });
  await untilFile(f.workspace, () => readLines(f.tracePath).find(e => e.type === 'offline_progress'), 'remote progress after Host death');
  await untilFile(f.directory, () => readEventJournal(f.directory).find(e => e.type === 'permission'), 'durable permission callback');
  const second = await startHost(f);
  assert.equal(second.ready.state.sessionId, 'same-remote-session');
  assert.equal(second.ready.state.pendingPermissions.length, 1);
  const permission = second.ready.state.pendingPermissions[0];
  const allowed = await second.request({ action: 'call', method: 'permission', opId: 'allow-once', args: { requestId: permission.requestId, optionId: 'allow' } });
  assert.equal(allowed.value.ok, true);
  await untilFile(f.workspace, () => readLines(f.tracePath).find(e => e.type === 'permission_answered'), 'permission reply reaching original ACP request');
  await second.kill();

  writeFileSync(join(f.workspace, 'release-form'), '', { mode: 0o600 });
  await untilFile(f.directory, () => readEventJournal(f.directory).find(e => e.type === 'elicitation'), 'durable form callback while disconnected');
  const third = await startHost(f);
  assert.equal(third.ready.state.pendingPermissions.length, 0); assert.equal(third.ready.state.pendingElicitations.length, 1);
  const elicitation = third.ready.state.pendingElicitations[0];
  const answered = await third.request({ action: 'call', method: 'elicitation', opId: 'answer-once', args: { requestId: elicitation.requestId, action: 'accept', content: { answer: 'yes' } }, dropAccepted: true });
  assert.equal(answered.value.action, 'accept');
  await third.next(m => ['state', 'attached'].includes(m.type) && m.state.status === 'ready' && m.state.pendingTurns === 0);
  const completed = await third.request({ action: 'query', opIds: [promptId, 'allow-once', 'answer-once'] });
  assert.deepEqual(completed.value.map(op => op.status), ['completed', 'completed', 'completed']);
  assert.equal(completed.value[0].result.value.stopReason, 'end_turn');
  await third.detach();

  const fourth = await startHost(f);
  assert.equal(fourth.ready.state.status, 'ready'); assert.equal(fourth.ready.state.pendingTurns, 0);
  const finalResult = await fourth.request({ action: 'query', opIds: [promptId] });
  assert.equal(finalResult.value[0].result.value.stopReason, 'end_turn');
  // A second Host explicitly takes ownership; the old writer cannot mutate it.
  const competingPath = join(f.root, 'competing-locator.json'), competing = readJson(f.locatorPath);
  competing.events = join(f.root, 'competing-events.ndjson');
  writeFileSync(competingPath, JSON.stringify(competing), { mode: 0o600 });
  const fifth = await startHost(f, competingPath);
  const fenced = await fourth.request({ action: 'call', method: 'cancel', opId: 'stale-cancel', args: {} });
  assert.equal(fenced.error.code, 'writer_fenced');
  const conflict = await fifth.request({ action: 'call', method: 'prompt', opId: promptId, args: { text: 'DIFFERENT task', requestId: promptId } });
  assert.equal(conflict.error.code, 'operation_conflict');
  const counts = readLines(f.tracePath);
  for (const type of ['initialize', 'new', 'prompt', 'permission_answered', 'form_answered', 'completed']) assert.equal(counts.filter(e => e.type === type).length, 1, type);
  assert.equal(counts.filter(e => e.type === 'resume').length, 0);
  const events = readLines(join(f.root, 'host-events.ndjson'));
  assert.equal(new Set(events.map(e => e.seq)).size, events.length);
  assert.ok(events.some(e => e.text === 'continued after Host death'));
  // Lose the final close receipt, then kill the Host. Retirement must leave a
  // verifiable terminal receipt, not an unreachable owner or a replacement SDK.
  fifth.send({ action: 'call', correlation: 'lost-close', method: 'close', opId: 'explicit-close', args: {}, dropResult: true });
  await fifth.next(m => m.type === 'ack_dropped' && m.opId === 'explicit-close');
  await fifth.kill(); await fourth.detach();
  const terminalPath = join(f.directory, 'terminal.json');
  await untilFile(f.directory, () => existsSync(terminalPath) && readJson(terminalPath), 'closed owner terminal publication');
  const terminal = readJson(terminalPath);
  assert.equal(terminal.state.status, 'closed'); assert.equal(statSync(terminalPath).mode & 0o777, 0o600);
  const terminalLocator = readJson(competingPath), terminalLocatorPath = join(f.root, 'terminal-locator.json');
  terminalLocator.cursor = 0; terminalLocator.events = join(f.root, 'terminal-replay.ndjson');
  const terminalJournal = new RollingNdjsonJournal({ path: join(f.directory, 'broker-events.ndjson') }), terminalSegments = terminalJournal.segments();
  const uncompressedBytes = terminalSegments.reduce((sum, segment) => sum + segment.rawBytes, 0);
  const storedBytes = terminalSegments.reduce((sum, segment) => sum + (segment.compressed ? segment.gzipBytes : segment.rawBytes), 0);
  const readBudget = Math.max(storedBytes, statSync(join(f.directory, 'broker-operations.ndjson')).size) + 1024;
  assert.ok(uncompressedBytes > readBudget, { uncompressedBytes, readBudget }, 'terminal replay must prove that inflated bytes are not subject to the physical read budget');
  terminalLocator.helperSource = durableRemoteHelper.toString().replace('MAX_JOURNAL=300*1024*1024', 'MAX_JOURNAL=' + readBudget);
  assert.notEqual(terminalLocator.helperSource, durableRemoteHelper.toString());
  writeFileSync(terminalLocatorPath, JSON.stringify(terminalLocator), { mode: 0o600 });
  const sixth = await startHost(f, terminalLocatorPath);
  assert.equal(sixth.ready.state.status, 'closed'); assert.equal(sixth.ready.terminal, true);
  const closeQuery = await sixth.request({ action: 'query', opIds: ['explicit-close', promptId] });
  assert.deepEqual(closeQuery.value.map(op => op.status), ['completed', 'completed']);
  assert.equal(closeQuery.value[0].result.value.closed, true);
  const repeated = await sixth.request({ action: 'call', method: 'close', opId: 'explicit-close', args: {} });
  assert.equal(repeated.value.closed, true);
  const confirmed = await sixth.request({ action: 'call', method: 'close', opId: 'already-closed-confirmation', args: {} });
  assert.equal(confirmed.value.alreadyClosed, true);
  const oldPrompt = await sixth.request({ action: 'call', method: 'prompt', opId: promptId, args: { text: 'do one remote task', requestId: promptId } });
  assert.equal(oldPrompt.value.stopReason, 'end_turn');
  const forbidden = await sixth.request({ action: 'call', method: 'prompt', opId: 'must-not-restart', args: { text: 'new task' } });
  assert.equal(forbidden.error.code, 'remote_session_closed');
  const oldConflict = await sixth.request({ action: 'call', method: 'prompt', opId: promptId, args: { text: 'changed task' } });
  assert.equal(oldConflict.error.code, 'operation_conflict');
  const terminalReplay = readLines(terminalLocator.events);
  const terminalManifest = readJson(join(f.directory, 'broker-events.ndjson.segments', 'index.json'));
  assert.ok(terminalManifest.blocks.length > 0, 'the real remote test must exercise sealed gzip blocks');
  assert.deepEqual(readEventJournal(f.directory).map(event => event.seq), terminalReplay.map(event => event.seq));
  assert.equal(terminalReplay.at(-1).seq, terminal.headSeq);
  assert.equal(new Set(terminalReplay.map(e => e.seq)).size, terminalReplay.length);
  const ownerPid = readJson(join(f.directory, 'broker-owner.json')).pid;
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 3000;
    const check = () => {
      try { process.kill(ownerPid, 0); } catch (error) { if (error.code === 'ESRCH') return resolve(); return reject(error); }
      if (Date.now() > deadline) return reject(Error('Closed worker did not exit'));
      setTimeout(check, 25);
    }; check();
  });
  const afterTerminal = readLines(f.tracePath);
  for (const type of ['initialize', 'new', 'prompt', 'close']) assert.equal(afterTerminal.filter(e => e.type === type).length, 1, type);
  await sixth.detach();
});

test('an owner still starting its Agent is reported as that, and the next attach finds it', { timeout: 60000 }, async t => {
  const f = await fixture(t);
  // The caller waits less than the Agent takes to start, as a Host does when the
  // Agent is slow under load. The owner itself is not hurried, and none is started twice.
  const locator = readJson(f.locatorPath);
  writeFileSync(f.locatorPath, JSON.stringify({ ...locator, readyWaitMs: 300 }), { mode: 0o600 });
  process.env.DSH_TEST_ADAPTER_DELAY_MS = '2500'; t.after(() => { delete process.env.DSH_TEST_ADAPTER_DELAY_MS; });
  await assert.rejects(startHost(f), error => /The remote owner is still starting its Agent; nothing was resent/.test(String(error && error.message || error)));
  // The Host that gave up is stopped here, as it would be by the reader closing.
  await f.hosts[f.hosts.length - 1].kill();
  // Its Agent is running, only not ready yet.
  const agentPid = readJson(join(f.workspace, 'adapter-owner.json')).pid; process.kill(agentPid, 0);
  await untilFile(f.directory, () => { try { statSync(join(f.directory, 'ready.json')); return true; } catch { return false; } }, 'the owner to finish starting its Agent');
  delete process.env.DSH_TEST_ADAPTER_DELAY_MS;
  // Once it has, an ordinary attach reaches that same owner.
  const attached = await startHost(f);
  assert.equal(attached.ready.state.status, 'ready', attached.ready.state.lastError || JSON.stringify(attached.ready.state));
  assert.equal(readLines(f.tracePath).filter(event => event.type === 'initialize').length, 1, 'the Agent was initialised once');
  assert.equal(readJson(join(f.directory, 'launch.json')).workerHash, locator.workerHash || readJson(join(f.directory, 'launch.json')).workerHash);
  await attached.request({ action: 'call', method: 'close', opId: 'close-after-slow-start', args: {} });
  // Closed, the owner ends on its own and takes nothing with it.
  await untilFile(f.directory, () => { try { statSync(join(f.directory, 'terminal.json')); return true; } catch { return false; } }, 'the owner to end');
  const ownerPid = readJson(join(f.directory, 'broker-owner.json')).pid;
  for (let i = 0; i < 100; i++) { try { process.kill(ownerPid, 0); await new Promise(resolve => setTimeout(resolve, 100)); } catch { break; } }
});

test('work the Agent sends with no prompt in flight is a turn it began on the owner: written by the worker on the host, still open after the Host is replaced, ended by Stop and by the person’s next message', { timeout: 90000 }, async t => {
  const f = await fixture(t), first = await startHost(f);
  assert.equal(first.ready.state.status, 'ready', first.ready.state.lastError || JSON.stringify(first.ready.state));
  assert.equal(first.ready.state.busy, false, 'nothing is in flight when the Session is attached');
  const journal = () => readLines(join(f.root, 'host-events.ndjson'));
  assert.equal(journal().some(event => event.type === 'turn_start' && event.initiator === 'agent'), false);
  // The Agent begins work by itself; no prompt is sent.
  writeFileSync(join(f.workspace, 'agent-work'), '', { mode: 0o600 });
  const thought = await first.next(m => m.type === 'event' && m.event.type === 'thought');
  const turnId = thought.event.turnId;
  await first.next(m => m.type === 'event' && m.event.type === 'text' && m.event.turnId === turnId);
  await first.next(m => ['state', 'attached'].includes(m.type) && m.state.busy === true && m.state.pendingTurns === 0);
  const own = journal().filter(event => event.turnId === turnId);
  assert.deepEqual(own.map(event => event.type), ['turn_start', 'thought', 'text'], JSON.stringify(own));
  assert.deepEqual([own[0].initiator, own[0].submitted, own[0].requestId], ['agent', false, undefined], 'the turn is written as the Agent’s own, with no message said to have been sent');
  assert.equal(journal().some(event => event.type === 'user_message'), false, 'no message anybody wrote is in the journal');
  assert.equal(readLines(f.tracePath).filter(event => event.type === 'prompt').length, 0, 'and none was sent to the Agent');
  // The Host is replaced. The owner keeps the turn as it was, and nobody has reported it ended.
  await first.kill();
  const second = await startHost(f);
  assert.equal(second.ready.state.status, 'ready'); assert.equal(second.ready.state.busy, true); assert.equal(second.ready.state.pendingTurns, 0);
  assert.equal(journal().some(event => event.type === 'stop' && event.turnId === turnId), false);
  // Stop reaches the Agent as `session/cancel`, the same as for a turn the person began; the turn ends as cancelled.
  const stopped = await second.request({ action: 'call', method: 'cancel', opId: 'stop-the-agent-work', args: {} });
  assert.equal(stopped.error, undefined, JSON.stringify(stopped));
  await second.next(m => ['state', 'attached'].includes(m.type) && m.state.busy === false && m.state.pendingTurns === 0);
  await untilFile(f.workspace, () => readLines(f.tracePath).find(event => event.type === 'cancel'), 'the cancel reaching the Agent');
  const stoppedTurn = journal().find(event => event.type === 'stop' && event.turnId === turnId);
  assert.deepEqual([stoppedTurn.initiator, stoppedTurn.stopReason, stoppedTurn.submitted], ['agent', 'cancelled', false]);
  assert.equal(journal().filter(event => event.type === 'stop').length, 1, 'the Agent sent nothing after the cancel, so no turn opened again');
  // The Agent begins again. This time the person sends a message: the turn ends because of it, and theirs follows.
  writeFileSync(join(f.workspace, 'agent-work'), '', { mode: 0o600 });
  const again = await second.next(m => m.type === 'event' && m.event.type === 'thought' && m.event.turnId !== turnId);
  const secondTurn = again.event.turnId;
  await second.next(m => m.type === 'event' && m.event.type === 'text' && m.event.turnId === secondTurn);
  writeFileSync(join(f.workspace, 'fast-prompt'), '', { mode: 0o600 });
  const answer = await second.request({ action: 'call', method: 'prompt', opId: 'after-the-agent-work', args: { text: 'a request of the person', requestId: 'after-the-agent-work' } });
  assert.equal(answer.value?.stopReason, 'end_turn', JSON.stringify(answer));
  const events = journal();
  const agentStop = events.findIndex(event => event.type === 'stop' && event.turnId === secondTurn);
  const message = events.findIndex(event => event.type === 'user_message');
  assert.ok(agentStop >= 0 && agentStop < message, 'the turn ends right before the person’s message is written');
  assert.deepEqual([events[agentStop].initiator, events[agentStop].stopReason, events[agentStop].submitted], ['agent', 'superseded', false]);
  assert.equal(new Set(events.filter(event => event.type === 'turn_start').map(event => event.turnId)).size, 3, 'two turns of the Agent and one of the person');
  assert.deepEqual(events.filter(event => event.type === 'stop').map(event => [event.initiator || 'person', event.stopReason]), [['agent', 'cancelled'], ['agent', 'superseded'], ['person', 'end_turn']]);
  await second.detach();
  // What the page reads from that journal.
  const { replay } = await import('../src/client/events.js');
  const { settledTurnSummaries, turnSummaryText } = await import('../src/client/turn-summary-model.js');
  const { transcriptEntries } = await import('../src/client/transcript-model.js');
  const scope = JSON.stringify(['same-remote-session', secondTurn]);
  const open = replay(events.slice(0, agentStop), { busy: true });
  assert.equal(open.running, true); assert.equal(open.turns[scope].initiator, 'agent');
  const page = replay(events, { busy: false });
  const entries = transcriptEntries(page.items, { turns: page.turns });
  const ownEntries = entries.filter(entry => entry.scope === scope);
  assert.deepEqual(ownEntries.map(entry => entry.kind), ['process', 'item']);
  assert.equal(ownEntries.some(entry => entry.kind === 'item' && entry.item.type === 'user'), false);
  assert.equal(turnSummaryText(settledTurnSummaries(entries, page.turns).get(scope), key => key).label, 'flow.turnSuperseded');
  assert.equal(turnSummaryText(settledTurnSummaries(entries, page.turns).get(JSON.stringify(['same-remote-session', turnId])), key => key).label, 'flow.stopped');
});

test('an idle owner hibernates on request, publishes sleep.json and exits; a replacement Host is told it sleeps, and a wake resumes the Agent session once under a new epoch', { timeout: 90000 }, async t => {
  const f = await fixture(t), first = await startHost(f);
  assert.equal(first.ready.state.status, 'ready', first.ready.state.lastError || JSON.stringify(first.ready.state));
  assert.equal(first.ready.sleeping, undefined);
  writeFileSync(join(f.workspace, 'fast-prompt'), '', { mode: 0o600 });
  const done = await first.request({ action: 'call', correlation: 'prompt', opId: 'prompt-1', method: 'prompt', args: { text: 'Remember the word HARBOR-WALNUT. Reply with only OK.', requestId: 'prompt-1' } });
  assert.equal(done.value.stopReason, 'end_turn');
  await first.next(m => m.type === 'state' && m.state.status === 'ready' && !m.state.busy);
  const ownerPid = readJson(join(f.directory, 'broker-owner.json')).pid;
  assert.equal(typeof ownerPid, 'number');
  const before = readJson(f.locatorPath).cursor;
  // The owner judges itself idle, releases its Agent session and answers with its receipt.
  const hibernated = await first.request({ action: 'call', correlation: 'hibernate', opId: 'hibernate-1', method: 'hibernate', args: {} });
  if (!hibernated.value) {
    const diagnosis = await first.next(m => m.type === 'state' && m.persistenceFailure);
    assert.fail(JSON.stringify({ reply: hibernated.error?.code, persisted: diagnosis.persistenceFailure }));
  }
  assert.deepEqual(Object.keys(hibernated.value).sort(), ['headSeq', 'ok', 'pid', 'sessionId']);
  assert.equal(hibernated.value.ok, true); assert.equal(hibernated.value.pid, ownerPid); assert.equal(hibernated.value.sessionId, 'same-remote-session');
  assert.equal(hibernated.value.headSeq, before + 1, 'one lifecycle event');
  // The owner stops serving and exits; the link's reconnect reaches the standalone helper, which answers from sleep.json
  // and says the process is gone.
  const sleeping = await first.next(m => m.type === 'attached' && m.sleeping === true && m.terminal === false);
  assert.equal(sleeping.ownerAlive, false); assert.equal(sleeping.state.status, 'detached'); assert.equal(sleeping.headSeq, hibernated.value.headSeq);
  assert.equal(typeof sleeping.sleptAt, 'number');
  const sleep = readJson(join(f.directory, 'sleep.json'));
  assert.equal(sleep.v, 1); assert.equal(sleep.id, f.id); assert.equal(sleep.pid, ownerPid); assert.equal(sleep.epoch, readJson(f.locatorPath).identity.epoch);
  assert.equal(sleep.headSeq, hibernated.value.headSeq); assert.equal(sleep.sessionId, 'same-remote-session'); assert.equal(sleep.resumeSessionId, 'same-remote-session');
  assert.equal(sleep.agent, 'claude'); assert.equal(sleep.state.status, 'detached');
  assert.equal(sleep.pidStart, readJson(join(f.directory, 'broker-owner.json')).pidStart, 'the sleeping record names when its process started, as the owner record does');
  // The retained request identities travel with the record: a prompt retried after the wake is recognised, not repeated.
  assert.deepEqual(sleep.requests.map(request => [request.requestId, request.kind, request.status]), [['prompt-1', 'prompt', 'completed']]); assert.equal(sleep.forkReservation, null);
  assert.equal(statSync(join(f.directory, 'sleep.json')).mode & 0o777, 0o600);
  assert.throws(() => process.kill(ownerPid, 0), error => error.code === 'ESRCH', 'the owner process is gone');
  assert.deepEqual(readdirSync(f.directory).filter(name => /^\.sleep-/.test(name)), [], 'no temporary record is left behind');
  // Through the helper the record is queryable and nothing else is accepted; the Host's cursor carries the lifecycle event.
  const refused = await first.request({ action: 'call', correlation: 'late', opId: 'late-prompt', method: 'prompt', args: { text: 'too late', requestId: 'late' } });
  assert.equal(refused.error.code, 'owner_hibernated');
  const status = await first.request({ action: 'call', correlation: 'status', opId: 'status-after', method: 'status' });
  assert.equal(status.value.sleeping, true); assert.equal(status.value.terminal, false); assert.equal(status.value.state.status, 'detached');
  assert.equal(readJson(f.locatorPath).cursor, sleep.headSeq);
  const events = readLines(join(f.root, 'host-events.ndjson'));
  assert.deepEqual(events.slice(-1).map(event => [event.seq, event.type, event.status]), [[sleep.headSeq, 'lifecycle', 'detached']]);
  await first.detach();
  assert.equal(readLines(f.tracePath).filter(e => e.type === 'resume').length, 0, 'a sleeping attach is not a resume');
  // The wake: the launcher proves the record and the gone process, sets the directory aside and starts an owner that
  // resumes the Agent session; the Host adopts its new epoch and its events continue the same cursor.
  writeFileSync(join(f.workspace, 'allow-resume'), '', { mode: 0o600 });
  const locator = readJson(f.locatorPath); locator.wake = { epoch: sleep.epoch, headSeq: sleep.headSeq }; locator.exitWaitMs = 3000;
  writeFileSync(f.locatorPath, JSON.stringify(locator), { mode: 0o600 });
  const second = await startHost(f);
  assert.equal(second.ready.sleeping, undefined); assert.equal(second.ready.state.status, 'ready', second.ready.state.lastError || JSON.stringify(second.ready.state));
  const woken = readJson(f.locatorPath).identity.epoch;
  assert.equal(typeof woken, 'string'); assert.notEqual(woken, sleep.epoch);
  assert.equal(readJson(join(f.directory, 'broker-owner.json')).epoch, woken);
  assert.notEqual(readJson(join(f.directory, 'broker-owner.json')).pid, ownerPid);
  assert.deepEqual(readdirSync(join(f.runtime, 'durable-runs')).filter(name => name !== f.id).map(name => name.replace(/-\d+$/, '')), [f.id + '.slept'], 'the sleeping owner is archived beside the new one');
  assert.equal(existsSync(join(f.directory, 'sleep.json')), false, 'the new owner directory is a fresh one');
  const trace = readLines(f.tracePath);
  assert.equal(trace.filter(e => e.type === 'resume').length, 1, 'the Agent session is resumed exactly once');
  assert.equal(trace.filter(e => e.type === 'new').length, 1, 'and never started anew');
  assert.deepEqual(trace.filter(e => e.type === 'set_mode').map(e => e.modeId), ['default', 'default'], 'the mode is set again after the resume');
  const again = await second.request({ action: 'call', correlation: 'prompt-2', opId: 'prompt-2', method: 'prompt', args: { text: 'What word did I ask you to remember?', requestId: 'prompt-2' } });
  assert.equal(again.value.stopReason, 'end_turn');
  await second.next(m => m.type === 'state' && m.state.status === 'ready' && !m.state.busy);
  const all = readLines(join(f.root, 'host-events.ndjson'));
  assert.deepEqual(all.map(event => event.seq), all.map((_, index) => index + 1), 'one canonical sequence across sleep and wake');
  assert.equal(all.filter(event => event.type === 'turn_start').length, 2);
  assert.equal(all.filter(event => event.type === 'lifecycle').length, 1);
});

test('a sleeping record that cannot be written keeps its owner reachable and says so; nothing on the host calls it sleeping', { timeout: 60000 }, async t => {
  const f = await fixture(t), first = await startHost(f);
  writeFileSync(join(f.workspace, 'fast-prompt'), '', { mode: 0o600 });
  const done = await first.request({ action: 'call', correlation: 'prompt', opId: 'prompt-1', method: 'prompt', args: { text: 'Reply with only OK.', requestId: 'prompt-1' } });
  assert.equal(done.value.stopReason, 'end_turn');
  await first.next(m => m.type === 'state' && m.state.status === 'ready' && !m.state.busy);
  const ownerPid = readJson(join(f.directory, 'broker-owner.json')).pid;
  // The record the helper would rely on cannot take its name: a directory is already there. (The broker's own
  // persistence still works, so the hibernate itself is admitted; publishing the record is what fails.)
  mkdirSync(join(f.directory, 'sleep.json'), { mode: 0o700 });
  try {
    const hibernated = await first.request({ action: 'call', correlation: 'hibernate', opId: 'hibernate-1', method: 'hibernate', args: {} });
    assert.equal(hibernated.value?.ok, true, 'the broker released the Agent and answered; publishing the record is the worker\'s next step: ' + JSON.stringify(hibernated));
    await untilFile(f.directory, () => (readFileSync(join(f.directory, 'worker.log'), 'utf8').match(/remote_sleep_failed[^\n]*/) || [])[0], 'the owner reporting the failed record');
    const report = JSON.parse(readFileSync(join(f.directory, 'worker.log'), 'utf8').split('\n').find(line => line.includes('remote_sleep_failed')));
    assert.equal(report.code, 'remote_sleep_failed'); assert.ok(/EISDIR|ENOTEMPTY|EEXIST/.test(report.message), report.message);
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(statSync(join(f.directory, 'sleep.json')).isDirectory(), true, 'no record was published: the name is still the directory the test put there, empty');
    assert.deepEqual(readdirSync(join(f.directory, 'sleep.json')), []);
    assert.deepEqual(readdirSync(f.directory).filter(name => /^\.sleep-/.test(name)), [], 'no temporary record is left behind');
    assert.doesNotThrow(() => process.kill(ownerPid, 0), 'the owner is still there, hibernating: it is not lost behind a record that does not exist');
    // It serves nothing but its refusal and its status, which says it is hibernating, not sleeping.
    const refused = await first.request({ action: 'call', correlation: 'late', opId: 'late-prompt', method: 'prompt', args: { text: 'too late', requestId: 'late' } });
    assert.equal(refused.error.code, 'owner_hibernating');
    const status = await first.request({ action: 'call', correlation: 'status', opId: 'status-after', method: 'status' });
    // A live owner that is hibernating says so (the Host waits for it to go); it is not the helper's sleeping answer.
    assert.equal(status.value.sleeping, true); assert.equal(status.value.terminal, undefined); assert.equal(status.value.state.status, 'detached');
    // What ends it is the person's explicit close, as for any owner: it is admitted although the owner hibernates.
    const closed = await first.request({ action: 'call', correlation: 'close', opId: 'close-1', method: 'close', args: {} });
    assert.deepEqual(closed.value, { closed: true }, 'admitted and durable, with no reservation or outcome caveat');
  } finally { rmSync(join(f.directory, 'sleep.json'), { recursive: true, force: true }); }
});
