import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtempSync, realpathSync, chmodSync, rmSync, readFileSync, statSync, symlinkSync, mkdirSync, fsyncSync, ftruncateSync, writeFileSync, fstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createDurableBroker, processTreeRss, processStartTime } from '../lib/durable-broker.js';
import { AcpSession } from '../lib/acp.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
// The idle judgement of hibernation reads the AcpSession's own fields (lib/acp.js); the fake carries them
// under the same names, and a test below locks those names against the real class.
const IDLE_FIELDS = { sessionId: 'agent-session', busy: false, agentTurn: null, activeTurn: null, pendingTurns: 0, turnQueue: [], queuedPromotion: null, cancelling: false, steeringUncertain: false, modeChanging: false, configChanging: 0, titlePending: 0, titleBlocked: false, runningTools: new Set(), forking: false, pendingElicitations: new Map() };
class FakeSession {
  constructor(hooks, base = 0) { this.hooks = hooks; this.status = 'idle'; this.eventSeq = base; this.generation = 'generation'; this.requests = new Map(); this.calls = []; this.pending = []; this.permissions = [{ requestId: 'permission-1' }]; this.starts = 0; this.disposed = 0; Object.assign(this, IDLE_FIELDS, { runningTools: new Set(), pendingElicitations: new Map(), turnQueue: [] }); }
  state() { return { status: this.status, cursor: { generation: this.generation, seq: this.eventSeq }, pendingPermissions: this.permissions, pendingElicitations: [], busy: this.pending.length > 0 }; }
  event(type, extra = {}) { const event = { eventVersion: 1, generation: this.generation, seq: ++this.eventSeq, type, ...extra }; this.hooks.onEvent(event); return event; }
  async start() { this.starts++; this.status = 'ready'; this.event('session'); }
  prompt(text, options) { this.calls.push({ method: 'prompt', text, options }); this.status = 'prompting'; this.event('turn_start'); return new Promise(resolve => this.pending.push(resolve)); }
  finish() { const resolve = this.pending.shift(); this.event('stop'); this.status = 'ready'; resolve({ stopReason: 'end_turn' }); }
  async permission(args) { this.calls.push({ method: 'permission', args }); this.permissions = []; this.event('permission_resolved'); return { ok: true, requestId: args.requestId }; }
  async elicitation(args) { this.calls.push({ method: 'elicitation', args }); return { ok: true, requestId: args.requestId, action: args.action, content: args.content }; }
  async cancel() { this.calls.push({ method: 'cancel' }); return { ok: true }; }
  // As the real one: closed first, then one `lifecycle detached` event, with the adapter released in between.
  async dispose() { this.disposed++; this.closed = true; this.status = 'detached'; try { this.event('lifecycle', { status: 'detached' }); } catch (error) { this.persistenceError = error.message; } }
  async close() {
    if (this.closed) return; // as the real one: a session that was disposed is already closed
    if (this.forking) throw Object.assign(new Error('Fork in progress'), { code: 'fork_busy' });
    this.closeCount = (this.closeCount || 0) + 1; this.status = 'closed';
    while (this.pending.length) this.pending.shift()({ stopReason: 'cancelled' });
  }
  async stop() { return this.cancel(); }
}
async function fixture(t, options = {}) {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-broker-')); chmodSync(directory, 0o700);
  const identity = { id: randomUUID(), epoch: randomUUID(), token: randomBytes(32).toString('hex'), binding: { remotePath: '/remote/work', agent: 'claude' } };
  let session;
  const broker = createDurableBroker({ directory, identity, ...options, createSession: hooks => (session = new FakeSession(hooks, options.base || 0)) });
  const socketPath = join(directory, 's');
  await broker.listen(socketPath); await broker.start();
  t.after(async () => { await broker.dispose(); assert.equal(dirname(directory), realpathSync(tmpdir())); rmSync(directory, { recursive: true, force: true }); });
  return { broker, session, identity, socketPath, directory };
}
async function client(t, f, attach = {}) {
  const socket = net.createConnection(f.socketPath), messages = [], waiters = [];
  let text = '';
  socket.setEncoding('utf8'); socket.on('error', () => {});
  socket.on('data', data => {
    text += data;
    let end;
    while ((end = text.indexOf('\n')) >= 0) {
      const message = JSON.parse(text.slice(0, end)); text = text.slice(end + 1); messages.push(message);
      for (const waiter of [...waiters]) if (waiter.predicate(message)) { waiters.splice(waiters.indexOf(waiter), 1); clearTimeout(waiter.timer); waiter.resolve(message); }
    }
  });
  t.after(() => socket.destroy());
  await once(socket, 'connect');
  const api = {
    socket, messages,
    send(message) { socket.write(JSON.stringify({ v: 1, ...message }) + '\n'); },
    next(predicate) {
      const found = messages.find(predicate); if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, timer: setTimeout(() => {
          waiters.splice(waiters.indexOf(waiter), 1);
          const summary = messages.map(({ type, opId, error, event }) => ({ type, opId, error, seq: event?.seq }));
          reject(new Error('Message timeout: ' + JSON.stringify(summary)));
        }, 3000) };
        waiters.push(waiter);
      });
    },
    call(opId, method, args = {}, recover) { api.send({ type: 'call', opId, method, args, ...(recover ? { recover } : {}), epoch: f.identity.epoch, fence: api.attached?.fence }); }
  };
  api.send({ type: 'attach', id: f.identity.id, epoch: f.identity.epoch, token: f.identity.token, consumerId: randomUUID(), afterSeq: 0, mode: 'control', ...attach });
  api.attached = await api.next(message => ['attached', 'error'].includes(message.type));
  return api;
}

test('owner survives client EOF, persists offline events, and attaches without restarting', async t => {
  const f = await fixture(t), a = await client(t, f);
  a.call('prompt-1', 'prompt', { text: 'one', requestId: 'turn-1' });
  await a.next(m => m.type === 'accepted' && m.opId === 'prompt-1'); await tick();
  a.call('prompt-1', 'prompt', { requestId: 'turn-1', text: 'one' }); await tick();
  assert.equal(f.session.calls.length, 1);
  const afterSeq = f.broker.headSeq;
  a.socket.destroy(); await tick();
  assert.equal(f.session.disposed, 0); assert.equal(f.session.permissions.length, 1);
  f.session.event('text', { text: 'offline output' }); f.session.finish(); await tick();
  const b = await client(t, f, { afterSeq });
  assert.deepEqual(b.messages.filter(m => m.type === 'event').map(m => m.event.type), ['text', 'stop']);
  assert.equal(b.attached.state.status, 'ready'); assert.equal(f.session.starts, 1);
  b.send({ type: 'query', opIds: ['prompt-1'], epoch: f.identity.epoch });
  const queried = await b.next(m => m.type === 'operations');
  assert.equal(queried.operations[0].result.value.stopReason, 'end_turn');
  b.call('prompt-1', 'prompt', { requestId: 'turn-1', text: 'one' });
  await b.next(m => m.type === 'result' && m.opId === 'prompt-1');
  assert.equal(f.session.calls.filter(c => c.method === 'prompt').length, 1);
  assert.match(readFileSync(join(f.directory, 'broker-events.ndjson'), 'utf8'), /offline output/);
  assert.equal(statSync(join(f.directory, 'broker-events.ndjson')).mode & 0o777, 0o600);
});

test('owner snapshots project only the actual active turn, including terminal markers', async t => {
  const f = await fixture(t), a = await client(t, f);
  assert.equal(a.attached.state.activeTurn, null);
  f.session.activeTurn = { id: 'owner-turn', requestId: 'owner-request', settled: false, completionReceived: false, prompt: 'private', promise: 'private' };
  a.call('active-turn', 'status');
  let result = await a.next(message => message.opId === 'active-turn');
  assert.deepEqual(result.value.state.activeTurn, { id: 'owner-turn', requestId: 'owner-request', settled: false, completionReceived: false });
  f.session.activeTurn.settled = true; f.session.activeTurn.completionReceived = true;
  a.call('settled-turn', 'status');
  result = await a.next(message => message.opId === 'settled-turn');
  assert.deepEqual(result.value.state.activeTurn, { id: 'owner-turn', requestId: 'owner-request', settled: true, completionReceived: true });
  f.session.activeTurn = null; f.session.pending.push(() => {});
  a.call('busy-without-turn', 'status');
  result = await a.next(message => message.opId === 'busy-without-turn');
  assert.equal(result.value.state.busy, true); assert.equal(result.value.state.activeTurn, null);
  f.session.pending.pop();
});

