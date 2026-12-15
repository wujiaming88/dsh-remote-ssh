/** Per-session metadata for the ACP store (dsh-remote-acp/v4): what must be on disk before the Host may act, which admissions may
 * be retired, the file layout and the atomic write every file goes through. Everything here is a function of its arguments; the store
 * (lib/acp-store.js) owns the records in memory and decides when to write. This module is imported by the store and never imports it. */
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { AcpError } from "./acp-core.js";

export const ACP_STORE_V4_SCHEMA = "dsh-remote-acp/v4";
export const ACP_STORE_V4_VERSION = 4;
export const ACP_ADMISSIONS_SCHEMA = "dsh-remote-acp-admissions/v1";
/** One tick of the coalescing flush writes at most this many checkpoint files, and a Session's checkpoints are at least this far apart. */
export const FLUSH_BUDGET = 16;
export const CHECKPOINT_INTERVAL_MS = 50;

// The v3 snapshot file (lib/acp-store.js ACP_STORE_SCHEMA), named here so that this module need not import the store it serves.
const LEGACY_SCHEMA = "dsh-remote-acp/v3";
// Fields of remoteExecution that the next attach snapshot rebuilds. Their change alone never holds a remote operation or an answer.
const DERIVED_EXECUTION = new Set(["lastRemoteSeq", "busy", "pendingTurns", "taskStatus"]);
const TERMINAL_TASK_STATUS = new Set(["closed", "error"]);
// What a settled admission keeps in place of its content.
const TOMBSTONE_FIELDS = ["fingerprint", "turnId", "settledAt"];
const TEMPORARY_FILE = /\.tmp-\d+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// A copy with every object's keys sorted, so that two projections of one content compare equal whatever order their producers
// enumerated their keys in. Arrays keep their order.
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}

/** The part of a record whose change must be on disk before the Host acts on it: the requests the owner is deduplicated by, the
 * owner's identity and diagnosis, a terminal task, closure, the binding and the Session's own identities. */
export function criticalView(record) {
  const source = record || {};
  const execution = source.remoteExecution && typeof source.remoteExecution === "object" ? source.remoteExecution : null;
  return {
    requests: Array.isArray(source.requests) ? canonical(source.requests) : null,
    remoteExecution: execution ? canonical(Object.fromEntries(Object.keys(execution).filter(key => !DERIVED_EXECUTION.has(key)).map(key => [key, execution[key]]))) : null,
    taskStatus: execution && TERMINAL_TASK_STATUS.has(execution.taskStatus) ? execution.taskStatus : null,
    closedAt: source.closedAt ?? null,
    detachedReason: source.detachedReason ?? null,
    side: source.side ?? null,
    dshSessionId: source.dshSessionId ?? "",
    generation: source.generation ?? null,
    sessionId: source.sessionId ?? "",
  };
}

/** 'derived' when only fields the next attach rebuilds differ, 'critical' otherwise. A record without a predecessor is critical. */
export function classifyCommit(prev, next) {
  if (!prev || !next) return "critical";
  return JSON.stringify(criticalView(prev)) === JSON.stringify(criticalView(next)) ? "derived" : "critical";
}

/** The record without its admissions, and the admissions document that keeps them. `admissions` is null when the record never had
 * them; a record that had none yet gets a document with no entries, so that both come back as they were. */
export function splittableAdmissions(record) {
  const { nativeAdmissions, ...rest } = record || {};
  if (!Array.isArray(nativeAdmissions)) return { record: rest, admissions: null };
  const entries = [];
  for (const entry of nativeAdmissions) {
    if (!entry || typeof entry.requestId !== "string" || !entry.requestId) continue;
    entries.push([entry.requestId, entry.content === undefined
      ? Object.fromEntries(TOMBSTONE_FIELDS.filter(key => entry[key] !== undefined).map(key => [key, entry[key]]))
      : { content: entry.content, ...(entry.fingerprint !== undefined ? { fingerprint: entry.fingerprint } : {}) }]);
  }
  return { record: rest, admissions: { schema: ACP_ADMISSIONS_SCHEMA, id: rest.id, entries: Object.fromEntries(entries) } };
}

