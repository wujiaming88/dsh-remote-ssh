import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeAgentStatus, mergeRemoteSessions} from '../src/client/agent-control.js';
import {initialState, reduceEvent} from '../src/client/events.js';

test('mergeAgentStatus folds snapshots, pushes and field errors without dropping a pushed value', () => {
  const base = {ok: true, supported: true, features: {providers: true, authStatus: true, quota: true},
    providers: {providers: [{providerId: 'main'}]}, auth: {state: 'authenticated', accounts: [{label: 'Claude'}]},
    quota: {pools: []}, errors: {quota: 'old'}};
  const status = mergeAgentStatus(base, {type: 'status', supported: true, features: {list: true}, providers: {providers: [{providerId: 'new'}]}, quota: {pools: [{poolId: 'p'}]}, errors: {providers: 'failed'}});
  assert.equal(status.auth.accounts[0].label, 'Claude');
  assert.deepEqual(status.features, {providers: true, authStatus: true, quota: true, list: true});
  assert.equal(status.providers.providers[0].providerId, 'new');
  assert.equal(status.quota.pools[0].poolId, 'p');
  assert.equal(status.errors.providers, 'failed');
  const pushed = mergeAgentStatus(status, {type: 'auth', auth: {state: 'unauthenticated', accounts: []}});
  assert.equal(pushed.auth.state, 'unauthenticated');
  assert.equal(pushed.errors.providers, 'failed');
  const quota = mergeAgentStatus(pushed, {type: 'quota', quota: {pools: []}});
  assert.equal(quota.errors.quota, undefined);
  assert.equal(mergeAgentStatus(quota, {type: 'error', field: 'auth', code: 'offline'}).errors.auth, 'offline');
  const unsupported = mergeAgentStatus(quota, {type: 'status', supported: false, reason: 'unsupported'});
  assert.equal(unsupported.supported, false); assert.equal(unsupported.reason, 'unsupported');
  assert.equal(mergeAgentStatus(quota, null), quota);
  assert.equal(mergeAgentStatus(quota, {type: 'unknown'}), quota);
});

test('mergeRemoteSessions replaces a snapshot, merges changes in order, respects pagination and removes rows', () => {
  const base = {supported: true, sessions: [
    {sessionId: 'a', title: 'A', updatedAt: '2026-01-03T00:00:00.000Z'},
    {sessionId: 'b', title: 'B', updatedAt: '2026-01-02T00:00:00.000Z'},
    {sessionId: 'c', title: 'C', updatedAt: '2026-01-01T00:00:00.000Z'}], nextCursor: 'more'};
  const snapshot = mergeRemoteSessions(base, {type: 'sessions', supported: true, sessions: [{sessionId: 'z', title: 'Z', updatedAt: '2026-01-04T00:00:00.000Z'}], nextCursor: null});
  assert.deepEqual(snapshot.sessions.map(row => row.sessionId), ['z']);
  assert.equal(snapshot.live, true); assert.equal(snapshot.nextCursor, null);
  const changed = mergeRemoteSessions(base, {type: 'sessions_changed', sessions: [
    {sessionId: 'b', title: 'B2', updatedAt: '2026-01-05T00:00:00.000Z'},
    {sessionId: 'new', title: 'New', updatedAt: '2026-01-04T00:00:00.000Z'},
    {sessionId: 'older', title: 'Older', updatedAt: '2025-12-01T00:00:00.000Z'}], removed: ['a']});
  assert.deepEqual(changed.sessions.map(row => row.sessionId), ['b', 'new', 'c']);
  assert.equal(changed.sessions[0].title, 'B2');
  assert.equal(changed.sessions.some(row => row.sessionId === 'older'), false, 'an unseen older row waits for its page');
  assert.equal(changed.live, true);
  const all = mergeRemoteSessions({...base, nextCursor: null}, {type: 'sessions_changed', sessions: [{sessionId: 'older', title: 'Older', updatedAt: '2025-12-01T00:00:00.000Z'}], removed: []});
  assert.equal(all.sessions.some(row => row.sessionId === 'older'), true, 'with every page loaded the row is added');
  const unsupported = mergeRemoteSessions(base, {type: 'sessions', supported: false, reason: 'subscribe_unsupported'});
  assert.deepEqual(unsupported.sessions.map(row => row.sessionId), ['a', 'b', 'c']);
  assert.equal(unsupported.live, false); assert.equal(unsupported.liveReason, 'subscribe_unsupported');
  const failed = mergeRemoteSessions(unsupported, {type: 'error', field: 'sessions', code: 'offline', error: 'offline'});
  assert.equal(failed.liveError.code, 'offline');
  assert.equal(mergeRemoteSessions(failed, {type: 'sessions_changed', sessions: [], removed: []}).liveError, null);
  assert.equal(mergeRemoteSessions(base, {type: 'unknown'}), base);
});

test('client events keep suggestions and control markers out of the transcript and drop rewound cursors', () => {
  let state = initialState();
  state = reduceEvent(state, {type: 'session_info', seq: 1, title: 'T', suggestions: [{text: 'Next', content: [{type: 'text', text: 'Next'}]}]});
  assert.equal(state.title, 'T'); assert.equal(state.suggestions[0].text, 'Next');
  state = reduceEvent(state, {type: 'suggestions', seq: 2, suggestions: []});
  assert.equal(state.suggestions.length, 0);
  state = reduceEvent(state, {type: 'cursor', seq: 3, cursorId: 'c1', capabilities: {fork: {}}, anchor: {type: 'user_message', messageId: 'u1'}});
  assert.deepEqual(state.cursors.c1, {cursorId: 'c1', capabilities: {fork: {}}, anchor: {type: 'user_message', messageId: 'u1'}});
  state = reduceEvent(state, {type: 'session_rewound', seq: 4, cursorId: 'c1'});
  assert.equal(state.cursors.c1, undefined);
  state = reduceEvent(state, {type: 'replay_complete', seq: 5});
  state = reduceEvent(state, {type: 'token_usage', seq: 6, usage: {input_tokens: 2}, model: 'm'});
  assert.equal(state.items.some(item => item.type === 'native_event'), false);
});
