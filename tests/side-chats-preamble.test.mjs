// Whether a side conversation gets its standing instructions depends on one fact about the start of
// its journal: is a message of its own among the first events written? That is asked for as one
// bounded page, never as a walk of the journal.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { AcpStore } from '../lib/acp-store.js';
import { createSideChats, sideChatPreamble, SIDE_CHAT_RULES } from '../lib/side-chats.js';

const event = (seq, type) => ({ eventVersion: 1, generation: 'g', seq, type });
const page = (messageAt, length = 64) => Array.from({ length }, (_, index) => ({ type: index === messageAt ? 'user_message' : 'text' }));

test('the preamble asks for the first 64 events once, whatever the answer', () => {
  for (const events of [[], [{ type: 'session' }], [{ type: 'user_message' }], page(-1)]) {
    const calls = [];
    const answer = sideChatPreamble((...args) => { calls.push(args); return { events }; }, 'main-1');
    assert.deepEqual(calls, [['main-1', { sinceSeq: 0, limit: 64 }]], 'one bounded read, from the start of the journal');
    assert.equal(answer, events.some(item => item?.type === 'user_message') ? '' : SIDE_CHAT_RULES);
  }
});

test('a message among the first 64 events decides it; nothing after them is consulted', () => {
  assert.equal(sideChatPreamble(() => ({ events: page(0) }), 's'), '');
  assert.equal(sideChatPreamble(() => ({ events: page(63) }), 's'), '');
  assert.equal(sideChatPreamble(() => ({ events: page(-1) }), 's'), SIDE_CHAT_RULES, '64 events and no message: the page is the whole answer');
  assert.equal(sideChatPreamble(() => ({ events: [null, { type: 'user_message' }] }), 's'), '');
  assert.equal(sideChatPreamble(() => ({ events: [{ type: 'user_message', inherited: true }] }), 's'), '');
});

test('with a journal on disk the preamble reads one page of 64, however long the journal is', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-side-preamble-'));
  t.after(() => { assert.equal(dirname(resolve(dir)), resolve(tmpdir())); rmSync(dir, { recursive: true, force: true }); });
  const store = new AcpStore({ storePath: join(dir, 'sessions.json') });
  const calls = [];
  const readEvents = store.readEvents.bind(store);
  store.readEvents = (id, options) => {
    const page = readEvents(id, options);
    calls.push({ id, options, returned: page.events.length });
    return page;
  };
  // The production wiring: the preamble reads through the runtime's store.
  const sideChats = createSideChats({ sessions: new Map(), store, build: () => { throw new Error('nothing is started'); },
    locked: (_key, operation) => operation(), recordOf: () => ({}), getProfile: () => null, runtime: () => ({}) });
  await store.appendEvents('short', Array.from({ length: 120 }, (_, index) => event(index + 1, 'text')));
  await store.appendEvents('long', Array.from({ length: 12000 }, (_, index) => event(index + 1, index === 2 ? 'user_message' : 'text')));
  calls.length = 0;
  assert.equal(sideChats.preamble({ id: 'short' }), SIDE_CHAT_RULES, 'no message yet');
  assert.equal(sideChats.preamble({ id: 'long' }), '', 'a message at the start of a long journal');
  assert.deepEqual(calls.map(call => [call.id, call.options, call.returned]), [
    ['short', { sinceSeq: 0, limit: 64 }, 64],
    ['long', { sinceSeq: 0, limit: 64 }, 64],
  ], 'one read of one page each: the amount read does not grow with the journal');
});
