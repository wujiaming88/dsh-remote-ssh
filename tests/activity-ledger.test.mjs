// What each Session did, kept in a file beside its journal — as the Host keeps it.
//
// The overview page asks for every Session at once how long its turns took, how many tools it called, how long it
// waited for an answer and where it stopped with an error. None of that is read from a journal when the page opens:
// each event of the few kinds that matter is noted as it is written — one line in a file beside the journal — in the
// turn ledger's format, and a journal kept before the file existed is read once, in the background.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpStore, ACP_EVENT_VERSION, ACP_RECORD_VERSION } from '../lib/acp-store.js';
import { ACTIVITY_SUFFIX, ACTIVITY_TYPES, createActivityLedger, mergeActivityEvents, projectActivity, usageTokens } from '../lib/activity-ledger.js';

const GEN = '478ae8bb-a66e-443f-9c1a-8fa5d73a7817';
const ID = 'acp_0123456789abcdef0123456789abcdef';
const OTHER = 'acp_fedcba9876543210fedcba9876543210';
const event = (seq, type, extra = {}) => ({ eventVersion: ACP_EVENT_VERSION, seq, ts: 1_700_000_000_000 + seq * 1000, generation: GEN, sessionId: 'agent-session', ...extra, type });
const claudeUsage = (input, output, read = 0) => ({ stopReason: 'end_turn', usage: { inputTokens: input, outputTokens: output, cachedReadTokens: read, cachedWriteTokens: 0 } });
// A turn as a journal holds it: begun by the person, two tool calls, an answer asked for and given, stopped with token detail.
const turn = (seq, id, response = claudeUsage(100, 20)) => [event(seq, 'turn_start', { turnId: id, submitted: true }),
  event(seq + 1, 'thought', { text: 'a thought that is not kept', turnId: id }),
  event(seq + 2, 'tool_call', { turnId: id, toolCallId: 'c1', title: 'Bash: npm test', kind: 'execute' }),
  event(seq + 3, 'permission', { turnId: id, requestId: 'r1', tool: { title: 'Write' }, options: [] }),
  event(seq + 4, 'permission_resolved', { turnId: id, requestId: 'r1', optionId: 'allow', outcome: 'selected' }),
  event(seq + 5, 'tool_call', { turnId: id, toolCallId: 'c2', title: 'Read', kind: 'read' }),
  event(seq + 6, 'text', { text: 'a reply that is not kept', turnId: id }),
  event(seq + 7, 'stop', { turnId: id, stopReason: response.stopReason, response })];

function openStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-activity-ledger-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new AcpStore({ storePath: join(dir, 'sessions.json'), journalBlockBytes: 4096 });
  const scans = [];
  const scanEvents = store.scanEvents.bind(store);
  store.scanEvents = (id, options = {}) => { scans.push([id.slice(-4), options.sinceSeq, options.types]); return scanEvents(id, options); };
  return { store, scans, file: store.derivedPath(ID, ACTIVITY_SUFFIX) };
}
const append = (store, id, events) => store.appendEvents(id, events);
const lines = file => readFileSync(file, 'latin1').split('\n').filter(Boolean).map(line => JSON.parse(Buffer.from(line, 'latin1').toString('utf8')));
const types = events => events.map(event => event.type);

/* ---------- what is kept of an event ---------- */

