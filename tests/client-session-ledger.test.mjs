// Whole-Session turns for the composer dock.
//
// The dock counted `state.turns`, and the browser holds one page of a long
// Session: on the journal this was found on it read "6 轮 · 33.5M tok · 97%"
// where the Session had 42 turns and 452.5M tokens. The Host now sends the
// journal's turn boundaries and the client folds them with its own reducer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';
import { initialState, replay } from '../src/client/events.js';
import { foldTurnBoundaries, mergeLedgerTurns, dockState, turnSignature } from '../src/client/session-ledger-model.js';
import { usageRollup, sessionStats } from '../src/client/usage-model.js';
import { projectBoundary } from '../lib/turn-ledger.js';
import { TURN_BOUNDARY_TYPES } from '../lib/protocol.js';

const ROOT = '01a236c5-e7c1-7a92-9ce9-b172339f9f2a', NESTED = 'agent-sub', G1 = '478ae8bb-a66e-443f-9c1a-8fa5d73a7817', G2 = 'bbbbbbbb-1111-4222-8333-444444444444';
const ev = (seq, type, extra = {}) => ({ eventVersion: 1, seq, ts: 1_700_000_000_000 + seq, generation: G1, sessionId: ROOT, agent: 'codex', ...extra, type });
const detail = (total, read, output) => ({ stopReason: 'end_turn', usage: { totalTokens: total, inputTokens: total - read - output, cachedReadTokens: read, cachedWriteTokens: 0, outputTokens: output } });
const boundariesOf = events => events.filter(e => TURN_BOUNDARY_TYPES.includes(e.type)).map(projectBoundary);

// Shaped like the real journal: 43 turns begun and 42 stopped, the one without
// a stop retired by the turn after it; a nested agent's own turn; a compaction
// the agent announced twice.
function journal() {
  const events = [];
  let seq = 1;
  const push = (type, extra) => events.push(ev(seq++, type, extra));
  for (let turn = 1; turn <= 40; turn++) {
    push('turn_start', { turnId: `${G1}:${turn}:a` });
    for (let i = 0; i < 3; i++) push('thought', { text: 'thinking', turnId: `${G1}:${turn}:a`, append: i > 0 });
    push('usage', { turnId: `${G1}:${turn}:a`, usage: { used: 1000 } });
    push('stop', { turnId: `${G1}:${turn}:a`, stopReason: 'end_turn', busy: false, pendingTurns: 0, response: detail(1_000_000 * turn, 970_000 * turn, 1_000) });
  }
  push('turn_start', { turnId: `${G1}:41:a` }); push('thought', { text: 'cut off', turnId: `${G1}:41:a` });   // its stop never came
  push('turn_start', { turnId: `${G1}:42:a` }); push('tool_call', { turnId: `${G1}:42:a`, name: 'bash' });
  push('stop', { turnId: `${G1}:42:a`, stopReason: 'cancelled', submitted: false });
  push('turn_start', { turnId: `${G1}:43:a` }); push('thought', { text: 'last', turnId: `${G1}:43:a` });
  push('stop', { turnId: `${G1}:43:a`, stopReason: 'end_turn', busy: false, pendingTurns: 0, response: detail(976_332, 965_184, 1_882) });
  push('turn_start', { turnId: 'n1', sessionId: NESTED, inherited: true, parentToolCallId: 'call_1' });
  push('stop', { turnId: 'n1', sessionId: NESTED, inherited: true, parentToolCallId: 'call_1', stopReason: 'end_turn',
    response: { _meta: { quota: { token_count: { total_tokens: 50, input_tokens: 50, cached_input_tokens: 40, cache_write_input_tokens: 0, output_tokens: 10 } } } } });
  push('compaction', { status: 'completed', compactionId: 'c1', summary: 'long summary' });
  push('compaction', { status: 'completed', compactionId: 'c1', ts: undefined });     // the agent repeats it, without a timestamp
  push('compaction_chunk', { compactionId: 'c1', content: { type: 'text', text: '…' } });
  push('compaction', { status: 'completed', compactionId: 'c2' });
  return events;
}
const reconnect = since => [
  ev(since + 1, 'turn_start', { turnId: `${G2}:44:a`, generation: G2 }),
  ev(since + 2, 'thought', { turnId: `${G2}:44:a`, generation: G2, text: 'after the drop' }),
  ev(since + 3, 'stop', { turnId: `${G2}:44:a`, generation: G2, stopReason: 'end_turn', response: detail(7, 0, 0) }),
];

