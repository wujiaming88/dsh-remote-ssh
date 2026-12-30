// Host line coverage, part C: the durable execution owner (its socket protocol)
// and the remote bootstrap helper that starts or attaches to it. The owner is
// driven by a stand-in Agent session; the helper is the exact function that is
// serialized to the remote host, run here in a vm context whose `process`,
// `node:net`, `node:os` and `node:child_process` are stand-ins. Nothing is
// contacted and no process is started.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import vm from 'node:vm';
import { isDeepStrictEqual } from 'node:util';
import fs, { mkdtempSync, realpathSync, chmodSync, rmSync, readFileSync, writeFileSync, mkdirSync, symlinkSync, truncateSync, existsSync, statSync, readdirSync, fstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, basename, isAbsolute } from 'node:path';
import { randomBytes, randomUUID, createHash, createHmac } from 'node:crypto';
import zlib from 'node:zlib';
import { PassThrough, Writable } from 'node:stream';
import { EventEmitter, once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { createDurableBroker } from '../lib/durable-broker.js';
import { buildDurableLaunchSpec } from '../lib/durable-launch.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const code = expected => error => error && error.code === expected;
const inTemp = (t, prefix) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  t.after(() => { assert.equal(dirname(dir), realpathSync(tmpdir())); rmSync(dir, { recursive: true, force: true }); });
  return dir;
};

/* ------------------------------------------------------------------ *
 * lib/durable-broker.js
 * ------------------------------------------------------------------ */

/** The smallest Agent session the owner can drive: events are journalled through the hooks it is given. */
class Owner {
  constructor(hooks) { this.hooks = hooks; this.status = 'idle'; this.eventSeq = 0; this.generation = 'generation'; this.calls = []; this.answers = []; }
  state() { return { status: this.status, cursor: { generation: this.generation, seq: this.eventSeq }, pendingPermissions: [], pendingElicitations: [], busy: this.answers.length > 0, pendingTurns: this.answers.length, activeTurn: null }; }
  emit(type, extra = {}) { const event = { eventVersion: 1, generation: this.generation, seq: ++this.eventSeq, type, ...extra }; this.hooks.onEvent(event); return event; }
  async start() { this.status = 'ready'; this.emit('session'); }
  prompt(text, options) { this.calls.push({ method: 'prompt', text, options }); this.status = 'prompting'; this.emit('turn_start', { turnId: 'turn-' + this.eventSeq }); return new Promise(resolve => this.answers.push(resolve)); }
  settle(value) { const answer = this.answers.shift(); this.emit('stop', { turnId: 'turn-1', stopReason: 'end_turn', busy: false }); this.status = 'ready'; answer(value); }
  async cancel() { this.calls.push({ method: 'cancel' }); return { ok: true, sent: true }; }
  async stop() { return this.cancel(); }
  async setTitle(title) { return { title }; }
  async close() { this.closeCount = (this.closeCount || 0) + 1; this.status = 'closed'; for (const answer of this.answers.splice(0)) answer({ stopReason: 'cancelled' }); }
  async dispose() { this.disposed = (this.disposed || 0) + 1; }
}
const identityOf = () => ({ id: randomUUID(), epoch: randomUUID(), token: randomBytes(32).toString('hex'), binding: { remotePath: '/remote/work', agent: 'claude' } });

async function brokerFixture(t, options = {}) {
  const directory = options.directory || inTemp(t, 'dsh-owner-');
  chmodSync(directory, 0o700);
  const identity = identityOf();
  const f = { directory, identity, socketPath: join(directory, 'owner.sock') };
  f.broker = createDurableBroker({ directory, identity, ...options, createSession: hooks => (f.owner = new Owner(hooks)) });
  await f.broker.listen(f.socketPath);
  await f.broker.start();
  t.after(() => f.broker.dispose());
  return f;
}
async function peer(t, f, attach = {}) {
  const socket = net.createConnection(f.socketPath);
  const messages = [], waiters = [];
  let text = '';
  socket.setEncoding('utf8');
  socket.on('error', () => {});
  const ended = new Promise(resolve => socket.on('end', () => resolve(true)));
  socket.on('data', data => {
    text += data;
    let end;
    while ((end = text.indexOf('\n')) >= 0) {
      const message = JSON.parse(text.slice(0, end));
      text = text.slice(end + 1);
      messages.push(message);
      for (const waiter of [...waiters]) if (waiter.predicate(message)) { waiters.splice(waiters.indexOf(waiter), 1); clearTimeout(waiter.timer); api.cursor = messages.length; waiter.resolve(message); }
    }
  });
  t.after(() => socket.destroy());
  await once(socket, 'connect');
  const api = {
    socket, messages, ended,
    send(message) { socket.write(JSON.stringify({ v: 1, ...message }) + '\n'); },
    // Answers are taken in order: each message is returned to one caller only.
    next(predicate) {
      const index = messages.findIndex((message, at) => at >= (api.cursor || 0) && predicate(message));
      if (index >= 0) { api.cursor = index + 1; return Promise.resolve(messages[index]); }
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, timer: setTimeout(() => { waiters.splice(waiters.indexOf(waiter), 1); reject(new Error('No owner message arrived for ' + String(predicate) + ': ' + JSON.stringify(messages.map(({ type, opId, error, status }) => ({ type, opId, status, error }))))); }, 3000) };
        waiters.push(waiter);
      });
    },
    call(opId, method, args = {}, extra = {}) { api.send({ type: 'call', opId, method, args, epoch: f.identity.epoch, fence: api.attached?.fence, ...extra }); },
  };
  api.send({ type: 'attach', id: f.identity.id, epoch: f.identity.epoch, token: f.identity.token, consumerId: randomUUID(), afterSeq: 0, mode: 'control', ...attach });
  api.attached = await api.next(message => ['attached', 'error'].includes(message.type));
  return api;
}

test('the owner refuses a directory that is not a private, canonical place of its own', async t => {
  const base = inTemp(t, 'dsh-owner-dir-');
  const good = join(base, 'private');
  mkdirSync(good, { mode: 0o700 });
  const identity = identityOf();
  const start = directory => createDurableBroker({ directory, identity, createSession: hooks => new Owner(hooks) });
  for (const [name, directory] of [['relative', 'owner'], ['a file', join(base, 'file')], ['a symlink', join(base, 'link')], ['a shared directory', join(base, 'shared')], ['a non-canonical path', join(tmpdir(), basename(base), 'private')]]) {
    if (name === 'a file') writeFileSync(directory, 'x');
    if (name === 'a symlink') symlinkSync(good, directory);
    if (name === 'a shared directory') mkdirSync(directory, { mode: 0o755 });
    assert.throws(() => start(directory), code('unsafe_directory'), name);
  }
  const owner = start(good);
  assert.equal(owner.identity.id, identity.id);
  assert.deepEqual(owner.identity.binding, identity.binding);
  assert.equal(owner.terminalSnapshot, null, 'nothing is terminal before the Agent started');
  await owner.listen(join(good, 'owner.sock'));
  await owner.start();
  await owner.dispose();
  assert.equal(existsSync(join(good, 'broker-owner.json')), true, 'the owner record stays for a later attach');
});

test('after attaching, a controller acknowledges events, detaches or is told about frames the owner does not know', async t => {
  const f = await brokerFixture(t);
  const control = await peer(t, f);
  assert.equal(control.attached.type, 'attached');
  assert.equal(control.attached.fence, 1);
  assert.equal(control.attached.retainedFromSeq, 1);
  assert.equal(control.attached.state.status, 'ready');
  assert.deepEqual(control.attached.requests, []);
  control.call('prompt-1', 'prompt', { text: 'hello' });
  const accepted = await control.next(message => message.type === 'accepted');
  assert.equal(accepted.opId, 'prompt-1');
  assert.equal(accepted.durable, true);
  const started = await control.next(message => message.type === 'event' && message.event.type === 'turn_start');
  assert.equal(started.event.seq, 2);
  // Acks are contiguous: each one names a sequence the owner reached and never moves backwards.
  control.send({ type: 'ack', epoch: f.identity.epoch, throughSeq: 0 });
  control.send({ type: 'ack', epoch: f.identity.epoch, throughSeq: 2 });
  control.send({ type: 'ack', epoch: f.identity.epoch, throughSeq: 1 });
  const backwards = await control.next(message => message.type === 'error');
  assert.equal(backwards.error.code, 'bad_ack');
  control.send({ type: 'ack', epoch: 'another-epoch', throughSeq: 2 });
  assert.equal((await control.next(message => message.type === 'error' && message.error.code === 'bad_ack' && message !== backwards)).error.code, 'bad_ack');
  control.send({ type: 'ack', epoch: f.identity.epoch, throughSeq: 1.5 });
  await control.next(message => message.type === 'error' && message !== backwards && message.error.message === 'Invalid contiguous event acknowledgement');
  control.send({ type: 'ack', epoch: f.identity.epoch, throughSeq: 99 });
  await control.next(message => message.type === 'error' && message.error.code === 'bad_ack' && message !== backwards);
  control.send({ type: 'nonsense' });
  const unknown = await control.next(message => message.type === 'error' && message.error.code === 'bad_message');
  assert.equal(unknown.error.message, 'Unknown broker message');
  control.send({ v: 2, type: 'call', opId: 'x', method: 'status', args: {} });
  assert.equal((await control.next(message => message.type === 'error' && message.error.code === 'protocol_version')).error.message, 'Unsupported broker protocol');
  control.send({ type: 'call', opId: 'status-1', method: 'status', args: {}, epoch: f.identity.epoch, fence: 1 });
  const status = await control.next(message => message.type === 'result' && message.opId === 'status-1');
  assert.equal(status.value.state.status, 'prompting');
  assert.equal(status.value.state.busy, true);
  assert.equal(status.value.headSeq, 2);
  // A second frame that arrives before the attach reply is answered is refused, not queued.
  const impatient = await peer(t, f, { afterSeq: 1 });
  assert.equal(impatient.attached.type, 'attached');
  // Frames that arrive behind a refused attach are answered too, then the connection is closed.
  const stranger = net.createConnection(f.socketPath);
  const strangerMessages = [];
  stranger.setEncoding('utf8');
  let strangerText = '';
  stranger.on('data', data => { strangerText += data; for (let end; (end = strangerText.indexOf('\n')) >= 0;) { strangerMessages.push(JSON.parse(strangerText.slice(0, end))); strangerText = strangerText.slice(end + 1); } });
  stranger.on('error', () => {});
  await once(stranger, 'connect');
  stranger.write(JSON.stringify({ v: 1, type: 'attach', id: f.identity.id, token: 'wrong', consumerId: 'stranger', afterSeq: 0, mode: 'observe' }) + '\n' + JSON.stringify({ v: 1, type: 'query', opIds: [] }) + '\n');
  await once(stranger, 'end');
  assert.deepEqual(strangerMessages.map(message => message.error.code), ['attach_pending'], 'the frame behind the refused attach is answered first; the attach itself then closes the connection');
  stranger.destroy();
  // Detaching ends only this connection; the owner and its history remain.
  control.send({ type: 'detach' });
  assert.equal(await control.ended, true);
  assert.equal(f.owner.disposed, undefined);
  const again = await peer(t, f, { mode: 'observe', afterSeq: 1 });
  assert.equal(again.attached.type, 'attached', JSON.stringify(again.attached));
  assert.deepEqual(again.messages.filter(message => message.type === 'event').map(message => message.event.seq), [2], 'the observer resumes from its cursor');
  again.call('prompt-2', 'prompt', { text: 'from an observer' });
  assert.equal((await again.next(message => message.type === 'error' && message.opId === 'prompt-2')).error.code, 'writer_fenced');
  const resumed = await peer(t, f, { reconnect: true, afterSeq: 2 });
  assert.equal(resumed.attached.type, 'error');
  assert.equal(resumed.attached.error.code, 'writer_fenced', 'an unconfirmed reconnect cannot replace the controller that is still attached');
  f.owner.settle({ stopReason: 'end_turn' });
  const result = await again.next(message => message.type === 'result' && message.opId === 'prompt-1');
  assert.equal(result.ok, true);
  assert.equal(result.value.stopReason, 'end_turn');
  assert.equal(f.broker.headSeq, 3);
  assert.equal(f.broker.operations.get('prompt-1').status, 'completed');
  assert.deepEqual(Object.keys(f.broker.resourceUsage).sort(), ['controlJournalBytes', 'controlOperations', 'journalBytes', 'ordinaryOperations', 'pendingBytes', 'resultBytes', 'stateBytes']);
});

test('an owner result that cannot be journalled is reported as unknown and ends the execution', async t => {
  const f = await brokerFixture(t);
  const control = await peer(t, f);
  control.call('prompt-1', 'prompt', { text: 'hello' });
  await control.next(message => message.type === 'accepted');
  f.owner.settle({ stopReason: 'end_turn', usage: 1n });
  const result = await control.next(message => message.type === 'result' && message.opId === 'prompt-1');
  assert.equal(result.ok, false);
  assert.equal(result.durable, false);
  assert.equal(result.error.code, 'remote_outcome_unknown');
  assert.equal(f.broker.operations.get('prompt-1').status, 'unknown');
  assert.equal(f.broker.terminalSnapshot, null);
  await tick();
  assert.equal(f.owner.closeCount, 1, 'the owner closes its Agent instead of continuing without a journal');
  control.call('prompt-2', 'prompt', { text: 'again' });
  assert.equal((await control.next(message => message.type === 'error' && message.opId === 'prompt-2')).error.code, 'persistence_failed');
  assert.equal(f.owner.calls.length, 1);
  const after = await peer(t, f, { mode: 'observe', afterSeq: 0 });
  assert.equal(after.attached.state.status, 'error');
  assert.equal(after.attached.state.lastError, 'Broker persistence unavailable; task outcome is unknown');
  assert.equal(after.attached.state.persistenceError, 'broker_error', 'an error without a protocol code is reported by that name');
  assert.deepEqual(after.attached.requests, [], 'the retained request identities are not advertised once persistence failed');
});

/* ------------------------------------------------------------------ *
 * lib/durable-launch.js: buildDurableLaunchSpec
 * ------------------------------------------------------------------ */

// A sync hook that fails for one journal of the owner, chosen by file name, from the nth write on.
function failingSync(directory, matches, after = 0, code = 'EIO') {
  const seen = new Map();
  return fd => {
    const names = readdirSync(directory);
    const ino = fstatSync(fd).ino;
    const name = names.find(candidate => { try { return statSync(join(directory, candidate)).ino === ino; } catch { return false; } });
    if (!name || !matches(name)) return;
    // Counted per file: descriptors are reused, a journal's inode is not.
    const count = (seen.get(ino) || 0) + 1;
    seen.set(ino, count);
    if (count > after) throw Object.assign(new Error('disk full'), { code });
  };
}
const codes = messages => messages.map(message => message.error ? [message.opId, message.error.code] : [message.opId, message.type, message.durable, message.ok]);

