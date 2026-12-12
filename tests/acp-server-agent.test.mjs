// An agent whose own executable speaks ACP: it is started directly, nothing
// is installed for it, and the remote bootstrap only follows it out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRemoteAcpLaunchSpec, remoteAcpPreparationPlan, REMOTE_ACP_PACKAGES } from '../lib/acp-transport.js';
import { ACP_AGENT_IDS, ACP_AGENTS } from '../lib/acp-core.js';
import { buildDurableLaunchSpec } from '../lib/durable-launch.js';
import { createHash } from 'node:crypto';

const profile = { host: '10.0.0.1', user: 'me' };
const encode = payload => Buffer.from(JSON.stringify(payload)).toString('base64');
const run = (launch, env, input) => spawnSync(process.execPath, ['-e', launch.bootstrapSource, encode(launch.payload)], { encoding: 'utf8', env, input });

// A stand-in for the agent: one JSON line in, one line out, then a chosen exit.
function fixture(t, { binary = true, exitCode = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'acp-server-agent-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, 'home'), workspace = join(dir, "remote project 'quoted'"), runtime = join(dir, 'runtime');
  mkdirSync(join(home, '.local/bin'), { recursive: true }); mkdirSync(workspace);
  const server = join(dir, 'server.mjs');
  writeFileSync(server, `import { createInterface } from 'node:readline';
const lines = createInterface({ input: process.stdin });
for await (const line of lines) { if (!line.trim()) continue; const message = JSON.parse(line);
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { method: message.method, args: process.argv.slice(2), cwd: process.cwd() } }) + '\\n'); }
process.exitCode = ${exitCode};
`);
  if (binary) writeFileSync(join(home, '.local/bin/traecli'), '#!/bin/sh\nexec ' + JSON.stringify(process.execPath) + ' ' + JSON.stringify(server) + ' "$@"\n', { mode: 0o755 });
  // Neither node nor npm is on PATH: the agent is found by its own location.
  const env = { PATH: '/nonexistent', HOME: home };
  return { home, workspace, runtime, env };
}
const MARKER = '[dsh-acp-runtime] ';
const payload = line => JSON.parse(line.slice(line.indexOf(MARKER) + MARKER.length));
const marker = type => line => line.includes(MARKER) && payload(line).type === type;

test('an agent that speaks ACP itself is started by its own arguments and nothing is installed for it', t => {
  const { home, workspace, runtime, env } = fixture(t);
  const launch = buildRemoteAcpLaunchSpec({ profile, agent: 'traecli', remotePath: workspace, remoteRuntimeDir: runtime });
  assert.deepEqual(launch.payload.server, { command: 'traecli', args: ['acp', 'serve'], searchPaths: ['.local/bin'] });
  assert.deepEqual(launch.payload.packages, {});
  const request = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1 } }) + '\n';
  const run_ = run(launch, env, request);
  assert.equal(run_.status, 0, run_.stderr);
  const ready = run_.stderr.split('\n').filter(marker('ready'))[0];
  assert.ok(ready, run_.stderr);
  const reported = payload(ready);
  assert.equal(reported.cwd, realpathSync(workspace)); assert.equal(reported.agent, 'traecli');
  assert.equal(reported.adapterEntry, null); assert.deepEqual(reported.versions, {});
  const answer = JSON.parse(run_.stdout.trim().split('\n').at(-1));
  assert.deepEqual(answer.result, { method: 'initialize', args: ['acp', 'serve'], cwd: realpathSync(workspace) });
  // The runtime directory is an adapter requirement; this agent never needed one.
  assert.equal(existsSync(runtime), false);
});

test('the bootstrap follows the agent out, with its exit code', t => {
  const { workspace, runtime, env } = fixture(t, { exitCode: 7 });
  const launch = buildRemoteAcpLaunchSpec({ profile, agent: 'traecli', remotePath: workspace, remoteRuntimeDir: runtime });
  assert.equal(run(launch, env, '').status, 7);
});

test('an explicit agent path overrides where the agent is looked up', t => {
  const { home, workspace, runtime, env } = fixture(t);
  const launch = buildRemoteAcpLaunchSpec({ profile, agent: 'traecli', remotePath: workspace, remoteRuntimeDir: runtime, agentPath: join(home, '.local/bin/traecli') });
  const run_ = run(launch, { ...env, HOME: join(home, 'elsewhere') }, '');
  assert.equal(run_.status, 0, run_.stderr);
  assert.ok(run_.stderr.includes('"type":"ready"'));
});

test('an agent that is neither on PATH nor in its own location is reported, not installed', t => {
  const { workspace, runtime, env } = fixture(t, { binary: false });
  const launch = buildRemoteAcpLaunchSpec({ profile, agent: 'traecli', remotePath: workspace, remoteRuntimeDir: runtime });
  for (const action of ['start', 'probe']) {
    const run_ = run({ ...launch, payload: { ...launch.payload, action } }, env, '');
    const error = run_.stderr.split('\n').filter(marker('error'))[0];
    assert.ok(error, run_.stderr);
    const reported = payload(error);
    assert.equal(reported.code, 'remote_agent_missing'); assert.equal(reported.prepareRequired, false);
    assert.match(reported.message, /traecli/);
  }
});

