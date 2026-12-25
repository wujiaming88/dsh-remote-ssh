import test from 'node:test';
import assert from 'node:assert/strict';
import {Blob, File} from 'node:buffer';
import {readFileSync} from 'node:fs';
import {parse} from 'acorn';
import {transform} from 'esbuild';
import {prepareFileAttachments, MAX_ATTACHMENTS, MAX_TEXT_BYTES, MAX_IMAGE_BYTES, MAX_FILE_BYTES, MAX_BINARY_BYTES} from '../src/client/file-intake.js';
import en from '../src/client/en.js';
import zh from '../src/client/zh.js';

const capabilities = {promptCapabilities: {image: true}};
const makeFile = (name, type = '', parts = ['content']) => new File(parts, name, {type});
const prepare = (files, existing = [], caps = capabilities, options) => prepareFileAttachments(files, existing, caps, options);
const rejectsCode = (promise, code) => assert.rejects(promise, error => error instanceof Error && error.code === code);
const read = name => readFileSync(new URL('../src/client/' + name, import.meta.url), 'utf8');
const binary64 = makeFile('large.zip', 'application/zip', [new Uint8Array(MAX_FILE_BYTES)]);
const noRead = file => {
  for (const method of ['arrayBuffer', 'text', 'stream']) Object.defineProperty(file, method, {value() { throw new Error('Binary content must not be read'); }});
  return file;
};

