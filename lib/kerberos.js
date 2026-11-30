import { spawn } from 'node:child_process';

const MAX_OUTPUT = 65536;
const failure = (code, message) => Object.assign(new Error(message), { code });
const iso = value => Number.isFinite(value) ? new Date(value).toISOString() : null;

/** Apple Heimdal emits local-time YYYYMMDDHHMMSS, without a timezone. */
export function parseAppleKlistTime(value) {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(String(value || ''));
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match;
  const date = new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
  return Number.isFinite(date.getTime()) ? date.getTime() : null;
}

/** Returns only the default principal and its local krbtgt; never logs either identity. */
export function parseAppleKlist(source) {
  const value = JSON.parse(source);
  if (!value || typeof value !== 'object' || !Array.isArray(value.tickets)) throw failure('kerberos_status_invalid', 'Kerberos status has an unsupported shape');
  const principal = typeof value.principal === 'string' ? value.principal : '';
  const realm = principal.includes('@') ? principal.slice(principal.lastIndexOf('@') + 1) : '';
  const expected = realm ? 'krbtgt/' + realm + '@' + realm : '';
  const ticket = value.tickets.find(item => item?.Principal === expected);
  if (!ticket) return { principal, ticket: null };
  const expiresAt = parseAppleKlistTime(ticket.Expires);
  if (expiresAt === null) throw failure('kerberos_status_invalid', 'Kerberos ticket expiry is invalid');
  return { principal: typeof value.principal === 'string' ? value.principal : '', ticket: {
    issuedAt: parseAppleKlistTime(ticket.Issued), expiresAt, renewable: String(ticket.Flags || '').includes('R')
  } };
}

/** No shell, no terminal, bounded diagnostics, and no password input. */
export function runKerberosCommand(command, args, { signal, timeoutMs = 10000, spawnFn = spawn } = {}) {
  return new Promise(resolve => {
    if (signal?.aborted) { resolve({ code: null, stdout: '', stderr: '', aborted: true }); return; }
    let child;
    try {
      child = spawnFn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true,
        env: { ...process.env, LC_ALL: 'C' } });
    } catch { resolve({ code: 127, stdout: '', stderr: '', spawnFailed: true }); return; }
    let stdout = '', stderr = '', settled = false, timedOut = false, aborted = false;
    const kill = () => {
      try {
        if (process.platform !== 'win32' && Number.isInteger(child.pid) && child.pid > 0) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {}
    };
    const finish = result => {
      if (settled) return;
      settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort);
      child.stdout?.removeAllListeners('data'); child.stderr?.removeAllListeners('data');
      resolve({ code: null, stdout, stderr, ...(timedOut ? { timedOut: true } : {}), ...(aborted ? { aborted: true } : {}), ...result });
    };
    const abort = () => { aborted = true; kill(); };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs); timer.unref?.();
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout?.setEncoding('utf8'); child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', chunk => { stdout = (stdout + chunk).slice(0, MAX_OUTPUT); });
    child.stderr?.on('data', chunk => { stderr = (stderr + chunk).slice(0, MAX_OUTPUT); });
    child.on('error', () => finish({ code: 127, spawnFailed: true }));
    child.on('close', code => finish({ code }));
  });
}

function classify(command, result) {
  const text = String(result.stderr || '');
  if (result.aborted) return 'kerberos_maintenance_cancelled';
  if (result.timedOut) return 'kerberos_maintenance_timeout';
  if (result.spawnFailed || result.code === 127) return 'kerberos_tool_unavailable';
  if (/failed to read password|password.*(?:required|incorrect)|keychain.*(?:not found|missing|failed)|preauthentication|pre-authentication|credentials cache.*(?:not found|missing)|no credentials/i.test(text)) return 'kerberos_authentication_required';
  if (command === 'renew' && /not renewable|renew.*expired|renewable lifetime|renew until|expired/i.test(text)) return 'kerberos_authentication_required';
  return 'kerberos_refresh_failed';
}

function errorInfo(code) {
  const messages = {
    kerberos_authentication_required: 'Kerberos requires interactive authentication; no password was read or stored',
    kerberos_maintenance_timeout: 'Kerberos credential maintenance timed out',
    kerberos_tool_unavailable: 'macOS system Kerberos tools are unavailable',
    kerberos_status_invalid: 'Kerberos credential status is invalid',
    kerberos_refresh_unconfirmed: 'Kerberos reported success but the refreshed ticket could not be verified',
    kerberos_refresh_failed: 'Kerberos credential refresh failed; OpenSSH remains the authentication authority'
  };
  return { code, message: messages[code] || 'Kerberos credential maintenance failed' };
}

