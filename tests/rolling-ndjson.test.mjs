import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_ROLLING_BLOCK_BYTES, RollingNdjsonJournal } from '../lib/rolling-ndjson.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-rolling-ndjson-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function inspectBlock(raw) {
  const result = { eventCount: 0 };
  for (const line of raw.toString('utf8').split('\n')) {
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (!event || typeof event !== 'object') continue;
    result.eventCount++;
    if (Number.isSafeInteger(event.seq)) {
      if (result.firstSeq == null) result.firstSeq = event.seq;
      result.lastSeq = event.seq;
    }
    if (Number.isFinite(event.ts)) {
      if (result.firstTs == null) result.firstTs = event.ts;
      result.lastTs = event.ts;
    }
  }
  return result;
}

const record = (seq, text = `event-${seq}`) => JSON.stringify({ seq, ts: seq * 10, text }) + '\n';
const readAll = journal => Buffer.concat(journal.segments().map(segment => journal.readSegment(segment))).toString('utf8');

test('rolling journal preserves exact bytes and block indexes across multiple gzip blocks', t => {
  const dir = fixture(t), path = join(dir, 'events.ndjson');
  const journal = new RollingNdjsonJournal({ path, blockBytes: 80, maxSealBytes: 256, inspectBlock });
  const writes = ['\n' + record(1), record(2, '你好🙂'.repeat(12)), '{broken\n', '\n' + record(3), record(4)];
  for (const value of writes) journal.append(value);
  journal.seal();

  const segments = journal.segments();
  assert.ok(segments.length >= 3);
  assert.ok(segments.every(segment => segment.compressed));
  assert.equal(readAll(journal), writes.join(''));
  const indexed = segments.filter(segment => segment.eventCount);
  assert.equal(indexed.reduce((sum, segment) => sum + segment.eventCount, 0), 4);
  assert.equal(indexed[0].firstSeq, 1);
  assert.equal(indexed.at(-1).lastSeq, 4);
  assert.equal(indexed[0].firstTs, 10);
  assert.equal(indexed.at(-1).lastTs, 40);
  assert.ok(journal.retainedBytes() > 0);
  assert.equal(new RollingNdjsonJournal({ path: join(dir, 'default.ndjson') }).blockBytes, DEFAULT_ROLLING_BLOCK_BYTES);
  assert.equal(DEFAULT_ROLLING_BLOCK_BYTES, 256 * 1024);

  journal.remove();
  assert.equal(existsSync(path), false);
  assert.equal(existsSync(path + '.segments'), false);
});

test('explicit legacy compaction admits concurrent hot writes before publishing the compressed base', async t => {
  const dir = fixture(t), path = join(dir, 'resume-legacy.ndjson');
  const original = Array.from({ length: 8 }, (_, index) => record(index + 1, 'legacy-' + 'x'.repeat(40))).join('');
  writeFileSync(path, original);
  const journal = new RollingNdjsonJournal({ path, blockBytes: 128, maxSealBytes: 256, inspectBlock });
  const compacting = journal.compactBase();
  journal.append(record(9, 'new-hot-event'));
  const result = await compacting;
  assert.ok(result.compressed >= 2);
  assert.equal(readAll(journal), original + record(9, 'new-hot-event'));
  assert.equal(statSync(path).size, 0);
  assert.equal(journal.activePath, journal.hotPath);
  assert.ok(journal.segments().some(segment => segment.role === 'base' && segment.compressed));
});

test('legacy compaction publishes bounded long records without waiting for more input', async t => {
  const dir = fixture(t), path = join(dir, 'long-legacy-record.ndjson'), original = record(1, 'x'.repeat(300000));
  writeFileSync(path, original);
  const journal = new RollingNdjsonJournal({ path, blockBytes: 128 * 1024, maxSealBytes: 256 * 1024, inspectBlock });
  await journal.compactBase();
  assert.equal(readAll(journal), original);
  assert.equal(statSync(path).size, 0);
});

