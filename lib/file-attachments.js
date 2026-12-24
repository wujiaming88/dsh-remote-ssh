import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { error, quote } from './ssh.js';

export const ATTACHMENT_LIMIT = 64 * 1024 * 1024;
export const BATCH_ATTACHMENT_LIMIT = 256 * 1024 * 1024;
export const REFERENCE_TEXT_LIMIT = 64 * 1024;
/** One contract for every image sent to an Agent, whether the composer sent it inline or the message named it by its path
 * in the workspace: 50 MiB, the limit an image meets before it enters a prompt (normalizeAttachments) and the one the
 * composer holds itself to. The composer and the Host share it, so an image accepted by either is admitted at the prompt;
 * one beyond it is refused before a byte is read, with the same reason. An image over the limit is not made a file of:
 * the composer refuses it as well. What may be larger is a file, uploaded to the workspace and named there. */
export const IMAGE_ATTACHMENT_LIMIT = 50 * 1024 * 1024;
/** Canonical base64 from a linear scan: the old grouped regex overflowed the stack on a 50 MiB image's ~70M characters. */
export function isCanonicalBase64(value) {
  if (value.length % 4 !== 0) return false;
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  for (let i = 0; i < value.length - padding; i++) {
    const code = value.charCodeAt(i);
    if (!(code >= 65 && code <= 90) && !(code >= 97 && code <= 122) && !(code >= 48 && code <= 57) && code !== 43 && code !== 47) return false;
  }
  return true;
}
const VERIFIED_REFERENCE = Symbol('Host-verified file reference');
export const isVerifiedAttachmentText = value => value?.[VERIFIED_REFERENCE] === true;
export function attachmentIdentity({ sessionId, uploadId, name }, { reference = false } = {}) {
  if (typeof sessionId !== 'string' || !sessionId) throw error('session_required', 'DSH sessionId is required');
  if (typeof uploadId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uploadId)) throw error('bad_attachment', 'A UUID uploadId is required');
  if (typeof name !== 'string' || !name || name.length > 4096) throw error('bad_attachment', 'An attachment filename is required');
  // Names are labels, never paths or shell fragments. Return the canonical label
  // so a later reference derives exactly the same file, including Unicode names.
  let safe = name.normalize('NFC').split(/[\\/]/).pop().replace(/[^\p{L}\p{N} ._()-]/gu, '_').trim();
  if (!safe || /^\.+$/.test(safe)) safe = 'attachment';
  if (/^[.-]/.test(safe)) safe = 'file-' + safe;
  while (Buffer.byteLength(safe) > 180) safe = Array.from(safe).slice(0, -1).join('');
  safe = safe.trimEnd();
  if (reference && (name !== safe || uploadId !== uploadId.toLowerCase())) throw error('bad_attachment', 'Use the canonical upload descriptor');
  const session = createHash('sha256').update(sessionId).digest('hex');
  return { uploadId: uploadId.toLowerCase(), name: safe, parts: ['.dsh-attachments', session, uploadId.toLowerCase(), safe] };
}

