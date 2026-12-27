// Opt in separately from test:full. Use the installed DSH runtime and an unpacked v3.0.0-rc.207 release:
// DSH_OWNER_LATENCY_COMPARE=1 DSH_OWNER_LATENCY_ROUNDS=2 DSH_OWNER_LATENCY_BASELINE=/absolute/path/to/package \
// DSH_REAL_HOST='{"host":"devbox","user":"me","authMethod":"kerberos"}' DSH_REAL_AGENT=claude \
// DSH_INSTALL_DIR=... DSH_NODE_EXECUTABLE=... node --test tests/owner-latency-comparison-real-host.test.mjs
// Use a candidate with its current worker bundle already built. This test never builds or installs anything.
// DSH_OWNER_LATENCY_KNOWN_ONLY=1 omits the autonomous wait for stage debugging; it cannot pass the rollout gate.
// DSH_OWNER_LATENCY_INLINE_PAIRS=4 runs a same-owner packed vs raw command diagnostic in each candidate arm.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { durableRealHostFixture, scopedDurableRuntimeFactory } from './helpers/durable-real-host-fixture.mjs';
import { createNativeSession } from './helpers/native-session.mjs';
import { mountNativeWorkspaces } from './helpers/native-workspaces.mjs';
import { realHostTest, REAL_HOST_LOCK_WAIT_MS } from './helpers/real-host-lock.mjs';
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';

const BASELINE_VERSION = '3.0.0-rc.207';
// tree digest of tagged lib/, excluding the browser bundle which this benchmark never loads
const BASELINE_LIB_SHA256 = 'd83a9580641d4bfaf27e23c3e1960a1335b33c4bf23b20c84c53cc12b158464c';
const DETACHED_IDLE_MS = 60_000;
const ARM_TIMEOUT_MS = 12 * 60_000;
// Pilot budgets, not production SLOs. Allow modest network/model noise, with a stricter resident path.
const LIMITS = {
  create: { maxMs: 300_000, median: [500, 0.25], tail: [1200, 0.35] },
  'resident-reattach': { maxMs: 15_000, median: [100, 0.10], tail: [250, 0.20] },
  'detached-history-read': { maxMs: 5_000, median: [50, 0.10], tail: [150, 0.20] },
  'known-wake': { maxMs: 60_000, median: [500, 0.25], tail: [1200, 0.35] },
  'submit-to-text': { maxMs: 60_000, median: [1000, 0.25], tail: [2500, 0.35] },
};
const METRICS = [...Object.keys(LIMITS), 'unknown-wake'];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const roundMs = ms => Math.round(ms * 1000) / 1000;
const codeOf = error => typeof error?.code === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(error.code) ? error.code : 'fixture_error';
// Report the type of an untyped exception without storing remote command output or error text.
const errorKind = error => ['TypeError', 'RangeError', 'ReferenceError', 'AssertionError'].includes(error?.name) ? error.name : 'Error';
const WAKE_PHASES = new Set(['received', 'record-ready', 'resume-start', 'permit-wait', 'permit-acquired',
  'wake-offer', 'wake-commit', 'wake-helper-enter', 'wake-worker-spawned', 'wake-helper-ready', 'wake-worker-setup', 'wake-agent-start',
  'ssh-spawn', 'launcher', 'attached', 'resume-returned', 'completed', 'failed']);
function wakeStages(text, ids) {
  const stages = new Map();
  for (const line of text.split('\n')) {
    const prefix = ' [remote-wake] ', at = line.indexOf(prefix);
    if (at < 0) continue;
    let entry;
    try { entry = JSON.parse(line.slice(at + prefix.length)); } catch { continue; }
    const metric = ids.get(entry?.wakeTraceId);
    if (!metric || entry.side !== 'host' || !WAKE_PHASES.has(entry.phase) ||
        !Number.isSafeInteger(entry.elapsedMs) || entry.elapsedMs < 0) continue;
    if (!stages.has(metric)) stages.set(metric, []);
    const remoteMs = entry.remoteMs;
    stages.get(metric).push({ phase: entry.phase, elapsedMs: entry.elapsedMs,
      ...((entry.phase === 'wake-worker-setup' || entry.phase === 'wake-agent-start') && Number.isSafeInteger(remoteMs) && remoteMs >= 0 && remoteMs <= 600000 ? { remoteMs } : {}) });
  }
  return Object.fromEntries(stages);
}

function libraryDigest(root) {
  const files = [];
  function visit(dir) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const name = `${dir}/${entry.name}`;
      if (name === 'lib/client.js' && entry.isFile()) continue;
      if (entry.isDirectory()) visit(name);
      else { assert.ok(entry.isFile(), 'Baseline lib entries must be ordinary files'); files.push(name); }
    }
  }
  assert.ok(lstatSync(join(root, 'lib')).isDirectory(), 'Baseline lib must be a directory, not a symlink');
  visit('lib');
  return sha256(files.sort().map(file => `${file}\0${sha256(readFileSync(join(root, file)))}\n`).join(''));
}

function verifiedBaseline(value, candidate) {
  assert.ok(value && isAbsolute(value), 'Set DSH_OWNER_LATENCY_BASELINE to the absolute release package directory');
  const root = realpathSync(value);
  assert.notEqual(root, candidate, 'Baseline cannot be the candidate checkout');
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.ok(pkg.name === '@wujiaming88/dsh-remote-ssh' && pkg.type === 'module' && pkg.version === BASELINE_VERSION, 'Baseline package must be the locally reviewed release');
  assert.equal(libraryDigest(root), BASELINE_LIB_SHA256, 'Baseline Host/worker sources must exactly match the reviewed release');
  return root;
}