test('the owner journals its history in sealed blocks and pages it the same way a resumed reader would', async t => {
  const f = await brokerFixture(t, { eventBlockBytes: 220 });
  const control = await peer(t, f);
  const stamps = [];
  for (let i = 0; i < 9; i++) {
    if (i === 4) stamps.push(f.owner.emit('turn_start', { turnId: 'turn-1', ts: 1700000000000 + i }));
    stamps.push(f.owner.emit('text', { text: 'x'.repeat(60), ts: 1700000000000 + i }));
  }
  await control.next(message => message.type === 'event' && message.event.seq === stamps.at(-1).seq);
  const segmentDirectory = join(f.directory, 'broker-events.ndjson.segments');
  const index = JSON.parse(readFileSync(join(segmentDirectory, 'index.json'), 'utf8'));
  assert.equal(index.version, 1);
  assert.ok(index.blocks.length >= 1, 'a hot suffix over the block size is sealed');
  assert.ok(index.blocks.length >= 2, 'the hot suffix is sealed more than once: ' + JSON.stringify(index));
  const history = [{ seq: 1 }, ...stamps];
  for (const block of index.blocks) {
    const held = history.filter(event => event.seq >= block.firstSeq && event.seq <= block.lastSeq);
    const stamped = held.filter(event => event.ts !== undefined);
    assert.equal(block.eventCount, held.length);
    assert.deepEqual([block.firstTs, block.lastTs], [stamped[0]?.ts, stamped.at(-1)?.ts], 'the block index describes exactly the events it holds: ' + JSON.stringify(block));
  }
  assert.equal(index.blocks[0].firstSeq, 1);
  assert.equal(index.blocks.at(-1).lastSeq >= 9, true, 'most of the history is sealed');
  const read = (...args) => f.owner.hooks.eventStore.readEvents('id', ...args);
  const page = read({ tail: true, turnWindow: { minTurns: 1 } });
  assert.deepEqual({ seqs: page.events.map(event => event.seq), types: page.events.map(event => event.type), hasMore: page.hasMore, hasEarlier: page.hasEarlier, lastSeq: page.lastSeq, generation: page.generation, oldestSeq: page.oldestSeq },
    { seqs: [6, 7, 8, 9, 10, 11], types: ['turn_start', 'text', 'text', 'text', 'text', 'text'], hasMore: false, hasEarlier: true, lastSeq: 11, generation: 'generation', oldestSeq: 6 }, 'a turn window ends on the start of the first whole turn');
  const ceiling = read({ tail: true, turnWindow: { minTurns: 5 }, limit: 2 });
  assert.deepEqual(ceiling.events.map(event => event.seq), [10, 11], 'the size limit wins when the window is not reached');
  assert.equal(read({ tail: true, turnWindow: { minTurns: 5 }, sinceSeq: 8 }).events.length, 3, 'the window starts after the reader cursor');
  const tail = read({ tail: true, limit: 3 });
  assert.deepEqual([tail.events.map(event => event.seq), tail.hasMore, tail.hasEarlier, tail.oldestSeq], [[9, 10, 11], false, true, 9]);
  const forward = read({ sinceSeq: 1, limit: 2 });
  assert.deepEqual([forward.events.map(event => event.seq), forward.hasMore, forward.hasEarlier, forward.oldestSeq], [[2, 3], true, false, 2]);
  assert.deepEqual(read({ sinceSeq: 1, limit: 2, beforeSeq: 4 }).events.map(event => event.seq), [2, 3]);
  assert.deepEqual(read({ sinceSeq: 11 }).events, [], 'a reader at the head gets nothing');
  assert.equal(read({ limit: 'x' }).events.length, 11, 'a limit that is not a number falls back to the default');
  // A reader that attaches late replays the sealed block and the hot suffix as one history.
  const late = await peer(t, f, { mode: 'observe' });
  assert.deepEqual(late.messages.filter(message => message.type === 'event').map(message => message.event.seq), Array.from({ length: 11 }, (_, i) => i + 1));
  assert.equal(late.messages.at(-1).type, 'attached');
});

test('operations are answered from their journal record, and a fork reserves an idle owner', async t => {
  const f = await brokerFixture(t);
  const control = await peer(t, f);
  control.call('title-1', 'setTitle', { title: 'Named' });
  const titled = await control.next(message => message.opId === 'title-1' && message.type === 'result');
  assert.deepEqual([titled.ok, titled.value, titled.durable], [true, { title: 'Named' }, true]);
  assert.equal((await control.next(message => message.type === 'state')).state.cursor.seq, 1);
  control.call('title-1', 'setTitle', { title: 'Named' });
  assert.deepEqual(await control.next(message => message.opId === 'title-1'), titled, 'a repeated call is answered with the recorded result');
  control.send({ type: 'call', opId: 'title-1', method: 'setTitle', args: { title: 'Other' }, epoch: f.identity.epoch, fence: control.attached.fence });
  assert.equal((await control.next(message => message.opId === 'title-1' && message.error)).error.code, 'operation_conflict');
  control.call('prompt-1', 'prompt', { text: 'hello' });
  const accepted = await control.next(message => message.opId === 'prompt-1' && message.type === 'accepted');
  assert.deepEqual([accepted.status, accepted.durable, accepted.digest.length], ['pending', true, 64]);
  control.call('prompt-1', 'prompt', { text: 'hello' });
  assert.deepEqual(await control.next(message => message.opId === 'prompt-1'), accepted, 'a call repeated while it runs is acknowledged again, without running twice');
  assert.equal(f.owner.calls.filter(call => call.method === 'prompt').length, 1);
  // Queries describe every kind of record.
  control.send({ type: 'query', opIds: ['title-1', 'prompt-1', 'missing'], epoch: 'other' });
  assert.equal((await control.next(message => message.error?.code === 'epoch_mismatch' && message.opId === undefined)).error.code, 'epoch_mismatch');
  control.send({ type: 'query', opIds: 'title-1' });
  assert.equal((await control.next(message => message.error?.code === 'bad_query')).error.code, 'bad_query');
  control.send({ type: 'query', opIds: [1] });
  assert.equal((await control.next(message => message.error?.code === 'bad_query')).error.code, 'bad_query');
  control.send({ type: 'query', opIds: ['title-1', 'prompt-1', 'missing'] });
  const operations = (await control.next(message => message.type === 'operations')).operations;
  assert.deepEqual(operations.map(operation => [operation.opId, operation.method, operation.status, operation.digest?.length, operation.result?.type]),
    [['title-1', 'setTitle', 'completed', 64, 'result'], ['prompt-1', 'prompt', 'pending', 64, undefined], ['missing', undefined, 'not_found', undefined, undefined]]);
  assert.equal('result' in operations[2], false);
  // A failed form response is reported by its own code.
  f.owner.elicitation = async () => { throw Object.assign(new Error('declined'), { code: 'form_declined' }); };
  control.call('form-1', 'elicitation', { requestId: 'form-1' });
  const declined = await control.next(message => message.opId === 'form-1' && message.type === 'result');
  assert.deepEqual([declined.ok, declined.error, declined.durable], [false, { code: 'form_declined', message: 'Form response failed' }, true]);
  f.owner.elicitation = async () => ({ ok: true, requestId: 'form-1', action: 'accept', extra: 'dropped' });
  control.call('form-2', 'elicitation', { requestId: 'form-2' });
  assert.deepEqual((await control.next(message => message.opId === 'form-2' && message.type === 'result')).value, { ok: true, requestId: 'form-1', action: 'accept' });
  // Fork reservations are journalled and lock the source execution.
  control.send({ type: 'call', opId: 'fork-bad', method: 'beginFork', args: { operationId: '', childId: 'child' }, epoch: f.identity.epoch, fence: control.attached.fence });
  assert.equal((await control.next(message => message.opId === 'fork-bad' && message.error)).error.code, 'bad_fork_reservation');
  control.send({ type: 'call', opId: 'fork-end', method: 'endFork', args: { operationId: 'fork-1', childId: 'child' }, epoch: f.identity.epoch, fence: control.attached.fence });
  assert.equal((await control.next(message => message.opId === 'fork-end' && message.error)).error.code, 'fork_reservation_conflict');
  control.send({ type: 'call', opId: 'fork-1', method: 'beginFork', args: { operationId: 'fork-1', childId: 'child' }, epoch: f.identity.epoch, fence: control.attached.fence });
  assert.equal((await control.next(message => message.opId === 'fork-1' && message.error)).error.code, 'fork_busy', 'a busy owner cannot be forked');
  // The refused call is a completed operation of its own; a new call makes the reservation.
  f.owner.settle({ stopReason: 'end_turn' });
  await control.next(message => message.opId === 'prompt-1' && message.type === 'result');
  control.call('fork-2', 'beginFork', { operationId: 'fork-2', childId: 'child' });
  const reserved = await control.next(message => message.opId === 'fork-2' && message.type === 'result');
  assert.deepEqual([reserved.ok, reserved.value], [true, { operationId: 'fork-2', childId: 'child' }]);
  assert.equal(f.owner.forking, true);
  control.call('status-fork', 'status');
  assert.deepEqual((await control.next(message => message.opId === 'status-fork')).value.forkReservation, { operationId: 'fork-2', childId: 'child' });
  for (const deadline = Date.now() + 2000; !control.messages.some(message => message.type === 'state' && message.forkReservation) && Date.now() < deadline;) await tick();
  assert.deepEqual(control.messages.find(message => message.type === 'state' && message.forkReservation)?.forkReservation, { operationId: 'fork-2', childId: 'child' }, 'the reservation is part of the owner state: ' + JSON.stringify(control.messages.filter(message => message.type === 'state').map(message => [message.state.status, message.state.cursor.seq, message.forkReservation, message.state.persistenceError])));
  control.call('fork-2', 'beginFork', { operationId: 'fork-2', childId: 'child' });
  assert.deepEqual((await control.next(message => message.opId === 'fork-2' && message.type === 'result')).value, { operationId: 'fork-2', childId: 'child' }, 'the same reservation is returned again');
  control.call('other', 'setTitle', { title: 'Not now' });
  assert.equal((await control.next(message => message.opId === 'other' && message.error)).error.code, 'fork_busy');
  control.send({ type: 'call', opId: 'fork-end-other', method: 'endFork', args: { operationId: 'fork-2', childId: 'another' }, epoch: f.identity.epoch, fence: control.attached.fence });
  assert.equal((await control.next(message => message.opId === 'fork-end-other' && message.error)).error.code, 'fork_reservation_conflict');
  // An operation id is bound to its arguments for good.
  control.send({ type: 'call', opId: 'fork-end', method: 'endFork', args: { operationId: 'fork-2', childId: 'child' }, epoch: f.identity.epoch, fence: control.attached.fence });
  assert.equal((await control.next(message => message.opId === 'fork-end' && message.error)).error.code, 'operation_conflict');
  control.call('fork-release', 'endFork', { operationId: 'fork-2', childId: 'child' });
  assert.deepEqual((await control.next(message => message.opId === 'fork-release' && message.type === 'result')).value, { operationId: 'fork-2', childId: 'child', released: true });
  assert.equal(f.owner.forking, false);
  assert.deepEqual(readFileSync(join(f.directory, 'broker-fork.ndjson'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line).type), ['reserved', 'released']);
  control.call('after', 'setTitle', { title: 'Later' });
  assert.equal((await control.next(message => message.opId === 'after' && message.type === 'result')).ok, true);
});


const ownerDirectory = t => { const directory = inTemp(t, 'dsh-owner-'); chmodSync(directory, 0o700); return directory; };
const operationsJournal = name => name === 'broker-operations.ndjson';

test('a journal file that is not private to this user is refused before anything is written to it', async t => {
  // The owner record is written first; every later journal file is checked again when it is opened. A file
  // that does not belong to this user (as the owner sees it) stops the start before any history is kept.
  const directory = ownerDirectory(t);
  const getuid = process.getuid;
  let stranger;
  try {
    stranger = createDurableBroker({ directory, identity: identityOf(), syncFile: () => { process.getuid = () => getuid.call(process) + 1; }, createSession: hooks => new Owner(hooks) });
  } catch (error) {
    assert.equal(error.code, 'unsafe_file');
    assert.match(error.message, /private regular files/);
  } finally { process.getuid = getuid; }
  assert.equal(stranger, undefined);
  assert.deepEqual(fs.readdirSync(directory).sort(), ['broker-events.ndjson', 'broker-owner.json'], 'the owner record and an empty event journal are all that exist');
  assert.equal(statSync(join(directory, 'broker-events.ndjson')).size, 0);
});

