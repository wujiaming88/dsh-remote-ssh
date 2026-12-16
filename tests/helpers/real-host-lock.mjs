// Real-host tests of different files run as different processes against one host. Started together (the full gate
// runs four files at a time), five Agents and a sleeping owner compete for the same machine: turns exceed their
// limits and a replay that should have arrived has not yet. Each real-host test therefore holds one lock for the
// host while it runs; a test that has to wait has that wait added to its own limit, so the limit still measures the
// work. A lock left behind by a process that was killed is taken over after `STALE_MS`.
import { mkdir, rmdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const LOCK = join(tmpdir(), 'dsh-remote-ssh-real-host.lock');
const STALE_MS = 45 * 60 * 1000;
/** How long a test may wait for the host before its own limit starts; a wrapper that waits for such a test adds it to its own limit. */
export const REAL_HOST_LOCK_WAIT_MS = STALE_MS;

/** Runs `run` once no other real-host test holds the host; refuses after `limitMs` of waiting rather than queuing forever. */
export async function withRealHostLock(run, { limitMs = STALE_MS } = {}) {
  const until = Date.now() + limitMs;
  for (;;) {
    try { await mkdir(LOCK); break; }
    catch (failure) {
      if (failure?.code !== 'EEXIST') throw failure;
      const age = await stat(LOCK).then(info => Date.now() - info.mtimeMs, () => Infinity);
      if (age > STALE_MS) { await rmdir(LOCK).catch(() => {}); continue; }
      if (Date.now() > until) throw new Error(`another real-host test has held ${LOCK} for more than ${Math.round(limitMs / 60000)} minutes`);
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
  try { return await run(); } finally { await rmdir(LOCK).catch(() => {}); }
}

/** `test` for one real-host file: every test holds the host while it runs, and its limit grows by the wait budget. */
export function realHostTest(nodeTest, { waitBudgetMs = STALE_MS } = {}) {
  return (name, options, body) => {
    const timed = typeof options === 'object' && options !== null;
    const limit = timed ? options.timeout : undefined;
    return nodeTest(name, timed ? { ...options, timeout: limit > 0 ? limit + waitBudgetMs : undefined } : options,
      t => withRealHostLock(() => (timed ? body : options)(t)));
  };
}
