import test from 'node:test';
import assert from 'node:assert/strict';
import { AcpSession } from '../lib/acp.js';

// An agent's answer to a call it could not carry out. TRAE CLI answers
// "Internal error" and keeps its reason in `data`.
function failedWith(data) {
  return Object.assign(new Error('Internal error'), { code: -32603, ...(data === undefined ? {} : { data }) });
}
function sessionFailingWith(error) {
  return new AcpSession({
    id: 's1', profile: { id: 'p', host: 'example.invalid', user: 'alice' }, remotePath: '/remote', dshSessionId: 'd1',
    agent: 'traecli', permission: 'default', onEvent() {},
    connectImpl: () => ({ ready: Promise.reject(error), async close() {}, async dispose() {} }),
  });
}

test('a failed call reports what the agent said about it, not only "Internal error"', async () => {
  // The failure seen on a host whose proxy kept the agent from its service.
  const unresolved = sessionFailingWith(failedWith('model `` is unavailable because its metadata could not be resolved'));
  await assert.rejects(unresolved.start(), error => error.code === -32603
    && error.message === 'Internal error · model `` is unavailable because its metadata could not be resolved'
    && error.reason === 'model `` is unavailable because its metadata could not be resolved');
  // The same reason as an object, as the agent reports it when a prompt cannot reach its service.
  const service = sessionFailingWith(failedWith({ message: 'Request service failed, please check if you are in an intranet environment and try again. (996)', trae_error_info: { httpConnectionFailed: true } }));
  await assert.rejects(service.start(), error => error.message === 'Internal error · Request service failed, please check if you are in an intranet environment and try again. (996)');
});

test('a reason kept in `data.details`, where Hermes keeps it, is reported the same way', async () => {
  // The refusal to fork a conversation that is in a turn, as Hermes answered it on the host.
  // It is thrown with the code the Agent gave, and its reason beside the message, as a failed turn's event carries it.
  // The owner that holds the Agent reports the same three in its state, which is how the app's own path learns of it.
  const session = sessionFailingWith(failedWith({ details: 'session_busy' }));
  await assert.rejects(session.start(), error => error.code === -32603 && error.message === 'Internal error · session_busy' && error.reason === 'session_busy');
  assert.deepEqual([session.state().lastError, session.state().lastErrorCode, session.state().lastErrorReason], ['Internal error · session_busy', -32603, 'session_busy']);
});

test('an error without a reason, or whose reason repeats its message, is reported as it was', async () => {
  await assert.rejects(sessionFailingWith(failedWith(undefined)).start(), error => error.message === 'Internal error');
  await assert.rejects(sessionFailingWith(failedWith({ message: 'Internal error' })).start(), error => error.message === 'Internal error');
  const bare = await sessionFailingWith(failedWith({ code: 42 })).start().catch(error => error);
  assert.equal(bare.message, 'Internal error');
  assert.equal('reason' in bare, false, 'nothing is invented for an Agent that gave no reason');
});
