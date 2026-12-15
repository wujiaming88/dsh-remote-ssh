/** Per-session metadata (dsh-remote-acp/v4) beside separately paged event journals. Host owns the path. */
import { readFileSync, mkdirSync, renameSync, createReadStream, openSync, readSync, closeSync, fstatSync, fsyncSync, unlinkSync, readdirSync, existsSync } from "node:fs";
import { mkdir as mkdirAsync } from "node:fs/promises";
import { randomUUID, createHash } from "node:crypto";
import { basename, dirname, join, isAbsolute, resolve } from "node:path";
import { AcpError, isAcpAgent } from "./acp-core.js";
import { RollingNdjsonJournal } from "./rolling-ndjson.js";
import { ACP_ADMISSIONS_SCHEMA, ACP_STORE_V4_SCHEMA, ACP_STORE_V4_VERSION, CHECKPOINT_INTERVAL_MS, FLUSH_BUDGET, admissionsPath, admissionsWithSettled, createMetadataMetrics, decodeHex,
  forkOperationPath, indexEntryOf, indexPath, isTemporaryFile, mergeAdmissions, planFlushBatch, planMigration, readJsonSync, recordPath, splittableAdmissions, v4Root, writeJsonSync } from "./metadata-store.js";

// The snapshot file a Host finds before its first start, and the shape of every record it stores (`recordVersion` 3): the
// migration moves the file aside and splits the records; it changes nothing in them.
export const ACP_STORE_SCHEMA = "dsh-remote-acp/v3";
export { ACP_STORE_V4_SCHEMA, ACP_STORE_V4_VERSION };
export const ACP_STORE_VERSION = 3;
export const ACP_RECORD_VERSION = 3;
export const ACP_EVENT_VERSION = 1;
// Journal appends are gathered into small batches so that a burst of events
// costs one open/write/fsync/close per batch instead of one per event. A batch
// is written when it reaches a limit, otherwise once the window has passed
// since its first event — unless it holds a critical event, which never waits.
export const JOURNAL_BATCH_WINDOW_MS = 8;
export const JOURNAL_BATCH_MAX_EVENTS = 256;
export const JOURNAL_BATCH_MAX_BYTES = 64 * 1024;
// These open, steer or end a turn or carry its prompt: they never wait for the window.
export const JOURNAL_CRITICAL_TYPES = new Set(["turn_start", "user_message", "stop", "error", "queue_snapshot", "steering_result"]);
// The byte-offset cache of tail pages holds at most this many entries over every Session at once. One tail page caches
// up to `limit` (1000) entries, so the bound keeps the last twenty pages read, whichever Session they belong to, in a
// few MiB; a page that is not cached any more is found by scanning one sealed block backwards (256 KiB by default,
// about a millisecond), which is what every page cost before the cache existed. Without the bound the cache grew with
// every page every Session ever read.
export const EVENT_OFFSET_LIMIT = 20_000;

function validateRecord(record) {
  if (!record || record.recordVersion !== ACP_RECORD_VERSION) throw new AcpError("Unsupported ACP record schema; existing data is not migrated", "store_schema_unsupported");
  const strings = ["id", "profileId", "workspaceId", "agent", "cwd", "remotePath", "configuredRemotePath", "remoteRuntimeDir", "agentPath", "sessionId", "dshSessionId", "permission", "requestedPermission", "generation"];
  if (strings.some(key => typeof record[key] !== "string") || !record.id || !record.generation || !isAcpAgent(record.agent)) throw new AcpError("Invalid v3 ACP record identity", "store_corrupt");
  if (!Number.isSafeInteger(record.eventSeq) || record.eventSeq < 0 || !Number.isFinite(record.createdAt) || !Number.isFinite(record.updatedAt)) throw new AcpError("Invalid v3 ACP record sequence/timestamps", "store_corrupt");
  if (!record.config || typeof record.config !== "object" || !Array.isArray(record.commands) || !Array.isArray(record.requests)) throw new AcpError("Invalid v3 ACP record state", "store_corrupt");
  return record;
}

const corrupt = (what, error) => new AcpError("ACP store unreadable (" + what + "): " + (error && error.message || error), "store_corrupt");

export class AcpStore {
  constructor(opts) {
    const o = opts || {};
    if (typeof o.storePath !== "string" || !isAbsolute(o.storePath)) throw new AcpError("Host must provide an absolute v3 ACP storePath", "store_path_required");
    this.path = resolve(o.storePath);
    // The v4 directory replaces the snapshot file: `records/<hex(id)>.json` holds a Session's record, `admissions/<hex(id)>.json`
    // its native admissions, `operations/forks/<sha256>.json` one fork operation each, and `index.json` the bindings — written
    // last by the migration, so its presence is what marks the migration complete.
    this.root = v4Root(this.path);
    // Every Session's record as its callers see it (the v3 shape, admissions included), its admissions document as last written,
    // and the fork operations, by operation id.
    this.sessionsById = new Map();
    this.admissions = new Map();
    this.forkOps = new Map();
    this.index = { schema: ACP_STORE_V4_SCHEMA, version: ACP_STORE_V4_VERSION, migratedAt: null, legacy: null, sessions: {} };
    this.loaded = false;
    this.compat = null;
    // Checkpoints: the latest record of every Session whose last frame is not on disk yet, in the order first marked, and when
    // each was last written. A flush writes them without fsync, at most `flushBudget` files a time and never twice within
    // `checkpointIntervalMs` for one Session; a commit or a forced flush writes them all.
    this.dirty = new Map();
    this.lastWrittenAt = new Map();
    this.flushScheduled = false;
    this.flushTimer = null;
    this.flushBudget = Number.isSafeInteger(o.flushBudget) && o.flushBudget > 0 ? o.flushBudget : FLUSH_BUDGET;
    this.checkpointIntervalMs = Number.isFinite(o.checkpointIntervalMs) && o.checkpointIntervalMs >= 0 ? o.checkpointIntervalMs : CHECKPOINT_INTERVAL_MS;
    // Critical commits flush the file and its directory before they return; DSH_ACP_METADATA_FSYNC=0 or an injected `syncFile`
    // turns that off.
    this.syncFile = typeof o.syncFile === "function" ? o.syncFile : process.env.DSH_ACP_METADATA_FSYNC === "0" ? () => {} : fsyncSync;
    this.metrics = createMetadataMetrics();
    this.warnings = [];
    // Byte offsets are an in-memory pagination cache only. They are never part
    // of the journal format and a shrink/rewrite falls back to a fresh scan.
    // Sessions sit least recently read first and each Session's entries oldest page first, so the trim in
    // `_trimOffsets` lets go of what was read longest ago; `eventOffsetCount` is the number of entries over all.
    this.eventOffsets = new Map();
    this.eventOffsetLimit = Number.isSafeInteger(o.eventOffsetLimit) && o.eventOffsetLimit > 0 ? o.eventOffsetLimit : EVENT_OFFSET_LIMIT;
    this.eventOffsetCount = 0;
    this.eventSizes = new Map();
    this.eventLayouts = new Map();
    // The newest sequence each journal holds, as far as this process has written it or read a journal to its end. A
    // reader already at the head is answered from it without listing, pinning or reading a segment.
    this.eventHeads = new Map();
    this.eventDirectoryReady = null;
    this.journals = new Map();
    this.journalBlockBytes = o.journalBlockBytes;
    this.journalMaxSealBytes = o.journalMaxSealBytes;
    // Guests of the write path, told of every event once the journal holds it,
    // and the per-Session files they keep beside their journals.
    this.appendObservers = [];
    this.derivedSuffixes = new Set();
    // Journal batches still waiting for their write, by Session id, and the
    // optional fsync hooks of the journals (the Host journal is not fsynced
    // unless asked).
    this.batches = new Map();
    this.journalDurable = o.journalDurable === true;
    this.journalSyncFile = typeof o.journalSyncFile === "function" ? o.journalSyncFile : null;
    // What the readers touched since the last reset. Acceptance compares these
    // across the pages of one replay instead of timing it.
    this.readStats = { segmentsRead: 0, eventsRead: 0, segmentsSkipped: 0 };
  }

