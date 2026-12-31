import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { AcpSession } from '../lib/acp.js'
import { sessionActivityState } from '../lib/session-activity.js'
import { replay } from '../src/client/events.js'

// A turn the Agent began: work it reports for the Session while no turn of the person's is in flight. The Host
// registers a turn for it, says the Session is running, and ends it only by what the Agent or the person did.
// The Agent here is a stand-in for the transport: it is fed the updates the protocol allows.

const defer = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); promise.catch(() => {}); return { promise, resolve, reject } }
const tick = () => new Promise(resolve => setImmediate(resolve))
const profile = { id: 'p', host: 'example.invalid', user: 'alice', authMethod: 'kerberos' }

// A Session whose Agent is up and idle, and the stand-in adapter it speaks to.
function fixture(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-acp-agent-turn-'))
  t.after(() => { assert.equal(dirname(resolve(dir)), resolve(tmpdir())); rmSync(dir, { recursive: true, force: true }) })
  const calls = [], prompts = [], cancels = []
  let fatal = null, failCancel = false
  const controller = {
    prompt(value) { calls.push(value); const gate = defer(); prompts.push(gate); return gate.promise },
    async cancel() { cancels.push('session/cancel'); if (failCancel) throw new Error('link gone'); prompts.at(-1)?.resolve({ stopReason: 'cancelled' }); return true },
    async setMode() { return {} },
    async dispose() { this.disposed = true }, async close() { this.closed = true },
    ready: Promise.resolve({ sessionId: 'remote-1', sessionResponse: { sessionId: 'remote-1', modes: { currentModeId: 'default', availableModes: ['default'].map(id => ({ id })) } }, initialize: { agentCapabilities: { promptCapabilities: { image: true } }, _meta: { steering: { supported: true } } } }),
  }
  const session = new AcpSession({ profile, agent: 'claude', cwd: dir, remotePath: '/remote', permission: 'default', startTimeoutMs: 1000, ...overrides,
    connectImpl: args => { fatal = args.onFatal; return controller } })
  const root = { sessionId: 'remote-1' }
  const update = (sessionUpdate, extra = {}, notification = root) => session._emitUpdate({ sessionUpdate, ...extra }, notification)
  const types = () => session.bufferedEvents().map(event => event.type)
  const stops = () => session.bufferedEvents().filter(event => event.type === 'stop')
  const f = { session, controller, calls, prompts, cancels, update, types, stops, failCancel: () => { failCancel = true }, kill: error => fatal(error) }
  f.start = async () => { await session.start(); session.events.splice(0); return f }
  return f
}
const thought = (f, text = 'thinking') => f.update('agent_thought_chunk', { content: { type: 'text', text } })
const idle = (f, extra = {}) => f.update('state_update', { state: 'idle', ...extra })
// One person's turn, begun and ended, so that the Session is back to idle with history behind it.
async function personTurn(f, text = 'look') {
  const prompt = f.session.prompt(text); await tick()
  f.prompts.at(-1).resolve({ stopReason: 'end_turn' }); await prompt; await tick()
}

