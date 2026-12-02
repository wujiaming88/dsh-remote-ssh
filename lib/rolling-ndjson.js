/** Append-only NDJSON with a raw hot tail and atomically published gzip blocks. */
import {
  chmodSync, closeSync, constants, createReadStream, existsSync, fchmodSync, fstatSync,
  fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  renameSync, rmSync, statSync, unlinkSync, writeSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

export const ROLLING_NDJSON_VERSION = 1;
export const DEFAULT_ROLLING_BLOCK_BYTES = 256 * 1024;
const DEFAULT_MAX_SEAL_BYTES = 32 * 1024 * 1024;
const MAX_LEGACY_RECORD_BYTES = 16 * 1024 * 1024;
const fail = (code, message) => Object.assign(new Error(message), { code });
const sizeOf = path => { try { return statSync(path).size; } catch (error) { if (error.code === 'ENOENT') return 0; throw error; } };
const pad = value => String(value).padStart(12, '0');

function emptyManifest() {
  return { version: ROLLING_NDJSON_VERSION, nextBlock: 1, nextBase: 1,
    legacyMode: false, sealedBase: false, sealedHot: false, baseBlocks: [], blocks: [] };
}

function validateEntry(entry, directory) {
  if (!entry || typeof entry.file !== 'string' || !/^[\w.-]+\.ndjson\.gz$/.test(entry.file) ||
      !Number.isSafeInteger(entry.rawBytes) || entry.rawBytes < 0 ||
      !Number.isSafeInteger(entry.gzipBytes) || entry.gzipBytes < 1) throw fail('journal_corrupt', 'Invalid rolling NDJSON block entry');
  for (const key of ['firstSeq', 'lastSeq', 'eventCount', 'firstTs', 'lastTs']) {
    if (entry[key] != null && (!Number.isFinite(entry[key]) || entry[key] < 0)) throw fail('journal_corrupt', 'Invalid rolling NDJSON block index');
  }
  return { ...entry, path: join(directory, entry.file), compressed: true };
}

/**
 * The original path remains the hot file for normal journals. A pre-existing
 * huge file becomes an immutable base and new writes move to hot.ndjson; this
 * avoids a multi-hundred-MiB synchronous seal on the first append after upgrade.
 */
export class RollingNdjsonJournal {
  constructor(options) {
    const o = options || {};
    if (typeof o.path !== 'string' || !isAbsolute(o.path)) throw fail('bad_path', 'Rolling NDJSON requires an absolute path');
    this.path = resolve(o.path);
    this.directory = this.path + '.segments';
    this.hotPath = join(this.directory, 'hot.ndjson');
    this.manifestPath = join(this.directory, 'index.json');
    this.blockBytes = Number(o.blockBytes) > 0 ? Math.floor(Number(o.blockBytes)) : DEFAULT_ROLLING_BLOCK_BYTES;
    this.maxSealBytes = Number(o.maxSealBytes) > 0 ? Math.floor(Number(o.maxSealBytes)) : DEFAULT_MAX_SEAL_BYTES;
    if (this.maxSealBytes < this.blockBytes) throw fail('bad_limits', 'maxSealBytes must not be smaller than blockBytes');
    this.gzipLevel = o.gzipLevel ?? 6;
    this.durable = o.durable === true;
    this.syncFile = o.syncFile || fsyncSync;
    this.inspectBlock = typeof o.inspectBlock === 'function' ? o.inspectBlock : () => ({});
    this._state = null;
    this._revision = 0;
    this._compacting = null;
    this._removed = false;
  }

  get revision() { return this._revision; }

  _ensureDirectory() {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const stat = lstatSync(this.directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw fail('unsafe_directory', 'Rolling NDJSON segment path must be a real directory');
    chmodSync(this.directory, 0o700);
  }

  _syncDirectory() {
    if (!this.durable) return;
    const fd = openSync(this.directory, 'r');
    try { this.syncFile(fd); } finally { closeSync(fd); }
  }

  _writePrivate(path, bytes, flag = 'wx') {
    const fd = openSync(path, flag, 0o600);
    try {
      const data = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
      for (let offset = 0; offset < data.length;) offset += writeSync(fd, data, offset, data.length - offset);
      if (this.durable) this.syncFile(fd);
    } finally { closeSync(fd); }
  }

  _checkPrivateFd(fd) {
    const stat = fstatSync(fd);
    if (!stat.isFile() || this.durable && (stat.nlink !== 1 || (stat.mode & 0o077) || process.getuid && stat.uid !== process.getuid())) {
      throw fail('unsafe_file', 'Rolling NDJSON files must be private regular files');
    }
  }

  _readFile(path) {
    const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try { this._checkPrivateFd(fd); return readFileSync(fd); } finally { closeSync(fd); }
  }

  _readManifest() {
    let value;
    try { value = JSON.parse(this._readFile(this.manifestPath).toString('utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') return emptyManifest();
      throw fail('journal_corrupt', 'Rolling NDJSON manifest is unreadable: ' + error.message);
    }
    if (!value || value.version !== ROLLING_NDJSON_VERSION || !Array.isArray(value.blocks) || !Array.isArray(value.baseBlocks) ||
        !Number.isSafeInteger(value.nextBlock) || value.nextBlock < 1 || !Number.isSafeInteger(value.nextBase) || value.nextBase < 1 ||
        typeof value.legacyMode !== 'boolean' || typeof value.sealedBase !== 'boolean' || typeof value.sealedHot !== 'boolean') {
      throw fail('journal_corrupt', 'Unsupported or invalid rolling NDJSON manifest');
    }
    return { ...value, baseBlocks: value.baseBlocks.map(entry => validateEntry(entry, this.directory)),
      blocks: value.blocks.map(entry => validateEntry(entry, this.directory)) };
  }

  _saveManifest() {
    if (this._removed) throw fail('journal_removed', 'Rolling NDJSON journal was removed');
    this._ensureDirectory();
    const temporary = this.manifestPath + '.tmp-' + process.pid + '-' + randomUUID();
    const serializable = { ...this._state,
      baseBlocks: this._state.baseBlocks.map(({ file, rawBytes, gzipBytes, firstSeq, lastSeq, eventCount, firstTs, lastTs }) => ({ file, rawBytes, gzipBytes, ...(firstSeq != null ? { firstSeq } : {}), ...(lastSeq != null ? { lastSeq } : {}), ...(eventCount != null ? { eventCount } : {}), ...(firstTs != null ? { firstTs } : {}), ...(lastTs != null ? { lastTs } : {}) })),
      blocks: this._state.blocks.map(({ file, rawBytes, gzipBytes, firstSeq, lastSeq, eventCount, firstTs, lastTs }) => ({ file, rawBytes, gzipBytes, ...(firstSeq != null ? { firstSeq } : {}), ...(lastSeq != null ? { lastSeq } : {}), ...(eventCount != null ? { eventCount } : {}), ...(firstTs != null ? { firstTs } : {}), ...(lastTs != null ? { lastTs } : {}) })) };
    this._writePrivate(temporary, JSON.stringify(serializable));
    renameSync(temporary, this.manifestPath);
    this._syncDirectory();
    this._revision++;
  }

  _truncate(path) {
    if (!existsSync(path)) return;
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink()) throw fail('unsafe_file', 'Rolling NDJSON hot path must be a regular file');
    // Replace the inode instead of truncating it in place. A replay that already
    // opened the old hot file can finish its stable view without seeing zeroes.
    const temporary = join(dirname(path), '.rolling-empty-' + process.pid + '-' + randomUUID());
    this._writePrivate(temporary, Buffer.alloc(0));
    renameSync(temporary, path);
    if (this.durable) {
      const fd = openSync(dirname(path), 'r');
      try { this.syncFile(fd); } finally { closeSync(fd); }
    }
  }

  _load() {
    if (this._removed) throw fail('journal_removed', 'Rolling NDJSON journal was removed');
    if (this._state) return this._state;
    this._state = this._readManifest();
    // A published block is authoritative while its old hot bytes are truncated.
    // Recovery finishes that already-committed step; readers never see duplicates.
    if (this._state.sealedBase) {
      this._truncate(this.path);
      this._state.sealedBase = false;
      this._saveManifest();
    }
    if (this._state.sealedHot) {
      this._truncate(this.hotPath);
      this._state.sealedHot = false;
      this._saveManifest();
    }
    return this._state;
  }

  get activePath() { return this._load().legacyMode ? this.hotPath : this.path; }

  append(value) {
    const data = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
    if (!data.length) return;
    const state = this._load();
    let active = state.legacyMode ? this.hotPath : this.path;
    let size = sizeOf(active);
    if (size > 0 && size + data.length > this.blockBytes) {
      if (!state.legacyMode && size > this.maxSealBytes) {
        // The old file is now immutable. New events go to an independent hot tail.
        state.legacyMode = true;
        this._saveManifest();
        active = this.hotPath;
        size = sizeOf(active);
      } else if (size <= this.maxSealBytes) {
        this._sealActive();
        active = state.legacyMode ? this.hotPath : this.path;
        size = sizeOf(active);
      }
    }
    if (state.legacyMode && size > 0 && size + data.length > this.blockBytes && size <= this.maxSealBytes) this._sealActive();
    active = state.legacyMode ? this.hotPath : this.path;
    if (state.legacyMode) this._ensureDirectory();
    else mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const fd = openSync(active, constants.O_CREAT | constants.O_WRONLY | constants.O_APPEND | (constants.O_NOFOLLOW || 0), 0o600);
    try {
      this._checkPrivateFd(fd); fchmodSync(fd, 0o600);
      for (let offset = 0; offset < data.length;) offset += writeSync(fd, data, offset, data.length - offset);
      if (this.durable) this.syncFile(fd);
    } finally { closeSync(fd); }
    this._revision++;
  }

  _sealActive() {
    const state = this._load();
    const active = state.legacyMode ? this.hotPath : this.path;
    if (sizeOf(active) === 0) return;
    const raw = this._readFile(active);
    if (!raw.length) return;
    if (raw.length > this.maxSealBytes) {
      if (!state.legacyMode) { state.legacyMode = true; this._saveManifest(); return; }
      throw fail('journal_block_too_large', 'Rolling NDJSON hot block exceeds the sealing budget');
    }
    this._ensureDirectory();
    const name = 'block-' + pad(state.nextBlock++) + '.ndjson.gz';
    const target = join(this.directory, name), temporary = target + '.tmp-' + process.pid + '-' + randomUUID();
    this._writePrivate(temporary, gzipSync(raw, { level: this.gzipLevel }));
    renameSync(temporary, target);
    this._syncDirectory();
    const entry = validateEntry({ file: name, rawBytes: raw.length, gzipBytes: sizeOf(target), ...this.inspectBlock(raw) }, this.directory);
    state.blocks.push(entry);
    if (state.legacyMode) state.sealedHot = true; else state.sealedBase = true;
    this._saveManifest();
    this._truncate(active);
    if (state.legacyMode) state.sealedHot = false; else state.sealedBase = false;
    this._saveManifest();
  }

  /** Seal the current hot suffix. Ordinary appends roll automatically. */
  seal() { this._load(); this._sealActive(); }

  segments() {
    const state = this._load();
    const segments = [];
    const rawBaseSize = sizeOf(this.path);
    if (state.legacyMode) {
      if (rawBaseSize > 0) segments.push({ path: this.path, compressed: false, role: 'base', rawBytes: rawBaseSize });
      else for (const entry of state.baseBlocks) segments.push({ ...entry, role: 'base' });
      for (const entry of state.blocks) segments.push({ ...entry, role: 'block' });
      if (sizeOf(this.hotPath) > 0) segments.push({ path: this.hotPath, compressed: false, role: 'hot', rawBytes: sizeOf(this.hotPath) });
    } else {
      if (rawBaseSize === 0) for (const entry of state.baseBlocks) segments.push({ ...entry, role: 'base' });
      for (const entry of state.blocks) segments.push({ ...entry, role: 'block' });
      if (rawBaseSize > 0) segments.push({ path: this.path, compressed: false, role: 'hot', rawBytes: rawBaseSize });
    }
    return segments;
  }

  readSegment(segment) {
    if (!segment.compressed) return this._readFile(segment.path);
    const compressed = this._readFile(segment.path);
    const raw = gunzipSync(compressed, { maxOutputLength: segment.rawBytes + 1 });
    if (raw.length !== segment.rawBytes) throw fail('journal_corrupt', 'Rolling NDJSON block size differs from its index');
    return raw;
  }

  retainedBytes() {
    let bytes = 0;
    for (const segment of this.segments()) bytes += segment.compressed ? segment.gzipBytes : sizeOf(segment.path);
    return bytes;
  }

  /**
   * Compress an immutable oversized legacy base in record-aligned blocks. New
   * appends continue in the independent hot tail while this awaits between blocks.
   */
  compactBase() {
    if (this._compacting) return this._compacting;
    this._compacting = (async () => {
      if (this._removed) return { compressed: 0, bytes: 0, cancelled: true };
      const state = this._load();
      if (sizeOf(this.path) === 0) return { compressed: 0, bytes: 0 };
      // Resume may explicitly compact a large legacy file before any new append.
      // Publish legacyMode first so concurrent writes move to the independent hot.
      if (!state.legacyMode) {
        if (sizeOf(this.path) <= this.maxSealBytes) return { compressed: 0, bytes: 0 };
        state.legacyMode = true;
        this._saveManifest();
      }
      this._ensureDirectory();
      const entries = [];
      let pending = Buffer.alloc(0), sequence = 0;
      const publish = async raw => {
        if (!raw.length || this._removed) return;
        const name = 'base-' + pad(++sequence) + '.ndjson.gz';
        const target = join(this.directory, name), temporary = target + '.tmp-' + process.pid + '-' + randomUUID();
        this._writePrivate(temporary, gzipSync(raw, { level: this.gzipLevel }));
        renameSync(temporary, target);
        entries.push(validateEntry({ file: name, rawBytes: raw.length, gzipBytes: sizeOf(target), ...this.inspectBlock(raw) }, this.directory));
        await new Promise(resolve => setImmediate(resolve));
      };
      const input = createReadStream(this.path, { highWaterMark: 65536 });
      for await (const chunk of input) {
        if (this._removed) { input.destroy(); return { compressed: 0, bytes: 0, cancelled: true }; }
        pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
        while (pending.length > this.blockBytes) {
          let newline = pending.lastIndexOf(10, this.blockBytes);
          if (newline < 0) {
            // A single record may exceed the normal block target, but it must
            // remain under the same 16 MiB reader limit. Publish that bounded
            // long record now instead of buffering the rest of the file.
            const first = pending.indexOf(10);
            if (first >= 0 && first <= MAX_LEGACY_RECORD_BYTES) newline = first;
            else {
              if (pending.length > MAX_LEGACY_RECORD_BYTES || first > MAX_LEGACY_RECORD_BYTES) throw fail('journal_record_too_large', 'Legacy NDJSON record exceeds the 16 MiB compaction limit');
              break;
            }
          }
          await publish(pending.subarray(0, newline + 1));
          pending = pending.subarray(newline + 1);
        }
        if (pending.length > MAX_LEGACY_RECORD_BYTES && pending.indexOf(10) < 0) throw fail('journal_record_too_large', 'Legacy NDJSON record exceeds the 16 MiB compaction limit');
      }
      await publish(pending);
      if (this._removed) return { compressed: 0, bytes: 0, cancelled: true };
      // Only a complete replacement is published. Orphaned base-* files from an
      // interrupted attempt are ignored and safely replaced by the next attempt.
      const latest = this._load();
      latest.baseBlocks = entries;
      latest.nextBase = Math.max(latest.nextBase, entries.length + 1);
      latest.sealedBase = true;
      this._saveManifest();
      this._truncate(this.path);
      latest.sealedBase = false;
      this._saveManifest();
      return { compressed: entries.length, bytes: entries.reduce((sum, entry) => sum + entry.gzipBytes, 0) };
    })().finally(() => { this._compacting = null; });
    return this._compacting;
  }

  remove() {
    this._removed = true;
    this._state = null;
    try { unlinkSync(this.path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    rmSync(this.directory, { recursive: true, force: true });
    this._revision++;
  }
}
