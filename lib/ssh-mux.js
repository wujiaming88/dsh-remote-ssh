/** One standing connection per host for the Host's short commands (OpenSSH ControlMaster), made and given up by the Host alone.
 * Only the making of a master authenticates — and so asks Kerberos; a command carried by it does not. Nothing that
 * must not share a connection ever asks here: the durable link, the terminal, the forwards and every transfer. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { connectionKey, sshOptions } from './ssh.js';

export const MUX_DEFAULTS = Object.freeze({ idleMs: 120000, maxSessionsPerMaster: 8, connectWaitMs: 20000, createBackoffMs: [2000, 60000] });
// ssh appends 17 bytes to the path while it listens, and a Unix socket path may not exceed 104 bytes.
const MAX_PATH_BYTES = 80;
const cancelled = () => Object.assign(new Error('SSH operation cancelled'), { code: 'ssh_cancelled' });
const isSocket = (path, clean) => { try { const stat = lstatSync(path); if (stat.isSocket()) return true; } catch { return false; } if (clean) { try { unlinkSync(path); } catch {} } return false; };
const shortDirectory = () => { try { return process.platform === 'win32' ? null : join(realpathSync('/tmp'), 'dsh-ssh-ctl-' + (process.getuid?.() ?? 'user')); } catch { return null; } };
// True once the process has ended, with its exit code, or 'timeout' / 'error'.
function exitOf(child, waitMs) {
  return new Promise(resolve => {
    let done = false; const finish = value => { if (done) return; done = true; clearTimeout(timer); resolve(value); };
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} finish('timeout'); }, waitMs); timer.unref?.();
    child.once('error', () => finish('error')); child.once('exit', finish); child.once('close', finish);
  });
}
function race(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const stop = () => reject(cancelled());
    signal.addEventListener('abort', stop, { once: true });
    promise.then(value => { signal.removeEventListener('abort', stop); resolve(value); }, error => { signal.removeEventListener('abort', stop); reject(error); });
  });
}
/** The socket of one key under `baseDir`, or null when the path would be too long for a Unix socket. */
export function controlPathFor(key, baseDir) {
  const path = join(baseDir, createHash('sha256').update(String(key)).digest('hex').slice(0, 32));
  return Buffer.byteLength(path) > MAX_PATH_BYTES ? null : path;
}

/**
 * `acquire(profile, signal)` resolves to the control path a command should be given — `{ controlPath, reused: true }`
 * when a master stands, `{ controlPath, reused: false, created: true }` when this caller's wait made one — or to null,
 * meaning a connection of the command's own: reuse is off, the host's master is being made again after a failure, or
 * it already carries `maxSessionsPerMaster` commands. While a master is being made, everybody else who asks waits for
 * that one; only its maker asks Kerberos first.
 */
