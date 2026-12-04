/** Versioned public wire constants. Safe to import from Host or Client. */
export const HTTP_BASE = '/remote-ssh/v3';
export const REMOTE_SESSION_PROJECTION_KEY = 'remoteSshRecordedTurns';
/** The events that settle a turn and carry its token detail — and so every
 *  figure the composer dock counts. Everything else in a journal can be many
 *  thousand times more numerous and is skipped without being parsed. */
export const TURN_BOUNDARY_TYPES = Object.freeze(['turn_start', 'stop', 'compaction']);
