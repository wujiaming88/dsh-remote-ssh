import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { AcpSession } from '../lib/acp.js'
import { sessionActivityState } from '../lib/session-activity.js'
import { replay } from '../src/client/events.js'
import { transcriptEntries } from '../src/client/transcript-model.js'
import { settledTurnSummaries, turnSummaryText } from '../src/client/turn-summary-model.js'

// A real journal, reduced to the order of its records (tests/fixtures/agent-turn-journal.json): the last pieces of
// the reply to a turn the person began, the work the Agent then went on with by itself, and the next message the
// person sent. The records are fed to the Host as the transport would deliver them, and what the Host writes is
// given to the page. In the owner's journal this work carried no turn and drew as one group per record.

const fixture = JSON.parse(readFileSync(new URL('./fixtures/agent-turn-journal.json', import.meta.url), 'utf8'))
const records = fixture.records
const scopeOf = turnId => JSON.stringify(['remote-fixture', turnId])
// What the page draws for the records of one turn: its rows, its groups of steps, and the groups that hold one record.
function drawn(entries, turnId) {
  const own = entries.filter(entry => entry.scope === scopeOf(turnId))
  const process = own.filter(entry => entry.kind === 'process')
  return { rows: own.length, groups: process.length, singleRecordGroups: process.filter(entry => entry.items.length === 1).length,
    replies: own.filter(entry => entry.kind === 'item' && entry.item.type === 'assistant').length,
    userBubbles: own.filter(entry => entry.kind === 'item' && entry.item.type === 'user').length }
}

test('as the journal is, with no turn on the Agent’s work, the page draws one group per record and no row for the turn', () => {
  // Read while the turn the person began next is still in flight, as the journal stood at that moment.
  const page = replay(records, { busy: true })
  const entries = transcriptEntries(page.items, { turns: page.turns })
  const loose = entries.filter(entry => entry.kind === 'process' ? !entry.items.some(item => item.tool?.turnId ?? item.turnId) : entry.kind === 'item' && !(entry.item.tool?.turnId ?? entry.item.turnId))
  const process = loose.filter(entry => entry.kind === 'process')
  assert.equal(process.length, 61, '25 stretches of thought and 36 tool calls, each a group of its own — the study’s 61')
  assert.equal(process.filter(entry => entry.items.length === 1).length, 61)
  assert.equal(loose.filter(entry => entry.kind === 'item' && entry.item.type === 'assistant').length, 1)
  assert.equal(settledTurnSummaries(entries, page.turns).size, 1, 'only the turn the person began has a row')
  assert.equal(page.turns[scopeOf('turn-of-the-person')].status, 'completed', 'the turn the person began before is a turn, ended by its own report')
})

