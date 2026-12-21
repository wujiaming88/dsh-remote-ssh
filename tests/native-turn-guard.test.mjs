import test from 'node:test';
import assert from 'node:assert/strict';
import { NATIVE_TURN_CANCEL_REASON, installNativeTurnGuard, nextTurnOf, pendingNativeInput, remoteConversation } from '../lib/native-turn-guard.js';
import { remoteMessageId } from '../lib/remote-turn-recorder.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const message = (kind, id = 'm-' + kind) => ({ id, source: { kind } });
const remoteEvents = id => [{ type: 'user/message', data: { id: remoteMessageId(id, 'a', 't') } }];
const aborted = turn => ({ type: 'turn/end', data: { turn, reason: { kind: 'aborted', reason: { kind: 'hook', reason: NATIVE_TURN_CANCEL_REASON } } } });

function context(agents) {
  const listeners = new Map(), warnings = [];
  const ctx = {
    warnings,
    logger: { warn: (...args) => warnings.push(args) },
    get: name => name === 'agents' ? agents : undefined,
    on(name, listener) {
      const set = listeners.get(name) ?? new Set();
      set.add(listener); listeners.set(name, set);
      return () => set.delete(listener);
    },
    emit(name, ...args) { for (const listener of [...(listeners.get(name) ?? [])]) listener(...args); },
    count(name) { return listeners.get(name)?.size ?? 0; },
  };
  return ctx;
}

function agent(session, { status = 'running', nextTurn = [], nextStep = [], cancel } = {}) {
  const calls = [], options = [], removed = [];
  return {
    session, status, calls, options, removed,
    inbox: { nextTurn, nextStep, remove(id) { removed.push(id); return true; } },
    cancel(cause, cancelOptions) { calls.push(cause); options.push(cancelOptions); if (cancel) cancel(cause, cancelOptions); },
  };
}

/** A Session whose append publishes its events to the context, as the real Session does. */
function sessionOf(id, events, ctx) {
  const appended = [];
  const session = {
    id, appended,
    snapshotEvents: from => events.slice(from ?? 0),
    append(inputs) {
      for (const [type, data] of inputs) {
        const event = { type, data };
        appended.push(event); events.push(event);
        ctx.emit('session/event', session, event);
      }
    },
  };
  return session;
}

test('every native input waiting for its first step is named, whoever sent it', () => {
  assert.deepEqual(pendingNativeInput(undefined), []);
  assert.deepEqual(pendingNativeInput({}), []);
  const resume = message('session-auto-resume'), schedule = message('schedule'), user = message('user');
  assert.deepEqual(pendingNativeInput({ inbox: { nextTurn: [resume, schedule], nextStep: [user] } }), [resume, schedule, user]);
  assert.deepEqual(pendingNativeInput({ inbox: { nextTurn: [], nextStep: [] } }), []);
});

test('a Session is a remote conversation from its binding, its recorded remote messages, or before the projection exists, its own log', () => {
  const recorded = { id: 's1', snapshotEvents: () => remoteEvents('s1') };
  assert.equal(remoteConversation(recorded, undefined), true);
  assert.equal(remoteConversation({ id: 's2', snapshotEvents: () => [{ type: 'user/message', data: { id: 'plain-native' } }] }, undefined), false);
  assert.equal(remoteConversation(recorded, { stateOf: () => ({ messages: { remote: {} } }) }), true);
  assert.equal(remoteConversation(recorded, { stateOf: () => ({ messages: {} }) }), false, 'the recorder projection is authoritative once it exists');
  assert.equal(remoteConversation({ id: 's3', snapshotEvents: () => [] }, undefined, id => id === 's3'), true, 'a binding names a conversation that has recorded no message yet');
  assert.equal(remoteConversation({ id: 's3', snapshotEvents: () => [] }, undefined, () => false), false);
  assert.equal(remoteConversation(undefined, undefined), false);
});

test('the next turn is the Session last turn plus one, or unknown while a turn is open', () => {
  assert.equal(nextTurnOf({ snapshotEvents: () => [] }), 1);
  assert.equal(nextTurnOf({ snapshotEvents: () => [{ type: 'user/message' }, { type: 'turn/end', data: { turn: 3 } }] }), 4);
  assert.equal(nextTurnOf({ snapshotEvents: () => [{ type: 'turn/end', data: { turn: 3 } }, { type: 'turn/start', data: { turn: 4 } }, { type: 'user/message' }] }), undefined);
  assert.equal(nextTurnOf({ snapshotEvents: () => [{ type: 'turn/start', data: { turn: 1 } }, { type: 'turn/end', data: { turn: 1 } }, { type: 'turn/start', data: { turn: 2 } }] }), undefined);
});