test('same consumer reconnect keeps its lease even when attach acknowledgement is lost', async t => {
  const f=await fixture(t),consumerId=randomUUID();
  const a=await client(t,f,{consumerId});
  const b=await client(t,f,{consumerId,reconnect:true});
  assert.equal(b.attached.fence,a.attached.fence);
  a.call('stale-sibling','cancel');
  assert.equal((await a.next(m=>m.type==='error'&&m.opId==='stale-sibling')).error.code,'writer_fenced');
  b.call('new-sibling','cancel');await b.next(m=>m.type==='result'&&m.opId==='new-sibling');
  const c=await client(t,f);
  const stale=await client(t,f,{consumerId,reconnect:true});
  assert.equal(stale.attached.error.code,'writer_fenced');
  assert.ok(c.attached.fence>b.attached.fence);
});

test('closed is published only after adapter shutdown has actually completed', async t => {
  const f=await fixture(t),a=await client(t,f);let release;
  const waiting=new Promise(resolve=>{release=resolve;});
  f.session.close=async()=>{f.session.status='closed';f.session.event('lifecycle');await waiting;};
  a.call('close-proof','close');
  await a.next(message=>message.type==='state'&&message.state.status==='closing');
  assert.equal(f.broker.terminalSnapshot,null);
  release();await a.next(message=>message.type==='result'&&message.opId==='close-proof');
  await a.next(message=>message.type==='state'&&message.state.status==='closed');
  assert.equal(f.broker.terminalSnapshot.state.status,'closed');
});

test('admission is durable before invocation, callbacks are independent of pending prompts', async t => {
  const f = await fixture(t), a = await client(t, f);
  const original = f.session.prompt.bind(f.session);
  f.session.prompt = (...args) => { const records = readFileSync(join(f.directory, 'broker-operations.ndjson'), 'utf8'); assert.match(records, /"opId":"intent"/); assert.doesNotMatch(records, /TOP SECRET PROMPT/); return original(...args); };
  a.call('intent', 'prompt', { text: 'TOP SECRET PROMPT', requestId: 'turn' });
  await a.next(m => m.type === 'accepted' && m.opId === 'intent');
  a.call('answer', 'permission', { requestId: 'permission-1', optionId: 'allow' });
  await a.next(m => m.type === 'result' && m.opId === 'answer');
  assert.equal(f.session.permissions.length, 0); assert.equal(f.session.pending.length, 1);
  f.session.finish(); await a.next(m => m.type === 'result' && m.opId === 'intent');
  await a.next(m => m.type === 'state' && m.state.status === 'ready' && m.headSeq >= 4);
});

test('same opId conflicts on changed payload and control leases fence old writers', async t => {
  const f = await fixture(t), a = await client(t, f);
  a.call('one', 'cancel'); await a.next(m => m.type === 'result' && m.opId === 'one');
  a.call('one', 'cancel', { changed: true });
  assert.equal((await a.next(m => m.type === 'error' && m.opId === 'one')).error.code, 'operation_conflict');
  const b = await client(t, f);
  assert.ok(b.attached.fence > a.attached.fence);
  const reconnect = await client(t, f, { expectedFence: a.attached.fence });
  assert.equal(reconnect.attached.error.code, 'writer_fenced');
  b.call('still-writer', 'status'); assert.equal((await b.next(m => m.opId === 'still-writer')).ok, true);
  a.call('stale', 'cancel'); assert.equal((await a.next(m => m.opId === 'stale')).error.code, 'writer_fenced');
  const observer = await client(t, f, { mode: 'observe' });
  observer.call('observe', 'cancel'); assert.equal((await observer.next(m => m.opId === 'observe')).error.code, 'writer_fenced');
  observer.call('status', 'status'); assert.equal((await observer.next(m => m.opId === 'status')).ok, true);
  b.call('evil', 'constructor'); assert.equal((await b.next(m => m.opId === 'evil')).error.code, 'method_forbidden');
  assert.equal(f.session.calls.length, 1);
});

test('form response payload never enters operation log, result, or state', async t => {
  const f = await fixture(t), a = await client(t, f);
  a.call('form', 'elicitation', { requestId: 'f', action: 'accept', content: { password: 'FORM-SECRET' } });
  const result = await a.next(m => m.type === 'result' && m.opId === 'form');
  assert.doesNotMatch(JSON.stringify(result), /FORM-SECRET/);
  assert.doesNotMatch(readFileSync(join(f.directory, 'broker-operations.ndjson'), 'utf8'), /FORM-SECRET|password/);
  assert.doesNotMatch(readFileSync(join(f.directory, 'broker-state.json'), 'utf8'), /FORM-SECRET/);
});

test('bad tokens, epochs, frame limits and invalid ACK fail without disposing owner', async t => {
  const f = await fixture(t, { maxFrameBytes: 2048 });
  const bad = await client(t, f, { token: 'wrong' }); assert.equal(bad.attached.error.code, 'authentication_failed');
  const epoch = await client(t, f, { epoch: 'old' }); assert.equal(epoch.attached.error.code, 'epoch_mismatch');
  const a = await client(t, f);
  a.send({ type: 'ack', epoch: f.identity.epoch, throughSeq: f.broker.headSeq + 1 });
  assert.equal((await a.next(m => m.type === 'error')).error.code, 'bad_ack');
  const closed = once(a.socket, 'close'); a.socket.write('x'.repeat(2049)); await closed;
  assert.equal(f.session.disposed, 0);
});

test('fork event prefixes require explicit retained cursor and preserve canonical sequence', async t => {
  const f = await fixture(t, { base: 40 });
  const missing = await client(t, f); assert.equal(missing.attached.error.code, 'cursor_gap');
  const a = await client(t, f, { afterSeq: 40 });
  assert.equal(a.messages[0].event.seq, 41); assert.equal(a.attached.headSeq, 41);
  assert.equal(a.attached.state.cursor.generation, 'generation');
});

test('operation capacity retains deduplication; owner directory cannot restart', async t => {
  const f = await fixture(t, { maxOperations: 1 }), a = await client(t, f);
  a.call('one', 'permission', { requestId: 'permission-1', optionId: 'yes' }); await a.next(m => m.type === 'result' && m.opId === 'one');
  a.call('two', 'permission', { requestId: 'permission-2', optionId: 'yes' }); assert.equal((await a.next(m => m.opId === 'two')).error.code, 'operation_limit');
  a.send({ type: 'query', opIds: ['one', 'two'] });
  assert.deepEqual((await a.next(m => m.type === 'operations')).operations.map(op => op.status), ['completed', 'not_found']);
  assert.throws(() => createDurableBroker({ directory: f.directory, identity: f.identity, createSession: () => { throw Error('must not create'); } }), { code: 'broker_already_initialized' });
  assert.equal(await f.broker.start(), f.session); assert.equal(f.session.starts, 1);
});

test('fork reservation persists across disconnect and fences mutations until matching release', async t => {
  const f = await fixture(t), a = await client(t, f);
  a.call('blocked-fork', 'beginFork', { operationId: 'fork', childId: 'child' });
  assert.equal((await a.next(m => m.type === 'result' && m.opId === 'blocked-fork')).error.code, 'fork_busy');
  f.session.permissions = [];
  a.call('reserve', 'beginFork', { operationId: 'fork', childId: 'child' });
  const reservation = await a.next(m => m.type === 'result' && m.opId === 'reserve');
  assert.deepEqual(reservation.value, { operationId: 'fork', childId: 'child' });
  assert.match(readFileSync(join(f.directory, 'broker-fork.ndjson'), 'utf8'), /"type":"reserved"/);
  a.socket.destroy(); await tick();
  const b = await client(t, f);
  assert.deepEqual(b.attached.forkReservation, reservation.value); assert.equal(f.session.forking, true);
  b.call('during-fork', 'prompt', { text: 'must not run' });
  assert.equal((await b.next(m => m.type === 'result' && m.opId === 'during-fork')).error.code, 'fork_busy');
  b.call('wrong-release', 'endFork', { operationId: 'fork', childId: 'wrong' });
  assert.equal((await b.next(m => m.type === 'result' && m.opId === 'wrong-release')).error.code, 'fork_reservation_conflict');
  assert.equal(f.session.forking, true);
  b.call('release', 'endFork', { operationId: 'fork', childId: 'child' });
  await b.next(m => m.type === 'result' && m.opId === 'release');
  assert.equal(f.session.forking, false);
  assert.match(readFileSync(join(f.directory, 'broker-fork.ndjson'), 'utf8'), /"type":"released"/);
  assert.equal(f.session.calls.length, 0);
});

test('large journal replays through socket backpressure without truncation', async t => {
  const f = await fixture(t, { maxFrameBytes: 4096 });
  for (let i = 0; i < 900; i++) f.session.event('text', { text: 'x'.repeat(1800) });
  const a = await client(t, f);
  assert.equal(a.messages.filter(m => m.type === 'event').length, 901);
  assert.equal(a.attached.headSeq, 901);
});

