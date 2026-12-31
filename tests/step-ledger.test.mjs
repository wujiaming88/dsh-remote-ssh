// The step ledger: step boundaries observed in the ACP event stream, one record per stopped turn, kept beside its journal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectStepRecords, createStepLedger, lastStopSequence, summarizeStepTiming, STEP_SUFFIX, STEP_TYPES } from '../lib/step-ledger.js';

const ID = 'acp_0123456789abcdef0123456789abcdef';
const BASE = 1_700_000_000_000;

function stream() {
  const events = [];
  const add = (type, extra = {}) => {
    const seq = events.length + 1;
    const event = { type, seq, ts: BASE + seq * 1000, ...extra };
    events.push(event);
    return event;
  };
  return { events, add };
}

function twoSteps(s, turnId = 't1', { submitted = true, output = 20 } = {}) {
  s.add('turn_start', { turnId, submitted });
  s.add('thought', { turnId, append: true, text: 'think' });
  s.add('tool_call', { turnId, toolCallId: 'c1', title: 'Bash' });
  s.add('tool_call_update', { turnId, toolCallId: 'c1', status: 'completed' });
  s.add('text', { turnId, append: true, text: 'done' });
  return s.add('stop', { turnId, stopReason: 'end_turn', response: { usage: { inputTokens: 10, outputTokens: output } } });
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-step-ledger-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const events = [], scans = [];
  let failure = null;
  const store = {
    derivedPath: (id, suffix) => join(dir, id + '.' + suffix),
    scanEvents: async (id, options = {}) => {
      scans.push({ id, sinceSeq: options.sinceSeq, types: options.types });
      if (failure) throw failure;
      return events.filter(e => e.seq > (options.sinceSeq || 0) && options.types.includes(e.type)).map(e => ({ ...e }));
    },
  };
  const ledger = createStepLedger({ store });
  return { dir, events, scans, store, ledger, file: store.derivedPath(ID, STEP_SUFFIX), fail: error => { failure = error; }, lines: () => readFileSync(store.derivedPath(ID, STEP_SUFFIX), 'latin1').split('\n').filter(Boolean).map(line => JSON.parse(line)) };
}

/* ---------- folding one turn ---------- */

test('two observed steps: TTFT from each step boundary, decode from first token to step end, full coverage', () => {
  const s = stream();
  const stop = twoSteps(s, 't1');
  assert.deepEqual(summarizeStepTiming(s.events), { steps: 2, ttftMs: [1000, 1000], decodeMs: 2000, llmMs: 4000, toolMs: 1000, complete: true });
  const [record] = collectStepRecords(s.events);
  assert.deepEqual(record, { seq: stop.seq, turnId: 't1', ts: stop.ts, submitted: true, steps: 2, ttftMs: [1000, 1000], decodeMs: 2000, llmMs: 4000, toolMs: 1000, complete: true, output: 20 });
});

test('a step that starts with a tool call has no first token: it counts as a step, not as TTFT, and makes TPS incomplete', () => {
  const s = stream();
  s.add('turn_start', { turnId: 't1', submitted: true });
  s.add('tool_call', { turnId: 't1', toolCallId: 'early' });
  s.add('tool_call_update', { turnId: 't1', toolCallId: 'early', status: 'failed' });
  s.add('text', { turnId: 't1', append: true, text: 'after tool' });
  s.add('stop', { turnId: 't1', stopReason: 'end_turn', response: { usage: { outputTokens: 30 } } });
  assert.deepEqual(summarizeStepTiming(s.events), { steps: 2, ttftMs: [1000], decodeMs: 1000, llmMs: 3000, toolMs: 1000, complete: false });
  assert.deepEqual(collectStepRecords(s.events)[0], { seq: 5, turnId: 't1', ts: BASE + 5000, submitted: true, steps: 2, ttftMs: [1000], decodeMs: 1000, llmMs: 3000, toolMs: 1000, complete: false, output: 30 });
});


test('a terminal tool call announced without an update does not block later steps', () => {
  const s = stream();
  s.add('turn_start', { turnId: 't1', submitted: true });
  s.add('text', { turnId: 't1', append: true, text: 'first' });
  s.add('tool_call', { turnId: 't1', toolCallId: 'c1' });
  s.add('tool_call_update', { turnId: 't1', toolCallId: 'c1', status: 'completed' });
  s.add('tool_call', { turnId: 't1', toolCallId: 'plan-review', status: 'completed' });
  s.add('text', { turnId: 't1', append: true, text: 'second' });
  s.add('tool_call', { turnId: 't1', toolCallId: 'c2' });
  s.add('tool_call_update', { turnId: 't1', toolCallId: 'c2', status: 'completed' });
  s.add('text', { turnId: 't1', append: true, text: 'third' });
  s.add('stop', { turnId: 't1' });
  assert.deepEqual(summarizeStepTiming(s.events), { steps: 3, ttftMs: [1000, 2000, 1000], decodeMs: 3000, llmMs: 7000, toolMs: 2000, complete: true });
});

