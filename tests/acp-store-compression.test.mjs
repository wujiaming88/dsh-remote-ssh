import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AcpStore } from '../lib/acp-store.js';

const event = (seq, text = `event-${seq}`) => ({ eventVersion: 1, generation: 'g', seq, ts: seq * 10, type: 'text', text });
const seqs = events => events.map(event => event.seq);
const range = (first, last) => Array.from({ length: last - first + 1 }, (_, index) => first + index);
const comparable = page => {
  const { firstOffset, ...result } = page;
  return result;
};

function fixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-acp-compression-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, store: new AcpStore({ storePath: join(dir, 'store.json'), ...options }) };
}

async function collect(stream) {
  const events = [];
  for await (const event of stream) events.push(event);
  return events;
}

function snapshot(journal) {
  return journal.segments().map(segment => [segment.path, readFileSync(segment.path).toString('base64')]);
}

test('multi-block ACP journals round-trip events, torn tails, metadata and every pagination mode', t => {
  const { store } = fixture(t, { journalBlockBytes: 320, journalMaxSealBytes: 1200 });
  const id = 'blocks', expected = Array.from({ length: 90 }, (_, index) => event(index + 1, `${index + 1}-你好🙂-${'x'.repeat(index % 17)}`));
  for (const item of expected) {
    store.appendEvent(id, item);
    if (item.seq === 20) appendFileSync(store.historyPath(id), '{bad json\n');
  }
  appendFileSync(store.historyPath(id), '{"eventVersion":1,"seq":');
  const journal = store._journal(id);
  journal.seal();

  const segments = journal.segments();
  assert.ok(segments.filter(segment => segment.compressed).length >= 4);
  assert.equal(segments.reduce((sum, segment) => sum + (segment.eventCount || 0), 0), expected.length);
  assert.equal(segments[0].firstSeq, 1);
  assert.equal(segments.at(-1).lastSeq, expected.length);
  assert.equal(segments[0].firstTs, 10);
  assert.equal(segments.at(-1).lastTs, expected.length * 10);

  const complete = store.readEvents(id, { limit: 1000 });
  assert.deepEqual(complete.events, expected);
  assert.equal(complete.lastSeq, 90);
  assert.equal(complete.generation, 'g');
  assert.equal(complete.hasMore, false);

  const forward = [];
  let sinceSeq = 0, page;
  do {
    page = store.readEvents(id, { sinceSeq, limit: 7 });
    forward.push(...page.events);
    sinceSeq = page.events.at(-1)?.seq ?? sinceSeq;
  } while (page.hasMore);
  assert.deepEqual(forward, expected);

  const backward = [];
  let beforeSeq;
  do {
    page = store.readEvents(id, { tail: true, beforeSeq, limit: 8 });
    backward.unshift(...page.events);
    assert.equal(page.hasMore, false);
    assert.equal(page.hasEarlier, page.events[0]?.seq > 1);
    beforeSeq = page.oldestSeq;
  } while (beforeSeq > 1);
  assert.deepEqual(backward, expected);
  assert.equal(store.eventOffsets.get(id).has(90), true);
  assert.equal(typeof store.eventOffsets.get(id).get(90).path, 'string');

  assert.deepEqual(seqs(store.readEvents(id, { sinceSeq: 80, beforeSeq: 86, limit: 100 }).events), range(81, 85));
  const tailSince = store.readEvents(id, { tail: true, sinceSeq: 85, limit: 100 });
  assert.deepEqual(seqs(tailSince.events), range(86, 90));
  assert.equal(tailSince.hasEarlier, false);
});

test('compressed and legacy single-file layouts return identical pages and streamEvents stays read-only', async t => {
  const legacy = fixture(t, { journalBlockBytes: 4 * 1024 * 1024, journalMaxSealBytes: 4 * 1024 * 1024 }).store;
  const compressed = fixture(t, { journalBlockBytes: 400, journalMaxSealBytes: 1600 }).store;
  const id = 'parity', expected = Array.from({ length: 140 }, (_, index) => event(index + 1, `row-${index + 1}-🙂${'y'.repeat(index % 23)}`));
  for (const item of expected) {
    legacy.appendEvent(id, item);
    compressed.appendEvent(id, item);
  }
  assert.equal(legacy._journal(id).segments().length, 1);
  assert.ok(compressed._journal(id).segments().filter(segment => segment.compressed).length > 3);

  for (const options of [{ limit: 1000 }, { sinceSeq: 40, beforeSeq: 121, limit: 9 }, { sinceSeq: 125, limit: 100 }]) {
    assert.deepEqual(comparable(compressed.readEvents(id, options)), comparable(legacy.readEvents(id, options)));
  }
  let beforeSeq;
  do {
    const actual = compressed.readEvents(id, { tail: true, beforeSeq, limit: 11 });
    const old = legacy.readEvents(id, { tail: true, beforeSeq, limit: 11 });
    assert.deepEqual(comparable(actual), comparable(old));
    beforeSeq = actual.oldestSeq;
  } while (beforeSeq > 1);
  for (const options of [{ tail: true, sinceSeq: 125, limit: 100 }, { tail: true, beforeSeq: 45, sinceSeq: 20, limit: 8 }]) {
    assert.deepEqual(comparable(compressed.readEvents(id, options)), comparable(legacy.readEvents(id, options)));
  }

  const journal = compressed._journal(id), before = snapshot(journal), revision = journal.revision;
  assert.deepEqual(await collect(compressed.streamEvents(id)), expected);
  assert.deepEqual(seqs(await collect(compressed.streamEvents(id, { sinceSeq: 50, beforeSeq: 60 }))), range(51, 59));
  assert.deepEqual(snapshot(journal), before, 'reads and fork replay never roll or compact the source');
  assert.equal(journal.revision, revision);
});

