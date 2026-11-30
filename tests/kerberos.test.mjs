import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { parseAppleKlist, parseAppleKlistTime, createKerberosCredentialManager, runKerberosCommand } from '../lib/kerberos.js';

const NOW = Date.parse('2026-11-30T08:00:00Z');
const PRINCIPAL = 'fixture@EXAMPLE.COM';
const profile = { authMethod: 'kerberos' };
const pad = value => String(value).padStart(2, '0');
function stamp(value) {
  const d = new Date(value);
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}
function status({ offset = 3600000, flags = 'FPRIA', principal = PRINCIPAL, ticket = true, expiry } = {}) {
  const service = `krbtgt/EXAMPLE.COM@EXAMPLE.COM`;
  return JSON.stringify({ version: 0, cache: 'API:DO-NOT-EXPOSE', principal, tickets: [
    { Principal: 'krbtgt/OTHER.REALM@OTHER.REALM', Issued: stamp(NOW - 1000), Expires: stamp(NOW + 7200000), Flags: 'FPRIA' },
    ...(ticket ? [{ Principal: service, Issued: stamp(NOW - 1000), Expires: stamp(expiry ?? NOW + offset), Flags: flags }] : []),
    { Principal: 'host/example.invalid@EXAMPLE.COM', Issued: stamp(NOW - 1000), Expires: stamp(NOW + 3600000), Flags: 'F' }
  ] });
}
function result(stdout = '', code = 0, stderr = '', extra = {}) { return { code, stdout, stderr, ...extra }; }
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function harness(t, responses = [], options = {}) {
  let clock = options.now ?? NOW;
  const calls = [], logs = [];
  const manager = createKerberosCredentialManager({ platform: 'darwin', now: () => clock, refreshWindowMs: 300000,
    minimumRemainingMs: 60000, intervalMs: 60000, logger: { warn: (...args) => logs.push(args) },
    runCommand: async (command, args, opts) => {
      calls.push({ command, args, opts });
      assert.ok(responses.length, 'unexpected Kerberos command');
      const next = responses.shift();
      return typeof next === 'function' ? next({ command, args, opts }) : next;
    }, ...options });
  t.after(() => manager.dispose());
  return { manager, calls, logs, now: () => clock, setNow: value => { clock = value; } };
}
const enable = manager => manager.update({ enabled: true, managed: true });

test('Apple klist parser uses local timestamps and only the default realm TGT', () => {
  const parsed = parseAppleKlist(status());
  assert.equal(parsed.principal, PRINCIPAL);
  assert.equal(parsed.ticket.expiresAt, NOW + 3600000);
  assert.equal(parsed.ticket.issuedAt, NOW - 1000);
  assert.equal(parsed.ticket.renewable, true);
  assert.equal(parseAppleKlist(status({ ticket: false })).ticket, null);
  assert.equal(parseAppleKlist(status({ principal: '' })).ticket, null);
  assert.equal(parseAppleKlistTime('bad'), null);
  assert.throws(() => parseAppleKlist('{'), SyntaxError);
  assert.throws(() => parseAppleKlist('{}'), { code: 'kerberos_status_invalid' });
  assert.throws(() => parseAppleKlist(JSON.stringify({ principal: PRINCIPAL, tickets: [{ Principal: 'krbtgt/EXAMPLE.COM@EXAMPLE.COM', Expires: 'bad' }] })), { code: 'kerberos_status_invalid' });
});

test('disabled, key-only, unmanaged and unsupported modes execute no Kerberos commands', async t => {
  const { manager, calls } = harness(t);
  assert.equal((await manager.update({ enabled: false, managed: true })).phase, 'disabled');
  await manager.beforeSsh(profile);
  assert.equal((await manager.update({ enabled: true, managed: false })).phase, 'idle');
  await manager.beforeSsh(profile);
  await manager.beforeSsh({ authMethod: 'key' });
  assert.equal(calls.length, 0);
  const unsupported = harness(t, [], { platform: 'linux' });
  assert.equal((await unsupported.manager.update({ enabled: true, managed: true })).phase, 'unsupported');
  await unsupported.manager.beforeSsh(profile);
  assert.equal(unsupported.calls.length, 0);
});

