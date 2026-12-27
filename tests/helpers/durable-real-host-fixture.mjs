import { randomUUID } from 'node:crypto';
import { accessSync, constants, mkdirSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { createAcpRuntime } from '../../lib/acp.js';

const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const MARKER = 'DSH_TEST_DURABLE_ROOT';
// Inject the private runtime at the Host test seam, not in the public
// backend selection payload (which only admits type and permission).
export function scopedDurableRuntimeFactory(fixture, createRuntime = createAcpRuntime) {
  if (!/^\/tmp\/dsh-durable-test-[a-f0-9]{32}\/runtime$/.test(fixture.runtime) || fixture.workspace !== fixture.runtime.slice(0, -8) + '/workspace') throw new Error('Invalid durable test runtime scope');
  return options => {
    const runtime = createRuntime(options);
    for (const method of ['create', 'probeRemote', 'preparationPlan', 'prepareRemote']) {
      const original = runtime[method];
      runtime[method] = (args, ...rest) => {
        if (args?.remotePath !== fixture.workspace && (typeof args?.remotePath !== 'string' || !args.remotePath.startsWith(fixture.workspace + '/') || args.remotePath.split('/').includes('..'))) throw new Error('Outside durable test workspace');
        return original.call(runtime, { ...args, remoteRuntimeDir: fixture.runtime }, ...rest);
      };
    }
    return runtime;
  };
}
const detail = error => ({ code: String(error?.code || ''), message: String(error?.message || error).slice(0, 400) });

// Serialized to Node on the Linux host. Never return command lines, environments or owner records.
export function remoteDurableFixture({ operation, root, marker, nonce, copyDependencies, execution, epoch, seen = [] }, { load = require, proc = '/proc', uid = process.getuid(), signal = process.kill, self = process.pid } = {}) {
  const fs = load('node:fs'), path = load('node:path');
  if (!/^\/tmp\/dsh-durable-test-[a-f0-9]{32}$/.test(root) || marker !== 'DSH_TEST_DURABLE_ROOT' || !/^[a-f0-9]{32}$/.test(nonce)) throw new Error('Invalid fixture scope');
  const workspace = path.join(root, 'workspace'), runtime = path.join(root, 'runtime');
  const stamp = path.join(root, '.fixture');
  const optional = read => { try { return read(); } catch (error) { if (['ENOENT', 'ESRCH'].includes(error.code)) return null; throw error; } };
  const read = file => fs.readFileSync(file, 'utf8');
  const inspect = read => { try { return optional(read); } catch (error) { if (['EACCES', 'EPERM', 'EINVAL'].includes(error.code)) return null; throw error; } };
  const within = name => name === root || name?.startsWith(root + '/') || name === root + ' (deleted)';
  const procPath = (pid, file) => path.join(proc, String(pid), file);
  const stat = pid => {
    const raw = optional(() => read(procPath(pid, 'stat'))); if (!raw) return null;
    const fields = raw.slice(raw.lastIndexOf(') ') + 2).trim().split(/ +/);
    const [state, parent, , sid] = fields; const start = Number(fields[19]);
    if (!/^[A-Za-z]$/.test(state) || ![parent, sid].every(value => /^\d+$/.test(value)) || !Number.isSafeInteger(start) || start <= 0) throw new Error('Invalid process stat');
    return { pid, state, parent: Number(parent), sid: Number(sid), start };
  };
  function scan() {
    if (!stat(self)) throw new Error('Process verification needs a readable Linux /proc');
    const runs = path.join(runtime, 'durable-runs'), receipts = new Set();
    for (const entry of optional(() => fs.readdirSync(runs, { withFileTypes: true })) || []) {
      if (!entry.isDirectory()) continue;
      const raw = optional(() => read(path.join(runs, entry.name, 'broker-owner.json'))); if (!raw) continue;
      const owner = JSON.parse(raw);
      if (!Number.isSafeInteger(owner.pid) || owner.pid <= 1 || !Number.isSafeInteger(owner.pidStart) || owner.pidStart <= 0) throw new Error('Invalid owner process identity');
      receipts.add(owner.pid + ':' + owner.pidStart);
    }
    const ignored = new Set();
    for (let cur = stat(self); cur && !ignored.has(cur.pid); cur = cur.parent > 1 ? stat(cur.parent) : null) ignored.add(cur.pid);
    const processes = fs.readdirSync(proc).filter(entry => /^[1-9]\d*$/.test(entry)).map(Number).filter(pid => pid > 1 && !ignored.has(pid)).map(stat).filter(info => info && !['Z', 'X'].includes(info.state));
    const previous = new Set(seen.map(({ pid, start }) => pid + ':' + start));
    const owned = new Map();
    for (const info of processes) {
      const { pid } = info;
      if (receipts.has(pid + ':' + info.start) || previous.has(pid + ':' + info.start)) owned.set(pid, { ...info, worker: false });
      if (optional(() => fs.statSync(path.join(proc, String(pid))))?.uid !== uid) continue;
      const env = inspect(() => read(procPath(pid, 'environ')));
      const cwd = inspect(() => fs.readlinkSync(procPath(pid, 'cwd')));
      const args = inspect(() => read(procPath(pid, 'cmdline')))?.split('\0') || [];
      const descriptors = [1, 2].map(fd => inspect(() => fs.readlinkSync(procPath(pid, 'fd/' + fd))));
      const worker = args.some(arg => arg.startsWith(runtime + '/durable-workers/') && arg.endsWith('.mjs'));
      if (worker || within(cwd) || env?.split('\0').includes(marker + '=' + root) || descriptors.some(within)) {
        if (stat(pid)?.start === info.start) owned.set(pid, { ...info, worker });
      }
    }
    // A detached adapter can be in another session; follow ancestry and known session leaders too.
    for (let changed = true; changed;) {
      changed = false;
      for (const info of processes) {
        if (owned.has(info.pid)) continue;
        const parent = owned.get(info.parent), leader = owned.get(info.sid);
        if ((parent?.start <= info.start || leader?.start <= info.start) && stat(info.pid)?.start === info.start) { owned.set(info.pid, { ...info, worker: false }); changed = true; }
      }
    }
    return [...owned.values()].map(({ pid, start, worker }) => ({ pid, start, worker }));
  }
  if (operation === 'setup') {
    if (!stat(self) || fs.realpathSync('/tmp') !== '/tmp') throw new Error('Fixture requires Linux /proc and canonical /tmp');
    fs.mkdirSync(root, { mode: 0o700 }); // exclusive: do not adopt a pre-existing pathname
    fs.writeFileSync(stamp, nonce, { flag: 'wx', mode: 0o600 });
    fs.mkdirSync(workspace, { mode: 0o700 });
    fs.mkdirSync(runtime, { mode: 0o700 });
    if (copyDependencies) {
      const installed = path.join(load('node:os').homedir(), '.local/share/dsh-remote-acp/v1/node_modules');
      const result = load('node:child_process').spawnSync('cp', ['-a', '--reflink=auto', '--', installed + '/.', path.join(runtime, 'node_modules')], { encoding: 'utf8' });
      if (result.error || result.status !== 0) throw result.error || new Error('Unable to copy the prepared ACP dependencies: ' + result.stderr);
    }
    return { prepared: true };
  }
  const directory = fs.lstatSync(root), witness = fs.lstatSync(stamp);
  if (!directory.isDirectory() || directory.uid !== uid || (directory.mode & 0o077) || fs.realpathSync(root) !== root || !witness.isFile() || witness.uid !== uid || (witness.mode & 0o077) || read(stamp) !== nonce) throw new Error('Fixture ownership cannot be verified');
  const processes = scan();
  if (operation === 'scan') return { processes };
  if (operation === 'memory') {
    let pssKiB = 0, unavailable = 0;
    for (const { pid, start } of processes) {
      const smaps = inspect(() => read(procPath(pid, 'smaps_rollup')));
      const pss = /^Pss:\s+(\d+) kB/m.exec(smaps || '');
      if (pss && stat(pid)?.start === start) pssKiB += Number(pss[1]);
      else unavailable++;
    }
    return { pssKiB, unavailable, processes: processes.length };
  }
  if (operation === 'remove') {
    if (processes.length) return { removed: false, processes };
    fs.rmSync(root, { recursive: true });
    if (optional(() => fs.lstatSync(root))) throw new Error('Fixture still exists after removal');
    return { removed: true, processes };
  }
  if (operation === 'fault') {
    if (!/^[a-f0-9-]{36}$/.test(execution) || !/^[a-f0-9-]{36}$/.test(epoch)) throw new Error('Invalid intended owner identity');
    const target = path.join(runtime, 'durable-runs', execution);
    const owner = JSON.parse(read(path.join(target, 'broker-owner.json')));
    const match = processes.find(p => p.worker && p.pid === owner.pid && p.start === owner.pidStart);
    if (owner.id !== execution || owner.epoch !== epoch || !match || match.pid <= 1 || ![1, 2].some(fd => inspect(() => fs.readlinkSync(procPath(match.pid, 'fd/' + fd))) === path.join(target, 'worker.log')) || stat(match.pid)?.start !== match.start) throw new Error('Cannot verify the intended owner for the rebuild fault');
    signal(match.pid, 'SIGKILL'); // Intentional fault injection, never a cleanup fallback.
    return { ended: match.pid };
  }
  throw new Error('Unknown fixture operation');
}

export function durableFixtureScript(request) {
  const source = 'console.log(JSON.stringify((' + remoteDurableFixture.toString() + ')(' + JSON.stringify(request) + ')))';
  return 'exec /bin/bash -ic ' + quote('exec 1>&3 3>&-; exec node -e ' + quote(source)) + ' 3>&1 1>&2\n';
}

// These opt-in fixtures run in separate test processes. Mark only Host Node launch commands.
function installSshMarker(localDirectory, root) {
  const oldPath = process.env.PATH || '';
  const realSsh = oldPath.split(delimiter).map(dir => resolve(dir, 'ssh')).find(file => {
    try { accessSync(file, constants.X_OK); return true; } catch { return false; }
  });
  if (!realSsh) throw new Error('Cannot locate ssh for the fixture');
  const bin = join(localDirectory, 'fixture-bin'); mkdirSync(bin);
  const lines = [
    '#!/bin/bash', 'args=("$@")', 'i=$((${#args[@]}-1))',
    'if (( i >= 0 )); then case "${args[i]}" in',
    '  "exec /bin/bash -ic "*|"exec "*" -e "*)',
    '    args[i]=' + quote('export ' + MARKER + '=' + root + '; ') + '"${args[i]}";;',
    'esac; fi', 'exec ' + quote(realSsh) + ' "${args[@]}"',
  ];
  writeFileSync(join(bin, 'ssh'), lines.join('\n') + '\n', { mode: 0o700, flag: 'wx' });
  process.env.PATH = bin + delimiter + oldPath;
  return () => { process.env.PATH = oldPath; };
}

export function durableRealHostFixture({ onHost, localDirectory, copyDependencies = true, markSsh = installSshMarker, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), attempts = 3 }) {
  const root = '/tmp/dsh-durable-test-' + randomUUID().replaceAll('-', '');
  const nonce = randomUUID().replaceAll('-', '');
  const workspace = root + '/workspace', runtime = root + '/runtime';
  const remote = async (operation, args = {}) => JSON.parse(await onHost(durableFixtureScript({ operation, root, marker: MARKER, nonce, copyDependencies, ...args })));
  const report = { root, closes: [], failures: [], processes: [], removed: false };
  const failure = (phase, error) => report.failures.push({ phase, ...detail(error) });
  const active = new Set(), observed = new Map(); let setupBegan = false, restore, cleanupTask;
  const run = async work => {
    if (cleanupTask) throw new Error('Fixture is already closing');
    const task = Promise.resolve().then(work); active.add(task);
    try { return await task; } finally { active.delete(task); }
  };
  const scan = async () => {
    const result = await remote('scan', { seen: [...observed.values()] });
    if (!Array.isArray(result?.processes) || !result.processes.every(p => Number.isSafeInteger(p?.pid) && p.pid > 1 && Number.isSafeInteger(p.start) && p.start > 0 && typeof p.worker === 'boolean')) throw new Error('Invalid process verification response');
    for (const { pid, start } of result.processes) observed.set(pid + ':' + start, { pid, start });
    return result.processes;
  };
  const cleanup = options => cleanupTask ||= Promise.resolve().then(async () => {
    const { close = [], dispose = async () => {} } = options || {};
    const pending = active.size;
    if (pending) failure('in-flight', `Refusing removal: ${pending} fixture operations still in flight`);
    let targets = [];
    try { targets = typeof close === 'function' ? close() : close; } catch (error) { failure('close-targets', error); }
    for (const entry of targets) {
      const from = Date.now();
      try { const result = await entry.close(); if (result?.ok !== true || result.closed !== true) throw new Error('Close did not confirm success'); report.closes.push({ label: entry.label, ms: Date.now() - from }); }
      catch (error) { failure('close:' + entry.label, error); }
    }
    let disposed = false;
    try { await dispose(); disposed = true; } catch (error) { failure('dispose', error); }
    try {
      if (setupBegan && disposed && !pending) {
        for (let attempt = 0; attempt < attempts; attempt++) {
          report.processes = await scan();
          if (!report.processes.length) break;
          if (attempt + 1 < attempts) await wait(1000);
        }
        if (report.processes.length) throw new Error('Attributed processes remain; preserving the fixture');
        if (report.failures.length) return report; // Absence alone does not prove a failed close completed.
        const result = await remote('remove', { seen: [...observed.values()] }); // re-scan in the same operation as deletion
        if (Array.isArray(result?.processes)) report.processes = result.processes;
        if (result?.removed !== true || !Array.isArray(result.processes) || result.processes.length) throw new Error('Host did not confirm safe fixture removal');
        report.removed = true;
      }
    } catch (error) { failure('verify/remove', error); }
    finally { restore?.(); }
    return report;
  });
  return {
    workspace, runtime, root, run, scan, cleanup,
    measureMemory() { return remote('memory', { seen: [...observed.values()] }); },
    async setup() { return run(async () => {
      restore = markSsh(localDirectory, root); setupBegan = true;
      if ((await remote('setup'))?.prepared !== true) throw new Error('Fixture setup was not confirmed');
    }); },
    async fault(execution, epoch) { return run(() => remote('fault', { execution, epoch })); },
  };
}