test('a journal that cannot be written freezes the owner instead of losing an outcome', async t => {
  // An ordinary operation whose admission cannot be journalled is never submitted.
  const admission = ownerDirectory(t);
  const refused = await brokerFixture(t, { directory: admission, syncFile: failingSync(admission, operationsJournal) });
  const control = await peer(t, refused);
  control.call('prompt-1', 'prompt', { text: 'hello' });
  assert.equal((await control.next(message => message.opId === 'prompt-1')).error.code, 'persistence_failed');
  assert.deepEqual(refused.owner.calls, [], 'the prompt never reached the Agent');
  const failed = await control.next(message => message.type === 'state' && message.state.persistenceError);
  assert.deepEqual([failed.state.status, failed.state.outcome, failed.state.persistenceError, failed.state.cursor], ['error', 'unknown', 'EIO', { generation: 'generation', seq: 1 }]);
  control.call('prompt-1', 'prompt', { text: 'hello' });
  assert.equal((await control.next(message => message.opId === 'prompt-1' && message.type === 'error')).error.code, 'persistence_failed', 'nothing new is admitted once the journal has failed');
  for (let i = 0; i < 20 && refused.owner.status !== 'closed'; i++) await tick();
  assert.equal(refused.owner.closeCount, 1, 'the owner closes its Agent');
  // The safety close is still served, and it does not claim to be durable.
  control.call('close-1', 'close');
  assert.equal((await control.next(message => message.opId === 'close-1' && message.type === 'accepted')).durable, false, 'the safety close is admitted without a receipt');
  const closed = await control.next(message => message.opId === 'close-1' && message.type === 'result');
  assert.deepEqual([closed.ok, closed.durable, closed.value], [true, false, { closed: true, durable: false, outcome: 'unknown' }]);
  control.call('status-1', 'status');
  const snapshot = (await control.next(message => message.opId === 'status-1')).value;
  assert.deepEqual([snapshot.state.status, snapshot.persistenceFailure, snapshot.outcome, snapshot.requests], ['error', { code: 'EIO', message: 'disk full' }, 'unknown', []]);
  await refused.broker.close();
  assert.equal(refused.owner.closeCount, 1, 'closing the owner again does not close its Agent twice');

  // An operation that ran but whose result cannot be journalled is reported as unknown.
  const completion = ownerDirectory(t);
  const unfinished = await brokerFixture(t, { directory: completion, syncFile: failingSync(completion, operationsJournal, 1) });
  const pending = await peer(t, unfinished);
  pending.call('prompt-1', 'prompt', { text: 'hello' });
  assert.equal((await pending.next(message => message.opId === 'prompt-1' && message.type === 'accepted')).durable, true);
  unfinished.owner.settle({ stopReason: 'end_turn' });
  const unknown = await pending.next(message => message.opId === 'prompt-1' && message.type === 'result');
  assert.deepEqual([unknown.ok, unknown.durable, unknown.error.code], [false, false, 'remote_outcome_unknown']);
  pending.call('prompt-1', 'prompt', { text: 'hello' });
  assert.deepEqual(await pending.next(message => message.opId === 'prompt-1'), unknown, 'the unknown outcome is what a repeated call is told');
  pending.send({ type: 'query', opIds: ['prompt-1'] });
  assert.equal((await pending.next(message => message.type === 'operations')).operations[0].status, 'unknown');

  // A safety control whose receipt cannot be journalled is admitted, but never reported as durable.
  const budget = await brokerFixture(t, { maxControlJournalBytes: 120 });
  const limited = await peer(t, budget);
  limited.call('stop-1', 'stop');
  const admitted = await limited.next(message => message.opId === 'stop-1' && message.type === 'accepted');
  assert.deepEqual([admitted.status, admitted.durable], ['pending', false], 'a receipt over the control journal budget is volatile');
  const receipt = await limited.next(message => message.opId === 'stop-1' && message.type === 'result');
  assert.deepEqual([receipt.ok, receipt.durable, receipt.value], [true, false, { ok: true, sent: true, durable: false, outcome: 'unknown' }]);
  limited.call('status-1', 'status');
  assert.equal('persistenceFailure' in (await limited.next(message => message.opId === 'status-1')).value, false, 'the budget itself is not a failure');
  limited.call('stop-2', 'stop');
  assert.deepEqual((await limited.next(message => message.opId === 'stop-2' && message.type === 'result')).value.durable, false, 'every later receipt is volatile as well');

  // A receipt whose completion cannot be written fails the journal like any other write.
  const controlDirectory = ownerDirectory(t);
  const failing = await brokerFixture(t, { directory: controlDirectory, syncFile: failingSync(controlDirectory, operationsJournal, 1) });
  const late = await peer(t, failing);
  late.call('stop-1', 'stop');
  assert.equal((await late.next(message => message.opId === 'stop-1' && message.type === 'accepted')).durable, true);
  const volatile = await late.next(message => message.opId === 'stop-1' && message.type === 'result');
  assert.deepEqual([volatile.ok, volatile.durable, volatile.value, volatile.error], [true, false, { ok: true, sent: true, durable: false, outcome: 'unknown' }, undefined]);
  assert.equal((await late.next(message => message.type === 'state' && message.state.persistenceError)).state.persistenceError, 'EIO');

  // A fork reservation that cannot be journalled is not made.
  const forkDirectory = ownerDirectory(t);
  const forking = await brokerFixture(t, { directory: forkDirectory, syncFile: failingSync(forkDirectory, name => name === 'broker-fork.ndjson') });
  const source = await peer(t, forking);
  source.call('fork-1', 'beginFork', { operationId: 'fork-1', childId: 'child' });
  assert.equal((await source.next(message => message.opId === 'fork-1' && message.error)).error.code, 'remote_outcome_unknown', 'the reservation is not made, and its outcome is not claimed');
  assert.ok(!forking.owner.forking, 'the source execution is not locked');
  assert.equal((await source.next(message => message.type === 'state' && message.state.persistenceError)).state.persistenceError, 'EIO');

  // An owner whose state cannot be persisted fails as soon as it tries.
  const stateDirectory = ownerDirectory(t);
  // Its first state cannot be saved, so the owner never reports a healthy start.
  const held = {};
  const unsavedIdentity = identityOf();
  const unsaved = createDurableBroker({ directory: stateDirectory, identity: unsavedIdentity, syncFile: failingSync(stateDirectory, name => name.startsWith('broker-state-')), createSession: hooks => (held.owner = new Owner(hooks)) });
  unsaved.owner = held.owner;
  unsaved.socketPath = join(stateDirectory, 'owner.sock');
  await unsaved.listen(unsaved.socketPath);
  await assert.rejects(unsaved.start(), /disk full/);
  t.after(() => unsaved.dispose());
  const reader = await peer(t, { socketPath: unsaved.socketPath, identity: unsavedIdentity });
  assert.equal(reader.attached.type, 'attached', JSON.stringify(reader.attached));
  assert.equal(reader.attached.state.persistenceError, 'EIO');
  assert.equal(reader.attached.state.status, 'error');
  for (let i = 0; i < 20 && unsaved.owner.status !== 'closed'; i++) await tick();
  assert.equal(unsaved.owner.status, 'closed');

  // A control result that cannot be represented after the journal already failed is reported as unknown.
  unsaved.owner.stop = async () => ({ value: 1n });
  reader.call('stop-1', 'stop');
  const unrepresentable = await reader.next(message => message.opId === 'stop-1' && message.type === 'result');
  assert.deepEqual([unrepresentable.ok, unrepresentable.durable, unrepresentable.error.code], [false, false, 'remote_outcome_unknown']);

  // A close that carries recovery evidence is checked against the journal it asks to trust.
  const recovered = await brokerFixture(t);
  const verifier = await peer(t, recovered);
  const owner = recovered.owner;
  owner.emit('error', { turnId: 'turn-9', requestId: 'req-9', code: -32603, fatal: false });
  const stop = owner.emit('stop', { turnId: 'turn-9', requestId: 'req-9', stopReason: 'error', busy: false, pendingTurns: 0, submitted: true });
  owner.status = 'error';
  const evidence = { seq: stop.seq, turnId: 'turn-9', requestId: 'req-9', code: -32603, closeOpId: 'close-fresh' };
  verifier.call('close-stale', 'close', {}, { recover: evidence });
  assert.equal((await verifier.next(message => message.opId === 'close-stale')).error.code, 'remote_recovery_not_terminal', 'a close queued for another receipt id is refused');
  verifier.call('close-fresh', 'close', {}, { recover: { ...evidence, seq: stop.seq - 1 } });
  assert.equal((await verifier.next(message => message.opId === 'close-fresh' && message.type === 'error')).error.code, 'remote_recovery_not_terminal');
  verifier.call('close-fresh', 'close', {}, { recover: evidence });
  assert.deepEqual((await verifier.next(message => message.opId === 'close-fresh' && message.type === 'result')).value, { closed: true });
  verifier.call('close-late', 'close');
  assert.equal((await verifier.next(message => message.opId === 'close-late' && message.type === 'error')).error.code, 'broker_closed', 'a durably closed owner only answers queries');

  // Results that would not fit a frame are never claimed.
  const framed = await brokerFixture(t, { maxFrameBytes: 1024 });
  const narrow = await peer(t, framed);
  for (let i = 0; i < 6; i++) narrow.call('title-' + i, 'setTitle', { title: 'T'.repeat(150) });
  for (let i = 0; i < 6; i++) await narrow.next(message => message.opId === 'title-' + i && message.type === 'result');
  narrow.send({ type: 'query', opIds: Array.from({ length: 6 }, (_, i) => 'title-' + i) });
  assert.equal((await narrow.next(message => message.type === 'error')).error.code, 'remote_frame_too_large');
  assert.equal(await narrow.ended, true, 'a reply that cannot be sent ends the connection');
  const third = await peer(t, framed);
  third.call('prompt-1', 'prompt', { text: 'hello' });
  await third.next(message => message.opId === 'prompt-1' && message.type === 'accepted');
  framed.owner.settle({ big: 'x'.repeat(900) });
  const lost = await third.next(message => message.opId === 'prompt-1' && message.type === 'result');
  assert.deepEqual([lost.ok, lost.error.code], [false, 'remote_outcome_unknown'], 'a result over the budget is not retained, and the outcome is unknown');
  // A safety receipt has its own, much smaller bound; the owner does not claim success for one that is too large.
  const framedControl = await brokerFixture(t, { maxFrameBytes: 64 * 1024 });
  framedControl.owner.stop = async () => ({ blob: 'x'.repeat(5000) });
  const second = await peer(t, framedControl);
  second.call('stop-1', 'stop');
  assert.equal((await second.next(message => message.opId === 'stop-1' && message.type === 'accepted')).durable, true);
  const oversized = await second.next(message => message.opId === 'stop-1' && message.type === 'result');
  assert.deepEqual([oversized.ok, oversized.durable, oversized.error, 'value' in oversized], [false, false, { code: 'remote_outcome_unknown', message: 'Safety control result was too large; outcome unknown' }, false]);
  second.call('status-1', 'status');
  assert.deepEqual((await second.next(message => message.opId === 'status-1')).value.persistenceFailure, { code: 'result_limit', message: 'Operation ran but its result exceeds the retained result budget; outcome unknown' });
  second.call('prompt-late', 'prompt', { text: 'hello' });
  assert.equal((await second.next(message => message.opId === 'prompt-late' && message.error)).error.code, 'persistence_failed');
});

test('a reader that falls behind is replayed under backpressure and catches up in order, up to a buffering limit', async t => {
  const f = await brokerFixture(t, { syncFile: () => {} });
  const control = await peer(t, f);
  // A reader that does not read yet: its socket is paused, so the owner's writes pile up.
  const quiet = (owner = f, attach = {}) => {
    const socket = net.createConnection(owner.socketPath);
    // A small receive buffer makes the owner's writes back up after a few kilobytes.
    socket.setRecvBufferSize?.(4096);
    const lines = [];
    let text = '';
    socket.setEncoding('utf8');
    socket.on('error', () => {});
    const ended = new Promise(resolve => socket.on('close', () => resolve(true)));
    socket.on('data', data => { text += data; for (let end; (end = text.indexOf('\n')) >= 0;) { lines.push(JSON.parse(text.slice(0, end))); text = text.slice(end + 1); } });
    return { socket, lines, ended, async connect() { await once(socket, 'connect'); socket.pause(); socket.write(JSON.stringify({ v: 1, type: 'attach', id: owner.identity.id, epoch: owner.identity.epoch, token: owner.identity.token, consumerId: randomUUID(), afterSeq: 0, mode: 'observe', ...attach }) + '\n'); for (let i = 0; i < 4; i++) await tick(); } };
  };
  const bulk = [];
  for (let i = 0; i < 2000; i++) bulk.push(f.owner.emit('text', { text: 'x'.repeat(1000) }).seq);
  const slow = quiet();
  await slow.connect();
  assert.equal(slow.lines.length, 0, 'nothing is delivered while the reader waits');
  // Events that happen meanwhile are queued behind the replay instead of overtaking it.
  const later = [];
  for (let i = 0; i < 5; i++) later.push(f.owner.emit('text', { text: 'later' }).seq);
  await control.next(message => message.type === 'event' && message.event?.seq === later.at(-1));
  slow.socket.resume();
  for (const deadline = Date.now() + 10000; slow.lines.at(-1)?.type !== 'attached' && Date.now() < deadline;) await tick();
  assert.deepEqual(slow.lines.slice(0, 2).map(message => message.event.seq), [1, 2]);
  const tail = slow.lines.slice(slow.lines.findIndex(message => message.event?.seq === bulk.at(-1)) + 1);
  assert.deepEqual(tail.map(message => message.event?.seq ?? message.type), [...later, 'state', 'attached'], 'the replay is followed by what was queued meanwhile, then the attach itself');
  assert.deepEqual(slow.lines.map(message => message.event?.seq).filter(seq => seq !== undefined), [1, ...bulk, ...later], 'every event arrives exactly once, in sequence');
  assert.equal(slow.lines.at(-1).retainedFromSeq, 1);
  assert.equal(control.socket.destroyed, false, 'a reader that keeps up is unaffected');
  // A reader whose backlog outgrows the buffering limit is disconnected instead of fed without bound.
  const small = await brokerFixture(t, { syncFile: () => {}, maxFrameBytes: 1024 });
  for (let i = 0; i < 2000; i++) small.owner.emit('text', { text: 'y'.repeat(400) });
  const backlog = quiet(small);
  await backlog.connect();
  assert.equal(backlog.lines.length, 0);
  for (let i = 0; i < 2600; i++) small.owner.emit('text', { text: 'z'.repeat(400) });
  // A paused socket only learns that it was closed once it reads again.
  backlog.socket.resume();
  assert.equal(await backlog.ended, true, 'the owner gives up on a reader that is too far behind');
  assert.deepEqual(backlog.lines.map(message => message.type), Array.from({ length: backlog.lines.length }, () => 'event'), 'only the start of the replay reached it, never an attach');
  assert.ok(backlog.lines.length < 2000);
});

test('the durable launch spec carries the helper, the bootstrap input and the worker digest in one remote command', () => {
  const identity = { id: 'owner-0123456789abcdef', token: 'ab'.repeat(32), binding: { remotePath: '/remote/work', agent: 'claude' } };
  const spec = buildDurableLaunchSpec({ profile: { id: 'p', host: 'example.invalid', user: 'alice', authMethod: 'kerberos' }, agent: 'claude', remotePath: '/remote/work', identity, create: true, sessionOptions: { permission: 'plan' }, readyWaitMs: 1500, eventBlockBytes: 4096, eventMaxSealBytes: 8192 });
  assert.equal(spec.bootstrap.v, 1);
  assert.equal(spec.bootstrap.type, 'bootstrap');
  assert.equal(spec.bootstrap.create, true);
  assert.equal(spec.bootstrap.identity, identity);
  assert.equal(spec.bootstrap.sessionOptions.permission, 'plan');
  assert.equal(spec.bootstrap.readyWaitMs, 1500);
  assert.equal(spec.bootstrap.eventBlockBytes, 4096);
  assert.equal(spec.bootstrap.eventMaxSealBytes, 8192);
  assert.equal(spec.bootstrap.runtimeDir, spec.payload.runtimeDir);
  assert.equal(spec.bootstrap.bootstrapSpec, spec.payload);
  assert.equal(spec.bootstrap.adapterBootstrapSource, spec.bootstrapSource);
  assert.equal(spec.bootstrap.workerHash, sha256(spec.bootstrap.workerSource));
  assert.equal(spec.bootstrap.workerSource, readFileSync(new URL('../lib/durable-worker-bundle.js', import.meta.url), 'utf8'));
  assert.ok(spec.remoteCommand.startsWith("exec /bin/bash -ic 'exec 1>&3 3>&-; command -v node >/dev/null 2>&1 || { printf "), spec.remoteCommand.slice(0, 90));
  assert.ok(spec.remoteCommand.includes('remote_node_missing'), 'a host without Node.js answers with a fatal frame instead of a shell error');
  assert.ok(spec.remoteCommand.includes('inflateRawSync'), 'the helper itself is serialized into the command');
  assert.equal(spec.args.at(-1), spec.remoteCommand);
  assert.equal(spec.args.length, buildDurableLaunchSpec({ profile: { id: 'p', host: 'h', user: 'u' }, agent: 'claude', remotePath: '/w' }).args.length);
  const custom = buildDurableLaunchSpec({ profile: { id: 'p', host: 'h', user: 'u' }, agent: 'claude', remotePath: '/w', identity, recover: { seq: 3, turnId: 't', requestId: 'r', code: -32603, closeOpId: 'c' }, recreate: true, workerSource: '// custom worker\n' });
  assert.equal(custom.bootstrap.create, false);
  assert.deepEqual(custom.bootstrap.recover, { seq: 3, turnId: 't', requestId: 'r', code: -32603, closeOpId: 'c' });
  assert.equal(custom.bootstrap.recreate, true);
  assert.equal(custom.bootstrap.workerSource, '// custom worker\n');
  assert.equal(custom.bootstrap.workerHash, sha256('// custom worker\n'));
  assert.equal('readyWaitMs' in custom.bootstrap, false);
  assert.equal('eventBlockBytes' in custom.bootstrap, false);
  const attach = buildDurableLaunchSpec({ profile: { id: 'p', host: 'h', user: 'u' }, agent: 'codex', remotePath: '/w', identity });
  assert.equal('workerSource' in attach.bootstrap, false, 'an attach ships no worker');
  assert.equal('recover' in attach.bootstrap, false);
  assert.throws(() => buildDurableLaunchSpec({ profile: { id: 'p', host: 'h', user: 'u' }, agent: 'nope', remotePath: '/w' }), code('unsupported_agent'));
});

