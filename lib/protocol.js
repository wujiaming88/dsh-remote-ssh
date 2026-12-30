/** Versioned public wire constants. Safe to import from Host or Client. */
export const HTTP_BASE = '/remote-ssh/v3';
export const REMOTE_SESSION_PROJECTION_KEY = 'remoteSshRecordedTurns';
/** A download the page asks a receipt for (`receipt=1`) carries this many bytes after the file: what the Host found
 * when it compared what it forwarded with what the remote host said it read. The page reads them once the file has
 * arrived; a response that ends without all of them never carried the whole file. */
export const TRANSFER_RECEIPT_BYTES = 512;
/** The events that settle a turn and carry its token detail — and so every
 *  figure the composer dock counts. ACP v2 reports each model call through
 *  `token_usage` rather than on the prompt response, so those calls sit in the
 *  same projection. Everything else in a journal can be many thousand times
 *  more numerous and is skipped without being parsed. */
export const TURN_BOUNDARY_TYPES = Object.freeze(['turn_start', 'stop', 'compaction', 'token_usage']);
