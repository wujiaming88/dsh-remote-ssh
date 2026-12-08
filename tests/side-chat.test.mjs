import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpStore, createAcpRuntime } from '../lib/acp.js';
import { SIDE_CHAT_RULES, SIDE_CHAT_RULES_VERSION, sideChatPreamble } from '../lib/side-chats.js';

// A side conversation, with the rules of docs/SIDE_CHAT.md each checked on its
// own. The Session runtime, the Sessions and the journal are the real ones; what
// is stood in for is the Agent: every connection is a new fake, and a fake that
// is asked to fork or to resume says so.

const profile = { id: 'p', host: 'example.invalid', user: 'alice', authMethod: 'kerberos' };
const initialize = { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { fork: {}, resume: {} } } };
const response = sessionId => ({ sessionId, modes: { currentModeId: 'acceptEdits', availableModes: ['default', 'plan', 'acceptEdits', 'bypassPermissions'].map(id => ({ id, name: id })) },
  configOptions: [{ id: 'model', category: 'model', type: 'select', currentValue: 'm1', options: [{ value: 'm1' }, { value: 'm2' }] }] });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const code = expected => error => error.code === expected || String(error.message);

function fixture(t, { fork = true, forkError = null, chunks = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-side-chat-'));
  const calls = [], controllers = [], gates = [];
  const connectImpl = opts => {
    const n = controllers.length;
    const controller = {
      async prompt(blocks) { calls.push(['prompt', n, blocks]); await gates[n]?.promise;
        // A long answer: one event for every piece of text, as the adapters report them.
        for (let k = 0; k < chunks; k++) opts.onUpdate?.({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'word ' } }, {});
        return { stopReason: 'end_turn' }; },
      async setMode() { return {}; },
      async setConfig(id, value) { const options = response('x').configOptions; options.find(option => option.id === id).currentValue = value; return { configOptions: options }; },
      async cancel() { calls.push(['cancel', n]); return true; },
      async close() { calls.push(['close', n]); },
      async dispose() { calls.push(['dispose', n]); },
    };
    controllers.push(controller);
    controller.ready = Promise.resolve().then(() => {
      const result = response('remote-' + n);
      if (opts.forkSessionId) {
        calls.push(['fork', n, opts.forkSessionId]); opts.onForkSubmitted?.();
        if (forkError) throw forkError;
        opts.onForkResponse?.(result);
        return { sessionId: result.sessionId, sessionResponse: result, initialize: fork ? initialize : { protocolVersion: 1, agentCapabilities: {} }, protocolCwd: '/remote' };
      }
      if (opts.resumeSessionId) {
        calls.push(['resume', n, opts.resumeSessionId]);
        return { sessionId: opts.resumeSessionId, sessionResponse: response(opts.resumeSessionId), initialize, protocolCwd: '/remote' };
      }
      calls.push(['new', n]);
      return { sessionId: result.sessionId, sessionResponse: result, initialize: fork ? initialize : { protocolVersion: 1, agentCapabilities: {} }, protocolCwd: '/remote' };
    });
    return controller;
  };
  const store = new AcpStore({ storePath: join(dir, 'sessions.json') });
  const runtime = createAcpRuntime({ store, connectImpl, startTimeoutMs: 1000, getProfile: async () => profile });
  t.after(async () => { await runtime.shutdown(); assert.equal(dir.startsWith(join(tmpdir(), 'dsh-side-chat-')), true); rmSync(dir, { recursive: true, force: true }); });
  return { runtime, store, calls, gates };
}

async function settled(read) { for (let i = 0; i < 200 && !read(); i++) await new Promise(resolve => setImmediate(resolve)); assert.ok(read(), 'the expected state was not reached'); }
const promptsTo = (calls, n) => calls.filter(call => call[0] === 'prompt' && call[1] === n).map(call => call[2]);
const ask = (runtime, side, text) => side.prompt(text, { preamble: runtime.sideChats.preamble(side) });
// A main conversation that has begun: an adapter session, and a message in it. Nothing is asked beside one before that.
async function started(f) {
  const main = await f.runtime.create({ id: 'main', profile, remotePath: '/remote', dshSessionId: 'd1' });
  await main.prompt('what was done before');
  return main;
}
// Read from the start of the journal: an answer is many events, and the messages come before them.
const userMessages = (store, id) => store.readEvents(id, { sinceSeq: 0, limit: 500 }).events.filter(event => event.type === 'user_message').map(event => event.text);