  resetReadStats() {
    const previous = { ...this.readStats };
    for (const key of Object.keys(this.readStats)) this.readStats[key] = 0;
    return previous;
  }

  // The v3 snapshot shape callers knew: the live records and fork operations. Assigning null forgets everything read, and the
  // next read() loads the directory again; assigning a snapshot installs it in memory for the next flush to write.
  get records() {
    if (!this.loaded) return null;
    if (!this.compat) this.compat = { schema: ACP_STORE_V4_SCHEMA, version: ACP_STORE_V4_VERSION, sessions: this.list(), forkOperations: [...this.forkOps.values()] };
    return this.compat;
  }

  set records(value) {
    const forgotten = [...this.sessionsById.keys()];
    this._reset();
    if (!(value && typeof value === "object")) return;
    this._install(value, null);
    // A Session the snapshot does not list is gone, files included, as a save() of the snapshot once made it.
    for (const id of forgotten) if (!this.sessionsById.has(id)) { try { this._removeFiles(id); } catch { /* a later load adopts what is left */ } }
  }

  _removeFiles(key) {
    for (const path of [recordPath(this.root, key), admissionsPath(this.root, key)]) { try { unlinkSync(path); } catch (error) { if (error.code !== "ENOENT") throw error; } }
  }

  _reset() {
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    this.flushScheduled = false;
    this.sessionsById = new Map();
    this.admissions = new Map();
    this.forkOps = new Map();
    this.dirty = new Map();
    this.lastWrittenAt = new Map();
    this.index = { schema: ACP_STORE_V4_SCHEMA, version: ACP_STORE_V4_VERSION, migratedAt: null, legacy: null, sessions: {} };
    this.loaded = false;
    this.compat = null;
  }

  // Loads once: the v4 directory when its index is there, otherwise the v3 snapshot beside it migrated into one, otherwise
  // nothing. A v3 snapshot left beside a complete index is stale by definition and moves to a backup.
  _ensure() {
    if (this.loaded) return;
    const started = performance.now();
    this._reset();
    if (existsSync(indexPath(this.root))) {
      this._loadV4();
      if (existsSync(this.path)) this._retireLegacy(this.index.migratedAt);
    } else if (existsSync(this.path)) this._migrate();
    this._removeTemporaries();
    this.loaded = true;
    this.metrics.loadMs = Math.round(performance.now() - started);
    this.metrics.records = this.sessionsById.size;
  }

  read() {
    this._ensure();
    return this.records;
  }

  list() {
    this._ensure();
    return [...this.sessionsById.values()];
  }

  get(id) {
    this._ensure();
    return this.sessionsById.get(String(id || "")) || null;
  }