export function createSshMux({ spawnFn = spawn, executable = 'ssh', beforeSsh, socketDir, limits: given, scheduler, logger, now = Date.now } = {}) {
  const limits = { ...MUX_DEFAULTS, ...given };
  const records = new Map(); // hostKey → { key, profile, path, live, creating, sessions, maxSessions, failures, backoffUntil }
  let enabled = true, disposed = false, directory;
  const count = name => scheduler?.count(name);
  const keyOf = key => typeof key === 'string' ? key : connectionKey(key);
  function record(key, profile) {
    let value = records.get(key); if (!value) { value = { key, profile, path: controlPathFor(key, directory), live: false, creating: null, sessions: 0, maxSessions: limits.maxSessionsPerMaster, failures: 0, backoffUntil: 0 }; records.set(key, value); }
    return value;
  }
  // A directory nobody else can write to, as the durable broker requires of its own: made if missing, mode 0700, this
  // user's, and canonical. The first of the configured directory and a short one whose paths fit is used.
  function chooseDirectory() {
    if (directory !== undefined) return directory;
    const short = limits.fallbackDir === null ? [] : [limits.fallbackDir || shortDirectory()];
    for (const base of [socketDir, ...short].filter(Boolean)) {
      try {
        if (!controlPathFor('0'.repeat(64), base)) continue;
        mkdirSync(base, { recursive: true, mode: 0o700 }); const stat = lstatSync(base);
        if (stat.isDirectory() && !stat.isSymbolicLink() && realpathSync(base) === base && !(stat.mode & 0o077) && (!process.getuid || stat.uid === process.getuid())) { directory = base; return directory; }
      } catch {}
    }
    directory = null; count('reuseDisabled'); logger?.warn?.('SSH connection reuse is off: no private socket directory with paths short enough is available');
    return null;
  }
  function reuse(value) { if (value.sessions >= value.maxSessions) return null; value.sessions++; return { controlPath: value.path, reused: true }; }
  // One maker at a time for a host. The making is not the maker's own: whoever else is waiting for the host benefits
  // from it, so it goes on even when the one who started it is cancelled meanwhile.
  function ensureMaster(value) {
    if (value.creating) return value.creating;
    let resolve; const promise = new Promise(yes => { resolve = yes; }); value.creating = promise; promise.catch(() => {});
    void (async () => {
      let child = null, made = null;
      try {
        if (disposed || !enabled) { resolve(null); return; }
        if (value.profile.authMethod === 'kerberos' && beforeSsh) { try { await beforeSsh(value.profile); } catch {} }
        const { args, destination } = sshOptions(value.profile);
        child = spawnFn(executable, ['-M', '-N', '-S', value.path, '-o', 'ControlPersist=' + Math.max(1, Math.round(limits.idleMs / 1000)), ...args, '--', destination], { stdio: 'ignore', detached: process.platform !== 'win32', windowsHide: true });
        const outcome = await exitOf(child, limits.connectWaitMs);
        // Without its output only the exit can be read: 255 is a connection that was not made, a wait that ran out a timeout.
        if (outcome !== 0) { if (outcome !== 'error') scheduler?.failure(value.key, outcome === 'timeout' ? 'ssh_timeout' : 'ssh_connection_failed'); throw new Error(outcome === 'timeout' ? 'the connection did not establish within ' + limits.connectWaitMs + ' ms' : outcome === 'error' ? 'ssh could not be started' : 'ssh exited ' + outcome); }
        if (!isSocket(value.path)) { scheduler?.failure(value.key, 'ssh_connection_failed'); throw new Error('ssh left no control socket'); }
        value.live = true; value.failures = 0; value.backoffUntil = 0; count('masterCreated'); made = value.path;
      } catch (error) {
        const [base, most] = limits.createBackoffMs;
        count('masterFailed'); value.failures++; value.backoffUntil = now() + Math.min(most, base * 2 ** (value.failures - 1));
        try { child?.kill('SIGKILL'); } catch {} try { unlinkSync(value.path); } catch {}
        logger?.warn?.('SSH connection master for %s was not made (%s): commands connect on their own for %d ms', value.key, error.message, value.backoffUntil - now());
      } finally { value.creating = null; }
      resolve(made);
    })();
    return promise;
  }
  async function acquire(profile, signal) {
    if (signal?.aborted) throw cancelled();
    if (disposed || !enabled) { count('reuseDisabled'); return null; }
    let key; try { key = connectionKey(profile); sshOptions(profile); } catch { return null; }
    if (!chooseDirectory()) return null;
    const value = record(key, profile);
    if (isSocket(value.path, true)) return reuse(value);
    if (value.creating) { const path = await race(value.creating, signal); return path ? reuse(value) : null; }
    if (now() < value.backoffUntil) return null;
    const path = await race(ensureMaster(value), signal);
    return path ? reuse(value) && { controlPath: path, reused: false, created: true } : null;
  }
  // The master is gone, or cannot be trusted: its socket is removed so the next command makes a new one.
  function invalidate(key) {
    const value = records.get(keyOf(key)); if (!value) return false;
    value.live = false; try { unlinkSync(value.path); } catch {} return true;
  }
  function release(key) { const value = records.get(keyOf(key)); if (value) value.sessions = Math.max(0, value.sessions - 1); }
  // The server would not take another session on this master: it takes one fewer from now on, never fewer than one.
  function refused(key) { const value = records.get(keyOf(key)); if (value) value.maxSessions = Math.max(1, value.sessions - 1); return value?.maxSessions ?? null; }
  async function exitMaster(value) {
    if (!isSocket(value.path)) { value.live = false; return; }
    try { const { args, destination } = sshOptions(value.profile); await exitOf(spawnFn(executable, ['-O', 'exit', '-S', value.path, ...args, '--', destination], { stdio: 'ignore', windowsHide: true }), 2000); } catch {}
    try { unlinkSync(value.path); } catch {} value.live = false;
  }
  const closeAll = () => Promise.allSettled([...records.values()].map(exitMaster));
  return { acquire, invalidate, release, refused,
    // With no argument, whether commands are carried by standing connections; given false, every master is asked to exit.
    enabled(value) {
      if (value === undefined) return enabled;
      const next = value === true; if (next === enabled) return Promise.resolve();
      enabled = next; return next ? Promise.resolve() : closeAll();
    },
    shutdown() { disposed = true; enabled = false; return closeAll(); },
    metrics() {
      const hosts = {};
      for (const [key, value] of records) hosts[key] = { path: value.path, live: value.live && isSocket(value.path), sessions: value.sessions, failures: value.failures, backoffMs: Math.max(0, value.backoffUntil - now()) };
      return { enabled, masters: Object.values(hosts).filter(host => host.live).length, sessions: Object.values(hosts).reduce((sum, host) => sum + host.sessions, 0), hosts };
    },
  };
}
