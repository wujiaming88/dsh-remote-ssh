// The proof behind "open an image an agent read": pure, no I/O, every claim
// broken one at a time. The fixture is shaped like a real journal event — the
// tool_call that read /tmp/v2_card2.png, as recorded (ids abbreviated).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proveToolRead } from '../lib/output-images.js';

const GEN = '478ae8bb-a66e-443f-9c1a-8fa5d73a7817';
const AGENT_SESSION = '01a236c5-e7c1-7a92-9ce9-b172339f9f2a';

function call(overrides = {}) {
  return {
    type: 'tool_call', toolCallId: 'call_ug315f9jjg7e0fvq9jbv9sv3', sessionUpdate: 'tool_call',
    title: '查看图片', name: 'view_image', kind: 'read', status: 'completed',
    locations: [{ path: '/tmp/v2_card2.png', line: null }], content: [], diffs: [], terminals: [],
    rawInput: { path: '/tmp/v2_card2.png' }, sessionId: AGENT_SESSION,
    seq: 666513, generation: GEN, turnId: GEN + ':20:ba09', eventVersion: 1,
    ...overrides,
  };
}
function request(overrides = {}) {
  return {
    id: 'acp_5e027f55-754c-4b47-8c78-95465fd25e81', dshSessionId: 'dsh-1', generation: GEN, seq: 666513,
    toolCallId: 'call_ug315f9jjg7e0fvq9jbv9sv3', sourceSessionId: AGENT_SESSION, href: '/tmp/v2_card2.png',
    ...overrides,
  };
}
const rejects = (events, args, expected) => assert.throws(() => proveToolRead(events, args), e => e.code === expected, expected);

test('the recorded read of /tmp/v2_card2.png is proven, and returns that exact path', () => {
  assert.equal(proveToolRead([call()], request()), '/tmp/v2_card2.png');
  // other events around it do not matter
  assert.equal(proveToolRead([{ type: 'text', seq: 666512 }, call(), { type: 'thought', seq: 666514 }], request()), '/tmp/v2_card2.png');
});

test('the toolCallId only locates: it is checked against the event, never trusted alone', () => {
  // a caller invents an id that is not at this sequence
  rejects([call()], request({ toolCallId: 'call_made_up_by_caller' }), 'tool_call_mismatch');
  // nothing at the sequence at all
  rejects([], request(), 'event_gap');
  rejects([call({ seq: 666514 })], request(), 'event_gap');
  // the sequence holds something else
  rejects([{ type: 'text', seq: 666513, text: '/tmp/v2_card2.png' }], request(), 'event_gap');
});

test('the path must be among the call\'s own locations, verbatim', () => {
  rejects([call()], request({ href: '/tmp/v2_card1.png' }), 'location_mismatch');        // a sibling the agent never read
  rejects([call()], request({ href: '/etc/passwd' }), 'location_mismatch');
  rejects([call()], request({ href: '/tmp/../etc/passwd' }), 'location_mismatch');
  // rawInput alone is NOT a link target: a path present only there is refused
  rejects([call({ locations: [], rawInput: { path: '/tmp/secret.png' } })], request({ href: '/tmp/secret.png' }), 'location_mismatch');
  // no locations at all
  rejects([call({ locations: undefined })], request(), 'location_mismatch');
  rejects([call({ locations: [{ path: null }] })], request(), 'location_mismatch');
});

test('only a read opens a file; a write, delete or move does not', () => {
  for (const kind of ['edit', 'delete', 'move', 'execute', 'other', undefined]) rejects([call({ kind })], request(), 'not_a_read');
});

test('the event must belong to the claimed generation and the source Session', () => {
  rejects([call({ generation: 'older-generation' })], request(), 'generation_mismatch');
  rejects([call({ sessionId: 'some-other-agent-session' })], request(), 'source_session_mismatch');
  rejects([call({ sessionId: undefined })], request(), 'source_session_mismatch');
});

test('a path that traverses or names a URL is refused even if a forged event lists it', () => {
  // the event itself would have to be forged to get here; refuse anyway
  for (const href of ['/tmp/../x.png', 'http://host/x.png', '-flag.png', '/tmp/a/../../b.png']) {
    rejects([call({ locations: [{ path: href }] })], request({ href }), 'invalid_image_href');
  }
});
