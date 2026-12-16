/** One standing connection per host for the Host's short commands (OpenSSH ControlMaster), made and given up by the Host alone.
 * Only the making of a master authenticates — and so asks Kerberos; a command carried by it does not. Nothing that
 * must not share a connection ever asks here: the durable link, the terminal, the forwards and every transfer. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { connectionKey, sshOptions } from './ssh.js';

export const MUX_DEFAULTS = Object.freeze({ idleMs: 120000, maxSessionsPerMaster: 8, connectWaitMs: 20000, waitGraceMs: 5000, createBackoffMs: [2000, 60000] });
// ssh appends 17 bytes to the path while it listens, and a Unix socket path may not exceed 104 bytes.
const MAX_PATH_BYTES = 80;
// What ssh says while the master is made is kept to its end, and no more than this.
const SAID_BYTES = 8192;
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
// What the promise comes to within `ms`, else null: who waits for a master that is being made gives up after the grace.
function within(promise, ms) {
  if (!(ms > 0)) return Promise.resolve(null);
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), ms);
    promise.then(value => { clearTimeout(timer); resolve(value); }, () => { clearTimeout(timer); resolve(null); });
  });
}
// The last lines of what ssh said, as one line for the warning.
const lastWords = text => text.split('\n').map(line => line.trim()).filter(Boolean).slice(-2).join(' | ').slice(-300);
// Keeps what ssh writes to stderr while the master is made, to its end. A master that forked keeps its end of the
// pipe for as long as it lives, and writes a few hundred bytes to it for every command it carries: the pipe is let
// go once the fork has happened (ssh ignores a reader that is gone — measured: the master answers and carries on).
function listen(child) {
  const chunks = []; let size = 0; const stderr = child?.stderr;
  stderr?.on('data', chunk => { size += chunk.length; chunks.push(chunk); while (size > SAID_BYTES && chunks.length > 1) size -= chunks.shift().length; });
  // Ends the listening and answers what was said, once the pipe has run dry or `limit` ms have passed.
  const end = async limit => {
    if (stderr && !stderr.destroyed) {
      if (limit > 0) await new Promise(resolve => { if (stderr.readableEnded) return resolve(); stderr.once('end', resolve); stderr.once('close', resolve); const timer = setTimeout(resolve, limit); timer.unref?.(); });
      stderr.destroy();
    }
    return Buffer.concat(chunks).toString('utf8');
  };
  return { end };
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
 * `acquire(profile, signal, { standingOnly })` resolves to the control path a command should be given —
 * `{ controlPath, reused: true }` when a master stands, `{ controlPath, reused: false, created: true }` when this
 * caller's wait saw one made — or to null, meaning a connection of the command's own: reuse is off, the host's master
 * is being made again after a failure, it already carries `maxSessionsPerMaster` commands, or the making has taken
 * longer than `waitGraceMs`. While a master is being made, everybody else who asks waits for that one, for what is
 * left of the grace counted from when the making began — a host that does not answer in that time is connected to
 * on its own, two at a time, while the making goes on for whoever comes next — and only its maker asks Kerberos first.
 * With `standingOnly` a standing master is used, nothing is waited for and nothing is ever made: a command about to
 * connect on its own asks so once it holds its place. `making(profile)` is the making in progress, for whoever waits
 * for such a place and would rather be carried the moment the master stands.
 */
