// SSH port forwards for the person: a way from this machine to a service the
// remote host can reach, or from the remote host to one this machine can.
//
// Each forward is one `ssh` process that carries nothing else. What the reader
// is told about it is what happened to that process — running while it lives,
// and its exit and ssh's own words after — never a guess. A forward listens on
// the loopback of the side that opens the port and nowhere else. A reverse one
// has the remote host open a port, which others on a shared machine may reach,
// so it is never started or changed without an explicit confirmation.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { error, forwardSshArgs } from './ssh.js';

export const FORWARD_LIMITS = Object.freeze({ count: 32, errorBytes: 4096, settleMs: 800, stopMs: 3000 });
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HOST = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;
const port = value => Number.isSafeInteger(value) && value >= 1 && value <= 65535;

export function validateForward(input) {
  if (!input || typeof input !== 'object') throw error('invalid_forward', 'A port forward is required');
  if (input.id !== undefined && typeof input.id !== 'string') throw error('invalid_forward', 'Unknown port forward');
  if (typeof input.profileId !== 'string' || !input.profileId) throw error('invalid_forward', 'A port forward belongs to a connection');
  if (input.direction !== 'local' && input.direction !== 'reverse') throw error('invalid_forward', 'A port forward is local or reverse');
  if (!port(input.listenPort) || !port(input.targetPort)) throw error('invalid_forward', 'Ports must be between 1 and 65535');
  const targetHost = input.targetHost ?? '127.0.0.1';
  // A bare name or address: nothing here could be taken for an ssh option.
  if (typeof targetHost !== 'string' || !HOST.test(targetHost)) throw error('invalid_forward', 'The target must be a host name or address');
  if (input.direction === 'reverse' && input.confirm !== true) throw error('confirmation_required', 'A reverse forward has the remote host open a port; confirm it');
  return { id: input.id || randomUUID(), profileId: input.profileId, direction: input.direction, listenPort: input.listenPort, targetHost, targetPort: input.targetPort };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function createForwards({ stateFile, profileOf, spawnFn = spawn, executable = 'ssh', limits = FORWARD_LIMITS }) {
  const definitions = new Map(), processes = new Map();
  let warning = '';
  async function load() {
    let text; try { text = await readFile(stateFile, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
    try {
      const saved = JSON.parse(text);
      if (saved?.version !== 1 || !Array.isArray(saved.forwards)) throw new Error('not a version 1 list');
      for (const raw of saved.forwards) { const forward = validateForward({ ...raw, confirm: true }); definitions.set(forward.id, forward); }
    } catch { warning = 'The saved port forwards could not be read; none was loaded'; definitions.clear(); }
  }
  async function save() {
    await mkdir(dirname(stateFile), { recursive: true });
    const temporary = stateFile + '.' + randomUUID();
    await writeFile(temporary, JSON.stringify({ version: 1, forwards: [...definitions.values()] }, null, 2) + '\n', { mode: 0o600 });
    await rename(temporary, stateFile);
  }
  function describe(id) {
    const forward = definitions.get(id), process = processes.get(id);
    return { ...forward, state: !process ? 'stopped' : process.state, ...(process?.exitCode !== undefined ? { exitCode: process.exitCode } : {}), ...(process?.signal ? { signal: process.signal } : {}), ...(process?.error ? { error: process.error } : {}) };
  }
  const runningCount = () => [...processes.values()].filter(process => process.state === 'running').length;
  async function settled(id) {
    // ssh fails fast — a port taken, a host not reached — and that is worth waiting a moment for.
    const process = processes.get(id);
    if (!process || process.state !== 'running') return describe(id);
    await Promise.race([process.done, sleep(limits.settleMs)]);
    return describe(id);
  }
  async function start({ id }) {
    const forward = definitions.get(id);
    if (!forward) throw error('forward_not_found', 'Unknown port forward');
    if (processes.get(id)?.state === 'running') return describe(id);
    if (runningCount() >= limits.count) throw error('forward_limit', 'At most ' + limits.count + ' port forwards run at once');
    const profile = profileOf(forward.profileId);
    const record = { state: 'running', startedAt: Date.now(), stderr: '', exitCode: undefined, signal: '', error: '' };
    // Resolves true when the process has ended, for whoever is waiting on that.
    record.done = new Promise(resolve => { record.resolve = () => resolve(true); });
    try { record.child = spawnFn(executable, forwardSshArgs(profile, forward), { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }); }
    catch (e) { throw error('ssh_spawn_failed', e.message); }
    processes.set(id, record);
    record.child.stderr?.on('data', chunk => { record.stderr = (record.stderr + String(chunk)).slice(-limits.errorBytes); });
    record.child.once('error', e => { record.error = e.message; record.state = 'exited'; record.resolve(); });
    record.child.once('exit', (code, signal) => {
      record.state = 'exited'; record.exitCode = code; record.signal = signal || '';
      if (code !== 0) record.error = record.stderr.trim() || (signal ? 'ssh ended with signal ' + signal : 'ssh exited ' + code);
      record.resolve();
    });
    return settled(id);
  }
  async function stop({ id }) {
    const record = processes.get(id);
    if (!record || record.state !== 'running') return describe(id);
    const exited = record.done;
    try { record.child.kill('SIGTERM'); } catch { /* already gone */ }
    const finished = await Promise.race([exited, sleep(limits.stopMs).then(() => false)]);
    if (!finished) { try { record.child.kill('SIGKILL'); } catch { /* already gone */ } await exited; }
    return describe(id);
  }
  async function set(input) {
    const forward = validateForward(input);
    if (processes.get(forward.id)?.state === 'running') throw error('forward_running', 'Stop the port forward before changing it');
    definitions.set(forward.id, forward); await save();
    return describe(forward.id);
  }
  async function remove({ id }) {
    if (processes.get(id)?.state === 'running') throw error('forward_running', 'Stop the port forward before removing it');
    const existed = definitions.delete(id);
    if (existed) await save();
    return { ok: true, removed: existed };
  }
  async function shutdown() { for (const id of [...processes.keys()]) await stop({ id }); }
  // Every answer carries `ok`, as the client's `api()` requires of all of them.
  const answer = async work => ({ ok: true, ...await work });
  return { load, list: () => ({ ok: true, forwards: [...definitions.keys()].map(describe), warning }), start: args => answer(start(args)), stop: args => answer(stop(args)), set: input => answer(set(input)), remove, shutdown };
}