test('the boundaries, folded, are the whole stream replayed — every rule that settles a turn or sums its tokens', () => {
  const events = journal(), whole = replay(events, {}, initialState());
  const folded = foldTurnBoundaries(boundariesOf(events), {});
  // A turn only carries `usage` once a `usage` event or a stop has reached it,
  // and a stop writes `null` when none had. So the replay side is brought to
  // what a stop alone leaves — a reading replaced by null, an absent key left
  // absent — and everything else must already be the same.
  const withoutLiveReading = turns => Object.fromEntries(Object.entries(turns)
    .map(([scope, turn]) => [scope, turn.usage && typeof turn.usage === 'object' ? { ...turn, usage: null } : turn]));
  assert.deepEqual(folded.turns, withoutLiveReading(whole.turns));
  assert.deepEqual(folded.compactions, whole.compactions);
  // The one thing not carried: a turn's live context reading, from `usage`
  // events — 2,056 of them against 84 boundaries in the real journal. It is
  // stored by the reducer and read by no whole-Session figure.
  assert.equal(Object.values(whole.turns).filter(turn => turn.usage && typeof turn.usage === 'object').length, 40, 'the full replay has it for the forty turns that reported it');
  assert.ok(Object.values(folded.turns).every(turn => turn.usage == null), 'and the fold carries none of it');
  for (const read of [sessionStats, usageRollup])
    assert.deepEqual(read({ turns: folded.turns, running: false }), read({ turns: whole.turns, running: false }), read.name + ' is the same');
  const turns = Object.values(folded.turns);
  assert.equal(turns.length, 44, '43 of the root Session and 1 of the nested agent');
  const stats = sessionStats({ turns: folded.turns, running: false });
  assert.deepEqual([stats.completed, stats.cancelled, stats.interrupted], [42, 1, 1], '41 completed, the cancelled one, the one retired by the next turn, and the nested turn');
  const announced = events.find(e => e.type === 'compaction' && e.compactionId === 'c1');
  assert.deepEqual(folded.compactions, { [ROOT + '|c1']: announced.ts, [ROOT + '|c2']: events.find(e => e.type === 'compaction' && e.compactionId === 'c2').ts },
    'one entry per compaction id, keeping the stamp of the first announcement');
});

test('the token figure is the sum over every reporting turn, and equals arithmetic done on the raw stops', () => {
  const events = journal(), folded = foldTurnBoundaries(boundariesOf(events), {});
  const rollup = usageRollup(folded);
  let total = 0, read = 0;
  for (const e of events) if (e.type === 'stop' && e.response?.usage) { total += e.response.usage.totalTokens; read += e.response.usage.cachedReadTokens; }
  assert.equal(rollup.total, total + 50, 'the forty big turns, the last one, and the nested turn under snake_case');
  assert.equal(rollup.cacheRead, read + 40);
  assert.equal(rollup.reportedTurns, 42, 'the cancelled turn reported nothing and is not counted as if it had');
});

test('a page of the stream is not the Session: six turns are a small share of the whole', () => {
  const folded = foldTurnBoundaries(boundariesOf(journal()), {});
  const all = Object.values(folded.turns).filter(turn => turn.tokens).sort((a, b) => a.startSeq - b.startSeq);
  const page = Object.fromEntries(all.slice(-6).map((turn, i) => ['p' + i, turn]));
  const pageRollup = usageRollup({ turns: page }), wholeRollup = usageRollup(folded);
  assert.equal(sessionStats({ turns: page, running: false }).completed, 6);
  assert.equal(sessionStats({ turns: folded.turns, running: false }).completed, 42);
  const sum = turns => Object.values(turns).reduce((total, turn) => total + (turn.tokens?.total || 0), 0);
  assert.equal(pageRollup.total, sum(page), 'the last six turns alone');
  assert.equal(wholeRollup.total, sum(folded.turns), 'the whole');
  assert.equal(pageRollup.total, 154_976_382);
  assert.equal(wholeRollup.total, 820_976_382);
  assert.ok(pageRollup.total < wholeRollup.total / 5, 'under a fifth of the whole');
});

