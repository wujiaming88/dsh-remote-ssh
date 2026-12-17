import test from 'node:test';
import assert from 'node:assert/strict';
import { settled, reached, ending, SILENT_LIMIT_MS } from './helpers/real-host-agents.mjs';

// The waits of the real-host tests, with a Session that is only a counter: what they do when the thing waited for
// comes, when it does not, and when the Session has gone silent — the case that once ran to the end of every limit.
const session = () => ({ eventSeq: 0 });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

test('settled returns once the thing waited for is there, and fails at its limit when it never comes', async () => {
  let there = false; setTimeout(() => { there = true; }, 30);
  await settled(() => there, 'the thing', 1000, { session: session(), silentMs: 100 });
  await assert.rejects(settled(() => false, 'the turn ending', 80, { session: session(), silentMs: 10_000 }), /the turn ending was not reached in time$/);
  assert.equal(await reached(() => false, 30), false);
  let late = false; setTimeout(() => { late = true; }, 20);
  assert.equal(await reached(() => late, 1000), true);
});

test('settled fails as soon as the Session has been silent for the silent limit, and events keep it waiting', async () => {
  const began = Date.now();
  await assert.rejects(settled(() => false, 'the turn ending', 10_000, { session: session(), silentMs: 120 }),
    /the turn ending was not reached in time: the Session has produced nothing for \d+ s/);
  assert.ok(Date.now() - began < 3000, 'long before the limit of ten seconds');
  // A Session that keeps producing events is not silent, however long the thing waited for takes to come.
  const busy = session(); let there = false;
  const ticker = setInterval(() => { busy.eventSeq++; }, 40);
  setTimeout(() => { there = true; }, 400);
  try { await settled(() => there, 'the turn ending', 5000, { session: busy, silentMs: 200 }); } finally { clearInterval(ticker); }
  // Without a Session there is nothing to watch, and only the limit ends the wait.
  await assert.rejects(settled(() => false, 'the turn ending', 60), /was not reached in time$/);
  assert.equal(SILENT_LIMIT_MS, 90000);
});

test('ending gives the turn\'s own answer, and fails first when the Session has gone silent', async () => {
  const s = session();
  assert.equal(await ending(Promise.resolve('ended'), s, 'the turn ending', { silentMs: 1000 }), 'ended');
  let rejectTurn;
  const failed = ending(new Promise((_, reject) => { rejectTurn = reject; }), s, 'the turn ending', { silentMs: 10_000 });
  rejectTurn(new Error('the Agent refused')); await assert.rejects(failed, /the Agent refused/);
  const began = Date.now();
  await assert.rejects(ending(new Promise(() => {}), s, 'the turn ending', { silentMs: 100 }), /the turn ending was not reached in time: the Session has produced nothing for/);
  assert.ok(Date.now() - began < 3000);
  // The turn that ends just before the limit is the answer, and the watch is stopped afterwards.
  const slow = session(); let ticks = 0;
  const timer = setInterval(() => { ticks++; }, 50);
  try {
    assert.equal(await ending(sleep(300).then(() => 'late'), Object.assign(slow, { get eventSeq() { return ticks; } }), 'the turn ending', { silentMs: 200 }), 'late');
  } finally { clearInterval(timer); }
});