const orderFor = round => round % 2 ? ['baseline', 'candidate'] : ['candidate', 'baseline'];
const quantile = (values, q) => {
  const sorted = [...values].sort((a, b) => a - b), at = (sorted.length - 1) * q;
  return roundMs(sorted[Math.floor(at)] + (sorted[Math.ceil(at)] - sorted[Math.floor(at)]) * (at % 1));
};
function stats(values) {
  return values.length ? { count: values.length, p50Ms: quantile(values, 0.5), p95Ms: quantile(values, 0.95), maxMs: Math.max(...values) } : { count: 0 };
}
const matched = (samples, arm, metric) => new Map(samples.filter(s => s.metric === metric && s.arm === arm && s.status === 'ok').map(s => [s.round, s.ms]));
const diff = (before, after) => stats([...after].flatMap(([round, ms]) => before.has(round) ? [roundMs(ms - before.get(round))] : []));
const allowed = ([floor, fraction], reference) => roundMs(Math.max(floor, reference * fraction));
function sleepCost(samples) {
  const resident = matched(samples, 'baseline', 'resident-reattach');
  const reference = stats([...resident.values()]);
  const median = reference.count ? allowed(LIMITS['resident-reattach'].median, reference.p50Ms) : null;
  const tail = reference.count ? allowed(LIMITS['resident-reattach'].tail, reference.p95Ms) : null;
  return Object.fromEntries(['known-wake', 'unknown-wake'].map(metric => {
    const pairedDelta = diff(resident, matched(samples, 'candidate', metric));
    const verdict = pairedDelta.count !== reference.count || !reference.count ? 'insufficient' :
      pairedDelta.p50Ms <= median && pairedDelta.p95Ms <= tail ? 'within-pilot-budget' : 'over-pilot-budget';
    return [metric, { pairedDelta, allowedPairedMedianRegressionMs: median, allowedPairedP95RegressionMs: tail, verdict }];
  }));
}
function summarize(samples, rounds) {
  return Object.fromEntries(METRICS.map(metric => {
    const baseline = matched(samples, 'baseline', metric), candidate = matched(samples, 'candidate', metric);
    const bs = stats([...baseline.values()]), cs = stats([...candidate.values()]);
    const unknown = metric === 'unknown-wake', limits = LIMITS[unknown ? 'known-wake' : metric];
    const reference = unknown ? matched(samples, 'candidate', 'known-wake') : baseline;
    const rs = unknown ? stats([...reference.values()]) : bs, ds = diff(reference, candidate);
    const median = rs.count ? allowed(limits.median, rs.p50Ms) : null, tail = rs.count ? allowed(limits.tail, rs.p95Ms) : null;
    const within = ds.p50Ms <= median && ds.p95Ms <= tail;
    const verdict = ds.count !== rounds ? 'fail' : unknown ? (within ? 'diagnostic' : 'diagnostic-likely-ux-regression') : within && cs.maxMs <= limits.maxMs ? 'pass' : 'fail';
    return [metric, { baseline: unknown ? 'unsupported / not attempted' : bs, candidate: cs, pairedDelta: ds,
      ...(unknown ? { pairedReference: 'candidate known-wake', reference: rs } : { maxAllowedMs: limits.maxMs }),
      allowedPairedMedianRegressionMs: median, allowedPairedP95RegressionMs: tail, verdict }];
  }));
}

function firstText(requestId, cursor) {
  let turnId, firstAt, stopReason, errorCode;
  return {
    ingest(event, at) {
      if (event.type === 'error') { errorCode ||= codeOf(event); return; }
      if (event.generation !== cursor.generation || !Number.isSafeInteger(event.seq) || event.seq <= cursor.seq) return;
      if (event.type === 'turn_start' && event.requestId === requestId && event.submitted === true && event.turnId) turnId = event.turnId;
      if (!turnId || event.turnId !== turnId) return;
      if (event.type === 'text' && typeof event.text === 'string' && event.text.trim()) firstAt ??= at;
      if (event.type === 'stop') stopReason = event.stopReason;
    },
    result: () => ({ firstAt, stopReason, errorCode }),
  };
}

async function submit(host, args) {
  const cursor = host.runtime.get(args.id).state().cursor, requestId = randomUUID();
  const req = new EventEmitter(), res = new EventEmitter(), tracker = firstText(requestId, cursor);
  Object.assign(res, {
    writeHead() { this.headersSent = true; }, flushHeaders() {},
    write(line) { tracker.ingest(JSON.parse(line), performance.now()); return true; },
    end() { this.writableEnded = this.writableFinished = true; this.emit('close'); },
    destroy() { this.destroyed = true; this.emit('close'); },
  });
  const began = performance.now();
  await host.stream({ ...args, cursor, requestId, text: 'Reply with exactly the word OK. Do not use tools.' }, req, res, true, () => true);
  const { firstAt, stopReason, errorCode } = tracker.result();
  const evidence = { matchingTurnText: firstAt !== undefined, completed: stopReason === 'end_turn', ...(errorCode ? { errorCode } : {}) };
  return { ms: firstAt === undefined ? null : firstAt - began, evidence };
}

function scopedLocator(record, nativeId, fixture, profile, agent) {
  const x = record?.remoteExecution, b = x?.binding;
  assert.ok(record && record.dshSessionId === nativeId && b?.dshSessionId === nativeId &&
    b.remotePath === fixture.workspace && b.remoteRuntimeDir === fixture.runtime && b.agent === agent &&
    b.profileId === profile.id && b.host === profile.host && b.user === profile.user && b.port === profile.port && b.proxyJump === profile.proxyJump &&
    x.protocol === 'dsh-acp-broker/1' && /^[a-f0-9-]{36}$/.test(x.id) && /^[a-f0-9-]{36}$/.test(x.epoch),
  'Refusing to operate on an unverified fixture owner binding');
  return x;
}

