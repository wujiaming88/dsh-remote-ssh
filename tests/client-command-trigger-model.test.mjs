// The slash token under the caret: adapted from DSH's own input trigger
// (dsh-client-ui-input-trigger/src/core/detect.ts). The boundary rules are the native ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickSlashCommand, slashCommandAt } from '../src/client/command-trigger-model.js';

const atEnd = value => slashCommandAt(value, value.length);

test('a slash opens at the start, after whitespace and after punctuation, never after a word', () => {
  assert.deepEqual(atEnd('/'), { start: 0, query: '' });
  assert.deepEqual(atEnd('/plan'), { start: 0, query: 'plan' });
  assert.deepEqual(atEnd('see /pl'), { start: 4, query: 'pl' });
  assert.deepEqual(atEnd('line1\n/co'), { start: 6, query: 'co' });
  assert.deepEqual(atEnd('a\t/b'), { start: 2, query: 'b' });
  assert.deepEqual(atEnd('see\u3000/plan'), { start: 4, query: 'plan' });
  assert.deepEqual(atEnd('你好 /pl'), { start: 3, query: 'pl' });
  assert.deepEqual(atEnd('你好，/pl'), { start: 3, query: 'pl' });
  assert.deepEqual(atEnd('see (/pl'), { start: 5, query: 'pl' });
  assert.deepEqual(atEnd('note: /plan'), { start: 6, query: 'plan' });
  for (const value of ['你好/', 'hello/plan', 'foo_bar/plan', '12/plan', 'see a/b/c'])
    assert.equal(atEnd(value), null, JSON.stringify(value));
});

test('a slash in a URL stays dead, including after the scheme colon and after another slash', () => {
  for (const value of ['see https://example.com/foo', 'see https:/path', 'http://host/path'])
    assert.equal(atEnd(value), null, JSON.stringify(value));
});

test('the token is read up to the caret, not the end of the draft', () => {
  const value = 'see /pl more';
  assert.deepEqual(slashCommandAt(value, 7), { start: 4, query: 'pl' });
  assert.deepEqual(slashCommandAt(value, 5), { start: 4, query: '' });
  assert.equal(slashCommandAt(value, 4), null, 'the caret before the slash is not in a token');
  assert.equal(slashCommandAt(value, 0), null);
  assert.equal(slashCommandAt(value, 8), null, 'the space ends the token');
  assert.equal(slashCommandAt(value, value.length), null, 'and the text after it is outside the token');
});

test('no caret and an odd caret read to the end; non-string input has no token', () => {
  for (const caret of [undefined, null, -1, 99, 2.5])
    assert.deepEqual(slashCommandAt('see /pl', caret), { start: 4, query: 'pl' }, String(caret));
  assert.equal(slashCommandAt('see /pl', 0), null);
  for (const value of [undefined, null, 7, {}, []]) assert.equal(slashCommandAt(value), null);
});

test('picking replaces only the token up to the caret and returns the new caret', () => {
  assert.deepEqual(pickSlashCommand('/rev', 5, '/review '), { value: '/review ', caret: 8 });
  assert.deepEqual(pickSlashCommand('see /pl more', 7, '/plan '), { value: 'see /plan  more', caret: 10 });
  const value = 'first\nsee /pl\nlast', caret = value.indexOf('/pl') + 3;
  assert.deepEqual(pickSlashCommand(value, caret, '/plan '), { value: 'first\nsee /plan \nlast', caret: value.indexOf('/pl') + 6 });
  assert.deepEqual(pickSlashCommand('/rev', 4), { value: '', caret: 0 }, 'without replacement text the token is taken out');
  for (const args of [['see /pl more', 4, '/plan '], ['plain', 5, '/x '], ['你好/', 6, '/plan ']])
    assert.equal(pickSlashCommand(...args), null, JSON.stringify(args));
  for (const value of [null, undefined, 7]) assert.equal(pickSlashCommand(value, 0, '/x '), null);
});