  // The critical path: the record — and its admissions when they changed — on disk, flushed unless told otherwise, before the
  // caller may act on it. Memory follows disk, so a failure leaves both as they were; a checkpoint still waiting for this
  // Session is written with it.
  commit(record, { durable = true, kind = "commit" } = {}) {
    if (!record || !record.id) throw new AcpError("ACP record id is required", "store_corrupt");
    this._ensure();
    const key = String(record.id), previous = this.sessionsById.get(key) || null;
    const next = this._withSettled(key, validateRecord(previous ? { ...previous, ...record } : { ...record }));
    const started = performance.now();
    const bytes = this._writeSession(key, next, durable);
    this.sessionsById.set(key, next);
    this.compat = null;
    this.dirty.delete(key);
    // The interval is between two checkpoints of one Session; a commit is not one, so the frame after it is not held back.
    if (kind === "checkpoint") this.lastWrittenAt.set(key, Date.now());
    if (!this.dirty.size && this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    this._index(next);
    const elapsed = Math.round((performance.now() - started) * 10) / 10;
    if (kind === "checkpoint") { this.metrics.checkpointWrites++; this.metrics.checkpointBytes += bytes; }
    else { this.metrics.commitWrites++; this.metrics.commitBytes += bytes; this.metrics.commitMaxMs = Math.max(this.metrics.commitMaxMs, elapsed); }
    this.metrics.dirtyNow = this.dirty.size;
    this.metrics.records = this.sessionsById.size;
    return next;
  }

  // A frame that changed nothing critical: memory now, the file at the next flush. Later frames for the same Session replace
  // the record waiting there, so a burst costs one write.
  checkpoint(record) {
    if (!record || !record.id) throw new AcpError("ACP record id is required", "store_corrupt");
    this._ensure();
    const key = String(record.id), previous = this.sessionsById.get(key) || null;
    const next = this._withSettled(key, validateRecord(previous ? { ...previous, ...record } : { ...record }));
    if (this.dirty.has(key)) this.metrics.coalescedFrames++;
    this.sessionsById.set(key, next);
    this.compat = null;
    this.dirty.set(key, next);
    this.metrics.dirtyNow = this.dirty.size;
    this._scheduleFlush(false);
  }

  upsert(record, options) {
    this.commit(record, options);
    return this.get(record.id);
  }

  // An admission gives up its content: its entry in the admissions document becomes the tombstone, written at once
  // without fsync, as a checkpoint. The record file is left alone; the record is completed from the document, so the
  // tombstone outlives every record the Session writes from now on. False when the document holds no such admission.
  settleAdmission(id, requestId, tombstone) {
    this._ensure();
    const key = String(id), stored = this.admissions.get(key);
    if (!stored || !Object.hasOwn(stored.entries || {}, requestId)) return false;
    const document = { ...stored, entries: { ...stored.entries, [requestId]: tombstone } };
    writeJsonSync(admissionsPath(this.root, key), document, this._writeOptions(false));
    this.admissions.set(key, document);
    const record = this.sessionsById.get(key);
    if (record) this.sessionsById.set(key, mergeAdmissions(splittableAdmissions(record).record, document));
    this.compat = null;
    this.metrics.admissionTombstones++;
    return true;
  }

  getForkOperation(operationId) {
    this._ensure();
    return this.forkOps.get(String(operationId)) || null;
  }

  saveForkOperation(operation) {
    this._ensure();
    const key = String(operation.operationId);
    writeJsonSync(forkOperationPath(this.root, key), { ...operation }, this._writeOptions(true));
    this.forkOps.delete(key);
    this.forkOps.set(key, { ...operation });
    this.compat = null;
    return operation;
  }

  remove(id) {
    this._ensure();
    const key = String(id || "");
    if (!this.sessionsById.has(key)) return false;
    // The record goes first: with it gone the Session is gone, whatever is left beside it.
    this._removeFiles(key);
    this.sessionsById.delete(key);
    this.admissions.delete(key);
    this.dirty.delete(key);
    this.lastWrittenAt.delete(key);
    this.compat = null;
    if (Object.hasOwn(this.index.sessions, key)) {
      const { [key]: gone, ...sessions } = this.index.sessions;
      this.index.sessions = sessions;
      writeJsonSync(indexPath(this.root), this.index, this._writeOptions(true));
    }
    this.eventOffsetCount -= this.eventOffsets.get(key)?.size || 0;
    this.eventOffsets.delete(key);
    this.eventSizes.delete(key);
    this.eventLayouts.delete(key);
    this.eventHeads.delete(key);
    this.metrics.records = this.sessionsById.size;
    this._failBatch(key, new AcpError("ACP journal removed while a batch still waited to be written", "journal_removed"));
    const file = join(this.path + ".events", Buffer.from(key).toString("hex") + ".ndjson"); // fixed directory + hex-only basename
    if (dirname(file) !== this.path + ".events") throw new AcpError("Invalid history path", "bad_path");
    this._journal(key).remove();
    this.journals.delete(key);
    // What was derived from the journal goes with it. It is best effort: the
    // record and the journal are gone, and a leftover cache file harms no one.
    for (const suffix of this.derivedSuffixes) {
      try { unlinkSync(this.derivedPath(key, suffix)); } catch { /* derived */ }
    }
    return true;
  }

  // Writes every waiting checkpoint now, without fsync. The first write that fails is thrown, after the attempt; what could
  // not be written stays waiting. (flush() itself, with no Session id, is this.)
  _flushCheckpoints() {
    this._ensure();
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    const started = performance.now();
    let written = 0;
    for (const [key, record] of [...this.dirty]) {
      try { this.upsert(record, { durable: false, kind: "checkpoint" }); written++; }
      catch (error) { this.warnings.push("Checkpoint of " + key + " failed: " + (error.message || error)); throw error; }
    }
    const maxMs = Math.round(performance.now() - started);
    this.metrics.flushMaxMs = Math.max(this.metrics.flushMaxMs, maxMs);
    return { written, maxMs };
  }

  // One tick of the coalescing flush: the waiting records in order, at most the budget, none written again within the
  // interval. A record whose write fails stays waiting for the next flush; the failure is kept, not thrown, since no caller
  // is waiting for this tick. What was deferred goes out after a turn of the Host (budget) or once the interval has passed.
  _tick() {
    const started = performance.now(), before = this.metrics.checkpointWrites;
    const { write, deferred } = planFlushBatch([...this.dirty.keys()], { budget: this.flushBudget, lastWrittenAt: this.lastWrittenAt, now: Date.now(), minIntervalMs: this.checkpointIntervalMs });
    for (const key of write) {
      const record = this.dirty.get(key);
      try { this.upsert(record, { durable: false, kind: "checkpoint" }); }
      catch (error) { this.warnings.push("Checkpoint of " + key + " failed: " + (error.message || error)); this.lastWrittenAt.set(key, Date.now()); }
    }
    const written = this.metrics.checkpointWrites - before;
    this.metrics.flushMaxMs = Math.max(this.metrics.flushMaxMs, Math.round(performance.now() - started));
    if (this.dirty.size) this._scheduleFlush(written > 0 && write.length >= this.flushBudget, written === 0 && write.length > 0);
    return { written, deferred: deferred.length };
  }

  _scheduleFlush(afterTurn, failed) {
    if (this.flushScheduled || this.flushTimer) return;
    const run = () => { this.flushScheduled = false; this.flushTimer = null; this._tick(); };
    if (afterTurn) { this.flushScheduled = true; setImmediate(run); return; }
    const later = wait => { this.flushTimer = setTimeout(run, wait); this.flushTimer.unref?.(); };
    // A write that just failed is tried again after a pause, never in a tight loop.
    if (failed) { later(Math.max(this.checkpointIntervalMs, 50)); return; }
    // The first flush of a burst follows the frame at once; a frame that arrived in the same turn as its predecessor is
    // still coalesced into it.
    const now = Date.now();
    if ([...this.dirty.keys()].every(key => { const last = this.lastWrittenAt.get(key); return last !== undefined && now - last < this.checkpointIntervalMs; })) {
      later(Math.max(1, ...[...this.dirty.keys()].map(key => this.lastWrittenAt.get(key) + this.checkpointIntervalMs - now)));
      return;
    }
    this.flushScheduled = true;
    queueMicrotask(run);
  }

  _writeOptions(durable) {
    return { durable, syncFile: this.syncFile };
  }

  // A settled admission outlives any record that does not list it: the record is completed from the admissions last written.
  _withSettled(key, record) {
    const { record: plain, admissions } = splittableAdmissions(record);
    const kept = admissionsWithSettled(admissions, this.admissions.get(key) ?? null);
    return kept === admissions ? record : mergeAdmissions(plain, kept);
  }

  // Admissions first, then the record: an admission without its request is a request not yet sent, which a retry answers
  // from the admitted content; a request without its admission is a turn the recorder could not rebuild.
  _writeSession(key, next, durable) {
    const { record: plain, admissions } = splittableAdmissions(next), stored = this.admissions.get(key) ?? null;
    if (JSON.stringify(admissions) !== JSON.stringify(stored)) {
      if (admissions) writeJsonSync(admissionsPath(this.root, key), admissions, this._writeOptions(durable));
      else { try { unlinkSync(admissionsPath(this.root, key)); } catch (error) { if (error.code !== "ENOENT") throw error; } }
      this.admissions.set(key, admissions);
    }
    return writeJsonSync(recordPath(this.root, key), plain, this._writeOptions(durable));
  }

  // The binding index changes only when a Session is created, removed or rebound, so it is rewritten only then.
  _index(record) {
    const entry = indexEntryOf(record), current = this.index.sessions[record.id];
    if (current && JSON.stringify(current) === JSON.stringify(entry)) return;
    this.index.sessions = { ...this.index.sessions, [record.id]: entry };
    writeJsonSync(indexPath(this.root), this.index, this._writeOptions(true));
  }

  _read(path, what) {
    try { return readJsonSync(path); }
    catch (error) { if (error.code === "ENOENT") return undefined; throw corrupt(what, error); }
  }

  _names(directory) {
    try { return readdirSync(directory); }
    catch (error) { if (error.code === "ENOENT") return []; throw error; }
  }

  _loadV4() {
    const index = this._read(indexPath(this.root), "index");
    if (!index || index.schema !== ACP_STORE_V4_SCHEMA || index.version !== ACP_STORE_V4_VERSION || !index.sessions || typeof index.sessions !== "object" || Array.isArray(index.sessions)) throw new AcpError("Unsupported ACP store index; choose a fresh storePath. Existing data is untouched", "store_schema_unsupported");
    this.index = { schema: ACP_STORE_V4_SCHEMA, version: ACP_STORE_V4_VERSION, migratedAt: index.migratedAt ?? null, legacy: index.legacy ?? null, sessions: { ...index.sessions } };
    // The index order is the order the snapshot held; a record file the index does not know is adopted.
    const files = new Map(this._names(join(this.root, "records")).filter(name => name.endsWith(".json")).map(name => [decodeHex(name.slice(0, -5)), name]));
    let changed = false;
    for (const id of [...Object.keys(this.index.sessions), ...[...files.keys()].filter(id => !Object.hasOwn(this.index.sessions, id))]) {
      if (!files.has(id)) continue; // listed but not there: dropped below, and said
      const record = validateRecord(this._read(recordPath(this.root, id), "record " + id));
      const admissions = this._read(admissionsPath(this.root, id), "admissions " + id) ?? null;
      this.sessionsById.set(id, mergeAdmissions(record, admissions));
      this.admissions.set(id, admissions);
      if (!Object.hasOwn(this.index.sessions, id)) { this.index.sessions = { ...this.index.sessions, [id]: indexEntryOf(record) }; changed = true; }
    }
    for (const id of Object.keys(this.index.sessions)) {
      if (this.sessionsById.has(id)) continue;
      const { [id]: gone, ...sessions } = this.index.sessions;
      this.index.sessions = sessions;
      this.warnings.push("ACP record file missing for " + id + "; removed from the index");
      changed = true;
    }
    if (changed) writeJsonSync(indexPath(this.root), this.index, this._writeOptions(true));
    for (const name of this._names(join(this.root, "operations", "forks"))) {
      if (!name.endsWith(".json")) continue;
      const operation = this._read(join(this.root, "operations", "forks", name), "fork operation " + name);
      if (!operation || typeof operation.operationId !== "string" || typeof operation.outcome !== "string") throw new AcpError("Invalid fork operations", "store_corrupt");
      this.forkOps.set(operation.operationId, operation);
    }
  }

  // The one-time migration of the v3 snapshot. Every record is validated before anything is written; the files go out one by
  // one, each whole; the index is written last, from the snapshot's own size and digest, and only then does the snapshot
  // move to a backup directory, which is kept. A failure before that leaves the snapshot untouched and the next start
  // migrates again over whatever was written.
  _migrate() {
    const started = performance.now();
    const bytes = readFileSync(this.path);
    let raw;
    try { raw = JSON.parse(bytes.toString("utf8")); }
    catch (error) { throw corrupt("snapshot", error); }
    if (!raw || raw.schema !== ACP_STORE_SCHEMA || raw.version !== ACP_STORE_VERSION) throw new AcpError("Unsupported ACP snapshot schema; choose a fresh v3 storePath. Existing data is untouched", "store_schema_unsupported");
    if (!Array.isArray(raw.sessions)) throw corrupt("snapshot", new Error("Invalid sessions snapshot"));
    if (raw.forkOperations != null && (!Array.isArray(raw.forkOperations) || raw.forkOperations.some(op => !op || typeof op.operationId !== "string" || typeof op.outcome !== "string"))) throw corrupt("snapshot", new Error("Invalid fork operations"));
    const plan = planMigration(raw, { legacy: { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }, migratedAt: Date.now() });
    const admissions = new Map(plan.admissions.map(item => [item.id, item.admissions]));
    for (const item of plan.records) validateRecord(mergeAdmissions(item.record, admissions.get(item.id) ?? null));
    try {
      for (const item of plan.records) {
        if (admissions.has(item.id)) writeJsonSync(admissionsPath(this.root, item.id), admissions.get(item.id), this._writeOptions(true));
        writeJsonSync(recordPath(this.root, item.id), item.record, this._writeOptions(true));
      }
      for (const item of plan.forkOps) writeJsonSync(forkOperationPath(this.root, item.operationId), item.op, this._writeOptions(true));
      writeJsonSync(indexPath(this.root), plan.index, this._writeOptions(true));
    } catch (error) {
      throw new AcpError("ACP store migration failed; the v3 snapshot is untouched: " + (error.message || error), "store_corrupt");
    }
    this._install({ sessions: plan.records.map(item => mergeAdmissions(item.record, admissions.get(item.id) ?? null)), forkOperations: plan.forkOps.map(item => item.op) }, plan.index);
    this.dirty.clear(); // everything the migration installed is already on disk
    this.metrics.migrationMs = Math.round(performance.now() - started);
    this._retireLegacy(plan.index.migratedAt);
  }

  _retireLegacy(migratedAt) {
    let directory = join(dirname(this.path), ".backup-metadata-split-" + (Number.isFinite(migratedAt) ? migratedAt : Date.now()));
    if (existsSync(directory)) directory += "-" + randomUUID().slice(0, 8); // an earlier backup of the same instant is kept
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      renameSync(this.path, join(directory, basename(this.path)));
    } catch (error) { this.warnings.push("The v3 snapshot could not be moved aside: " + (error.message || error)); }
  }