// All traversal/publication is relative to pinned, O_NOFOLLOW directory handles.
// A per-upload lock serializes retries across Host processes. The body is streamed
// into a staging file under that lock, a chunk at a time, so that nothing of it is
// held in memory on either side. The Host states the size before the first byte and
// the digest of what it sent after the last; a file is linked into place without
// replacement only when the staging file has exactly that size and the remote
// digest equals the Host's. A body that ends early, or arrives changed, publishes nothing.
// What the staging file holds while it is being written is only ever one publisher's: the
// lock is taken first, so a staging file found under it was left by a publisher that is gone.
const SCRIPT = `import os,sys,json,stat,hashlib,fcntl,re,signal
act,rawroot,session,uid,name,limit,version,size=sys.argv[1:]; limit=int(limit); size=int(size)
# A connection that is gone can end this program with a signal. Its default action would leave the staging file behind;
# raised as an exception instead, the cleanup at the end runs.
def gone(signum,frame): raise KeyboardInterrupt()
for sig in ('SIGHUP','SIGTERM','SIGINT'):
 try: signal.signal(getattr(signal,sig),gone)
 except (AttributeError,ValueError,OSError): pass
fds=[]; tmp=None; parent=None
try:
 root=os.path.realpath(os.path.expanduser(rawroot))
 flags=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW
 fd=os.open('/',flags); fds.append(fd); chain=[]
 for part in root.split('/'):
  if part:
   child=os.open(part,flags,dir_fd=fd); fds.append(child); chain.append((fd,part,child)); fd=child
 for part in ['.dsh-attachments',session,uid]:
  if act=='upload':
   try: os.mkdir(part,0o700,dir_fd=fd)
   except FileExistsError: pass
  child=os.open(part,flags,dir_fd=fd); fds.append(child); chain.append((fd,part,child)); fd=child
 parent=fd
 def unchanged():
  for ancestor,part,child in chain:
   a=os.stat(part,dir_fd=ancestor,follow_symlinks=False); b=os.fstat(child)
   if not stat.S_ISDIR(a.st_mode) or (a.st_dev,a.st_ino)!=(b.st_dev,b.st_ino): raise ValueError('attachment_path_changed')
 def digest():
  try: f=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=parent)
  except FileNotFoundError:
   if act=='reference': raise ValueError('file_not_found')
   raise
  before=os.fstat(f)
  if not stat.S_ISREG(before.st_mode) or before.st_nlink!=1:
   os.close(f); raise ValueError('not_regular_file')
  with os.fdopen(f,'rb') as stream:
   if before.st_size>limit: raise ValueError('file_too_large')
   h=hashlib.sha256(); size=0
   for chunk in iter(lambda:stream.read(65536),b''):
    size+=len(chunk)
    if size>limit: raise ValueError('file_too_large')
    h.update(chunk)
   after=os.fstat(stream.fileno()); current=os.stat(name,dir_fd=parent,follow_symlinks=False)
   if (before.st_dev,before.st_ino,before.st_size,before.st_mtime_ns,before.st_ctime_ns)!=(after.st_dev,after.st_ino,after.st_size,after.st_mtime_ns,after.st_ctime_ns) or (after.st_dev,after.st_ino)!=(current.st_dev,current.st_ino): raise ValueError('file_conflict')
   return size,'sha256:'+h.hexdigest()
 if act=='upload':
  if size<0 or size>limit: raise ValueError('file_too_large')
  try: lock=os.open('.lock',os.O_CREAT|os.O_EXCL|os.O_RDWR|os.O_NOFOLLOW|os.O_NONBLOCK,0o600,dir_fd=parent)
  except FileExistsError: lock=os.open('.lock',os.O_RDWR|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=parent)
  fds.append(lock)
  if not stat.S_ISREG(os.fstat(lock).st_mode) or os.fstat(lock).st_nlink!=1: raise ValueError('not_regular_file')
  fcntl.flock(lock,fcntl.LOCK_EX)
  unchanged()
  # A killed publisher can leave its bounded staging file, or the second
  # hardlink between publication and staging unlink. Recover only these two
  # shapes under the UUID lock; unknown files, symlinks and foreign hardlinks
  # are not removed. Every lookup stays relative to the pinned UUID directory.
  for item in os.listdir(parent):
   if item in ['.lock',name]: continue
   if not re.fullmatch(r'\\.pending-[0-9a-f]{32}',item): raise ValueError('file_conflict')
   stale=os.open(item,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=parent)
   try:
    s=os.fstat(stale)
    if not stat.S_ISREG(s.st_mode) or s.st_size>limit: raise ValueError('file_conflict')
    if s.st_nlink!=1:
     published=os.stat(name,dir_fd=parent,follow_symlinks=False)
     if s.st_nlink!=2 or not stat.S_ISREG(published.st_mode) or (s.st_dev,s.st_ino)!=(published.st_dev,published.st_ino): raise ValueError('file_conflict')
    current=os.stat(item,dir_fd=parent,follow_symlinks=False)
    if not stat.S_ISREG(current.st_mode) or (s.st_dev,s.st_ino,s.st_nlink)!=(current.st_dev,current.st_ino,current.st_nlink): raise ValueError('file_conflict')
    unchanged(); os.unlink(item,dir_fd=parent)
   finally: os.close(stale)
  # The body as it arrives: each chunk is hashed and written as it comes, and nothing is linked until the digest the
  # Host sends after the last byte is the digest of what was written.
  tmp='.pending-'+os.urandom(16).hex()
  h=hashlib.sha256(); got=0
  out=os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=parent)
  with os.fdopen(out,'wb') as stream:
   for chunk in iter(lambda:sys.stdin.buffer.read(min(1048576,size-got)),b''):
    h.update(chunk); stream.write(chunk); got+=len(chunk)
   if got!=size: raise ValueError('upload_interrupted')
   stream.flush(); os.fsync(stream.fileno())
  expected='sha256:'+h.hexdigest()
  if sys.stdin.buffer.readline(80).strip()!=expected.encode(): raise ValueError('transfer_mismatch')
  unchanged()
  try: size,actual=digest()
  except FileNotFoundError:
   os.link(tmp,name,src_dir_fd=parent,dst_dir_fd=parent,follow_symlinks=False)
   os.unlink(tmp,dir_fd=parent); tmp=None
   size,actual=digest()
  if actual!=expected or size!=got: raise ValueError('file_conflict')
 elif act=='reference':
  size,actual=digest()
  if actual!=version: raise ValueError('file_conflict')
 else: raise ValueError('unsupported_operation')
 unchanged()
 print(json.dumps({'ok':True,'size':size,'version':actual,'remotePath':os.path.join(root,'.dsh-attachments',session,uid,name)}))
except FileNotFoundError as e:
 print(json.dumps({'ok':False,'code':'file_not_found','error':str(e)})); sys.exit(1)
except Exception as e:
 print(json.dumps({'ok':False,'code':str(e) if isinstance(e,ValueError) else 'attachment_io_error','error':str(e)})); sys.exit(1)
finally:
 if tmp is not None:
  try: os.unlink(tmp,dir_fd=parent)
  except OSError: pass
 for fd in reversed(fds): os.close(fd)
`;
/** The command for one attachment operation: `size` is what the Host will send, stated before it sends it; `version` is what a reference must still hash to. */
export function attachmentCommand({ action, root, identity, version, size = 0 }) {
  return ['python3', '-c', SCRIPT, action, root, identity.parts[1], identity.uploadId, identity.name, String(ATTACHMENT_LIMIT), version || '-', String(size)].map(quote).join(' ');
}
export function attachmentText(attachment) {
  return { [VERIFIED_REFERENCE]: true, type: 'text', name: attachment.name, remotePath: attachment.remotePath, size: attachment.size,
    text: 'Uploaded file (reference only; not automatically extracted or executed):\n' + JSON.stringify({ name: attachment.name, remotePath: attachment.remotePath, size: attachment.size }) };
}