test('one line per event of the kinds that matter, with no content: no thought, reply, prompt or permission payload', () => {
  const kept = turn(1, 't1').map(projectActivity);
  assert.deepEqual(kept.map(line => line?.type ?? null), ['turn_start', null, 'tool_call', 'permission', 'permission_resolved', 'tool_call', null, 'stop']);
  assert.deepEqual(kept[2], { type: 'tool_call', seq: 3, ts: 1_700_000_003_000, turnId: 't1', title: 'Bash: npm test', kind: 'execute' });
  assert.deepEqual(kept[3], { type: 'permission', seq: 4, ts: 1_700_000_004_000, turnId: 't1', requestId: 'r1' });
  assert.deepEqual(kept[4], { type: 'permission_resolved', seq: 5, ts: 1_700_000_005_000, turnId: 't1', requestId: 'r1', outcome: 'selected' });
  assert.deepEqual(kept[0], { type: 'turn_start', seq: 1, ts: 1_700_000_001_000, turnId: 't1', submitted: true });
  assert.deepEqual(kept[7], { type: 'stop', seq: 8, ts: 1_700_000_008_000, turnId: 't1', stopReason: 'end_turn', usage: { input: 100, output: 20, cachedRead: 0, cachedWrite: 0 } });
  assert.deepEqual(projectActivity(event(15, 'stop', { turnId: 't1', stopReason: 'end_turn', ttftMs: 1250 })), { type: 'stop', seq: 15, ts: 1_700_000_015_000, turnId: 't1', stopReason: 'end_turn', ttftMs: 1250 }, 'a numeric TTFT travels with the stop, and no text does');
  assert.deepEqual(projectActivity(event(16, 'stop', { turnId: 't1', stopReason: 'end_turn', ttftMs: -1 })), { type: 'stop', seq: 16, ts: 1_700_000_016_000, turnId: 't1', stopReason: 'end_turn' }, 'a negative TTFT is not a measurement');
  assert.equal(projectActivity(event(9, 'permission', { requestId: 'r2', autoResolved: true })), null, 'a request the Agent answered by its own rule is not a wait');
  assert.deepEqual(projectActivity(event(10, 'error', { code: 'model_error', message: 'a long message', fatal: false })), { type: 'error', seq: 10, ts: 1_700_000_010_000, code: 'model_error', fatal: false });
  for (const type of ['user_message', 'text', 'thought', 'title']) assert.equal(projectActivity(event(11, type, { text: 'x' })), null, type + ' is not kept');
  assert.equal(projectActivity({ type: 'tool_call' }), null, 'an event without a sequence is not kept');
  assert.equal(projectActivity(null), null);
  assert.deepEqual([...ACTIVITY_TYPES].sort(), ['error', 'permission', 'permission_resolved', 'stop', 'token_usage', 'tool_call', 'turn_start', 'usage']);
  assert.equal(ACTIVITY_SUFFIX, 'activity-v2', 'the versioned file leaves an older projection without ACP v2 token calls unread');
  assert.deepEqual(projectActivity(event(13, 'usage', { usage: { used: 1200, size: 200000 } })), { type: 'usage', seq: 13, ts: 1_700_000_013_000, used: 1200, size: 200000 });
  assert.equal(projectActivity(event(14, 'usage', { usage: {} })), null, 'a reading with no number is nothing');
  const long = projectActivity(event(12, 'tool_call', { title: 'x'.repeat(200), name: 'ignored' }));
  assert.equal(long.title.length, 80, 'a title is cut short');
});

test('an ACP v2 token_usage call keeps numeric counters only, with cached input subtracted from inputTokens', () => {
  const projected = projectActivity(event(20, 'token_usage', { turnId: 't1', model: 'm', usage: {
    totalTokens: 150, inputTokens: 120, outputTokens: 30, cachedReadTokens: 100, cachedWriteTokens: 0 } }));
  assert.deepEqual(projected, { type: 'token_usage', seq: 20, ts: 1_700_000_020_000, turnId: 't1',
    usage: { input: 20, output: 30, cachedRead: 100, cachedWrite: 0 } });
  assert.deepEqual(projectActivity(event(21, 'token_usage', { usage: { inputTokens: 10, outputTokens: 2 } })).usage,
    { input: null, output: 2, cachedRead: null, cachedWrite: null }, 'missing cache counters leave uncached input unknown, but reported output is kept');
  assert.equal(projectActivity(event(22, 'token_usage', { usage: {} })), null, 'no counter is nothing');
  assert.equal(projectActivity(event(23, 'token_usage', { usage: { totalTokens: 5 } })), null, 'a total alone names no input or output part');
  assert.equal(projectActivity(event(24, 'token_usage', { usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 2, cachedWriteTokens: 0 } })).usage.input, null,
    'cached input larger than inputTokens is not turned into a negative uncached input');
});

test('tokens are read by each Agent\'s own names, and nothing is made where none was reported', () => {
  assert.deepEqual(usageTokens({ usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2 } }), { input: 10, output: 5, cachedRead: 2, cachedWrite: null });
  assert.deepEqual(usageTokens({ usage: { uncached_input_tokens: 7, outputTokens: 1 } }), { input: 7, output: 1, cachedRead: null, cachedWrite: null });
  assert.deepEqual(usageTokens({ _meta: { quota: { token_count: { inputTokens: 3, outputTokens: 4, cachedInputTokens: 1, cache_creation_input_tokens: 2 } } } }), { input: 3, output: 4, cachedRead: 1, cachedWrite: 2 });
  assert.equal(usageTokens({ usage: { totalTokens: 9 } }), null, 'a total alone names neither input nor output');
  assert.equal(usageTokens({ usage: { inputTokens: -1, outputTokens: 'x' } }), null);
  assert.equal(usageTokens(null), null);
  assert.equal(usageTokens({ usage: 'none' }), null);
});