/**
 * Maintains only the Host's default cache. Auxiliary failures never replace
 * OpenSSH's authentication decision; cancellation is local to each SSH waiter.
 */
export function createKerberosCredentialManager(options = {}) {
  const platform = options.platform || process.platform;
  const runCommand = options.runCommand || runKerberosCommand;
  const now = () => options.now?.() ?? Date.now();
  const refreshWindowMs = options.refreshWindowMs ?? 300000;
  const intervalMs = options.intervalMs ?? 60000;
  const minimumRemainingMs = options.minimumRemainingMs ?? 60000;
  const klistPath = options.klistPath || '/usr/bin/klist';
  const kinitPath = options.kinitPath || '/usr/bin/kinit';
  const setIntervalFn = options.setIntervalFn || setInterval, clearIntervalFn = options.clearIntervalFn || clearInterval;
  let enabled = options.enabled === true, managed = options.managed === true;
  let timer = null, lifetime = null, operation = null, disposed = false, generation = 0, initialized = false;
  let failures = 0;
  let state = { phase: 'disabled', credential: 'unknown', expiresAt: null, lastCheckedAt: null,
    lastRefreshedAt: null, lastRefreshMethod: null, lastError: null, nextAttemptAt: null };

  const currentState = () => ({ enabled, managed, supported: platform === 'darwin', ...state });
  function schedule() {
    if (timer) clearIntervalFn(timer);
    timer = null;
    if (!enabled || !managed || disposed || platform !== 'darwin') return;
    timer = setIntervalFn(() => { void reconcile(); }, intervalMs); timer.unref?.();
  }
  function resetLifetime() {
    lifetime?.abort();
    lifetime = new AbortController();
  }
  function commit(gen, patch) {
    if (gen !== generation || disposed) return;
    state = { ...state, ...patch };
  }
  function credentialOf(info) {
    if (!info.ticket) return 'missing';
    return info.ticket.expiresAt > now() ? 'valid' : 'expired';
  }
  function fail(gen, code, credential = state.credential, expiresAt = state.expiresAt) {
    failures++;
    const backoff = Math.min(300000, 60000 * 2 ** Math.max(0, failures - 1));
    commit(gen, { phase: 'idle', credential, expiresAt, lastCheckedAt: iso(now()),
      lastError: errorInfo(code), nextAttemptAt: iso(now() + backoff) });
    options.logger?.warn?.('Kerberos credential maintenance: %s', code);
  }
  async function command(kind, args, gen) {
    return await runCommand(kind === 'inspect' ? klistPath : kinitPath, args,
      { signal: lifetime.signal, timeoutMs: kind === 'inspect' ? 5000 : 15000 });
  }
  async function inspect(gen) {
    const result = await command('inspect', ['--json', '-f'], gen);
    if (result.aborted || gen !== generation) throw failure('kerberos_maintenance_cancelled', 'Kerberos maintenance cancelled');
    if (result.code !== 0) throw failure(classify('inspect', result), 'Kerberos status failed');
    try { return parseAppleKlist(result.stdout); }
    catch (error) { throw failure(error.code || 'kerberos_status_invalid', 'Kerberos status is invalid'); }
  }
  async function reconcile() {
    if (operation) return operation;
    if (!enabled || !managed || disposed || platform !== 'darwin') return currentState();
    if (state.nextAttemptAt && Date.parse(state.nextAttemptAt) > now()) return currentState();
    const gen = generation;
    operation = (async () => {
      let before;
      try {
        commit(gen, { phase: 'inspecting', lastError: null });
        before = await inspect(gen);
      } catch (error) {
        const code = ['kerberos_authentication_required', 'kerberos_maintenance_timeout', 'kerberos_tool_unavailable', 'kerberos_status_invalid'].includes(error.code) ? error.code : 'kerberos_refresh_failed';
        if (gen === generation && !disposed) fail(gen, code, code === 'kerberos_authentication_required' ? 'missing' : 'unknown', null);
        return currentState();
      }
      const credential = credentialOf(before), expiresAt = iso(before.ticket?.expiresAt);
      commit(gen, { credential, expiresAt, lastCheckedAt: iso(now()) });
      if (credential === 'valid' && before.ticket.expiresAt - now() > refreshWindowMs) {
        failures = 0; commit(gen, { phase: 'idle', lastError: null, nextAttemptAt: null }); return currentState();
      }
      if (!before.principal) { fail(gen, 'kerberos_authentication_required', credential, expiresAt); return currentState(); }
      const previousExpiry = before.ticket?.expiresAt || 0;
      let method = null;
      if (credential === 'valid' && before.ticket?.renewable) {
        commit(gen, { phase: 'renewing' });
        const renewed = await command('renew', ['--renew'], gen);
        if (renewed.code === 0 && !renewed.aborted) method = 'renew';
        else if (gen !== generation || disposed || renewed.aborted) return currentState();
        else if (classify('renew', renewed) !== 'kerberos_authentication_required') {
          fail(gen, classify('renew', renewed), credential, expiresAt); return currentState();
        }
      }
      if (!method) {
        commit(gen, { phase: 'reacquiring' });
        const acquired = await command('keychain', ['--keychain', '--renewable', before.principal], gen);
        if (acquired.code === 0 && !acquired.aborted) method = 'keychain';
        else if (gen === generation && !disposed && !acquired.aborted) {
          fail(gen, classify('keychain', acquired), credential, expiresAt); return currentState();
        } else return currentState();
      }
      try {
        const after = await inspect(gen), remaining = after.ticket ? after.ticket.expiresAt - now() : -1;
        if (after.principal !== before.principal || !after.ticket || remaining < minimumRemainingMs || after.ticket.expiresAt <= previousExpiry) {
          fail(gen, 'kerberos_refresh_unconfirmed', credentialOf(after), iso(after.ticket?.expiresAt)); return currentState();
        }
        failures = 0;
        commit(gen, { phase: 'idle', credential: 'valid', expiresAt: iso(after.ticket.expiresAt), lastCheckedAt: iso(now()),
          lastRefreshedAt: iso(now()), lastRefreshMethod: method, lastError: null, nextAttemptAt: null });
      } catch (error) {
        if (gen === generation && !disposed) fail(gen, error.code === 'kerberos_status_invalid' ? error.code : 'kerberos_refresh_unconfirmed', 'unknown', null);
      }
      return currentState();
    })().finally(() => { if (gen === generation) operation = null; });
    return operation;
  }
  async function waitFor(signal) {
    if (signal?.aborted) throw failure('ssh_cancelled', 'SSH operation cancelled');
    const pending = reconcile();
    if (!signal) return await pending;
    let abort;
    const cancelled = new Promise((resolve, reject) => { abort = () => reject(failure('ssh_cancelled', 'SSH operation cancelled')); signal.addEventListener('abort', abort, { once: true }); });
    try { return await Promise.race([pending, cancelled]); }
    finally { signal.removeEventListener('abort', abort); }
  }
  return {
    state: currentState,
    async update({ enabled: nextEnabled, managed: nextManaged }) {
      if (disposed) return currentState();
      const changed = !initialized || enabled !== (nextEnabled === true) || managed !== (nextManaged === true);
      initialized = true; enabled = nextEnabled === true; managed = nextManaged === true;
      if (!changed) { if (operation) await operation; return currentState(); }
      generation++; failures = 0; operation = null;
      if (!enabled || !managed || platform !== 'darwin') {
        lifetime?.abort();
        state = { phase: !enabled ? 'disabled' : managed && platform !== 'darwin' ? 'unsupported' : 'idle',
          credential: 'unknown', expiresAt: null, lastCheckedAt: null, lastRefreshedAt: null,
          lastRefreshMethod: null, lastError: null, nextAttemptAt: null };
      } else { resetLifetime(); commit(generation, { phase: 'inspecting', lastError: null, nextAttemptAt: null }); }
      schedule();
      if (enabled && managed && platform === 'darwin') return await reconcile();
      return currentState();
    },
    async beforeSsh(profile, signal) {
      if (signal?.aborted) throw failure('ssh_cancelled', 'SSH operation cancelled');
      if (disposed || profile?.authMethod !== 'kerberos' || !enabled || !managed || platform !== 'darwin') return currentState();
      const stale = !state.lastCheckedAt || now() - Date.parse(state.lastCheckedAt) >= intervalMs;
      const nearExpiry = !state.expiresAt || Date.parse(state.expiresAt) - now() <= refreshWindowMs;
      if (stale || nearExpiry) return await waitFor(signal);
      if (signal?.aborted) throw failure('ssh_cancelled', 'SSH operation cancelled');
      return currentState();
    },
    dispose() {
      if (disposed) return;
      disposed = true; generation++; clearIntervalFn(timer); timer = null; lifetime?.abort(); operation = null;
      state = { ...state, phase: 'disabled', nextAttemptAt: null };
    }
  };
}