const ANSWER_LIMIT = 64 * 1024;
const WORDS = { upload_interrupted: 'The upload ended before the whole file had arrived; nothing was written',
  upload_size_mismatch: 'More bytes arrived than the file was said to hold; nothing was written' };
// What writing to ssh's standard input says when the remote program, or the connection, ended first.
const BROKEN = new Set(['EPIPE', 'ERR_STREAM_DESTROYED', 'ABORT_ERR']);
/** The program's answer is its last line, as with any publication: what a shell may print before it is not the answer. */
function lastLine(chunks) {
  const text = Buffer.concat(chunks).toString('utf8').trim();
  try { const value = JSON.parse(text.split('\n').at(-1)); if (value && typeof value.ok === 'boolean') return value; } catch {}
  return null;
}

/**
 * Writes what `source` yields — `size` bytes in all; a Buffer is one whole file, an iterable is what a request sends —
 * to the remote staging file, then the digest of what was written, which the remote program compares with its own
 * before it links anything into place. `beforeEnd` is called after the last byte has left the Host and before that
 * digest: access is confirmed there once more, because nothing is published until the digest arrives. Resolves with the
 * remote program's publication record, or rejects: with its own refusal when it stated one, with the reason the
 * connection gave otherwise, and with what the body or `beforeEnd` said wrong when it was either. Nothing of the file
 * is held in memory here beyond the chunk being forwarded.
 */
export async function streamAttachmentUpload({ ssh, profile, command, source, size, acquire, signal, beforeEnd = () => {} }) {
  if (signal?.aborted) throw error('ssh_cancelled', 'Upload cancelled');
  // An upload is bulk traffic: it waits for its turn when a scheduler is wired in (index.js), and starts at once without one.
  const permit = await acquire?.(profile, { bytes: size, signal });
  const release = () => { if (typeof permit === 'function') permit(); else permit?.release(); };
  let stream = null, answer = [];
  try {
    stream = await ssh.open(profile, command, { signal });
    // Once ssh is gone, nothing is waited for on its standard input any more.
    const stopped = new AbortController(); stream.done.then(() => stopped.abort());
    // The answer is collected as it comes: a refusal stated before the body ends would be lost with the broken pipe otherwise.
    let collected = 0;
    stream.stdout.on('data', chunk => { if (collected < ANSWER_LIMIT) { answer.push(chunk); collected += chunk.length; } });
    const hash = createHash('sha256'); let received = 0, writing = false;
    try {
      for await (const chunk of Buffer.isBuffer(source) ? [source] : source) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        received += bytes.length; hash.update(bytes);
        if (received > size) throw error('upload_size_mismatch', WORDS.upload_size_mismatch);
        writing = true;
        if (!stream.stdin.write(bytes)) await once(stream.stdin, 'drain', { signal: stopped.signal });
        writing = false;
        stream.touched();
      }
      if (received !== size) throw error('upload_interrupted', WORDS.upload_interrupted);
      await beforeEnd();
    } catch (e) {
      // The body itself was wrong, or access lapsed, and ssh is stopped; or the way to the remote host broke while the
      // body was being forwarded, and the remote program's own words, or the connection's reason, is the truer one.
      if (!writing || !BROKEN.has(e.code)) { stream.cancel(); await stream.done; throw e; }
      const result = await stream.done;
      const said = lastLine(answer);
      throw said || error(result.code || 'upload_failed', result.error || WORDS.upload_interrupted);
    }
    stream.stdin.end('sha256:' + hash.digest('hex') + '\n');
    const result = await stream.done;
    const published = lastLine(answer);
    if (!published?.ok) throw error(published?.code || result.code || 'upload_failed', published?.error || result.error || 'The upload ended before its result was known; nothing was written');
    return published;
  } finally { stream?.cancel(); release(); }
}