/* ---------- the live path: a line written as each event is ---------- */

test('as events are written, one line goes to the file for each kept event, and the record is complete without reading the journal', async t => {
  const { store, scans, file } = openStore(t);
  const ledger = createActivityLedger({ store });
  await append(store, ID, turn(1, 't1'));
  assert.equal(ledger.keepsFile, true);
  const held = ledger.peek(ID);
  assert.equal(held.complete, true, 'nothing is behind');
  assert.deepEqual(types(held.events), ['turn_start', 'tool_call', 'permission', 'permission_resolved', 'tool_call', 'stop']);
  assert.equal(scans.length, 0, 'the journal was not read');
  const written = lines(file);
  assert.equal(written.length, 6);
  assert.ok(written.every(line => line.through === 8 && Number.isSafeInteger(line.event.seq)));
  assert.equal(readFileSync(file, 'utf8').includes('a thought that is not kept'), false);
  assert.equal(readFileSync(file, 'utf8').includes('a reply that is not kept'), false);
  // The next batch continues the same file.
  await append(store, ID, [...turn(9, 't2'), event(17, 'error', { code: 'model_error', fatal: false })]);
  assert.deepEqual(types(ledger.peek(ID).events), ['turn_start', 'tool_call', 'permission', 'permission_resolved', 'tool_call', 'stop', 'turn_start', 'tool_call', 'permission', 'permission_resolved', 'tool_call', 'stop', 'error']);
  assert.equal(lines(file).length, 13);
  assert.equal(ledger.peek(OTHER).complete, true, 'a Session with no journal holds nothing and is behind nothing');
  assert.deepEqual(ledger.peek(OTHER).events, []);
});

test('a Session held in memory again after an append sees the new events without a scan', async t => {
  const { store, scans } = openStore(t);
  const ledger = createActivityLedger({ store });
  await append(store, ID, turn(1, 't1'));
  await ledger.ensure(ID);
  const before = scans.length;
  await append(store, ID, [event(9, 'tool_call', { turnId: 't1', title: 'ls' })]);
  const held = ledger.peek(ID);
  assert.equal(held.complete, true);
  assert.equal(held.events.at(-1).title, 'ls');
  assert.equal(scans.length, before);
});

/* ---------- a journal kept before the file existed ---------- */

test('a journal written before the file existed is behind: it is read once, in the background, and is complete afterwards', async t => {
  const { store, scans } = openStore(t);
  // No guest was registered while these were written.
  await append(store, ID, turn(1, 't1'));
  await append(store, ID, [...turn(9, 't2'), event(17, 'error', { code: 'model_error', fatal: true })]);
  const ledger = createActivityLedger({ store });
  const held = ledger.peek(ID);
  assert.equal(held.complete, false, 'the file does not exist yet');
  assert.deepEqual(held.events, [], 'and nothing is claimed');
  await ledger.ensure(ID);
  const after = ledger.peek(ID);
  assert.equal(after.complete, true);
  assert.deepEqual(types(after.events), ['turn_start', 'tool_call', 'permission', 'permission_resolved', 'tool_call', 'stop', 'turn_start', 'tool_call', 'permission', 'permission_resolved', 'tool_call', 'stop', 'error']);
  assert.deepEqual(scans, [[ID.slice(-4), 0, [...ACTIVITY_TYPES]]], 'the journal was read once, for the kinds kept, from the start');
  await ledger.ensure(ID);
  assert.equal(scans.length, 1, 'a complete record is not read again');
  // What is written afterwards is appended, as for any other Session.
  await append(store, ID, [event(18, 'tool_call', { title: 'pwd' })]);
  assert.equal(ledger.peek(ID).events.at(-1).title, 'pwd');
  assert.equal(scans.length, 1);
});