test('elicitation and manual permission waits close the step and are excluded from model and decode time; automatic permissions do not', () => {
  const s = stream();
  s.add('turn_start', { turnId: 't1', submitted: true });
  s.add('text', { turnId: 't1', append: true, text: 'a' });
  s.add('elicitation', { turnId: 't1', requestId: 'e1' });
  s.add('elicitation_resolved', { turnId: 't1', requestId: 'e1' });
  s.add('text', { turnId: 't1', append: true, text: 'b' });
  s.add('permission', { turnId: 't1', requestId: 'p1' });
  s.add('permission_resolved', { turnId: 't1', requestId: 'p1' });
  s.add('permission', { turnId: 't1', requestId: 'auto', autoResolved: true });
  s.add('text', { turnId: 't1', append: true, text: 'c' });
  s.add('stop', { turnId: 't1' });
  assert.deepEqual(summarizeStepTiming(s.events), { steps: 3, ttftMs: [1000, 1000, 2000], decodeMs: 3000, llmMs: 7000, toolMs: 0, complete: true });
});

test('sequential tool calls without model output share one step, and permission wait inside a tool keeps its wall time', () => {
  const s = stream();
  s.add('turn_start', { turnId: 't1', submitted: true });
  s.add('text', { turnId: 't1', append: true, text: 'start' });
  s.add('tool_call', { turnId: 't1', toolCallId: 'c1' });
  s.add('tool_call_update', { turnId: 't1', toolCallId: 'c1', status: 'completed' });
  s.add('tool_call', { turnId: 't1', toolCallId: 'c2' });
  s.add('permission', { turnId: 't1', requestId: 'p1' });
  s.add('permission_resolved', { turnId: 't1', requestId: 'p1' });
  s.add('tool_call_update', { turnId: 't1', toolCallId: 'c2', status: 'completed' });
  s.add('text', { turnId: 't1', append: true, text: 'after tools' });
  s.add('stop', { turnId: 't1' });
  assert.deepEqual(summarizeStepTiming(s.events), { steps: 2, ttftMs: [1000, 1000], decodeMs: 2000, llmMs: 4000, toolMs: 4000, complete: true });
});

test('parallel tools hold the next step boundary until every announced call is terminal; a chunk while tools run is not a new step', () => {
  const s = stream();
  s.add('turn_start', { turnId: 't1', submitted: true });
  s.add('text', { turnId: 't1', append: true, text: 'working' });
  s.add('tool_call', { turnId: 't1', toolCallId: 'c1' });
  s.add('tool_call', { turnId: 't1', toolCallId: 'c2' });
  s.add('tool_call_update', { turnId: 't1', toolCallId: 'c1', status: 'completed' });
  s.add('thought', { turnId: 't1', append: true, text: 'not a new step yet' });
  s.add('tool_call_update', { turnId: 't1', toolCallId: 'c2', status: 'failed' });
  s.add('text', { turnId: 't1', append: true, text: 'after both' });
  s.add('stop', { turnId: 't1' });
  assert.deepEqual(summarizeStepTiming(s.events), { steps: 2, ttftMs: [1000, 1000], decodeMs: 2000, llmMs: 4000, toolMs: 5000, complete: true });
});

test('non-streamed messages, non-empty rules, and child-agent events do not move the first-token reading', () => {
  const s = stream();
  s.add('turn_start', { turnId: 't1', submitted: true });
  s.add('text', { turnId: 't1', append: false, text: 'whole message at once' });
  s.add('text', { turnId: 't1', append: true, text: '' });
  s.add('thought', { turnId: 't1', append: true, text: 'child', parentToolCallId: 'p' });
  s.add('text', { turnId: 't1', append: true, text: 'first real token' });
  s.add('stop', { turnId: 't1' });
  assert.deepEqual(summarizeStepTiming(s.events), { steps: 1, ttftMs: [4000], decodeMs: 1000, llmMs: 5000, toolMs: 0, complete: true });
});

