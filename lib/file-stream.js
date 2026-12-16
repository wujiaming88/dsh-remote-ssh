// Transfers of whole files between this Host and the remote workspace, in either direction, as streams: nothing of a
// file is held in memory here, however large it is, and nothing is written over another file before it has arrived
// intact. What is checked where, and why:
// - A download: the remote program states the size of the file before the first byte and the digest of what it read
//   after the last; this Host hashes what it forwards and compares the two. The page cannot hash a file of any size
//   without holding it in memory, and the Host cannot know the digest before the file has passed through it; so the
//   check is made as the bytes pass, and a response that fails it is cut short — no page takes it for the file.
// - An upload: this Host hashes what it receives from the page and sends that digest after the last byte; the remote
//   program hashes what it wrote to its temporary file, compares the two, and renames the temporary file over the
//   target only when they agree. The comparison is made where the rename is, so that nothing can come between them.
// Every path and name reaches the remote program as an argument; none is part of the shell command.
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { error, quote } from './ssh.js';

const SCRIPT = `import os,sys,json,stat,hashlib,signal,secrets,time,errno
act,path,root=sys.argv[1:4]; path=os.path.abspath(os.path.expanduser(path)); root=os.path.realpath(os.path.expanduser(root))
out=sys.stdout.buffer
# A connection that is gone ends this program with a signal. Its default action would leave a temporary file behind;
# raised as an exception instead, the cleanup at the end runs.
def gone(signum,frame): raise KeyboardInterrupt()
for name in ('SIGHUP','SIGTERM','SIGINT'):
 try: signal.signal(getattr(signal,name),gone)
 except (AttributeError,ValueError,OSError): pass
tmp=None; dfd=None
try:
 canonical=os.path.realpath(path)
 if os.path.commonpath([root,canonical])!=root: raise ValueError('path_outside_workspace')
 if act=='download':
  s=os.lstat(path)
  if not stat.S_ISREG(s.st_mode): raise ValueError('not_regular_file')
  h=hashlib.sha256(); sent=0
  with open(path,'rb') as f:
   out.write(json.dumps({'ok':True,'size':s.st_size}).encode()+b'\\n'); out.flush()
   while sent<s.st_size:
    chunk=f.read(min(1048576,s.st_size-sent))
    if not chunk: break
    h.update(chunk); out.write(chunk); sent+=len(chunk)
   after=os.lstat(path)
  if sent!=s.st_size or (after.st_ino,after.st_size,after.st_mtime_ns)!=(s.st_ino,s.st_size,s.st_mtime_ns): raise ValueError('file_changed')
  out.write(json.dumps({'ok':True,'version':'sha256:'+h.hexdigest()}).encode()+b'\\n')
 else:
  size=int(sys.argv[4]); overwrite=sys.argv[5]=='1'; expected=sys.argv[6]
  if size<0: raise ValueError('invalid_size')
  parent=os.path.realpath(os.path.dirname(path))
  if os.path.commonpath([root,parent])!=root or path==root: raise ValueError('path_outside_workspace')
  # Everything below is done through a handle of the directory that was checked. A link put in the place of that
  # directory while the upload runs leads somewhere else, but nothing here is written or renamed through its name.
  dfd=os.open(parent,os.O_RDONLY|os.O_DIRECTORY)
  name=os.path.basename(path)
  def stamp():
   try: s=os.stat(name,dir_fd=dfd,follow_symlinks=False)
   except FileNotFoundError: return None
   if stat.S_ISLNK(s.st_mode): raise ValueError('symlink_write_refused')
   if not stat.S_ISREG(s.st_mode): raise ValueError('not_regular_file')
   return (s.st_ino,s.st_size,s.st_mtime_ns)
  before=stamp()
  if before is not None and not overwrite: raise ValueError('file_exists')
  def digest():
   h=hashlib.sha256()
   with os.fdopen(os.open(name,os.O_RDONLY,dir_fd=dfd),'rb') as f:
    for chunk in iter(lambda:f.read(65536),b''): h.update(chunk)
   return 'sha256:'+h.hexdigest()
  if expected!='-' and (before is None or digest()!=expected): raise ValueError('file_conflict')
  # The temporary file of an upload that is over (its process was killed, its connection lost) is removed when a later
  # upload comes to this directory. One still being written is younger: a transfer that moves no byte is ended by its
  # Host within a minute.
  now=time.time()
  with os.scandir(dfd) as items:
   for item in items:
    if item.name.startswith('.dsh-upload-') and now-item.stat(follow_symlinks=False).st_mtime>3600: os.unlink(item.name,dir_fd=dfd)
  tmp='.dsh-upload-'+secrets.token_hex(8)
  h=hashlib.sha256(); got=0
  with os.fdopen(os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600,dir_fd=dfd),'wb') as f:
   while got<size:
    chunk=sys.stdin.buffer.read(min(1048576,size-got))
    if not chunk: raise ValueError('upload_interrupted')
    h.update(chunk); f.write(chunk); got+=len(chunk)
   f.flush(); os.fsync(f.fileno())
  if sys.stdin.buffer.readline(80).strip()!=('sha256:'+h.hexdigest()).encode(): raise ValueError('transfer_mismatch')
  if stamp()!=before or (expected!='-' and digest()!=expected) or os.path.realpath(os.path.dirname(path))!=parent: raise ValueError('file_conflict')
  version='sha256:'+h.hexdigest()
  if before is None:
   try: os.link(tmp,name,src_dir_fd=dfd,dst_dir_fd=dfd)
   except FileExistsError: raise ValueError('file_exists')
   os.unlink(tmp,dir_fd=dfd)
  else:
   os.chmod(tmp,stat.S_IMODE(os.stat(name,dir_fd=dfd,follow_symlinks=False).st_mode),dir_fd=dfd)
   os.replace(tmp,name,src_dir_fd=dfd,dst_dir_fd=dfd)
  tmp=None
  s=os.stat(name,dir_fd=dfd)
  out.write(json.dumps({'ok':True,'size':s.st_size,'mtimeMs':int(s.st_mtime)*1000,'version':version}).encode()+b'\\n')
except Exception as e:
 if isinstance(e,OSError) and e.errno in (errno.ENOSPC,errno.EDQUOT): code,message='disk_full','The remote disk has no room for this file; nothing was written'
 else: code,message=('file_io_error' if isinstance(e,OSError) else str(e)),str(e)
 try: out.write(json.dumps({'ok':False,'code':code,'error':message}).encode()+b'\\n')
 except OSError: pass
 sys.exit(1)
finally:
 if tmp:
  try: os.unlink(tmp,dir_fd=dfd)
  except OSError: pass
 if dfd is not None: os.close(dfd)
`;
const WORDS = { file_changed: 'The file changed while it was being read; download it again', upload_interrupted: 'The upload ended before the whole file had arrived; nothing was written',
  transfer_mismatch: 'The file did not arrive intact: what was received is not what was sent; nothing was written',
  upload_size_mismatch: 'More bytes arrived than the file was said to hold; nothing was written' };