test('through the Host’s rule the same records are one turn the Agent began: running while it is open, every record in it, ended by the person’s next message, and drawn as a turn', async t => {
  const gates = []
  const controller = {
    prompt() { let resolve; const promise = new Promise(done => { resolve = done }); const gate = { promise, resolve }; gates.push(gate); return promise },
    async cancel() { return true }, async setMode() { return {} }, async dispose() {}, async close() {},
    ready: Promise.resolve({ sessionId: 'remote-fixture', sessionResponse: { sessionId: 'remote-fixture', modes: { currentModeId: 'default', availableModes: [{ id: 'default' }] } }, initialize: { agentCapabilities: { promptCapabilities: {} }, _meta: { steering: { supported: true } } } }),
  }
  const out = []
  const session = new AcpSession({ profile: { id: 'replay', host: 'replay.invalid', user: 'replay', authMethod: 'kerberos' }, agent: 'claude', cwd: '/tmp', remotePath: '/remote', permission: 'default', startTimeoutMs: 1000,
    connectImpl: () => controller, onEvent: event => out.push(event) })
  t.after(() => session.dispose().catch(() => {}))
  await session.start()
  // The update a record was made from, as far as the Host's rule reads it.
  const update = record => ({ thought: () => ({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: record.text } }),
    text: () => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: record.text } }),
    tool_call: () => ({ sessionUpdate: 'tool_call', toolCallId: record.toolCallId, name: record.name, kind: record.kind, status: record.status, title: record.title }),
    tool_call_update: () => ({ sessionUpdate: 'tool_call_update', toolCallId: record.toolCallId, status: record.status }),
    usage: () => ({ sessionUpdate: 'usage_update', used: record.used, size: record.size }) }[record.type]?.())
  const settle = async () => { for (let index = 0; index < 40; index++) await new Promise(resolve => setImmediate(resolve)) }
  let seen = 0
  const stamp = ts => { for (; seen < out.length; seen++) out[seen].ts = ts }
  session.prompt('the request before', { requestId: 'request-of-the-person' })
  let whileOpen = null, firstWork = null
  for (const record of records) {
    if (record.type === 'stop') { gates.shift()?.resolve({ stopReason: record.stopReason }); await settle(); stamp(record.ts); continue }
    if (record.type === 'user_message') {
      // The Host's word while the Agent's turn was open is taken as it stood, right before the person's message.
      whileOpen = { busy: session.state().busy, pendingTurns: session.state().pendingTurns, row: sessionActivityState(session.state()).status }
      session.prompt(record.text, { requestId: record.requestId }); stamp(record.ts)
      continue
    }
    if (record.type === 'turn_start') continue // the Host writes the turn's start itself
    session._emitUpdate(update(record), { sessionId: 'remote-fixture' })
    if (!firstWork && out.at(-1).type === 'thought') firstWork = out.at(-2)
    stamp(record.ts)
  }
  await settle()
  // What the Host wrote.
  const starts = out.filter(event => event.type === 'turn_start' && event.initiator === 'agent')
  assert.equal(starts.length, 1, 'one turn the Agent began')
  const [agentStart] = starts
  assert.equal(firstWork, agentStart, 'it opens with the first record of the work, a thought')
  assert.equal(agentStart.submitted, false); assert.equal(agentStart.requestId, undefined); assert.equal(agentStart.content, undefined)
  assert.deepEqual(whileOpen, { busy: true, pendingTurns: 0, row: 'running' }, 'while it was open the Host reported the Session running, with nothing of the person’s pending, and its row said so')
  // From the Agent's first work on; a reading of usage that arrived before it is not work begun.
  const work = records.slice(records.findIndex(record => record.type === 'thought' && !record.turnId)).filter(record => ['thought', 'tool_call', 'tool_call_update', 'text', 'usage'].includes(record.type))
  assert.equal(out.filter(event => event.type === 'usage' && event.turnId === undefined).length, 1, 'the reading of usage before the first work belongs to no turn')
  const stamped = out.filter(event => event.turnId === agentStart.turnId)
  assert.equal(stamped.filter(event => event.type !== 'turn_start' && event.type !== 'stop').length, work.length, 'every record of the work belongs to the turn')
  assert.equal(stamped.filter(event => event.type === 'tool_call').length, 36)
  assert.equal(stamped.some(event => event.type === 'user_message'), false, 'and no message anybody wrote is in it')
  const [agentStop, message] = out.filter(event => ['stop', 'user_message'].includes(event.type)).slice(-2)
  assert.equal(agentStop.turnId, agentStart.turnId); assert.equal(agentStop.stopReason, 'superseded'); assert.equal(agentStop.initiator, 'agent')
  assert.equal(out[out.indexOf(agentStop) + 1], message, 'it ends right before the person’s message is recorded: nobody reported it complete')
  assert.equal(message.turnId === agentStart.turnId, false)
  assert.equal(session.state().busy, true, 'the person’s turn is in flight'); assert.equal(session.state().pendingTurns, 1)
  // What the page draws from it: the turn as it stood while it ran, and as it ended.
  const open = replay(out.slice(0, out.indexOf(agentStop)), { busy: true })
  assert.equal(open.running, true)
  assert.deepEqual(drawn(transcriptEntries(open.items, { turns: open.turns }), agentStart.turnId), { rows: 2, groups: 1, singleRecordGroups: 0, replies: 1, userBubbles: 0 },
    'its steps are one group of the turn and its reply one row: no group of a single record, no bubble of a message')
  const page = replay(out, { busy: true })
  const turn = page.turns[scopeOf(agentStart.turnId)]
  assert.equal(turn.status, 'interrupted'); assert.equal(turn.stopReason, 'superseded'); assert.equal(turn.initiator, 'agent')
  assert.deepEqual(drawn(transcriptEntries(page.items, { turns: page.turns }), agentStart.turnId), { rows: 2, groups: 1, singleRecordGroups: 0, replies: 1, userBubbles: 0 })
  const summary = settledTurnSummaries(transcriptEntries(page.items, { turns: page.turns }), page.turns).get(scopeOf(agentStart.turnId))
  assert.equal(turnSummaryText(summary, key => key).label, 'flow.turnSuperseded', 'its one row says the turn ended because a new message took over')
  const personStart = out.filter(event => event.type === 'turn_start' && !event.initiator).at(-1)
  assert.equal(page.turns[scopeOf(personStart.turnId)].status, 'running', 'the person’s turn follows as a turn of their own')
  assert.equal(Object.hasOwn(page.turns[scopeOf(personStart.turnId)], 'initiator'), false)
  gates.at(-1)?.resolve({ stopReason: 'end_turn' }); await settle()
})