test('a stop with no text still counts a step and no TTFT; a turn without a stop has no record; unsubmitted turns remain records but no proof finishes', () => {
  const s = stream();
  s.add('turn_start', { turnId: 'empty', submitted: true });
  s.add('tool_call', { turnId: 'empty' });
  s.add('stop', { turnId: 'empty' });
  s.add('turn_start', { turnId: 'side', submitted: false });
  s.add('text', { turnId: 'side', append: true, text: 'side' });
  s.add('stop', { turnId: 'side' });
  s.add('turn_start', { turnId: 'running', submitted: true });
  s.add('text', { turnId: 'running', append: true, text: 'still going' });
  assert.deepEqual(summarizeStepTiming(s.events.slice(0, 3)), { steps: 1, ttftMs: [], decodeMs: 0, llmMs: 1000, toolMs: 0, complete: false });
  const records = collectStepRecords(s.events);
  assert.deepEqual(records.map(r => [r.turnId, r.submitted, r.steps, r.complete, r.ttftMs]), [['empty', true, 1, false, []], ['side', false, 1, true, [1000]]]);
  assert.equal(lastStopSequence(s.events), records[1].seq);
  assert.equal(lastStopSequence([]), 0);
  assert.equal(lastStopSequence([{ type: 'stop', seq: 'x' }]), 0);
});

test('ACP v2 token_usage calls supply the turn output when stop carries no usage; past-stop and incomplete calls are not invented', () => {
  const s = stream();
  s.add('turn_start', { turnId: 'v2', submitted: true });
  s.add('text', { turnId: 'v2', append: true, text: 'one' });
  s.add('token_usage', { turnId: 'v2', usage: { outputTokens: 3 } });
  s.add('text', { turnId: 'v2', append: true, text: ' two' });
  s.add('token_usage', { turnId: 'v2', usage: { outputTokens: 2 } });
  s.add('stop', { turnId: 'v2', stopReason: 'end_turn' });
  s.add('token_usage', { turnId: 'v2', usage: { outputTokens: 100 } });
  assert.equal(collectStepRecords(s.events)[0].output, 5, 'both calls before the stop, never the late one after it');
  assert.equal(collectStepRecords(s.events)[0].steps, 1);
  // A child call or an unreadable counter makes the turn's output unknown, not a smaller number.
  const child = stream();
  child.add('turn_start', { turnId: 'v2', submitted: true });
  child.add('token_usage', { turnId: 'v2', usage: { outputTokens: 4 } });
  child.add('token_usage', { turnId: 'v2', parentToolCallId: 'p', usage: { outputTokens: 40 } });
  child.add('stop', { turnId: 'v2' });
  assert.equal(collectStepRecords(child.events)[0].output, 4);
  const broken = stream();
  broken.add('turn_start', { turnId: 'v2', submitted: true });
  broken.add('token_usage', { turnId: 'v2', usage: { outputTokens: 4 } });
  broken.add('token_usage', { turnId: 'v2', usage: {} });
  broken.add('stop', { turnId: 'v2' });
  assert.equal(collectStepRecords(broken.events)[0].output, null);
  assert.equal(STEP_SUFFIX, 'steps-v3', 'a file with the old step boundaries is not read as this version');
});

test('an event without a turnId is not put into any turn; a turn stopped twice takes its last stop', () => {
  const s = stream();
  s.add('text', { append: true, text: 'orphan' });
  s.add('turn_start', { turnId: 't1', submitted: true });
  s.add('text', { turnId: 't1', append: true, text: 'a' });
  s.add('stop', { turnId: 't1' });
  s.add('stop', { turnId: 't1' });
  const [record] = collectStepRecords(s.events);
  assert.equal(record.seq, 5);
  assert.equal(record.ttftMs.length, 1);
});

/* ---------- persistence and catch-up ---------- */

test('a journal written before the step file is scanned once, saved beside it, and read again without a scan', async t => {
  const f = fixture(t);
  const s = stream();
  const stop = twoSteps(s, 't1');
  f.events.push(...s.events);
  assert.deepEqual(f.ledger.peek(ID, stop.seq), { records: [], complete: false, unavailable: false });
  await f.ledger.ensure(ID, stop.seq);
  assert.equal(f.ledger.keepsFile, true);
  const held = f.ledger.peek(ID, stop.seq);
  assert.equal(held.complete, true);
  assert.deepEqual(held.records.map(r => [r.turnId, r.steps, r.ttftMs, r.decodeMs]), [['t1', 2, [1000, 1000], 2000]]);
  assert.deepEqual(f.scans, [{ id: ID, sinceSeq: 0, types: [...STEP_TYPES] }]);
  assert.deepEqual(f.lines(), [{ through: stop.seq, event: held.records[0] }]);
  // A fresh ledger reads the file, not the journal.
  const again = createStepLedger({ store: f.store });
  assert.equal(again.peek(ID, stop.seq).complete, true);
  assert.equal(f.scans.length, 1);
});

