import { TRANSFER_RECEIPT_BYTES } from '../../lib/protocol.js';
import { formatError } from './api.js';

// A download written into a file the person chose before a byte was asked for (src/client/files.js). The page is not what
// holds the file: each part of the answer is written to the chosen file as it arrives, and the next part is not read before
// that write is done. How it ends is decided by the Host. The answer is the file and then, in its last bytes, a receipt of
// the Host's check on what it forwarded; the receipt is never written. The file is put in place — which is what `close()`
// does, replacing a file of that name only then — only when the answer had all the length the Host stated and the receipt
// says the transfer was verified. In every other case the write is abandoned (`abort()`), which leaves no half file behind
// and a file of that name as it was: a receipt that says otherwise, an answer without one, a connection that failed or was
// cut short, the page stopping the transfer, or a file that could not be written.
// Resolves with `{ ok: true }`, or with `{ ok: false, code }`: `refused` (the Host would not send the file; `error` is its
// word), `unverified` (`error` is the receipt's word, when it gave one), `interrupted`, `cancelled` (stopped through
// `signal`), or `unavailable` (the chosen file could not be written; `error` is what the browser said of it).
export async function writeDownload(url, target, { fetch: request = globalThis.fetch, signal, onProgress } = {}) {
  let response;
  try { response = await request(url, { signal }); }
  catch { return { ok: false, code: signal?.aborted ? 'cancelled' : 'interrupted' }; }
  // A refusal comes before any byte, so nothing is written to the chosen file.
  if (!response.ok) return { ok: false, code: 'refused', error: formatError(await response.json().catch(() => null), '') };
  // The length the Host states counts the receipt after the file; the size of the file is the rest. Without a stated length
  // the size is not known, and how far the file has got is not said.
  const stated = Number(response.headers.get('content-length'));
  const total = Number.isSafeInteger(stated) && stated >= TRANSFER_RECEIPT_BYTES ? stated - TRANSFER_RECEIPT_BYTES : null;
  let writable;
  try { writable = await target.createWritable(); }
  catch (error) { return { ok: false, code: 'unavailable', error: said(error) }; }
  const reader = response.body.getReader();
  // What has arrived and is not written yet: the last bytes of the answer may be the receipt, so they are held until more
  // has arrived or the answer has ended.
  let held = new Uint8Array(0), arrived = 0, written = 0;
  // Reads the answer and writes it as it comes: how that failed, or null once the whole answer has been read.
  async function copy() {
    for (;;) {
      let part;
      try { part = await reader.read(); }
      catch { return { ok: false, code: signal?.aborted ? 'cancelled' : 'interrupted' }; }
      if (part.done) return null;
      arrived += part.value.byteLength;
      const joined = new Uint8Array(held.byteLength + part.value.byteLength);
      joined.set(held); joined.set(part.value, held.byteLength); held = joined;
      if (held.byteLength <= TRANSFER_RECEIPT_BYTES) continue;
      const cut = held.byteLength - TRANSFER_RECEIPT_BYTES;
      // Each part is written before the next is read, so no more than one part is held, however large the file is.
      try { await writable.write(held.subarray(0, cut)); }
      catch (error) { return { ok: false, code: 'unavailable', error: said(error) }; }
      held = held.slice(cut); written += cut;
      onProgress?.({ loaded: written, total });
    }
  }
  let outcome = await copy();
  if (!outcome) {
    // The receipt decides, and only an answer that had all the length the Host stated has one at its end: one that was cut
    // short is not the file, whatever its last bytes say.
    const whole = total === null || arrived === total + TRANSFER_RECEIPT_BYTES;
    const receipt = whole ? receiptOf(held) : null;
    if (receipt?.ok === true) {
      try { await writable.close(); return { ok: true }; }
      catch (error) { outcome = { ok: false, code: 'unavailable', error: said(error) }; }
    } else outcome = whole ? { ok: false, code: 'unverified', error: receipt?.error } : { ok: false, code: 'interrupted' };
  }
  // The write is abandoned and the rest of the answer is no longer read, whatever becomes of either: the file is not put in place.
  await writable.abort().catch(() => {});
  await reader.cancel().catch(() => {});
  return outcome;
}

// The receipt as the Host wrote it: JSON in the last bytes of the answer, or nothing when those bytes are not one.
function receiptOf(bytes) {
  if (bytes.byteLength !== TRANSFER_RECEIPT_BYTES) return null;
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { return null; }
}
// What the browser said of a file it could not write.
const said = error => error.name + ': ' + error.message;
