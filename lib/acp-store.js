/** Versioned snapshots and separately paged event journals. Host owns the path. */
import { readFileSync, mkdirSync, writeFileSync, renameSync, createReadStream, openSync, readSync, closeSync, fstatSync, unlinkSync } from "node:fs";
import { mkdir as mkdirAsync } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join, isAbsolute, resolve } from "node:path";
import { AcpError, isAcpAgent } from "./acp-core.js";
import { RollingNdjsonJournal } from "./rolling-ndjson.js";

export const ACP_STORE_SCHEMA = "dsh-remote-acp/v3";
export const ACP_STORE_VERSION = 3;
export const ACP_RECORD_VERSION = 3;
export const ACP_EVENT_VERSION = 1;

function validateRecord(record) {
  if (!record || record.recordVersion !== ACP_RECORD_VERSION) throw new AcpError("Unsupported ACP record schema; existing data is not migrated", "store_schema_unsupported");
  const strings = ["id", "profileId", "workspaceId", "agent", "cwd", "remotePath", "configuredRemotePath", "remoteRuntimeDir", "agentPath", "sessionId", "dshSessionId", "permission", "requestedPermission", "generation"];
  if (strings.some(key => typeof record[key] !== "string") || !record.id || !record.generation || !isAcpAgent(record.agent)) throw new AcpError("Invalid v3 ACP record identity", "store_corrupt");
  if (!Number.isSafeInteger(record.eventSeq) || record.eventSeq < 0 || !Number.isFinite(record.createdAt) || !Number.isFinite(record.updatedAt)) throw new AcpError("Invalid v3 ACP record sequence/timestamps", "store_corrupt");
  if (!record.config || typeof record.config !== "object" || !Array.isArray(record.commands) || !Array.isArray(record.requests)) throw new AcpError("Invalid v3 ACP record state", "store_corrupt");
  return record;
}

export class AcpStore {
  constructor(opts) {
    const o = opts || {};
    if (typeof o.storePath !== "string" || !isAbsolute(o.storePath)) throw new AcpError("Host must provide an absolute v3 ACP storePath", "store_path_required");
    this.path = resolve(o.storePath);
    this.records = null;
    // Byte offsets are an in-memory pagination cache only. They are never part
    // of the journal format and a shrink/rewrite falls back to a fresh scan.
    this.eventOffsets = new Map();
    this.eventSizes = new Map();
    this.eventLayouts = new Map();
    this.eventDirectoryReady = null;
    this.journals = new Map();
    this.journalBlockBytes = o.journalBlockBytes;
    this.journalMaxSealBytes = o.journalMaxSealBytes;
    // Guests of the write path, told of every event once the journal holds it,
    // and the per-Session files they keep beside their journals.
    this.appendObservers = [];
    this.derivedSuffixes = new Set();
  }

  read() {
    if (this.records) return this.records;
    try {
      const raw = JSON.parse(readFileSync(this.path, "utf8"));
      if (!raw || raw.schema !== ACP_STORE_SCHEMA || raw.version !== ACP_STORE_VERSION) throw new AcpError("Unsupported ACP snapshot schema; choose a fresh v3 storePath. Existing data is untouched", "store_schema_unsupported");
      if (!Array.isArray(raw.sessions)) throw new Error("Invalid sessions snapshot");
      if (raw.forkOperations != null && (!Array.isArray(raw.forkOperations) || raw.forkOperations.some(op => !op || typeof op.operationId !== "string" || typeof op.outcome !== "string"))) throw new Error("Invalid fork operations");
      this.records = { schema: ACP_STORE_SCHEMA, version: ACP_STORE_VERSION, sessions: raw.sessions.map(validateRecord), forkOperations: raw.forkOperations || [] };
    } catch (e) {
      if (e instanceof AcpError) throw e;
      if (e.code !== "ENOENT") throw new AcpError("ACP store unreadable: " + e.message, "store_corrupt");
      this.records = { schema: ACP_STORE_SCHEMA, version: ACP_STORE_VERSION, sessions: [] };
    }
    return this.records;
  }

  list() {
    return this.read().sessions.slice();
  }

  get(id) {
    const key = String(id || "");
    return this.read().sessions.find(function (s) { return String(s.id) === key; }) || null;
  }

  upsert(record) {
    if (!record || !record.id) throw new AcpError("ACP record id is required", "store_corrupt");
    const data = this.read();
    const key = String(record.id);
    const idx = data.sessions.findIndex(function (s) { return String(s.id) === key; });
    const next = validateRecord(idx >= 0 ? { ...data.sessions[idx], ...record } : record);
    const previous = data.sessions;
    data.sessions = idx >= 0 ? data.sessions.map((item, i) => i === idx ? next : item) : [...data.sessions, next];
    try { this.save(); } catch (error) { data.sessions = previous; throw error; }
    return this.get(key);
  }

