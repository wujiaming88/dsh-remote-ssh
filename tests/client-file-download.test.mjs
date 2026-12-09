import test from 'node:test';
import assert from 'node:assert/strict';
import { writeDownload } from '../src/client/file-download.js';
import { TRANSFER_RECEIPT_BYTES } from '../lib/protocol.js';

// A download written into a file the person chose before a byte was asked for (src/client/file-download.js), with the browser
// stood in for: the file it gives the page to write to, and the answer its fetch gives. What is looked at is what reaches the
// file and when, what is said of how far it has got, and how the write ends in each case the Host, the connection, the disk or
// the person can bring about.

const bytes = text => new TextEncoder().encode(text);
const receipt = value => bytes(JSON.stringify(value).padEnd(TRANSFER_RECEIPT_BYTES - 1) + '\n');
const joined = parts => { const out = new Uint8Array(parts.reduce((size, part) => size + part.byteLength, 0)); let at = 0; for (const part of parts) { out.set(part, at); at += part.byteLength; } return out; };

// The file the person chose, as the browser holds it: what is written to it before it is put in place, and how the write ended.
// With `holds`, a write waits until the test lets it go, as on a slow disk; `fails` names the steps that fail with `fault`.
function chosen({ holds = false, fails = [], fault = Object.assign(new Error('The disk is full'), { name: 'QuotaExceededError' }) } = {}) {
  const failing = new Set([].concat(fails));
  const file = { parts: [], closed: false, abandoned: 0, created: 0, content: 'what was there', writing: null };
  let letGo; const gate = new Promise(resolve => { letGo = resolve; });
  file.letGo = letGo;
  const handle = { createWritable: async () => {
    file.created++;
    if (failing.has('create')) throw fault;
    return {
      write: async part => { file.writing?.(); if (holds) await gate; if (failing.has('write')) throw fault; file.parts.push(part.slice()); },
      close: async () => { if (failing.has('close')) throw fault; file.closed = true; file.content = joined(file.parts); },
      abort: async () => { file.abandoned++; if (failing.has('abort')) throw fault; },
    };
  } };
  return { file, handle };
}

// The answer as fetch gives it: the length the Host states — that of `parts`, or `length` when it is given, or none when null —
// and, as its body, the parts the Host sends one after another, each read only once the page asks for it. Once they are done
// the body ends, or fails with `error`. A request stopped through its signal fails from then on, as a browser's does — and a
// body that has failed cannot be cancelled but only rejected, as a browser's is.
function answer(parts, { length, error } = {}) {
  const stated = length === undefined ? parts.reduce((size, part) => size + part.byteLength, 0) : length;
  const state = { reads: 0, cancelled: 0 };
  let signal, failed = null;
  const body = { getReader() { let next = 0; return {
    async read() { state.reads++; if (signal?.aborted) throw failed = signal.reason; if (next < parts.length) return { value: parts[next++], done: false }; if (error) throw failed = error; return { done: true }; },
    async cancel() { state.cancelled++; if (failed) throw failed; },
  }; } };
  const response = { ok: true, status: 200, headers: { get: name => name === 'content-length' && stated !== null ? String(stated) : null }, body };
  return { state, response, fetch: async (url, init = {}) => { signal = init.signal; return response; } };
}
const download = (target, parts, options) => writeDownload('/remote-ssh/v3/session-download?path=plan.md&receipt=1', target.handle, { ...answer(parts, options?.answer), ...options });
// The promise of the first write being asked for, which a test waits for to look at the page while a part is being written.
const firstWrite = target => new Promise(resolve => { target.file.writing = resolve; });

const file = bytes('with two lines\n'.repeat(240));
const good = receipt({ ok: true, version: 'sha256:1' });
assert.equal(file.byteLength, 3600); assert.equal(good.byteLength, TRANSFER_RECEIPT_BYTES);