test('a side conversation is forked from its main conversation by identifier while that conversation is busy, and nothing is sent to it', async t => {
  const f = fixture(t);
  const main = await started(f);
  const gate = f.gates[0] = deferred();
  const turn = main.prompt('work in progress');
  await settled(() => main.busy);
  const side = await f.runtime.sideChats.open({ sourceId: 'main' });

  assert.deepEqual(f.calls.find(call => call[0] === 'fork'), ['fork', 1, 'remote-0']);
  // The main conversation received its own two messages — never the side conversation's.
  assert.deepEqual(promptsTo(f.calls, 0), ['what was done before', 'work in progress'], 'the main conversation received its own messages and nothing else');
  assert.equal(main.busy, true, 'the main conversation is still in its turn');
  assert.deepEqual(side.side, { sourceId: 'main', sourceSessionId: 'remote-0', sourceDshSessionId: 'd1', rules: SIDE_CHAT_RULES_VERSION, createdAt: side.side.createdAt });
  assert.equal(side.dshSessionId, '', 'a side conversation is no DSH Session');
  assert.equal(side.id.startsWith('side-'), true);
  assert.equal(f.store.get(side.id).side.sourceId, 'main');
  assert.deepEqual(f.runtime.list({}).map(session => session.id), ['main'], 'a side conversation is never listed');
  gate.resolve();
  await turn;
});

test('a main conversation has one side conversation. Asking again gives the same one; ended, nothing of it is kept, and the next one is a new conversation', async t => {
  const f = fixture(t);
  await started(f);
  // What a side chat starts with is what its main conversation's Agent reported: its models, and the modes with that
  // conversation's current one chosen.
  const inherited = f.runtime.sideChats.inherited('main');
  assert.equal(inherited.models.configId, 'model'); assert.equal(inherited.models.currentValue, 'm1');
  assert.deepEqual(inherited.models.options.map(option => option.value), ['m1', 'm2']);
  assert.equal(inherited.reasoning, null, 'a part the Agent did not report is not passed on');
  assert.equal(inherited.modes.currentModeId, f.runtime.get('main').config.modes.currentModeId, 'the mode the main conversation is in now');
  assert.deepEqual(inherited.modes.availableModes.map(mode => mode.id), ['default', 'plan', 'acceptEdits', 'bypassPermissions']);
  assert.equal(f.runtime.sideChats.inherited('nobody'), null);
  assert.equal(f.calls.filter(call => call[0] === 'fork').length, 0, 'asking what it starts with starts nothing');
  const side = await f.runtime.sideChats.open({ sourceId: 'main' });
  assert.equal((await f.runtime.sideChats.open({ sourceId: 'main' })).id, side.id);
  assert.equal(f.calls.filter(call => call[0] === 'fork').length, 1);

  assert.deepEqual(await f.runtime.sideChats.end(side.id), { ok: true, id: side.id, ended: true });
  assert.equal(f.runtime.get(side.id), null, 'no process is held for a side conversation that is not on screen');
  assert.equal(f.store.get(side.id), null, 'and nothing of it is kept: no record');
  assert.equal(f.runtime.sideChats.lookup('main'), null);

  const next = await f.runtime.sideChats.open({ sourceId: 'main' });
  assert.notEqual(next.id, side.id);
  assert.deepEqual(f.calls.filter(call => call[0] === 'fork').map(call => call[2]), ['remote-0', 'remote-0'], 'the next one is forked anew from the main conversation');
  assert.equal(f.calls.some(call => call[0] === 'resume'), false, 'nothing is resumed');
});

test('leaving the screen releases a side conversation: no Agent is held for it, what was said stays, and its panel coming back resumes it without forking again', async t => {
  const f = fixture(t);
  await started(f);
  const side = await f.runtime.sideChats.open({ sourceId: 'main' });
  await ask(f.runtime, side, 'what does this function do?');
  const journal = userMessages(f.store, side.id);

  assert.deepEqual(await f.runtime.sideChats.release(side.id), { ok: true, id: side.id, running: false });
  assert.equal(f.runtime.get(side.id), null, 'no process is held for a side conversation that is not on screen');
  assert.equal(f.store.get(side.id).sessionId, side.sessionId, 'its record keeps the Agent session to come back to');
  assert.deepEqual(userMessages(f.store, side.id), journal, 'what was said stays');
  assert.deepEqual(f.runtime.sideChats.lookup('main'), { id: side.id, running: false, sourceId: 'main' });

  const back = await f.runtime.sideChats.ensure(side.id);
  assert.equal(back.id, side.id);
  assert.deepEqual(f.calls.find(call => call[0] === 'resume'), ['resume', 2, side.sessionId]);
  assert.equal(f.calls.filter(call => call[0] === 'fork').length, 1, 'coming back resumes, it does not fork again');
  assert.equal(back.sideEndWhenIdle, undefined, 'and it is no longer marked to be released');
});