test('replay remains a stable exact-once view while new appends roll the hot journal', async t => {
  const f = await fixture(t, { maxFrameBytes: 4096, eventBlockBytes: 4096, eventMaxSealBytes: 32768 });
  for (let index = 0; index < 400; index++) f.session.event('text', { text: 'old-' + index + '-' + 'x'.repeat(3200) });
  const attaching = client(t, f);
  for (let index = 0; index < 50; index++) {
    f.session.event('thought', { text: 'new-' + index + '-' + 'y'.repeat(3200), append: true });
    if (index % 5 === 0) await tick();
  }
  const attached = await attaching;
  const events = attached.messages.filter(message => message.type === 'event').map(message => message.event);
  assert.equal(events.length, 451);
  assert.deepEqual(events.map(event => event.seq), Array.from({ length: 451 }, (_, index) => index + 1));
  assert.equal(new Set(events.map(event => event.seq)).size, events.length);
  assert.equal(events.filter(event => event.text?.startsWith('old-')).length, 400);
  assert.equal(events.filter(event => event.text?.startsWith('new-')).length, 50);
  assert.equal(attached.attached.headSeq, 451);
});

test('slow subscriber overflow disconnects only that socket, not the execution owner', async t => {
  const f = await fixture(t, { maxFrameBytes: 65536 }), slow = await client(t, f, { mode: 'observe' }), healthy = await client(t, f);
  slow.socket.pause();
  const disconnected = once(slow.socket, 'close');
  for (let i = 0; i < 180; i++) {
    const event = f.session.event('text', { text: 'x'.repeat(32000) });
    await healthy.next(message => message.type === 'event' && message.event.seq === event.seq);
  }
  await tick(); slow.socket.resume(); await disconnected;
  healthy.call('alive', 'status');
  assert.equal((await healthy.next(m => m.opId === 'alive')).ok, true);
  assert.equal(f.session.disposed, 0); assert.equal(f.session.starts, 1);
});

test('reserved controls remain authoritative after task and stop capacity is exhausted', async t => {
  const f = await fixture(t, { maxOperations: 1, maxControlOperations: 1 }), a = await client(t, f);
  a.call('task', 'permission', { requestId: 'permission-1', optionId: 'yes' });
  await a.next(m => m.type === 'result' && m.opId === 'task');
  a.call('extra-task', 'permission', { requestId: 'permission-2', optionId: 'yes' });
  assert.equal((await a.next(m => m.opId === 'extra-task')).error.code, 'operation_limit');
  a.call('cancel', 'cancel'); assert.equal((await a.next(m => m.type === 'result' && m.opId === 'cancel')).ok, true);
  a.call('extra-stop', 'stop'); assert.equal((await a.next(m => m.opId === 'extra-stop')).error.code, 'control_limit');
  const observer = await client(t, f, { mode: 'observe' });
  observer.call('observer-close', 'close'); assert.equal((await observer.next(m => m.opId === 'observer-close')).error.code, 'writer_fenced');
  const b = await client(t, f);
  a.call('stale-close', 'close'); assert.equal((await a.next(m => m.opId === 'stale-close')).error.code, 'writer_fenced');
  b.call('close', 'close'); const closed = await b.next(m => m.type === 'result' && m.opId === 'close');
  assert.equal(closed.ok, true); assert.equal(closed.durable, true); assert.equal(f.session.closeCount, 1);
  await tick(); assert.equal(f.broker.terminalSnapshot.state.status, 'closed'); assert.equal(f.broker.terminalSnapshot.baseSeq, 0);
  b.call('close', 'close'); await tick(); assert.equal(f.session.closeCount, 1);
});

test('oversized event is never journaled; owner stops and retained prefix remains attachable', async t => {
  const f = await fixture(t, { maxFrameBytes: 2048 }), a = await client(t, f);
  a.call('task', 'prompt', { text: 'work', requestId: 'task' }); await a.next(m => m.type === 'accepted'); await tick();
  const head = f.broker.headSeq, before = readFileSync(join(f.directory, 'broker-events.ndjson'), 'utf8');
  assert.throws(() => f.session.event('text', { text: 'x'.repeat(3000) }), { code: 'remote_frame_too_large' });
  await tick(); assert.equal(f.session.status, 'closed'); assert.equal(f.session.closeCount, 1);
  assert.equal(f.broker.headSeq, head); assert.equal(readFileSync(join(f.directory, 'broker-events.ndjson'), 'utf8'), before);
  assert.equal(f.broker.operations.get('task').status, 'unknown'); assert.equal(f.broker.terminalSnapshot, null);
  const b = await client(t, f); assert.equal(b.attached.headSeq, head); assert.equal(b.attached.state.cursor.seq, head); assert.equal(b.attached.outcome, 'unknown');
  b.call('task', 'prompt', { text: 'work', requestId: 'task' });
  assert.equal((await b.next(m => m.type === 'result' && m.opId === 'task')).error.code, 'remote_outcome_unknown');
  assert.equal(f.session.calls.filter(call => call.method === 'prompt').length, 1);
});

test('gzip seal fsync failure preserves the confirmed mixed-layout prefix and hides the rejected event', async t => {
  let broken = false;
  const f = await fixture(t, { eventBlockBytes: 1024, eventMaxSealBytes: 4096, syncFile(fd) {
    if (broken) throw Object.assign(new Error('seal disk failure'), { code: 'EIO' });
    fsyncSync(fd);
  } });
  for (let index = 0; index < 4; index++) f.session.event('text', { text: 'confirmed-' + index + '-' + 'x'.repeat(350) });
  const head = f.broker.headSeq;
  broken = true;
  assert.throws(() => f.session.event('text', { text: 'rejected-' + 'z'.repeat(400) }), { code: 'EIO' });
  await tick();
  assert.equal(f.broker.headSeq, head);
  assert.equal(f.session.closeCount, 1);
  const observer = await client(t, f, { afterSeq: 0, mode: 'observe' });
  const replayed = observer.messages.filter(message => message.type === 'event').map(message => message.event);
  assert.deepEqual(replayed.map(event => event.seq), Array.from({ length: head }, (_, index) => index + 1));
  assert.equal(replayed.some(event => event.text?.startsWith('rejected-')), false);
  assert.equal(observer.attached.outcome, 'unknown');
  const manifest = JSON.parse(readFileSync(join(f.directory, 'broker-events.ndjson.segments', 'index.json'), 'utf8'));
  assert.ok(manifest.blocks.length >= 1);
  assert.equal(manifest.sealedBase, false);
});

test('pending argument quota rejects new work without consuming safety close capacity', async t => {
  const f = await fixture(t, { maxPendingBytes: 1800 }), a = await client(t, f);
  a.call('one', 'prompt', { text: 'x'.repeat(1400), requestId: 'one' }); await a.next(m => m.type === 'accepted' && m.opId === 'one'); await tick();
  assert.ok(f.broker.resourceUsage.pendingBytes >= 1400);
  a.call('two', 'prompt', { text: 'x'.repeat(1400), requestId: 'two' });
  assert.equal((await a.next(m => m.opId === 'two')).error.code, 'pending_limit'); assert.equal(f.session.calls.length, 1);
  a.call('close', 'close'); await a.next(m => m.type === 'result' && m.opId === 'close'); await tick();
  assert.equal(f.broker.resourceUsage.pendingBytes, 0); assert.equal(f.session.closeCount, 1);
});

test('retained result quota fails closed without retaining oversized results', async t => {
  const f = await fixture(t, { maxResultBytes: 300 }), a = await client(t, f);
  f.session.command = async () => ({ payload: 'z'.repeat(1000) });
  a.call('large', 'command', { name: 'large' });
  const result = await a.next(m => m.type === 'result' && m.opId === 'large');
  assert.equal(result.error.code, 'remote_outcome_unknown'); await tick();
  assert.equal(f.session.closeCount, 1); assert.equal(f.broker.operations.get('large').status, 'unknown');
  assert.ok(f.broker.resourceUsage.resultBytes <= 300);
  assert.doesNotMatch(readFileSync(join(f.directory, 'broker-operations.ndjson'), 'utf8'), /zzzz/);
});

test('journal byte quota preserves prefix and explicit non-durable close remains available', async t => {
  const f = await fixture(t, { maxJournalBytes: 2048 }), a = await client(t, f);
  let error;
  for (let i = 0; i < 30; i++) {
    try { f.session.event('text', { text: 'x'.repeat(150) }); } catch (value) { error = value; break; }
  }
  assert.equal(error?.code, 'journal_limit'); await tick();
  assert.ok(f.broker.resourceUsage.journalBytes + f.broker.resourceUsage.stateBytes <= 2048);
  a.call('permission', 'permission', { requestId: 'permission-1', optionId: 'allow' });
  assert.equal((await a.next(m => m.opId === 'permission')).error.code, 'persistence_failed');
  a.call('close', 'close'); const result = await a.next(m => m.type === 'result' && m.opId === 'close');
  assert.equal(result.ok, true); assert.equal(result.durable, false); assert.equal(result.value.outcome, 'unknown');
  assert.equal(f.broker.terminalSnapshot, null); assert.equal(f.session.calls.filter(call => call.method === 'permission').length, 0);
});

