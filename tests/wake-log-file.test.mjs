import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWakeLogFile } from '../lib/wake-log-file.js';

async function world(t, options) {
  const dir = await mkdtemp(join(tmpdir(), 'wake-log-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, log: createWakeLogFile(dir, options), file: join(dir, 'wake.log') };
}

test('only single-line diagnostics are queued; writes are ordered, private and timestamped', async t => {
  const { log, file } = await world(t);
  for (const bad of [null, 'unrelated', '[remote-wake]\nforged', '[remote-wake]' + 'x'.repeat(2050)]) log(bad);
  log('[remote-wake] one'); log('[remote-wake] two'); await log.flush();
  const lines = (await readFile(file, 'utf8')).trimEnd().split('\n');
  assert.equal(lines.length, 2);
  for (const [i, word] of ['one', 'two'].entries()) { assert.ok(Number.isFinite(Date.parse(lines[i].split(' ')[0]))); assert.ok(lines[i].endsWith('[remote-wake] ' + word)); }
  assert.equal((await stat(file)).mode & 0o777, 0o600);
});
test('rotation retains just the previous file; queue and on-disk bytes are bounded', async t => {
  const { log, file } = await world(t, { maxBytes: 60, maxPending: 1 });
  log('[remote-wake] ' + '界'.repeat(20)); await log.flush(); await assert.rejects(stat(file), { code: 'ENOENT' });
  for (const v of ['one','two','three']) { log('[remote-wake] ' + v); log('[remote-wake] overflow'); await log.flush(); }
  assert.match(await readFile(file, 'utf8'), /three\n$/); assert.match(await readFile(file + '.1', 'utf8'), /two\n$/);
  await assert.rejects(stat(file + '.2'), { code: 'ENOENT' });
});
test('unsafe files and filesystem failures never change the wake or disable the next write', async t => {
  const { dir, log, file } = await world(t);
  const other = join(dir, 'other'); await writeFile(other, 'untouched'); await symlink(other, file);
  log('[remote-wake] skipped'); await log.flush(); assert.equal(await readFile(other, 'utf8'), 'untouched');
  await rm(file); await writeFile(file, 'private?'); await (await import('node:fs/promises')).chmod(file, 0o644);
  log('[remote-wake] skipped'); await log.flush(); assert.equal(await readFile(file, 'utf8'), 'private?');
  await rm(file); log('[remote-wake] ok'); await log.flush(); assert.match(await readFile(file, 'utf8'), /ok\n$/);
});