async function guardedClose({ host, id, nativeId, fixture, profile, agent, arm }) {
  const get = () => scopedLocator(host.runtime.store.get(id), nativeId, fixture, profile, agent);
  const original = { ...get() };
  // Do not use rc.207's public close or its cold runtime close: either can request wake.
  // The release's normal resident/sleeping facade close sends only the authenticated close RPC.
  let facade = host.runtime.get(id);
  if (!(facade?.alive && facade.transportState === 'connected' && facade.remoteExecution?.epoch === original.epoch)) {
    if (arm === 'baseline' && original.sleeping !== true) {
      assert.ok((await fixture.scan()).some(p => p.worker), 'Baseline detached owner not proved resident; preserving fixture');
    }
    facade = await host.runtime.resume(id, { wake: false });
  }
  const current = get();
  assert.ok(facade?.remoteExecution?.id === original.id && facade.remoteExecution.epoch === original.epoch && current.epoch === original.epoch && current.id === original.id, 'Owner changed during non-waking cleanup admission');
  if (facade.remoteExecution.sleeping === true) {
    assert.ok(current.sleeping === true && (arm !== 'baseline' || original.sleeping === true), 'Sleeping close requires an admitted standby');
  } else {
    assert.ok(facade.alive && facade.transportState === 'connected' && current.sleeping !== true, 'Cleanup needs an attached resident owner');
  }
  await facade.close();
  const terminal = get();
  // Once the receipt is persisted, runtime.close only marks local history, with no resume fallback.
  assert.ok(terminal.id === original.id && terminal.epoch === original.epoch && terminal.taskStatus === 'closed', 'Cleanup needs a persisted terminal state');
  return host.runtime.close(id, { preserveHistory: true });
}

function armsConfig() {
  const target = JSON.parse(process.env.DSH_REAL_HOST || 'null'), agent = (process.env.DSH_REAL_AGENT || '').trim();
  assert.ok(target && typeof target.host === 'string' && target.host && typeof target.user === 'string' && target.user, 'DSH_REAL_HOST must explicitly name a host and user');
  assert.ok(['claude', 'codex', 'pi', 'traecli', 'hermes'].includes(agent), 'DSH_REAL_AGENT must explicitly name one supported Agent');
  const rounds = Number(process.env.DSH_OWNER_LATENCY_ROUNDS || 4);
  assert.ok(Number.isSafeInteger(rounds) && rounds >= 2 && rounds <= 10 && rounds % 2 === 0, 'Use an even number of rounds between 2 and 10 (default 4)');
  const knownOnly = process.env.DSH_OWNER_LATENCY_KNOWN_ONLY === '1';
  const inlinePairs = Number(process.env.DSH_OWNER_LATENCY_INLINE_PAIRS || 0);
  assert.ok(Number.isSafeInteger(inlinePairs) && inlinePairs >= 0 && inlinePairs <= 10 && inlinePairs % 2 === 0, 'Use zero or an even number of inline command pairs up to ten');
  assert.ok(process.env.DSH_INSTALL_DIR && isAbsolute(process.env.DSH_INSTALL_DIR), 'DSH_INSTALL_DIR must name the installed runtime');
  const candidate = fileURLToPath(new URL('..', import.meta.url));
  return { target, agent, rounds, knownOnly, inlinePairs, candidate: realpathSync(candidate), baseline: verifiedBaseline(process.env.DSH_OWNER_LATENCY_BASELINE, realpathSync(candidate)) };
}

async function installedModules(paths) {
  const install = process.env.DSH_INSTALL_DIR;
  const installedRequire = createRequire(join(install, 'package.json'));
  const appParent = pathToFileURL(join(install, 'package.json')).href;
  const repoParent = pathToFileURL(join(paths.candidate, 'package.json')).href;
  registerHooks({ resolve(specifier, context, next) {
    const parentURL = specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? appParent :
      specifier === '@agentclientprotocol/sdk' || specifier.startsWith('@agentclientprotocol/sdk/') ? repoParent : context.parentURL;
    return next(specifier, parentURL === context.parentURL ? context : { ...context, parentURL });
  } });
  const load = (arm, file) => import(pathToFileURL(join(paths[arm], 'lib', file)).href);
  const [cordis, session, nativeData, projection, query, fs, list, ssh, inspection, agents] = await Promise.all([
    import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-session-store'), import('@deepseek-ai/dsh-session-data-persisted'),
    import('@deepseek-ai/dsh-session-projection'), import('@deepseek-ai/dsh-session-query'), import('@deepseek-ai/dsh-fs-local'),
    import(pathToFileURL(join(dirname(installedRequire.resolve('@deepseek-ai/dsh-api-session-controller/package.json')), 'lib/types/list.js')).href),
    load('candidate', 'ssh.js'), load('candidate', 'owner-inspection.js'), load('candidate', 'acp-agents.js'),
  ]);
  const modules = { cordis, session, nativeData, projection, query, fs, list, ssh, inspection, agents };
  if (paths.inlinePairs) modules.launcher = await load('candidate', 'durable-launch.js');
  for (const arm of ['baseline', 'candidate']) {
    const [{ createHost }, { Config }, { createAcpRuntime }] = await Promise.all([load(arm, 'index.js'), load(arm, 'config.js'), load(arm, 'acp.js')]);
    modules[arm] = { createHost, Config, createAcpRuntime };
  }
  return modules;
}