// A record's keys in their order, with `nativeAdmissions` ahead of `requests` where recordOf writes it.
function withNativeAdmissions(record, nativeAdmissions) {
  const pairs = [];
  let placed = false;
  for (const key of Object.keys(record || {})) {
    if (key === "nativeAdmissions") continue;
    if (key === "requests") { pairs.push(["nativeAdmissions", nativeAdmissions]); placed = true; }
    pairs.push([key, record[key]]);
  }
  if (!placed) pairs.push(["nativeAdmissions", nativeAdmissions]);
  return Object.fromEntries(pairs);
}

/** The v3-shaped record its callers see: the stored record with its admissions back in `nativeAdmissions`. A settled admission is
 * `{ requestId, fingerprint, turnId, settledAt }` and carries no content. Without an admissions document the record is returned as it is. */
export function mergeAdmissions(record, admissions) {
  const entries = admissions && typeof admissions === "object" && admissions.entries && typeof admissions.entries === "object" ? admissions.entries : null;
  if (!entries) return { ...(record || {}) };
  return withNativeAdmissions(record, Object.entries(entries).map(([requestId, entry]) => {
    if (entry && entry.content !== undefined) return { requestId, content: entry.content, ...(entry.fingerprint !== undefined ? { fingerprint: entry.fingerprint } : {}) };
    const tombstone = { requestId };
    for (const key of TOMBSTONE_FIELDS) if (entry && entry[key] !== undefined) tombstone[key] = entry[key];
    return tombstone;
  }));
}

// The turns whose native mirror may hold this request's content: its own, and for a queued message that was injected into a running turn
// instead of starting its own (acp.js steeredResult, promotionResult), that turn.
function mirrorTurnIds(request) {
  if (typeof request.turnId !== "string" || !request.turnId) return null;
  if (request.kind !== "queue") return request.kind === "prompt" || request.kind === "steer" ? [request.turnId] : null;
  const injected = request.steeredResult?.turnId ?? request.promotionResult?.turnId;
  return typeof injected === "string" && injected ? [request.turnId, injected] : [request.turnId];
}

/** Whether an admission may give up its content. Only a request the owner completed or removed (E1), whose native mirror the recorder
 * has confirmed (E2), may: `recordedTurnIds(turnId, requestId, kind)` answers for one turn, and the recorder tells the mirror by kind.
 * A missing or unfinished request, an unknown kind, a turn that cannot be named or an unavailable recorder keeps the content. */
export function evictableAdmission(request, recordedTurnIds) {
  if (!request || typeof request !== "object" || request.status !== "completed" && request.status !== "removed") return false;
  if (typeof recordedTurnIds !== "function") return false;
  const requestId = typeof request.requestId === "string" ? request.requestId : "";
  if (!requestId) return false;
  // A queued message removed before it started has no turn, so nothing to mirror.
  if (request.kind === "queue" && request.status === "removed") return true;
  const mirrors = mirrorTurnIds(request);
  return !!mirrors && mirrors.some(turnId => recordedTurnIds(turnId, requestId, request.kind) === true);
}

/** Replace `path` with `bytes`, all or nothing: a private temporary beside it, written and, when durable, flushed before it takes the
 * name, then the directory entry flushed too. A failure leaves the previous file and no temporary. Returns the bytes written. */