test('a native wake on a remote conversation is refused before the loop opens its turn, and the guard records the empty aborted turn', async () => {
  const ctx = context({ get: () => undefined, list: () => [] });
  const session = sessionOf('s1', remoteEvents('s1'), ctx);
  const pending = message('schedule');
  const remote = agent(session, { nextTurn: [pending] });
  const guard = installNativeTurnGuard(ctx, { getRecorder: () => ({ stateOf: () => ({ messages: { remote: {} } }) }) });
  ctx.emit('agent/status', { agent: remote, status: 'running' });
  assert.deepEqual(remote.calls, [{ kind: 'hook', reason: NATIVE_TURN_CANCEL_REASON }], 'cancelled synchronously before the wake loop runs');
  assert.deepEqual(remote.options, [{ keepInbox: true }], 'the abort re-enters no inbox append');
  assert.deepEqual(session.appended, [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'hook', reason: NATIVE_TURN_CANCEL_REASON } } } },
  ], 'the refused turn is the Session next turn, empty and aborted by hook');
  await tick();
  assert.deepEqual(remote.removed, [pending.id], 'the refused input leaves the inbox after the append boundary closes');
  assert.match(ctx.warnings.at(-1).join(' '), /refused a native turn .*schedule/);
  guard.dispose();
});

test('a refused wake after recorded remote turns opens the next turn number, not the stale one the Agent was created with', async () => {
  const ctx = context({ get: () => undefined, list: () => [] });
  const session = sessionOf('s1', [
    { type: 'turn/start', data: { turn: 1 } },
    ...remoteEvents('s1'),
    aborted(1),
  ], ctx);
  const remote = agent(session, { nextTurn: [message('session-auto-resume')] });
  const guard = installNativeTurnGuard(ctx, { getRecorder: () => ({ stateOf: () => ({ messages: { remote: {} } }) }) });
  ctx.emit('agent/status', { agent: remote, status: 'running' });
  assert.deepEqual(session.appended.map(event => [event.type, event.data.turn]), [['turn/start', 2], ['turn/end', 2]]);
  assert.equal(remote.calls.length, 1, 'the guard own refused turn does not cancel the Agent a second time');
  await tick();
  assert.deepEqual(remote.removed, ['m-session-auto-resume']);
  guard.dispose();
});

test('a wake while a remote turn is open is refused without inserting a turn into the open turn', async () => {
  const ctx = context({ get: () => undefined, list: () => [] });
  const session = sessionOf('s1', [{ type: 'turn/start', data: { turn: 1 } }, ...remoteEvents('s1')], ctx);
  const remote = agent(session, { nextTurn: [message('user')] });
  const guard = installNativeTurnGuard(ctx, { getRecorder: () => ({ stateOf: () => ({ messages: { remote: {} } }) }) });
  ctx.emit('agent/status', { agent: remote, status: 'running' });
  assert.deepEqual(remote.calls, [{ kind: 'hook', reason: NATIVE_TURN_CANCEL_REASON }]);
  assert.deepEqual(session.appended, [], 'the open remote turn owns the turn boundary');
  await tick();
  assert.deepEqual(remote.removed, ['m-user']);
  guard.dispose();
});

test('agent/status is ignored for idle transitions and non-remote sessions', () => {
  const ctx = context({ get: () => undefined, list: () => [] });
  const session = sessionOf('s1', [], ctx);
  const remote = agent(session);
  const native = agent({ id: 's2', snapshotEvents: () => [] });
  const guard = installNativeTurnGuard(ctx, { getRecorder: () => ({ stateOf: s => ({ messages: s.id === 's1' ? { remote: {} } : {} }) }) });
  ctx.emit('agent/status', { agent: remote, status: 'idle' });
  ctx.emit('agent/status', { agent: native, status: 'running' });
  ctx.emit('agent/status', {});
  assert.deepEqual([remote.calls.length, native.calls.length], [0, 0]);
  assert.deepEqual(session.appended, []);
  guard.dispose();
});

test('a refused wake whose empty turn cannot be recorded is still cancelled and cleared', async () => {
  const ctx = context({ get: () => undefined, list: () => [] });
  const session = { id: 's1', snapshotEvents: () => remoteEvents('s1'), append() { throw new Error('log closed'); } };
  const remote = agent(session, { nextTurn: [message('user')] });
  const guard = installNativeTurnGuard(ctx, { getRecorder: () => ({ stateOf: () => ({ messages: { remote: {} } }) }) });
  ctx.emit('agent/status', { agent: remote, status: 'running' });
  assert.equal(remote.calls.length, 1);
  assert.match(ctx.warnings.map(warning => warning.join(' ')).join('\n'), /could not record a refused native turn.*log closed/);
  await tick();
  assert.deepEqual(remote.removed, ['m-user']);
  guard.dispose();
});

