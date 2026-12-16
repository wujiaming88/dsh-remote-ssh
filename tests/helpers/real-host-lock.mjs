// Real-host tests of different files run as different processes against one host (the full gate runs four files at a
// time). Tests of different Agents take different locks and run at once: each starts its own Agent, in its own
// directories, and the two the gate runs by default (Claude and Codex) were measured to pass together. A test takes one
// lock for each Agent it runs, and a test of the host itself — its SSH connections or its capacity, which another
// test's traffic would change — takes every Agent's lock as well. A test that has to wait has that wait added to its
// own limit, so the limit still measures the work. A lock left behind by a process that was killed is taken over
// after `STALE_MS`.
import { mkdir, rmdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const lockPath = key => join(tmpdir(), `dsh-remote-ssh-real-host-${key}.lock`);
const STALE_MS = 45 * 60 * 1000;
/** How long a test may wait for its locks before its own limit starts; a wrapper that waits for such a test adds it to its own limit. */
export const REAL_HOST_LOCK_WAIT_MS = STALE_MS;
/** Every Agent a real-host test can name; a test of the host itself locks them all. */
// `DSH_REAL_HOST_LOCK=host` gives every test every lock, as all of them had before 3.0.0-rc.166: for the run before a
// release, which asks all five Agents. With the five at once on one host, two cases ran out of time there (the Claude
// turn of the latency test and the scale test, 2026-12-17), where the two of a default gate pass together.
export const REAL_HOST_LOCK_SHARED = process.env.DSH_REAL_HOST_LOCK === 'host';
export const REAL_HOST_AGENT_KEYS = Object.freeze(['claude', 'codex', 'hermes', 'pi', 'traecli']);
/** The keys a test takes: the Agents it names, or every Agent's for a test of the host itself. */
export const realHostKeys = (...agents) => (REAL_HOST_LOCK_SHARED || !agents.length ? [...REAL_HOST_AGENT_KEYS] : [...new Set(agents)]).sort();

async function takeLock(path, limitMs) {
  const until = Date.now() + limitMs;
  for (;;) {
    try { await mkdir(path); return; }
    catch (failure) {
      if (failure?.code !== 'EEXIST') throw failure;
      const age = await stat(path).then(info => Date.now() - info.mtimeMs, () => Infinity);
      if (age > STALE_MS) { await rmdir(path).catch(() => {}); continue; }
      if (Date.now() > until) throw new Error(`another real-host test has held ${path} for more than ${Math.round(limitMs / 60000)} minutes`);
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
}

/** Runs `run` once no other real-host test holds a lock it needs; refuses after `limitMs` of waiting rather than queuing forever. */
export async function withRealHostLock(run, { limitMs = STALE_MS, keys = realHostKeys() } = {}) {
  // One order for every test, so that two tests that take several locks cannot wait on each other.
  const wanted = [...new Set(keys)].sort(), held = [];
  try {
    // Each lock waited for from the start of the wait would multiply the budget; one budget covers them all.
    const begun = Date.now();
    for (const key of wanted) { await takeLock(lockPath(key), Math.max(0, limitMs - (Date.now() - begun))); held.push(key); }
    return await run();
  } finally { for (const key of held) await rmdir(lockPath(key)).catch(() => {}); }
}

/** `test` for one real-host file: every test holds the locks of the Agents it names (none, for the host itself) while it runs, and its limit grows by the wait budget. */
export function realHostTest(nodeTest, { waitBudgetMs = STALE_MS, keys = realHostKeys() } = {}) {
  return (name, options, body) => {
    const timed = typeof options === 'object' && options !== null;
    const limit = timed ? options.timeout : undefined;
    return nodeTest(name, timed ? { ...options, timeout: limit > 0 ? limit + waitBudgetMs : undefined } : options,
      t => withRealHostLock(() => (timed ? body : options)(t), { keys }));
  };
}