async function startWorld({ directory, fixture, arm, profile, agent, permission, modules: m }) {
  const mirror = join(directory, 'mirror'); mkdirSync(mirror);
  const root = new m.cordis.Context();
  await root.plugin(m.session.SessionStore); await root.plugin(m.nativeData.PersistedSessionDataService);
  await root.plugin(m.projection.SessionProjectionRegistry); await root.plugin(m.query.SessionQueryEngine);
  const list = new m.list.ApiSessionList({ sessionProjections: root.sessionProjections, sessionQuery: root.sessionQuery,
    agents: { get: () => undefined }, attachments: { imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 1, maxMessageImageBytes: 1024, maxImagePixels: 1, maxImageDimension: 1, mediaTypes: ['image/png'] } },
    logger: root.logger }, 5, 100);
  await list.initialize(); await root.plugin(m.fs.LocalFileSystem, { cwd: directory });
  const registry = await mountNativeWorkspaces(root, directory), shell = await registry.create(mirror, 'remote');
  const backend = { type: agent, permission, remoteRuntimeDir: fixture.runtime };
  const config = m[arm].Config({ schemaVersion: 3, profiles: [profile], workspacesV3: [
    { id: 'w1', profileId: profile.id, title: 'owner latency fixture', remotePath: fixture.workspace, mirrorPath: mirror, shellWorkspaceId: shell.id, backend },
  ], ...(arm === 'candidate' ? { ownerSleep: { enabled: true, autoAgents: [agent], detachedIdleMs: DETACHED_IDLE_MS } } : {}) });
  root.provide('profileContext', { dir: directory });
  root.provide('attachments', { admitPromptContent: async parts => parts });
  root.provide('sessionController', { resolveAgent: async id => ({ agent: { session: root.sessions.get(id) } }) });
  const ctx = root.extend({ fiber: Object.assign(Object.create(root.fiber), { entry: { id: 'owner-latency-compare' } }) });
  const native = await createNativeSession(root, `owner-latency-${randomUUID()}`, { workspace: shell, meta: { cwd: mirror } });
  // createHost directly leaves scheduled governor/pre-attach startup (apply) off in both arms.
  let variant = null, commandBytes;
  const launch = arm === 'candidate' ? m.launcher : undefined;
  const makeRuntime = opts => m[arm].createAcpRuntime({ ...opts, ...(launch ? { buildDurableLaunchSpec(args) {
    const spec = launch.buildDurableLaunchSpec(args);
    if (!variant) return spec;
    assert.ok(spec.fallbackArgs && args.nodePath && !spec.bootstrap.wake && !spec.bootstrap.create, 'Inline test may only replace a direct resident command');
    const quoteArg = value => "'" + value.replaceAll("'", "'\\''") + "'";
    const command = variant === 'raw' ? 'exec ' + quoteArg(args.nodePath) + ' -e ' + quoteArg('(' + launch.durableRemoteHelper.toString() + ')()') : spec.remoteCommand;
    commandBytes = Buffer.byteLength(command);
    return { ...spec, args: [...spec.args.slice(0, -1), command], remoteCommand: command };
  } } : {}) });
  const host = await m[arm].createHost(ctx, config, {
    runtimeFactory: scopedDurableRuntimeFactory(fixture, makeRuntime),
    sleepInhibitorFactory: () => ({ update() {}, dispose() {}, get active() { return false; } }),
    kerberosManagerFactory: () => ({ state: () => ({ enabled: true, managed: false, supported: true, phase: 'ready', credential: 'external' }), update: async () => {}, beforeSsh: async () => ({}), dispose() {} }),
  });
  return { host, nativeId: native.id, backend, setInlineVariant(next) { variant = next; commandBytes = undefined; }, getInlineBytes: () => commandBytes };
}