export function createSshMux({ spawnFn = spawn, executable = 'ssh', beforeSsh, socketDir, limits: given, scheduler, logger, now = Date.now } = {}) {
  const limits = { ...MUX_DEFAULTS, ...given };
  const records = new Map(); // hostKey → { key, profile, path, live, creating, creatingSince, sessions, maxSessions, failures, backoffUntil }
  let enabled = true, disposed = false, directory;
  const count = name => scheduler?.count(name);
  const keyOf = key => typeof key === 'string' ? key : connectionKey(key);
  function record(key, profile) {
    let value = records.get(key); if (!value) { value = { key, profile, path: controlPathFor(key, directory), live: false, creating: null, creatingSince: 0, sessions: 0, maxSessions: limits.maxSessionsPerMaster, failures: 0, backoffUntil: 0 }; records.set(key, value); }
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
  const graceLeft = value => Math.max(0, limits.waitGraceMs - (now() - value.creatingSince));
  // One maker at a time for a host. The making is not the maker's own: whoever else is waiting for the host benefits
  // from it, so it goes on even when the one who started it is cancelled meanwhile. The master is one connection the
  // host has to authenticate, so it takes a `connect` place like a command's own connection, ahead of those, and holds
  // it while anything may still be waiting for it (no longer than the grace) and until it has ended. What ssh says
  // while it tries is kept: the exit code alone cannot tell a host that does not answer from one that closes the
  // connection, and a master that was ended after `connectWaitMs` has no exit code at all.
  function ensureMaster(value) {
    if (value.creating) return value.creating;
    let resolve; const promise = new Promise(yes => { resolve = yes; }); value.creating = promise; value.creatingSince = now(); promise.catch(() => {});
    void (async () => {
      let child = null, made = null, permit = null, said = '', heard = { end: async () => '' };
      try {
        if (disposed || !enabled) { resolve(null); return; }
        if (value.profile.authMethod === 'kerberos' && beforeSsh) { try { await beforeSsh(value.profile); } catch {} }
        permit = scheduler ? await scheduler.acquire(value.key, 'connect', { priority: 'foreground', maxHoldMs: limits.waitGraceMs }) : null;
        if (disposed || !enabled) { resolve(null); return; }
        const { args, destination } = sshOptions(value.profile);
        child = spawnFn(executable, ['-M', '-N', '-S', value.path, '-o', 'ControlPersist=' + Math.max(1, Math.round(limits.idleMs / 1000)), '-o', 'LogLevel=DEBUG2', ...args, '--', destination], { stdio: ['ignore', 'ignore', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
        heard = listen(child);
        const outcome = await exitOf(child, limits.connectWaitMs);
        made = outcome === 0 && isSocket(value.path) ? value.path : null;
        // A master that was made has forked and keeps its end of the pipe: nothing more is read. One that was not has
        // ended, and what it said last is the reason — the pipe is given a moment to run dry.
        said = (await heard.end(made ? 0 : 200)).trim();
        if (!made) {
          if (outcome !== 'error') scheduler?.failure(value.key, outcome === 'timeout' ? 'ssh_timeout' : 'ssh_connection_failed');
          throw new Error((outcome === 'timeout' ? 'the connection did not establish within ' + limits.connectWaitMs + ' ms' : outcome === 'error' ? 'ssh could not be started' : outcome === 0 ? 'ssh left no control socket' : 'ssh exited ' + outcome) + (said ? '; ssh said: ' + lastWords(said) : ''));
        }
        value.live = true; value.failures = 0; value.backoffUntil = 0; count('masterCreated'); scheduler?.success(value.key);
      } catch (error) {
        const [base, most] = limits.createBackoffMs;
        count('masterFailed'); value.failures++; value.backoffUntil = now() + Math.min(most, base * 2 ** (value.failures - 1));
        try { child?.kill('SIGKILL'); } catch {} try { unlinkSync(value.path); } catch {}
        logger?.warn?.('SSH connection master for %s was not made (%s): commands connect on their own for %d ms', value.key, error.message, value.backoffUntil - now());
      } finally { try { permit?.release(); } catch {} await heard.end(0); value.creating = null; }
      resolve(made);
    })();
    return promise;
  }
  async function acquire(profile, signal, { standingOnly = false } = {}) {
    if (signal?.aborted) throw cancelled();
    if (disposed || !enabled) { count('reuseDisabled'); return null; }
    let key; try { key = connectionKey(profile); sshOptions(profile); } catch { return null; }
    if (!chooseDirectory()) return null;
    const value = record(key, profile);
    if (isSocket(value.path, true)) return reuse(value);
    if (standingOnly) return null;
    if (value.creating) { const path = await race(within(value.creating, graceLeft(value)), signal); return path ? reuse(value) : null; }
    if (now() < value.backoffUntil) return null;
    const path = await race(within(ensureMaster(value), limits.waitGraceMs), signal);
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
  // The making in progress for this host's master, if any: a promise of its control path, or of null when it was not made.
  function making(profile) { let key; try { key = connectionKey(profile); } catch { return null; } return records.get(key)?.creating ?? null; }
  async function exitMaster(value) {
    if (!isSocket(value.path)) { value.live = false; return; }
    try { const { args, destination } = sshOptions(value.profile); await exitOf(spawnFn(executable, ['-O', 'exit', '-S', value.path, ...args, '--', destination], { stdio: 'ignore', windowsHide: true }), 2000); } catch {}
    try { unlinkSync(value.path); } catch {} value.live = false;
  }
  const closeAll = () => Promise.allSettled([...records.values()].map(exitMaster));
  return { acquire, making, invalidate, release, refused,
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
