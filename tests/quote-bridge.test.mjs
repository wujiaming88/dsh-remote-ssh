import test from 'node:test';
import assert from 'node:assert/strict';
import {insertQuoteIntoDraft,installQuoteBridge,quoteMarkdown} from '../src/client/quote-bridge.js';

test('quote text becomes ordinary Markdown blockquote lines', () => {
  assert.equal(quoteMarkdown('one\r\ntwo  \n'), '> one\n> two');
  assert.equal(quoteMarkdown('  leading\n\nlast'), '>   leading\n> \n> last');
  assert.equal(quoteMarkdown(' \n\t'), null);
});

test('quote inserts at the caret or replaces the selected span', () => {
  assert.deepEqual(insertQuoteIntoDraft('hello world','quoted',6,6), {draft:'hello \n> quoted\n\nworld',caret:17});
  assert.deepEqual(insertQuoteIntoDraft('hello world','quoted',0,5), {draft:'> quoted\n\n world',caret:10});
  assert.deepEqual(insertQuoteIntoDraft('', 'quoted', 0, 0), {draft:'> quoted\n\n',caret:10});
  assert.equal(insertQuoteIntoDraft('draft','   ',0,0), null);
  assert.equal(insertQuoteIntoDraft('draft',null,0,0), null);
});

test('bridge replaces insertQuote until disposed and preserves other calls', () => {
  const calls=[];
  const inputActions={insertQuote(text){calls.push(['native',text]);return false;}};
  const dispose=installQuoteBridge(inputActions,text=>{calls.push(['remote',text]);return true;});
  assert.equal(inputActions.insertQuote('x'),true);
  assert.deepEqual(calls,[['remote','x']]);
  dispose();
  assert.equal(inputActions.insertQuote('y'),false);
  assert.deepEqual(calls,[['remote','x'],['native','y']]);
});

test('bridge falls back for empty text and cannot break an immutable action face', () => {
  const calls=[];
  const inputActions={insertQuote(text){calls.push(text);return false;}};
  const dispose=installQuoteBridge(inputActions,()=>undefined);
  assert.equal(inputActions.insertQuote('fallback'),false);
  assert.deepEqual(calls,['fallback']);
  dispose();
  const frozen=Object.freeze({insertQuote(){return true;}});
  assert.doesNotThrow(()=>installQuoteBridge(frozen,()=>true)());
  assert.equal(frozen.insertQuote('x'),true);
});
import {makeQuote} from '../src/client/quote-bridge.js';
test('quote summaries are compact and nonblank text becomes an atomic quote', () => {
  const quote = makeQuote('  composer 或命令\n  second line  ');
  assert.equal(quote.text, 'composer 或命令\n  second line');
  assert.equal(quote.summary, 'composer 或命令 second line');
  assert.match(quote.id, /\S+/);
  assert.equal(makeQuote('  \n '), null);
});
import {quotedParts} from '../src/client/quote-bridge.js';
test('the quoted lines of a message are told apart from what the user wrote, in order', () => {
  assert.deepEqual(quotedParts('> first line\n> second line\n\n这是什么意思'), [
    { quoted: true, text: 'first line\nsecond line' }, { quoted: false, text: '这是什么意思' }]);
  assert.deepEqual(quotedParts('> 一\n\nbetween\n\n> 二\n\nlast'), [
    { quoted: true, text: '一' }, { quoted: false, text: 'between' }, { quoted: true, text: '二' }, { quoted: false, text: 'last' }]);
  assert.deepEqual(quotedParts('> only a quote\n'), [{ quoted: true, text: 'only a quote' }], 'nothing follows the quote');
  assert.deepEqual(quotedParts('a > b is not a quote\n\n>  but this is'), [{ quoted: false, text: 'a > b is not a quote' }, { quoted: true, text: ' but this is' }],
    'a mark starts a quoted line only at its beginning, and only one space after it is the mark');
});
test('a message that quotes nothing is one part, as it was written', () => {
  assert.deepEqual(quotedParts('  kept as written\n\n\nwith its blank lines  '), [{ quoted: false, text: '  kept as written\n\n\nwith its blank lines  ' }]);
  assert.deepEqual(quotedParts('a\r\nb\r\nc'), [{ quoted: false, text: 'a\nb\nc' }], 'line ends of either kind');
  for (const empty of ['', '   ', null, undefined]) assert.deepEqual(quotedParts(empty), []);
});