  // A v3-shaped snapshot in memory: records with their admissions split off, every one waiting to be written, the index
  // rebuilt from them.
  _install(snapshot, index) {
    for (const record of snapshot.sessions || []) {
      const split = splittableAdmissions(validateRecord(record));
      const key = String(record.id);
      this.sessionsById.set(key, record);
      this.admissions.set(key, split.admissions);
      this.dirty.set(key, record);
    }
    for (const operation of snapshot.forkOperations || []) this.forkOps.set(String(operation.operationId), { ...operation });
    this.index = index ? { ...index, sessions: { ...index.sessions } }
      : { schema: ACP_STORE_V4_SCHEMA, version: ACP_STORE_V4_VERSION, migratedAt: null, legacy: null, sessions: Object.fromEntries(this.sessionsById.values().map(record => [String(record.id), indexEntryOf(record)])) };
    if (!index) writeJsonSync(indexPath(this.root), this.index, this._writeOptions(true)); // the index says which Sessions exist now
    this.loaded = true;
    this.compat = null;
    this.metrics.records = this.sessionsById.size;
    this.metrics.dirtyNow = this.dirty.size;
  }

  // A temporary is left behind only when the Host died while writing it; its target is whole either way.
  _removeTemporaries() {
    for (const directory of [this.root, join(this.root, "records"), join(this.root, "admissions"), join(this.root, "operations", "forks")]) {
      for (const name of this._names(directory)) {
        if (!isTemporaryFile(name)) continue;
        try { unlinkSync(join(directory, name)); } catch { /* gone already */ }
      }
    }
  }

  // A per-Session file derived from its journal, kept beside it. Derived data
  // is rebuilt from the journal whenever it is missing or behind, so nothing
  // depends on it surviving.
  derivedPath(id, suffix) {
    if (typeof suffix !== "string" || !/^[a-z0-9_-]+$/.test(suffix)) throw new AcpError("Invalid derived path", "bad_path");
    this.derivedSuffixes.add(suffix);
    return join(this.path + ".events", Buffer.from(String(id)).toString("hex") + ".ndjson." + suffix); // fixed directory + hex-only basename
  }

  // A guest is told of every event after it is on disk. What it does with that
  // is its own affair, and must never turn a completed append into a failed
  // one: the journal is written whether or not the guest kept up.
  onAppend(guest) {
    if (typeof guest !== "function") throw new TypeError("An append guest must be a function");
    this.appendObservers.push(guest);
    return () => { const at = this.appendObservers.indexOf(guest); if (at >= 0) this.appendObservers.splice(at, 1); };
  }

  _appended(id, events) {
    for (let at = 0; at < this.appendObservers.length; at++) {
      try { this.appendObservers[at](String(id), events); } catch { /* the journal is written */ }
    }
  }

  _journal(id) {
    const key = String(id);
    let journal = this.journals.get(key);
    if (!journal) {
      journal = new RollingNdjsonJournal({
        path: join(this.path + ".events", Buffer.from(key).toString("hex") + ".ndjson"),
        ...(this.journalBlockBytes != null ? { blockBytes: this.journalBlockBytes } : {}),
        ...(this.journalMaxSealBytes != null ? { maxSealBytes: this.journalMaxSealBytes } : {}),
        ...(this.journalDurable ? { durable: true } : {}),
        ...(this.journalSyncFile ? { syncFile: this.journalSyncFile } : {}),
        inspectBlock: raw => this._inspectBlock(raw),
      });
      this.journals.set(key, journal);
    }
    return journal;
  }