// F2: a persistence failure is an error, never a user close. Before this the
// forged snapshot said `closed` once the owner finished closing, which made the
// Host treat the Session as permanently ended and read-only, so a full disk or
// an exhausted journal budget locked the conversation with no way back.
test('a persistence failure reports error with its cause, before and after the owner closes', async t => {
  const f = await fixture(t, { maxJournalBytes: 2048 }), a = await client(t, f);
  f.session.activeTurn = { id: 'unconfirmed-turn', requestId: 'unconfirmed-request', settled: false, completionReceived: false };
  let error;
  for (let i = 0; i < 30; i++) {
    try { f.session.event('text', { text: 'x'.repeat(150) }); } catch (value) { error = value; break; }
  }
  assert.equal(error?.code, 'journal_limit');
  // The diagnosis is scheduled on a setImmediate and then travels the socket.
  // Poll the received log rather than race the waiter against the I/O turn.
  const waitFor = async predicate => { for (let i = 0; i < 100 && !a.messages.some(predicate); i++) await new Promise(r => setTimeout(r, 20)); return a.messages.find(predicate); };
  const failed = await waitFor(m => m.type === 'state' && m.state.persistenceError === 'journal_limit');
  assert.ok(failed, 'the owner must publish its diagnosis before anything else');
  assert.equal(failed.state.status, 'error', 'a persistence failure is not a close');
  assert.equal(failed.state.outcome, 'unknown', 'the task outcome is honestly unknown');
  assert.equal(failed.state.activeTurn, null, 'an unknown outcome cannot retain a steering identity');
  assert.equal(failed.state.lastError, 'Broker persistence unavailable; task outcome is unknown');
  // The owner still fails closed: only the reported status changes.
  a.call('close', 'close'); const result = await a.next(m => m.type === 'result' && m.opId === 'close');
  assert.equal(result.ok, true); assert.equal(result.value.outcome, 'unknown');
  assert.equal(f.broker.terminalSnapshot, null, 'no terminal receipt is ever minted for a persistence failure');
  // After the owner finished closing it is STILL not `closed`: that word is
  // reserved for a user close with a durable terminal receipt, which a
  // persistence failure never has. The owner publishes one more state frame as
  // it settles; that frame is exactly what the Host reads and persists.
  const settled = await waitFor(m => m.type === 'state' && m.state.busy === false && m.state.pendingTurns === 0 && m.state.persistenceError === 'journal_limit');
  assert.ok(settled, 'the settled owner must publish its final state');
  assert.equal(settled.state.status, 'error', 'closing on a persistence failure must not forge a user close');
  assert.equal(settled.state.persistenceError, 'journal_limit'); assert.equal(settled.state.outcome, 'unknown');
  assert.equal(settled.state.activeTurn, null);
});

test('fsync failure stops admitted SDK work and cannot escalate permission authority', async t => {
  let broken = false, truncateAt;
  const f = await fixture(t, { syncFile(fd) {
    if (broken) { if (truncateAt !== undefined) { ftruncateSync(fd, truncateAt); truncateAt = undefined; } throw Object.assign(new Error('disk failure'), { code: 'EIO' }); }
    fsyncSync(fd);
  } }), a = await client(t, f);
  a.call('task', 'prompt', { text: 'one task', requestId: 'task' }); await a.next(m => m.type === 'accepted' && m.opId === 'task'); await tick();
  truncateAt = statSync(join(f.directory, 'broker-events.ndjson')).size + 5;
  broken = true; assert.throws(() => f.session.event('text', { text: 'unconfirmed' }), { code: 'EIO' });
  await tick(); assert.equal(f.session.closeCount, 1); assert.equal(f.broker.operations.get('task').status, 'unknown');
  const observer = await client(t, f, { mode: 'observe' });
  assert.equal(observer.attached.outcome, 'unknown'); assert.equal(observer.attached.headSeq, f.broker.headSeq);
  assert.equal(f.session.hooks.eventStore.readEvents('ignored').lastSeq, f.broker.headSeq);
  a.call('close', 'close'); const result = await a.next(m => m.type === 'result' && m.opId === 'close');
  assert.equal(result.ok, true); assert.equal(result.durable, false); assert.equal(f.broker.terminalSnapshot, null);
  a.call('form', 'elicitation', { requestId: 'f', action: 'accept', content: { secret: 'no' } });
  assert.equal((await a.next(m => m.opId === 'form')).error.code, 'persistence_failed');
  assert.equal(f.session.calls.length, 1);
});

test('explicit close preserves an unresolved fork reservation without allowing more work', async t => {
  const f = await fixture(t), a = await client(t, f); f.session.permissions = [];
  a.call('reserve', 'beginFork', { operationId: 'fork', childId: 'child' }); await a.next(m => m.type === 'result' && m.opId === 'reserve');
  a.call('close', 'close'); const result = await a.next(m => m.type === 'result' && m.opId === 'close');
  assert.equal(result.ok, true); assert.equal(f.session.status, 'closed'); assert.equal(f.session.forking, true); await tick();
  assert.deepEqual(f.broker.terminalSnapshot.forkReservation, { operationId: 'fork', childId: 'child' });
  assert.doesNotMatch(readFileSync(join(f.directory, 'broker-fork.ndjson'), 'utf8'), /released/);
  a.call('resume-work', 'endFork', { operationId: 'fork', childId: 'child' });
  assert.equal((await a.next(m => m.opId === 'resume-work')).error.code, 'broker_closed');
});

test('terminal snapshot remains unavailable if final closed state cannot be synced', async t => {
  let closing = false, writesAfterClose = 0;
  const f = await fixture(t, { syncFile(fd) {
    if (closing && ++writesAfterClose >= 2) throw Object.assign(new Error('closed state fsync failure'), { code: 'EIO' });
    fsyncSync(fd);
  } }), a = await client(t, f);
  const original = f.session.close.bind(f.session);
  f.session.close = async () => { await original(); closing = true; };
  a.call('close', 'close'); const result = await a.next(m => m.type === 'result' && m.opId === 'close');
  assert.equal(result.ok, true); await tick();
  assert.equal(f.session.status, 'closed'); assert.equal(f.broker.terminalSnapshot, null);
  assert.match(readFileSync(join(f.directory, 'broker-operations.ndjson'), 'utf8'), /"status":"completed"/);
});

test('control journal exhaustion produces a truthful volatile receipt with a reserved close slot', async t => {
  const f = await fixture(t, { maxControlJournalBytes: 1, maxControlOperations: 1 }), a = await client(t, f);
  a.call('stop', 'stop'); const stopped = await a.next(m => m.type === 'result' && m.opId === 'stop');
  assert.equal(stopped.ok, true); assert.equal(stopped.durable, false);
  a.call('close', 'close'); const result = await a.next(m => m.type === 'result' && m.opId === 'close');
  assert.equal(result.ok, true); assert.equal(result.durable, false); await tick();
  assert.equal(f.broker.terminalSnapshot, null); assert.equal(f.broker.resourceUsage.controlJournalBytes, 0);
});

test('aggregate query overflow reports a bounded error instead of silently disconnecting', async t => {
  const f = await fixture(t, { maxFrameBytes: 2048 }), a = await client(t, f);
  f.session.command = async () => ({ text: 'x'.repeat(600) });
  for (const opId of ['one', 'two', 'three']) {
    a.call(opId, 'command', { name: 'value' }); await a.next(m => m.type === 'result' && m.opId === opId);
  }
  a.send({ type: 'query', epoch: f.identity.epoch, opIds: ['one'] });
  assert.equal((await a.next(m => m.type === 'operations')).operations[0].result.ok, true);
  const closed = once(a.socket, 'close');
  a.send({ type: 'query', epoch: f.identity.epoch, opIds: ['one', 'two', 'three'] });
  const error = await a.next(m => m.type === 'error'); assert.equal(error.error.code, 'remote_frame_too_large');
  assert.ok(Buffer.byteLength(JSON.stringify(error)) < 256); await closed;
  assert.equal(f.session.status, 'ready'); assert.equal(f.session.disposed, 0);
});

test('result admission reserves its full single-operation query envelope', async t => {
  const f = await fixture(t, { maxFrameBytes: 2048 }), a = await client(t, f);
  const value = { text: 'x'.repeat(1800) }, result = { type: 'result', opId: 'wrap', digest: 'x'.repeat(64), ok: true, durable: true, value };
  assert.ok(Buffer.byteLength(JSON.stringify({ v: 1, ...result }) + '\n') < 2048);
  assert.ok(Buffer.byteLength(JSON.stringify({ v: 1, type: 'operations', operations: [{ opId: 'wrap', method: 'command', digest: 'x'.repeat(64), status: 'completed', result }] }) + '\n') > 2048);
  f.session.command = async () => value;
  a.call('wrap', 'command', { name: 'value' });
  assert.equal((await a.next(m => m.type === 'result' && m.opId === 'wrap')).error.code, 'remote_outcome_unknown');
  await tick(); assert.equal(f.session.closeCount, 1); assert.equal(f.broker.operations.get('wrap').result, undefined);
});

