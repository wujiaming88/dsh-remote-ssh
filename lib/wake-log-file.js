/** Bounded, best-effort copy of Host wake diagnostics. Called only with preformatted,
 * redacted lines from the wake tracer, never request or event objects. No disk work
 * runs on the request path. A full queue drops new diagnostics, never a wake. */
import { constants } from 'node:fs';
import { open, rename } from 'node:fs/promises';
import { join } from 'node:path';

export function createWakeLogFile(stateDir, { maxBytes = 256 * 1024, maxPending = 256 } = {}) {
  const file = join(stateDir, 'wake.log');
  const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  let tail = Promise.resolve(), pending = 0;
  async function append(text) {
    const handle = await open(file, flags, 0o600);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077)) return;
      if (stat.size + Buffer.byteLength(text) <= maxBytes) { await handle.writeFile(text); return; }
    } finally { await handle.close(); }
    await rename(file, file + '.1');
    // Exclusive creation: if anything else put a file here, leave it alone.
    const next = await open(file, flags | constants.O_EXCL, 0o600);
    try { await next.writeFile(text); } finally { await next.close(); }
  }
  function writeLine(line) {
    if (pending >= maxPending || typeof line !== 'string' || !line.startsWith('[remote-wake]') || line.length > 2048 || /[\r\n]/.test(line)) return;
    const text = new Date().toISOString() + ' ' + line + '\n';
    if (Buffer.byteLength(text) > maxBytes) return;
    pending++;
    tail = tail.then(() => append(text)).catch(() => {}).finally(() => { pending--; });
  }
  writeLine.flush = () => tail;
  return writeLine;
}