/* ------------------------------------------------------------------ *
 * lib/durable-launch.js: durableRemoteHelper, run in a vm context
 * ------------------------------------------------------------------ */

const LAUNCH_URL = pathToFileURL(resolve('lib/durable-launch.js'));
const LAUNCH_SOURCE = readFileSync(LAUNCH_URL, 'utf8');
const HELPER_START = LAUNCH_SOURCE.indexOf('export function durableRemoteHelper() {');
// The script is the module's own text up to the end of the helper, with `export` blanked out and a call appended:
// every offset is the module's, so coverage of the helper is attributed to its real lines.
const HELPER_PROGRAM = LAUNCH_SOURCE.slice(0, LAUNCH_SOURCE.indexOf('\n}\n', HELPER_START) + 2)
  .split('\n').map(line => line.startsWith('import ') ? ' '.repeat(line.length) : line).join('\n').replace(/^export /gm, '       ');
const HELPER_SCRIPT = new vm.Script(HELPER_PROGRAM + '\ndurableRemoteHelper();\n', { filename: LAUNCH_URL.href });

const TOKEN = 'ab'.repeat(32);
const IDENTITY = { id: 'owner-0123456789abcdef', token: TOKEN, binding: { remotePath: '/remote/work', agent: 'claude', generation: 'g' }, epoch: 'epoch-1' };
const WORKER = '// stand-in worker artifact\n';
const PACKAGES = { '@agentclientprotocol/sdk': '1.2.3', 'claude-agent-acp': '0.120.1' };
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' : JSON.stringify(value);
const operationDigest = (method, args) => createHmac('sha256', createHmac('sha256', TOKEN).update('dsh-acp-broker/1 operation digest').digest()).update(canonical({ method, args })).digest('hex');

/** The remote login shell, as the helper sees it: real files in a private directory, stand-ins for everything that would reach out. */
function remoteShell(t, { node = '22.1.0', homedir } = {}) {
  const root = inTemp(t, 'dsh-remote-');
  chmodSync(root, 0o700);
  // Remove only the exact private socket directories allocated by this fake helper.
  const socketDirs = [];
  const remoteFs = { ...fs, mkdtempSync(path) { const dir = mkdtempSync(path); socketDirs.push(dir); return dir; } };
  t.after(() => { for (const dir of socketDirs) { assert.equal(dirname(dir), realpathSync('/tmp')); rmSync(dir, { recursive: true, force: true }); } });
  // `socket`: 'connect' answers every connection attempt (the attach), 'refuse' fails it (the owner is gone,
  // its journal is served instead), 'listening' connects only the liveness probe of an owner still starting.
  const observed = { lines: [], spawned: [], sockets: [], kills: [], exitCode: undefined, socket: 'connect', workerWritesReady: true, clockStep: 0 };
  // Every write waits for the stream to drain, so the helper's backpressure path is exercised.
  const stdout = new Writable({ highWaterMark: 1, write(chunk, _encoding, done) { observed.lines.push(String(chunk)); setImmediate(done); } });
  const stdin = new PassThrough();
  const signals = {};
  const shell = {
    versions: { node }, getuid: () => process.getuid(), pid: process.pid, execPath: process.execPath, env: { PATH: '/usr/bin' }, stdout, stdin,
    get exitCode() { return observed.exitCode; }, set exitCode(value) { observed.exitCode = value; },
    on(event, listener) { (signals[event] ||= []).push(listener); }, kill(pid, signal) { observed.kills.push([pid, signal]); return process.kill(pid, signal); },
  };
  // The helper reads the clock through the context's Date: real time, plus whatever a test fast-forwards.
  let clock = 0;
  const Clock = class extends Date { static now() { clock += observed.clockStep; return Date.now() + clock; } };
  const net = {
    createConnection(path) {
      const socket = new PassThrough();
      socket.path = path;
      observed.sockets.push(socket);
      setImmediate(() => {
        if (observed.socket !== 'refuse') { socket.connected = true; socket.emit('connect'); }
        else socket.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' }));
      });
      return socket;
    },
  };
  const childProcess = {
    spawn(command, args, options) {
      const child = new EventEmitter();
      child.stdin = new PassThrough();
      child.unref = () => {};
      let input = '';
      child.stdin.on('data', chunk => { input += chunk; });
      child.stdin.on('end', () => {
        const config = JSON.parse(input);
        observed.spawned.push({ command, args, options, config });
        // What the real worker does once it listens: it records that its Agent started.
        if (observed.workerWritesReady) setImmediate(() => writeFileSync(join(config.directory, 'ready.json'), JSON.stringify({ pid: process.pid }), { mode: 0o600, flag: 'wx' }));
      });
      return child;
    },
  };
  const modules = { 'node:fs': remoteFs, 'node:path': { join, dirname, basename, resolve, isAbsolute }, 'node:os': { homedir: () => homedir || root, hostname: () => 'remote-host' }, 'node:net': net, 'node:crypto': { createHash, createHmac, randomUUID, timingSafeEqual: (a, b) => a.length === b.length && a.equals(b) }, 'node:zlib': zlib, 'node:util': { isDeepStrictEqual }, 'node:perf_hooks': { performance }, 'node:child_process': childProcess };
  const context = vm.createContext({ require: name => { if (!(name in modules)) throw new Error('unexpected module ' + name); return modules[name]; }, process: shell, Buffer, setImmediate, setTimeout, clearTimeout, Date: Clock, console });
  HELPER_SCRIPT.runInContext(context);
  const runs = join(root, 'durable-runs');
  const directory = join(runs, IDENTITY.id);
  // A first start or attach has no epoch: the owner mints it. A recovery names the one its clients know.
  const { epoch, ...withoutEpoch } = IDENTITY;
  const bootstrapInput = (patch = {}) => ({ v: 1, type: 'bootstrap', identity: patch.identity || (patch.recover ? IDENTITY : withoutEpoch), create: true, runtimeDir: root, sessionOptions: { permission: 'plan' }, workerSource: WORKER, workerHash: sha256(WORKER), readyWaitMs: 80,
    bootstrapSpec: { packages: PACKAGES, adapterPackage: 'claude-agent-acp', server: false }, adapterBootstrapSource: '// adapter\n', ...patch });
  const feed = async (input, rest = '') => {
    stdin.write(JSON.stringify(input) + '\n' + rest);
    await tick();
  };
  const settle = async () => {
    for (const deadline = Date.now() + 3000; observed.exitCode === undefined && Date.now() < deadline;) await tick();
    assert.notEqual(observed.exitCode, undefined, 'the helper always ends with an exit code');
    return observed.exitCode;
  };
  // Resolves once the helper attached to the owner socket (the stand-in socket announces itself).
  const attached = async () => {
    for (const deadline = Date.now() + 5000; !observed.sockets.some(socket => socket.connected) && Date.now() < deadline;) await tick();
    const socket = observed.sockets.find(item => item.connected);
    assert.ok(socket, 'the helper connected to the owner socket');
    return socket;
  };
  const fatal = () => observed.lines.map(line => JSON.parse(line)).filter(message => message.type === 'fatal').at(-1);
  const messages = () => observed.lines.map(line => JSON.parse(line));
  const writePrivate = (file, value) => { mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); writeFileSync(file, Buffer.isBuffer(value) ? value : typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 }); return file; };
  const installPackages = () => { for (const [name, version] of Object.entries(PACKAGES)) writePrivate(join(root, 'node_modules', name, 'package.json'), { version }); };
  // What a started owner leaves behind: its launch record and the notice that its Agent is up.
  const owner = (patch = {}) => {
    const socketDirectory = inTemp(t, 'dsh-acp-');
    chmodSync(socketDirectory, 0o700);
    const socketPath = join(socketDirectory, 'broker.sock');
    writePrivate(join(directory, 'launch.json'), { protocol: 'dsh-acp-broker/1', id: IDENTITY.id, epoch: IDENTITY.epoch, binding: IDENTITY.binding, tokenHash: sha256(TOKEN), socketPath, workerHash: sha256(WORKER), createdAt: 1, ...patch });
    writePrivate(join(directory, 'ready.json'), { pid: process.pid });
    return socketPath;
  };
  return { root, runs, directory, observed, stdin, stdout, signals, bootstrapInput, feed, settle, attached, fatal, messages, writePrivate, installPackages, owner };
}

test('a first start validates the remote runtime, installs the worker, starts the owner and pipes the socket', async t => {
  const shell = remoteShell(t);
  shell.installPackages();
  await shell.feed(shell.bootstrapInput(), '{"v":1,"type":"call"}\n');
  const socket = await shell.attached();
  const [spawned] = shell.observed.spawned;
  assert.equal(spawned.command, process.execPath);
  assert.equal(spawned.args[0], join(shell.root, 'durable-workers', sha256(WORKER) + '.mjs'));
  assert.equal(spawned.options.cwd, shell.root);
  assert.equal(spawned.options.detached, true);
  assert.equal(spawned.options.env.DSH_ACP_DEBUG, '');
  assert.equal(spawned.config.directory, shell.directory);
  assert.match(spawned.config.identity.epoch, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 'a first start mints the epoch its clients will attach with');
  assert.deepEqual(spawned.config.sessionOptions, { permission: 'plan' });
  assert.deepEqual(spawned.config.bootstrapSpec.packages, PACKAGES);
  assert.equal(spawned.config.adapterBootstrapSource, '// adapter\n');
  assert.equal('eventBlockBytes' in spawned.config, false);
  assert.equal('resumeFallback' in spawned.config, false, 'an ordinary start carries no resume fallback');
  assert.equal(statSync(join(shell.root, 'durable-workers', sha256(WORKER) + '.mjs')).mode & 0o777, 0o600);
  assert.equal(statSync(shell.directory).mode & 0o777, 0o700);
  const launch = JSON.parse(readFileSync(join(shell.directory, 'launch.json'), 'utf8'));
  assert.equal(launch.protocol, 'dsh-acp-broker/1');
  assert.equal(launch.tokenHash, sha256(TOKEN));
  assert.deepEqual(Object.keys(launch).sort(), ['binding', 'createdAt', 'epoch', 'id', 'protocol', 'socketPath', 'tokenHash', 'workerHash']);
  assert.equal(launch.epoch, spawned.config.identity.epoch);
  assert.equal(launch.socketPath, spawned.config.socketPath);
  assert.equal(launch.socketPath, socket.path);
  assert.equal(shell.observed.sockets.length, 1);
  assert.equal(statSync(dirname(launch.socketPath)).mode & 0o777, 0o700);
  assert.equal(existsSync(join(shell.directory, 'worker.log')), true);
  // The socket took over: what followed the bootstrap frame and the rest of stdin are the caller's protocol
  // bytes, and whatever the owner answers reaches stdout unchanged.
  shell.stdin.write('{"v":1,"type":"detach"}\n');
  for (const deadline = Date.now() + 2000; shell.observed.lines.join('').length < 44; Date.now() < deadline) await tick();
  assert.equal(shell.observed.lines.join(''), '{"v":1,"type":"call"}\n{"v":1,"type":"detach"}\n');
  socket.emit('close');
  assert.equal(await shell.settle(), 0);
});

test('a bad bootstrap input is refused before anything is created', async t => {
  // The helper ends with its input, so every refusal is observed on a fresh shell.
  const expectFatal = async (patch, expected, pattern) => {
    const attempt = remoteShell(t);
    attempt.installPackages();
    await attempt.feed(attempt.bootstrapInput(typeof patch === 'function' ? patch(attempt) : patch));
    assert.equal(await attempt.settle(), 2);
    const fatal = attempt.fatal();
    assert.equal(fatal.error.code, expected, JSON.stringify(patch));
    if (pattern) assert.match(fatal.error.message, pattern);
    assert.ok(fatal.error.message.length <= 2000);
    return attempt;
  };
  await expectFatal({ type: 'attach' }, 'remote_bad_bootstrap');
  await expectFatal({ v: 2 }, 'remote_bad_bootstrap');
  await expectFatal({ identity: { ...IDENTITY, id: 'short' } }, 'remote_bad_bootstrap');
  await expectFatal({ identity: { ...IDENTITY, token: 'not-hex' } }, 'remote_bad_bootstrap');
  await expectFatal({ identity: { ...IDENTITY, binding: 'relative' } }, 'remote_bad_bootstrap');
  await expectFatal({ runtimeDir: 'relative/path' }, 'remote_bad_bootstrap');
  await expectFatal({ runtimeDir: '/tmp\r\n' }, 'remote_bad_bootstrap');
  const unprepared = await expectFatal(attempt => ({ runtimeDir: join(attempt.root, 'missing') }), 'remote_prepare_required');
  assert.equal(existsSync(join(unprepared.root, 'durable-runs')), false);
  const notDirectory = await expectFatal(attempt => ({ runtimeDir: writePrivateFile(join(attempt.root, 'plain'), 'x') }), 'remote_unsafe_runtime', /reason=not_directory/);
  assert.deepEqual(notDirectory.fatal().error.details.runtimeSafety, { path: join(notDirectory.root, 'plain'), uid: process.getuid(), gid: statSync(join(notDirectory.root, 'plain')).gid, mode: '0600', reason: 'not_directory', currentUid: process.getuid(), runtimeRoot: join(notDirectory.root, 'plain'), trustable: false });
  // The execution registry must be private to this user, and an attach never creates it.
  const shared = remoteShell(t);
  mkdirSync(shared.runs, { mode: 0o755 });
  await shared.feed(shared.bootstrapInput({ create: false }));
  assert.equal(await shared.settle(), 2);
  assert.equal(shared.fatal().error.code, 'remote_private_directory');
  const absent = remoteShell(t);
  await absent.feed(absent.bootstrapInput({ create: false }));
  assert.equal(await absent.settle(), 2);
  assert.equal(absent.fatal().error.code, 'remote_broker_lost');
  assert.match(absent.fatal().error.message, /registry is missing/);
  assert.equal(existsSync(absent.runs), false);
  // Node.js older than the worker needs is refused as well.
  const old = remoteShell(t, { node: '20.0.0' });
  await old.feed(old.bootstrapInput());
  assert.equal(await old.settle(), 2);
  assert.equal(old.fatal().error.code, 'remote_node_unsupported');
  // A helper input that is not JSON at all, or too large, ends the same way.
  const raw = remoteShell(t);
  raw.stdin.write('{not json\n');
  assert.equal(await raw.settle(), 2);
  assert.equal(raw.fatal().error.code, 'remote_bad_bootstrap');
  const huge = remoteShell(t);
  huge.stdin.write(Buffer.alloc(4 * 1024 * 1024 + 2, 0x20));
  assert.equal(await huge.settle(), 2);
  assert.equal(huge.fatal().error.code, 'remote_frame_too_large');
  // Signals and broken pipes end the helper without a frame.
  const signalled = remoteShell(t);
  for (const listener of signalled.signals.SIGTERM) listener();
  assert.equal(signalled.signals.SIGTERM.length, 1);
  assert.equal(await signalled.settle(), 0);
  const broken = remoteShell(t);
  broken.stdin.emit('error', new Error('stdin closed'));
  assert.equal(await broken.settle(), 0);
  const closed = remoteShell(t);
  closed.stdout.emit('error', new Error('stdout closed'));
  assert.equal(await closed.settle(), 0);
});
function writePrivateFile(file, text) { writeFileSync(file, text, { mode: 0o600 }); return file; }