test('oversized attached and status snapshots produce explicit diagnostics', async t => {
  const f = await fixture(t, { maxFrameBytes: 2048 }), a = await client(t, f); await tick();
  f.session.requests.set('large', { requestId: 'large', status: 'completed', result: 'x'.repeat(3000) });
  a.call('status', 'status');
  assert.equal((await a.next(m => m.type === 'error')).error.code, 'remote_frame_too_large');
  const b = await client(t, f);
  assert.equal(b.attached.type, 'error'); assert.equal(b.attached.error.code, 'remote_frame_too_large');
  f.session.requests.clear();
});

test('conditional recovery close rejects a healthy owner and accepts exact terminal evidence', async t => {
  const f = await fixture(t), a = await client(t, f);
  const healthyProof = { seq: f.broker.headSeq, turnId: 'turn', requestId: 'failed', code: -32603, closeOpId: 'recovery-close-healthy' };
  a.call(healthyProof.closeOpId, 'close', {}, healthyProof);
  const rejected = await a.next(m => m.type === 'error' && m.opId === healthyProof.closeOpId);
  assert.equal(rejected.error.code, 'remote_recovery_not_terminal'); assert.equal(f.session.status, 'ready'); assert.equal(f.session.closeCount, undefined);
  f.session.permissions = []; f.session.status = 'error';
  f.session.event('error', { turnId: 'turn', requestId: 'failed', code: -32603, fatal: false });
  const stop = f.session.event('stop', { turnId: 'turn', requestId: 'failed', stopReason: 'error', busy: false, pendingTurns: 0, submitted: true });
  const proof = { seq: stop.seq, turnId: 'turn', requestId: 'failed', code: -32603, closeOpId: 'recovery-close-terminal' };
  a.call(proof.closeOpId, 'close', {}, proof);
  const closed = await a.next(m => m.type === 'result' && m.opId === proof.closeOpId);
  assert.equal(closed.error, undefined); assert.equal(f.session.closeCount, 1); assert.equal(f.session.status, 'closed');
});

test('a zero-event durable terminal keeps an empty readable journal', async t => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-empty-terminal-')); chmodSync(directory, 0o700);
  const identity = { id: randomUUID(), epoch: randomUUID(), token: randomBytes(32).toString('hex'), binding: { remotePath: '/remote/work', agent: 'claude' } };
  let session;
  const broker = createDurableBroker({ directory, identity, createSession: hooks => {
    session = new FakeSession(hooks);
    session.start = async () => { session.status = 'ready'; };
    session.close = async () => { session.status = 'closed'; session.closeCount = 1; };
    return session;
  } });
  const socketPath = join(directory, 's');
  await broker.listen(socketPath); await broker.start();
  t.after(async () => { await broker.dispose(); rmSync(directory, { recursive: true, force: true }); });
  const f = { broker, session, identity, socketPath, directory }, controller = await client(t, f);
  controller.call('close-empty', 'close');
  assert.equal((await controller.next(message => message.type === 'result' && message.opId === 'close-empty')).ok, true);
  for (let attempt = 0; attempt < 20 && !broker.terminalSnapshot; attempt++) await tick();
  assert.equal(broker.terminalSnapshot.headSeq, 0);
  assert.equal(statSync(join(directory, 'broker-events.ndjson')).size, 0);
  const observer = await client(t, f, { afterSeq: 0, mode: 'observe' });
  assert.equal(observer.attached.headSeq, 0);
  assert.equal(observer.messages.filter(message => message.type === 'event').length, 0);
});

async function resumeBroker(t, { fallbackOnResumeFailure, failFresh = false, base = 5, waitForAdapterExit }) {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-resume-')); chmodSync(directory, 0o700);
  const identity = { id: randomUUID(), epoch: randomUUID(), token: randomBytes(32).toString('hex'), binding: { remotePath: '/remote/work', agent: 'claude' } };
  const sessions = [];
  let calls = 0;
  const broker = createDurableBroker({ directory, identity, fallbackOnResumeFailure, waitForAdapterExit, createSession: hooks => {
    const call = ++calls, session = new FakeSession(hooks, base);
    session.resumeSessionId = call === 1 ? 'old-agent-session' : '';
    session.opts = { onEvent: hooks.onEvent, persistMetadata: hooks.persistMetadata, resumeSessionId: session.resumeSessionId };
    session.replayedToolCalls = new Set(['old-tool']); session.replayedMessages = new Set(['old-message']);
    const state = session.state.bind(session);
    session.state = () => ({ ...state(), sessionId: session.sessionId });
    session.start = async function () {
      this.starts++;
      if (call === 1) { this.event('error', { message: 'resume failed', fatal: true }); this.status = 'error'; throw Object.assign(new Error('resume failed'), { code: -32002 }); }
      if (failFresh) { this.event('error', { message: 'fresh start failed', fatal: true }); this.status = 'error'; throw Object.assign(new Error('fresh start failed'), { code: 'fresh_failed' }); }
      this.sessionId = 'fresh-agent-session'; this.status = 'ready'; this.event('session');
    };
    sessions.push(session); return session;
  } });
  const socketPath = join(directory, 's');
  await broker.listen(socketPath); const startError = await broker.start().catch(error => error);
  t.after(async () => { await broker.dispose(); rmSync(directory, { recursive: true, force: true }); });
  return { broker, directory, identity, socketPath, sessions, startError };
}