async function runArm({ t, round, arm, position, direction, options, modules, report, save }) {
  const { target, agent } = options;
  const directory = mkdtempSync(join(tmpdir(), 'dsh-owner-latency-' + arm + '-'));
  const ssh = modules.ssh.createSshExecutor();
  const profile = { id: 'latency', name: 'latency fixture', host: target.host, user: target.user, port: target.port || 22,
    authMethod: target.authMethod || 'kerberos', keyPath: target.keyPath || '', proxyJump: target.proxyJump || '' };
  const onHost = async input => {
    const result = await ssh.run(profile, 'sh -s', { input, timeoutMs: 60_000 });
    assert.ok(result.ok, 'Fixture SSH command failed (' + codeOf(result) + ')');
    return result.stdout;
  };
  const fixture = durableRealHostFixture({ onHost, localDirectory: directory });
  profile.remoteRoot = fixture.workspace;
  const run = { round, arm, position, direction, status: 'incomplete' }; report.runs.push(run);
  const traceIds = new Map();
  const permission = ['pi', 'traecli', 'hermes'].includes(agent) ? 'default' : 'plan';
  let host, nativeId, setInlineVariant, getInlineBytes, phase = 'setup';
  function record(sample) {
    report.samples.push(sample); t.diagnostic('owner-latency sample ' + JSON.stringify(sample)); save();
  }
  async function measure(metric, operation, verify, observed = null) {
    phase = metric;
    const sample = { round, arm, position, metric, status: 'failed', ms: null };
    const began = performance.now();
    try {
      const result = await fixture.run(operation);
      sample.elapsedMs = roundMs(performance.now() - began);
      sample.ms = observed ? (result.ms == null ? null : roundMs(result.ms)) : sample.elapsedMs;
      if (observed) sample.evidence = result.evidence;
      sample.evidence = await verify(result);
      if (sample.evidence?.complete !== false) sample.status = 'ok';
      else sample.errorCode = 'incomplete_history';
      return result;
    } catch (error) {
      sample.elapsedMs ??= roundMs(performance.now() - began); sample.errorCode = codeOf(error); throw error;
    } finally { record(sample); }
  }
  try {
    await fixture.setup();
    ({ host, nativeId, setInlineVariant, getInlineBytes } = await fixture.run(() => startWorld({ directory, fixture, arm, profile, agent, permission, modules })));
    await fixture.run(() => host.api.selectSessionBackend({ sessionId: nativeId, backend: { type: agent, permission } }));
    let id;
    const local = () => host.runtime.store.get(id);
    const locator = () => scopedLocator(local(), nativeId, fixture, profile, agent);
    const ready = result => assert.ok(result?.ok === true && result.session?.status === 'ready' && result.session.remoteExecution?.sleeping !== true && host.runtime.get(id)?.alive, 'Foreground call did not return a ready owner');
    const worker = async () => {
      const workers = (await fixture.scan()).filter(p => p.worker);
      assert.equal(workers.length, 1, 'Expected one attributable live worker'); return workers[0];
    };
    await measure('create', () => host.api.acpStart({ dshSessionId: nativeId }), async result => {
      id = result.session?.id; ready(result);
      const identity = locator(); await worker();
      assert.ok(result.session.sessionId, 'Create did not bind a real Agent session');
      return { ready: true, epoch: identity.epoch };
    });
    const args = { id, dshSessionId: nativeId };
    const attach = () => {
      const wakeTraceId = randomUUID(); traceIds.set(wakeTraceId, phase);
      return host.api.acpResume({ ...args, wakeTraceId });
    };
    const originalAgentSession = local().sessionId;
    const sameAgent = () => assert.ok(local().sessionId === originalAgentSession && originalAgentSession, 'The Agent session identity changed');
    await measure('submit-to-text', () => submit(host, args), async result => {
      assert.ok(result.evidence.matchingTurnText && result.evidence.completed && !result.evidence.errorCode, 'Expected nonblank assistant text from the submitted turn and a normal stop');
      return result.evidence;
    }, true);

    phase = 'prepare-resident-reattach';
    const epoch = locator().epoch, before = await worker();
    await fixture.run(() => host.runtime.detach(id, 'latency-resident-reattach'));
    assert.ok(host.runtime.get(id) === null && locator().sleeping !== true, 'Resident reattach requires a cold Host facade and a nonsleeping locator');
    const detached = await worker();
    assert.ok(detached.pid === before.pid && detached.start === before.start, 'The same worker must survive detach');
    // Measure the actual history endpoint, separately from UI paint and Agent readiness.
    await measure('detached-history-read', () => host.api.acpEvents({ ...args, tail: true, limit: 2000, turnWindow: { minTurns: 3 } }), result => {
      assert.ok(result.ok === true && Array.isArray(result.events), 'Return a valid history page');
      assert.equal(host.runtime.get(id), null, 'History must not create a facade or join the wake path');
      assert.equal(locator().epoch, epoch, 'History must not advance the owner generation');
      const userMessage = result.events.some(e => e.type === 'user_message');
      const assistantText = result.events.some(e => e.type === 'text' && typeof e.text === 'string' && e.text.trim());
      // Incomplete content is not a valid fast sample, but does not invalidate independent wake timing.
      return { complete: userMessage && assistantText, userMessage, assistantText, eventCount: result.events.length, facadeAbsentAfterRead: true };
    });
    await measure('resident-reattach', attach, async result => {
      ready(result); sameAgent();
      const after = await worker();
      assert.ok(locator().epoch === epoch && after.pid === before.pid && after.start === before.start, 'Reattach started a replacement instead of joining the resident worker');
      return { hostFacadeAbsentBefore: true, sameWorker: true, epoch };
    });

    // Same artifact, same worker, same SSH options; only the bytes of the fixed helper vary.
    if (arm === 'candidate' && options.inlinePairs) {
      run.inlinePairs = [];
      for (let pair = 0; pair < options.inlinePairs; pair++) {
        const result = { pair, order: (round + pair) % 2 ? ['packed', 'raw'] : ['raw', 'packed'] };
        for (const variant of result.order) {
         phase = 'resident-inline-' + variant;
          phase = 'resident-inline-' + pair + '-' + variant;
          await fixture.run(() => host.runtime.detach(id, 'latency-inline-same-owner'));
          assert.equal(host.runtime.get(id), null);
          setInlineVariant(variant);
          try {
            const start = performance.now();
            const resumed = await fixture.run(attach);
            result[variant] = { ms: roundMs(performance.now() - start), commandBytes: getInlineBytes() };
            assert.ok(result[variant].commandBytes > 0); ready(resumed); sameAgent();
            const owner = await worker();
            assert.ok(locator().epoch === epoch && owner.pid === before.pid && owner.start === before.start);
          } finally { setInlineVariant(null); }
        }
        run.inlinePairs.push(result);
      }
    }
    phase = 'known-wake-hibernate';
    const facade = host.runtime.get(id);
    assert.equal(typeof facade?.hibernate, 'function', 'Known wake needs a hibernation-capable connected facade');
    const slept = await fixture.run(() => facade.hibernate());
    // Host's hibernated callback schedules detach without returning its promise.
    assert.ok(slept.ok && slept.sleeping === true, 'Sleep result did not certify exit (' + codeOf(slept.recordingError) + ')');
    phase = 'known-wake-detach';
    await fixture.run(() => host.runtime.detach(id, 'latency-confirm-facade-released'));
    phase = 'known-wake-receipt';
    const known = locator();
    assert.ok(known.sleeping === true && known.sleepingEpoch === epoch && known.sleepHeadSeq === slept.headSeq, 'Known wake requires a persisted same-epoch sleep receipt and contiguous head');
    assert.equal(host.runtime.get(id), null, 'Known wake starts without a facade');
    phase = 'known-wake-exit-proof';
    assert.equal((await fixture.scan()).filter(p => p.worker).length, 0, 'The previous worker must be gone before a known wake');
    async function woke(result, asleep, reason) {
      ready(result); sameAgent(); await worker();
      const after = locator();
      assert.ok(after.id === asleep.id && after.epoch !== asleep.epoch && after.sleeping !== true, 'Wake must advance the epoch of the same execution');
      return { sleepProvedBy: reason, epochBefore: asleep.epoch, epochAfter: after.epoch, sameAgentSession: true };
    }
    await measure('known-wake', attach, result => woke(result, known, 'local-confirmed-sleep'));

    if (arm === 'candidate' && !options.knownOnly) {
      phase = 'prepare-unknown-wake';
      await fixture.run(() => host.runtime.detach(id, 'latency-autonomous-sleep'));
      const unknown = locator();
      assert.ok(unknown.sleeping !== true && host.runtime.get(id) === null, 'Unknown-sleep case must begin detached and not locally known');
      // No hibernate RPC, no observer while the idle clock runs, and no store mutation to manufacture the case.
      const until = performance.now() + DETACHED_IDLE_MS + 60_000;
      let remaining;
      do {
        await delay(2000); remaining = await fixture.scan();
      } while (remaining.length && performance.now() < until);
      assert.equal(remaining.length, 0, 'Autonomous owner and attributed descendants must exit before unknown wake');
      const observed = await fixture.run(() => modules.inspection.inspectRemoteOwner({ locator: unknown, profile, timeoutMs: 15000 }));
      assert.ok(observed.kind === 'sleeping' && observed.id === unknown.id && observed.epoch === unknown.epoch && observed.generation === unknown.binding.generation, 'A read-only probe must authenticate the remote sleep receipt before timing');
      assert.ok(locator().sleeping !== true && locator().epoch === unknown.epoch && host.runtime.get(id) === null, 'Host must not have discovered sleep before the measured foreground resume');
      await measure('unknown-wake', attach, result => woke(result, unknown, 'authenticated-remote-only-sleep'));
    }
    run.status = 'ok';
  } catch (error) {
    run.status = 'failed'; run.failure = { phase, code: codeOf(error), kind: errorKind(error) };
    // Many Host errors carry raw transport output. Only our assertion descriptions go in evidence.
    if (error?.code === 'ERR_ASSERTION' && error.stack?.split('\n').find(line => line.startsWith('    at '))?.includes(fileURLToPath(import.meta.url))) {
      run.failure.check = String(error.message).split('\n')[0];
    }
  } finally {
    const cleanup = await fixture.cleanup({
      close: () => (host && nativeId ? host.runtime.list({ dshSessionId: nativeId }).filter(r => r.dshSessionId === nativeId && !r.closedAt && r.status !== 'closed' && r.remoteExecution?.taskStatus !== 'closed') : [])
        .map(({ id }) => ({ label: id, close: () => guardedClose({ host, id, nativeId, fixture, profile, agent, arm }) })),
      dispose: () => host?.dispose(),
    });
    ssh.shutdown();
    // Disposal drains the Host's best-effort trace writer. Parsing it is outside the timed path.
    try { run.wakeStages = wakeStages(readFileSync(join(directory, 'data', 'remote-acp', 'v3', 'wake.log'), 'utf8'), traceIds); } catch {}
    run.cleanup = { removed: cleanup.removed, confirmedCloses: cleanup.closes.length, pendingProcessCount: cleanup.processes.length,
      failures: cleanup.failures.map(f => ({ phase: f.phase, code: f.code })),
      ...(cleanup.removed ? {} : { retainedRemoteFixture: fixture.root, retainedLocalFixture: directory }) };
    if (cleanup.removed) rmSync(directory, { recursive: true });
    if (run.status === 'ok' && arm === 'candidate' && options.inlinePairs) {
      const direct = run.inlinePairs.length === options.inlinePairs && run.inlinePairs.every(pair => pair.order.every(variant => {
        const phases = run.wakeStages?.['resident-inline-' + pair.pair + '-' + variant]?.map(stage => stage.phase) ?? [];
        return phases.filter(p => p === 'ssh-spawn').length === 1 && phases.includes('attached') && !phases.includes('launcher');
      }));
      if (!direct) { run.status = 'failed'; run.failure = { phase: 'resident-inline-proof', code: 'direct_ssh_unconfirmed' }; }
    }
    if (run.status === 'ok' && arm === 'candidate' && !options.knownOnly) {
      const phases = run.wakeStages?.['unknown-wake']?.map(stage => stage.phase) ?? [];
      if (phases.filter(p => p === 'ssh-spawn').length !== 1 || phases.filter(p => p === 'wake-offer').length !== 1 ||
          phases.filter(p => p === 'wake-commit').length !== 1 || phases.indexOf('wake-commit') > phases.indexOf('attached')) {
        run.status = 'failed'; run.failure = { phase: 'unknown-wake-connection-proof', code: 'single_ssh_unconfirmed' };
      }
    }
    t.diagnostic('owner-latency run ' + JSON.stringify(run)); save();
  }
}