test('a runtime path under the home directory is expanded, and an unpinned runtime is refused', async t => {
  const home = inTemp(t, 'dsh-home-');
  const shell = remoteShell(t, { homedir: home });
  const nested = join(home, 'share', 'acp');
  mkdirSync(nested, { recursive: true, mode: 0o700 });
  shell.feed({ ...shell.bootstrapInput({ runtimeDir: '~/share/acp', create: false }), runtimeDir: '~/share/acp' });
  assert.equal(await shell.settle(), 2);
  assert.equal(shell.fatal().error.code, 'remote_broker_lost');
  assert.equal(existsSync(join(nested, 'durable-runs')), false);
  const whole = remoteShell(t, { homedir: home });
  mkdirSync(join(home, 'durable-runs'), { mode: 0o700 });
  await whole.feed(whole.bootstrapInput({ runtimeDir: '~', create: false, identity: { ...IDENTITY, id: 'owner-ffffffffffffffff' } }));
  assert.equal(await whole.settle(), 2);
  assert.equal(whole.fatal().error.code, 'remote_broker_lost', 'the run directory of an unknown owner is missing');
  // The worker and the pinned packages are verified before the start-once identity is used.
  const shell2 = remoteShell(t);
  await shell2.feed(shell2.bootstrapInput({ workerHash: '0'.repeat(64) }));
  assert.equal(await shell2.settle(), 2);
  assert.equal(shell2.fatal().error.code, 'remote_worker_invalid');
  assert.equal(existsSync(shell2.runs), true);
  assert.equal(existsSync(shell2.directory), false);
  const unpinned = remoteShell(t);
  await unpinned.feed(unpinned.bootstrapInput());
  assert.equal(await unpinned.settle(), 2);
  assert.equal(unpinned.fatal().error.code, 'remote_prepare_required');
  assert.equal(existsSync(unpinned.directory), false, 'a failed preflight does not consume the identity');
  const server = remoteShell(t);
  await server.feed(server.bootstrapInput({ bootstrapSpec: { packages: {}, adapterPackage: '', server: true } }));
  (await server.attached()).emit('close');
  assert.equal(await server.settle(), 0, 'a server-managed runtime has no packages to verify');
  // The worker artifact is published once; a different file under its digest is refused.
  const tampered = remoteShell(t);
  tampered.installPackages();
  tampered.writePrivate(join(tampered.root, 'durable-workers', sha256(WORKER) + '.mjs'), '// not the worker\n');
  await tampered.feed(tampered.bootstrapInput());
  assert.equal(await tampered.settle(), 2);
  assert.equal(tampered.fatal().error.code, 'remote_worker_invalid');
  assert.equal(tampered.observed.spawned.length, 0);
});

test('a recreate archives the directory of an owner that is gone, and refuses one that still runs', async t => {
  const shell = remoteShell(t);
  shell.installPackages();
  mkdirSync(shell.directory, { recursive: true, mode: 0o700 });
  const recreate = patch => shell.bootstrapInput({ create: false, recreate: true, ...patch });
  await shell.feed(recreate({ create: true }));
  assert.equal(await shell.settle(), 2);
  assert.equal(shell.fatal().error.code, 'remote_recreate_invalid');
  const invalid = remoteShell(t, { node: '22.1.0' });
  mkdirSync(invalid.directory, { recursive: true, mode: 0o700 });
  await invalid.feed(invalid.bootstrapInput({ create: false, recreate: true, recover: { seq: 1 } }));
  assert.equal(await invalid.settle(), 2);
  assert.equal(invalid.fatal().error.code, 'remote_recreate_invalid');
  // Another recreate holding the lock.
  const locked = remoteShell(t);
  locked.installPackages();
  mkdirSync(locked.directory, { recursive: true, mode: 0o700 });
  mkdirSync(locked.directory + '.recreate-lock', { mode: 0o700 });
  await locked.feed(locked.bootstrapInput({ create: false, recreate: true }));
  assert.equal(await locked.settle(), 2);
  assert.equal(locked.fatal().error.code, 'remote_recreate_in_progress');
  // Without an owner record the id never had an owner.
  const unowned = remoteShell(t);
  unowned.installPackages();
  mkdirSync(unowned.directory, { recursive: true, mode: 0o700 });
  await unowned.feed(unowned.bootstrapInput({ create: false, recreate: true }));
  assert.equal(await unowned.settle(), 2);
  assert.equal(unowned.fatal().error.code, 'ENOENT');
  assert.equal(existsSync(unowned.directory + '.recreate-lock'), false, 'the lock is released on failure');
  // An owner record of another id.
  const other = remoteShell(t);
  other.installPackages();
  mkdirSync(other.directory, { recursive: true, mode: 0o700 });
  other.owner();
  other.writePrivate(join(other.directory, 'broker-owner.json'), { v: 1, id: 'owner-ffffffffffffffff', epoch: IDENTITY.epoch, binding: IDENTITY.binding, pid: process.pid });
  await other.feed(other.bootstrapInput({ create: false, recreate: true }));
  assert.equal(await other.settle(), 2);
  assert.equal(other.fatal().error.code, 'remote_binding_mismatch');
  // An owner that is still running keeps its directory.
  const alive = remoteShell(t);
  alive.installPackages();
  mkdirSync(alive.directory, { recursive: true, mode: 0o700 });
  alive.owner();
  alive.writePrivate(join(alive.directory, 'broker-owner.json'), { v: 1, id: IDENTITY.id, epoch: IDENTITY.epoch, binding: IDENTITY.binding, pid: process.pid });
  // A leaving owner is waited for only as long as the spec says (lib/durable-launch.js exited): this one is not leaving.
  await alive.feed(alive.bootstrapInput({ create: false, recreate: true, exitWaitMs: 0 }));
  assert.equal(await alive.settle(), 2);
  assert.equal(alive.fatal().error.code, 'remote_owner_alive');
  assert.deepEqual(alive.observed.kills, [[process.pid, 0]]);
  assert.equal(existsSync(join(alive.directory, 'broker-owner.json')), true);
  assert.equal(existsSync(alive.directory + '.recreate-lock'), false);
  // An owner whose process is gone is archived and a new one started in its place.
  const dead = remoteShell(t);
  dead.installPackages();
  mkdirSync(dead.directory, { recursive: true, mode: 0o700 });
  dead.owner();
  dead.writePrivate(join(dead.directory, 'broker-owner.json'), { v: 1, id: IDENTITY.id, epoch: IDENTITY.epoch, binding: IDENTITY.binding, pid: 0x7fffffff, createdAt: 1 });
  await dead.feed(dead.bootstrapInput({ create: false, recreate: true, resumeFallback: true }), '');
  (await dead.attached()).emit('close');
  assert.equal(await dead.settle(), 0);
  assert.equal(dead.observed.spawned.length, 1);
  const [archived] = fs.readdirSync(dead.runs).filter(name => name.startsWith(IDENTITY.id + '.recreated-'));
  assert.ok(archived);
  assert.equal(existsSync(join(dead.runs, archived, 'broker-owner.json')), true, 'the evidence of the old owner is kept');
  assert.equal(existsSync(join(dead.directory, 'broker-owner.json')), false);
  assert.equal(existsSync(join(dead.directory, 'launch.json')), true);
  assert.equal(dead.observed.spawned[0].config.resumeFallback, true, 'the helper forwards the resume fallback to the worker');
  // The worker artifact of the first start is reused by the second.
  const again = remoteShell(t);
  again.installPackages();
  mkdirSync(join(again.root, 'durable-workers'), { mode: 0o700 });
  again.writePrivate(join(again.root, 'durable-workers', sha256(WORKER) + '.mjs'), WORKER);
  await again.feed(again.bootstrapInput({ eventBlockBytes: 1024, eventMaxSealBytes: 2048 }));
  (await again.attached()).emit('close');
  assert.equal(await again.settle(), 0);
  assert.equal(again.observed.spawned[0].config.eventBlockBytes, 1024);
  assert.equal(again.observed.spawned[0].config.eventMaxSealBytes, 2048);
  assert.deepEqual(fs.readdirSync(join(again.root, 'durable-workers')).sort(), [sha256(WORKER) + '.mjs'], 'no temporary file is left behind');
});

test('terminal recovery verifies the receipt of the closed owner, keeps a backup and reuses its identity', async t => {
  const recover = { seq: 4, turnId: 'turn-9', requestId: 'req-9', code: -32603, closeOpId: 'close-1' };
  const state = { status: 'closed', busy: false, pendingTurns: 0, activeTurn: null, cancelling: false, steeringUncertain: false, pendingPermissions: [], pendingElicitations: [] };
  const terminal = (patch = {}) => ({ v: 1, id: IDENTITY.id, epoch: IDENTITY.epoch, binding: IDENTITY.binding, state, headSeq: 4, generation: 'g', requests: [], ...patch });
  const events = [
    { eventVersion: 1, generation: 'g', seq: 1, type: 'session' }, { eventVersion: 1, generation: 'g', seq: 2, type: 'turn_start', turnId: 'turn-9', requestId: 'req-9' },
    { eventVersion: 1, generation: 'g', seq: 3, type: 'error', turnId: 'turn-9', requestId: 'req-9', code: -32603, fatal: false },
    { eventVersion: 1, generation: 'g', seq: 4, type: 'stop', turnId: 'turn-9', requestId: 'req-9', stopReason: 'error', busy: false, pendingTurns: 0, submitted: true },
  ];
  const close = { opId: 'close-1', method: 'close', digest: 'd', status: 'completed', durable: true, result: { ok: true, durable: true } };
  const prepare = (shell, { events: journal = events, operations = [close], terminal: snapshot = terminal(), metadata } = {}) => {
    shell.installPackages();
    mkdirSync(shell.directory, { recursive: true, mode: 0o700 });
    shell.writePrivate(join(shell.directory, 'broker-owner.json'), { v: 1, id: IDENTITY.id, epoch: IDENTITY.epoch, binding: IDENTITY.binding, pid: 0x7fffffff });
    shell.writePrivate(join(shell.directory, 'terminal.json'), snapshot);
    shell.writePrivate(join(shell.directory, 'broker-events.ndjson'), journal.map(event => JSON.stringify(event) + '\n').join(''));
    shell.writePrivate(join(shell.directory, 'broker-operations.ndjson'), operations.map(operation => JSON.stringify(operation) + '\n').join(''));
    shell.writePrivate(join(shell.directory, 'launch.json'), metadata || { protocol: 'dsh-acp-broker/1', id: IDENTITY.id, epoch: IDENTITY.epoch, binding: IDENTITY.binding, tokenHash: sha256(TOKEN), socketPath: '/tmp/x/broker.sock', workerHash: sha256(WORKER) });
  };
  const input = (shell, patch = {}) => shell.bootstrapInput({ create: false, recover, ...patch });
  const refused = async (shell, expected, pattern) => {
    assert.equal(await shell.settle(), 2, expected);
    assert.equal(shell.fatal().error.code, expected);
    if (pattern) assert.match(shell.fatal().error.message, pattern);
  };
  for (const [patch, expected] of [[{ recover: { ...recover, seq: 0 } }, 'remote_recovery_invalid'], [{ recover: { ...recover, turnId: '' } }, 'remote_recovery_invalid'], [{ recover: { ...recover, requestId: '' } }, 'remote_recovery_invalid'],
    [{ recover: { ...recover, code: -32600 } }, 'remote_recovery_invalid'], [{ recover: { ...recover, code: 1.5 } }, 'remote_recovery_invalid'], [{ recover: { ...recover, code: 'other' } }, 'remote_recovery_invalid'], [{ recover: { ...recover, closeOpId: '' } }, 'remote_recovery_invalid'],
    [{ create: true }, 'remote_recovery_invalid'], [{ identity: { ...IDENTITY, epoch: undefined } }, 'remote_recovery_invalid'], [{ identity: { ...IDENTITY, epoch: '' } }, 'remote_recovery_invalid']]) {
    const shell = remoteShell(t);
    mkdirSync(shell.runs, { mode: 0o700 });
    await shell.feed(input(shell, patch));
    await refused(shell, expected);
  }
  const running = remoteShell(t);
  prepare(running);
  mkdirSync(running.directory + '.recovery-lock', { mode: 0o700 });
  await running.feed(input(running));
  await refused(running, 'remote_recovery_in_progress');
  const good = remoteShell(t);
  prepare(good);
  await good.feed(input(good));
  (await good.attached()).emit('close');
  assert.equal(await good.settle(), 0, good.fatal()?.error.message);
  assert.equal(good.observed.spawned.length, 1);
  assert.equal(good.observed.spawned[0].config.identity.epoch, IDENTITY.epoch, 'a recovered owner keeps the epoch its clients know');
  const [backup] = fs.readdirSync(good.runs).filter(name => name.startsWith(IDENTITY.id + '.recovery-'));
  assert.ok(backup, 'the replaced directory is kept as a recovery backup');
  assert.equal(existsSync(join(good.runs, backup, 'terminal.json')), true);
  assert.equal(existsSync(join(good.directory, 'terminal.json')), false);
  assert.equal(existsSync(good.directory + '.recovery-lock'), false, 'the recovery lock is released once the owner listens');
  const agentError = remoteShell(t);
  prepare(agentError, { events: events.map(event => event.type === 'error' ? { ...event, code: 'agent_error' } : event) });
  await agentError.feed(input(agentError, { recover: { ...recover, code: 'agent_error' } }));
  (await agentError.attached()).emit('close');
  assert.equal(await agentError.settle(), 0, agentError.fatal()?.error.message);
  assert.equal(agentError.observed.spawned.length, 1, 'an ACP v2 agent_error receipt is valid terminal recovery evidence');
  // The owner record is missing: the archived terminal owner is found and moved back.
  const archived = remoteShell(t);
  prepare(archived);
  rmSync(join(archived.directory, 'broker-owner.json'));
  const candidate = archived.directory + '.recovery-' + randomUUID();
  mkdirSync(candidate, { mode: 0o700 });
  for (const name of ['terminal.json', 'broker-events.ndjson', 'broker-operations.ndjson', 'launch.json']) fs.renameSync(join(archived.directory, name), join(candidate, name));
  await archived.feed(input(archived));
  (await archived.attached()).emit('close');
  assert.equal(await archived.settle(), 0, archived.fatal()?.error.message);
  const [interrupted] = fs.readdirSync(archived.runs).filter(name => name.startsWith(IDENTITY.id + '.interrupted-'));
  assert.ok(interrupted, 'the directory without an owner is set aside: ' + fs.readdirSync(archived.runs).join(', '));
  assert.deepEqual(fs.readdirSync(join(archived.runs, interrupted)), [], 'it held nothing but the owner record that was removed');
  const [restored] = fs.readdirSync(archived.runs).filter(name => name.startsWith(IDENTITY.id + '.recovery-') && existsSync(join(archived.runs, name, 'terminal.json')));
  assert.ok(restored, 'the archived terminal owner is kept again as the backup of the recovered directory');
  assert.equal(existsSync(candidate), false, 'the archive itself was moved, not copied');
  // Full launch authentication and preflight precede moving an archive back into service.
  for (const [archiveMetadata, inputPatch, expected] of [
    [{ tokenHash: sha256('not the token') }, {}, 'remote_broker_lost'],
    [{}, { workerHash: sha256('not the worker') }, 'remote_worker_invalid'],
  ]) {
    const invalid = remoteShell(t);
    prepare(invalid);
    const archived = invalid.directory + '.recovery-' + randomUUID();
    fs.renameSync(invalid.directory, archived);
    const launch = join(archived, 'launch.json');
    invalid.writePrivate(launch, { ...JSON.parse(readFileSync(launch, 'utf8')), ...archiveMetadata });
    await invalid.feed(input(invalid, inputPatch));
    await refused(invalid, expected);
    assert.equal(existsSync(invalid.directory), false, 'no candidate is made current');
    assert.equal(existsSync(join(archived, 'terminal.json')), true, 'the archive is left untouched');
  }
  const published = remoteShell(t);
  prepare(published);
  const priorArchive = published.directory + '.recovery-' + randomUUID();
  fs.renameSync(published.directory, priorArchive);
  // An owner may spawn after launch.json but before broker-owner.json. Without
  // liveness evidence that directory cannot be replaced by a terminal archive.
  published.owner();
  await published.feed(input(published));
  await refused(published, 'remote_recovery_not_terminal');
  assert.equal(existsSync(join(published.directory, 'launch.json')), true);
  assert.equal(existsSync(join(priorArchive, 'terminal.json')), true);
  const noProcess = remoteShell(t);
  prepare(noProcess);
  rmSync(join(noProcess.directory, 'broker-owner.json'));
  await noProcess.feed(input(noProcess));
  await refused(noProcess, 'remote_recovery_not_terminal', /no process record/);
  assert.equal(existsSync(join(noProcess.directory, 'terminal.json')), true);
  const lost = remoteShell(t);
  prepare(lost);
  rmSync(join(lost.directory, 'broker-owner.json'));
  rmSync(join(lost.directory, 'terminal.json'), { force: true });
  await lost.feed(input(lost));
  await refused(lost, 'remote_recovery_not_terminal');
  assert.equal(existsSync(join(lost.directory, 'broker-events.ndjson')), true, 'nothing is archived or replaced without a receipt');
  // An owner that is still there must have reached its terminal state.
  const waiting = remoteShell(t);
  prepare(waiting, { terminal: terminal({ headSeq: 3 }) });
  waiting.observed.clockStep = 11000;
  await waiting.feed(input(waiting));
  await refused(waiting, 'remote_recovery_not_terminal', /no durable terminal receipt/);
  // The stored identity must match the binding of this recovery.
  const mismatch = remoteShell(t);
  prepare(mismatch, { metadata: { protocol: 'dsh-acp-broker/1', id: IDENTITY.id, epoch: IDENTITY.epoch, binding: IDENTITY.binding, tokenHash: sha256('other'), socketPath: '/tmp/x/broker.sock' } });
  await mismatch.feed(input(mismatch));
  await refused(mismatch, 'remote_binding_mismatch');
  assert.equal(existsSync(mismatch.directory + '.recovery-lock'), false, 'a failed recovery releases its lock');
  const wrongClose = remoteShell(t);
  prepare(wrongClose, { operations: [{ ...close, opId: 'close-2' }] });
  await wrongClose.feed(input(wrongClose));
  await refused(wrongClose, 'remote_recovery_not_terminal', /different close operation/);
  const notFailed = remoteShell(t);
  prepare(notFailed, { events: events.map(event => event.type === 'stop' ? { ...event, stopReason: 'end_turn' } : event) });
  await notFailed.feed(input(notFailed));
  await refused(notFailed, 'remote_recovery_not_terminal', /not a terminal failed Turn/);
  const withoutError = remoteShell(t);
  prepare(withoutError, { events: [events[0], events[1], events[3]] });
  await withoutError.feed(input(withoutError));
  await refused(withoutError, 'remote_recovery_not_terminal', /matching Agent error response/);
  // The last two events may live in a sealed compressed block.
  const sealed = remoteShell(t);
  prepare(sealed);
  const segmentDirectory = sealed.directory + '.broker-events.ndjson' === '' ? '' : join(sealed.directory, 'broker-events.ndjson.segments');
  const block = zlib.gzipSync(events.map(event => JSON.stringify(event) + '\n').join(''));
  sealed.writePrivate(join(segmentDirectory, 'index.json'), { version: 1, legacyMode: false, sealedBase: true, sealedHot: true, baseBlocks: [], blocks: [{ file: 'b1.ndjson.gz', rawBytes: block.length ? Buffer.byteLength(events.map(event => JSON.stringify(event) + '\n').join('')) : 0, gzipBytes: block.length }] });
  sealed.writePrivate(join(segmentDirectory, 'b1.ndjson.gz'), block);
  rmSync(join(sealed.directory, 'broker-events.ndjson'));
  mkdirSync(sealed.directory, { recursive: true, mode: 0o700 });
  writeFileSync(join(sealed.directory, 'broker-events.ndjson'), '', { mode: 0o600 });
  await sealed.feed(input(sealed));
  (await sealed.attached()).emit('close');
  assert.equal(await sealed.settle(), 0, sealed.fatal()?.error.message);
  const truncated = remoteShell(t);
  prepare(truncated);
  const small = zlib.gzipSync(JSON.stringify(events[3]) + '\n');
  truncated.writePrivate(join(truncated.directory, 'broker-events.ndjson.segments', 'index.json'), { version: 1, legacyMode: false, sealedBase: true, sealedHot: false, baseBlocks: [], blocks: [{ file: 'b2.ndjson.gz', rawBytes: small.length + 40, gzipBytes: small.length }] });
  truncated.writePrivate(join(truncated.directory, 'broker-events.ndjson.segments', 'b2.ndjson.gz'), small);
  rmSync(join(truncated.directory, 'broker-events.ndjson'));
  await truncated.feed(input(truncated));
  await refused(truncated, 'remote_terminal_corrupt', /differs from its index/);
});