const DOWNLOAD_MISMATCH = 'The file did not arrive intact: what the Host read is not what the remote host said it sent; it was not passed on';
const bounded = 64 * 1024;
/** The command the Host runs for a transfer. */
export function transferCommand(action, target, extra = []) {
  const missing = 'command -v python3 >/dev/null 2>&1 || { printf \'%s\\n\' ' + quote(JSON.stringify({ ok: false, code: 'remote_python_missing', error: 'Remote Python 3 is required for workspace files and worktree operations' })) + '; exit 127; }; ';
  return missing + 'python3 -c ' + quote(SCRIPT) + ' ' + [action, target.remotePath, target.root, ...extra].map(quote).join(' ');
}
function parsed(text) {
  try { const value = JSON.parse(text); if (value && typeof value.ok === 'boolean') return value; } catch {}
  throw error('remote_protocol_error', 'Remote command did not return a valid bounded JSON result');
}
/** One line of a remote program's answer, as a bounded JSON object; the same framing for every raw stream (lib/output-images.js reads images this way too). */
export function parseFrame(text) { return parsed(text); }
/** The remote program's output as it is read: one line at a time, or a counted number of raw bytes after a line. */
export function streamReader(stdout) {
  const iterator = stdout[Symbol.asyncIterator](); let rest = Buffer.alloc(0);
  async function more() { const { value, done } = await iterator.next(); if (done) return false; rest = Buffer.concat([rest, value]); return true; }
  async function* bytes(count) {
    let left = count;
    while (left > 0) {
      if (!rest.length && !await more()) return;
      const take = Math.min(left, rest.length); yield rest.subarray(0, take); rest = rest.subarray(take); left -= take;
    }
  }
  return {
    /** The next line without its end, or what there is if the output ends first. Past `max` bytes with no end in sight nothing more is gathered for it: that is not an answer. */
    async line(max = Infinity) {
      for (let i = rest.indexOf(10); i < 0; i = rest.indexOf(10)) {
        if (rest.length > max) { rest = Buffer.alloc(0); throw error('remote_protocol_error', 'Remote command did not return a valid bounded JSON result'); }
        if (!await more()) { const last = rest.toString('utf8'); rest = Buffer.alloc(0); return last; }
      }
      const out = rest.subarray(0, rest.indexOf(10)).toString('utf8'); rest = rest.subarray(rest.indexOf(10) + 1); return out;
    },
    bytes,
    /** Exactly `count` raw bytes as one new Buffer of that size; fewer when the stream ended first, which the caller tells by its length. */
    async buffer(count) {
      const data = Buffer.allocUnsafe(count); let filled = 0;
      for await (const chunk of bytes(count)) { chunk.copy(data, filled); filled += chunk.length; }
      return filled === count ? data : data.subarray(0, filled);
    },
  };
}