// These local checks never import the installed DSH or cross the opt-in boundary.
test('latency diagnostics never emit untyped or untrusted codes', () => {
  assert.equal(codeOf(new TypeError('private')), 'fixture_error');
  assert.equal(codeOf({ code: 'allowed_error' }), 'allowed_error');
  assert.equal(codeOf({ code: 'private message' }), 'fixture_error');
  assert.equal(errorKind(new TypeError('private')), 'TypeError');
  assert.equal(errorKind({ name: 'private message' }), 'Error');
  const line = fields => 'timestamp [remote-wake] ' + JSON.stringify({ wakeTraceId: 'kept', side: 'host', elapsedMs: 15, phase: 'ssh-spawn', ...fields });
  const trace = [line({ private: 'drop' }), line({ phase: 'attached', elapsedMs: 20 }), line({ wakeTraceId: 'unrelated' }),
    line({ phase: 'private' }), line({ elapsedMs: -1 }), 'timestamp [remote-wake] invalid json', 'unrelated'].join('\n');
  assert.deepEqual(wakeStages(trace, new Map([['kept', 'known-wake']])), { 'known-wake': [
    { phase: 'ssh-spawn', elapsedMs: 15 }, { phase: 'attached', elapsedMs: 20 },
  ] });
});

test('owner latency gate uses matched rounds and keeps unknown wake candidate-only', () => {
  const samples = (baseline, candidate) => [
    ...baseline.map((ms, i) => ({ arm: 'baseline', round: i + 1, metric: 'create', status: 'ok', ms })),
    ...candidate.map((ms, i) => ({ arm: 'candidate', round: i + 1, metric: 'create', status: 'ok', ms })),
  ];
  assert.deepEqual([orderFor(1), orderFor(2)], [['baseline', 'candidate'], ['candidate', 'baseline']]);
  assert.equal(summarize(samples([100, 1000], [150, 1300]), 2).create.verdict, 'pass');
  assert.equal(summarize(samples([100, 100], [150, 1300]), 2).create.verdict, 'fail');
  assert.equal(summarize(samples([100, 100], [150]), 2).create.verdict, 'fail');
  const tail = summarize(samples([100, 100, 100, 100], [100, 100, 100, 600]).map(s => ({ ...s, metric: 'resident-reattach' })), 4)['resident-reattach'];
  assert.ok(tail.pairedDelta.p50Ms <= tail.allowedPairedMedianRegressionMs && tail.pairedDelta.p95Ms > tail.allowedPairedP95RegressionMs);
  assert.equal(tail.verdict, 'fail');
  const candidate = (metric, ms) => ({ arm: 'candidate', round: 1, metric, status: 'ok', ms });
  assert.equal(summarize([candidate('known-wake', 100), candidate('unknown-wake', 150)], 1)['unknown-wake'].verdict, 'diagnostic');
  assert.equal(summarize([candidate('known-wake', 100), candidate('unknown-wake', 1400)], 1)['unknown-wake'].verdict, 'diagnostic-likely-ux-regression');
  const cost = sleepCost([{ ...candidate('resident-reattach', 100), arm: 'baseline' }, candidate('known-wake', 1100),
    { ...candidate('unknown-wake', 1400), round: 2 }]);
  assert.deepEqual(cost['known-wake'], { pairedDelta: { count: 1, p50Ms: 1000, p95Ms: 1000, maxMs: 1000 },
    allowedPairedMedianRegressionMs: 100, allowedPairedP95RegressionMs: 250, verdict: 'over-pilot-budget' });
  assert.equal(cost['unknown-wake'].verdict, 'insufficient');
  assert.equal(sleepCost([{ ...candidate('resident-reattach', 100), arm: 'baseline' }, candidate('known-wake', 150)])['known-wake'].verdict, 'within-pilot-budget');
});