test('mixed ZIP, PDF, Office, SVG and empty MIME are opaque upload attachments', async () => {
  const files = [
    makeFile('archive.zip', 'application/zip'),
    makeFile('document.pdf', 'application/pdf'),
    makeFile('report.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
    makeFile('sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    makeFile('slides.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'),
    makeFile('drawing.svg', 'image/svg+xml', ['<svg></svg>']),
    makeFile('unknown.bin'),
  ].map(noRead);
  let n = 0;
  const attachments = await prepare(files, [], {}, {makeId: () => `upload-${++n}`});
  assert.equal(attachments.length, files.length);
  attachments.forEach((attachment, index) => {
    assert.deepEqual(attachment, {id: `upload-${index + 1}`, uploadId: `upload-${index + 1}`, type: 'file_upload', name: files[index].name,
      mimeType: files[index].type || 'application/octet-stream', size: files[index].size, file: files[index]});
    assert.equal(attachment.data, undefined);
    assert.equal(attachment.text, undefined);
    assert.equal(attachment.path, undefined);
  });
});

test('real unnamed Blob and zero-byte File are valid without content reads', async () => {
  const blob = noRead(new Blob([], {type: 'application/octet-stream'}));
  const empty = noRead(makeFile('empty.zip', '', []));
  const result = await prepare([blob, empty], [], {});
  assert.equal(result[0].file, blob);
  assert.equal(result[0].name, 'attachment');
  assert.equal(result[1].file, empty);
  assert.equal(result[1].size, 0);
});

test('64 MiB is inclusive and 64 MiB plus one byte is rejected', async () => {
  const [attachment] = await prepare([binary64]);
  assert.equal(attachment.size, MAX_FILE_BYTES);
  const oversized = noRead(makeFile('large.zip', 'application/zip', [binary64, new Uint8Array(1)]));
  await rejectsCode(prepare([oversized]), 'attachmentFileTooLarge');
});

test('256 MiB binary total includes existing uploads and has an inclusive boundary', async () => {
  assert.equal(MAX_BINARY_BYTES, 4 * MAX_FILE_BYTES);
  const result = await prepare([binary64, binary64, binary64, binary64]);
  assert.equal(result.length, 4);
  await rejectsCode(prepare([makeFile('one.bin', '', ['a'])], result), 'attachmentBatchTooLarge');
  await rejectsCode(prepare([binary64, binary64, binary64, binary64, makeFile('one.bin', '', ['a'])]), 'attachmentBatchTooLarge');
  assert.equal((await prepare([makeFile('empty.bin', '', [])], result)).length, 1);
});

test('all attachment kinds count towards the inclusive 16-attachment limit before reads', async () => {
  const existing = [{id: 'remote', path: 'remote.txt'}, {id: 'text', text: 'hello'}, {id: 'image', type: 'image', data: 'YQ=='}];
  const files = Array.from({length: MAX_ATTACHMENTS - existing.length}, () => makeFile('same.zip'));
  const result = await prepare(files, existing);
  assert.equal(result.length, 13);
  await rejectsCode(prepare([...files, noRead(makeFile('unread.txt', 'text/plain'))], existing), 'attachmentCountExceeded');
});

test('invalid entries and directory metadata are rejected, not converted into empty files', async () => {
  const spoof = {name: 'fake.zip', type: '', size: 0, arrayBuffer() {}, text() {}, slice() {}};
  for (const entry of [null, {}, spoof, {kind: 'directory'}, {isDirectory: true}, makeFile('folder', 'inode/directory'), makeFile('folder', 'application/x-directory')]) {
    await rejectsCode(prepare([entry]), 'attachmentInvalidFile');
  }
  const directory = makeFile('folder');
  Object.defineProperty(directory, 'isDirectory', {value: true});
  await rejectsCode(prepare([directory]), 'attachmentInvalidFile');
  await rejectsCode(prepare([makeFile('')]), 'attachmentInvalidFile');
});

test('same names get distinct IDs and uploadIds; names are never interpreted as paths', async () => {
  const file = makeFile('../a folder/同名.zip', 'application/zip');
  const existing = Object.freeze([{id: 'old', text: 'old'}]);
  const result = await prepare([file, file], existing);
  assert.notEqual(result[0].id, result[1].id);
  for (const attachment of result) {
    assert.equal(attachment.id, attachment.uploadId);
    assert.equal(attachment.name, file.name);
    assert.equal(attachment.path, undefined);
  }
  assert.equal(existing.length, 1);
  assert.equal(result.length, 2);
});

test('text MIME and every existing extension retain the text-only wire shape', async () => {
  const suffixes = ['md', 'txt', 'json', 'yaml', 'yml', 'csv', 'js', 'mjs', 'cjs', 'jsx', 'mjsx', 'cjsx', 'ts', 'tsx', 'py', 'go', 'rs', 'java', 'sh', 'sql', 'css', 'html'];
  for (const suffix of suffixes) {
    const [attachment] = await prepare([makeFile(`file.${suffix.toUpperCase()}`, '', ['hello 世界'])], [], {}, {makeId: () => 'id'});
    assert.deepEqual(attachment, {id: 'id', name: `file.${suffix.toUpperCase()}`, mimeType: 'text/plain', text: 'hello 世界'});
  }
  const [attachment] = await prepare([makeFile('arbitrary.data', 'text/custom', ['\u0000normal text'])]);
  assert.equal(attachment.text, '\u0000normal text');
  assert.equal(attachment.mimeType, 'text/custom');
});

test('a text-like file is pasted while the text fits, and attached as a file beyond it — never rejected for its size alone', async () => {
  const full = makeFile('full.txt', 'text/plain', ['a'.repeat(MAX_TEXT_BYTES)]);
  const result = await prepare([full]);
  assert.equal(result[0].text.length, MAX_TEXT_BYTES);
  // The budget is full: one more byte of text is read (three bytes of room are
  // always looked at, for a byte order mark), found over, and goes as a file.
  const [extra] = await prepare([makeFile('extra.txt', 'text/plain', ['a'])], result);
  assert.deepEqual([extra.type, extra.name, extra.mimeType, extra.size, extra.uploadId], ['file_upload', 'extra.txt', 'text/plain', 1, extra.id]);
  assert.equal(extra.text, undefined);
  // Too big to paste on its own: 20 MB is a file, as any other, and the agent reads it with its tools.
  const twenty = noRead(makeFile('app.log', 'text/plain', [new Uint8Array(20 * 1024 * 1024)]));
  const [big] = await prepare([twenty]);
  assert.deepEqual([big.type, big.name, big.size, big.file], ['file_upload', 'app.log', 20 * 1024 * 1024, twenty]);
  // In the order chosen: the first fits, the next does not.
  const pair = await prepare([makeFile('a.txt', '', ['a'.repeat(MAX_TEXT_BYTES - 10)]), noRead(makeFile('b.txt', '', ['b'.repeat(20)]))]);
  assert.deepEqual(pair.map(attachment => attachment.type === 'file_upload' ? 'file' : 'text'), ['text', 'file']);
  // Text already in the message counts.
  const existing = [{id: 'text', text: 'a'.repeat(MAX_TEXT_BYTES - 2)}];
  const [unicode] = await prepare([makeFile('unicode.txt', '', ['世'])], existing);
  assert.deepEqual([unicode.type, unicode.size], ['file_upload', 3], 'three bytes of text into two bytes of room: read, found over, attached as a file');
  assert.equal((await prepare([makeFile('ascii.txt', '', ['aa'])], existing))[0].text, 'aa');
});

test('text aggregate preserves the original BOM-decoding behavior', async () => {
  const half = 'a'.repeat(MAX_TEXT_BYTES / 2);
  const files = [makeFile('a.txt', '', ['\uFEFF', half]), makeFile('b.txt', '', ['\uFEFF', half])];
  const result = await prepare(files);
  assert.equal(result[0].text, half);
  assert.equal(result[1].text, half);
});

test('what decoding expands is checked on what was read, and goes as a file', async () => {
  const file = makeFile('malformed.txt', 'text/plain', [new Uint8Array([255])]);
  const [attachment] = await prepare([file], [{id: 'text', text: 'a'.repeat(MAX_TEXT_BYTES - 2)}]);
  assert.deepEqual([attachment.type, attachment.size, attachment.file], ['file_upload', 1, file]);
});

test('a file that went as a file is reported as such, and nothing is reported of a batch that failed', async () => {
  const full = [{id: 'text', text: 'a'.repeat(MAX_TEXT_BYTES - 10)}];
  const reported = [];
  // `.log` is not a text kind here (a browser may call it text/plain): `big.txt` is.
  const added = await prepare([makeFile('a.txt', '', ['aaaaaaaaaa']), noRead(makeFile('big.txt', '', ['b'.repeat(40)]))], full, capabilities, {pastedAsFile: item => reported.push(item.name)});
  assert.deepEqual(added.map(attachment => attachment.type === 'file_upload' ? 'file' : 'text'), ['text', 'file']);
  assert.deepEqual(reported, ['big.txt']);
  reported.length = 0;
  const broken = makeFile('broken.txt', 'text/plain');
  Object.defineProperty(broken, 'text', {value: async () => { throw new Error('disk failed'); }});
  await rejectsCode(prepare([noRead(makeFile('big.txt', '', ['b'.repeat(40)])), broken], full, capabilities, {pastedAsFile: item => reported.push(item.name)}), 'attachmentReadFailed');
  assert.deepEqual(reported, [], 'the first had gone as a file before the second failed to read; nothing is said of a batch that was not added');
  assert.deepEqual(await prepare([makeFile('a.txt', '', ['a'])], [], capabilities, {pastedAsFile: item => reported.push(item.name)}).then(() => reported), []);
});

test('a text-like file pasted as a file counts towards what a message can upload', async () => {
  assert.equal(MAX_BINARY_BYTES, 4 * MAX_FILE_BYTES);
  const uploads = Array.from({length: 4}, (_, index) => ({id: 'u' + index, type: 'file_upload', size: MAX_FILE_BYTES}));
  // one byte past what can be pasted: read, found over, a file — and one too many
  const log = makeFile('app.log', 'text/plain', ['l'.repeat(MAX_TEXT_BYTES + 1)]);
  await assert.rejects(prepare([log], uploads), error => error.code === 'attachmentBatchTooLarge' && error.details.size === MAX_BINARY_BYTES + MAX_TEXT_BYTES + 1);
});

test('a size failure carries the file, its size and the limit, and no file is read to learn it', async () => {
  const huge = noRead(makeFile('huge.log', 'text/plain', [binary64, new Uint8Array(1)]));
  await assert.rejects(prepare([huge]), error => error.code === 'attachmentFileTooLarge' && error.details.name === 'huge.log' && error.details.size === MAX_FILE_BYTES + 1 && error.details.limit === MAX_FILE_BYTES);
  const image = {id: 'image', type: 'image', data: Buffer.from(new Uint8Array(MAX_IMAGE_BYTES)).toString('base64')};
  await assert.rejects(prepare([makeFile('one.png', 'image/png', ['a'])], [image]), error => error.code === 'attachmentImageTooLarge' && error.details.size === MAX_IMAGE_BYTES + 1 && error.details.limit === MAX_IMAGE_BYTES);
  const upload = {id: 'u', type: 'file_upload', size: MAX_BINARY_BYTES};
  await assert.rejects(prepare([makeFile('one.bin', '', ['a'])], [upload]), error => error.code === 'attachmentBatchTooLarge' && error.details.size === MAX_BINARY_BYTES + 1 && error.details.limit === MAX_BINARY_BYTES);
  await assert.rejects(prepare([noRead(makeFile('a.zip')), noRead(makeFile('b.zip'))], [{id: 'x'}, {id: 'y'}, {id: 'z'}, ...Array.from({length: 13}, (_, i) => ({id: 'e' + i}))]),
    error => error.code === 'attachmentCountExceeded' && error.details === undefined);
});

test('PNG JPEG WebP GIF preserve their exact base64 data and image wire shape', async () => {
  const bytes = new Uint8Array([0, 1, 127, 128, 255]);
  for (const mimeType of ['image/png', 'image/jpeg', 'image/webp', 'image/gif']) {
    const [attachment] = await prepare([makeFile('image', mimeType, [bytes])], [], capabilities, {makeId: () => 'image'});
    assert.deepEqual(attachment, {id: 'image', type: 'image', name: 'image', mimeType, data: Buffer.from(bytes).toString('base64')});
  }
  const [otherImage] = await prepare([noRead(makeFile('image.avif', 'image/avif'))], [], {});
  assert.equal(otherImage.type, 'file_upload');
});

test('image capability is required before content is read', async () => {
  for (const caps of [{}, {promptCapabilities: {image: false}}, null]) {
    await rejectsCode(prepare([noRead(makeFile('image.png', 'image/png'))], [], caps), 'attachmentUnsupported');
  }
});

test('50 MiB image total is inclusive and includes existing base64 data', async () => {
  const full = makeFile('image.png', 'image/png', [new Uint8Array(MAX_IMAGE_BYTES)]);
  const result = await prepare([full]);
  assert.equal(Buffer.from(result[0].data, 'base64').length, MAX_IMAGE_BYTES);
  await rejectsCode(prepare([makeFile('one.png', 'image/png', ['a'])], result), 'attachmentImageTooLarge');
  await rejectsCode(prepare([makeFile('large.png', 'image/png', [full, 'a'])]), 'attachmentImageTooLarge');
  await rejectsCode(prepare([noRead(makeFile('full.png', 'image/png', [full])), makeFile('extra.gif', 'image/gif', ['a'])]), 'attachmentImageTooLarge');
});

test('the 2,123,414-byte image batch from the owner’s screenshot is accepted', async () => {
  const bytes = 2_123_414;
  const [attachment] = await prepare([makeFile('shot.png', 'image/png', [new Uint8Array(bytes)])]);
  assert.equal(attachment.type, 'image');
  assert.equal(Buffer.from(attachment.data, 'base64').length, bytes);
});

test('mixed text, image and binary budgets remain independent', async () => {
  const files = [makeFile('full.txt', '', ['a'.repeat(MAX_TEXT_BYTES)]), makeFile('full.png', 'image/png', [new Uint8Array(MAX_IMAGE_BYTES)]), binary64];
  const result = await prepare(files);
  assert.equal(result.length, 3);
  assert.equal(result[2].file, binary64);
});

test('a failing batch returns no partial attachments, allocates no IDs and preserves the existing draft', async () => {
  const existing = Object.freeze([Object.freeze({id: 'old', text: 'draft'})]);
  let ids = 0;
  const options = {makeId: () => `new-${++ids}`};
  const broken = makeFile('broken.txt', 'text/plain');
  Object.defineProperty(broken, 'text', {value: async () => { throw new Error('disk failed'); }});
  await rejectsCode(prepare([makeFile('good.zip'), makeFile('good.txt'), broken], existing, capabilities, options), 'attachmentReadFailed');
  assert.equal(ids, 0);
  assert.deepEqual(existing, [{id: 'old', text: 'draft'}]);
  await rejectsCode(prepare([noRead(makeFile('good.txt')), makeFile('invalid.zip', '', [binary64, 'a'])], existing), 'attachmentFileTooLarge');
});

test('all stable intake codes and upload feedback have English and Chinese labels', () => {
  // No code for text over the pasted budget: that is not a failure, it is a file.
  const codes = ['attachmentInvalidFile', 'attachmentCountExceeded', 'attachmentImageTooLarge', 'attachmentUnsupported', 'attachmentFileTooLarge', 'attachmentBatchTooLarge', 'attachmentReadFailed'];
  const labels = ['fileUploadPending', 'fileUploadUploading', 'fileUploadUploaded', 'fileUploadFailed', 'fileUploadHint', 'attachmentUploadedInstead', 'attachmentUploadedInsteadMany'];
  for (const locale of [en, zh]) for (const code of [...codes, ...labels]) assert.ok(locale[`acp.${code}`], code);
  for (const locale of [en, zh]) {
    for (const code of ['attachmentTooLarge', 'attachmentTextTooLarge']) assert.equal(locale[`acp.${code}`], undefined, 'a limit that no longer fails has no message: ' + code);
    // A size message says which file, how much, and how much was allowed.
    assert.match(locale['acp.attachmentFileTooLarge'], /\{name\}/); assert.match(locale['acp.attachmentBatchTooLarge'], /\{size\}.*\{limit\}/);
    assert.match(locale['acp.attachmentImageTooLarge'], /\{size\}.*\{limit\}/); assert.match(locale['acp.attachmentUploadedInstead'], /\{name\}.*\{size\}.*\{limit\}/);
    assert.match(locale['acp.attachmentUploadedInsteadMany'], /\{count\}.*\{size\}.*\{limit\}/);
  }
  assert.match(en['acp.fileUploadHint'], /does not delete/);
  assert.match(zh['acp.fileUploadHint'], /不会删除/);
});

test('upload cards reuse native icons/state indicators with stable identity and no fake progress or local preview', async () => {
  const source = read('attachments.js'), css = read('attachments.css');
  parse(source, {ecmaVersion: 'latest', sourceType: 'module'});
  assert.match(source, /AttachmentList\(\{attachments,uploads=\{\}/);
  assert.match(source, /upload:uploads\[file.uploadId\]/);
  const view = read('native-attachment-view.js'), model = read('native-attachment-model.js');
  assert.match(view, /h\(ui.FileTypeIcon/);
  assert.match(view, /state==='uploading'\?h\('span',\{className:'rssh-native-file-spinner'\}/);
  assert.match(source, /h\(NativeFileCard,\{\.\.\.view,disabled:sending/);
  assert.match(model, /fileUploadHint/);
  assert.match(view, /role:state==='ready'\?undefined:'status'/);
  assert.match(read('native-attachment-view.css'), /padding: 0 12px/);
  assert.doesNotMatch(source, /progress:|onRetry:/);
  assert.equal((await transform(css, {loader: 'css'})).warnings.length, 0);
  const ast = parse(source, {ecmaVersion: 'latest', sourceType: 'module'});
  const node = ast.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === 'FileAttachment');
  assert.doesNotMatch(source.slice(node.start, node.end), /onClick|preview|percent|progressbar|fetch\(/i);
  assert.doesNotMatch(read('file-intake.js'), /fetch\(|FileReader|localStorage|sessionStorage/);
});

test('the composer reports which text files went as files, and nothing of a batch that failed', async () => {
  const {ComposerSession} = await import('../src/client/composer-session.js');
  const composer = new ComposerSession('session', null);
  const big = noRead(makeFile('big.log', 'text/plain', [new Uint8Array(20 * 1024 * 1024)]));
  assert.deepEqual(await composer.receiveFiles([makeFile('a.txt', '', ['hello']), big], capabilities), [{name: 'big.log', size: 20 * 1024 * 1024}]);
  assert.deepEqual(composer.getSnapshot().attachments.map(attachment => attachment.type === 'file_upload' ? 'file' : 'text'), ['text', 'file']);
  assert.deepEqual(await composer.receiveFiles([makeFile('b.txt', '', ['hi'])], capabilities), [], 'nothing to say of a batch that all fitted');
  const before = composer.getSnapshot().attachments;
  const broken = makeFile('broken.txt', 'text/plain');
  Object.defineProperty(broken, 'text', {value: async () => { throw new Error('disk failed'); }});
  await assert.rejects(composer.receiveFiles([broken, noRead(makeFile('big.log', '', ['x'.repeat(50)]))], capabilities, failure => 'said: ' + failure.code), error => error.code === 'attachmentReadFailed');
  assert.deepEqual(composer.getSnapshot().attachments, before, 'nothing added');
  assert.equal(composer.getSnapshot().error, 'said: attachmentReadFailed', 'the reason is kept for the view, in its words');
  // A size failure arrives with what the message needs, and nothing is read to learn it.
  await assert.rejects(composer.receiveFiles([noRead(makeFile('huge.log', 'text/plain', [binary64, new Uint8Array(1)]))], capabilities,
    failure => [failure.code, failure.details.name, failure.details.size, failure.details.limit].join(' ')), error => error.code === 'attachmentFileTooLarge');
  assert.equal(composer.getSnapshot().error, `attachmentFileTooLarge huge.log ${MAX_FILE_BYTES + 1} ${MAX_FILE_BYTES}`);
});

test('the pane words a failure with what it carries, says which files went as files, and forgets it with the next change', () => {
  const chat = read('chat.js');
  assert.match(chat,/failure=>t\(`acp\.\$\{failure\.code\}`,sized\(failure\.details\)\)/,'a failure is worded with its file, its size and the limit');
  assert.match(chat,/setError\(''\);setIntakeNotice\(''\);\n    try \{setIntakeNotice\(intakeNoticeText\(await composer\.receiveFiles\(/,'a new selection replaces whatever was said before it');
  assert.match(chat,/t\(asFile\.length===1\?'acp\.attachmentUploadedInstead':'acp\.attachmentUploadedInsteadMany',\{/,'one file is named; more are counted');
  assert.match(chat,/setError\(''\); setIntakeNotice\(''\); scroll\.latest\(\);/,'and sending forgets it');
  assert.match(chat,/if\(!composer\.getSnapshot\(\)\.sending\)\{setIntakeNotice\(''\);setAttachments\(/,'and so does removing an attachment');
  // Said by the app's own notice (`say`: ctx.contextMenus.notify through the pane), not as a line standing over the composer.
  assert.match(chat,/if \(attachments\.length >= 16\) \{ say\(t\('acp\.attachmentCountExceeded'\)\); return; \}/,'sixteen is a count, and is said as one');
  assert.doesNotMatch(chat,/attachmentTooLarge|attachmentTextTooLarge/,'no limit that no longer fails is spoken of');
});