  getForkOperation(operationId) {
    return this.read().forkOperations?.find(op => op.operationId === String(operationId)) || null;
  }

  saveForkOperation(operation) {
    const data = this.read(), previous = data.forkOperations;
    data.forkOperations = [...(previous || []).filter(op => op.operationId !== operation.operationId), { ...operation }];
    try { this.save(); } catch (error) { data.forkOperations = previous; throw error; }
    return operation;
  }

  remove(id) {
    const data = this.read();
    const key = String(id || "");
    const before = data.sessions.length;
    data.sessions = data.sessions.filter(function (s) { return String(s.id) !== key; });
    const removed = data.sessions.length !== before;
    if (removed) {
      this.save();
      this.eventOffsets.delete(key);
      this.eventSizes.delete(key);
      this.eventLayouts.delete(key);
      const file = join(this.path + ".events", Buffer.from(key).toString("hex") + ".ndjson"); // fixed directory + hex-only basename
      if (dirname(file) !== this.path + ".events") throw new AcpError("Invalid history path", "bad_path");
      this._journal(key).remove();
      this.journals.delete(key);
      // What was derived from the journal goes with it. It is best effort: the
      // record and the journal are gone, and a leftover cache file harms no one.
      for (const suffix of this.derivedSuffixes) {
        try { unlinkSync(this.derivedPath(key, suffix)); } catch { /* derived */ }
      }
    }
    return removed;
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
  segmentsOf(id) { this.read(); return this._journal(id).segments(); }
  readSegment(id, segment) { return this._journal(id).readSegment(segment); }

  historyPath(id) {
    // Small and pre-upgrade journals retain their original path. An oversized
    // legacy base instead exposes its independent hot tail to diagnostic users.
    return this._journal(id).activePath;
  }

  compactBase(id) {
    this.read();
    return this._journal(id).compactBase();
  }

  appendEvent(id, event) {
    this.read();
    if (event.eventVersion !== ACP_EVENT_VERSION) throw new AcpError("Unsupported ACP event schema", "history_schema_unsupported");
    mkdirSync(this.path + ".events", { recursive: true, mode: 0o700 });
    // Leading newline isolates a torn final write after a crash.
    this._journal(id).append("\n" + JSON.stringify(event) + "\n");
    if (this.appendObservers.length) this._appended(id, [event]);
  }

  // Forks serialize their batches, so one asynchronous append preserves journal
  // order while avoiding one synchronous filesystem operation per event.
  async appendEvents(id, events, serialized = null) {
    this.read();
    if (!Array.isArray(events) || serialized !== null && (!Array.isArray(serialized) || serialized.length !== events.length)) throw new AcpError("ACP event batch must be an array", "history_corrupt");
    const data = events.map((event, index) => {
      if (event.eventVersion !== ACP_EVENT_VERSION) throw new AcpError("Unsupported ACP event schema", "history_schema_unsupported");
      const line = serialized === null ? JSON.stringify(event) : serialized[index];
      if (typeof line !== "string") throw new AcpError("Invalid serialized ACP event batch", "history_corrupt");
      return "\n" + line + "\n";
    }).join("");
    if (!data) return;
    if (!this.eventDirectoryReady) {
      this.eventDirectoryReady = mkdirAsync(this.path + ".events", { recursive: true, mode: 0o700 }).catch(error => {
        this.eventDirectoryReady = null; throw error;
      });
    }
    await this.eventDirectoryReady;
    this._journal(id).append(data);
    if (this.appendObservers.length) this._appended(id, events);
  }

  _eventFromString(line) {
    line = line.replace(/\r$/, "");
    if (!line.trim()) return null;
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
    if (!offsets) { offsets = new Map(); this.eventOffsets.set(key, offsets); }
    const layout = segments.map(segment => `${segment.path}\0${segment.compressed}\0${segment.role}`).join("\0");
    const rawSize = segments.reduce((sum, segment) => sum + segment.rawBytes, 0);
    if (this.eventLayouts.get(key) != null && this.eventLayouts.get(key) !== layout) offsets.clear();
    const previousSize = this.eventSizes.get(key);
    if (previousSize != null && rawSize < previousSize) offsets.clear();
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
        if (beforeSeq != null && segment.firstSeq >= Number(beforeSeq)) continue;
        if (segment.lastSeq <= Number(sinceSeq || 0)) continue;
      }
      const unread = this._scanTailSegment(journal, segment, index === startIndex ? startPosition : null, state);
      if (done()) {
        stopped = true;
        hasEarlier = unread || segments.slice(0, index).some(earlier => earlier.rawBytes > 0);
      }
    }
    found.reverse();
    for (const row of found) offsets.set(row.event.seq, { path: row.segment.path, compressed: row.segment.compressed, role: row.segment.role, offset: row.offset });
    const events = found.map(row => row.event);
    // A page that stopped on its rule has older events behind it; a page that
    // merely ran out of journal does not. Testing `>= limit` alone would report
    // "no earlier history" for every turn-aligned page and strand the reader.
    return { events, lastSeq: state.lastSeq, generation: state.generation, hasMore: false,
      hasEarlier: stopped && hasEarlier, oldestSeq: events[0]?.seq ?? null, firstOffset: found[0]?.offset ?? null };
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
    if (tail) return this._readTailEvents(id, this.historyPath(id), { limit, beforeSeq, sinceSeq, turnWindow });
    const events = [];
    let lastSeq = 0, lastGeneration = null, matched = 0;
    const consume = line => {
      const event = this._eventFromLine(line);
      if (!event) return;
      lastSeq = Math.max(lastSeq, event.seq);
      lastGeneration = event.generation || lastGeneration;
      if (beforeSeq != null && event.seq >= Number(beforeSeq)) return;
      if (event.seq <= sinceSeq) return;
      matched++;
      if (events.length < limit) events.push(event);
    };
    const journal = this._journal(id);
    for (const segment of journal.segments()) this._readSegmentLines(journal, segment, consume);
    return { events, lastSeq, generation: lastGeneration, hasMore: matched > events.length, hasEarlier: false, oldestSeq: events[0]?.seq || null };
  }

  _readSegmentLines(journal, segment, consume) {
    const visit = data => {
      let offset = 0, newline;
      while ((newline = data.indexOf(0x0a, offset)) >= 0) {
        if (newline - offset > 16 * 1024 * 1024) throw new AcpError("ACP journal event exceeds limit", "history_corrupt");
        consume(data.subarray(offset, newline));
        offset = newline + 1;
      }
      if (offset < data.length) {
        if (data.length - offset > 16 * 1024 * 1024) throw new AcpError("ACP journal event exceeds limit", "history_corrupt");
        consume(data.subarray(offset));
      }
    };
    if (segment.compressed) {
      try { visit(journal.readSegment(segment)); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      return;
    }
    let fd;
    try {
      fd = openSync(segment.path, "r");
      const buffer = Buffer.allocUnsafe(65536);
      let pending = Buffer.alloc(0), count;
      while ((count = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
        pending = pending.length ? Buffer.concat([pending, buffer.subarray(0, count)]) : buffer.subarray(0, count);
        let offset = 0, newline;
        while ((newline = pending.indexOf(0x0a, offset)) >= 0) {
          consume(pending.subarray(offset, newline));
          offset = newline + 1;
        }
        pending = pending.length ? Buffer.from(pending.subarray(offset)) : Buffer.alloc(0);
        if (pending.length > 16 * 1024 * 1024) throw new AcpError("ACP journal event exceeds limit", "history_corrupt");
      }
      if (pending.length) consume(pending);
    } catch (error) { if (error.code !== "ENOENT") throw error; }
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
      if (since > 0 && segment.compressed && Number.isSafeInteger(segment.lastSeq) && segment.lastSeq <= since) continue;
      if (segment.compressed) {
        try { visit(journal.readSegment(segment).toString("latin1")); }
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
  async *streamEvents(id, { sinceSeq = 0, beforeSeq, signal } = {}) {
    this.read();
    const throwIfAborted = () => {
      if (!signal?.aborted) return;
      const reason = signal.reason;
      throw reason instanceof Error ? reason : new AcpError(typeof reason === "string" ? reason : "ACP journal streaming aborted", "history_aborted");
    };
    throwIfAborted();
    const journal = this._journal(id), views = [];
    try {
      // Pin every raw inode before the first await/yield. Rolling and base
      // compaction publish a new empty path; these descriptors retain the
      // exact source view even when another session appends during a fork.
      for (const segment of journal.segments()) {
        if (segment.compressed) { views.push({ segment }); continue; }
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
          if (!event || beforeSeq != null && event.seq >= Number(beforeSeq) || event.seq <= sinceSeq) continue;
          yield event;
        }
      }
      throwIfAborted();
    } catch (error) {
      if (signal?.aborted) throwIfAborted();
      if (error.code !== "ENOENT") throw error;
    } finally {
      for (const view of views) view.input?.destroy();
    }
  }

  async *_streamSegmentLines(journal, view) {
    const { segment } = view;
    if (segment.compressed) {
      let data;
      try { data = journal.readSegment(segment); }
      catch (error) { if (error.code === "ENOENT") return; throw error; }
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

  save() {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = this.path + ".tmp-" + process.pid + "-" + randomUUID();
    writeFileSync(tmp, JSON.stringify(this.read(), null, 2), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}