test('work the Agent reports with no prompt in flight is a turn it began: its start is written first, the work carries its id, and no message of anyone is in it', async t => {
  const f = await fixture(t).start()
  const before = f.session.eventSeq
  for (const [sessionUpdate, extra] of [['usage_update', { used: 10 }], ['available_commands_update', { availableCommands: [{ name: 'review' }] },], ['notice', { title: 'a notice' }], ['compaction_update', { compactionId: 'c1', status: 'completed' }], ['terminal_output_chunk', { terminalId: 't1', data: 'b2s=' }]])
    f.update(sessionUpdate, extra)
  assert.equal(f.types().includes('turn_start'), false, 'usage, commands, a notice, a compaction and the output of a terminal are not work begun')
  thought(f)
  const [start, work] = f.session.bufferedEvents().slice(-2)
  assert.equal(start.type, 'turn_start'); assert.equal(start.initiator, 'agent'); assert.equal(start.submitted, false)
  assert.equal(start.requestId, undefined, 'no request of the person’s is named'); assert.equal(start.content, undefined, 'and no prompt content')
  assert.equal(start.seq, before + 6, 'the turn’s start is written before the work')
  assert.equal(work.type, 'thought'); assert.equal(work.turnId, start.turnId, 'the work carries the turn’s id')
  f.update('tool_call', { toolCallId: 'call-1', name: 'Bash', status: 'pending', title: 'git status' })
  f.update('tool_call_update', { toolCallId: 'call-1', status: 'completed' })
  f.update('agent_message_chunk', { content: { type: 'text', text: 'a reply' } })
  f.update('usage_update', { used: 20 })
  assert.equal(f.session.bufferedEvents().filter(event => event.turnId === start.turnId && event.type !== 'turn_start').length, 5, 'every later record of the work belongs to the turn')
  assert.equal(f.types().filter(type => type === 'turn_start').length, 1, 'later work does not open another turn')
  assert.equal(f.types().includes('user_message'), false, 'no message is recorded that nobody wrote')
  assert.equal(f.stops().length, 0, 'nothing is recorded as ended until it is')
})

test('while such a turn is open the Session is running, with nothing of the person’s pending, and a permission the Agent asks in it belongs to the turn', async t => {
  const f = await fixture(t).start()
  thought(f)
  const state = f.session.state()
  assert.equal(state.busy, true, 'the Host reports the Session running')
  assert.equal(state.pendingTurns, 0, 'no turn of the person’s is pending')
  assert.equal(state.status, 'ready', 'and no prompt of the person’s is in flight')
  assert.equal(sessionActivityState(state).status, 'running', 'so the Session’s row in the list shows it running')
  const turnId = f.session.bufferedEvents().at(-1).turnId
  const asked = f.session.handlePermissionRequest({ sessionId: 'remote-1', toolCall: { toolCallId: 'call-9', name: 'Bash' }, options: [{ optionId: 'yes', kind: 'allow_once' }] }, 'permission-9')
  const permission = f.session.bufferedEvents().at(-1)
  assert.equal(permission.type, 'permission'); assert.equal(permission.turnId, turnId, 'a request the Agent makes in its own turn is stamped with it')
  assert.equal(sessionActivityState(f.session.state()).status, 'waiting', 'and the row says a person is waited for')
  await f.session.permission({ requestId: 'permission-9', optionId: 'yes' }); await asked
  assert.equal(f.session.state().busy, true, 'an answered request does not end the Agent’s turn')
})

test('the Agent reporting its Session idle ends the turn: with the reason it gave, and saying so when it gave none', async t => {
  const f = await fixture(t).start()
  thought(f)
  idle(f)
  let stop = f.stops().at(-1)
  assert.equal(stop.stopReason, 'idle_unreported'); assert.equal(stop.initiator, 'agent'); assert.equal(stop.submitted, false); assert.equal(stop.busy, false)
  assert.equal(f.session.state().busy, false); assert.equal(sessionActivityState(f.session.state()).status, 'idle')
  let page = replay(f.session.bufferedEvents(), f.session.state())
  assert.equal(page.running, false)
  assert.equal(Object.values(page.turns)[0].status, 'interrupted', 'a turn nobody reported a reason for is never a completion')
  assert.equal(Object.values(page.turns)[0].stopReason, 'idle_unreported')
  // A reason the Agent did give is the turn's reason.
  f.update('tool_call', { toolCallId: 'c', name: 'Read', status: 'pending' })
  idle(f, { stopReason: 'end_turn' })
  stop = f.stops().at(-1)
  assert.equal(stop.stopReason, 'end_turn')
  page = replay(f.session.bufferedEvents(), f.session.state())
  assert.equal(Object.values(page.turns).at(-1).status, 'completed', 'a completion is recorded only when the Agent itself reported one')
  // A failure it reports is recorded as one, with what it said of it.
  thought(f, 'again')
  f.update('state_update', { state: 'idle', error: { message: 'model unavailable' } })
  stop = f.stops().at(-1)
  assert.equal(stop.stopReason, 'error')
  const failure = f.session.bufferedEvents().at(-2)
  assert.equal(failure.type, 'error'); assert.equal(failure.turnId, stop.turnId); assert.equal(failure.fatal, false); assert.equal(failure.message, 'model unavailable')
  assert.equal(failure.seq + 1, stop.seq, 'recorded as a failed turn of the person’s is: the failure, then its stop')
  // Work after an idle report is a new turn of the Agent's.
  thought(f, 'once more')
  assert.equal(f.stops().length, 3); assert.equal(f.session.state().busy, true)
  assert.notEqual(f.session.bufferedEvents().at(-1).turnId, stop.turnId)
})