test('one reconnect does not reset the count: the fold crosses a generation change, a live replay does not', () => {
  const events = journal(), later = reconnect(events.at(-1).seq);
  const live = replay([...events, ...later], {}, initialState());
  const folded = foldTurnBoundaries(boundariesOf([...events, ...later]), {});
  assert.equal(Object.keys(live.turns).length, 1, 'a live view starts over on a new generation — 43 turns gone');
  assert.equal(Object.keys(folded.turns).length, 45, 'the whole-Session fold keeps all of them and adds the new one');
  assert.equal(sessionStats({ turns: folded.turns, running: false }).completed, 43);
  assert.equal(usageRollup(folded).total, usageRollup(foldTurnBoundaries(boundariesOf(events), {})).total + 7);
  // and it does not depend on the wire having left the field out
  const withGeneration = foldTurnBoundaries([...boundariesOf(events), ...later], {});
  assert.deepEqual(withGeneration, folded);
});

test('a turn that began under one generation and ended under the next is one completed turn', () => {
  const events = journal().slice(0, -4);                                  // drop the compactions
  const across = [ev(900, 'turn_start', { turnId: 'span' }), ev(901, 'stop', { turnId: 'span', generation: G2, stopReason: 'end_turn', response: detail(10, 0, 0) })];
  const folded = foldTurnBoundaries(boundariesOf([...events, ...across]), {});
  const span = Object.values(folded.turns).find(turn => turn.startSeq === 900);
  assert.equal(span.status, 'completed');
  assert.equal(span.endSeq, 901);
});

test('mergeLedgerTurns: the ledger covers the journal through a sequence; a live turn wins only if it moved past it', () => {
  const ledger = { a: { status: 'running', startSeq: 10 }, b: { status: 'completed', startSeq: 20, endSeq: 30 }, c: { status: 'interrupted', startSeq: 40 } };
  assert.deepEqual(mergeLedgerTurns(ledger, {}, 100), ledger, 'no live turns: the ledger itself');
  assert.deepEqual(mergeLedgerTurns(ledger, { a: { status: 'running', startSeq: 10 }, b: { status: 'completed', startSeq: 20, endSeq: 30 } }, 100), ledger,
    'older turns are the ledger’s, not doubled');
  const later = { b: { status: 'completed', startSeq: 20, endSeq: 130, tokens: { total: 5 } } };
  assert.equal(mergeLedgerTurns(ledger, later, 100).b.endSeq, 130, 'settled after the cut: the live reading wins');
  const begun = { d: { status: 'running', startSeq: 150 } };
  assert.deepEqual(Object.keys(mergeLedgerTurns(ledger, begun, 100)), ['a', 'b', 'c', 'd'], 'begun after the cut: added');
  const runningAtCut = { a: { status: 'running', startSeq: 10 } };
  assert.equal(mergeLedgerTurns({ a: { status: 'completed', startSeq: 10, endSeq: 5 } }, runningAtCut, 100).a.status, 'completed', 'a live turn still running does not un-settle one the journal settled');
  const retired = { a: { status: 'interrupted', startSeq: 10, stopReason: 'lost' } };
  assert.equal(mergeLedgerTurns({ a: { status: 'running', startSeq: 10 } }, retired, 100).a.status, 'interrupted', 'retired by a turn the ledger has not seen: not left running');
  assert.deepEqual(mergeLedgerTurns(null, undefined, undefined), {}, 'nothing known is nothing');
});

test('dockState: a complete window is given its own state; a short one is given nothing until the whole is known', () => {
  const folded = foldTurnBoundaries(boundariesOf(journal()), {});
  const lastSeq = Math.max(...Object.values(folded.turns).map(turn => turn.endSeq ?? turn.startSeq));
  const state = { hasEarlier: true, turns: { p: { status: 'completed', startSeq: 5, endSeq: 6, tokens: { total: 1 } } }, compactions: {}, running: false, usage: { used: 5, size: 100 }, config: { model: 'm' }, binding: { startedAt: 1 } };
  const complete = { ...state, hasEarlier: false };
  assert.equal(dockState(complete, null), complete, 'untouched');
  assert.deepEqual(dockState(state, null).turns, {}, 'not yet');
  assert.deepEqual(dockState(state, { status: 'failed', turns: folded.turns, lastSeq }).turns, {}, 'failed: withheld, not partly shown');
  // A ledger that does not say how far it read is no ledger. Without a cut every
  // loaded turn would pass as one from after it, and the page would be shown as
  // the Session — the very thing this replaces.
  for (const lastSeq of [undefined, null, 0, -1, NaN, '666878', 1.5])
    assert.deepEqual(dockState(state, { status: 'ready', turns: folded.turns, lastSeq }).turns, {}, 'ready without a sound cut (' + lastSeq + '): withheld');
  const whole = dockState(state, { status: 'ready', turns: folded.turns, compactions: folded.compactions, lastSeq });
  assert.equal(sessionStats(whole).completed, 42, 'the whole Session');
  assert.equal(whole.usage, state.usage, 'current context is passed through');
  assert.equal(whole.binding, state.binding, 'and the Session age');
  assert.deepEqual(whole.compactions, folded.compactions);
  assert.equal(turnSignature(state.turns), 6);
});

