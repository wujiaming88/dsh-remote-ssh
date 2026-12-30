// Whole-Session turns for the composer dock — and for the running line.
//
// The dock counted `state.turns`, and the browser holds one page of a long
// Session: on the journal this was found on it read "6 轮 · 33.5M tok · 97%"
// where the Session had 42 turns and 452.5M tokens. The Host now sends the
// journal's turn boundaries and the client folds them with its own reducer.
// The running line had the same fault in its own way: a turn that began before
// the newest page had no start the page knew, so for the rest of such a turn
// the line said 「深度求索中」 with no time and no kind.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'acorn';
import { initialState, replay, applySnapshot, reduceEvent } from '../src/client/events.js';
import { foldTurnBoundaries, mergeLedgerTurns, dockState, tailState, transcriptTurns, turnSignature } from '../src/client/session-ledger-model.js';
import { runningTailPresentation } from '../src/client/running-tail-model.js';
import { longTurnJournal, tailPage } from './helpers/long-turn-journal.mjs';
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

test('ACP v2 token_usage calls in the ledger give the dock and the loaded turn their complete tokens', () => {
  const calls = [
    { totalTokens: 23056, inputTokens: 22805, outputTokens: 251, cachedReadTokens: 0, cachedWriteTokens: 0 },
    { totalTokens: 24109, inputTokens: 24022, outputTokens: 87, cachedReadTokens: 23040, cachedWriteTokens: 0 },
  ];
  const scope = JSON.stringify([ROOT, 'v2-1']);
  const events = [
    ev(1, 'turn_start', { turnId: 'v2-1', initiator: 'agent' }),
    ev(2, 'token_usage', { turnId: 'v2-1', model: 'm', usage: calls[0] }),
    ev(3, 'token_usage', { turnId: 'v2-1', model: 'm', usage: calls[1] }),
    ev(4, 'stop', { turnId: 'v2-1', stopReason: 'end_turn', busy: false, pendingTurns: 0, response: { messageId: 'm', stopReason: 'end_turn' } }),
  ];
  const ledgerCore = foldTurnBoundaries(boundariesOf(events), {});
  const whole = { total: 47165, input: 23787, cacheRead: 23040, cacheWrite: 0, output: 338, cacheHit: 23040 / (23787 + 23040) * 100, model: 'm' };
  assert.deepEqual(ledgerCore.turns[scope].tokens, whole);
  // The page loaded turn_start, the first call and the stop, but not the second call.
  const page = { ...replay([events[0], events[1], events[3]], null, initialState()), hasEarlier: true, running: false };
  assert.equal(page.turns[scope].tokens.total, 23056, 'the loaded page alone has only part of the turn');
  const ledger = { status: 'ready', lastSeq: 4, ...ledgerCore };
  assert.equal(usageRollup(dockState(page, ledger)).total, 47165, 'the whole-session pill reads the complete ledger');
  const shown = transcriptTurns(page, ledger)[scope];
  assert.equal(shown.tokens.total, 47165, 'the loaded reply footer takes the complete ledger tokens');
  assert.equal(shown.initiator, 'agent', 'and keeps the loaded turn facts');
  assert.equal(shown.startSeq, 1); assert.equal(shown.status, 'completed');
  // A turn stopped after the ledger cut keeps its loaded tokens; a running turn has none to show yet.
  const liveOnly = { ...replay([events[0], events[1], { ...events[3], seq: 6 }], null, initialState()), hasEarlier: true, running: false };
  assert.equal(transcriptTurns(liveOnly, ledger)[scope].tokens.total, 23056);
  const running = { ...replay([events[0], events[1]], null, initialState()), hasEarlier: true, running: true };
  assert.equal(transcriptTurns(running, ledger)[scope].tokens, undefined);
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

test('the page asks only while the window is short, drops stale answers, and gives the two counting pills the whole', () => {
  const src = readFileSync(new URL('../src/client/session-ledger.js', import.meta.url), 'utf8');
  const ast = parse(src, { ecmaVersion: 'latest', sourceType: 'module' });
  const hook = ast.body.find(n => n.type === 'ExportNamedDeclaration' && n.declaration?.id?.name === 'useTurnLedger').declaration.body;
  const body = src.slice(hook.start, hook.end);
  assert.match(body, /if\s*\(!bindingId \|\| !state\?\.hasEarlier\) return;/, 'a complete window never asks — nor a page whose state is not there yet');
  assert.match(body, /api\('acpTurnBoundaries', \{ id: bindingId, dshSessionId \}\)/, 'asked with the binding and the DSH Session, like every other read');
  assert.match(body, /if \(!current\) return;/, 'an answer for a binding no longer on screen is dropped');
  // A failed call — refused, unreachable, unsound — is a failed ledger, not a stale one; and no handler for a rejection is
  // wanted: the page's own `api()` never rejects (src/client/api.js), so such a line would be one no behaviour reaches.
  assert.match(body, /setLedger\(result\?\.ok && Array\.isArray\(result\.boundaries\)\s*\? \{ bindingId, status: 'ready', lastSeq: result\.lastSeq, \.\.\.foldTurnBoundaries\(result\.boundaries, state\.config\) \}\s*: \{ bindingId, status: 'failed' \}\);/, 'a failed call is a failed ledger, not a stale one');
  assert.doesNotMatch(body, /\.catch\(|\}, \(\) =>/, 'nothing waits for a rejection that cannot happen');
  const call = readFileSync(new URL('../src/client/api.js', import.meta.url), 'utf8');
  assert.match(call, /catch \(error\) \{\s*return \{ ok: false, code: error\.name === 'AbortError' \? 'cancelled' : 'network_error', error: error\.message \};/, 'the page\'s api() answers every failure itself');
  assert.match(body, /\}, \[bindingId, dshSessionId, state\?\.hasEarlier, boundarySeq\]\);/, 'and again when a turn starts or settles');
  assert.match(body, /return ledger\?\.bindingId === bindingId \? ledger : null;/, 'a ledger kept from another binding is not used');
  assert.match(body, /const bindingId = state\?\.binding\?\.id, boundarySeq = turnSignature\(state\?\.turns\);/, 'the signature comes from the loaded turns');
  // Both places that draw the running line of a remote conversation ask through the one hook.
  const chat = readFileSync(new URL('../src/client/chat.js', import.meta.url), 'utf8');
  const pane = chat.slice(chat.indexOf('function ConnectedChatPane'));
  assert.match(pane, /const ledger=useTurnLedger\(state,sid\);/, 'the conversation page');
  const side = readFileSync(new URL('../src/client/side-chat.js', import.meta.url), 'utf8');
  assert.match(side, /const ledger = useTurnLedger\(state, dshSessionId\);/, 'and the side chat, which draws the same line');
  assert.match(chat, /import \{ useTurnLedger \} from '\.\/session-ledger\.js';/);
  assert.doesNotMatch(chat, /acpTurnBoundaries|foldTurnBoundaries|turnSignature/, 'the page itself no longer asks: the rule is in one place');
  // The running line is given the whole Session's turns (tailState), the dock the same (dockState); the transcript keeps
  // the page's own turns (whose initiator and start/end the ledger does not project) and takes only its complete token detail.
  assert.match(pane, /const dock=dockState\(state,ledger\);\s*const tail=tailState\(state,ledger\);/, 'the same ledger for the two');
  assert.match(pane, /const turns=React\.useMemo\(\(\)=>transcriptTurns\(state,ledger\),\[state\.turns,state\.hasEarlier,ledger\]\);/);
  assert.match(pane, /h\(RunningTail,\{state:tail,t\}\)/, 'the running line reads the merged turns');
  assert.match(side, /h\(RunningTail, \{ state: tailState\(state, ledger\), t \}\)/, 'and so does the side chat\'s');
  assert.match(pane, /h\(Transcript,\{guardItems:true,items:answeredItems,running:state\.running,turns,/, 'the conversation area keeps the page\'s own turns with ledger token detail overlaid');
  assert.match(chat, /import \{ dockState, tailState, transcriptTurns \} from '\.\/session-ledger-model\.js';/);
  // the two counting pills read the Host's whole-Session facts; the context meter reads now
  assert.match(pane, /h\(SessionStatsPill,\{metrics\}\),h\(UsagePill,\{state:dock\}\),h\(UsageMeter,\{state\}\)/);
  assert.doesNotMatch(pane, /h\(SessionStatsPill,\{state\}\)|h\(UsagePill,\{state\}\)/, 'no pill is left counting the page');
  // The usage view still reads only what it is given; the Host's step metrics
  // arrive from useSessionMetrics, not from the page or the turn ledger.
  const usage = readFileSync(new URL('../src/client/usage.js', import.meta.url), 'utf8');
  assert.match(usage, /const rollup=usageRollup\(state\);/);
  assert.doesNotMatch(usage, /sessionStats|formatElapsed|values.*state\.turns/, 'the native stats dialog reads measured metrics');
  assert.doesNotMatch(usage, /acpTurnBoundaries|hasEarlier|ledger/, 'the view knows nothing of where the turns came from');
});

test('why the conversation area keeps the page’s own turns: the Host’s record is not the whole history for it', () => {
  // The transcript reads of a turn what the running line does not: who began it (transcript.js, the row that says the Agent
  // began the turn) and, for a turn that ended, its start and its end (turn-summary-model.js, the duration on its summary row).
  // The record is the boundaries as the Host projects them (lib/turn-ledger.js)…
  const scope = JSON.stringify([owner.sessionId, 'turn-of-the-agent']), cut = owner.events.at(-1).seq + 2;
  const begun = { seq: cut, generation: owner.generation, sessionId: owner.sessionId, turnId: 'turn-of-the-agent', type: 'turn_start', initiator: 'agent', submitted: false, ts: owner.endedAt };
  assert.equal(projectBoundary(begun).initiator, undefined, '…and it keeps no word of who began a turn');
  // …so a turn the Agent began, whose start a page holds, would lose the row that says so on any page shorter than the
  // Session, where the record’s copy of a turn that has not moved since stands in for the page’s own.
  const holding = { ...replay([begun], host), connected: true, everConnected: true, hasEarlier: true };
  const record = { status: 'ready', lastSeq: cut, ...foldTurnBoundaries([projectBoundary(begun)], {}) };
  assert.equal(holding.turns[scope].initiator, 'agent', 'what the page itself knows');
  assert.equal(tailState(holding, record).turns[scope].initiator, undefined, 'what the merged turns would tell the transcript');
  // And a turn that ended after the record was read is the page’s turn wholesale: on a page that does not hold its start,
  // that turn has no start, where the whole history would give its summary a duration.
  const scopeLong = JSON.stringify([owner.sessionId, owner.turnId]);
  const stop = { seq: cut + 1, generation: owner.generation, sessionId: owner.sessionId, turnId: owner.turnId, type: 'stop', stopReason: 'end_turn', busy: false, pendingTurns: 0, ts: owner.endedAt + 1000 };
  const whole = { ...replay([...owner.events, stop], host), connected: true, everConnected: true };
  const ended = tailState(reduceEvent(page(), stop), ledgerOf(owner.events));
  assert.equal(typeof whole.turns[scopeLong].startedAt, 'number'); assert.equal(ended.turns[scopeLong].startedAt, undefined);
  assert.equal(ended.turns[scopeLong].status, 'completed', 'ended, as the page knows — which is all the running line needs');
});

// ---- The running line --------------------------------------------------------------------------------

// The journal of the owner's case, without its content (tests/fixtures/long-turn-journal.json): three short turns,
// then a turn that had written 133,541 records in 90.4 minutes when a command was running. A page opened then loads
// its newest 2,000 records, and among them there is no `turn_start`.
const owner = longTurnJournal();
const host = { id: 'binding', sessionId: owner.sessionId, busy: true };
const whole = () => { const state = replay(owner.events, host); Object.assign(state, { connected: true, everConnected: true }); return state; };
// What a page opened on that journal holds: its newest page, with the owner's word about the Session standing over the page's.
const page = ({ busy = true, events = tailPage(owner.events) } = {}) => {
  const previous = { ...applySnapshot(initialState(), host), connected: true, everConnected: true };
  return { ...replay(events, null, previous), running: busy, binding: previous.binding, connected: true, everConnected: true, hasEarlier: true };
};
const ledgerOf = events => ({ status: 'ready', lastSeq: events.at(-1).seq, ...foldTurnBoundaries(events.filter(e => TURN_BOUNDARY_TYPES.includes(e.type)).map(projectBoundary), {}) });
const words = (state, now) => { const line = runningTailPresentation(state, now, now); return line === null ? 'nothing' : `${line.state}${line.tools ? `/${line.tools.kind}×${line.tools.count}` : ''} ${line.seconds === null ? 'no time' : line.seconds + 's'}`; };

test('the running line, given the whole Session\'s turns, says of the newest page what it says of the whole history: the kind of the running call and the time since the start the Host recorded', () => {
  const all = whole(), newest = page(), ledger = ledgerOf(owner.events);
  assert.equal(tailPage(owner.events).filter(e => e.type === 'turn_start').length, 0, 'the page holds no start of the running turn');
  assert.equal(Object.keys(newest.turns).length, 1, 'the page knows the turn only by its usage readings');
  assert.equal(newest.turns[JSON.stringify([owner.sessionId, owner.turnId])].status, undefined, 'and not as open');
  const now = owner.endedAt;
  assert.equal(words(all, now), 'tools/execute×1 5422s', 'with the whole history');
  assert.equal(words(newest, now), 'diving no time', 'with the newest page alone: the app\'s sentence, no time and no kind — the defect');
  const merged = tailState(newest, ledger);
  assert.equal(words(merged, now), 'tools/execute×1 5422s', 'with the Host\'s record: as with the whole history');
  assert.deepEqual(runningTailPresentation(merged, now, now), runningTailPresentation(all, now, now));
  assert.equal(merged.turns[JSON.stringify([owner.sessionId, owner.turnId])].startedAt, owner.startedAt, 'counted from the start the Host recorded, 1 h 30 min 22 s before');
  assert.equal(words(merged, now + 1000), 'tools/execute×1 5423s', 'and from that start at every later instant');
  assert.equal(words(merged, owner.startedAt), 'tools/execute×1 1s', 'at least one second, as DSH shows');
  assert.equal(words(merged, owner.startedAt - 1), 'tools/execute×1 no time', 'a clock that has not reached the start the Host reported shows no time');
  // A moment earlier the command had not been announced: the thought was still being written.
  const before = owner.events.slice(0, -1), beforeWhole = { ...replay(before, host), connected: true, everConnected: true };
  assert.equal(words(tailState(page({ events: tailPage(before) }), ledgerOf(before)), before.at(-1).ts), 'diving 5422s');
  assert.equal(words(beforeWhole, before.at(-1).ts), 'diving 5422s', 'as with the whole history, where nothing runs either');
  // Everything else of the page is the page\'s own.
  assert.equal(merged.items, newest.items); assert.equal(merged.running, true); assert.equal(merged.binding, newest.binding); assert.equal(merged.usage, newest.usage);
});

test('tailState: a complete window, or a record not at hand, leaves the state untouched — the page\'s own turns are never replaced by nothing', () => {
  const newest = page(), ledger = ledgerOf(owner.events), complete = { ...newest, hasEarlier: false };
  assert.equal(tailState(complete, ledger), complete, 'the page holds the whole Session: nothing to add');
  assert.equal(tailState(newest, null), newest, 'not asked, or not yet answered');
  assert.equal(tailState(newest, { bindingId: 'b', status: 'failed' }), newest, 'could not be read');
  for (const lastSeq of [undefined, null, 0, -1, NaN, '256788', 1.5])
    assert.equal(tailState(newest, { status: 'ready', turns: ledger.turns, lastSeq }), newest, 'ready without a sound cut (' + lastSeq + ')');
  assert.equal(tailState(null, ledger), null); assert.equal(tailState(undefined, ledger), undefined);
  assert.deepEqual(tailState(newest, ledger).turns[JSON.stringify([owner.sessionId, owner.turnId])], { status: 'running', startSeq: owner.events.find(e => e.type === 'turn_start' && e.turnId === owner.turnId).seq, startedAt: owner.startedAt },
    'at hand: the turn as the Host recorded it, which is also what the whole history knows it as');
  // The dock counts the same turns it did.
  assert.equal(Object.values(dockState(newest, ledger).turns).length, 4); assert.equal(Object.values(tailState(newest, ledger).turns).length, 4);
});

test('a turn the page knows to have ended is never shown as running, whoever knows it first', () => {
  const newest = page(), ledger = ledgerOf(owner.events), scope = JSON.stringify([owner.sessionId, owner.turnId]);
  // The stop reaches the page after the record was read: the page's own reading is the newer one.
  const stop = { seq: owner.events.at(-1).seq + 1, generation: owner.generation, sessionId: owner.sessionId, turnId: owner.turnId, type: 'stop', stopReason: 'end_turn', busy: false, pendingTurns: 0, ts: owner.endedAt + 1000 };
  const ended = reduceEvent({ ...newest, running: true }, stop);
  assert.equal(ended.turns[scope].status, 'completed');
  assert.equal(runningTailPresentation(tailState(ended, ledger), stop.ts, stop.ts), null, 'the record still says running: the page\'s turn ended later, and wins');
  // The same stop, in a record read after it: the record says it too.
  const later = ledgerOf([...owner.events, stop]);
  assert.equal(runningTailPresentation(tailState(page({ busy: false }), later), stop.ts, stop.ts), null, 'and no line is left for it');
  // The Session runs on with a queued message: between two turns there is no open turn to time.
  const between = { ...ended, running: true };
  assert.equal(words(tailState(between, ledger), stop.ts), 'diving no time');
  // The owner says the Session is idle and a stop was lost: a turn only the record knows is over, and there is no line — as with the whole history.
  const idle = { ...newest, running: false };
  assert.equal(tailState(idle, ledger).turns[scope].status, 'interrupted');
  assert.equal(runningTailPresentation(tailState(idle, ledger), owner.endedAt, owner.endedAt), null);
  const wholeIdle = applySnapshot({ ...whole(), running: true }, { busy: false });
  assert.equal(wholeIdle.turns[scope].status, 'interrupted'); assert.equal(runningTailPresentation(wholeIdle, owner.endedAt, owner.endedAt), null);
  // A turn the page itself still shows as open when the Session stops keeps the row\'s slot, as it does without a record. Here the page
  // was opened just as the long turn began, so its start is on the page; then the Agent failed without a stop.
  const begun = owner.events.findIndex(e => e.type === 'turn_start' && e.turnId === owner.turnId);
  const opening = page({ events: owner.events.slice(0, begun + 3), busy: true });
  assert.equal(opening.turns[scope].status, 'running', 'the page knows the turn as open, from its own start record');
  const failure = { seq: begun + 4, generation: owner.generation, sessionId: owner.sessionId, type: 'error', fatal: true, message: 'The remote agent ended', ts: owner.endedAt };
  const failed = reduceEvent(opening, failure);
  assert.equal(failed.running, false); assert.equal(failed.turns[scope].status, 'running');
  const held = runningTailPresentation(tailState(failed, { ...ledgerOf(owner.events.slice(0, begun + 3)), lastSeq: begun + 3 }), failure.ts, failure.ts);
  assert.deepEqual([held.state, held.holding, held.ticking, held.seconds], ['diving', true, false, null], 'unseen, in its slot');
  assert.deepEqual(runningTailPresentation(failed, failure.ts, failure.ts), held, 'exactly as without the record');
});

test('a turn with appended input is timed from the turn\'s own start; so is a turn the Agent began that outgrew the page', () => {
  const scope = JSON.stringify([owner.sessionId, owner.turnId]);
  // The fixture's turn had four messages injected while it ran (tests/fixtures/long-turn-journal.json). None of them begins it.
  assert.equal(whole().items.filter(item => item.type === 'user' && item.delivery === 'steered').length, 4);
  const start = owner.events.find(e => e.type === 'turn_start' && e.turnId === owner.turnId);
  const firstInjection = owner.events.find(e => e.type === 'user_message' && e.delivery === 'steered');
  assert.ok(firstInjection.ts > start.ts + 100000, 'the first came long after the start');
  assert.equal(tailState(page(), ledgerOf(owner.events)).turns[scope].startedAt, start.ts, 'the Host\'s record of the start, not of the first message sent into the turn');
  // A minute after that turn ended the Agent began one of its own, and it too wrote more than one page: 2,500 records, then a command.
  const agentTurn = 'turn-of-the-agent', after = owner.events.at(-1).seq, at = owner.endedAt + 60000;
  const own = [{ seq: after + 1, generation: owner.generation, sessionId: owner.sessionId, turnId: owner.turnId, type: 'stop', stopReason: 'end_turn', busy: false, pendingTurns: 0, ts: owner.endedAt + 1000 },
    { seq: after + 2, generation: owner.generation, sessionId: owner.sessionId, turnId: agentTurn, type: 'turn_start', initiator: 'agent', submitted: false, ts: at }];
  for (let index = 0; index < 2500; index++) own.push({ seq: after + 3 + index, generation: owner.generation, sessionId: owner.sessionId, turnId: agentTurn, type: 'thought', text: 'Working ', messageId: 'own-thought', append: index > 0, ts: at + index * 4 });
  own.push({ seq: after + 2503, generation: owner.generation, sessionId: owner.sessionId, turnId: agentTurn, type: 'tool_call', toolCallId: 'own-call', name: 'Bash', kind: 'execute', status: 'pending', title: 'A command', ts: at + 10100 });
  const events = [...owner.events, ...own], newest = page({ events: tailPage(events) }), ledger = ledgerOf(events), now = own.at(-1).ts;
  assert.equal(tailPage(events).filter(e => e.type === 'turn_start').length, 0, 'the newest page holds no start');
  assert.equal(words({ ...replay(events, host), connected: true, everConnected: true }, now), 'tools/execute×1 10s', 'with the whole history');
  assert.equal(words(newest, now), 'diving no time', 'with the newest page alone');
  assert.equal(words(tailState(newest, ledger), now), 'tools/execute×1 10s', 'with the Host\'s record: the same, from the start the Host recorded for it');
  assert.equal(tailState(newest, ledger).turns[JSON.stringify([owner.sessionId, agentTurn])].initiator, undefined, 'who began it is not the record\'s to say; nothing is invented');
});