test('a native turn on a remote conversation is cancelled by hook before its first step, whatever started it', async () => {
  for (const source of ['session-auto-resume', 'schedule', 'user']) {
    const session = { id: 's1', snapshotEvents: () => remoteEvents('s1') };
    const pending = message(source);
    const remote = agent(session, { nextTurn: [pending] });
    const ctx = context({ get: id => id === 's1' ? remote : undefined, list: () => [] });
    const guard = installNativeTurnGuard(ctx, { getRecorder: () => ({ stateOf: () => ({ messages: { remote: {} } }) }) });
    assert.deepEqual(remote.calls, [], 'not cancelled before the turn opens');
    ctx.emit('session/event', session, { type: 'turn/start' });
    assert.deepEqual(remote.calls, [{ kind: 'hook', reason: NATIVE_TURN_CANCEL_REASON }], `cancelled synchronously inside turn/start (${source})`);
    assert.deepEqual(remote.options, [{ keepInbox: true }], 'the abort re-enters no inbox append');
    await tick();
    assert.deepEqual(remote.removed, [pending.id], 'the refused input leaves the inbox after the append boundary closes');
    guard.dispose();
  }
});

test('a native turn on a bound conversation that has recorded no remote message is cancelled too', async () => {
  const session = { id: 's1', snapshotEvents: () => [] };
  const pending = message('user');
  const remote = agent(session, { nextTurn: [pending] });
  const ctx = context({ get: () => remote, list: () => [] });
  const guard = installNativeTurnGuard(ctx, { isBound: id => id === 's1' });
  ctx.emit('session/event', session, { type: 'turn/start' });
  assert.deepEqual(remote.calls, [{ kind: 'hook', reason: NATIVE_TURN_CANCEL_REASON }]);
  await tick();
  assert.deepEqual(remote.removed, [pending.id]);
  guard.dispose();
});

test('a wake with no waiting input is still cancelled and clears nothing', async () => {
  const session = { id: 's1', snapshotEvents: () => remoteEvents('s1') };
  const remote = agent(session, {});
  const ctx = context({ get: () => remote, list: () => [] });
  const guard = installNativeTurnGuard(ctx);
  ctx.emit('session/event', session, { type: 'turn/start' });
  assert.deepEqual(remote.calls, [{ kind: 'hook', reason: NATIVE_TURN_CANCEL_REASON }]);
  await tick();
  assert.deepEqual(remote.removed, []);
  guard.dispose();
});

test('other sessions, non-remote sessions, sleeping agents and stale wakes are left alone', async () => {
  const session = { id: 's1', snapshotEvents: () => remoteEvents('s1') };
  const other = { id: 's2', snapshotEvents: () => [] };
  const plain = { id: 's3', snapshotEvents: () => [] };
  const sleeping = agent(session, { status: 'idle', nextTurn: [message('session-auto-resume')] });
  const mismatched = agent(other, { nextTurn: [message('session-auto-resume')] });
  const nonremote = agent(plain, { nextTurn: [message('user')] });
  const agents = new Map([['s1', mismatched], ['s3', nonremote]]);
  const ctx = context({ get: id => agents.get(id), list: () => [] });
  const guard = installNativeTurnGuard(ctx, { getRecorder: () => ({ stateOf: s => ({ messages: s.id === 's1' ? { remote: {} } : {} }) }) });
  ctx.emit('session/event', session, { type: 'turn/start' }); // no live agent for s1
  agents.set('s1', sleeping); ctx.emit('session/event', session, { type: 'turn/start' });
  agents.set('s1', sleeping); ctx.emit('session/event', session, { type: 'step/start' });
  agents.set('s1', sleeping); ctx.emit('session/event', other, { type: 'turn/start' });
  agents.set('s3', nonremote); ctx.emit('session/event', plain, { type: 'turn/start' });
  await tick();
  assert.deepEqual([sleeping, mismatched, nonremote].map(value => value.calls.length), [0, 0, 0]);
  guard.dispose();
});