test('the file is written as it arrives, each byte once and in order, a part written before the next is read; the receipt is not written, and a good one puts the file in place', async () => {
  const parts = [file.subarray(0, 1000), file.subarray(1000), good];
  const target = chosen({ holds: true });
  const progress = [];
  const writing = firstWrite(target);
  const pending = download(target, parts, { onProgress: step => progress.push(step) });
  await writing;
  assert.deepEqual(progress, [], 'nothing is said of how far it has got before a byte is written');
  target.file.letGo();
  assert.deepEqual(await pending, { ok: true });
  assert.deepEqual([joined(target.file.parts), target.file.parts.map(part => part.byteLength)], [file, [488, 2600, 512]], 'each byte once, in order; the last bytes held are written only once those after them show they are not the receipt\u2019s');
  assert.deepEqual([target.file.closed, target.file.abandoned, target.file.content], [true, 0, file], 'closed, which puts the file in place; nothing abandoned');
  assert.deepEqual(progress, [[488, 3600], [3088, 3600], [3600, 3600]].map(([loaded, total]) => ({ loaded, total })), 'how far it has got is the bytes written, against the size the Host stated, which leaves the receipt out');
  // The parts are read one at a time: the second only once the first has been written, the third only once the second has.
  const counted = chosen({ holds: true });
  const host = answer(parts);
  const started = firstWrite(counted);
  const reading = writeDownload('/file', counted.handle, host);
  await started;
  assert.deepEqual([host.state.reads, counted.file.parts.length], [1, 0], 'the first part is being written; the second is not read before that is done');
  counted.file.letGo();
  await reading;
  assert.equal(host.state.reads, 4, 'the three parts, then the end: each asked for only once the part before it has been written');
});

test('the receipt is left out alike when it comes in a part of its own and when it comes in the same part as the end of the file', async () => {
  const target = chosen();
  const progress = [];
  const result = await download(target, [file.subarray(0, 2000), joined([file.subarray(2000), good])], { onProgress: step => progress.push(step) });
  assert.deepEqual([result, joined(target.file.parts), target.file.parts.map(part => part.byteLength)], [{ ok: true }, file, [1488, 2112]]);
  assert.deepEqual(progress.map(step => step.loaded), [1488, 3600]);
});

test('without a stated length, how far the file has got is not numbered, and the receipt alone decides', async () => {
  const progress = [];
  const target = chosen();
  const result = await download(target, [file, good], { answer: { length: null }, onProgress: step => progress.push(step) });
  assert.deepEqual([result, target.file.closed, joined(target.file.parts)], [{ ok: true }, true, file]);
  assert.deepEqual(progress, [{ loaded: 3088, total: null }, { loaded: 3600, total: null }]);
});

test('an empty file is put in place with nothing written to it', async () => {
  const progress = [];
  const target = chosen();
  const result = await download(target, [good], { onProgress: step => progress.push(step) });
  assert.deepEqual([result, progress, target.file.closed, target.file.content], [{ ok: true }, [], true, new Uint8Array(0)]);
});

test('the write is abandoned, and nothing put in place, when the receipt does not verify the transfer: its word is given, or none when it gave none', async () => {
  const target = chosen();
  const result = await download(target, [file, receipt({ ok: false, code: 'transfer_mismatch', error: 'The file did not arrive intact' })]);
  assert.deepEqual([result, target.file.closed, target.file.abandoned, target.file.content], [{ ok: false, code: 'unverified', error: 'The file did not arrive intact' }, false, 1, 'what was there']);
  const quiet = chosen();
  assert.deepEqual(await download(quiet, [file, receipt({ ok: false })]), { ok: false, code: 'unverified', error: undefined });
});

test('an answer whose last bytes are no receipt is not taken for a checked file', async () => {
  const target = chosen();
  const result = await download(target, [file], { answer: { length: null } });
  assert.deepEqual([result, target.file.abandoned, target.file.closed, target.file.content], [{ ok: false, code: 'unverified', error: undefined }, 1, false, 'what was there']);
  // A receipt is the Host's fixed number of bytes: an answer shorter than that, with no length stated, is no receipt whatever it says.
  const short = chosen();
  assert.deepEqual(await download(short, [bytes('{"ok":true}')], { answer: { length: null } }), { ok: false, code: 'unverified', error: undefined });
  assert.deepEqual([short.file.closed, short.file.content], [false, 'what was there']);
});

