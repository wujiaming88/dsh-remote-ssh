// Local-only intake. Uploads are performed by the submission owner, never here.
export const MAX_ATTACHMENTS = 16;
// A text-like file is pasted into the message while it fits this much text
// altogether — about what a model can be expected to read in one go — and is
// attached as a file beyond it: uploaded to the workspace and referenced,
// where the agent reads it with its tools and it may be as large as any other
// file. Pasting 20 MB into a prompt is not a bigger allowance; it is a message
// no model can take.
export const MAX_TEXT_BYTES = 1024 * 1024;
export const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_BINARY_BYTES = 256 * 1024 * 1024;

const imageMime = /^image\/(png|jpeg|webp|gif)$/;
const textExtension = /\.(md|txt|json|ya?ml|csv|[cm]?jsx?|tsx?|py|go|rs|java|sh|sql|css|html)$/i;
// `details` is what a message needs to name the file and say how much over.
const fail = (code, details) => { throw Object.assign(new Error(code), {code, details}); };
const encoder = new TextEncoder();

function describeFile(file) {
  // A Blob brand check works for real File/Blob objects (including Node File)
  // without trusting a spoofed name/size/arrayBuffer object or reading bytes.
  try {
    if (!file || file.isDirectory === true || file.kind === 'directory' ||
        /^(inode\/directory|application\/x-directory)$/.test(file.type)) fail('attachmentInvalidFile');
    Blob.prototype.slice.call(file, 0, 0);
    if (!Number.isSafeInteger(file.size) || file.size < 0 || typeof file.type !== 'string' ||
        typeof file.arrayBuffer !== 'function' || typeof file.text !== 'function' ||
        (file.name !== undefined && (typeof file.name !== 'string' || !file.name))) fail('attachmentInvalidFile');
  } catch { fail('attachmentInvalidFile'); }
  const name = file.name ?? 'attachment';
  const kind = imageMime.test(file.type) ? 'image' :
    /^text\//.test(file.type) || textExtension.test(name) ? 'text' : 'file_upload';
  return {file, name, kind, size: file.size, mimeType: file.type || (kind === 'text' ? 'text/plain' : 'application/octet-stream')};
}

function checkTotals(totals) {
  if (totals.image > MAX_IMAGE_BYTES) fail('attachmentImageTooLarge', {size: totals.image, limit: MAX_IMAGE_BYTES});
  if (totals.binary > MAX_BINARY_BYTES) fail('attachmentBatchTooLarge', {size: totals.binary, limit: MAX_BINARY_BYTES});
}

export async function prepareFileAttachments(files, existingAttachments, capabilities, {makeId = () => crypto.randomUUID(), pastedAsFile = () => {}} = {}) {
  const selected = Array.from(files), existing = Array.from(existingAttachments);
  if (selected.length + existing.length > MAX_ATTACHMENTS) fail('attachmentCountExceeded');
  const descriptors = selected.map(describeFile);
  const totals = {text: 0, image: 0, binary: 0};
  for (const attachment of existing) {
    if (typeof attachment.text === 'string') totals.text += encoder.encode(attachment.text).length;
    if (attachment.type === 'image' && attachment.data) totals.image += atob(attachment.data).length;
    if (attachment.type === 'file_upload') totals.binary += attachment.size;
  }
  // What is pasted is settled before anything is read: text in the order
  // chosen, while it fits. A text-like file past that goes as a file, its
  // bytes never read here. The budget is of decoded text, and `file.text()`
  // drops a leading byte order mark, so a file pastes at most three bytes
  // less than it holds: each is estimated at that, and one that turns out to
  // use every byte is checked again on what was read.
  let room = MAX_TEXT_BYTES - totals.text;
  const asUpload = item => {
    if (item.size > MAX_FILE_BYTES) fail('attachmentFileTooLarge', {name: item.name, size: item.size, limit: MAX_FILE_BYTES});
    totals.binary += item.size;
  };
  // Reject metadata/capability violations before reading text or image content.
  for (const item of descriptors) {
    if (item.kind === 'image') {
      if (!capabilities?.promptCapabilities?.image) fail('attachmentUnsupported');
      totals.image += item.size;
    } else if (item.kind === 'text' && item.size <= room + 3) {
      room -= Math.max(0, item.size - 3);
    } else {
      asUpload(item);
      item.asFile = true;
    }
  }
  checkTotals(totals);
  const prepared = [], asFiles = [];
  const upload = item => prepared.push({type: 'file_upload', name: item.name, mimeType: item.mimeType, size: item.size, file: item.file});
  for (const item of descriptors) {
    const {file, name, mimeType, kind} = item;
    if (kind === 'file_upload') { upload(item); continue; }
    if (item.asFile) { upload(item); asFiles.push(item); continue; } // its bytes are never read here
    if (kind === 'text') {
      let text;
      try { text = await file.text(); } catch { fail('attachmentReadFailed'); }
      // Preserve the existing browser .text() decoding/extension behavior.
      const bytes = encoder.encode(text).length;
      // Decoding can yield more than the file held — a stray byte becomes
      // three — so the pasted total is checked again on what was read.
      if (totals.text + bytes > MAX_TEXT_BYTES) {
        totals.binary += item.size; checkTotals(totals);
        upload(item); asFiles.push(item);
      } else {
        totals.text += bytes;
        prepared.push({name, mimeType, text});
      }
      continue;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
      totals.image += bytes.length - item.size;
      prepared.push({type: 'image', name, mimeType, data: btoa(binary)});
    } catch { fail('attachmentReadFailed'); }
    checkTotals(totals);
  }
  // No partial results or mutations of the existing draft on any failure, and
  // nothing reported of a batch that failed.
  for (const item of asFiles) pastedAsFile(item);
  return prepared.map(attachment => {
    const id = makeId();
    return attachment.type === 'file_upload' ? {id, uploadId: id, ...attachment} : {id, ...attachment};
  });
}