test('an attach finds the owner by its record, or says why it cannot', async t => {
  const shell = remoteShell(t);
  const socketPath = shell.owner();
  await shell.feed(shell.bootstrapInput({ create: false }));
  const socket = await shell.attached();
  socket.emit('close');
  assert.equal(await shell.settle(), 0);
  assert.equal(socket.path, socketPath);
  assert.equal(shell.observed.spawned.length, 0, 'an attach never starts a worker');
  assert.equal(readFileSync(join(shell.directory, 'launch.json'), 'utf8').includes('"epoch-1"'), true, 'the record is left as it was');
  // A missing run directory is never recreated by an attach.
  const missing = remoteShell(t);
  mkdirSync(missing.runs, { mode: 0o700 });
  await missing.feed(missing.bootstrapInput({ create: false }));
  assert.equal(await missing.settle(), 2);
  assert.equal(missing.fatal().error.code, 'remote_broker_lost');
  // A record that is not private is not trusted.
  const shared = remoteShell(t);
  mkdirSync(shared.directory, { recursive: true, mode: 0o700 });
  shared.owner();
  chmodSync(join(shared.directory, 'launch.json'), 0o644);
  await shared.feed(shared.bootstrapInput({ create: false }));
  assert.equal(await shared.settle(), 2);
  assert.equal(shared.fatal().error.code, 'remote_private_file');
  // A record of another binding, token or protocol.
  for (const [patch, field] of [[{ id: 'owner-ffffffffffffffff' }, 'id'], [{ protocol: 'dsh-acp-broker/2' }, 'protocol'], [{ tokenHash: sha256('other') }, 'tokenHash'], [{ binding: { remotePath: '/other', agent: 'claude' } }, 'binding']]) {
    const other = remoteShell(t);
    other.owner(patch);
    await other.feed(other.bootstrapInput({ create: false }));
    assert.equal(await other.settle(), 2, field);
    assert.equal(other.fatal().error.code, 'remote_binding_mismatch', field);
  }
  const staleEpoch = remoteShell(t);
  staleEpoch.owner();
  await staleEpoch.feed(staleEpoch.bootstrapInput({ create: false, identity: { ...IDENTITY, epoch: 'earlier-epoch' } }));
  assert.equal(await staleEpoch.settle(), 2);
  assert.equal(staleEpoch.fatal().error.code, 'remote_binding_mismatch');
  const sameEpoch = remoteShell(t);
  sameEpoch.owner();
  await sameEpoch.feed(sameEpoch.bootstrapInput({ create: false, identity: { ...IDENTITY, epoch: 'epoch-1' } }));
  (await sameEpoch.attached()).emit('close');
  assert.equal(await sameEpoch.settle(), 0, 'a client that knows the epoch attaches to it');
  // No record at all: the startup was interrupted and nothing is started in its place.
  const interrupted = remoteShell(t);
  mkdirSync(interrupted.directory, { recursive: true, mode: 0o700 });
  await interrupted.feed(interrupted.bootstrapInput({ create: false, readyWaitMs: 60 }));
  assert.equal(await interrupted.settle(), 2);
  assert.equal(interrupted.fatal().error.code, 'remote_broker_unavailable');
  assert.equal(interrupted.observed.spawned.length, 0);
  // A first start whose worker never records readiness.
  const starting = remoteShell(t);
  starting.installPackages();
  starting.observed.workerWritesReady = false;
  starting.observed.socket = 'listening';
  await starting.feed(starting.bootstrapInput({ readyWaitMs: 60 }));
  assert.equal(await starting.settle(), 2);
  assert.equal(starting.fatal().error.code, 'remote_owner_starting');
  assert.equal(starting.observed.sockets.length, 1, 'the owner socket is probed, not attached');
  assert.equal(starting.observed.sockets[0].connected, true);
  const stalled = remoteShell(t);
  stalled.installPackages();
  stalled.observed.workerWritesReady = false;
  stalled.observed.socket = 'refuse';
  await stalled.feed(stalled.bootstrapInput({ readyWaitMs: 60 }));
  assert.equal(await stalled.settle(), 2);
  assert.equal(stalled.fatal().error.code, 'remote_broker_unavailable');
  // An Agent that declares how long its start takes: the launcher is told that start, and waits for it — past the
  // usual 65 s — while the owner is still starting, then attaches to that owner.
  const declared = remoteShell(t);
  declared.installPackages();
  declared.observed.workerWritesReady = false;
  declared.observed.socket = 'listening';
  const later = setTimeout(() => declared.writePrivate(join(declared.directory, 'ready.json'), { ok: true, epoch: IDENTITY.epoch }), 300);
  t.after(() => clearTimeout(later));
  await declared.feed(declared.bootstrapInput({ readyWaitMs: 70000, agentStartTimeoutMs: 70000 }));
  (await declared.attached()).emit('close');
  assert.equal(await declared.settle(), 0, 'the owner was attached to once it was ready');
  assert.deepEqual(declared.fatal(), undefined);
  // The declared start is the most that is waited for. Past it the owner is reported as still starting, as after 65 s.
  const bounded = remoteShell(t);
  bounded.installPackages();
  bounded.observed.workerWritesReady = false;
  bounded.observed.socket = 'listening';
  const askedAt = Date.now();
  await bounded.feed(bounded.bootstrapInput({ readyWaitMs: 5000, agentStartTimeoutMs: 300 }));
  assert.equal(await bounded.settle(), 2);
  assert.equal(bounded.fatal().error.code, 'remote_owner_starting');
  assert.ok(Date.now() - askedAt < 2500, 'not the 5 s that was asked for');
  assert.equal(bounded.observed.sockets.length, 1, 'the owner socket is probed, not attached');
  // The private socket of the owner.
  const renamed = remoteShell(t);
  const dir = renamed.owner({ socketPath: join(dirname(renamed.owner().toString()), 'owner.sock') });
  renamed.feed(renamed.bootstrapInput({ create: false }));
  assert.equal(await renamed.settle(), 2);
  assert.equal(renamed.fatal().error.code, 'remote_private_socket');
  assert.equal(typeof dir, 'string');
  const unsafeSocket = remoteShell(t);
  unsafeSocket.owner();
  chmodSync(dirname(JSON.parse(readFileSync(join(unsafeSocket.directory, 'launch.json'), 'utf8')).socketPath), 0o755);
  await unsafeSocket.feed(unsafeSocket.bootstrapInput({ create: false }));
  assert.equal(await unsafeSocket.settle(), 2);
  assert.equal(unsafeSocket.fatal().error.code, 'remote_private_directory');
  // A record that cannot be read as JSON at all.
  const unreadable = remoteShell(t);
  unreadable.owner();
  writeFileSync(join(unreadable.directory, 'launch.json'), '{', { mode: 0o600 });
  await unreadable.feed(unreadable.bootstrapInput({ create: false }));
  assert.equal(await unreadable.settle(), 2);
  assert.match(unreadable.fatal().error.message, /JSON/);
});

test('a lost connection after the attach, and a socket that closes, end the helper', async t => {
  const shell = remoteShell(t);
  shell.owner();
  await shell.feed(shell.bootstrapInput({ create: false }), '');
  const socket = await shell.attached();
  socket.emit('close');
  assert.equal(await shell.settle(), 0);
  const dropped = remoteShell(t);
  dropped.owner();
  await dropped.feed(dropped.bootstrapInput({ create: false }), '');
  (await dropped.attached()).emit('error', new Error('EPIPE'));
  assert.equal(await dropped.settle(), 0, 'a connection that was established and then failed ends without a fatal frame');
  assert.deepEqual(dropped.observed.lines, []);
});