test('a cancellation failure is logged and disposal stops observing', async () => {
  const session = { id: 's1', snapshotEvents: () => remoteEvents('s1') };
  const broken = agent(session, { nextTurn: [message('session-auto-resume')], cancel: () => { throw new Error('cancel refused'); } });
  const ctx = context({ get: () => broken, list: () => [] });
  const guard = installNativeTurnGuard(ctx, { getRecorder: () => ({ stateOf: () => ({ messages: { remote: {} } }) }) });
  ctx.emit('session/event', session, { type: 'turn/start' });
  await tick();
  assert.equal(broken.calls.length, 1);
  assert.match(ctx.warnings.at(-1).join(' '), /cancel refused/);
  guard.dispose();
  assert.equal(ctx.count('session/event'), 0);
  assert.equal(ctx.count('agent/status'), 0);
  broken.calls.length = 0;
  ctx.emit('session/event', session, { type: 'turn/start' });
  ctx.emit('agent/status', { agent: broken, status: 'running' });
  await tick();
  assert.equal(broken.calls.length, 0, 'a disposed guard no longer observes');
  guard.sweep();
  assert.equal(broken.calls.length, 0, 'a disposed guard sweeps no more');
});

test('a refused input the inbox can no longer remove is logged without escaping', async () => {
  const session = { id: 's1', snapshotEvents: () => remoteEvents('s1') };
  const remote = agent(session, { nextTurn: [message('session-auto-resume')] });
  remote.inbox.remove = () => { throw new Error('inbox gone'); };
  const ctx = context({ get: () => remote, list: () => [] });
  const guard = installNativeTurnGuard(ctx, { getRecorder: () => ({ stateOf: () => ({ messages: { remote: {} } }) }) });
  ctx.emit('session/event', session, { type: 'turn/start' });
  await tick();
  assert.match(ctx.warnings.at(-1).join(' '), /inbox gone/);
  guard.dispose();
});

test('installing ends a native turn already running on a remote conversation and uses the context agents by default', () => {
  const remoteSession = { id: 's1', snapshotEvents: () => [{ type: 'turn/start', data: { turn: 1 } }, ...remoteEvents('s1')] };
  const plainSession = { id: 's2', snapshotEvents: () => [] };
  const running = agent(remoteSession);
  const idle = agent(remoteSession, { status: 'idle' });
  const plain = agent(plainSession);
  const ctx = context({ get: id => id === 's1' ? running : undefined, list: () => [running, idle, plain] });
  const guard = installNativeTurnGuard(ctx);
  assert.deepEqual(running.calls, [{ kind: 'hook', reason: NATIVE_TURN_CANCEL_REASON }]);
  assert.deepEqual(running.options, [undefined], 'the install sweep is outside an append and clears the inbox');
  assert.equal(idle.calls.length + plain.calls.length, 0);
  guard.dispose();
});

test('the install sweep refuses a wake that has not opened its turn yet and records the empty turn', async () => {
  const ctx = context({ get: () => undefined, list: () => [] });
  const session = sessionOf('s1', remoteEvents('s1'), ctx);
  const pending = message('user');
  const running = agent(session, { nextTurn: [pending] });
  const guard = installNativeTurnGuard(ctx, { agents: { get: () => running, list: () => [running] }, getRecorder: () => ({ stateOf: () => ({ messages: { remote: {} } }) }) });
  assert.deepEqual(running.options, [{ keepInbox: true }]);
  assert.deepEqual(session.appended.map(event => event.type), ['turn/start', 'turn/end']);
  await tick();
  assert.deepEqual(running.removed, [pending.id]);
  guard.dispose();
});

test('the install sweep and a later sweep cover a long log and a binding loaded after install', () => {
  const events = [...remoteEvents('s1'), ...Array.from({ length: 600 }, () => ({ type: 'tool/result', data: {} }))];
  const session = { id: 's1', snapshotEvents: from => events.slice(from ?? 0) };
  const running = agent(session);
  const bound = agent({ id: 's-bound', snapshotEvents: () => [] });
  let boundNow = false;
  const ctx = context({ get: () => running, list: () => [running, bound] });
  const guard = installNativeTurnGuard(ctx, { isBound: id => boundNow && id === 's-bound' });
  assert.deepEqual(running.calls, [{ kind: 'hook', reason: NATIVE_TURN_CANCEL_REASON }], 'the whole log, not only its tail, is inspected');
  assert.deepEqual(bound.calls, [], 'a binding that has not loaded yet cannot be known');
  boundNow = true;
  guard.sweep();
  assert.deepEqual(bound.calls, [{ kind: 'hook', reason: NATIVE_TURN_CANCEL_REASON }], 'the sweep after the binding store loads ends a turn on a bound conversation');
  guard.dispose();
});