test('a valid ticket outside the refresh window is inspection-only and redacted', async t => {
  const { manager, calls } = harness(t, [result(status())]);
  const state = await enable(manager);
  assert.equal(state.credential, 'valid'); assert.equal(state.phase, 'idle'); assert.equal(state.lastError, null);
  assert.equal(state.lastRefreshedAt, null); assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, ['--json', '-f']);
  assert.ok(!JSON.stringify(state).includes(PRINCIPAL)); assert.ok(!JSON.stringify(state).includes('DO-NOT-EXPOSE'));
  await manager.beforeSsh(profile);
  assert.equal(calls.length, 1);
});

test('near-expiry renewable TGT renews and verifies an advanced expiry', async t => {
  const { manager, calls } = harness(t, [result(status({ offset: 120000 })), result(), result(status({ offset: 86400000 }))]);
  const state = await enable(manager);
  assert.equal(state.credential, 'valid'); assert.equal(state.lastRefreshMethod, 'renew'); assert.equal(state.lastError, null);
  assert.ok(Date.parse(state.expiresAt) > NOW + 86000000); assert.ok(Date.parse(state.lastRefreshedAt) >= NOW);
  assert.deepEqual(calls.map(call => call.args), [['--json', '-f'], ['--renew'], ['--json', '-f']]);
  assert.ok(calls.every(call => call.command === '/usr/bin/klist' || call.command === '/usr/bin/kinit'));
});

test('nonrenewable and expired tickets use existing Keychain without passwords or fixed lifetimes', async t => {
  const first = harness(t, [result(status({ offset: 120000, flags: 'FPA' })), result(), result(status({ offset: 86400000 }))]);
  assert.equal((await enable(first.manager)).lastRefreshMethod, 'keychain');
  assert.deepEqual(first.calls[1].args, ['--keychain', '--renewable', PRINCIPAL]);
  const second = harness(t, [result(status({ offset: -120000, flags: 'FPRIA' })), result(), result(status({ offset: 86400000 }))]);
  assert.equal((await enable(second.manager)).lastRefreshMethod, 'keychain');
  assert.equal(second.calls.some(call => call.args.includes('--renew')), false);
  for (const call of [...first.calls, ...second.calls]) assert.ok(!call.args.some(arg => /password|lifetime=|renewable-life=/.test(arg)));
});

test('renewal-limit and not-renewable failures permit Keychain fallback', async t => {
  const { manager, calls } = harness(t, [result(status({ offset: 120000 })), result('', 1, 'TICKET NOT RENEWABLE'), result(), result(status({ offset: 86400000 }))]);
  const state = await enable(manager);
  assert.equal(state.lastRefreshMethod, 'keychain'); assert.equal(state.lastError, null);
  assert.deepEqual(calls[2].args.slice(0, 2), ['--keychain', '--renewable']);
});

test('unknown KDC renewal failure does not immediately reacquire and backs off', async t => {
  const { manager, calls, setNow } = harness(t, [result(status({ offset: 120000 })), result('', 1, 'Cannot contact KDC'), result(status())]);
  const state = await enable(manager);
  assert.equal(state.lastError.code, 'kerberos_refresh_failed'); assert.equal(state.credential, 'valid');
  assert.equal(calls.length, 2); assert.ok(Date.parse(state.nextAttemptAt) > NOW);
  await manager.beforeSsh(profile); assert.equal(calls.length, 2);
  setNow(NOW + 61000); await manager.beforeSsh(profile); assert.equal(calls.length, 3);
});

