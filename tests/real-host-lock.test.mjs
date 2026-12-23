import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, utimesSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withRealHostLock, realHostTest, realHostKeys, REAL_HOST_AGENT_KEYS, REAL_HOST_LOCK_SHARED } from './helpers/real-host-lock.mjs';

// The lock is one file-system entry per key under the temporary directory; a test takes its own, and never another's.
// The full gate runs real-host files at the same time; those share Agent locks across processes. Keep the locks this
// file makes and removes under its own keys so it cannot clean a live test's lock or have its fixture cleaned by one.
const unit = key => 'unit-' + key;
// These unit tests of the lock rules keep their own named keys in both modes: under DSH_REAL_HOST_LOCK=host the helper
// gives a real host test all five, which would make the independent-Agent cases here wait for one another. Host-lock
// mode is asserted separately below. Without it, these are the same keys realHostKeys names (sorted, all five for none).
const unitKeys = (...agents) => [...new Set(agents.length ? agents : REAL_HOST_AGENT_KEYS)].sort().map(unit);
const lockPath = key => join(tmpdir(), `dsh-remote-ssh-real-host-${key}.lock`);
const clean = () => { for (const key of REAL_HOST_AGENT_KEYS) rmSync(lockPath(unit(key)), { recursive: true, force: true }); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Polls are two seconds apart (the helper's own interval): a waiter that is told so sees a release within that time.
const RELEASE_NOTICE_MS = 2500;
test.beforeEach(clean); test.afterEach(clean);

test('tests of different Agents hold different locks and run at once; tests of one Agent wait for each other', async () => {
  const order = [];
  let release = () => {};
  const held = new Promise(resolve => { release = resolve; });
  const first = withRealHostLock(async () => { order.push('claude:first'); await held; order.push('claude:first:done'); }, { keys: unitKeys('claude') });
  await sleep(50);
  const other = withRealHostLock(async () => { order.push('codex'); }, { keys: unitKeys('codex') });
  await other;
  assert.deepEqual(order, ['claude:first', 'codex'], 'the Codex test ran while the Claude test held its lock');
  const sameAgent = withRealHostLock(async () => { order.push('claude:second'); }, { keys: unitKeys('claude') });
  await sleep(RELEASE_NOTICE_MS);
  assert.deepEqual(order, ['claude:first', 'codex'], 'a second Claude test waits for the first');
  release(); await first; await sameAgent;
  assert.deepEqual(order, ['claude:first', 'codex', 'claude:first:done', 'claude:second']);
  assert.equal(existsSync(lockPath(unit('claude'))), false, 'and leaves no lock behind');
});

test('a test of the host itself holds every Agent\'s lock, and a test of several Agents holds one for each', async () => {
  let release = () => {};
  const held = new Promise(resolve => { release = resolve; });
  const pi = withRealHostLock(() => held, { keys: unitKeys('pi') });
  await sleep(50);
  assert.equal(existsSync(lockPath(unit('pi'))), true);
  const host = withRealHostLock(async () => 'host', { keys: unitKeys() });
  const settled = await Promise.race([host.then(() => 'ran', () => 'failed'), sleep(RELEASE_NOTICE_MS).then(() => 'waiting')]);
  assert.equal(settled, 'waiting', 'a test of the host waits for a test of any Agent');
  release(); await pi; assert.equal(await host, 'host');
  // Several Agents at once: taken in one order whatever the caller's, so two such tests cannot wait on each other.
  assert.deepEqual(realHostKeys('pi', 'claude', 'pi'), REAL_HOST_LOCK_SHARED ? [...REAL_HOST_AGENT_KEYS] : ['claude', 'pi']);
  assert.deepEqual(realHostKeys(), [...REAL_HOST_AGENT_KEYS]);
  const several = withRealHostLock(async () => { for (const key of ['claude', 'pi']) assert.equal(existsSync(lockPath(unit(key))), true, key); return 'several'; }, { keys: unitKeys('pi', 'claude') });
  assert.equal(await several, 'several');
});

test('a lock left by a killed process is taken over once it is stale, and one that is fresh is waited for', async () => {
  mkdirSync(lockPath(unit('codex')));
  const stale = new Date(Date.now() - 46 * 60 * 1000);
  utimesSync(lockPath(unit('codex')), stale, stale);
  assert.equal(await withRealHostLock(async () => 'taken', { keys: unitKeys('codex') }), 'taken');
  assert.equal(existsSync(lockPath(unit('codex'))), false, 'the stale lock is released with the test');
  mkdirSync(lockPath(unit('codex')));
  await assert.rejects(withRealHostLock(async () => 'never', { keys: unitKeys('codex'), limitMs: 100 }), /another real-host test has held/);
  assert.equal(existsSync(lockPath(unit('codex'))), true, 'a lock that is waited for and not obtained is not removed');
});

test('realHostTest gives a test the keys it names and grows its limit by the wait budget', async () => {
  const registered = [];
  const nodeTest = (name, options, body) => { registered.push({ name, options, body }); };
  const wrapped = realHostTest(nodeTest, { waitBudgetMs: 1000, keys: unitKeys('hermes') });
  wrapped('named', { timeout: 5000 }, async () => 'ran');
  assert.equal(registered[0].options.timeout, 6000);
  assert.equal(await registered[0].body({}), 'ran');
  assert.equal(existsSync(lockPath(unit('hermes'))), false);
  realHostTest(nodeTest, { keys: unitKeys() })('default', () => 'untimed');
  assert.equal(typeof registered[1].options, 'function', 'an untimed test is registered as it was given');
  assert.equal(await registered[1].body({}), 'untimed');
});

test('DSH_REAL_HOST_LOCK=host gives every test every Agent\'s lock, as they all had before two ran at once', async () => {
  const { execFileSync } = await import('node:child_process');
  const read = env => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
    "import('./real-host-lock.mjs').then(m => console.log(JSON.stringify([m.realHostKeys('claude'), m.REAL_HOST_LOCK_SHARED])))"],
    { env: { ...process.env, DSH_REAL_HOST_LOCK: '', ...env }, cwd: join(import.meta.dirname, 'helpers'), encoding: 'utf8' }));
  assert.deepEqual(read({}), [['claude'], false], 'by default a test holds its own Agent\'s lock alone');
  assert.deepEqual(read({ DSH_REAL_HOST_LOCK: 'host' }), [[...REAL_HOST_AGENT_KEYS], true], 'named, every test waits for every Agent');
});
