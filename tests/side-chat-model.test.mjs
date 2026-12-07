import test from 'node:test';
import assert from 'node:assert/strict';
import { createSideChatBridge, followsTail, sideChatFailureText } from '../src/client/side-chat-model.js';

const t = key => ({ 'side.failed.unstarted': '主对话还没有开始。', 'side.failed.unsupported': '不支持。', 'side.failed.notRemote': '没有远程对话。' }[key] || key);

test('text offered by a selection toolbar waits for the side chat panel of that conversation, and is taken once', () => {
  const bridge = createSideChatBridge(), heard = [];
  const stop = bridge.subscribe(key => heard.push(key));
  assert.deepEqual(bridge.take('A'), [], 'nothing was offered yet');
  assert.equal(bridge.offer('A', 'first line'), true);
  assert.equal(bridge.offer('A', 'second line'), true);
  assert.equal(bridge.offer('B', 'another conversation'), true, 'each conversation has its own');
  assert.equal(bridge.offer('', 'text'), false, 'text of no conversation is not kept');
  assert.equal(bridge.offer('A', '   '), false, 'nothing is not text');
  assert.deepEqual(heard, ['A', 'A', 'B'], 'a panel that is already open hears each offer');
  assert.deepEqual(bridge.take('A'), ['first line', 'second line']);
  assert.deepEqual(bridge.take('A'), [], 'what was taken is not offered again');
  assert.deepEqual(bridge.take('B'), ['another conversation']);
  stop(); bridge.offer('A', 'after the panel closed'); assert.deepEqual(heard, ['A', 'A', 'B'], 'a closed panel is not told');
  assert.deepEqual(bridge.take('A'), ['after the panel closed'], 'but the text waits for it');
});

test('why a side chat could not be opened is said in words of the interface, and what is not known keeps what the Host said', () => {
  assert.equal(sideChatFailureText('side_chat_unstarted', t), '主对话还没有开始。');
  assert.equal(sideChatFailureText('fork_unsupported', t), '不支持。');
  assert.equal(sideChatFailureText('binding_mismatch', t), '没有远程对话。');
  assert.equal(sideChatFailureText('remote_transport_error', t, 'ssh: connect to host failed'), 'ssh: connect to host failed');
  assert.equal(sideChatFailureText(undefined, t), 'side.failed.other', 'with nothing to go on, the general words are used');
});

test('a transcript stays with its newest content only while its reader is at the end', () => {
  const viewport = { scrollHeight: 1000, scrollTop: 920, clientHeight: 80 };
  assert.equal(followsTail(viewport), true, 'at the end');
  viewport.scrollTop = 600;
  assert.equal(followsTail(viewport), false, 'the reader scrolled up to read');
  viewport.scrollTop = 912;
  assert.equal(followsTail(viewport), true, 'within a line of the end still counts as the end');
  assert.equal(followsTail(null), true, 'with nothing to scroll, the newest content is what is shown');
});