test('new events are scanned from the last recorded stop; an open turn is not persisted until it stops', async t => {
  const f = fixture(t);
  const first = stream();
  const stopOne = twoSteps(first, 't1');
  f.events.push(...first.events);
  await f.ledger.ensure(ID, stopOne.seq);
  const open = stream(); open.events.push(...[]);
  // Append a second, still-running turn using continuing sequence numbers.
  const baseSeq = f.events.length;
  const add = (type, extra = {}) => { const seq = ++f.events.length; const event = { type, seq, ts: BASE + seq * 1000, ...extra }; f.events.push(event); return event; };
  add('turn_start', { turnId: 't2', submitted: true });
  add('text', { turnId: 't2', append: true, text: 'waiting' });
  assert.equal(f.ledger.peek(ID, stopOne.seq).complete, true, 'the latest stop is still the old one: no read is needed for an open turn');
  const stopTwo = add('stop', { turnId: 't2', stopReason: 'end_turn', response: { usage: { outputTokens: 5 } } });
  assert.equal(f.ledger.peek(ID, stopTwo.seq).complete, false);
  await f.ledger.ensure(ID, stopTwo.seq);
  assert.equal(f.scans.at(-1).sinceSeq, stopOne.seq);
  assert.deepEqual(f.ledger.peek(ID, stopTwo.seq).records.map(r => r.turnId), ['t1', 't2']);
  assert.equal(f.lines().at(-1).through, stopTwo.seq);
  assert.equal(baseSeq, stopOne.seq);
});

test('a torn last line is cut away, and the journal from its last whole record is read again', async t => {
  const f = fixture(t);
  const first = stream();
  const stopOne = twoSteps(first, 't1');
  f.events.push(...first.events);
  await f.ledger.ensure(ID, stopOne.seq);
  const before = readFileSync(f.file, 'latin1');
  writeFileSync(f.file, before + '{"through":25,"event":{"seq":26');
  const again = createStepLedger({ store: f.store });
  assert.equal(again.peek(ID, stopOne.seq).complete, true, 'the last whole record still says how far the file is good');
  // A later stop makes the torn line matter; the read cuts it away before appending.
  const seq = f.events.length + 1;
  f.events.push({ type: 'turn_start', seq, ts: BASE + seq * 1000, turnId: 't2', submitted: true });
  f.events.push({ type: 'text', seq: seq + 1, ts: BASE + (seq + 1) * 1000, turnId: 't2', append: true, text: 'x' });
  f.events.push({ type: 'stop', seq: seq + 2, ts: BASE + (seq + 2) * 1000, turnId: 't2' });
  await again.ensure(ID, seq + 2);
  const text = readFileSync(f.file, 'latin1');
  assert.equal(text.includes('{"through":25'), false);
  assert.deepEqual(again.peek(ID, seq + 2).records.map(r => r.turnId), ['t1', 't2']);
});

test('a failed scan is marked unavailable and the file behind it is not presented as complete measurements', async t => {
  const f = fixture(t);
  f.fail(Object.assign(new Error('disk'), { code: 'EIO' }));
  const scansBefore = f.scans.length;
  await f.ledger.ensure(ID, 10);
  await f.ledger.ensure(ID, 10);
  assert.equal(f.scans.length, scansBefore + 1);
  assert.deepEqual(f.ledger.peek(ID, 10), { records: [], complete: true, unavailable: true });
});

test('without a derived file the ledger still answers from memory, and concurrent ensures share one scan', async t => {
  const events = [], scans = [];
  const s = stream();
  const stop = twoSteps(s, 't1');
  events.push(...s.events);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const store = { scanEvents: async (id, { types, sinceSeq = 0 }) => { scans.push(sinceSeq); await gate; return events.filter(e => e.seq > sinceSeq && types.includes(e.type)); } };
  const ledger = createStepLedger({ store });
  assert.equal(ledger.keepsFile, false);
  assert.equal(ledger.peek(ID, stop.seq).complete, false);
  const one = ledger.ensure(ID, stop.seq), two = ledger.ensure(ID, stop.seq);
  assert.equal(one, two);
  release();
  await Promise.all([one, two]);
  assert.deepEqual(scans, [0]);
  assert.equal(ledger.peek(ID, stop.seq).complete, true);
  await ledger.ensure(ID, stop.seq);
  assert.deepEqual(scans, [0], 'already complete means no second scan');
});
