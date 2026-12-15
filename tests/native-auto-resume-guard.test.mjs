import test from 'node:test';
import assert from 'node:assert/strict';
import { NATIVE_RESUME_CANCEL_REASON, applicationResumedTurn, installNativeAutoResumeGuard, pendingNativeResume, remoteRecordedSession } from '../lib/auto-resume-guard.js';
import { remoteMessageId } from '../lib/remote-turn-recorder.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const resumeMessage = { id: 'native-resume', source: { kind: 'session-auto-resume' } };

function context(agents) {
  const listeners = new Map(), warnings = [];
  return {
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
}

function agent(session, { status = 'running', nextTurn = [], nextStep = [], cancel } = {}) {
  const calls = [], options = [], removed = [];
  return {
    session, status, calls, options, removed,
    inbox: { nextTurn, nextStep, remove(id) { removed.push(id); return true; } },
    cancel(cause, cancelOptions) { calls.push(cause); options.push(cancelOptions); if (cancel) cancel(cause, cancelOptions); },
  };
}

test('only a pending application auto-resume continuation counts as a native resume', () => {
  assert.equal(pendingNativeResume(undefined), false);
  assert.equal(pendingNativeResume({}), false);
  assert.equal(pendingNativeResume({ inbox: { nextTurn: [{ source: { kind: 'user' } }], nextStep: [] } }), false);
  assert.equal(pendingNativeResume({ inbox: { nextTurn: [], nextStep: [resumeMessage] } }), true);
  assert.equal(pendingNativeResume({ inbox: { nextTurn: [resumeMessage], nextStep: [] } }), true);
});

test('a running native turn is an application continuation while its auto-resume message is pending or logged anywhere', () => {
  const events = [{ type: 'user/message', data: { source: { kind: 'session-auto-resume' } } }];
  const session = { id: 's1', seq: events.length, snapshotEvents: from => events.slice(from ?? 0) };
  assert.equal(applicationResumedTurn(agent(session, { nextTurn: [resumeMessage] })), true);
  assert.equal(applicationResumedTurn(agent(session)), true);
  assert.equal(applicationResumedTurn(agent({ id: 's2', seq: 1, snapshotEvents: () => [{ type: 'user/message', data: { source: { kind: 'user' } } }] })), false);
  assert.equal(applicationResumedTurn(undefined), false);
});

test('a Session is remote-recorded from the recorder projection or, before it is registered, from its own events', () => {
  const session = { snapshotEvents: () => [{ type: 'turn/start' }, { type: 'user/message', data: { id: remoteMessageId('s', 'a', 't') } }] };
  assert.equal(remoteRecordedSession(session, undefined), true);
  assert.equal(remoteRecordedSession({ snapshotEvents: () => [{ type: 'user/message', data: { id: 'plain-native' } }] }, undefined), false);
  assert.equal(remoteRecordedSession(session, { stateOf: () => ({ messages: { remote: {} } }) }), true);
  assert.equal(remoteRecordedSession(session, { stateOf: () => ({ messages: {} }) }), false);
});

test('a native turn started by the application auto-resume message on a remote conversation is cancelled by hook', async () => {
  const session = { id: 's1', snapshotEvents: () => [{ type: 'user/message', data: { id: remoteMessageId('s1', 'a', 't') } }] };
  const remote = agent(session, { nextTurn: [resumeMessage] });
  const ctx = context({ get: id => id === 's1' ? remote : undefined, list: () => [] });
  const guard = installNativeAutoResumeGuard(ctx, { getRecorder: () => ({ stateOf: () => ({ messages: { remote: {} } }) }) });
  assert.deepEqual(remote.calls, [], 'not cancelled before the turn opens');
  ctx.emit('session/event', session, { type: 'turn/start' });
  assert.deepEqual(remote.calls, [{ kind: 'hook', reason: NATIVE_RESUME_CANCEL_REASON }], 'cancelled synchronously inside turn/start, before any step');
  assert.deepEqual(remote.options, [{ keepInbox: true }], 'the abort re-enters no inbox append');
  await tick();
  assert.deepEqual(remote.removed, [resumeMessage.id], 'the continuation leaves the inbox after the append boundary closes');
  guard.dispose();
});

test('other turns, other sessions, non-remote sessions and stale wakes are left alone', async () => {
  const session = { id: 's1', snapshotEvents: () => [{ type: 'user/message', data: { id: remoteMessageId('s1', 'a', 't') } }] };
  const other = { id: 's2', snapshotEvents: () => [] };
  const plain = { id: 's3', snapshotEvents: () => [] };
  const sleeping = agent(session, { status: 'idle', nextTurn: [resumeMessage] });
  const native = agent(session, { nextTurn: [{ source: { kind: 'user' } }] });
  const mismatched = agent(other, { nextTurn: [resumeMessage] });
  const nonremote = agent(plain, { nextTurn: [resumeMessage] });
  const agents = new Map([['s1', mismatched], ['s3', nonremote]]);
  const ctx = context({ get: id => agents.get(id), list: () => [] });
  const guard = installNativeAutoResumeGuard(ctx, { getRecorder: () => ({ stateOf: session => Object.keys(session.snapshotEvents()).length > 0 ? { messages: { remote: {} } } : { messages: {} } }) });
  ctx.emit('session/event', session, { type: 'turn/start' }); // no live agent for s1
  agents.set('s1', native); ctx.emit('session/event', session, { type: 'turn/start' });
  agents.set('s1', sleeping); ctx.emit('session/event', session, { type: 'turn/start' });
  agents.set('s1', sleeping); ctx.emit('session/event', session, { type: 'step/start' });
  agents.set('s1', sleeping); ctx.emit('session/event', other, { type: 'turn/start' });
  agents.set('s3', nonremote); ctx.emit('session/event', plain, { type: 'turn/start' });
  await tick();
  assert.deepEqual([sleeping, native, mismatched, nonremote].map(value => value.calls.length), [0, 0, 0, 0]);
  guard.dispose();
});

test('a cancellation failure is logged and disposal stops observing', async () => {
  const session = { id: 's1', snapshotEvents: () => [{ type: 'user/message', data: { id: remoteMessageId('s1', 'a', 't') } }] };
  const broken = agent(session, { nextTurn: [resumeMessage], cancel: () => { throw new Error('cancel refused'); } });
  const ctx = context({ get: () => broken, list: () => [] });
  const guard = installNativeAutoResumeGuard(ctx, { getRecorder: () => ({ stateOf: () => ({ messages: { remote: {} } }) }) });
  ctx.emit('session/event', session, { type: 'turn/start' });
  await tick();
  assert.equal(broken.calls.length, 1);
  assert.match(ctx.warnings.at(-1).join(' '), /cancel refused/);
  guard.dispose();
  assert.equal(ctx.count('session/event'), 0);
  broken.calls.length = 0;
  ctx.emit('session/event', session, { type: 'turn/start' });
  await tick();
  assert.equal(broken.calls.length, 0, 'a disposed guard no longer observes');
});

test('a cancelled continuation the inbox can no longer remove is logged without escaping', async () => {
  const session = { id: 's1', snapshotEvents: () => [{ type: 'user/message', data: { id: remoteMessageId('s1', 'a', 't') } }] };
  const remote = agent(session, { nextTurn: [resumeMessage] });
  remote.inbox.remove = () => { throw new Error('inbox gone'); };
  const ctx = context({ get: () => remote, list: () => [] });
  const guard = installNativeAutoResumeGuard(ctx, { getRecorder: () => ({ stateOf: () => ({ messages: { remote: {} } }) }) });
  ctx.emit('session/event', session, { type: 'turn/start' });
  await tick();
  assert.match(ctx.warnings.at(-1).join(' '), /inbox gone/);
  guard.dispose();
});

test('installing ends a native resume turn already running and uses the context agents by default', () => {
  const remoteSession = { id: 's1', seq: 3, snapshotEvents: () => [
    { type: 'user/message', data: { id: remoteMessageId('s1', 'a', 't') } },
    { type: 'user/message', data: { id: 'native-resume', source: { kind: 'session-auto-resume' } } },
  ] };
  const plainSession = { id: 's2', snapshotEvents: () => [] };
  const running = agent(remoteSession);
  const idle = agent(remoteSession, { status: 'idle' });
  const plain = agent(plainSession);
  const ctx = context({ get: id => id === 's1' ? running : undefined, list: () => [running, idle, plain] });
  const guard = installNativeAutoResumeGuard(ctx);
  assert.deepEqual(running.calls, [{ kind: 'hook', reason: NATIVE_RESUME_CANCEL_REASON }]);
  assert.equal(idle.calls.length + plain.calls.length, 0);
  guard.dispose();
});


test('a long-running application continuation past a bounded tail is still cancelled by the install sweep', () => {
  const events = [
    { type: 'user/message', data: { id: remoteMessageId('s1', 'a', 't') } },
    { type: 'user/message', data: { id: 'native-resume', source: { kind: 'session-auto-resume' } } },
    ...Array.from({ length: 600 }, () => ({ type: 'tool/result', data: {} })),
  ];
  const session = { id: 's1', seq: events.length, snapshotEvents: from => events.slice(from ?? 0) };
  const running = agent(session);
  const ctx = context({ get: () => running, list: () => [running] });
  const guard = installNativeAutoResumeGuard(ctx);
  assert.deepEqual(running.calls, [{ kind: 'hook', reason: NATIVE_RESUME_CANCEL_REASON }], 'the whole log, not only its tail, is inspected');
  guard.dispose();
});

test('an already open application turn in the recorder projection is enough for the install sweep', () => {
  const session = { id: 's1', snapshotEvents: () => [{ type: 'user/message', data: { id: remoteMessageId('s1', 'a', 't') } }] };
  const running = agent(session);
  const ctx = context({ get: () => running, list: () => [running] });
  const guard = installNativeAutoResumeGuard(ctx, { getRecorder: () => ({ stateOf: () => ({ messages: { remote: {} }, open: { turn: 2, messageId: null, application: true } }) }) });
  assert.deepEqual(running.calls, [{ kind: 'hook', reason: NATIVE_RESUME_CANCEL_REASON }]);
  guard.dispose();
});