test('a failed resume is discarded and a fresh Agent session starts in the same owner', async t => {
  const waits = [];
  const f = await resumeBroker(t, { fallbackOnResumeFailure: true, waitForAdapterExit: async session => { waits.push(session); } });
  assert.equal(f.sessions.length, 2);
  assert.equal(f.sessions[0].starts, 1); assert.equal(f.sessions[0].disposed, 1);
  assert.equal(f.sessions[0].opts.onEvent, undefined, 'a failed trial cannot write into the fresh owner');
  assert.deepEqual(waits, [f.sessions[0]], 'the trial Agent exits before the fresh one starts');
  assert.equal(f.sessions[1].resumeSessionId, '');
  assert.equal(f.sessions[1].opts.resumeSessionId, '');
  assert.deepEqual([...f.sessions[1].replayedToolCalls], []); assert.deepEqual([...f.sessions[1].replayedMessages], []);
  assert.equal(f.sessions[1].starts, 1); assert.equal(f.sessions[1].status, 'ready');
  assert.equal(f.broker.headSeq, 6);
  f.sessions[1].hooks.persistMetadata();
  assert.match(readFileSync(join(f.directory, 'broker-state.json'), 'utf8'), /fresh-agent-session/, 'the fresh session can persist its state after startup');
  const events = readFileSync(join(f.directory, 'broker-events.ndjson'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(events.length, 1, 'the failed resume left no error event in the journal');
  assert.equal(events[0].seq, 6); assert.equal(events[0].type, 'session');
  const a = await client(t, f, { afterSeq: 5 });
  assert.equal(a.attached.state.status, 'ready'); assert.equal(a.attached.state.sessionId, 'fresh-agent-session');
  assert.equal(a.messages.filter(message => message.type === 'event').length, 1);
});

test('a failed resume without the reboot intent is reported and not silently replaced', async t => {
  const f = await resumeBroker(t, { fallbackOnResumeFailure: false });
  assert.equal(f.sessions.length, 1);
  assert.equal(f.sessions[0].status, 'error'); assert.equal(f.sessions[0].disposed, 0);
  assert.equal(f.startError?.code, -32002);
  const events = readFileSync(join(f.directory, 'broker-events.ndjson'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(events.length, 1); assert.equal(events[0].type, 'error');
});

test('a failed fresh fallback is reported without the failed resume error in its journal', async t => {
  const f = await resumeBroker(t, { fallbackOnResumeFailure: true, failFresh: true });
  assert.equal(f.sessions.length, 2);
  assert.equal(f.sessions[1].status, 'error');
  assert.equal(f.startError?.code, 'fresh_failed');
  const events = readFileSync(join(f.directory, 'broker-events.ndjson'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(events.length, 1); assert.equal(events[0].type, 'error');
  assert.equal(events[0].message, 'fresh start failed');
  assert.equal(events[0].seq, 6);
});

test('rejects unsafe directories and accepts separate private socket directory', async t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-safe-')); chmodSync(root, 0o700);
  t.after(() => { assert.equal(dirname(root), realpathSync(tmpdir())); rmSync(root, { recursive: true, force: true }); });
  const bad = join(root, 'bad'); mkdirSync(bad, { mode: 0o755 });
  const identity = { id: 'id', epoch: 'epoch', token: 'x'.repeat(64), binding: {} };
  assert.throws(() => createDurableBroker({ directory: bad, identity, createSession: () => {} }), { code: 'unsafe_directory' });
  const link = join(root, 'link'); symlinkSync(bad, link);
  assert.throws(() => createDurableBroker({ directory: link, identity, createSession: () => {} }), { code: 'unsafe_directory' });
  const state = join(root, 'state'), sockets = join(root, 'sockets'); mkdirSync(state, { mode: 0o700 }); mkdirSync(sockets, { mode: 0o700 });
  const broker = createDurableBroker({ directory: state, identity, createSession: hooks => new FakeSession(hooks) });
  await broker.listen(join(sockets, 's')); await broker.start(); await broker.dispose();
});

test('rolling gzip blocks preserve exact replay, physical space accounting, and terminal recovery', async t => {
  const f = await fixture(t, { eventBlockBytes: 1024, eventMaxSealBytes: 8192 });
  const controller = await client(t, f);
  const expected = [{ eventVersion: 1, generation: 'generation', seq: 1, type: 'session' }];
  for (let index = 0; index < 80; index++) expected.push(f.session.event('thought', { text: 'delta-' + index + '-' + 'x'.repeat(80), messageId: 'message-1', append: true }));
  await tick();
  const directory = join(f.directory, 'broker-events.ndjson.segments');
  const manifest = () => JSON.parse(readFileSync(join(directory, 'index.json'), 'utf8'));
  assert.ok(manifest().blocks.length >= 4, 'the small test threshold must force multiple sealed blocks');
  const rawEventBytes = expected.reduce((sum, event) => sum + Buffer.byteLength(JSON.stringify(event) + '\n'), 0);
  const compressedEventBytes = manifest().blocks.reduce((sum, block) => sum + block.gzipBytes, 0);
  assert.ok(compressedEventBytes < rawEventBytes / 3, { compressedEventBytes, rawEventBytes });
  assert.ok(f.broker.resourceUsage.journalBytes < rawEventBytes + 4096, 'budget follows retained physical bytes after sealing');

  const observer = await client(t, f, { afterSeq: 0, mode: 'observe' });
  const replayed = observer.messages.filter(message => message.type === 'event').map(message => message.event);
  assert.deepEqual(replayed, expected, 'every delta survives sealed blocks plus the hot suffix');
  assert.deepEqual(f.session.hooks.eventStore.readEvents('ignored', { limit: 1000 }).events, expected);
  assert.deepEqual(f.session.hooks.eventStore.readEvents('ignored', { sinceSeq: 42, beforeSeq: 51, limit: 100 }).events.map(event => event.seq), [43,44,45,46,47,48,49,50]);
  assert.deepEqual(f.session.hooks.eventStore.readEvents('ignored', { tail: true, limit: 3 }).events.map(event => event.seq), [79,80,81]);

  controller.call('close-compressed', 'close');
  assert.equal((await controller.next(message => message.type === 'result' && message.opId === 'close-compressed')).ok, true);
  for (let attempt = 0; attempt < 20 && !f.broker.terminalSnapshot; attempt++) await tick();
  assert.equal(f.broker.terminalSnapshot.state.status, 'closed');
  assert.equal(statSync(join(f.directory, 'broker-events.ndjson')).size, 0, 'terminal publication seals the final hot suffix');
  assert.equal(manifest().sealedBase, false); assert.equal(manifest().sealedHot, false);
  const terminal = await client(t, f, { afterSeq: 0, mode: 'observe' });
  assert.deepEqual(terminal.messages.filter(message => message.type === 'event').map(message => message.event), expected);
});

test('the in-memory event store pages on turn boundaries exactly like the journal store', async t => {
  const f = await fixture(t);
  await client(t, f);
  // 6 turns x 5 events; each turn opens with a turn_start, then 4 deltas.
  const expected = [{ eventVersion: 1, generation: 'generation', seq: 1, type: 'session' }];
  let turn = 0;
  for (let k = 0; k < 24; k++) {
    const opens = k % 4 === 0;
    expected.push(f.session.event(opens ? 'turn_start' : 'thought', opens ? { turn: ++turn } : { text: 'd' + k, messageId: 'm' + turn, append: !opens }));
  }
  await tick();
  const store = f.session.hooks.eventStore;
  // Legacy path is untouched when no window is requested.
  assert.deepEqual(store.readEvents('ignored', { tail: true, limit: 3 }).events.map(e => e.seq), [23, 24, 25]);
  // Turn-aligned: 2 whole turns => the last 8 events (turns 5 and 6), boundary-aligned.
  const page = store.readEvents('ignored', { tail: true, limit: 1000, turnWindow: { minTurns: 2 } });
  assert.deepEqual([page.events[0].seq, page.events.at(-1).seq], [18, 25], 'starts on a turn_start');
  assert.equal(page.events[0].type, 'turn_start');
  assert.equal(page.events.filter(e => e.type === 'turn_start').length, 2);
  assert.equal(page.hasEarlier, true, 'older turns remain even though the page is far under the limit');
  assert.equal(page.oldestSeq, 18);
  // Walk all the way back: 2+2+2 turns, each page boundary-aligned, no gaps.
  let before = null, all = [], pages = 0;
  for (;;) {
    const p = store.readEvents('ignored', { tail: true, beforeSeq: before, limit: 1000, turnWindow: { minTurns: 2 } });
    if (p.events[0]?.type === 'turn_start' || p.events[0]?.seq === 1) assert.ok(true); else assert.fail('page not boundary-aligned: ' + p.events[0]?.seq);
    all = [...p.events.map(e => e.seq), ...all]; pages++;
    if (!p.hasEarlier) break;
    before = p.oldestSeq;
  }
  assert.deepEqual(all, Array.from({ length: 25 }, (_, i) => i + 1), 'every event exactly once down to the session event');
  // 6 turns of 4 => 2+2+2 turn-aligned pages, then the lone `session` event (seq 1)
  // which precedes the first turn_start and forms its own final page.
  assert.equal(pages, 4);
  // The ceiling still applies to a turn-aligned request.
  const capped = store.readEvents('ignored', { tail: true, limit: 5, turnWindow: { minTurns: 2 } });
  assert.equal(capped.events.length, 5); assert.equal(capped.hasEarlier, true);
});

// ---- Hibernation (sleeping protocol) ----

test('the idle judgement reads the AcpSession fields by the names the real class gives them', () => {
  // A renamed field would make `undefined` look idle; this locks every name the broker's judgement reads.
  const session = new AcpSession({ profile: { id: 'p', host: 'h', user: 'u', authMethod: 'key' }, agent: 'claude', cwd: '/tmp', remotePath: '/remote' });
  for (const key of Object.keys(IDLE_FIELDS)) assert.equal(session[key] === undefined, false, 'AcpSession.' + key + ' must exist');
  assert.equal(session.busy, false); assert.equal(session.pendingTurns, 0); assert.equal(session.configChanging, 0);
  assert.equal(typeof session.state, 'function'); assert.deepEqual(session.state().pendingPermissions, []); assert.equal(session.pendingElicitations.size, 0);
  assert.equal(session.turnQueue.length, 0); assert.equal(session.runningTools.size, 0);
});

test('processTreeRss sums the resident memory of a process and its descendants from a proc filesystem', () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-proc-')); t_cleanup(root);
  const stat = (pid, ppid) => { mkdirSync(join(root, String(pid)), { recursive: true }); writeFileSync(join(root, String(pid), 'stat'), `${pid} (node (worker) with) spaces) S ${ppid} ${pid} 0 0`); };
  const rss = (pid, kb) => writeFileSync(join(root, String(pid), 'status'), `Name:\tnode\nVmRSS:      ${kb} kB\nThreads:\t2\n`);
  stat(10, 1); stat(11, 10); stat(12, 11); stat(13, 1); stat(14, 13); rss(10, 100); rss(11, 200); rss(12, 50); rss(13, 9999); writeFileSync(join(root, '14', 'status'), 'Name:\tzombie\n'); writeFileSync(join(root, 'not-a-pid'), '');
  assert.equal(processTreeRss(10, root), (100 + 200 + 50) * 1024, 'the process, its child and grandchild; a sibling and a process without memory are left out');
  assert.equal(processTreeRss(13, root), 9999 * 1024);
  assert.equal(processTreeRss(14, root), 0, 'a process without a resident size counts as nothing');
  assert.equal(processTreeRss(99, root), 0, 'a process that is not listed');
  assert.equal(processTreeRss(10, join(root, 'missing')), null, 'no proc filesystem');
  assert.equal(processTreeRss(0, root), null); assert.equal(processTreeRss('10', root), null); assert.equal(processTreeRss(-1, root), null);
  mkdirSync(join(root, '15')); stat(15, 10); mkdirSync(join(root, '15', 'status'));
  assert.equal(processTreeRss(10, root), null, 'an entry that cannot be read is reported as unknown, never as a number');
});
test('processStartTime reads when a process started from the 22nd field of its stat line, counted from the end of a comm that may hold parentheses', () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'dsh-proc-')); t_cleanup(root);
  // After the comm: state, ppid and seventeen more fields, then the start time.
  const stat = (pid, start, comm = 'node') => { mkdirSync(join(root, String(pid)), { recursive: true }); writeFileSync(join(root, String(pid), 'stat'), `${pid} (${comm}) S 1 ${pid} ` + Array(16).fill('0').join(' ') + ` ${start}\n`); };
  stat(10, 12345, 'node (worker) with) spaces'); stat(11, 0); stat(12, 'not-a-number');
  assert.equal(processStartTime(10, root), 12345); assert.equal(processStartTime(11, root), null, 'a start time of zero is no start time'); assert.equal(processStartTime(12, root), null);
  assert.equal(processStartTime(99, root), null, 'a process that is not listed'); assert.equal(processStartTime(10, join(root, 'missing')), null, 'no proc filesystem');
  assert.equal(processStartTime(0, root), null); assert.equal(processStartTime('10', root), null); assert.equal(processStartTime(-1, root), null);
  // This process, as the owner records it: a start time where the host has a proc filesystem, nothing where it has none.
  const own = processStartTime(process.pid);
  assert.ok(own === null || Number.isSafeInteger(own) && own > 0, 'its own start time: ' + own);
});
function t_cleanup(root) { rmSync(root, { recursive: true, force: true }); }

async function hibernateFixture(t, options = {}) {
  const f = await fixture(t, options), a = await client(t, f);
  // The fake is idle and ready once its permission is answered.
  await a.call('answer', 'permission', { requestId: 'permission-1', optionId: 'allow' }); await a.next(m => m.type === 'result' && m.opId === 'answer');
  return { ...f, a };
}

async function leavePeer(f) {
  const left = once(f.a.socket, 'close'); f.a.socket.destroy(); await left;
  for (let i = 0; i < 100 && f.broker.clients; i++) await tick();
  assert.equal(f.broker.clients, 0, 'the server has processed disconnect');
}

test('a detached owner reuses the hibernation fence only after a continuous idle window', async t => {
  let now = 0, prove;
  const released = new Promise(resolve => { prove = resolve; });
  const f = await hibernateFixture(t, { detachedIdleMs: 100, monotonicNow: () => now, waitForAdapterExit: () => released });
  assert.equal(await f.broker.pollDetachedSleep(), false);
  now = 1000; assert.equal(await f.broker.pollDetachedSleep(), false, 'an open client prevents autonomous sleep');
  await leavePeer(f);
  assert.equal(await f.broker.pollDetachedSleep(), false, 'start the window once the peer leaves');
  now = 1099; assert.equal(await f.broker.pollDetachedSleep(), false);
  f.session.event('text', { text: 'late Agent output' });
  now = 1100; assert.equal(await f.broker.pollDetachedSleep(), false);
  now = 1200; const sleeping = f.broker.pollDetachedSleep();
  assert.equal(f.broker.sleepingSnapshot, null, 'disposing does not prove the process exited');
  const other = await client(t, f);
  other.call('late', 'prompt', { text: 'must not be admitted during drain' });
  assert.equal((await other.next(m => m.opId === 'late' && m.type !== 'accepted')).error.code, 'owner_hibernating');
  prove(); assert.equal(await sleeping, true);
  assert.ok(f.broker.sleepingSnapshot); assert.equal(f.session.disposed, 1);
});

test('a failed adapter release cannot publish an autonomous sleeping receipt', async t => {
  // Strict release failures retain the remote execution as unknown.
  let now = 0;
  const f = await hibernateFixture(t, { detachedIdleMs: 1, monotonicNow: () => now, waitForAdapterExit() { throw Object.assign(Error('adapter exit could not be established'), { code: 'adapter_release_timeout' }); } });
  await leavePeer(f);
  assert.equal(await f.broker.pollDetachedSleep(), false); now++;
  await assert.rejects(f.broker.pollDetachedSleep(), { code: 'adapter_release_timeout' });
  assert.equal(f.broker.sleepingSnapshot, null); assert.equal(f.broker.terminalSnapshot, null);
  assert.equal(await f.broker.pollDetachedSleep(), false);
});

test('an expired peer lease disconnects transport, never a wait for human input', async t => {
  let now = 0;
  const f = await fixture(t, { detachedIdleMs: 100, monotonicNow: () => now });
  const a = await client(t, f);
  now = 179_000;
  a.send({ type: 'query', opIds: [] });
  await a.next(message => message.type === 'operations');
  now = 181_000; assert.equal(await f.broker.pollDetachedSleep(), false);
  assert.equal(f.broker.clients, 1);
  const closed = once(a.socket, 'close');
  now = 360_000; assert.equal(await f.broker.pollDetachedSleep(), false); await closed;
  for (let i = 0; i < 100 && f.broker.clients; i++) await tick();
  now += 200_000; assert.equal(await f.broker.pollDetachedSleep(), false);
  assert.equal(f.session.disposed, 0); assert.equal(f.session.permissions.length, 1);
});

test('a read-only observation does not postpone the idle deadline', async t => {
  let now = 0;
  const f = await hibernateFixture(t, { detachedIdleMs: 100, monotonicNow: () => now });
  await leavePeer(f); assert.equal(await f.broker.pollDetachedSleep(), false);
  now = 90; const observer = await client(t, f, { mode: 'observe' });
  assert.equal(await f.broker.pollDetachedSleep(), false);
  await leavePeer({ ...f, a: observer });
  now = 100; assert.equal(await f.broker.pollDetachedSleep(), true);
  assert.equal(f.session.disposed, 1);
});

test('an idle owner hibernates: the fence rejects new work without admitting it, the session is disposed once, and sleeping is ready only after the durable receipt', async t => {
  const f = await fixture(t), a = await client(t, f);
  assert.equal(a.attached.sleeping, undefined, 'an awake owner does not say it is sleeping'); assert.equal(f.broker.sleepingSnapshot, null);
  assert.equal(typeof a.attached.resourceUsage?.rss, 'number', 'the attached frame reports the owner\'s resident memory');
  assert.ok(a.attached.resourceUsage.rss > 0); assert.equal(a.attached.resourceUsage.adapterRss, null, 'the fake has no adapter process');
  assert.equal(a.attached.state.resourceUsage, undefined, 'the persisted state carries no telemetry');
  // A pending permission keeps the owner awake: not idle, nothing fenced.
  a.call('hibernate-permission', 'hibernate');
  const refused = await a.next(m => m.type === 'result' && m.opId === 'hibernate-permission');
  assert.equal(refused.ok, false); assert.equal(refused.error.code, 'not_idle'); assert.match(refused.error.message, /input/);
  assert.equal(f.session.disposed, 0); assert.equal(f.broker.sleepingSnapshot, null);
  await a.call('answer', 'permission', { requestId: 'permission-1', optionId: 'allow' }); await a.next(m => m.type === 'result' && m.opId === 'answer'); await tick();
  const before = f.broker.headSeq;
  a.call('hibernate-once', 'hibernate'); await a.next(m => m.type === 'accepted' && m.opId === 'hibernate-once');
  await tick();
  assert.equal(f.session.disposed, 1);
  const result = await a.next(m => m.type === 'result' && m.opId === 'hibernate-once');
  assert.deepEqual(result.value, { ok: true, headSeq: before + 1, sessionId: 'agent-session', pid: process.pid });
  assert.equal(f.broker.headSeq, before + 1, 'exactly one lifecycle event');
  // The hibernation seals the journal; what the client received is what was written.
  const events = a.messages.filter(m => m.type === 'event').map(m => m.event);
  assert.deepEqual(events.slice(-1).map(event => [event.type, event.status]), [['lifecycle', 'detached']]);
  assert.equal(events.filter(event => event.type === 'lifecycle').length, 1, 'the lifecycle event is written once');
  const sleeping = f.broker.sleepingSnapshot;
  assert.equal(sleeping.state.status, 'detached'); assert.equal(sleeping.headSeq, before + 1); assert.equal(sleeping.sessionId, 'agent-session'); assert.equal(sleeping.forkReservation, null);
  assert.equal(sleeping.pid, process.pid); assert.equal(typeof sleeping.sleptAt, 'number'); assert.equal(sleeping.epoch, f.identity.epoch); assert.equal(sleeping.binding.agent, 'claude');
  // Both records of the owner name when its process started where the host tells, so that a reused pid is never taken for it.
  const own = processStartTime(process.pid);
  assert.equal(sleeping.pidStart, own ?? undefined, 'the sleeping record'); assert.equal(JSON.parse(readFileSync(join(f.directory, 'broker-owner.json'), 'utf8')).pidStart, own ?? undefined, 'the owner record');
  assert.equal(sleeping.requests.length, 0);
  const state = await (async () => { a.call('after', 'status'); return a.next(m => m.opId === 'after'); })();
  assert.equal(state.value.sleeping, true); assert.equal(state.value.state.status, 'detached');
  assert.match(readFileSync(join(f.directory, 'broker-state.json'), 'utf8'), /"sleeping":true/);
  // The fence: nothing new is admitted, and the operation ledger proves it.
  a.call('late-prompt', 'prompt', { text: 'too late', requestId: 'late' });
  assert.equal((await a.next(m => m.type === 'error' && m.opId === 'late-prompt')).error.code, 'owner_hibernating');
  assert.doesNotMatch(readFileSync(join(f.directory, 'broker-operations.ndjson'), 'utf8'), /late-prompt/);
  for (const method of ['steer', 'queue', 'setMode', 'cancel', 'stop']) { a.call('late-' + method, method, method === 'steer' || method === 'queue' ? { text: 'x', requestId: 'r' } : method === 'setMode' ? { modeId: 'plan' } : {}); assert.equal((await a.next(m => m.type === 'error' && m.opId === 'late-' + method)).error.code, 'owner_hibernating'); }
  assert.equal(f.session.calls.filter(call => call.method === 'prompt').length, 0);
  // A retry of the hibernate itself still reads its own receipt; explicit close remains available.
  a.call('hibernate-once', 'hibernate'); assert.equal((await a.next(m => m.type === 'result' && m.opId === 'hibernate-once')).value.ok, true);
  a.call('close', 'close'); const closed = await a.next(m => m.type === 'result' && m.opId === 'close');
  assert.equal(closed.ok, true); assert.equal(f.broker.terminalSnapshot, null, 'a hibernating owner is not a closed one');
});

test('a busy, pending, fork-reserved or otherwise occupied owner answers not_idle and is left as it was', async t => {
  const f = await fixture(t), a = await client(t, f);
  await a.call('answer', 'permission', { requestId: 'permission-1', optionId: 'allow' }); await a.next(m => m.type === 'result' && m.opId === 'answer');
  const attempt = async (opId, expected) => { a.call(opId, 'hibernate'); const reply = await a.next(m => m.type === 'result' && m.opId === opId); assert.equal(reply.ok, false); assert.equal(reply.error.code, 'not_idle'); assert.match(reply.error.message, expected); };
  f.session.busy = true; await attempt('busy', /turn/); f.session.busy = false;
  f.session.activeTurn = { id: 'turn' }; await attempt('turn', /turn/); f.session.activeTurn = null;
  f.session.turnQueue.push({ id: 'queued' }); await attempt('queue', /turn/); f.session.turnQueue.length = 0;
  f.session.titlePending = 1; await attempt('title', /pending/); f.session.titlePending = 0;
  f.session.configChanging = 1; await attempt('config', /pending/); f.session.configChanging = 0;
  f.session.cancelling = true; await attempt('cancelling', /pending/); f.session.cancelling = false;
  f.session.runningTools.add('tool'); await attempt('tools', /tools/); f.session.runningTools.clear();
  f.session.permissions.push({ requestId: 'permission-2' }); await attempt('permission', /input/); f.session.permissions.pop();
  f.session.pendingElicitations.set('form', {}); await attempt('form', /input/); f.session.pendingElicitations.clear();
  f.session.status = 'prompting'; await attempt('status', /status/); f.session.status = 'ready';
  f.session.sessionId = ''; await attempt('session', /status/); f.session.sessionId = 'agent-session';
  a.call('begin', 'beginFork', { operationId: 'fork-1', childId: 'child-1' }); await a.next(m => m.type === 'result' && m.opId === 'begin');
  await attempt('fork', /fork/);
  a.call('end', 'endFork', { operationId: 'fork-1', childId: 'child-1' }); await a.next(m => m.type === 'result' && m.opId === 'end');
  // Another operation still in flight — admitted but not yet returned — keeps the owner awake too.
  a.call('slow-prompt', 'prompt', { text: 'in flight', requestId: 'in-flight' }); await a.next(m => m.type === 'accepted' && m.opId === 'slow-prompt'); await tick();
  f.session.status = 'ready'; f.session.busy = false; f.session.pendingTurns = 0;
  await attempt('operation', /operation/);
  f.session.finish(); await a.next(m => m.type === 'result' && m.opId === 'slow-prompt'); await tick();
  assert.equal(f.session.disposed, 0); assert.equal(f.broker.sleepingSnapshot, null);
  const snapshot = await (async () => { a.call('final', 'status'); return a.next(m => m.opId === 'final'); })();
  assert.equal(snapshot.value.sleeping, undefined);
});

test('sleeping is not ready until the hibernate receipt is durable; a hibernation that cannot be persisted is reported as that', async t => {
  // Case 1: the lifecycle event of the dispose cannot be synced. The hibernation answers persistence_failed.
  let failing = 0, opInode;
  const f = await fixture(t, { syncFile(fd) {
    // `failing` counts from 1: the fsync of the hibernate admission, then that of its receipt.
    if (failing && fstatSync(fd).ino === opInode && ++failing === 3) throw Object.assign(new Error('receipt fsync failure'), { code: 'EIO' });
    if (failing === 1 && fstatSync(fd).ino === opInode) failing = 2;
    if (failing === 'event') throw Object.assign(new Error('lifecycle fsync failure'), { code: 'EIO' });
    fsyncSync(fd);
  } }), a = await client(t, f);
  opInode = statSync(join(f.directory, 'broker-operations.ndjson')).ino;
  await a.call('answer', 'permission', { requestId: 'permission-1', optionId: 'allow' }); await a.next(m => m.type === 'result' && m.opId === 'answer'); await tick();
  failing = 1; a.call('hibernate-failed', 'hibernate');
  const unknown = await a.next(m => m.type === 'result' && m.opId === 'hibernate-failed');
  assert.equal(unknown.ok, false); assert.equal(unknown.durable, false); assert.equal(unknown.error.code, 'remote_outcome_unknown');
  assert.equal(f.session.disposed, 1); assert.equal(f.broker.sleepingSnapshot, null, 'no durable receipt, nothing to publish');
  assert.equal(f.broker.operations.get('hibernate-failed').status, 'unknown');
  assert.equal(f.broker.terminalSnapshot, null);
  await f.broker.dispose();
  // Case 2: the dispose's own event cannot be synced. The Agent session is released, the hibernation says so,
  // and the fence stays up: close is answered, nothing else is.
  let eventInode = 0;
  const g = await fixture(t, { syncFile(fd) { if (failing === 'event' && fstatSync(fd).ino === eventInode) throw Object.assign(new Error('lifecycle fsync failure'), { code: 'EIO' }); fsyncSync(fd); } }), b = await client(t, g);
  eventInode = statSync(join(g.directory, 'broker-events.ndjson')).ino;
  await b.call('answer', 'permission', { requestId: 'permission-1', optionId: 'allow' }); await b.next(m => m.type === 'result' && m.opId === 'answer'); await tick();
  failing = 'event'; b.call('hibernate-event', 'hibernate');
  const failed = await b.next(m => m.type === 'result' && m.opId === 'hibernate-event');
  assert.equal(failed.ok, false); assert.equal(failed.error.code, 'remote_outcome_unknown', 'a persistence failure makes the pending hibernation unknown, like any operation');
  assert.equal(g.session.disposed, 1); assert.equal(g.broker.sleepingSnapshot, null);
  b.call('state-after-failure', 'status'); assert.equal((await b.next(m => m.opId === 'state-after-failure')).value.sleeping, undefined, 'an owner whose hibernation could not be receipted is not reported sleeping');
  b.call('after-failure', 'prompt', { text: 'x', requestId: 'r' });
  assert.equal((await b.next(m => m.type === 'error' && m.opId === 'after-failure')).error.code, 'owner_hibernating', 'the fence is up');
  b.call('close', 'close'); const close = await b.next(m => m.type === 'result' && m.opId === 'close');
  assert.equal(close.ok, true); assert.equal(close.durable, false); assert.equal(close.value.outcome, 'unknown');
});

test('stopListening refuses new attaches while the clients already served keep their socket', async t => {
  const f = await fixture(t), a = await client(t, f);
  f.broker.stopListening();
  const refused = new Promise(resolve => { const socket = net.createConnection(f.socketPath); socket.on('error', error => resolve(error.code)); socket.on('connect', () => { socket.destroy(); resolve('connected'); }); });
  assert.ok(['ECONNREFUSED', 'ENOENT'].includes(await refused), 'a new connection is refused (the socket path is removed on some platforms)');
  a.call('still-served', 'status'); assert.ok((await a.next(m => m.opId === 'still-served')).value);
  f.broker.stopListening(); await tick();
  assert.equal(f.broker.clients, 1);
});