test('when the owner socket is unreachable, the helper serves the closed journal it left behind', async t => {
  const state = { status: 'closed', busy: false, pendingTurns: 0, activeTurn: null };
  const terminal = { v: 1, id: IDENTITY.id, epoch: IDENTITY.epoch, binding: IDENTITY.binding, state, headSeq: 3, generation: 'g', requests: [], forkReservation: null };
  const events = [
    { eventVersion: 1, generation: 'g', seq: 1, type: 'session' }, { eventVersion: 1, generation: 'g', seq: 2, type: 'text', text: 'last answer' }, { eventVersion: 1, generation: 'g', seq: 3, type: 'stop', stopReason: 'end_turn' },
  ];
  const journalOf = list => list.map(event => JSON.stringify(event) + '\n').join('');
  const digest = operationDigest('prompt', { text: 'hello' });
  const recorded = { v: 1, type: 'result', opId: 'op-done', digest, ok: true, durable: true, value: { stopReason: 'max_tokens' } };
  const operations = [
    { opId: 'op-done', method: 'prompt', digest, status: 'completed', result: { ...recorded, value: { stopReason: 'end_turn' } } },
    { opId: 'op-unknown', method: 'prompt', digest: operationDigest('prompt', { text: 'unanswered' }), status: 'unknown' },
    { opId: 'op-done', method: 'prompt', digest, status: 'completed', result: recorded },
  ];
  const attach = (patch = {}) => JSON.stringify({ v: 1, type: 'attach', id: IDENTITY.id, token: TOKEN, mode: 'observe', consumerId: 'reader-1', afterSeq: 1, ...patch }) + '\n';
  const frame = value => JSON.stringify({ v: 1, epoch: IDENTITY.epoch, ...value }) + '\n';
  const prepare = (shell, { journal = journalOf(events), ops = operations, snapshot = terminal } = {}) => {
    shell.observed.socket = 'refuse';
    mkdirSync(shell.directory, { recursive: true, mode: 0o700 });
    shell.writePrivate(join(shell.directory, 'launch.json'), { protocol: 'dsh-acp-broker/1', id: IDENTITY.id, epoch: IDENTITY.epoch, binding: IDENTITY.binding, tokenHash: sha256(TOKEN), socketPath: join(shell.root, 'missing', 'broker.sock'), workerHash: sha256(WORKER) });
    shell.writePrivate(join(shell.directory, 'ready.json'), { pid: 0x7fffffff });
    mkdirSync(join(shell.root, 'missing'), { mode: 0o700 });
    shell.writePrivate(join(shell.directory, 'terminal.json'), snapshot);
    shell.writePrivate(join(shell.directory, 'broker-operations.ndjson'), ops.map(operation => JSON.stringify(operation) + '\n').join(''));
    shell.writePrivate(join(shell.directory, 'broker-events.ndjson'), journal);
  };
  // The journal is served for as long as the caller keeps stdin open; closing it ends the service.
  const run = async (shell, rest) => { await shell.feed(shell.bootstrapInput({ create: false }), rest); shell.stdin.end(); return shell.settle(); };

  // A reader replays what it missed, then asks about recorded operations and the final status.
  const shell = remoteShell(t);
  prepare(shell);
  assert.equal(await run(shell, attach() + frame({ type: 'query', opIds: ['op-done', 'op-unknown', 'op-missing'] }) + frame({ type: 'call', opId: 'status-1', method: 'status', args: {} })), 0, shell.fatal()?.error.message);
  const messages = shell.messages();
  assert.deepEqual(messages[0], { v: 1, type: 'event', event: events[1] });
  assert.deepEqual(messages[1], { v: 1, type: 'event', event: events[2] });
  assert.deepEqual(messages[2], { v: 1, type: 'attached', id: IDENTITY.id, epoch: IDENTITY.epoch, binding: IDENTITY.binding, fence: 1, retainedFromSeq: 1, terminal: true, state, requests: [], headSeq: 3, generation: 'g', forkReservation: null },
    'the reply carries the closed snapshot');
  assert.deepEqual(messages[3], { v: 1, type: 'operations', operations: [
    { opId: 'op-done', method: 'prompt', digest, status: 'completed', result: recorded }, { opId: 'op-unknown', method: 'prompt', digest: operationDigest('prompt', { text: 'unanswered' }), status: 'unknown' }, { opId: 'op-missing', status: 'not_found' },
  ] }, 'the newest record of an operation wins');
  // The helper of a terminal owner says so with every answer (lib/durable-launch.js serveTerminal).
  assert.deepEqual(messages[4], { v: 1, type: 'result', opId: 'status-1', ok: true, value: { terminal: true, state, requests: [], headSeq: 3, generation: 'g', forkReservation: null } });
  assert.equal(messages.length, 5);
  // A cursor at the head has nothing left to replay; an owner that closed before any event has only its snapshot.
  const current = remoteShell(t);
  prepare(current, { journal: '' });
  assert.equal(await run(current, attach({ afterSeq: 3 })), 0, current.fatal()?.error.message);
  assert.deepEqual(current.messages(), [{ v: 1, type: 'attached', id: IDENTITY.id, epoch: IDENTITY.epoch, binding: IDENTITY.binding, fence: 1, retainedFromSeq: null, terminal: true, state, requests: [], headSeq: 3, generation: 'g', forkReservation: null }]);

  // Nothing is executed on a closed owner: recorded results are returned as they were, everything else is refused.
  const replay = remoteShell(t);
  prepare(replay);
  const call = (opId, args, fence = 4, extra = {}) => frame({ type: 'call', opId, method: 'prompt', args, fence, ...extra });
  assert.equal(await run(replay, attach({ mode: 'control', expectedFence: 4 }) +
    call('op-done', { text: 'hello' }) + call('op-done', { text: 'other' }) + call('unknown', { text: 'unanswered' }) + call('op-unknown', { text: 'unanswered' }) +
    call('close-1', {}, 4, { method: 'close' }) + call('fenced', { text: 'x' }, 3) + call('bad-args', []) + call('', {}) + call('x'.repeat(257), {}) + call('no-args', undefined) +
    frame({ type: 'ack', throughSeq: 2 }) + frame({ type: 'ack', throughSeq: 1 }) + frame({ type: 'ack', throughSeq: 9 }) + frame({ type: 'ack', throughSeq: 1.5 }) + frame({ type: 'ack' }) +
    frame({ type: 'query', opIds: ['x'.repeat(257)] }) + frame({ type: 'query', opIds: [1] }) + frame({ type: 'query', opIds: Array.from({ length: 257 }, (_, i) => 'op-' + i) }) +
    call('epoch', {}, 4, { method: 'status', epoch: 'other-epoch' }) + frame({ type: 'nonsense' }) + JSON.stringify({ v: 2, type: 'query', opIds: [] }) + '\n' + JSON.stringify([1]) + '\n' +
    frame({ type: 'query', opIds: ['op-done'] }) + frame({ type: 'detach' }) + frame({ type: 'query', opIds: ['op-done'] })), 0, replay.fatal()?.error.message);
  assert.deepEqual(replay.messages().slice(0, 2).map(message => message.event.seq), [2, 3]);
  const replies = replay.messages().slice(3).map(message => message.error ? [message.opId, message.error.code] : message.type === 'operations' ? ['query', message.operations.length] : message);
  assert.deepEqual(replies, [
    recorded, ['op-done', 'operation_conflict'], ['unknown', 'remote_session_closed'], ['op-unknown', 'remote_outcome_unknown'],
    { v: 1, type: 'result', opId: 'close-1', digest: operationDigest('close', {}), ok: true, value: { closed: true, alreadyClosed: true } },
    ['fenced', 'writer_fenced'], ['bad-args', 'bad_call'], ['', 'bad_call'], ['x'.repeat(257), 'bad_call'], ['no-args', 'bad_call'],
    [undefined, 'bad_ack'], [undefined, 'bad_ack'], [undefined, 'bad_ack'], [undefined, 'bad_ack'],
    [undefined, 'bad_query'], [undefined, 'bad_query'], [undefined, 'bad_query'],
    ['epoch', 'epoch_mismatch'], [undefined, 'bad_call'], [undefined, 'remote_protocol_error'], [undefined, 'remote_protocol_error'],
    ['query', 1],
  ], 'the acknowledgement at the head was accepted silently and the detach ended the service before the last query');

  // The attach itself is authenticated and validated before anything is replayed.
  for (const [patch, expected, options] of [[{ token: 'f'.repeat(64) }, 'authentication_failed'], [{ id: 'owner-ffffffffffffffff' }, 'authentication_failed'], [{ type: 'call' }, 'authentication_failed'], [{ epoch: 'other' }, 'authentication_failed'],
    [{ mode: 'write' }, 'bad_attach'], [{ consumerId: '' }, 'bad_attach'], [{ afterSeq: -1 }, 'bad_attach'], [{ afterSeq: 4 }, 'bad_attach'], [{ expectedFence: 0 }, 'writer_fenced'], [{ expectedFence: 1.5 }, 'writer_fenced'],
    [{ afterSeq: 0 }, 'cursor_gap', { journal: journalOf(events.slice(1)) }]]) {
    const refused = remoteShell(t);
    prepare(refused, options);
    assert.equal(await run(refused, attach(patch)), 2, JSON.stringify(patch));
    assert.equal(refused.fatal().error.code, expected, JSON.stringify(patch));
    assert.deepEqual(refused.messages().filter(message => message.type !== 'fatal'), [], 'nothing is replayed to a reader that is not attached');
  }
  // Journal and snapshot are checked against each other.
  for (const [options, expected, pattern] of [
    [{ journal: journalOf(events.slice(0, 2)) }, 'remote_terminal_corrupt', /does not reach the closed snapshot/],
    [{ journal: journalOf([events[0], { ...events[1], seq: 3 }, { ...events[2], seq: 4 }]) }, 'remote_terminal_corrupt', /sequence is invalid/],
    [{ journal: journalOf([{ ...events[0], eventVersion: 2 }, events[1], events[2]]) }, 'remote_terminal_corrupt', /sequence is invalid/],
    [{ journal: journalOf([{ ...events[0], generation: 'other' }, events[1], events[2]]) }, 'remote_terminal_corrupt', /sequence is invalid/],
    [{ journal: journalOf([events[0], events[1], { ...events[2], seq: 5 }]) }, 'remote_terminal_corrupt', /sequence is invalid/],
    [{ journal: journalOf([{ ...events[0], seq: 0 }, { ...events[1], seq: 1 }, { ...events[2], seq: 2 }]) }, 'remote_terminal_corrupt', /sequence is invalid/],
    [{ journal: journalOf(events) + '{"eventVersion":1' }, 'remote_terminal_corrupt', /incomplete tail/],
    [{ journal: '\n' + journalOf(events) + '{bad}\n' }, 'remote_terminal_corrupt', /Invalid terminal journal record/],
    [{ journal: '\n' + '{null}\n' + journalOf(events) }, 'remote_terminal_corrupt', /Invalid terminal journal record/],
    [{ snapshot: { ...terminal, headSeq: 2 } }, 'remote_terminal_corrupt', /sequence is invalid/],
    [{ snapshot: { ...terminal, v: 2 } }, 'remote_terminal_corrupt', /identity or closed state/],
    [{ snapshot: { ...terminal, id: 'owner-ffffffffffffffff' } }, 'remote_terminal_corrupt', /identity or closed state/],
    [{ snapshot: { ...terminal, epoch: 'other' } }, 'remote_terminal_corrupt', /identity or closed state/],
    [{ snapshot: { ...terminal, binding: {} } }, 'remote_terminal_corrupt', /identity or closed state/],
    [{ snapshot: { ...terminal, state: { status: 'ready' } } }, 'remote_terminal_corrupt', /identity or closed state/],
    [{ snapshot: { ...terminal, persistenceFailure: { code: 'x' } } }, 'remote_terminal_corrupt', /identity or closed state/],
    [{ snapshot: { ...terminal, headSeq: -1 } }, 'remote_terminal_corrupt', /identity or closed state/],
    [{ snapshot: { ...terminal, headSeq: 1.5 } }, 'remote_terminal_corrupt', /identity or closed state/],
    [{ snapshot: { ...terminal, generation: 'other' } }, 'remote_terminal_corrupt', /identity or closed state/],
  ]) {
    const broken = remoteShell(t);
    prepare(broken, options);
    assert.equal(await run(broken, attach()), 2, JSON.stringify(options));
    assert.equal(broken.fatal().error.code, expected, JSON.stringify(options));
    assert.match(broken.fatal().error.message, pattern);
    // Replay streams, so a valid prefix may already be on its way; what never happens is an attached reply for it.
    assert.equal(broken.messages().some(message => message.type === 'attached'), false, JSON.stringify(options));
  }
  // Operation records are validated when they are read, that is when a reader asks for them.
  for (const [ops, pattern] of [[[{ opId: 'x' }], /Invalid terminal operation identity/], [[null], /Invalid terminal operation identity/]]) {
    const broken = remoteShell(t);
    prepare(broken, { ops });
    assert.equal(await run(broken, attach() + frame({ type: 'query', opIds: ['x'] })), 0, broken.fatal()?.error.message);
    assert.deepEqual(broken.messages().at(-1), { v: 1, type: 'error', error: { code: 'remote_terminal_corrupt', message: pattern.source.replace(/\\./g, '') } });
  }
  // The journal has a physical budget; each record, the snapshot and each frame have a size limit.
  const absent = remoteShell(t);
  absent.observed.socket = 'refuse';
  mkdirSync(absent.directory, { recursive: true, mode: 0o700 });
  absent.writePrivate(join(absent.directory, 'launch.json'), { protocol: 'dsh-acp-broker/1', id: IDENTITY.id, epoch: IDENTITY.epoch, binding: IDENTITY.binding, tokenHash: sha256(TOKEN), socketPath: join(absent.root, 'none', 'broker.sock'), workerHash: sha256(WORKER) });
  absent.writePrivate(join(absent.directory, 'ready.json'), { pid: 0x7fffffff });
  mkdirSync(join(absent.root, 'none'), { mode: 0o700 });
  assert.equal(await run(absent, attach()), 2);
  assert.equal(absent.fatal().error.code, 'remote_broker_lost');
  assert.match(absent.fatal().error.message, /original remote owner is unavailable/);
  const oversized = remoteShell(t);
  prepare(oversized);
  writeFileSync(join(oversized.directory, 'terminal.json'), ' '.repeat(16 * 1024 * 1024 + 1), { mode: 0o600 });
  assert.equal(await run(oversized, attach()), 2);
  assert.equal(oversized.fatal().error.code, 'remote_terminal_corrupt');
  assert.match(oversized.fatal().error.message, /snapshot exceeds limit/);
  const shared = remoteShell(t);
  prepare(shared);
  chmodSync(join(shared.directory, 'terminal.json'), 0o644);
  assert.equal(await run(shared, attach()), 2);
  assert.equal(shared.fatal().error.code, 'remote_private_file');
  const budget = remoteShell(t);
  prepare(budget);
  truncateSync(join(budget.directory, 'broker-events.ndjson'), 300 * 1024 * 1024 + 1);
  assert.equal(await run(budget, attach()), 2);
  assert.equal(budget.fatal().error.code, 'remote_journal_limit');
  const wideRecord = remoteShell(t);
  prepare(wideRecord, { journal: journalOf(events.slice(0, 2)) + '{"eventVersion":1,"generation":"g","seq":3,"type":"text","text":"' + 'x'.repeat(16 * 1024 * 1024) + '"}\n' });
  assert.equal(await run(wideRecord, attach()), 2);
  assert.equal(wideRecord.fatal().error.code, 'remote_frame_too_large');
  // The bootstrap line has its own bound; later frames are bounded separately even when coalesced.
  const bulky = remoteShell(t);
  prepare(bulky);
  await bulky.feed(bulky.bootstrapInput({ create: false, padding: 'x'.repeat(4 * 1024 * 1024) }), attach());
  bulky.stdin.end();
  assert.equal(await bulky.settle(), 2);
  assert.equal(bulky.fatal().error.code, 'remote_frame_too_large');
  assert.deepEqual(bulky.messages().map(message => message.type), ['fatal'], 'nothing is served when the bootstrap frame itself is too large');
  assert.match(bulky.fatal().error.message, /Bootstrap frame exceeds limit/);
  const largeFrame = remoteShell(t);
  prepare(largeFrame);
  await largeFrame.feed(largeFrame.bootstrapInput({ create: false }), attach());
  await tick();
  largeFrame.stdin.write(Buffer.alloc(16 * 1024 * 1024 + 2, 0x20).toString() + '\n');
  largeFrame.stdin.end();
  assert.equal(await largeFrame.settle(), 2, largeFrame.fatal()?.error.message);
  assert.equal(largeFrame.fatal().error.code, 'remote_frame_too_large');
  assert.equal(largeFrame.messages().length, 4, 'the attach itself completed first');
  const trailing = remoteShell(t);
  prepare(trailing);
  await trailing.feed(trailing.bootstrapInput({ create: false }), attach());
  await tick();
  trailing.stdin.write(Buffer.alloc(16 * 1024 * 1024 + 2, 0x20).toString());
  trailing.stdin.end();
  assert.equal(await trailing.settle(), 2, trailing.fatal()?.error.message);
  assert.equal(trailing.fatal().error.code, 'remote_frame_too_large', 'an unfinished frame over the limit is refused without waiting for its end');
  // Frames that arrive later on stdin are consumed the same way; end of input ends the service.
  const later = remoteShell(t);
  prepare(later);
  await later.feed(later.bootstrapInput({ create: false }), attach());
  await tick();
  later.stdin.write(frame({ type: 'query', opIds: ['op-done'] }) + '\n' + frame({ type: 'call', opId: 'x', method: 'prompt', args: { text: 't' }, fence: 1 }) + '\n' + '\n');
  for (const deadline = Date.now() + 2000; later.messages().length < 5 && Date.now() < deadline;) await tick();
  assert.equal(later.messages().filter(message => message.type === 'operations').length, 1);
  assert.deepEqual(later.messages().filter(message => message.type === 'error'), [{ v: 1, type: 'error', opId: 'x', error: { code: 'remote_session_closed', message: 'Remote session is already closed; no operation was executed' } }]);
  later.stdin.end();
  assert.equal(await later.settle(), 0);
});