test('preparing and probing this agent need no adapter, no npm and no network', t => {
  const { workspace, runtime, env } = fixture(t);
  const probe = buildRemoteAcpLaunchSpec({ profile, agent: 'traecli', remotePath: workspace, remoteRuntimeDir: runtime, action: 'probe' });
  const probed = JSON.parse(run(probe, env, '').stdout);
  assert.equal(probed.ok, true); assert.equal(probed.agent, 'traecli'); assert.deepEqual(probed.versions, {});
  const prepared = JSON.parse(run({ ...probe, payload: { ...probe.payload, action: 'prepare' } }, env, '').stdout);
  assert.equal(prepared.ok, true);
  assert.equal(existsSync(runtime), true, 'the private runtime directory durable sessions keep their state in');
  const plan = remoteAcpPreparationPlan({ profile, agent: 'traecli', remotePath: workspace, remoteRuntimeDir: runtime });
  assert.deepEqual(plan.packages, []); assert.match(plan.description, /nothing is downloaded or installed/);
});

test('agents started through an adapter package are launched exactly as before', () => {
  assert.deepEqual(ACP_AGENT_IDS, ['claude', 'codex', 'pi', 'traecli', 'hermes']);
  for (const agent of ['claude', 'codex', 'pi']) {
    const launch = buildRemoteAcpLaunchSpec({ profile, agent });
    assert.equal('server' in launch.payload, false);
    assert.deepEqual(launch.payload.packages, REMOTE_ACP_PACKAGES);
    assert.equal(launch.payload.adapterPackage, ACP_AGENTS[agent].adapterPackage);
    const plan = remoteAcpPreparationPlan({ profile, agent });
    assert.ok(plan.packages.length >= 2); assert.match(plan.description, /Install fixed ACP adapters/);
  }
});

test('Hermes is started by its own executable, as TRAE is, and nothing is installed for it', () => {
  const launch = buildRemoteAcpLaunchSpec({ profile, agent: 'hermes' });
  assert.deepEqual(launch.payload.server, { command: 'hermes', args: ['acp'], searchPaths: ['.local/bin'] });
  assert.deepEqual(launch.payload.packages, {}); assert.equal(launch.payload.adapterPackage, undefined);
  const plan = remoteAcpPreparationPlan({ profile, agent: 'hermes' });
  assert.deepEqual(plan.packages, []); assert.match(plan.description, /Hermes speaks ACP itself, so nothing is downloaded or installed/);
  const owner = buildDurableLaunchSpec({ profile, agent: 'hermes', identity: { id: 'durable-identity-0001', token: 'a'.repeat(64), binding: {} }, create: true, workerSource: 'agent source' });
  assert.deepEqual(owner.bootstrap.bootstrapSpec.server, { command: 'hermes', args: ['acp'], searchPaths: ['.local/bin'] });
  assert.deepEqual(owner.bootstrap.bootstrapSpec.packages, {});
  // Its start is declared to take long: the launcher is told, and waits up to 10 minutes for the owner instead of 65 s.
  assert.deepEqual([owner.bootstrap.readyWaitMs, owner.bootstrap.agentStartTimeoutMs], [600000, 600000]);
  const shorter = buildDurableLaunchSpec({ profile, agent: 'hermes', identity: { id: 'durable-identity-0001', token: 'a'.repeat(64), binding: {} }, create: true, workerSource: 'agent source', readyWaitMs: 1500 });
  assert.deepEqual([shorter.bootstrap.readyWaitMs, shorter.bootstrap.agentStartTimeoutMs], [1500, 600000], 'a caller may wait for less');
  for (const agent of ['claude', 'codex', 'pi', 'traecli']) {
    const other = buildDurableLaunchSpec({ profile, agent, identity: { id: 'durable-identity-0001', token: 'a'.repeat(64), binding: {} }, create: true, workerSource: 'agent source' });
    assert.equal('readyWaitMs' in other.bootstrap, false, agent); assert.equal('agentStartTimeoutMs' in other.bootstrap, false, agent);
  }
});

test('a durable owner is told to start this Agent the same way, and to check no adapter for it', () => {
  const identity = { id: 'durable-identity-0001', token: 'a'.repeat(64), binding: {} };
  const own = buildDurableLaunchSpec({ profile, agent: 'traecli', identity, create: true, workerSource: 'agent source' });
  assert.deepEqual(own.bootstrap.bootstrapSpec.server, { command: 'traecli', args: ['acp', 'serve'], searchPaths: ['.local/bin'] });
  assert.deepEqual(own.bootstrap.bootstrapSpec.packages, {});
  assert.match(own.bootstrap.adapterBootstrapSource, /serverCommand/);
  // An adapter Agent still arrives with its package and the pinned versions to be checked.
  const claude = buildDurableLaunchSpec({ profile, agent: 'claude', identity, create: true, workerSource: 'agent source' });
  assert.equal('server' in claude.bootstrap.bootstrapSpec, false);
  assert.equal(claude.bootstrap.bootstrapSpec.adapterPackage, '@agentclientprotocol/claude-agent-acp');
  assert.deepEqual(claude.bootstrap.bootstrapSpec.packages, REMOTE_ACP_PACKAGES);
});

test('the worker is sent whenever the host must write it again: a first start, a recovery and a rebuild alike', () => {
  const identity = { id: 'durable-identity-0001', token: 'a'.repeat(64), binding: {} };
  const spec = options => buildDurableLaunchSpec({ profile, agent: 'claude', identity, workerSource: 'agent source', ...options }).bootstrap;
  const digest = createHash('sha256').update('agent source').digest('hex');
  for (const options of [{ create: true }, { recover: { seq: 2 } }, { recreate: true }]) {
    assert.equal(spec(options).workerSource, 'agent source'); assert.equal(spec(options).workerHash, digest);
  }
  // An attach to an owner that is running needs none of it.
  const attach = spec({});
  assert.equal('workerSource' in attach, false); assert.equal('workerHash' in attach, false);
});