test('dockState: a turn the journal left running is over once the owner is idle, and only then', () => {
  const turns = { x: { status: 'running', startSeq: 3 }, y: { status: 'completed', startSeq: 1, endSeq: 2 } };
  const page = { hasEarlier: true, turns: {}, compactions: {}, running: false };
  assert.equal(dockState(page, { status: 'ready', turns, lastSeq: 10 }).turns.x.status, 'interrupted', 'owner idle: its stop was lost');
  assert.equal(dockState(page, { status: 'ready', turns, lastSeq: 10 }).turns.y.status, 'completed', 'a settled turn is never rewritten');
  assert.equal(dockState({ ...page, running: true }, { status: 'ready', turns, lastSeq: 10 }).turns.x.status, 'running', 'owner busy: it may still be working');
  assert.equal(dockState({ ...page, running: undefined }, { status: 'ready', turns, lastSeq: 10 }).turns.x.status, 'running', 'owner has said nothing: no opinion');
});

test('turnSignature changes when a turn starts or settles, and not when an older page loads', () => {
  const running = { a: { status: 'running', startSeq: 10 } };
  assert.equal(turnSignature(running), 10);
  assert.equal(turnSignature({ a: { status: 'completed', startSeq: 10, endSeq: 14 } }), 14, 'settled');
  assert.equal(turnSignature({ ...running, older: { status: 'completed', startSeq: 2, endSeq: 3 } }), 10, 'an older page changes nothing');
  assert.equal(turnSignature({}), 0);
  assert.equal(turnSignature(undefined), 0);
});

test('the pane asks only while the window is short, drops stale answers, and gives the two counting pills the whole', () => {
  const src = readFileSync(new URL('../src/client/chat.js', import.meta.url), 'utf8');
  const ast = parse(src, { ecmaVersion: 'latest', sourceType: 'module' });
  const pane = ast.body.find(n => n.type === 'FunctionDeclaration' && n.id.name === 'ConnectedChatPane').body;
  const body = src.slice(pane.start, pane.end);
  assert.match(body, /if\(!bindingId\|\|!state\.hasEarlier\)return;/, 'a complete window never asks');
  assert.match(body, /api\('acpTurnBoundaries',\{id:bindingId,dshSessionId:sid\}\)/, 'asked with the binding and the DSH Session, like every other read');
  assert.match(body, /if\(!current\)return;/, 'an answer for a binding no longer on screen is dropped');
  assert.match(body, /\},\(\)=>\{if\(current\)setLedger\(\{bindingId,status:'failed'\}\);\}\);/, 'a failed call is a failed ledger, not a stale one');
  assert.match(body, /\},\[bindingId,sid,state\.hasEarlier,boundarySeq\]\);/, 'and again when a turn starts or settles');
  assert.match(body, /const dock=dockState\(state,ledger\?\.bindingId===bindingId\?ledger:null\);/, 'a ledger kept from another binding is not used');
  assert.match(body, /const bindingId=state\.binding\?\.id, boundarySeq=turnSignature\(state\.turns\);/, 'the signature comes from the loaded turns');
  // the two counting pills read the whole; the context meter reads now
  assert.match(body, /h\(SessionStatsPill,\{state:dock\}\),h\(UsagePill,\{state:dock\}\),h\(UsageMeter,\{state\}\)/);
  assert.doesNotMatch(body, /h\(SessionStatsPill,\{state\}\)|h\(UsagePill,\{state\}\)/, 'no pill is left counting the page');
  assert.match(src, /import \{ dockState, foldTurnBoundaries, turnSignature \} from '\.\/session-ledger-model\.js';/);
  // the usage view itself is untouched: it still reads only what it is given
  const usage = readFileSync(new URL('../src/client/usage.js', import.meta.url), 'utf8');
  assert.match(usage, /const stats=sessionStats\(state\);/);
  assert.match(usage, /const rollup=usageRollup\(state\);/);
  assert.doesNotMatch(usage, /acpTurnBoundaries|hasEarlier|ledger/, 'the view knows nothing of where the turns came from');
});