test('a side conversation released while it answers is left to finish, and its Agent is released when the answer is done', async t => {
  const f = fixture(t);
  await started(f);
  const side = await f.runtime.sideChats.open({ sourceId: 'main' });
  const gate = f.gates[1] = deferred();
  const answer = side.prompt('a slow answer');
  await settled(() => side.busy);

  assert.deepEqual(await f.runtime.sideChats.release(side.id), { ok: true, id: side.id, running: true, releasesWhenIdle: true });
  assert.equal(f.runtime.get(side.id)?.alive, true, 'the answer is being written');
  assert.equal(f.calls.some(call => call[0] === 'close' && call[1] === 1), false, 'and it is not cut off');

  gate.resolve();
  await answer;
  await settled(() => f.runtime.get(side.id) === null);
  assert.equal(f.store.get(side.id).detachedReason, 'side-chat-hidden', 'released when the answer is done');
  assert.equal(f.store.get(side.id).closedAt, undefined, 'and kept: it has not ended');
  assert.deepEqual(f.runtime.sideChats.lookup('main'), { id: side.id, running: false, sourceId: 'main' });
});

test('one side conversation runs at a time: opening another ends the one before it, and nothing of it is kept', async t => {
  const f = fixture(t);
  for (const id of ['first', 'second']) await (await f.runtime.create({ id, profile, remotePath: '/remote', dshSessionId: id })).prompt('what was done before');
  const one = await f.runtime.sideChats.open({ sourceId: 'first' });
  const two = await f.runtime.sideChats.open({ sourceId: 'second' });
  assert.notEqual(one.id, two.id);
  assert.equal(f.runtime.get(one.id), null);
  const firstConnection = f.calls.find(call => call[0] === 'fork' && call[2] === 'remote-0')[1];
  assert.ok(f.calls.some(call => call[0] === 'close' && call[1] === firstConnection), 'the connection of the first side conversation was closed, as that of a deleted conversation');
  assert.equal(f.store.get(one.id), null, 'nothing of the one before is kept');
  assert.equal(f.runtime.get(two.id)?.alive, true);
});

test('the standing instructions go ahead of the first message of a side conversation and of no other; the message itself is recorded unchanged', async t => {
  // The answer is long, as a real one is: a hundred pieces of text, each its own journal event.
  const f = fixture(t, { chunks: 100 });
  await started(f);
  const side = await f.runtime.sideChats.open({ sourceId: 'main' });
  assert.equal(f.runtime.sideChats.preamble(side), SIDE_CHAT_RULES);

  await ask(f.runtime, side, 'what does this function do?');
  assert.deepEqual(promptsTo(f.calls, 1)[0], [{ type: 'text', text: SIDE_CHAT_RULES }, { type: 'text', text: 'what does this function do?' }]);
  assert.deepEqual(userMessages(f.store, side.id), ['what does this function do?'], 'the instructions are not shown as something the user wrote');
  assert.equal(f.runtime.sideChats.preamble(side), '');

  await ask(f.runtime, side, 'and who calls it?');
  assert.equal(promptsTo(f.calls, 1)[1], 'and who calls it?', 'a later message goes as it was written');
});

test('ending a side conversation while it answers cancels the answer, releases its Agent at once and keeps nothing of it', async t => {
  const f = fixture(t);
  await started(f);
  const side = await f.runtime.sideChats.open({ sourceId: 'main' });
  const answer = side.prompt('a slow answer');
  await settled(() => side.busy);

  assert.deepEqual(await f.runtime.sideChats.end(side.id), { ok: true, id: side.id, ended: true });
  assert.equal(f.runtime.get(side.id), null, 'its Agent is released at once, with the answer unfinished');
  assert.ok(f.calls.some(call => call[0] === 'close' && call[1] === 1), 'the adapter was told to close the side conversation');
  assert.equal(f.store.get(side.id), null, 'and nothing of it is kept');
  // The turn that was running ends with the conversation; it does not go on to an answer.
  await answer;
  assert.equal(side.closed, true);
  assert.equal(side.busy, false);
});

