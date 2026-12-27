import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { indexPath, loadRecordSync, readJsonSync, v4Root } from '../../lib/metadata-store.js';

// Read only files, never open the live profile as an AcpStore or RollingNdjsonJournal: even a read can recover a seal.
function journal(source, id) {
  const name = Buffer.from(id).toString('hex') + '.ndjson';
  const path = join(source + '.events', name), directory = path + '.segments';
  const manifest = readJsonSync(join(directory, 'index.json'));
  const rawSize = file => statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  const base = manifest?.sealedBase ? 0 : rawSize(path);
  const hot = manifest?.legacyMode && !manifest.sealedHot ? rawSize(join(directory, 'hot.ndjson')) : 0;
  const blocks = [...(base ? [] : manifest?.baseBlocks ?? []), ...(manifest?.blocks ?? [])];
  return { id, name, path, directory, manifest, bytes: base + hot + blocks.reduce((sum, block) => sum + block.rawBytes, 0) };
}

/** Copy only one ledger into the test-owned directory. No real conversation contents are logged. */
export function copyLargestJournal(source, destination) {
  const root = v4Root(source), index = readJsonSync(indexPath(root));
  const legacy = index ? null : readJsonSync(source);
  if (!index && !legacy) return null;
  const sessions = index?.sessions ?? legacy.sessions;
  const ids = Array.isArray(sessions) ? sessions.map(record => record.id) : Object.keys(sessions);
  let best;
  for (const id of ids) {
    const candidate = journal(source, id);
    if (!best || candidate.bytes > best.bytes) best = candidate;
  }
  assert.ok(best && best.bytes > 50 * 1024 * 1024, 'a real journal larger than 50 MiB');
  const { id, name, path, directory, manifest, bytes } = best;
  const record = index ? loadRecordSync(root, id) : Array.isArray(sessions) ? sessions.find(row => row.id === id) : sessions[id];
  assert.equal(record?.id, id);
  const target = join(destination + '.events', name);
  mkdirSync(dirname(target), { mode: 0o700, recursive: true });
  if (existsSync(path)) copyFileSync(path, target);
  if (manifest) {
    const dest = target + '.segments';
    mkdirSync(dest, { mode: 0o700 });
    for (const { file } of [...manifest.baseBlocks, ...manifest.blocks]) {
      assert.match(file, /^[\w.-]+\.ndjson\.gz$/);
      copyFileSync(join(directory, file), join(dest, file));
    }
    if (manifest.legacyMode && existsSync(join(directory, 'hot.ndjson'))) copyFileSync(join(directory, 'hot.ndjson'), join(dest, 'hot.ndjson'));
    writeFileSync(join(dest, 'index.json'), JSON.stringify(manifest), { mode: 0o600 });
    assert.deepEqual(readJsonSync(join(directory, 'index.json')), manifest, 'source journal rolled during copy; retry');
  }
  return { record, bytes, blocks: (manifest?.baseBlocks.length ?? 0) + (manifest?.blocks.length ?? 0) };
}