  _inspectBlock(raw) {
    const metadata = { eventCount: 0 };
    let offset = 0;
    while (offset < raw.length) {
      const newline = raw.indexOf(0x0a, offset);
      const end = newline < 0 ? raw.length : newline;
      const line = raw.subarray(offset, end).toString("utf8").replace(/\r$/, "");
      offset = newline < 0 ? raw.length : newline + 1;
      if (!line.trim()) continue;
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (!event || typeof event !== "object" || Array.isArray(event)) continue;
      metadata.eventCount++;
      if (Number.isSafeInteger(event.seq) && event.seq >= 0) {
        if (metadata.firstSeq == null) metadata.firstSeq = event.seq;
        metadata.lastSeq = event.seq;
      }
      if (Number.isFinite(event.ts) && event.ts >= 0) {
        if (metadata.firstTs == null) metadata.firstTs = event.ts;
        metadata.lastTs = event.ts;
      }
    }
    return metadata;
  }

  // The journal's segments, oldest first, and one sealed block read whole: for a reader that walks a journal in its own order and no
  // further than it needs (lib/session-reference-remote.js), over the same journal object every other reader uses.
  segmentsOf(id) { this.read(); this._flushForRead(id); return this._journal(id).segments(); }
  readSegment(id, segment) { return this._journal(id).readSegment(segment); }

  historyPath(id) {
    // Small and pre-upgrade journals retain their original path. An oversized
    // legacy base instead exposes its independent hot tail to diagnostic users.
    this._flushForRead(id);
    return this._journal(id).activePath;
  }

  compactBase(id) {
    this.read();
    this._flushForRead(id);
    return this._journal(id).compactBase();
  }

  appendEvent(id, event) {
    this.read();
    if (event.eventVersion !== ACP_EVENT_VERSION) throw new AcpError("Unsupported ACP event schema", "history_schema_unsupported");
    const line = JSON.stringify(event);
    // Those who append one event at a time advance their replay cursor once this
    // returns, so the Session's open batch — including what an asynchronous
    // writer left waiting — is written now, in the order it was queued. The
    // leading newline isolates a torn final write after a crash.
    this._pushEntry(String(id), { line, event, bytes: Buffer.byteLength(line) + 2 });
    this._flushSync(String(id));
  }

  // Forks and other asynchronous writers hand over whole batches. Each event
  // joins the Session's open batch, which is written — one open, one write, one
  // fsync, one close — when it reaches the batch limits and otherwise once the
  // window has passed, unless it holds a critical event: such a batch goes out
  // as soon as the call that queued it is gathered, with whatever was already
  // waiting, and never waits for the window. The promise settles only after
  // every batch holding one of these events is on disk, so a caller that
  // awaits it still writes before it advances a cursor. A write that fails
  // rejects every writer its batch holds; nothing of it is retried or reported
  // as written.
  async appendEvents(id, events, serialized = null) {
    this.read();
    if (!Array.isArray(events) || serialized !== null && (!Array.isArray(serialized) || serialized.length !== events.length)) throw new AcpError("ACP event batch must be an array", "history_corrupt");
    // Validated and serialized whole before anything is queued: an invalid event leaves no partial batch behind.
    const entries = events.map((event, index) => {
      if (event.eventVersion !== ACP_EVENT_VERSION) throw new AcpError("Unsupported ACP event schema", "history_schema_unsupported");
      const line = serialized === null ? JSON.stringify(event) : serialized[index];
      if (typeof line !== "string") throw new AcpError("Invalid serialized ACP event batch", "history_corrupt");
      return { line, event, bytes: Buffer.byteLength(line) + 2, critical: JOURNAL_CRITICAL_TYPES.has(event.type) };
    });
    if (!entries.length) return;
    const key = String(id), settled = [];
    let tracked = null;
    let urgent = false;
    for (const entry of entries) {
      const batch = this._pushEntry(key, entry);
      if (batch !== tracked) { tracked = batch; settled.push(this._tracked(batch)); }
      urgent = urgent || entry.critical;
      if (batch.lines.length >= JOURNAL_BATCH_MAX_EVENTS || batch.bytes >= JOURNAL_BATCH_MAX_BYTES) {
        await this._flushNow(key);
        // A large handover writes many batches in a row; the Host gets a turn between them.
        await new Promise(resolve => setImmediate(resolve));
        urgent = false; // that batch is on disk; what follows is a new batch
      } else this._arm(batch);
    }
    // A batch holding a critical event never waits for the window: once the
    // call is gathered it goes out now, in the same tick, with what waited before it.
    if (urgent) await this._flushNow(key);
    await Promise.all(settled);
  }

  _pushEntry(key, entry) {
    let batch = this.batches.get(key);
    if (!batch) {
      batch = { key, lines: [], events: [], bytes: 0, waiters: [], timer: null };
      this.batches.set(key, batch);
    }
    batch.lines.push("\n" + entry.line + "\n");
    batch.events.push(entry.event);
    batch.bytes += entry.bytes;
    return batch;
  }

  _tracked(batch) {
    const settled = new Promise((resolve, reject) => { batch.waiters.push({ resolve, reject }); });
    // Its writer is also told through the call that queued it, which may fail
    // before it awaits this promise; a rejection here must not surface as unhandled.
    settled.catch(() => {});
    return settled;
  }

  _arm(batch) {
    if (batch.timer !== null) return;
    batch.timer = setTimeout(() => {
      batch.timer = null;
      try { this._flushSync(batch.key); } catch { /* the batch's writers were told */ }
    }, JOURNAL_BATCH_WINDOW_MS);
  }

  _settle(batch, error) {
    for (const waiter of batch.waiters.splice(0)) if (error) waiter.reject(error); else waiter.resolve();
  }

  // A batch that cannot be written is dropped whole: its writers are rejected and nothing of it is kept to retry.
  _failBatch(key, error) {
    const batch = this.batches.get(key);
    if (!batch) return;
    this.batches.delete(key);
    clearTimeout(batch.timer);
    this._settle(batch, error);
  }

  // Writes the Session's open batch now, in one open/write/fsync/close, and
  // settles its writers together.
  _flushSync(key) {
    const batch = this.batches.get(key);
    if (!batch) return;
    this.batches.delete(key); // detached first: whatever is queued next opens a new batch and cannot join this write
    clearTimeout(batch.timer);
    let error = null;
    try {
      if (!this.eventDirectoryReady) {
        mkdirSync(this.path + ".events", { recursive: true, mode: 0o700 });
        this.eventDirectoryReady = Promise.resolve();
      }
      this._journal(key).append(batch.lines.join(""));
      const last = batch.events.at(-1);
      this._seeHead(key, last?.seq, last?.generation);
    } catch (failure) { error = failure; }
    // Guests see the whole batch once it is on disk, before its writers are told.
    if (!error && this.appendObservers.length) this._appended(key, batch.events);
    this._settle(batch, error);
    if (error) throw error;
  }

  async _flushNow(key) {
    if (this.eventDirectoryReady) { this._flushSync(key); return; }
    try { await this._readyDirectory(); }
    catch (error) { this._failBatch(key, error); throw error; }
    this._flushSync(key);
  }

  _readyDirectory() {
    if (!this.eventDirectoryReady) {
      this.eventDirectoryReady = mkdirAsync(this.path + ".events", { recursive: true, mode: 0o700 }).catch(error => {
        this.eventDirectoryReady = null; throw error;
      });
    }
    return this.eventDirectoryReady;
  }

  // Writes the Session's open batch now, if any, and throws if that write
  // fails. A caller about to compare a remote head with its own cursor calls
  // this first, so the journal never lags the cursor it checks against.
  // With a Session id, its open journal batch goes out now. Without one, every waiting metadata checkpoint is written now
  // (lib/metadata-store.js): the two share a name so a shutdown can ask for both kinds of durability in one call.
  flush(id) {
    if (id === undefined) return this._flushCheckpoints();
    this._flushSync(String(id));
  }