test('only the report of idle ends the turn that way: work blocked on a person keeps it open, and a state the Host cannot read ends nothing', async t => {
  const f = await fixture(t).start()
  // The Agent itself reports that the work of the Session is running: that alone is a turn it began.
  f.update('state_update', { state: 'running' })
  assert.deepEqual(f.types(), ['turn_start', 'state']); assert.equal(f.session.state().busy, true)
  f.update('state_update', { state: 'requires_action' })
  f.update('state_update', { state: 'unknown' })
  f.update('state_update', { state: '_vendor_busy' })
  f.update('session_info_update', { _meta: { codex: { error: { message: 'reconnecting', willRetry: true } } } })
  assert.equal(f.stops().length, 0, 'blocked, unknown, custom and a retryable failure are each not idle')
  assert.equal(f.session.state().busy, true)
  thought(f)
  assert.equal(f.types().filter(type => type === 'turn_start').length, 1, 'the work joins the turn the Agent’s report opened')
  idle(f)
  assert.equal(f.stops().length, 1); assert.equal(f.session.state().busy, false)
})

test('a late result for a call of an earlier turn, a call never announced, a child Agent’s work and another Session’s work open nothing', async t => {
  const f = await fixture(t).start()
  const prompt = f.session.prompt('read it'); await tick()
  f.update('tool_call', { toolCallId: 'late', name: 'Read', status: 'pending' })
  f.prompts[0].resolve({ stopReason: 'end_turn' }); await prompt; await tick()
  assert.equal(f.session.state().busy, false)
  const seq = f.session.eventSeq
  f.update('tool_call_update', { toolCallId: 'late', status: 'completed' })
  assert.equal(f.session.eventSeq, seq + 1, 'the result is recorded'); assert.equal(f.session.bufferedEvents().at(-1).type, 'tool_call_update')
  assert.equal(f.session.bufferedEvents().at(-1).turnId, undefined, 'with no turn: it belongs to a turn that has ended, and opens none')
  f.update('tool_call_update', { toolCallId: 'never-announced', status: 'completed' })
  assert.equal(f.session.eventSeq, seq + 1, 'a result for a call never announced is not an event, as before')
  f.update('tool_call', { toolCallId: 'child', name: 'Bash', status: 'pending', parentToolCallId: 'parent' })
  assert.equal(f.session.eventSeq, seq + 2); assert.equal(f.session.bufferedEvents().at(-1).turnId, undefined, 'a child Agent’s call belongs to the call it hangs under')
  f.update('agent_thought_chunk', { content: { type: 'text', text: 'child' } }, { sessionId: 'child-session' })
  assert.equal(f.session.state().busy, false, 'another Session’s work is not this one’s')
  idle(f)
  assert.equal(f.stops().length, 1, 'an idle report with no turn of the Agent’s open ends nothing and records no stop')
})

test('a side conversation is left alone: its Agent’s work opens no turn there', async t => {
  const side = await fixture(t, { side: { id: 'side-1' } }).start()
  thought(side)
  assert.deepEqual(side.types(), ['thought']); assert.equal(side.session.state().busy, false)
})