test('owner latency text rejects replay, control frames, and the wrong turn', () => {
  const tracker = firstText('wanted', { generation: 'g', seq: 10 });
  const read = (event, at = 1) => tracker.ingest({ generation: 'g', seq: 11, ...event }, at);
  read({ type: 'turn_start', requestId: 'wanted', turnId: 'stale', seq: 8, submitted: true });
  read({ type: 'text', turnId: 'stale', text: 'Old text' });
  read({ type: 'turn_start', requestId: 'wanted', turnId: 'right', submitted: true });
  read({ type: 'heartbeat' }); read({ type: 'thought', turnId: 'right', text: 'Not visible answer' });
  read({ type: 'text', turnId: 'wrong', text: 'Not our answer' }); read({ type: 'text', turnId: 'right', text: ' ' });
  assert.equal(tracker.result().firstAt, undefined);
  read({ type: 'text', turnId: 'right', text: 'OK' }, 4); read({ type: 'text', turnId: 'right', text: 'OK' }, 7);
  read({ type: 'stop', turnId: 'right', stopReason: 'end_turn' });
  assert.deepEqual(tracker.result(), { firstAt: 4, stopReason: 'end_turn', errorCode: undefined });
});

test('owner latency cleanup never calls public close or permits a wake fallback', async () => {
  const fixture = { workspace: '/tmp/scoped/workspace', runtime: '/tmp/scoped/runtime', scan: async () => [] };
  const profile = { id: 'latency', host: 'example.invalid', user: 'user', port: 22, proxyJump: '' };
  const nativeId = 'native', agent = 'claude', id = 'local', log = [];
  const remote = { protocol: 'dsh-acp-broker/1', id: randomUUID(), epoch: randomUUID(), binding: {
    dshSessionId: nativeId, agent, remotePath: fixture.workspace, remoteRuntimeDir: fixture.runtime, profileId: profile.id, ...profile,
  } };
  const record = { dshSessionId: nativeId, remoteExecution: remote };
  let held = null, confirmTerminal = true;
  const host = { api: { acpClose: () => assert.fail('the public close can wake a cold owner') }, runtime: {
    store: { get: () => record }, get: () => held,
    resume: async (target, opts) => {
      assert.equal(target, id); assert.deepEqual(opts, { wake: false }); log.push('resume-no-wake');
      remote.sleeping = true;
      return { alive: false, remoteExecution: remote, close: async () => { log.push('standby-close'); if (confirmTerminal) remote.taskStatus = 'closed'; } };
    },
    close: async () => { assert.equal(remote.taskStatus, 'closed'); log.push('finalize-terminal'); return { ok: true, closed: true }; },
  } };
  const close = arm => guardedClose({ host, id, nativeId, fixture, profile, agent, arm });
  await assert.rejects(close('baseline'), /not proved resident/); assert.deepEqual(log, []);
  record.dshSessionId = 'somebody-else';
  await assert.rejects(close('candidate'), /unverified fixture owner binding/); assert.deepEqual(log, []);
  record.dshSessionId = nativeId; confirmTerminal = false;
  await assert.rejects(close('candidate'), /persisted terminal state/);
  assert.deepEqual(log.splice(0), ['resume-no-wake', 'standby-close']);
  confirmTerminal = true; await close('baseline');
  assert.deepEqual(log.splice(0), ['resume-no-wake', 'standby-close', 'finalize-terminal']);
  remote.sleeping = false; remote.taskStatus = 'ready';
  held = { alive: true, transportState: 'connected', remoteExecution: remote, close: async () => { log.push('resident-close'); remote.taskStatus = 'closed'; } };
  await close('baseline'); assert.deepEqual(log, ['resident-close', 'finalize-terminal']);
});