test('a side conversation asked for again while its answer is still being written stays, though it was to be released when the answer was done', async t => {
  const f = fixture(t);
  await started(f);
  const side = await f.runtime.sideChats.open({ sourceId: 'main' });
  const gate = f.gates[1] = deferred();
  const answer = side.prompt('a slow answer');
  await settled(() => side.busy);
  await f.runtime.sideChats.release(side.id);
  assert.equal((await f.runtime.sideChats.ensure(side.id)).id, side.id);
  gate.resolve();
  await answer;
  await settled(() => !side.busy);
  assert.equal(f.runtime.get(side.id)?.alive, true, 'it was asked for again, so it is kept');
  assert.equal(side.sideEndWhenIdle, undefined, 'and it is no longer marked to be released when the answer is done');
});

test('ending the main conversation ends its side conversation for good', async t => {
  const f = fixture(t);
  await started(f);
  const side = await f.runtime.sideChats.open({ sourceId: 'main' });
  assert.deepEqual(await f.runtime.sideChats.endOfSource('main'), [side.id]);
  assert.equal(f.runtime.get(side.id), null);
  assert.equal(f.store.get(side.id), null, 'nothing of it is kept');
  assert.equal(f.runtime.sideChats.lookup('main'), null);
  await assert.rejects(f.runtime.sideChats.ensure(side.id), code('session_not_found'));
  const next = await f.runtime.sideChats.open({ sourceId: 'main' });
  assert.notEqual(next.id, side.id, 'a later side conversation is a new one');
});

test('there is no side conversation of a main conversation that has not started, or whose adapter cannot fork', async t => {
  const f = fixture(t);
  await f.runtime.create({ id: 'cold', profile, remotePath: '/remote', dshSessionId: 'd9' });
  await f.runtime.detach('cold', 'test');
  f.store.upsert({ ...f.store.get('cold'), sessionId: '' });
  await assert.rejects(f.runtime.sideChats.open({ sourceId: 'cold' }), code('side_chat_unstarted'));
  await assert.rejects(f.runtime.sideChats.open({ sourceId: 'nobody' }), code('session_not_found'));
  // An adapter session with no message in it yet is not forked: Pi and Codex refuse that, and the reason is given before asking.
  const f2 = fixture(t);
  await f2.runtime.create({ id: 'quiet', profile, remotePath: '/remote', dshSessionId: 'd2' });
  await assert.rejects(f2.runtime.sideChats.open({ sourceId: 'quiet' }), code('side_chat_unstarted'));
  assert.equal(f2.calls.filter(call => call[0] === 'fork').length, 0, 'the adapter was not asked to fork');

  const g = fixture(t, { fork: false });
  const plain = await g.runtime.create({ id: 'plain', profile, remotePath: '/remote', dshSessionId: 'd1' });
  await plain.prompt('what was done before');
  await assert.rejects(g.runtime.sideChats.open({ sourceId: 'plain' }), code('side_chat_unsupported'));
  assert.equal(g.calls.some(call => call[0] === 'fork'), false);
});

test('a side conversation whose fork fails leaves no record and nothing running behind', async t => {
  const f = fixture(t, { forkError: new Error('adapter refused the fork') });
  await started(f);
  const before = f.store.list().length;
  await assert.rejects(f.runtime.sideChats.open({ sourceId: 'main' }), /adapter refused the fork/);
  assert.equal(f.store.list().length, before);
  assert.equal([...f.runtime.sessions.values()].some(session => session.side), false);
  assert.equal(f.runtime.sideChats.lookup('main'), null);
});

test('the standing instructions are chosen at the start of the journal: none before a first message, none after one, however long the answers', () => {
  const events = list => id => ({ events: list.map((type, seq) => ({ type, seq, id })) });
  assert.equal(sideChatPreamble(events(['session', 'turn_start']), 's'), SIDE_CHAT_RULES);
  assert.equal(sideChatPreamble(events(['session', 'user_message', 'stop']), 's'), '');
  // A first message followed by a thousand events of answer is still a message that was sent.
  assert.equal(sideChatPreamble(() => ({ events: [{ type: 'session' }, { type: 'user_message' }, ...Array(1000).fill({ type: 'text' })] }), 's'), '');
  assert.equal(SIDE_CHAT_RULES.includes('reference material only'), true);
  assert.equal(SIDE_CHAT_RULES.includes('Do not continue, resume or finish'), true);
});