test('a message the Agent itself reports is not put into the turn the Agent began', async t => {
  const f = await fixture(t).start()
  thought(f)
  const turnId = f.session.bufferedEvents().at(-1).turnId
  f.update('user_message_chunk', { content: { type: 'text', text: '<task-notification><task-id>a1</task-id><status>completed</status><summary>done</summary></task-notification>' } })
  f.update('user_message_chunk', { content: { type: 'text', text: 'a message the Agent echoes' } })
  const reported = f.session.bufferedEvents().slice(-2)
  assert.equal(reported[0].type, 'subagent_update', 'a task notification is a record of a child Agent, as before')
  assert.equal(reported[1].type, 'user_message'); assert.equal(reported[1].turnId, undefined, 'a message nobody here wrote is not made part of the Agent’s turn')
  assert.equal(f.session.bufferedEvents().some(event => event.turnId === turnId && event.type === 'user_message'), false)
})

test('a prompt sent while such a turn is open is sent at once, as it always was, and the Agent’s turn gives way to the person’s', async t => {
  const f = await fixture(t).start()
  thought(f, 'working')
  await assert.rejects(f.session.steer('join'), { code: 'no_active_turn' }, 'nothing can be steered into a turn the Agent began')
  const queued = await f.session.queue('next', { requestId: 'q' })
  assert.equal(queued.outcome, 'started', 'a queued message is not held behind the Agent’s turn')
  await tick()
  assert.deepEqual(f.calls, ['next'], 'it is sent at once')
  const [agentStart, agentStop, userMessage, turnStart] = f.session.bufferedEvents().filter(event => ['turn_start', 'stop', 'user_message'].includes(event.type))
  assert.equal(agentStart.initiator, 'agent'); assert.equal(agentStop.turnId, agentStart.turnId)
  assert.equal(agentStop.stopReason, 'superseded', 'the Agent’s turn is recorded as ended by the new message, not as completed')
  assert.equal(agentStop.seq + 1, userMessage.seq, 'it ends right before the person’s message is recorded')
  assert.equal(userMessage.delivery, 'accepted'); assert.equal(userMessage.turnId, turnStart.turnId)
  assert.equal(Object.hasOwn(turnStart, 'initiator'), false); assert.equal(turnStart.submitted, true, 'the person’s turn is registered exactly as before')
  assert.equal(f.session.activeTurn.id, turnStart.turnId); assert.equal(f.session.state().pendingTurns, 1)
  const page = replay(f.session.bufferedEvents(), f.session.state())
  assert.deepEqual(Object.values(page.turns).map(turn => [turn.initiator, turn.status]), [['agent', 'interrupted'], [undefined, 'running']])
  f.prompts[0].resolve({ stopReason: 'end_turn' }); await tick()
  assert.equal(f.session.state().busy, false)
  // A prompt sent by the person's own hand takes the same road.
  thought(f, 'again')
  const prompt = f.session.prompt('and this'); await tick()
  assert.equal(f.stops().at(-1).stopReason, 'superseded'); assert.deepEqual(f.calls, ['next', 'and this'])
  f.prompts.at(-1).resolve({ stopReason: 'end_turn' }); await prompt; await tick()
})

test('stopping a turn the Agent began sends session/cancel and records it as stopped; a cancel that could not be sent is not recorded as one', async t => {
  const f = await fixture(t).start()
  assert.deepEqual(await f.session.stop(), { ok: true, sent: false, cancelledPermissions: 0, cancelledQueued: 0, stopped: true, closed: false, id: f.session.id, dshSessionId: '', status: 'ready' }, 'with nothing running a stop sends nothing')
  thought(f, 'working')
  const result = await f.session.stop()
  assert.deepEqual(f.cancels, ['session/cancel']); assert.equal(result.sent, true); assert.equal(result.ok, true)
  const stop = f.stops().at(-1)
  assert.equal(stop.stopReason, 'cancelled'); assert.equal(stop.initiator, 'agent'); assert.equal(stop.busy, false)
  assert.equal(f.session.state().busy, false); assert.equal(f.session.status, 'ready')
  // The Agent was not told: the turn ends, and as a failure to stop it, not as stopped.
  f.failCancel()
  thought(f, 'again')
  const failed = await f.session.stop()
  assert.equal(failed.ok, false); assert.equal(failed.sent, false); assert.equal(failed.error, 'link gone')
  assert.equal(f.stops().at(-1).stopReason, 'error'); assert.equal(f.stops().at(-1).code, 'acp_error'); assert.equal(f.stops().at(-1).message, 'link gone')
  assert.equal(f.session.state().busy, false)
  // Work the Agent goes on with after a stop opens a turn again: it is never hidden.
  f.update('tool_call', { toolCallId: 'c', name: 'Bash', status: 'pending' })
  assert.equal(f.session.state().busy, true); assert.equal(f.types().filter(type => type === 'turn_start').length, 3)
  assert.equal(Object.values(replay(f.session.bufferedEvents(), f.session.state()).turns).map(turn => [turn.stopReason, turn.status]).join(';'), 'cancelled,cancelled;error,interrupted;,running')
})