export function writeAtomicSync(path, bytes, { durable = true, syncFile = fsyncSync } = {}) {
  if (typeof syncFile !== "function") throw new TypeError("syncFile must be a function");
  const data = Buffer.isBuffer(bytes) ? bytes
    : bytes instanceof Uint8Array ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : typeof bytes === "string" ? Buffer.from(bytes, "utf8") : null;
  if (!data) throw new TypeError("Metadata bytes must be a string, a Buffer or a typed array");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + ".tmp-" + process.pid + "-" + randomUUID();
  let fd;
  try {
    fd = openSync(tmp, "wx", 0o600);
    for (let offset = 0; offset < data.length;) offset += writeSync(fd, data, offset, data.length - offset);
    if (durable) syncFile(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(tmp, path);
  } catch (error) {
    if (fd !== undefined) { try { closeSync(fd); } catch { /* the first failure is the one reported */ } }
    try { unlinkSync(tmp); } catch { /* never created, or already renamed */ }
    throw error;
  }
  if (durable && process.platform !== "win32") {
    const directory = openSync(dirname(path), "r");
    try { syncFile(directory); } finally { closeSync(directory); }
  }
  return data.length;
}

/** Whether a file name is one of the temporaries writeAtomicSync leaves behind only when the Host dies mid-write. */
export const isTemporaryFile = name => TEMPORARY_FILE.test(String(name));

/** Counters the store keeps of its own work, read into the start and stop logs. Plain numbers, nothing scheduled. */
export function createMetadataMetrics() {
  return { commitWrites: 0, commitBytes: 0, commitMaxMs: 0, checkpointWrites: 0, checkpointBytes: 0, coalescedFrames: 0, flushMaxMs: 0,
    admissionTombstones: 0, journalFlushes: 0, loadMs: 0, migrationMs: 0, records: 0, dirtyNow: 0 };
}

/** Which dirty records one tick writes, in the order they were marked: at most `budget`, none written less than `minIntervalMs` ago.
 * The rest are deferred and stay dirty, so a Session's last state is the one written in the end. */
export function planFlushBatch(dirtyKeys, { budget = FLUSH_BUDGET, lastWrittenAt = new Map(), now, minIntervalMs = CHECKPOINT_INTERVAL_MS } = {}) {
  if (!Number.isSafeInteger(budget) || budget < 1) throw new TypeError("The flush budget must be a positive integer");
  if (!Number.isFinite(now)) throw new TypeError("The flush time must be a finite number");
  const write = [], deferred = [];
  for (const key of dirtyKeys) {
    const last = lastWrittenAt.get(key);
    if (write.length < budget && (last === undefined || now - last >= minIntervalMs)) write.push(key);
    else deferred.push(key);
  }
  return { write, deferred };
}

// File names are the identity in hex, as the journals beside the store name theirs, so that no identity reaches a path as text.
const hex = value => Buffer.from(String(value), "utf8").toString("hex");

/** The v4 directory that replaces the v3 file: `sessions.json` becomes `sessions/`. */
export function v4Root(storePath) {
  if (typeof storePath !== "string" || !storePath) throw new TypeError("storePath must be a non-empty string");
  return storePath.endsWith(".json") ? storePath.slice(0, -5) : storePath + ".v4";
}
export const decodeHex = value => Buffer.from(value, "hex").toString("utf8");
export const indexPath = root => join(root, "index.json");
export const recordPath = (root, id) => join(root, "records", hex(id) + ".json");
export const admissionsPath = (root, id) => join(root, "admissions", hex(id) + ".json");
// An operation id is whatever a caller supplied, so its file is named by digest.
export const forkOperationPath = (root, operationId) => join(root, "operations", "forks", createHash("sha256").update(String(operationId), "utf8").digest("hex") + ".json");

/** Parsed JSON, or undefined when there is no file. Corrupt JSON throws, and is the store's to report. */
export function readJsonSync(path) {
  let raw;
  try { raw = readFileSync(path, "utf8"); }
  catch (error) { if (error.code === "ENOENT") return undefined; throw error; }
  return JSON.parse(raw);
}

export function writeJsonSync(path, value, options) {
  return writeAtomicSync(path, Buffer.from(JSON.stringify(value), "utf8"), options);
}

/** Write one Session's record file, its admissions left out, and say which admissions document belongs beside it. */
export function saveRecordSync(root, record, options) {
  const { record: plain, admissions } = splittableAdmissions(record);
  if (typeof plain.id !== "string" || !plain.id) throw new AcpError("ACP record id is required", "store_corrupt");
  return { bytes: writeJsonSync(recordPath(root, plain.id), plain, options), plain, admissions };
}

/** The v3-shaped record: the record file with its admissions document merged back in. Null when there is no record file. */
export function loadRecordSync(root, id) {
  const plain = readJsonSync(recordPath(root, id));
  if (plain === undefined) return null;
  return mergeAdmissions(plain, readJsonSync(admissionsPath(root, id)) ?? null);
}

/** What the binding index keeps of a Session: enough to find and bind it again without reading its record. */
export function indexEntryOf(record) {
  return { dshSessionId: record.dshSessionId ?? "", profileId: record.profileId ?? "", workspaceId: record.workspaceId ?? "", agent: record.agent ?? "", cwd: record.cwd ?? "", createdAt: record.createdAt ?? null };
}

/** `incoming` admissions with every settled admission `stored` still holds: a tombstone outlives any record that does not list
 * it, because only its content was given up. The incoming document itself when nothing is carried. */
export function admissionsWithSettled(incoming, stored) {
  const previous = stored && typeof stored === "object" && stored.entries && typeof stored.entries === "object" ? stored.entries : null;
  if (!previous) return incoming;
  const entries = incoming && incoming.entries ? incoming.entries : {};
  if (!Object.entries(previous).some(([requestId, entry]) => entry && entry.content === undefined && !Object.hasOwn(entries, requestId))) return incoming;
  // The stored order stands: every admission keeps its place, the incoming content replaces the stored, and a settled
  // admission the record does not list stays where it was.
  const merged = [];
  for (const [requestId, entry] of Object.entries(previous)) {
    if (Object.hasOwn(entries, requestId)) merged.push([requestId, entries[requestId]]);
    else if (entry && entry.content === undefined) merged.push([requestId, entry]);
  }
  for (const [requestId, entry] of Object.entries(entries)) if (!Object.hasOwn(previous, requestId)) merged.push([requestId, entry]);
  return { ...(incoming || { schema: ACP_ADMISSIONS_SCHEMA, id: stored.id }), entries: Object.fromEntries(merged) };
}

/** Everything the one-time v3 → v4 migration writes, as data: the binding index (written last, as the mark of completion), one record
 * per file, the admissions documents and one file per fork operation. The caller supplies the legacy file's size and digest and the
 * time, so the plan is a function of its input alone. A file that is not a v3 snapshot, or holds one identity twice, is refused. */
export function planMigration(v3Json, { legacy = null, migratedAt = null } = {}) {
  const source = typeof v3Json === "string" ? JSON.parse(v3Json) : v3Json;
  if (!source || source.schema !== LEGACY_SCHEMA || source.version !== 3 || !Array.isArray(source.sessions)) throw new AcpError("Unsupported ACP snapshot schema; only a v3 snapshot can be migrated", "store_schema_unsupported");
  if (source.forkOperations != null && !Array.isArray(source.forkOperations)) throw new AcpError("Invalid fork operations", "store_corrupt");
  const sessions = new Map(), records = [], admissions = [];
  for (const record of source.sessions) {
    if (!record || typeof record.id !== "string" || !record.id) throw new AcpError("Invalid v3 ACP record identity", "store_corrupt");
    if (sessions.has(record.id)) throw new AcpError("Duplicate ACP record identity: " + record.id, "store_corrupt");
    sessions.set(record.id, indexEntryOf(record));
    const split = splittableAdmissions(record);
    records.push({ id: record.id, record: split.record });
    if (split.admissions) admissions.push({ id: record.id, admissions: split.admissions });
  }
  return { index: { schema: ACP_STORE_V4_SCHEMA, version: ACP_STORE_V4_VERSION, migratedAt, legacy, sessions: Object.fromEntries(sessions) }, records, admissions,
    forkOps: (source.forkOperations || []).map(op => ({ operationId: op.operationId, op })) };
}