  // A direct reader flushes the Session's open batch first, so the disk never
  // lags what writers queued. A write that fails here has already rejected its
  // writers; the read then shows what is on disk.
  _flushForRead(id) {
    try { this._flushSync(String(id)); } catch { /* the batch's writers were told */ }
  }

  _eventFromString(line) {
    line = line.replace(/\r$/, "");
    if (!line.trim()) return null; // the blank separators between records read nothing
    this.readStats.eventsRead++;
    let ev;
    try { ev = JSON.parse(line); } catch { return null; } // torn journal tail
    if (ev.eventVersion !== ACP_EVENT_VERSION) throw new AcpError("Unsupported ACP event schema", "history_schema_unsupported");
    if (!Number.isSafeInteger(ev.seq) || ev.seq < 1 || typeof ev.generation !== "string" || !ev.generation || typeof ev.type !== "string") throw new AcpError("Invalid ACP event record", "history_corrupt");
    return ev;
  }

  _eventFromLine(buffer) {
    return this._eventFromString(buffer.toString("utf8"));
  }

  // Paged history is read backwards from a cached byte offset. Compressed
  // blocks are bounded by the journal sealing budget; raw legacy bases are
  // chunked so a 100+ MiB journal is never loaded or re-parsed for every page.
  _readTailEvents(id, _file, { limit, beforeSeq, sinceSeq = 0, turnWindow }) {
    const empty = { events: [], lastSeq: 0, generation: null, hasMore: false, hasEarlier: false, oldestSeq: null, firstOffset: null };
    const key = String(id), journal = this._journal(key), segments = journal.segments();
    let offsets = this.eventOffsets.get(key);
    if (!offsets) offsets = new Map();
    // Most recently read last, so the global bound lets go of the Session read longest ago first.
    this.eventOffsets.delete(key);
    this.eventOffsets.set(key, offsets);
    const layout = segments.map(segment => `${segment.path}\0${segment.compressed}\0${segment.role}`).join("\0");
    const rawSize = segments.reduce((sum, segment) => sum + segment.rawBytes, 0);
    if (this.eventLayouts.get(key) != null && this.eventLayouts.get(key) !== layout) { this.eventOffsetCount -= offsets.size; offsets.clear(); }
    const previousSize = this.eventSizes.get(key);
    if (previousSize != null && rawSize < previousSize) { this.eventOffsetCount -= offsets.size; offsets.clear(); }
    this.eventLayouts.set(key, layout);
    this.eventSizes.set(key, rawSize);
    if (!segments.length) return empty;

    let startIndex = segments.length - 1, startPosition = null;
    const cursor = beforeSeq != null && Number.isSafeInteger(Number(beforeSeq)) ? Number(beforeSeq) : null;
    const cached = cursor == null ? null : offsets.get(cursor);
    if (cached && typeof cached === "object") {
      const index = segments.findIndex(segment => segment.path === cached.path && segment.compressed === cached.compressed && segment.role === cached.role);
      if (index >= 0 && Number.isSafeInteger(cached.offset) && cached.offset >= 0 && cached.offset <= segments[index].rawBytes) {
        startIndex = index;
        startPosition = cached.offset;
      } else offsets.delete(cursor);
    }

    const found = [], state = { found, limit, beforeSeq, sinceSeq, lastSeq: 0, generation: null };
    // Turn-aligned paging, modelled on the native DSH history window. Pages end
    // on a turn boundary once they hold at least `minTurns` complete turns, so a
    // reader never gets half a turn and one gesture spans several turns.
    // `limit` stays the hard ceiling; `turnWindow` is the preferred stop rule.
    if (turnWindow) { state.turns = 0; state.minTurns = turnWindow.minTurns; }
    const done = () => {
      if (found.length >= limit) return true;
      return state.minTurns !== undefined && state.turns >= state.minTurns;
    };
    state.done = done;
    let hasEarlier = false, stopped = false;
    for (let index = startIndex; index >= 0 && !done(); index--) {
      const segment = segments[index];
      const indexed = segment.compressed && Number.isSafeInteger(segment.firstSeq) && Number.isSafeInteger(segment.lastSeq);
      // The newest segment is still scanned to preserve lastSeq/generation.
      // Older sealed blocks with disjoint sequence ranges need no decompression.
      if (index !== startIndex && indexed) {
        if (beforeSeq != null && segment.firstSeq >= Number(beforeSeq)) { this.readStats.segmentsSkipped++; continue; }
        if (segment.lastSeq <= Number(sinceSeq || 0)) { this.readStats.segmentsSkipped++; continue; }
      }
      const unread = this._scanTailSegment(journal, segment, index === startIndex ? startPosition : null, state);
      if (done()) {
        stopped = true;
        hasEarlier = unread || segments.slice(0, index).some(earlier => earlier.rawBytes > 0);
      }
    }
    // The newest segment read from its end has shown the journal's head.
    if (startIndex === segments.length - 1 && startPosition == null) this._seeHead(key, state.lastSeq, state.generation);
    found.reverse();
    for (const row of found) this._cacheOffset(key, offsets, row.event.seq, { path: row.segment.path, compressed: row.segment.compressed, role: row.segment.role, offset: row.offset });
    const events = found.map(row => row.event);
    // A page that stopped on its rule has older events behind it; a page that
    // merely ran out of journal does not. Testing `>= limit` alone would report
    // "no earlier history" for every turn-aligned page and strand the reader.
    return { events, lastSeq: state.lastSeq, generation: state.generation, hasMore: false,
      hasEarlier: stopped && hasEarlier, oldestSeq: events[0]?.seq ?? null, firstOffset: found[0]?.offset ?? null };
  }

  // Remembers the newest sequence a journal was seen to hold through, with the generation of that event, never going back.
  _seeHead(key, seq, generation) {
    const seen = this.eventHeads.get(key);
    if (Number.isSafeInteger(seq) && seq >= (seen?.seq ?? 0)) this.eventHeads.set(key, { seq, generation: generation || null });
  }

  // One page's offsets join the cache, most recent page last; over the global bound the least recently read entries go.
  _cacheOffset(key, offsets, seq, entry) {
    const known = offsets.has(seq);
    offsets.delete(seq);
    offsets.set(seq, entry);
    if (!known) this.eventOffsetCount++;
    if (this.eventOffsetCount > this.eventOffsetLimit) this._trimOffsets(key);
  }

  _trimOffsets(hotKey) {
    while (this.eventOffsetCount > this.eventOffsetLimit) {
      // The Session being read keeps its entries while any other Session holds some; then its own oldest page goes.
      let victimKey = hotKey, victim = null;
      for (const [key, map] of this.eventOffsets) if (map.size && key !== hotKey) { victimKey = key; victim = map; break; }
      victim ||= this.eventOffsets.get(hotKey);
      victim.delete(victim.keys().next().value);
      this.eventOffsetCount--;
      if (!victim.size && victimKey !== hotKey) this.eventOffsets.delete(victimKey);
    }
  }