test('detaching, closing and a lost connection each end the turn, each with its own reason', async t => {
  const closing = await fixture(t).start()
  thought(closing, 'working')
  await closing.session.close()
  assert.equal(closing.stops().at(-1).stopReason, 'closed'); assert.equal(closing.session.state().busy, false)
  const detaching = await fixture(t).start()
  thought(detaching, 'working')
  await detaching.session.dispose()
  assert.equal(detaching.stops().at(-1).stopReason, 'detached'); assert.equal(detaching.session.state().busy, false)
  const lost = await fixture(t).start()
  thought(lost, 'working')
  lost.kill(Object.assign(new Error('adapter exited'), { code: 'adapter_exit' }))
  const stop = lost.stops().at(-1)
  assert.equal(stop.stopReason, 'error'); assert.equal(stop.code, 'adapter_exit'); assert.equal(stop.message, 'adapter exited')
  assert.equal(lost.session.state().busy, false)
  assert.equal(Object.values(replay(lost.session.bufferedEvents(), lost.session.state()).turns)[0].status, 'interrupted')
})

test('read back later: an open turn is running only while the owner says so, and is never read as completed once the owner is gone', async t => {
  const f = await fixture(t).start()
  await personTurn(f)
  thought(f, 'working')
  f.update('tool_call', { toolCallId: 'c', name: 'Bash', status: 'pending' })
  const journal = f.session.bufferedEvents()
  assert.equal(journal.at(-1).type, 'tool_call', 'the owner was lost mid-turn: the journal has no stop')
  const reopened = replay(journal, { busy: true })
  assert.equal(reopened.running, true)
  const [personTurnRecord, agentTurn] = Object.values(reopened.turns)
  assert.equal(personTurnRecord.status, 'completed'); assert.equal(Object.hasOwn(personTurnRecord, 'initiator'), false)
  assert.equal(agentTurn.status, 'running'); assert.equal(agentTurn.initiator, 'agent')
  const [personScope, agentScope] = Object.keys(reopened.turns)
  assert.deepEqual(reopened.items.map(item => item.tool?.turnId ?? item.turnId), [JSON.parse(personScope)[1], JSON.parse(agentScope)[1], JSON.parse(agentScope)[1]], 'every record of the Agent’s work belongs to its turn')
  const rebuilt = replay(journal, { busy: false })
  assert.equal(rebuilt.running, false)
  assert.equal(Object.values(rebuilt.turns)[1].status, 'interrupted', 'an owner rebuilt on the host reports the Session idle: the turn is read as ended')
  assert.equal(Object.values(rebuilt.turns)[1].stopReason, 'lost', 'and never as completed')
})

test('a lost connection is logged once with its code and last stderr', async t => {
  const warnings = []
  const f = await fixture(t, { logger: { warn: (...args) => warnings.push(args) } }).start()
  try {
    f.session.lastStderr = 'bash: noise\nRead from remote host 10.0.0.1: Broken pipe\n'
    f.kill(Object.assign(new Error('ACP connection closed'), { code: 'acp_error' }))
    f.kill(Object.assign(new Error('ACP adapter 退出（code=255）'), { code: 'adapter_exit' }))
    assert.equal(warnings.length, 1, 'one fatal connection is logged once')
    assert.equal(warnings[0][1], 'acp_error')
    assert.match(warnings[0][2], /ACP connection closed/)
    assert.match(warnings[0][3], /Read from remote host 10\.0\.0\.1: Broken pipe/)
  } finally { await f.session.close() }
})
