import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, dirname, basename, isAbsolute } from 'node:path';

export const error = (code, message) => Object.assign(new Error(message), { code });
export const quote = value => "'" + String(value).replace(/'/g, "'\\''") + "'";
export function remotePath(value) {
  if (typeof value !== 'string' || !value || /[\0\r\n]/.test(value) || !(value.startsWith('/') || value === '~' || value.startsWith('~/'))) throw error('invalid_remote_path', 'Remote path must be absolute or ~/relative');
  return value;
}
export function quotePath(value) {
  remotePath(value);
  return value === '~' ? '~' : value.startsWith('~/') ? '~/' + quote(value.slice(2)) : quote(value);
}
export function validateProfile(input) {
  if (!input || typeof input !== 'object') throw error('invalid_profile', 'SSH profile is required');
  for (const key of ['id', 'name', 'host', 'user']) if (typeof input[key] !== 'string' || !input[key].trim() || /[\0\r\n]/.test(input[key])) throw error('invalid_profile', 'Invalid profile ' + key);
  if (/^[\s-]|\s/.test(input.host) || /[\s@]/.test(input.user)) throw error('invalid_profile', 'Invalid SSH host or user');
  if (!['key', 'kerberos'].includes(input.authMethod)) throw error('ssh_auth_unsupported', 'Only SSH key/agent and Kerberos authentication are supported');
  const port = input.port ?? 22;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw error('invalid_profile', 'SSH port must be between 1 and 65535');
  for (const key of ['keyPath', 'proxyJump']) if (input[key] !== undefined && (typeof input[key] !== 'string' || /[\0\r\n]/.test(input[key]))) throw error('invalid_profile', 'Invalid ' + key);
  if (input.password) throw error('ssh_auth_unsupported', 'Password profiles are not accepted; existing credentials are not migrated');
  return { id: input.id, name: input.name, host: input.host, user: input.user, port, authMethod: input.authMethod, keyPath: input.keyPath || '', proxyJump: input.proxyJump || '', remoteRoot: remotePath(input.remoteRoot || '~') };
}
// Every connection this plugin makes shares these: no prompt is ever waited
// for, the connect is bounded, a silent peer is noticed, and the way in is the
// profile's own. The executor, the terminal launcher and the forwards all
// start from here, so the three cannot drift apart.
export function sshOptions(profile) {
  const p = validateProfile(profile);
  const args = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2', '-p', String(p.port)];
  if (p.proxyJump) args.push('-J', p.proxyJump);
  if (p.authMethod === 'kerberos') args.push('-o', 'GSSAPIAuthentication=yes', '-o', 'PreferredAuthentications=gssapi-with-mic');
  else if (p.keyPath) args.push('-i', p.keyPath.startsWith('~/') ? join(homedir(), p.keyPath.slice(2)) : p.keyPath);
  return { args, destination: p.user + '@' + p.host };
}
/** Two profiles that reach the same host as the same identity over the same way in share a key: this is what the
 * scheduler's per-host limits, its circuit breaker and the connection mux are keyed by. */
export function connectionKey(profile) {
  if (!profile || typeof profile !== 'object') throw error('invalid_profile', 'SSH profile is required');
  return createHash('sha256').update(JSON.stringify([profile.host, profile.user, profile.port ?? 22, profile.proxyJump || '', profile.authMethod, profile.keyPath || ''])).digest('hex').slice(0, 32);
}
// With a control path the command is carried by that host's standing connection (lib/ssh-mux.js); without one it
// is a connection of its own, as the terminal launcher and the forwards always are.
export function sshArgs(profile, command, { controlPath } = {}) {
  const { args, destination } = sshOptions(profile);
  if (controlPath) return ['-T', ...args, '-o', 'ControlMaster=no', '-o', 'ControlPath=' + controlPath, '--', destination, command];
  return ['-T', ...args, '--', destination, command];
}
// A terminal for the person needs a pseudo-terminal of the remote, and DSH
// starts the launcher without a local one to hand over, so it is forced.
export function terminalSshArgs(profile, remoteCommand) {
  const { args, destination } = sshOptions(profile);
  return ['-tt', ...args, '--', destination, remoteCommand];
}
// A forward holds a connection open and carries nothing else. It listens on
// the loopback of whichever side opens the port, never further.
export function forwardSshArgs(profile, forward) {
  const { args, destination } = sshOptions(profile);
  const port = '127.0.0.1:' + forward.listenPort + ':' + forward.targetHost + ':' + forward.targetPort;
  return ['-N', '-o', 'ExitOnForwardFailure=yes', ...args, forward.direction === 'reverse' ? '-R' : '-L', port, '--', destination];
}
export function classifySshFailure(text) {
  // A standing connection that would not take another session is not an authentication failure.
  if (/session open refused by peer/i.test(text)) return 'ssh_mux_session_refused';
  if (/permission denied|publickey|gssapi|kerberos|credentials|authentication/i.test(text)) return 'ssh_authentication_failed';
  if (/timed? ?out|timeout/i.test(text)) return 'ssh_timeout';
  if (/resolve hostname|connection refused|no route|connection closed/i.test(text)) return 'ssh_connection_failed';
  return 'ssh_command_failed';
}
/** How long a transfer may move no byte in either direction before it is given up. A transfer has no total time limit.
 * ssh's own keepalive (ServerAliveInterval=15 s, ServerAliveCountMax=2) names a connection that has died within about
 * half a minute, and this is longer, so a dead connection is ssh's failure to report; a transfer whose other end has
 * stopped — a page that is gone, a remote disk that hangs — is ended a minute later, not never. */
export const TRANSFER_IDLE_MS = 60 * 1000;
// A caller that names no lane is classified by what it moves: more than these bytes is a transfer, not a short command.
const BULK_INPUT_BYTES = 256 * 1024, BULK_OUTPUT_BYTES = 2 * 1024 * 1024;
const CONNECTION_FAILURES = new Set(['ssh_timeout', 'ssh_connection_failed', 'ssh_authentication_failed']);
const laneOf = options => options.lane !== undefined ? options.lane
  : (options.input !== undefined && Buffer.byteLength(options.input) > BULK_INPUT_BYTES) || options.maxBytes > BULK_OUTPUT_BYTES ? 'bulk' : 'rpc';
const CONTROL_FALLBACK = /Control socket connect\(/;
/** Every process belongs to this instance. Construction and disposal never connect to SSH. */
// With a `scheduler`, every command waits for a permit of its lane (`lane`, or derived from what it moves: a large
// `input` or `maxBytes` is `bulk`), and how the connection ended is reported for that host's circuit breaker. With a
// `mux`, a command that is not `bulk` is carried by the host's standing connection when there is one, and Kerberos is
// then not asked again. A transfer (`open`) is always `bulk`, never shares a connection, and reserves its bytes.
export function createSshExecutor({ spawnFn = spawn, executable = 'ssh', beforeSsh, scheduler = null, mux = null } = {}) {
  const running = new Set(); let disposed = false;
  async function prepare(profile, signal) {
    if (profile?.authMethod === 'kerberos' && beforeSsh) {
      try { await beforeSsh(profile, signal); }
      catch (e) { if (signal?.aborted || e.code === 'ssh_cancelled') throw e; }
    }
  }
  function permitFor(profile, lane, options) {
    const bytes = options.bytes ?? options.expectedBytes;
    const size = bytes !== undefined ? Number(bytes) : options.input === undefined ? 0 : Buffer.byteLength(options.input);
    return scheduler ? scheduler.acquire(profile, lane, { bytes: lane === 'bulk' ? Math.max(0, size || 0) : 0, priority: options.priority, signal: options.signal,
      waitOnBreaker: options.waitOnBreaker, maxHoldMs: options.maxHoldMs }) : null;
  }
  // What a command's end says about its host. The breaker hears only whether the connection was established — anything
  // at all came back, or the command ran — and a standing connection that failed is given up for the next one.
  function report(profile, reuse, result, code, out) {
    const host = reuse ? connectionKey(profile) : null, lost = code === 255 && out === 0, fallback = !!reuse && CONTROL_FALLBACK.test(result?.stderr || '');
    if (scheduler) {
      // A command is reused only when a master already stood for it; one that made the master, or connected on its own, is new.
      scheduler.count(reuse?.reused === true && !fallback ? 'reused' : 'new');
      if (result) { if (!lost) scheduler.success(connectionKey(profile)); else if (CONNECTION_FAILURES.has(result.code)) scheduler.failure(connectionKey(profile), result.code); }
      else if (out > 0) scheduler.success(connectionKey(profile));
      if (result?.code === 'ssh_mux_session_refused') scheduler.count('muxSessionRefused');
    }
    if (reuse) { if (result?.code === 'ssh_mux_session_refused') mux.refused(host); else if (lost || fallback) mux.invalidate(host); mux.release(host); }
  }
  async function run(profile, command, options = {}) {
    const lane = laneOf(options);
    for (let attempt = 0; ; attempt++) {
      // Without a scheduler nothing is awaited before the process starts, exactly as before there was one.
      const permit = scheduler ? await permitFor(profile, lane, options) : null;
      try {
        const { result, out } = await once(profile, command, options, lane);
        // A command declared read-only that came to nothing because the connection failed is started once more: it never ran.
        if (result.ok || attempt || !(options.idempotent === true && result.code === 'ssh_connection_failed' && out === 0)) return result;
      } finally { permit?.release(); }
    }
  }
  async function once(profile, command, options, lane) {
    const { input, signal, timeoutMs = 30000, maxBytes = 8 * 1024 * 1024 } = options;
    if (disposed || signal?.aborted) return Promise.reject(error('ssh_cancelled', 'SSH operation cancelled'));
    // A command asked for as `standingOnly` is carried by a connection that already stands for its host or is not run:
    // nothing is made for it, never a place to connect, and the host's breaker hears nothing of it. A page that only
    // watches asks this way, so that watching never costs a running Session its connection.
    let reuse = mux && lane !== 'bulk' ? await mux.acquire(profile, signal, options.standingOnly === true ? { standingOnly: true } : undefined) : null;
    if (options.standingOnly === true && !reuse) return { result: { ok: false, code: 'ssh_no_standing_connection', error: 'No standing connection for this host' }, out: 0 };
    if (!reuse && profile?.authMethod === 'kerberos' && beforeSsh) await prepare(profile, signal);
    if (disposed || signal?.aborted) return Promise.reject(error('ssh_cancelled', 'SSH operation cancelled'));
    // A command connecting on its own is one more connection the host has to authenticate: it waits for one of the host's
    // `connect` places and holds it until the host has answered it with a byte, or it has ended (lib/scheduler.js). It
    // may have given up waiting for a master that was still being made. While it waits for its place it watches that
    // making: a master that stands meanwhile carries it instead, and the place it waited for is let go. With the place
    // in hand it asks once more, for a master that stands by then, and nothing is ever made by the asking.
    let gate = null;
    if (!reuse && scheduler) {
      const making = lane !== 'bulk' && mux ? mux.making(profile) : null;
      if (making) {
        // The place is asked for under a signal of this command's own, so that it can be let go without ending the command.
        const stop = new AbortController(), forward = () => stop.abort();
        signal?.addEventListener('abort', forward, { once: true });
        const place = scheduler.acquire(profile, 'connect', { signal: stop.signal });
        place.catch(() => {});
        try {
          if (await Promise.race([place.then(() => false), making.then(() => true)]) === true) reuse = await mux.acquire(profile, signal, { standingOnly: true });
          if (reuse) stop.abort(); else gate = await place;
        } finally { signal?.removeEventListener('abort', forward); }
      } else gate = await scheduler.acquire(profile, 'connect', { signal });
    }
    if (disposed || signal?.aborted) { gate?.release(); if (gate === null && reuse) mux.release(connectionKey(profile)); return Promise.reject(error('ssh_cancelled', 'SSH operation cancelled')); }
    if (gate && mux && lane !== 'bulk') {
      try { reuse = await mux.acquire(profile, signal, { standingOnly: true }); }
      catch (e) { gate.release(); throw e; }
      if (reuse) { gate.release(); gate = null; }
      if (reuse && (disposed || signal?.aborted)) { mux.release(connectionKey(profile)); return Promise.reject(error('ssh_cancelled', 'SSH operation cancelled')); }
    }
    if (disposed || signal?.aborted) { gate?.release(); return Promise.reject(error('ssh_cancelled', 'SSH operation cancelled')); }
    return new Promise((resolve, reject) => {
      let child, timer, done = false, bytes = 0, out = 0, answered = false;
      const answeredOnce = () => { if (!answered) { answered = true; gate?.release(); } };
      const stdout = [], stderr = [];
      function finish(failure, code) {
        if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener('abort', abort);
        running.delete(abort); answeredOnce();
        if (failure) { try { child?.kill('SIGKILL'); } catch {} report(profile, reuse, null, null, out); reject(failure); return; }
        const text = Buffer.concat(stdout).toString('utf8'); const err = Buffer.concat(stderr).toString('utf8');
        const result = { ok: code === 0, exitCode: code, stdout: text, stderr: err, ...(code ? { code: classifySshFailure(err), error: err.trim() || 'SSH command exited ' + code } : {}) };
        report(profile, reuse, result, code, out);
        resolve({ result, out });
      }
      function abort() { finish(error('ssh_cancelled', 'SSH operation cancelled')); }
      try { child = spawnFn(executable, sshArgs(profile, command, { controlPath: reuse?.controlPath }), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); }
      catch (e) { finish(error('ssh_spawn_failed', e.message)); return; }
      running.add(abort); signal?.addEventListener('abort', abort, { once: true });
      const collect = (destination, fromStdout) => chunk => { answeredOnce(); const b = Buffer.from(chunk); bytes += b.length; if (fromStdout) out += b.length; if (bytes > maxBytes) finish(error('ssh_output_too_large', 'SSH output exceeds the bounded response limit')); else destination.push(b); };
      child.stdout.on('data', collect(stdout, true)); child.stderr.on('data', collect(stderr, false));
      child.on('error', e => finish(error('ssh_spawn_failed', e.message))); child.on('close', code => finish(null, code));
      child.stdin.on('error', e => { if (e.code !== 'EPIPE') finish(error('ssh_input_failed', e.message)); });
      timer = setTimeout(() => finish(error('ssh_timeout', 'SSH operation timed out')), timeoutMs);
      if (signal?.aborted) { abort(); return; }
      child.stdin.end(input === undefined ? undefined : input);
    });
  }
  // A transfer. It starts like any other command, but nothing is collected and no total time limit applies: stdin and
  // stdout belong to the caller, which reports each byte it moves (`touched`). It ends when the remote program ends, or
  // is cut off — ssh is killed — when no byte has moved for `idleMs`, or when it is cancelled, and `done` then says
  // why. `bytes` (or `expectedBytes`) is held against the host's transfer budget until the transfer has ended, and
  // `reserve(n)` corrects it once the size is known.
  async function open(profile, command, options = {}) {
    const { signal, idleMs = TRANSFER_IDLE_MS } = options;
    if (disposed || signal?.aborted) throw error('ssh_cancelled', 'SSH operation cancelled');
    const permit = scheduler ? await permitFor(profile, 'bulk', options) : null;
    try {
      if (profile?.authMethod === 'kerberos' && beforeSsh) await prepare(profile, signal);
      if (disposed || signal?.aborted) throw error('ssh_cancelled', 'SSH operation cancelled');
      return await new Promise((resolve, reject) => {
        let child, timer, failure, bytes = 0, out = 0, closed = false, exited = false; const stderr = [];
        try { child = spawnFn(executable, sshArgs(profile, command), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); }
        catch (e) { reject(error('ssh_spawn_failed', e.message)); return; }
        // Nothing is cut once ssh has ended, or is gone: `done` then reports how it ended, not that this Host wanted it stopped.
        function cut(reason) { if (closed || exited) return; if (!failure) failure = reason; try { child.kill('SIGKILL'); } catch {} }
        function touched() { if (closed) return; clearTimeout(timer); timer = setTimeout(() => cut(error('transfer_stalled', 'No data moved for ' + Math.round(idleMs / 1000) + ' s')), idleMs); }
        function abort() { cut(error('ssh_cancelled', 'SSH operation cancelled')); }
        running.add(abort); signal?.addEventListener('abort', abort, { once: true });
        const done = new Promise(settle => {
          function finish(code) {
            closed = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); running.delete(abort);
            const text = Buffer.concat(stderr).toString('utf8');
            if (scheduler) { scheduler.count('new'); if (out || code === 0) scheduler.success(connectionKey(profile)); else if (code === 255 && !failure) scheduler.failure(connectionKey(profile), classifySshFailure(text)); }
            permit?.release();
            settle(failure ? { ok: false, exitCode: null, code: failure.code, error: failure.message }
              : code === 0 ? { ok: true, exitCode: 0, stderr: text }
              : { ok: false, exitCode: code, stderr: text, code: classifySshFailure(text), error: text.trim() || 'SSH command exited ' + (code ?? 'on a signal') });
          }
          child.stdout.on('data', chunk => { out += Buffer.byteLength(chunk); touched(); });
          child.stderr.on('data', chunk => { const b = Buffer.from(chunk); bytes += b.length; if (bytes <= 64 * 1024) stderr.push(b); touched(); });
          child.stdin.on('error', e => { if (e.code !== 'EPIPE') cut(error('ssh_input_failed', e.message)); });
          child.on('exit', () => { exited = true; });
          child.on('error', e => { cut(error('ssh_spawn_failed', e.message)); finish(null); });
          child.on('close', finish);
        });
        touched();
        resolve({ stdin: child.stdin, stdout: child.stdout, done, touched, cancel: abort, reserve: n => permit?.setBytes(n) });
      });
    } catch (e) { permit?.release(); throw e; }
  }
  return { run, open, shutdown() { disposed = true; for (const abort of [...running]) abort(); } };
}

const match = (pattern, name) => new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i').test(name);
/** Bounded local OpenSSH config discovery. No SSH connection or credential reads. */
export async function listSshConfigHosts({ home = homedir() } = {}) {
  const base = join(home, '.ssh'); const blocks = [{ patterns: ['*'], options: {} }]; const seen = new Set(); const warnings = [];
  let block = blocks[0], count = 0;
  async function load(file, depth) {
    if (depth > 8 || count >= 32 || seen.has(file)) return;
    seen.add(file); count++; let text;
    try { text = await readFile(file, 'utf8'); } catch (e) { seen.delete(file); if (e.code !== 'ENOENT') warnings.push('Cannot read SSH configuration ' + file); return; }
    if (Buffer.byteLength(text) > 1024 * 1024) throw error('ssh_config_too_large', 'SSH config exceeds 1 MiB');
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/\s+#.*$/, '').trim(); if (!line || line.startsWith('#')) continue;
      const found = /^(\S+)\s+(.*)$/.exec(line); if (!found) continue;
      const key = found[1].toLowerCase(); const value = found[2].replace(/^"(.*)"$/, '$1');
      if (key === 'host') { block = { patterns: value.split(/\s+/), options: {} }; blocks.push(block); }
      else if (key === 'include') {
        for (let path of value.split(/\s+/)) {
          path = path.startsWith('~/') ? join(home, path.slice(2)) : isAbsolute(path) ? path : join(base, path);
          if (/[*?]/.test(dirname(path))) { warnings.push('Skipped unsupported directory glob: ' + path); continue; }
          if (/[*?]/.test(basename(path))) {
            let entries = []; try { entries = await readdir(dirname(path)); } catch {}
            for (const name of entries.sort().filter(name => match(basename(path), name)).slice(0, 32)) await load(join(dirname(path), name), depth + 1);
          } else await load(path, depth + 1);
        }
      } else if (key === 'match') { block = { patterns: [], options: {} }; blocks.push(block); warnings.push('Match blocks require OpenSSH evaluation and are not imported'); }
      else if (!(key in block.options)) block.options[key] = value;
    }
    seen.delete(file);
  }
  await load(join(base, 'config'), 0);
  const aliases = [...new Set(blocks.flatMap(block => block.patterns).filter(p => p && !/[*?!]/.test(p)))];
  const hosts = aliases.map(name => {
    const options = {};
    for (const block of blocks) {
      if (block.patterns.some(p => p.startsWith('!') && match(p.slice(1), name)) || !block.patterns.some(p => !p.startsWith('!') && match(p, name))) continue;
      for (const [key, value] of Object.entries(block.options)) if (!(key in options)) options[key] = value;
    }
    return { name, hostName: options.hostname || name, user: options.user || '', port: Number(options.port || 22), identityFile: options.identityfile || '', proxyJump: options.proxyjump || '', gssapi: /^yes$/i.test(options.gssapiauthentication || '') };
  });
  return { ok: true, hosts, warnings };
}