  _scanTailSegment(journal, segment, startPosition, state) {
    const { found, limit, beforeSeq, sinceSeq, done } = state;
    const full = () => done ? done() : found.length >= limit;
    let fd, data;
    try {
      if (segment.compressed) data = journal.readSegment(segment);
      else {
        try { fd = openSync(segment.path, "r"); }
        catch (error) { if (error.code === "ENOENT") return false; throw error; }
      }
      this.readStats.segmentsRead++;
      const size = data ? data.length : fstatSync(fd).size;
      let position = startPosition == null ? size : Math.max(0, Math.min(size, startPosition));
      let pending = Buffer.alloc(0);
      const chunkSize = 256 * 1024;
      while ((position > 0 || pending.length) && !full()) {
        if (position > 0) {
          const step = Math.min(chunkSize, position);
          position -= step;
          let chunk;
          if (data) chunk = data.subarray(position, position + step);
          else {
            chunk = Buffer.allocUnsafe(step);
            let got = 0;
            while (got < step) {
              const count = readSync(fd, chunk, got, step - got, position + got);
              if (!count) break;
              got += count;
            }
            if (!got) break;
            if (got < step) position += step - got;
            chunk = chunk.subarray(0, got);
          }
          pending = pending.length ? Buffer.concat([chunk, pending]) : chunk;
        }
        let end = pending.length;
        while (end > 0 && !full()) {
          const newline = pending.lastIndexOf(0x0a, end - 1);
          if (newline < 0 && position > 0) break; // partial first line; read further back
          const start = newline < 0 ? 0 : newline + 1;
          const event = this._eventFromLine(pending.subarray(start, end));
          if (event) {
            state.lastSeq = Math.max(state.lastSeq, event.seq);
            state.generation = event.generation || state.generation;
            if ((beforeSeq == null || event.seq < Number(beforeSeq)) && event.seq > Number(sinceSeq || 0)) {
              // Scanning backwards, a turn's `turn_start` is met after all of its
              // later events, so counting it proves that whole turn is covered.
              if (state.minTurns !== undefined && event.type === "turn_start") state.turns++;
              found.push({ event, offset: position + start, segment });
            }
          }
          end = newline < 0 ? 0 : newline;
        }
        pending = pending.subarray(0, end);
      }
      return !!(pending.length && pending.toString("utf8").trim() || position > 0);
    } catch (error) {
      if (error.code === "ENOENT") return false;
      throw error;
    } finally { if (fd !== undefined) closeSync(fd); }
  }

  readEvents(id, { sinceSeq = 0, limit = 1000, tail = false, beforeSeq, turnWindow } = {}) {
    this.read();
    limit = Math.max(1, Math.min(10000, Number(limit) || 1000));
    this._flushForRead(id);
    if (tail) return this._readTailEvents(id, this.historyPath(id), { limit, beforeSeq, sinceSeq, turnWindow });
    return this._readForwardEvents(id, { sinceSeq, limit, beforeSeq });
  }

  // Forward pages read only the segments that can hold an event of
  // (sinceSeq, beforeSeq) and stop at the limit + 1 match, which is all that
  // `hasMore` needs. A page that stops early reports `lastSeq` and `generation`
  // from the range it read; the last page of a replay reads every remaining
  // segment and so reports them for the whole journal. A reader at or past the
  // head this process has seen is answered without reading a segment.
  _readForwardEvents(id, { sinceSeq, limit, beforeSeq }) {
    const events = [];
    let lastSeq = 0, lastGeneration = null, matched = 0;
    const since = Number(sinceSeq) || 0, stop = beforeSeq == null ? null : Number(beforeSeq);
    const key = String(id), seen = this.eventHeads.get(key);
    if (seen && since >= seen.seq) return { events, lastSeq: seen.seq, generation: seen.generation, hasMore: false, hasEarlier: false, oldestSeq: null };
    const consume = line => {
      const event = this._eventFromLine(line);
      if (!event) return false;
      lastSeq = Math.max(lastSeq, event.seq);
      lastGeneration = event.generation || lastGeneration;
      // Sequences only rise within a journal: the first event at or past
      // `beforeSeq` ends the wanted range.
      if (stop !== null && event.seq >= stop) return true;
      if (event.seq <= since) return false;
      matched++;
      if (events.length < limit) events.push(event);
      return matched > limit;
    };
    const journal = this._journal(key);
    let complete = true;
    for (const segment of journal.segments()) {
      // A sealed block indexed wholly outside the range cannot hold a wanted event and is not decompressed.
      if (segment.compressed && Number.isSafeInteger(segment.firstSeq) && Number.isSafeInteger(segment.lastSeq) &&
          (segment.lastSeq <= since || stop !== null && segment.firstSeq >= stop)) { this.readStats.segmentsSkipped++; continue; }
      if (this._readSegmentLines(journal, segment, consume)) { complete = false; break; }
    }
    // Read to the end of the journal: its last sequence is the head.
    if (complete) this._seeHead(key, lastSeq, lastGeneration);
    return { events, lastSeq, generation: lastGeneration, hasMore: matched > events.length, hasEarlier: false, oldestSeq: events[0]?.seq || null };
  }