test('an answer that ends, or breaks, before all the length the Host stated has arrived abandons the write and is said as interrupted, as is a request that fails before any answer', async () => {
  // Ended without an error of its own, with fewer bytes than the Host said it would send.
  const ended = chosen();
  const result = await download(ended, [file.subarray(0, 1000)], { answer: { length: file.byteLength + TRANSFER_RECEIPT_BYTES } });
  assert.deepEqual([result, ended.file.abandoned, ended.file.closed, ended.file.content], [{ ok: false, code: 'interrupted' }, 1, false, 'what was there']);
  // Broken on the way.
  const broken = chosen();
  const result2 = await download(broken, [file], { answer: { error: new TypeError('network error') } });
  assert.deepEqual([result2, broken.file.abandoned, broken.file.closed], [{ ok: false, code: 'interrupted' }, 1, false]);
  // No answer at all.
  const unanswered = chosen();
  const result3 = await writeDownload('/file', unanswered.handle, { fetch: async () => { throw new TypeError('Failed to fetch'); } });
  assert.deepEqual([result3, unanswered.file.created], [{ ok: false, code: 'interrupted' }, 0]);
});

test('stopping the transfer through its signal abandons the write and reads no further', async () => {
  const target = chosen({ holds: true });
  const host = answer([file.subarray(0, 1000), file.subarray(1000), good]);
  const controller = new AbortController();
  const writing = firstWrite(target);
  const pending = writeDownload('/file', target.handle, { ...host, signal: controller.signal });
  await writing;
  controller.abort();
  target.file.letGo();
  assert.deepEqual([await pending, host.state.reads, target.file.abandoned, target.file.closed, target.file.content], [{ ok: false, code: 'cancelled' }, 2, 1, false, 'what was there'], 'the part being written is not kept, and nothing more is read');
  // Stopped before any answer has come.
  const result = await writeDownload('/file', chosen().handle, { fetch: async (url, { signal }) => { signal.throwIfAborted(); return new Promise(() => {}); }, signal: AbortSignal.abort() });
  assert.deepEqual(result, { ok: false, code: 'cancelled' });
});

test('a refusal before any byte writes nothing and carries the Host\u2019s word \u2014 or none when it gave none', async () => {
  const target = chosen();
  const result = await writeDownload('/file', target.handle, { fetch: async () => ({ ok: false, status: 400, json: async () => ({ ok: false, error: { code: 'file_io_error', message: 'No such file or directory' } }) }) });
  assert.deepEqual([result, target.file.created], [{ ok: false, code: 'refused', error: 'No such file or directory' }, 0], 'the chosen file is not even opened for writing');
  const result2 = await writeDownload('/file', chosen().handle, { fetch: async () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token <'); } }) });
  assert.deepEqual(result2, { ok: false, code: 'refused', error: '' });
});

test('a file that cannot be created, written or closed is said with what the browser said of it, and the write is abandoned \u2014 also when abandoning it fails', async () => {
  const said = { ok: false, code: 'unavailable', error: 'QuotaExceededError: The disk is full' };
  const uncreated = chosen({ fails: 'create' });
  assert.deepEqual([await download(uncreated, [file]), uncreated.file.parts.length], [said, 0]);
  const unwritten = chosen({ fails: 'write' });
  const host = answer([file, good]);
  const result = await writeDownload('/file', unwritten.handle, host);
  assert.deepEqual([result, unwritten.file.abandoned, unwritten.file.closed, host.state.cancelled], [said, 1, false, 1], 'the rest of the answer is no longer read');
  const unclosed = chosen({ fails: 'close' });
  const result2 = await download(unclosed, [file, good]);
  assert.deepEqual([result2, unclosed.file.abandoned, unclosed.file.closed], [said, 1, false]);
  // Abandoning a write that has failed may fail too: the outcome is still given, and nothing is left waiting.
  const unstopped = chosen({ fails: ['close', 'abort'] });
  assert.deepEqual(await download(unstopped, [file, good]), said);
  assert.equal(unstopped.file.abandoned, 1);
});