test('the terminal journal is read from sealed blocks, and corrupt or oversized ones are refused', async t => {
  const state = { status: 'closed', busy: false, pendingTurns: 0 };
  const terminal = { v: 1, id: IDENTITY.id, epoch: IDENTITY.epoch, binding: IDENTITY.binding, state, headSeq: 2, generation: 'g', requests: [] };
  const events = [{ eventVersion: 1, generation: 'g', seq: 1, type: 'session' }, { eventVersion: 1, generation: 'g', seq: 2, type: 'text', text: 'sealed answer' }];
  const raw = events.map(event => JSON.stringify(event) + '\n').join('');
  const attach = JSON.stringify({ v: 1, type: 'attach', id: IDENTITY.id, token: TOKEN, mode: 'observe', consumerId: 'reader', afterSeq: 0 }) + '\n';
  const gzip = text => zlib.gzipSync(text);
  const prepare = (shell, manifest, blocks, { hot, base } = {}) => {
    shell.observed.socket = 'refuse';
    mkdirSync(shell.directory, { recursive: true, mode: 0o700 });
    shell.writePrivate(join(shell.directory, 'launch.json'), { protocol: 'dsh-acp-broker/1', id: IDENTITY.id, epoch: IDENTITY.epoch, binding: IDENTITY.binding, tokenHash: sha256(TOKEN), socketPath: join(shell.root, 'none', 'broker.sock'), workerHash: sha256(WORKER) });
    shell.writePrivate(join(shell.directory, 'ready.json'), { pid: 0x7fffffff });
    mkdirSync(join(shell.root, 'none'), { mode: 0o700 });
    shell.writePrivate(join(shell.directory, 'terminal.json'), terminal);
    shell.writePrivate(join(shell.directory, 'broker-operations.ndjson'), '');
    const directory = join(shell.directory, 'broker-events.ndjson.segments');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (manifest !== null) shell.writePrivate(join(directory, 'index.json'), manifest);
    for (const [name, bytes] of Object.entries(blocks || {})) shell.writePrivate(join(directory, name), bytes);
    if (base !== undefined) shell.writePrivate(join(shell.directory, 'broker-events.ndjson'), base);
    if (hot !== undefined) shell.writePrivate(join(directory, 'hot.ndjson'), hot);
  };
  const entry = (file, text) => { const bytes = gzip(text); return { file, rawBytes: Buffer.byteLength(text), gzipBytes: bytes.length }; };
  const run = async (shell, rest = attach) => { await shell.feed(shell.bootstrapInput({ create: false }), rest); shell.stdin.end(); return shell.settle(); };

  // Sealed blocks of a compacted history: base blocks, then blocks, then the unsealed base and hot suffix.
  const sealed = remoteShell(t);
  const first = entry('a.ndjson.gz', raw.slice(0, raw.indexOf('\n') + 1)), second = entry('b.ndjson.gz', raw.slice(raw.indexOf('\n') + 1));
  prepare(sealed, { version: 1, legacyMode: false, sealedBase: true, sealedHot: true, baseBlocks: [first], blocks: [second] }, { 'a.ndjson.gz': gzip(raw.slice(0, raw.indexOf('\n') + 1)), 'b.ndjson.gz': gzip(raw.slice(raw.indexOf('\n') + 1)) });
  assert.equal(await run(sealed), 0, sealed.fatal()?.error.message);
  assert.deepEqual(sealed.messages().map(message => [message.type, message.event?.seq]), [['event', 1], ['event', 2], ['attached', undefined]]);
  // A history that was never compacted is read from its plain base; the hot suffix is not part of a terminal owner.
  const plain = remoteShell(t);
  prepare(plain, { version: 1, legacyMode: false, sealedBase: false, sealedHot: true, baseBlocks: [], blocks: [] }, {}, { base: raw, hot: '' });
  assert.equal(await run(plain), 0, plain.fatal()?.error.message);
  assert.deepEqual(plain.messages().map(message => message.event?.seq), [1, 2, undefined]);
  const noIndex = remoteShell(t);
  prepare(noIndex, null, {}, { base: raw });
  assert.equal(await run(noIndex), 0, noIndex.fatal()?.error.message);
  assert.deepEqual(noIndex.messages().map(message => message.event?.seq), [1, 2, undefined], 'without an index the plain journal is the history');
  const legacy = remoteShell(t);
  prepare(legacy, { version: 1, legacyMode: true, sealedBase: false, sealedHot: false, baseBlocks: [], blocks: [first] }, { 'a.ndjson.gz': gzip(raw.slice(0, raw.indexOf('\n') + 1)) }, { base: '', hot: raw.slice(raw.indexOf('\n') + 1) });
  assert.equal(await run(legacy), 0, legacy.fatal()?.error.message);
  assert.deepEqual(legacy.messages().map(message => message.event?.seq), [1, 2, undefined], 'a legacy index lists the base first and the hot suffix last');
  const sealedLegacy = remoteShell(t);
  prepare(sealedLegacy, { version: 1, legacyMode: true, sealedBase: true, sealedHot: true, baseBlocks: [first], blocks: [second] }, { 'a.ndjson.gz': gzip(raw.slice(0, raw.indexOf('\n') + 1)), 'b.ndjson.gz': gzip(raw.slice(raw.indexOf('\n') + 1)) }, { base: '', hot: '' });
  assert.equal(await run(sealedLegacy), 0, sealedLegacy.fatal()?.error.message);
  assert.deepEqual(sealedLegacy.messages().map(message => message.event?.seq), [1, 2, undefined]);
  // An index that is not what it should be.
  for (const [manifest, blocks, expected] of [
    [{ version: 2, legacyMode: false, sealedBase: true, sealedHot: true, baseBlocks: [], blocks: [] }, {}, 'Invalid terminal journal index'],
    [{ version: 1, legacyMode: 'no', sealedBase: true, sealedHot: true, baseBlocks: [], blocks: [] }, {}, 'Invalid terminal journal index'],
    [{ version: 1, legacyMode: false, sealedBase: true, sealedHot: true, baseBlocks: [], blocks: [{ file: '../escape', rawBytes: 1, gzipBytes: 1 }] }, {}, 'Invalid terminal journal block'],
    [{ version: 1, legacyMode: false, sealedBase: true, sealedHot: true, baseBlocks: [{ file: 'a.gz', rawBytes: 1, gzipBytes: 1 }], blocks: [] }, {}, 'Invalid terminal journal block'],
    [{ version: 1, legacyMode: false, sealedBase: true, sealedHot: true, baseBlocks: [], blocks: [{ file: 'a.ndjson.gz', rawBytes: -1, gzipBytes: 1 }] }, {}, 'Invalid terminal journal block'],
    // The physical retention budget counts the stored bytes, not what they become after inflation.
    [{ version: 1, legacyMode: false, sealedBase: true, sealedHot: true, baseBlocks: [], blocks: [{ file: 'a.ndjson.gz', rawBytes: 1, gzipBytes: 160 * 1024 * 1024 }, { file: 'b.ndjson.gz', rawBytes: 1, gzipBytes: 160 * 1024 * 1024 }] }, { 'a.ndjson.gz': gzip(raw), 'b.ndjson.gz': gzip(raw) }, 'aggregate read budget'],
    // A block that cannot be read as a journal is reported as corrupt.
    [{ version: 1, legacyMode: false, sealedBase: true, sealedHot: true, baseBlocks: [], blocks: [{ file: 'a.ndjson.gz', rawBytes: 1, gzipBytes: 1 }] }, {}, 'Invalid compressed terminal journal block'],
    [{ version: 1, legacyMode: false, sealedBase: true, sealedHot: true, baseBlocks: [], blocks: [{ file: 'a.ndjson.gz', rawBytes: 4, gzipBytes: 1 }] }, { 'a.ndjson.gz': 'not gzip' }, 'Invalid compressed terminal journal block'],
    // A block that inflates to more than its index says.
    [{ version: 1, legacyMode: false, sealedBase: true, sealedHot: true, baseBlocks: [], blocks: [{ ...first, rawBytes: 2 }] }, { 'a.ndjson.gz': gzip(raw.slice(0, raw.indexOf('\n') + 1)) }, 'exceeds read budget'],
    // A block whose size differs from its index.
    [{ version: 1, legacyMode: false, sealedBase: true, sealedHot: true, baseBlocks: [], blocks: [{ ...first, rawBytes: first.rawBytes + 1 }] }, { 'a.ndjson.gz': gzip(raw.slice(0, raw.indexOf('\n') + 1)) }, 'differs from its index'],
    // A record larger than a frame, inside a block.
    [{ version: 1, legacyMode: false, sealedBase: true, sealedHot: true, baseBlocks: [], blocks: [{ file: 'big.ndjson.gz', rawBytes: 16 * 1024 * 1024 + 64, gzipBytes: gzip(JSON.stringify({ pad: ' '.repeat(16 * 1024 * 1024) }) + '\n').length }] }, { 'big.ndjson.gz': gzip(JSON.stringify({ pad: ' '.repeat(16 * 1024 * 1024) }) + '\n') }, 'exceeds frame limit'],
  ]) {
    const shell = remoteShell(t);
    prepare(shell, manifest, blocks);
    assert.equal(await run(shell), 2, JSON.stringify(manifest).slice(0, 80));
    assert.match(shell.fatal().error.message, new RegExp(expected));
  }
  // An index that is itself too large to read.
  const hugeIndex = remoteShell(t);
  prepare(hugeIndex, null, {});
  writeFileSync(join(hugeIndex.directory, 'broker-events.ndjson.segments', 'index.json'), ' '.repeat(16 * 1024 * 1024 + 1), { mode: 0o600 });
  assert.equal(await run(hugeIndex), 2);
  assert.equal(hugeIndex.fatal().error.code, 'remote_terminal_corrupt');
  // A shared segments directory or index is not trusted.
  const sharedIndex = remoteShell(t);
  prepare(sharedIndex, { version: 1, legacyMode: false, sealedBase: true, sealedHot: true, baseBlocks: [], blocks: [] }, {});
  chmodSync(join(sharedIndex.directory, 'broker-events.ndjson.segments', 'index.json'), 0o644);
  assert.equal(await run(sharedIndex), 2);
  assert.equal(sharedIndex.fatal().error.code, 'remote_private_file');
  const sharedDirectory = remoteShell(t);
  prepare(sharedDirectory, null, {});
  chmodSync(join(sharedDirectory.directory, 'broker-events.ndjson.segments'), 0o755);
  assert.equal(await run(sharedDirectory), 2);
  assert.equal(sharedDirectory.fatal().error.code, 'remote_private_directory');
  // A plain journal that is too large to read, or holds a record too large to send.
  const oversizedJournal = remoteShell(t);
  prepare(oversizedJournal, null, {}, { base: '' });
  truncateSync(join(oversizedJournal.directory, 'broker-events.ndjson'), 300 * 1024 * 1024 + 1);
  assert.equal(await run(oversizedJournal), 2);
  assert.equal(oversizedJournal.fatal().error.code, 'remote_journal_limit');
  // A text event whose journal line, newline included, has exactly `length` bytes.
  const recordPrefix = '{"eventVersion":1,"generation":"g","seq":1,"type":"text","text":"';
  const recordOf = length => recordPrefix + ' '.repeat(length - recordPrefix.length - 3) + '"}\n';
  assert.equal(Buffer.byteLength(recordOf(100)), 100);
  const hugeRecord = remoteShell(t);
  prepare(hugeRecord, null, {}, { base: recordOf(16 * 1024 * 1024 + 2) });
  assert.equal(await run(hugeRecord), 2, hugeRecord.fatal()?.error.message);
  assert.equal(hugeRecord.fatal().error.code, 'remote_frame_too_large');
  assert.equal(hugeRecord.fatal().error.message, 'Terminal record exceeds frame limit');
  assert.deepEqual(hugeRecord.messages().map(message => message.type), ['fatal'], 'nothing of it reaches the reader');
  // A record that fits the journal limit but not the frame once wrapped for the reader.
  const wrappedRecord = remoteShell(t);
  prepare(wrappedRecord, null, {}, { base: recordOf(16 * 1024 * 1024 + 1) });
  assert.equal(await run(wrappedRecord), 2, wrappedRecord.fatal()?.error.message);
  assert.equal(wrappedRecord.fatal().error.code, 'remote_frame_too_large');
  assert.equal(wrappedRecord.fatal().error.message, 'Terminal response exceeds frame limit');
  // Answers to a query are bounded as well.
  const manyResults = remoteShell(t);
  const big = 'r'.repeat(200 * 1024);
  prepare(manyResults, null, {}, { base: raw });
  manyResults.writePrivate(join(manyResults.directory, 'broker-operations.ndjson'), Array.from({ length: 90 }, (_, i) => JSON.stringify({ opId: 'op-' + i, method: 'prompt', digest: 'd', status: 'completed', result: { value: big } }) + '\n').join(''));
  const query = JSON.stringify({ v: 1, epoch: IDENTITY.epoch, type: 'query', opIds: Array.from({ length: 90 }, (_, i) => 'op-' + i) }) + '\n';
  assert.equal(await run(manyResults, attach + query), 0, manyResults.fatal()?.error.message);
  assert.deepEqual(manyResults.messages().at(-1), { v: 1, type: 'error', error: { code: 'remote_frame_too_large', message: 'Query fewer terminal operations' } });
  const someResults = remoteShell(t);
  prepare(someResults, null, {}, { base: raw });
  someResults.writePrivate(join(someResults.directory, 'broker-operations.ndjson'), Array.from({ length: 90 }, (_, i) => JSON.stringify({ opId: 'op-' + i, method: 'prompt', digest: 'd', status: 'completed', result: { value: big } }) + '\n').join(''));
  assert.equal(await run(someResults, attach + JSON.stringify({ v: 1, epoch: IDENTITY.epoch, type: 'query', opIds: Array.from({ length: 4 }, (_, i) => 'op-' + i) }) + '\n'), 0, someResults.fatal()?.error.message);
  assert.deepEqual(someResults.messages().at(-1).operations.map(operation => operation.opId), ['op-0', 'op-1', 'op-2', 'op-3'], 'a smaller selection is answered');
  // When the reader's stdout fails mid-replay, the service stops without another word.
  const closedPipe = remoteShell(t);
  prepare(closedPipe, null, {}, { base: raw });
  await closedPipe.feed(closedPipe.bootstrapInput({ create: false }), attach);
  for (let i = 0; i < 50 && closedPipe.observed.lines.length === 0; i++) await tick();
  assert.equal(closedPipe.observed.lines.length, 1);
  closedPipe.stdout.emit('error', new Error('reader went away'));
  assert.equal(await closedPipe.settle(), 0);
  assert.ok(closedPipe.observed.lines.length < 3, 'no further event is written after the reader is gone');
});