test('what a file lacks is read from where the file stopped, and a torn last line is cut away first', async t => {
  const { store, scans, file } = openStore(t);
  const ledger = createActivityLedger({ store });
  await append(store, ID, turn(1, 't1'));
  // A second ledger — as after a restart — finds the file and reads only what came after it.
  await append(store, ID, turn(9, 't2'));
  appendFileSync(file, '{"through":16,"event":{"type":"to');
  const again = createActivityLedger({ store });
  // A line that is not whole holds nothing whole: the file is complete through its last whole record all the same.
  assert.equal(again.peek(ID).complete, true, 'complete through the last whole record');
  assert.deepEqual(again.peek(ID).events.map(event => event.seq), [1, 3, 4, 5, 6, 8, 9, 11, 12, 13, 14, 16], 'the whole of both turns, each once');
  // What comes after is read from where the file was complete, and the torn line is cut away before it is written.
  await append(store, ID, [event(17, 'tool_call', { title: 'ls' })]);
  assert.equal(again.peek(ID).complete, false);
  await again.ensure(ID);
  const events = again.peek(ID).events;
  assert.equal(again.peek(ID).complete, true);
  assert.equal(events.at(-1).seq, 17);
  assert.deepEqual(scans.at(-1).slice(0, 2), [ID.slice(-4), 16], 'read from where the file was complete');
  assert.equal(lines(file).at(-1).through, 17, 'the torn line was cut away before more was written');
  assert.equal(lines(file).some(line => line.event?.type === 'to'), false);
});

test('two asks to bring one Session up to date share one read, and prewarm reads several one after another', async t => {
  const { store, scans } = openStore(t);
  await append(store, ID, turn(1, 't1'));
  await append(store, OTHER, turn(1, 'o1'));
  const ledger = createActivityLedger({ store });
  const first = ledger.ensure(ID), second = ledger.ensure(ID);
  assert.equal(first, second, 'the same promise');
  await Promise.all([first, second]);
  assert.equal(scans.length, 1);
  const stop = ledger.prewarm([ID, OTHER, 'acp_unknown']);
  await stop.done;
  assert.equal(scans.length, 2, 'the one already complete was not read; the unknown one has nothing to read');
  assert.equal(ledger.peek(OTHER).complete, true);
  // Stopping lets the current read finish and opens no further journal.
  await append(store, ID, turn(9, 't3'));
  const halted = ledger.prewarm([ID, OTHER]);
  halted();
  await halted.done;
});

test('prewarm shares an in-flight ensure read: one Session\'s journal is scanned and appended once', async t => {
  const { store, scans, file } = openStore(t);
  await append(store, ID, turn(1, 't1'));
  const ledger = createActivityLedger({ store });
  const ensured = ledger.ensure(ID), stop = ledger.prewarm([ID]);
  await Promise.all([ensured, stop.done]);
  assert.equal(scans.length, 1, 'the same Session is not read twice at once');
  assert.equal(lines(file).length, 6, 'its activity file is written once, without duplicate records');
  assert.equal(ledger.peek(ID).complete, true);
});

test('a store that keeps no file still answers, by reading the journal each time it is behind', async t => {
  const { store } = openStore(t);
  await append(store, ID, turn(1, 't1'));
  const bare = { readEvents: (id, options) => store.readEvents(id, options), scanEvents: (id, options) => store.scanEvents(id, options) };
  const ledger = createActivityLedger({ store: bare });
  assert.equal(ledger.keepsFile, false);
  assert.equal(ledger.peek(ID).complete, false);
  await ledger.ensure(ID);
  assert.equal(ledger.peek(ID).complete, true);
  assert.equal(ledger.peek(ID).events.length, 6);
});

test('one event per sequence, the later reading of one recorded twice being the one taken', () => {
  const merged = mergeActivityEvents([{ type: 'tool_call', seq: 2, title: 'first' }, { type: 'stop', seq: 4 }], [{ type: 'tool_call', seq: 1, title: 'a' }, { type: 'tool_call', seq: 2, title: 'again' }, { type: 'tool_call', seq: 3 }]);
  assert.deepEqual(merged.map(event => [event.seq, event.title]), [[1, 'a'], [2, 'again'], [3, undefined], [4, undefined]]);
  assert.deepEqual(mergeActivityEvents(null, null), []);
});

test('removing a Session removes its file with its journal', async t => {
  const { store, file } = openStore(t);
  const ledger = createActivityLedger({ store });
  await append(store, ID, turn(1, 't1'));
  await ledger.ensure(ID);
  assert.equal(typeof readFileSync(file, 'utf8'), 'string');
  store.upsert({ recordVersion: ACP_RECORD_VERSION, id: ID, profileId: 'p', workspaceId: 'w', agent: 'claude', cwd: '/remote', remotePath: '/remote', configuredRemotePath: '/remote',
    remoteRuntimeDir: '/remote/.dsh', agentPath: 'claude', sessionId: 'agent-session', dshSessionId: 'session-1', permission: '', requestedPermission: '', generation: GEN,
    eventSeq: 8, createdAt: 1, updatedAt: 1, config: {}, commands: [], requests: [] });
  assert.equal(store.remove(ID), true);
  assert.throws(() => readFileSync(file), /ENOENT/, 'the file is gone with the journal');
});