test('streamEvents pins raw hot and legacy base inodes across rolling and compactBase', async t => {
  const rolling = fixture(t, { journalBlockBytes: 500, journalMaxSealBytes: 2000 }).store;
  for (let seq = 1; seq <= 12; seq++) rolling.appendEvent('hot', event(seq, `hot-${seq}-${'h'.repeat(20)}`));
  const iterator = rolling.streamEvents('hot');
  const first = await iterator.next();
  assert.equal(first.value.seq, 1);
  for (let seq = 13; seq <= 30; seq++) rolling.appendEvent('hot', event(seq, `later-${seq}`));
  const stable = [first.value, ...await collect(iterator)];
  assert.deepEqual(seqs(stable), range(1, 12), 'the opened old hot inode supplies the original suffix');
  assert.deepEqual(seqs(rolling.readEvents('hot', { limit: 1000 }).events), range(1, 30));

  const old = fixture(t, { journalBlockBytes: 128, journalMaxSealBytes: 256 }).store;
  const id = 'legacy', oldEvents = Array.from({ length: 8 }, (_, index) => event(index + 1, `base-${index}-${'b'.repeat(30)}`));
  const oldBytes = oldEvents.map(item => '\n' + JSON.stringify(item) + '\n').join('');
  const basePath = old.historyPath(id);
  mkdirSync(dirname(basePath), { recursive: true });
  writeFileSync(basePath, oldBytes);
  old.appendEvent(id, event(9, 'hot after upgrade'));
  assert.equal(readFileSync(basePath, 'utf8'), oldBytes, 'switching to hot never rewrites the oversized base');
  assert.notEqual(old.historyPath(id), basePath);

  const replay = old.streamEvents(id);
  assert.equal((await replay.next()).value.seq, 1);
  const compacted = await old.compactBase(id);
  assert.ok(compacted.compressed >= 2);
  const original = [1, ...seqs(await collect(replay))];
  assert.deepEqual(original, range(1, 9), 'base compaction cannot truncate an in-flight fork replay');
  assert.equal(statSync(basePath).size, 0);
  assert.ok(old._journal(id).segments().some(segment => segment.role === 'base' && segment.compressed));
  assert.deepEqual(seqs(old.readEvents(id, { limit: 1000 }).events), range(1, 9));
  assert.deepEqual(await old.compactBase(id), { compressed: 0, bytes: 0 });

  old.appendEvent(id, event(10, 'after compaction'));
  assert.deepEqual(seqs(old.readEvents(id, { limit: 1000 }).events), range(1, 10));
  assert.deepEqual(seqs(old.readEvents(id, { tail: true, limit: 4 }).events), range(7, 10));
});

test('AcpStore reload recovers published crash markers and remove clears base, blocks and caches', t => {
  const { store, dir } = fixture(t, { journalBlockBytes: 300, journalMaxSealBytes: 900 });
  const id = 'remove-me';
  for (let seq = 1; seq <= 20; seq++) store.appendEvent(id, event(seq, 'z'.repeat(20)));
  const journal = store._journal(id), path = journal.path;
  journal.seal();
  const raw = journal.readSegment(journal.segments().at(-1)).toString('utf8');
  writeFileSync(path, raw);
  const manifest = JSON.parse(readFileSync(journal.manifestPath, 'utf8'));
  manifest.sealedBase = true;
  writeFileSync(journal.manifestPath, JSON.stringify(manifest));

  const recovered = new AcpStore({ storePath: join(dir, 'store.json'), journalBlockBytes: 300, journalMaxSealBytes: 900 });
  assert.deepEqual(seqs(recovered.readEvents(id, { limit: 1000 }).events), range(1, 20));
  assert.equal(statSync(path).size, 0);
  assert.equal(recovered.readEvents(id, { tail: true, limit: 5 }).events.length, 5);
  assert.equal(recovered.eventOffsets.has(id), true);

  recovered.upsert({
    recordVersion: 3, id, profileId: 'p', workspaceId: 'w', agent: 'claude', cwd: dir,
    remotePath: '/remote', configuredRemotePath: '/remote', remoteRuntimeDir: '/runtime', agentPath: '/agent',
    sessionId: 'session', dshSessionId: 'dsh', permission: 'default', requestedPermission: 'default', generation: 'g',
    eventSeq: 20, createdAt: 1, updatedAt: 1, config: {}, commands: [], requests: [],
  });
  assert.equal(existsSync(path + '.segments'), true);
  assert.equal(recovered.remove(id), true);
  assert.equal(existsSync(path), false);
  assert.equal(existsSync(path + '.segments'), false);
  assert.equal(recovered.eventOffsets.has(id), false);
  assert.deepEqual(recovered.readEvents(id).events, []);
  assert.equal(recovered.remove(id), false);
});