  // Reads one segment and hands each line to `consume`, which returns true to
  // stop: nothing beyond that line is read.
  _readSegmentLines(journal, segment, consume) {
    const visit = data => {
      let offset = 0, newline;
      while ((newline = data.indexOf(0x0a, offset)) >= 0) {
        if (newline - offset > 16 * 1024 * 1024) throw new AcpError("ACP journal event exceeds limit", "history_corrupt");
        if (consume(data.subarray(offset, newline))) return true;
        offset = newline + 1;
      }
      if (offset < data.length) {
        if (data.length - offset > 16 * 1024 * 1024) throw new AcpError("ACP journal event exceeds limit", "history_corrupt");
        return !!consume(data.subarray(offset));
      }
      return false;
    };
    if (segment.compressed) {
      try { this.readStats.segmentsRead++; return visit(journal.readSegment(segment)); }
      catch (error) { if (error.code !== "ENOENT") throw error; return false; }
    }
    let fd;
    try {
      fd = openSync(segment.path, "r");
      this.readStats.segmentsRead++;
      const buffer = Buffer.allocUnsafe(65536);
      let pending = Buffer.alloc(0), count;
      while ((count = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
        pending = pending.length ? Buffer.concat([pending, buffer.subarray(0, count)]) : buffer.subarray(0, count);
        let offset = 0, newline;
        while ((newline = pending.indexOf(0x0a, offset)) >= 0) {
          if (consume(pending.subarray(offset, newline))) return true;
          offset = newline + 1;
        }
        pending = pending.length ? Buffer.from(pending.subarray(offset)) : Buffer.alloc(0);
        if (pending.length > 16 * 1024 * 1024) throw new AcpError("ACP journal event exceeds limit", "history_corrupt");
      }
      if (pending.length) return !!consume(pending);
      return false;
    } catch (error) { if (error.code !== "ENOENT") throw error; return false; }
    finally { if (fd !== undefined) closeSync(fd); }
  }

  // A few event types across a whole journal, without parsing the rest. A turn
  // ledger needs about one line in 7,000 (95 of 666,878 in the largest journal
  // seen); `readEvents` would still parse every one of them.
  //
  // Each segment is searched once, as text, for the types' own bytes, and only
  // a line containing them is parsed — and kept only if it really is one of the
  // types, since a nested object can carry a `type` of its own. Searching beats
  // testing: one search per block took 64 ms over 430 MB where a byte test on
  // each of 667,000 lines took 1.16 s, most of it in per-line calls.
  //
  // The text is the bytes decoded one per character, which is exact only for
  // ASCII; event types are identifiers. A sealed block indexed wholly at or
  // before `sinceSeq` is skipped without being decompressed, and the loop
  // yields between segments so the Host keeps serving while a large journal is
  // read. Invalid and torn lines are ignored, as everywhere else in a replay.
  async scanEvents(id, { types, sinceSeq = 0, signal } = {}) {
    this.read();
    this._flushForRead(id);
    const key = String(id), journal = this._journal(key);
    // An array, or nothing: a bare string would be searched as characters.
    if (types != null && !Array.isArray(types)) throw new AcpError("ACP event types must be an array of identifiers", "bad_types");
    const wanted = [...new Set(types || [])];
    if (wanted.some(type => typeof type !== "string" || !/^[A-Za-z0-9_]+$/.test(type))) throw new AcpError("ACP event types must be identifiers", "bad_types");
    if (!wanted.length) return [];
    const keep = new Set(wanted);
    const pattern = new RegExp('"type":"(?:' + wanted.join("|") + ')"', "g");
    const since = Number.isSafeInteger(sinceSeq) && sinceSeq > 0 ? sinceSeq : 0;
    const events = [];
    const visit = text => {
      pattern.lastIndex = 0;
      for (let match; (match = pattern.exec(text)); ) {
        // The whole line the hit is in, then on past it: one line is parsed once.
        const start = text.lastIndexOf("\n", match.index) + 1;
        let end = text.indexOf("\n", match.index);
        if (end < 0) end = text.length;
        pattern.lastIndex = end;
        if (end - start > 16 * 1024 * 1024) throw new AcpError("ACP journal event exceeds limit", "history_corrupt");
        const event = this._eventFromLine(Buffer.from(text.slice(start, end), "latin1"));
        if (event && keep.has(event.type) && event.seq > since) events.push(event);
      }
    };
    for (const segment of journal.segments()) {
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new AcpError("ACP journal scan aborted", "history_aborted");
      // The hot tail has no index and is always read. A sealed block whose
      // whole indexed range is at or before `sinceSeq` cannot hold a newer
      // event; one with no index is read rather than trusted.
      if (since > 0 && segment.compressed && Number.isSafeInteger(segment.lastSeq) && segment.lastSeq <= since) { this.readStats.segmentsSkipped++; continue; }
      if (segment.compressed) {
        try { this.readStats.segmentsRead++; visit(journal.readSegment(segment).toString("latin1")); }
        catch (error) { if (error.code !== "ENOENT") throw error; }
      } else this._scanRawText(segment, visit);
      await new Promise(resolve => setImmediate(resolve));
    }
    return events;
  }

  // A raw segment in 64 KB reads. What follows its last newline is carried
  // into the next read, so no line — and no hit — is cut in two by the chunking.
  _scanRawText(segment, visit) {
    let fd;
    try {
      fd = openSync(segment.path, "r");
      this.readStats.segmentsRead++;
      const buffer = Buffer.allocUnsafe(65536);
      let pending = "", count;
      while ((count = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
        const text = pending + buffer.toString("latin1", 0, count);
        const cut = text.lastIndexOf("\n");
        if (cut < 0) {
          if (text.length > 16 * 1024 * 1024) throw new AcpError("ACP journal event exceeds limit", "history_corrupt");
          pending = text;
          continue;
        }
        visit(text.slice(0, cut + 1));
        pending = text.slice(cut + 1);
      }
      if (pending) visit(pending);
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    finally { if (fd !== undefined) closeSync(fd); }
  }

  // Single-pass, bounded-memory counterpart to forward readEvents pagination.
  // Invalid/torn lines are ignored and valid records use the same validation.
  // Sealed blocks indexed outside [sinceSeq, beforeSeq) are not decompressed,
  // and the first event at or past `beforeSeq` ends the stream. A sealed block
  // that begins at or past `beforeSeq` ends it before anything is pinned or
  // read: sequences only rise, so neither it nor anything after it is wanted.
  // A reader at or past the head this process has seen lists, pins and reads
  // nothing.
  async *streamEvents(id, { sinceSeq = 0, beforeSeq, signal } = {}) {
    this.read();
    this._flushForRead(id);
    const throwIfAborted = () => {
      if (!signal?.aborted) return;
      const reason = signal.reason;
      throw reason instanceof Error ? reason : new AcpError(typeof reason === "string" ? reason : "ACP journal streaming aborted", "history_aborted");
    };
    throwIfAborted();
    const since = Number(sinceSeq) || 0, stop = beforeSeq == null ? null : Number(beforeSeq);
    const key = String(id), seen = this.eventHeads.get(key);
    if (seen && since >= seen.seq) return;
    const journal = this._journal(key), views = [];
    let last = 0, lastGeneration = null, complete = true;
    try {
      // Pin every raw inode before the first await/yield. Rolling and base
      // compaction publish a new empty path; these descriptors retain the
      // exact source view even when another session appends during a fork.
      // A raw segment has no index and is always pinned.
      for (const segment of journal.segments()) {
        if (segment.compressed) {
          if (Number.isSafeInteger(segment.lastSeq) && segment.lastSeq <= since) { this.readStats.segmentsSkipped++; continue; }
          if (stop !== null && Number.isSafeInteger(segment.firstSeq) && segment.firstSeq >= stop) { this.readStats.segmentsSkipped++; break; }
          views.push({ segment }); continue;
        }
        let fd;
        try {
          fd = openSync(segment.path, "r");
          const input = createReadStream(segment.path, { fd, highWaterMark: 65536, signal });
          views.push({ segment, input });
        } catch (error) {
          if (fd !== undefined) closeSync(fd);
          if (error.code !== "ENOENT") throw error;
        }
      }
      for (const view of views) {
        throwIfAborted();
        for await (const line of this._streamSegmentLines(journal, view)) {
          throwIfAborted();
          const event = this._eventFromLine(line);
          if (!event) continue;
          if (event.seq > last) { last = event.seq; lastGeneration = event.generation; }
          if (event.seq <= since) continue;
          // Sequences only rise within a journal.
          if (stop !== null && event.seq >= stop) { complete = false; return; }
          yield event;
        }
      }
      throwIfAborted();
    } catch (error) {
      if (signal?.aborted) throwIfAborted();
      if (error.code !== "ENOENT") throw error;
      complete = false;
    } finally {
      for (const view of views) view.input?.destroy();
    }
    // Streamed to the end of the journal: its last sequence is the head.
    if (complete) this._seeHead(key, last, lastGeneration);
  }

  async *_streamSegmentLines(journal, view) {
    const { segment } = view;
    if (segment.compressed) {
      let data;
      try { data = journal.readSegment(segment); }
      catch (error) { if (error.code === "ENOENT") return; throw error; }
      this.readStats.segmentsRead++;
      let offset = 0, newline;
      while ((newline = data.indexOf(0x0a, offset)) >= 0) {
        if (newline - offset > 16 * 1024 * 1024) throw new AcpError("ACP journal event exceeds limit", "history_corrupt");
        yield data.subarray(offset, newline);
        offset = newline + 1;
      }
      if (offset < data.length) {
        if (data.length - offset > 16 * 1024 * 1024) throw new AcpError("ACP journal event exceeds limit", "history_corrupt");
        yield data.subarray(offset);
      }
      return;
    }
    const input = view.input;
    if (!input) return;
    this.readStats.segmentsRead++;
    let pending = Buffer.alloc(0);
    try {
      for await (const chunk of input) {
        pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
        let offset = 0, newline;
        while ((newline = pending.indexOf(0x0a, offset)) >= 0) {
          yield pending.subarray(offset, newline);
          offset = newline + 1;
        }
        pending = Buffer.from(pending.subarray(offset));
        if (pending.length > 16 * 1024 * 1024) throw new AcpError("ACP journal event exceeds limit", "history_corrupt");
      }
      if (pending.length) yield pending;
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    finally { input.destroy(); }
  }

  // The flush of every waiting checkpoint, then the index as it stands: what a shutdown or a reload asks for.
  save() {
    this._ensure();
    const result = this.flush();
    writeJsonSync(indexPath(this.root), this.index, this._writeOptions(true));
    return result;
  }
}