test('legacy compaction rejects an unterminated oversized record without buffering or rewriting it', async t => {
  const dir = fixture(t), path = join(dir, 'oversized-legacy.ndjson');
  const oversized = Buffer.alloc(17 * 1024 * 1024, 120);
  writeFileSync(path, oversized);
  const journal = new RollingNdjsonJournal({ path, blockBytes: 128 * 1024, maxSealBytes: 256 * 1024, inspectBlock });
  await assert.rejects(journal.compactBase(), { code: 'journal_record_too_large' });
  assert.equal(statSync(path).size, oversized.length);
  const manifest = JSON.parse(readFileSync(journal.manifestPath, 'utf8'));
  assert.equal(manifest.legacyMode, true);
  assert.deepEqual(manifest.baseBlocks, []);
  assert.equal(journal.segments()[0].rawBytes, oversized.length);
});

test('remove cancels an in-flight legacy compaction without recreating deleted files', async t => {
  const dir = fixture(t), path = join(dir, 'remove-during-compaction.ndjson');
  writeFileSync(path, Array.from({ length: 200 }, (_, index) => record(index + 1, 'x'.repeat(60))).join(''));
  const journal = new RollingNdjsonJournal({ path, blockBytes: 128, maxSealBytes: 256, inspectBlock });
  const compacting = journal.compactBase();
  await new Promise(resolve => setImmediate(resolve));
  journal.remove();
  const result = await compacting;
  assert.equal(result.cancelled, true);
  assert.equal(existsSync(path), false);
  assert.equal(existsSync(path + '.segments'), false);
});

test('reload finishes sealedBase and sealedHot crash states without duplicate bytes', t => {
  const dir = fixture(t);
  const basePath = join(dir, 'base.ndjson');
  const base = new RollingNdjsonJournal({ path: basePath, blockBytes: 64, maxSealBytes: 128, inspectBlock });
  base.append(record(1));
  base.seal();
  const sealedBase = base.segments().find(segment => segment.compressed);
  const baseBytes = base.readSegment(sealedBase).toString('utf8');
  writeFileSync(basePath, baseBytes);
  let manifest = JSON.parse(readFileSync(base.manifestPath, 'utf8'));
  manifest.sealedBase = true;
  writeFileSync(base.manifestPath, JSON.stringify(manifest));

  const recoveredBase = new RollingNdjsonJournal({ path: basePath, blockBytes: 64, maxSealBytes: 128, inspectBlock });
  assert.equal(readAll(recoveredBase), baseBytes);
  assert.equal(statSync(basePath).size, 0);
  assert.equal(JSON.parse(readFileSync(base.manifestPath, 'utf8')).sealedBase, false);

  const hotPath = join(dir, 'hot.ndjson');
  const oldBytes = record(1, 'old-base') + record(2, 'x'.repeat(150));
  const hotBytes = '\n' + record(3, 'new-hot');
  writeFileSync(hotPath, oldBytes);
  const hot = new RollingNdjsonJournal({ path: hotPath, blockBytes: 64, maxSealBytes: 128, inspectBlock });
  hot.append(hotBytes);
  assert.equal(hot.activePath, hot.hotPath);
  hot.seal();
  writeFileSync(hot.hotPath, hotBytes);
  manifest = JSON.parse(readFileSync(hot.manifestPath, 'utf8'));
  manifest.sealedHot = true;
  writeFileSync(hot.manifestPath, JSON.stringify(manifest));

  const recoveredHot = new RollingNdjsonJournal({ path: hotPath, blockBytes: 64, maxSealBytes: 128, inspectBlock });
  assert.equal(readAll(recoveredHot), oldBytes + hotBytes);
  assert.equal(readFileSync(hotPath, 'utf8'), oldBytes);
  assert.equal(statSync(hot.hotPath).size, 0);
  assert.equal(JSON.parse(readFileSync(hot.manifestPath, 'utf8')).sealedHot, false);
});