export function createFileTransfers({ ssh }) {
  /** Yields the file's size, then its bytes, then the digest both sides computed; throws instead if any of it does not hold.
   *  `receipt`: the caller reads the verdict after the bytes, so a file that fails the check is still sent whole, for the verdict to follow. */
  async function* download(target, { signal, receipt = false } = {}) {
    const stream = await ssh.open(target.profile, transferCommand('download', target), { signal });
    const hash = createHash('sha256');
    try {
      const input = streamReader(stream.stdout);
      const header = parsed(await input.line());
      if (!header.ok) throw error(header.code, header.error);
      if (!Number.isSafeInteger(header.size) || header.size < 0) throw error('remote_protocol_error', 'Remote command did not return a valid bounded JSON result');
      yield { size: header.size };
      // The last chunk is held back until the check has passed: a response that fails it is then short of what it promised, and no page takes it for the file.
      let sent = 0, held = null;
      for await (const chunk of input.bytes(header.size)) { if (held) yield held; hash.update(chunk); sent += chunk.length; held = chunk; }
      // The remote program states its own refusal after the last byte; a connection that broke before leaves nothing to read.
      let verdict;
      try {
        const line = await input.line(); const trailer = line ? parsed(line) : null;
        const result = await stream.done;
        if (trailer && !trailer.ok) throw error(trailer.code, WORDS[trailer.code] || trailer.error);
        if (!trailer || !result.ok) throw error(result.code || 'download_interrupted', result.error || 'The download ended before the whole file had arrived');
        if (sent !== header.size || trailer.version !== 'sha256:' + hash.digest('hex')) throw error('transfer_mismatch', DOWNLOAD_MISMATCH);
        verdict = { version: trailer.version };
      } catch (e) {
        // With a receipt to follow, the whole file is sent and the receipt says it is not the file; without one, the response is left short.
        if (receipt && held) yield held;
        throw e;
      }
      if (held) yield held;
      yield verdict;
    } finally { stream.cancel(); }
  }
  /** Writes what `source` yields to the remote file through a temporary file; resolves with what the remote program published. */
  async function upload(target, { size, overwrite, expectedVersion }, source, { signal } = {}) {
    const stream = await ssh.open(target.profile, transferCommand('upload', target, [String(size), overwrite === true ? '1' : '0', expectedVersion || '-']), { signal });
    const hash = createHash('sha256'); let received = 0, out = '';
    // Once ssh is gone, nothing is waited for on its standard input any more.
    const stopped = new AbortController(); stream.done.then(() => stopped.abort());
    try {
      try {
        for await (const chunk of source) {
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          received += bytes.length; hash.update(bytes);
          if (received > size) throw error('upload_size_mismatch', WORDS.upload_size_mismatch);
          if (!stream.stdin.write(bytes)) await once(stream.stdin, 'drain', { signal: stopped.signal });
          stream.touched();
        }
        if (received !== size) throw error('upload_interrupted', WORDS.upload_interrupted);
      } catch (e) {
        // The body itself was wrong, and ssh is stopped; or the way to the remote host broke while it was being forwarded, and the connection's own reason is the truer one.
        if (e.code !== 'EPIPE' && e.code !== 'ERR_STREAM_DESTROYED') stream.cancel();
        const result = await stream.done;
        throw e.code === 'upload_interrupted' || e.code === 'upload_size_mismatch' ? e : error(result.code, result.error || WORDS.upload_interrupted);
      }
      stream.stdin.end('sha256:' + hash.digest('hex') + '\n');
      for await (const chunk of stream.stdout) { out += chunk.toString('utf8'); if (out.length > bounded) throw error('remote_protocol_error', 'Remote command did not return a valid bounded JSON result'); }
      const result = await stream.done;
      // As with a download: the remote program's own words when it said any, the connection's reason otherwise.
      // The program's answer is its last line, as with any publication: what a shell may print before it is not the answer.
      const published = out.trim() ? parsed(out.trim().split('\n').at(-1)) : { ok: false, code: result.code || 'upload_failed', error: result.error || 'The upload ended before its result was known; nothing was written' };
      if (!published.ok) throw error(published.code, WORDS[published.code] || published.error);
      return published;
    } finally { stream.cancel(); }
  }
  return { download, upload };
}
