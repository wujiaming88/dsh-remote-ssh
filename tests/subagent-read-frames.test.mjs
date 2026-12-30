import test from 'node:test';
import assert from 'node:assert/strict';
import {selectSubagentReadFrames} from '../lib/acp-events.js';

const frame = (sessionId, type = 'agent_message_chunk') => ({sessionId, update: {sessionUpdate: type}});
const root = 'root-1', child = 'child-1';

test('a sub-agent read keeps the requested child frames, by composite or raw thread id, and leaves the root out', () => {
  const frames = [frame(root), frame(`${root}:subagent:${child}`), frame(`${root}:subagent:${child}:generation:2`), frame(`${root}:subagent:other`), frame(child), frame('')];
  const composite = selectSubagentReadFrames(frames, root, `${root}:subagent:${child}`);
  assert.deepEqual(composite.map(item => item.sessionId), [`${root}:subagent:${child}`, `${root}:subagent:${child}:generation:2`, child]);
  const raw = selectSubagentReadFrames(frames, root, child);
  assert.deepEqual(raw.map(item => item.sessionId), [`${root}:subagent:${child}`, `${root}:subagent:${child}:generation:2`, child]);
  assert.deepEqual(selectSubagentReadFrames(frames, root, 'missing'), []);
});

test('an encoded composite id, a malformed id, an empty target and missing frames behave without inventing entries', () => {
  const encodedRoot = 'root%3Aone', thread = 'thread two';
  const composite = `${encodedRoot}:subagent:${encodeURIComponent(thread)}`;
  const frames = [frame(composite), frame(`${root}:subagent:${child}`)];
  assert.deepEqual(selectSubagentReadFrames(frames, 'root:one', composite).map(item => item.sessionId), [composite]);
  assert.deepEqual(selectSubagentReadFrames(frames, 'root:one', '%E0%A4%A').map(item => item.sessionId), [], 'invalid percent encoding is not decoded and matches nothing');
  assert.deepEqual(selectSubagentReadFrames(frames, root, ':subagent:'), [], 'an id that names no child selects nothing');
  assert.equal(selectSubagentReadFrames(frames, root, ''), frames, 'no child target keeps the whole read');
  assert.deepEqual(selectSubagentReadFrames(null, root, child), []);
  assert.deepEqual(selectSubagentReadFrames([frame(root)], root, child), [], 'a root-only response has no child frames');
});

test('Claude child frames under the plain child id and generation suffix are selected', () => {
  const frames = [frame(child), frame(`${child}:generation:3`), frame(root)];
  assert.deepEqual(selectSubagentReadFrames(frames, root, child).map(item => item.sessionId), [child, `${child}:generation:3`]);
  assert.deepEqual(selectSubagentReadFrames(frames, root, `${child}:generation:3`).map(item => item.sessionId), [child, `${child}:generation:3`]);
});