test('missing Keychain reports authentication_required without exposing diagnostics', async t => {
  const { manager, logs } = harness(t, [result(status({ offset: 120000, flags: 'FPA' })), result('', 1, `${PRINCIPAL}'s password: failed to read password`)]);
  const state = await enable(manager);
  assert.equal(state.lastError.code, 'kerberos_authentication_required'); assert.equal(state.credential, 'valid');
  assert.ok(Date.parse(state.expiresAt) > NOW); assert.equal(state.lastRefreshedAt, null);
  assert.ok(!JSON.stringify(state).includes(PRINCIPAL)); assert.ok(!JSON.stringify(logs).includes(PRINCIPAL)); assert.ok(!JSON.stringify(logs).includes('password'));
});

test('missing principal, missing cache and malformed status remain distinct', async t => {
  const noPrincipal = harness(t, [result(status({ principal: '', ticket: false }))]);
  const missing = await enable(noPrincipal.manager);
  assert.equal(missing.credential, 'missing'); assert.equal(missing.lastError.code, 'kerberos_authentication_required');
  const noCache = harness(t, [result('', 1, 'No credentials cache found')]);
  assert.equal((await enable(noCache.manager)).lastError.code, 'kerberos_authentication_required');
  const malformed = harness(t, [result('{not-json')]);
  const invalid = await enable(malformed.manager);
  assert.equal(invalid.lastError.code, 'kerberos_status_invalid'); assert.equal(invalid.credential, 'unknown');
});

test('tool absence, inspection timeout and generic inspection failures are operational', async t => {
  const absent = harness(t, [result('', 127, 'secret raw output', { spawnFailed: true })]);
  assert.equal((await enable(absent.manager)).lastError.code, 'kerberos_tool_unavailable');
  const timeout = harness(t, [result('', null, '', { timedOut: true })]);
  assert.equal((await enable(timeout.manager)).lastError.code, 'kerberos_maintenance_timeout');
  const failure = harness(t, [result('', 1, 'KDC unavailable')]);
  assert.equal((await enable(failure.manager)).lastError.code, 'kerberos_refresh_failed');
});

test('zero exit without verified expiry progress is never reported as refreshed', async t => {
  const unchanged = harness(t, [result(status({ offset: 120000 })), result(), result(status({ offset: 120000 }))]);
  const state = await enable(unchanged.manager);
  assert.equal(state.lastError.code, 'kerberos_refresh_unconfirmed'); assert.equal(state.lastRefreshedAt, null);
  const short = harness(t, [result(status({ offset: 120000 })), result(), result(status({ offset: 30000 }))]);
  assert.equal((await enable(short.manager)).lastError.code, 'kerberos_refresh_unconfirmed');
  const missing = harness(t, [result(status({ offset: 120000 })), result(), result(status({ ticket: false }))]);
  assert.equal((await enable(missing.manager)).lastError.code, 'kerberos_refresh_unconfirmed');
  const inspectFailed = harness(t, [result(status({ offset: 120000 })), result(), result('', 1, 'KDC unavailable')]);
  assert.equal((await enable(inspectFailed.manager)).lastError.code, 'kerberos_refresh_unconfirmed');
  const wrongIdentity = harness(t, [result(status({ offset: 120000 })), result(), result(status({ principal: 'other@EXAMPLE.COM', offset: 86400000 }))]);
  assert.equal((await enable(wrongIdentity.manager)).lastError.code, 'kerberos_refresh_unconfirmed');
});

test('concurrent SSH callers share one reconcile and cancellation does not kill the shared operation', async t => {
  const gate = deferred();
  const { manager, calls } = harness(t, [() => gate.promise, result(), result(status({ offset: 86400000 }))]);
  const pending = enable(manager);
  const controller = new AbortController();
  const cancelled = manager.beforeSsh(profile, controller.signal);
  controller.abort();
  await assert.rejects(cancelled, { code: 'ssh_cancelled' });
  gate.resolve(result(status({ offset: 120000 })));
  await pending;
  assert.equal(manager.state().lastRefreshMethod, 'renew'); assert.equal(calls.length, 3);
});