if (process.env.DSH_OWNER_LATENCY_COMPARE === '1') {
  stopUnlessElectron('owner-latency-comparison-real-host.test.mjs');
  const options = armsConfig();
  const timeout = options.rounds * 2 * ARM_TIMEOUT_MS;
  if (!process.versions.electron) {
    test('owner latency comparison on the installed DSH runtime', () => {
      assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE must name the installed DSH Electron');
      const child = spawnSync(process.env.DSH_NODE_EXECUTABLE, ['--test', fileURLToPath(import.meta.url)], {
        env: markRenderChild({ ...process.env }), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: timeout + REAL_HOST_LOCK_WAIT_MS + 60_000,
      });
      process.stdout.write(child.stdout || ''); process.stderr.write(child.stderr || '');
      assert.ifError(child.error); assert.equal(child.status, 0, 'Installed-runtime latency comparison did not pass');
    });
  } else {
    // Lock every Agent lane to limit interference from other test files sharing the host.
    realHostTest(test)('owner latency comparison: one host and Agent, alternating reviewed release and repository', { timeout }, async t => {
      const candidateBundle = readFileSync(join(options.candidate, 'lib/durable-worker-bundle.js'), 'utf8');
      assert.ok(candidateBundle.includes('detachedIdleMs') && candidateBundle.includes('createOwnerIdleWindow'), 'A prebuilt candidate worker with detached idle support is required; this test does not build it');
      const modules = await installedModules(options);
      const evidence = join(mkdtempSync(join(tmpdir(), 'dsh-owner-latency-evidence-')), 'comparison.json');
      const report = { baselineVersion: BASELINE_VERSION, baselineLibrarySha256: BASELINE_LIB_SHA256,
        candidateWorkerBundleSha256: sha256(candidateBundle),
        scope: 'pilot only: small matched sample on one host and Agent (p95 descriptive/gating, insufficient for production)',
        knownOnly: options.knownOnly,
        agent: options.agent, rounds: options.rounds, detachedIdleMs: DETACHED_IDLE_MS, startedAt: new Date().toISOString(), runs: [], samples: [] };
      const save = () => writeFileSync(evidence, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
      t.diagnostic('owner-latency evidence: ' + evidence); save();
      for (let round = 1; round <= options.rounds; round++) {
        const order = orderFor(round);
        for (const [index, arm] of order.entries()) {
          await runArm({ t, round, arm, position: index + 1, direction: order.join('-then-'), options, modules, report, save });
          // A failed isolation cleanup invalidates later comparisons and needs manual review, not another launch.
          if (!report.runs.at(-1).cleanup?.removed) break;
        }
        if (!report.runs.at(-1).cleanup?.removed) break;
      }
      report.summary = summarize(report.samples, options.rounds);
      report.addedWakeWaitVsReleasedResidentMs = sleepCost(report.samples);
      report.reclaimPolicyPilot = Object.values(report.addedWakeWaitVsReleasedResidentMs).every(s =>
        s.pairedDelta.count === options.rounds && s.verdict === 'within-pilot-budget') ? 'within-pilot-budget-not-rollout-approval' : 'do-not-enable';
      const gatesPassed = report.runs.length === options.rounds * 2 && report.runs.every(r => r.status === 'ok' && r.cleanup?.removed) &&
        Object.entries(report.summary).every(([metric, sample]) => options.knownOnly && metric === 'unknown-wake' || sample.verdict !== 'fail');
      report.verdict = !gatesPassed ? 'pilot-fail' : options.knownOnly ? 'known-path-diagnostic-only' :
        report.summary['unknown-wake'].verdict === 'diagnostic-likely-ux-regression' ? 'pilot-pass-with-ux-warning' : 'pilot-pass';
      save(); t.diagnostic('owner-latency verdict ' + JSON.stringify({ verdict: report.verdict, reclaimPolicyPilot: report.reclaimPolicyPilot, summary: report.summary }));
      assert.ok(gatesPassed, 'Missing/unproven samples, cleanup failure, or latency gate exceeded; see evidence');
    });
  }
}