// Recover partially started conversations from the run-private Host store, not just successful acpStart results.
export function fixtureCloseTargets(host, nativeIds, fixture) {
  if (!host) return [];
  const owned = new Set(nativeIds);
  return host.runtime.list({ side: true }).filter(session => owned.has(session.dshSessionId) && !session.closedAt && session.status !== 'closed' && session.remoteExecution?.taskStatus !== 'closed')
    .map(({ id, dshSessionId }) => ({ label: id, close: () => closeFixtureExecution(host.runtime, id, fixture, dshSessionId) }));
}

// Cleanup never uses the interactive close route, which may wake a not-yet-discovered sleeper.
export async function closeFixtureExecution(runtime, id, fixture, nativeId) {
  const record = runtime.store.get(id);
  if (record?.closedAt || record?.remoteExecution?.taskStatus === 'closed') return { ok: true, closed: true };
  const saved = record?.remoteExecution, binding = saved?.binding;
  if (!fixture || !/^\/tmp\/dsh-durable-test-[a-f0-9]{32}$/.test(fixture.root) ||
      fixture.workspace !== fixture.root + '/workspace' || fixture.runtime !== fixture.root + '/runtime' ||
      !saved?.epoch || !saved.id || binding?.remotePath !== fixture.workspace || binding.remoteRuntimeDir !== fixture.runtime ||
      (nativeId !== undefined && (record.dshSessionId !== nativeId || binding.dshSessionId !== nativeId))) {
    throw new Error('Fixture close refused without its exact durable binding and epoch');
  }
  const live = runtime.get(id);
  if (live && (live.remoteExecution?.id !== saved.id || live.remoteExecution.epoch !== saved.epoch)) {
    throw new Error('Fixture close refused because the attached execution changed');
  }
  return runtime.close(id, { preserveHistory: true });
}