test('unchanged concurrent Host synchronization joins rather than wedges maintenance', async t => {
  const gate = deferred();
  const { manager, calls, setNow } = harness(t, [() => gate.promise, result(status())]);
  const initial = enable(manager);
  const duplicate = manager.update({ enabled: true, managed: true });
  const sleepOnlySync = manager.update({ enabled: true, managed: true });
  gate.resolve(result(status()));
  await Promise.all([initial, duplicate, sleepOnlySync]);
  assert.equal(manager.state().phase, 'idle'); assert.equal(manager.state().credential, 'valid'); assert.equal(calls.length, 1);
  setNow(NOW + 61000); await manager.beforeSsh(profile);
  assert.equal(calls.length, 2); assert.equal(manager.state().phase, 'idle');
});

test('disable and disposal invalidate pending updates and preserve cancellation semantics', async t => {
  const gate = deferred();
  const { manager } = harness(t, [() => gate.promise]);
  const pending = enable(manager);
  const disabled = await manager.update({ enabled: false, managed: true });
  assert.equal(disabled.phase, 'disabled');
  gate.resolve(result('', null, '', { aborted: true }));
  await pending; assert.equal(manager.state().phase, 'disabled');
  manager.dispose(); manager.dispose();
  assert.equal((await manager.update({ enabled: true, managed: true })).phase, 'disabled');
  await assert.rejects(manager.beforeSsh(profile, AbortSignal.abort()), { code: 'ssh_cancelled' });
  assert.equal((await manager.beforeSsh(profile)).phase, 'disabled');
});

test('the unrefed timer reconciles stale status and disposal clears it', async t => {
  let tick, cleared = 0;
  const timer = { unref() {} };
  const { manager, calls, setNow } = harness(t, [result(status()), result(status())], {
    setIntervalFn: callback => { tick = callback; return timer; }, clearIntervalFn: () => { cleared++; }
  });
  await enable(manager); assert.equal(typeof tick, 'function'); assert.equal(calls.length, 1);
  setNow(NOW + 61000); tick(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2); manager.dispose(); assert.ok(cleared >= 1);
});

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
  child.stdout.setEncoding = () => {}; child.stderr.setEncoding = () => {};
  child.kill = () => { queueMicrotask(() => child.emit('close', null)); };
  return child;
}

test('command runner closes stdin, bounds output and uses deterministic detached children', async () => {
  const child = fakeChild(); let launched;
  const pending = runKerberosCommand('/usr/bin/klist', ['--json'], { spawnFn: (...args) => { launched = args; return child; } });
  child.stdout.emit('data', 'x'.repeat(70000)); child.stderr.emit('data', 'secret'); child.emit('close', 0);
  const value = await pending;
  assert.equal(value.code, 0); assert.equal(value.stdout.length, 65536); assert.equal(value.stderr, 'secret');
  assert.deepEqual(launched[2].stdio, ['ignore', 'pipe', 'pipe']); assert.equal(launched[2].detached, true);
  assert.equal(launched[2].env.LC_ALL, 'C');
  const aborted = await runKerberosCommand('/usr/bin/kinit', [], { signal: AbortSignal.abort(), spawnFn: () => { throw Error('must not spawn'); } });
  assert.equal(aborted.aborted, true);
  assert.equal((await runKerberosCommand('/usr/bin/kinit', [], { spawnFn: () => { throw Error('missing'); } })).code, 127);
});

test('command runner handles spawn errors, cancellation and timeouts', async () => {
  const failed = fakeChild();
  const failure = runKerberosCommand('/usr/bin/kinit', [], { spawnFn: () => failed }); failed.emit('error', Error('missing'));
  assert.equal((await failure).spawnFailed, true);
  const cancelledChild = fakeChild(), controller = new AbortController();
  const cancelled = runKerberosCommand('/usr/bin/kinit', [], { signal: controller.signal, spawnFn: () => cancelledChild });
  controller.abort(); assert.equal((await cancelled).aborted, true);
  const timeoutChild = fakeChild();
  const timeout = await runKerberosCommand('/usr/bin/kinit', [], { timeoutMs: 5, spawnFn: () => timeoutChild });
  assert.equal(timeout.timedOut, true);
});
