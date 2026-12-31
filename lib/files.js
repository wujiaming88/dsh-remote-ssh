import { resolve, relative, isAbsolute, join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { error, quote, remotePath } from './ssh.js';
import { sessionPublishCommand, parsePublication } from './session-files.js';
import { createFileTransfers } from './file-stream.js';
import { attachmentIdentity, attachmentCommand, attachmentText, streamAttachmentUpload, REFERENCE_TEXT_LIMIT, IMAGE_ATTACHMENT_LIMIT } from './file-attachments.js';

export const TEXT_LIMIT = 4 * 1024 * 1024;
export const IMAGE_PREVIEW_LIMIT = 20 * 1024 * 1024;
/** Only what is sent to an Agent with a message is bounded: a file uploaded for a message, at 64 MiB. A file moved to or from the workspace is not (lib/file-stream.js). */
export const TRANSFER_LIMIT = 64 * 1024 * 1024;
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon' };
export const inside = (root, path) => { const rel = relative(root, path); return rel === '' || !isAbsolute(rel) && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\'); };
const FILE_SCRIPT = `import os,sys,json,stat,base64,hashlib,re
act,path,root,limit=sys.argv[1:5]; limit=int(limit); path=os.path.abspath(os.path.expanduser(path)); root=os.path.realpath(os.path.expanduser(root)) if root else None
attachment_name=None
try:
 canonical=os.path.realpath(path)
 if act=='read-attachment':
  session=sys.argv[5]; storage=os.path.join(root,'.dsh-attachments',session)
  if os.path.commonpath([storage,canonical])!=storage: raise ValueError('path_outside_workspace')
  parts=os.path.relpath(canonical,storage).split(os.sep)
  if len(parts)!=2 or not re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',parts[0]) or not parts[1]: raise ValueError('bad_attachment')
  attachment_name=parts[1]; act='read'
 if root and os.path.commonpath([root,canonical])!=root: raise ValueError('path_outside_workspace')
 s=os.lstat(path)
 kind='symlink' if stat.S_ISLNK(s.st_mode) else 'directory' if stat.S_ISDIR(s.st_mode) else 'file' if stat.S_ISREG(s.st_mode) else 'other'
 out={'ok':True,'path':path,'canonicalPath':canonical,'type':kind,'size':s.st_size,'mtimeMs':int(s.st_mtime)*1000}
 if act=='list':
  if not os.path.isdir(path): raise ValueError('not_directory')
  entries=[]; truncated=False
  with os.scandir(path) as items:
   for e in items:
    if len(entries)>=2000: truncated=True; break
    try:
     st=e.stat(follow_symlinks=False); typ='symlink' if e.is_symlink() else 'directory' if e.is_dir() else 'file'
     entries.append({'name':e.name,'path':e.path,'type':typ,'size':st.st_size})
    except FileNotFoundError: pass
  out.update(entries=sorted(entries,key=lambda e:(e['type']!='directory',e['name'])),truncated=truncated)
 elif act=='read':
  if kind!='file': raise ValueError('not_regular_file')
  if s.st_size>limit: raise ValueError('file_too_large')
  with open(path,'rb') as f: data=f.read(limit+1)
  if len(data)>limit: raise ValueError('file_too_large')
  out.update(data=base64.b64encode(data).decode('ascii'),version='sha256:'+hashlib.sha256(data).hexdigest())
  if attachment_name is not None: out['attachmentName']=attachment_name
 elif act!='stat': raise ValueError('unsupported_operation')
 print(json.dumps(out))
except Exception as e: print(json.dumps({'ok':False,'code':str(e) if isinstance(e,ValueError) else 'file_io_error','error':str(e)})); sys.exit(1)
`;
export async function runPython(ssh, profile, script, args, options = {}) {
  const command = "command -v python3 >/dev/null 2>&1 || { printf '%s\\n' " + quote(JSON.stringify({ ok: false, code: 'remote_python_missing', error: 'Remote Python 3 is required for workspace files and worktree operations' })) + "; exit 127; }; python3 -c " + quote(script) + ' ' + args.map(quote).join(' ');
  const result = await ssh.run(profile, command, options);
  try { const parsed = JSON.parse(result.stdout.trim()); if (typeof parsed.ok === 'boolean') return parsed; } catch {}
  throw error(result.code || 'remote_protocol_error', result.error || 'Remote command did not return a valid bounded JSON result');
}
/** The Session's remote workspace as a whole: which host it is on, which directory there is its root,
 * and where the same directory lives here. Everything that works on a workspace rather than on one
 * file — the file page's tree, the search, the Git view — starts from this one answer. */
export async function workspaceOf(configuration, resolveSession, sessionId) {
  const binding = await resolveSession(sessionId);
  if (!binding.remote) throw error('not_remote_workspace', 'The Session does not belong to a remote workspace');
  const root = binding.canonicalRemotePath || binding.workspace.remotePath;
  return { binding, profile: configuration.profile(binding.workspace.profileId), root: remotePath(root), mirrorPath: binding.workspace.mirrorPath };
}
export function createFiles({ ssh, configuration, resolveSession, acquire }) {
  const mutations = new Map(); const transfers = createFileTransfers({ ssh });
  function mutate(target, operation) {
    const key = target.binding.workspace.id + '|' + target.path;
    const task = (mutations.get(key) || Promise.resolve()).then(operation);
    const tail = task.catch(() => {}); mutations.set(key, tail);
    tail.then(() => { if (mutations.get(key) === tail) mutations.delete(key); });
    return task;
  }
  async function target(args) {
    const workspace = await workspaceOf(configuration, resolveSession, args.sessionId);
    const binding = workspace.binding;
    const raw = args.path ?? '.';
    if (typeof raw !== 'string' || !raw || raw.includes('\0')) throw error('invalid_path', 'A file path is required');
    const path = resolve(binding.cwd, raw);
    if (!inside(binding.workspace.mirrorPath, path)) throw error('path_outside_workspace', 'The path is outside this Session workspace');
    const rel = relative(binding.workspace.mirrorPath, path).split('\\').join('/');
    const remote = workspace.root.replace(/\/+$/, '') + (rel ? '/' + rel : '') || '/';
    return { binding, profile: workspace.profile, path, remotePath: remotePath(remote), root: workspace.root };
  }
  async function readTarget(t, action, limit) { return runPython(ssh, t.profile, FILE_SCRIPT, [action, t.remotePath, t.root, String(limit)], { maxBytes: Math.ceil(limit * 1.4) + 1024 * 1024 }); }
  function decodeText(result) {
    const bytes = Buffer.from(result.data, 'base64'); delete result.data;
    result.binary = bytes.includes(0); result.content = '';
    try { result.content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { result.binary = true; }
    if (result.binary) result.content = '';
    result.truncated = false;
  }
  async function sessionFiles(args) {
    const t = await target(args); const action = args.action || 'stat'; let result;
    if (action === 'write') {
      if (t.binding.archived) throw error('session_archived', 'Archived Sessions cannot write files');
      if (t.path === t.binding.workspace.mirrorPath) throw error('invalid_path', 'Cannot overwrite the workspace root');
      if (typeof args.content !== 'string' || Buffer.byteLength(args.content) > TEXT_LIMIT) throw error('file_too_large', 'Text writes are limited to 4 MiB');
      if (args.expectedVersion !== undefined && !/^sha256:[0-9a-f]{64}$/.test(args.expectedVersion)) throw error('invalid_version', 'expectedVersion must come from sessionFiles.read');
      const command = sessionPublishCommand({ path: t.remotePath, root: t.root, maxBytes: TEXT_LIMIT, overwrite: args.expectedVersion !== undefined, expectedVersion: args.expectedVersion, base64: true });
      result = await mutate(t, async () => parsePublication(await ssh.run(t.profile, command, { input: Buffer.from(args.content).toString('base64') })));
    } else {
      result = await readTarget(t, action, TEXT_LIMIT);
      if (result.ok && action === 'read') decodeText(result);
      if (result.ok && action === 'list') result.entries = result.entries.map(entry => ({ ...entry, path: join(t.path, entry.name) }));
    }
    return { ...result, sessionId: args.sessionId, workspaceId: t.binding.workspace.id, path: t.path, remotePath: t.remotePath, source: 'remote' };
  }
  /** A text preview the conversation named by an absolute path on this Session's remote host.
   * The sidebar's sessionFiles keeps its workspace containment; this read-only call reads one text
   * file (at most 4 MiB, regular and not a symlink, UTF-8) and never lists, writes or navigates a tree. */
  async function sessionFileText(args) {
    const workspace = await workspaceOf(configuration, resolveSession, args.sessionId);
    if (typeof args.path !== 'string' || !args.path.startsWith('/') || args.path.includes('\0')) throw error('invalid_path', 'A remote absolute path is required');
    const result = await readTarget({ profile: workspace.profile, remotePath: args.path, root: '' }, 'read', TEXT_LIMIT);
    if (result.ok) decodeText(result);
    return { ...result, sessionId: args.sessionId, workspaceId: workspace.binding.workspace.id, path: args.path, remotePath: args.path, source: 'remote' };
  }
  /** A bounded image read for the read-only preview dialog of a file named outside the workspace. */
  async function sessionFileMedia(args) {
    const workspace = await workspaceOf(configuration, resolveSession, args.sessionId);
    if (typeof args.path !== 'string' || !args.path.startsWith('/') || args.path.includes('\0')) throw error('invalid_path', 'A remote absolute path is required');
    const ext = basename(args.path).split('.').pop().toLowerCase();
    const mime = MIME[ext];
    if (!mime) throw error('unsupported_media', 'This file type has no image preview');
    const result = await readTarget({ profile: workspace.profile, remotePath: args.path, root: '' }, 'read', IMAGE_PREVIEW_LIMIT);
    return { ...result, ...(result.ok ? { data: result.data, mimeType: mime, media: true, binary: false, content: '' } : {}),
      sessionId: args.sessionId, workspaceId: workspace.binding.workspace.id, path: args.path, remotePath: args.path, source: 'remote' };
  }
  async function listDir(args) {
    const profile = configuration.profile(args.profileId);
    return runPython(ssh, profile, FILE_SCRIPT, ['list', remotePath(args.path || profile.remoteRoot), '', String(TEXT_LIMIT)]);
  }
  /** `source` is what the page sent, an iterable of byte chunks; `args.size` is what the page says the file holds, which the remote program waits for. */
  async function upload(args, source, options = {}) {
    const t = await target(args);
    if (t.binding.archived) throw error('session_archived', 'Archived Sessions cannot upload');
    if (!Number.isSafeInteger(args.size) || args.size < 0) throw error('invalid_size', 'The size of the file is required for an upload');
    const result = await mutate(t, () => transfers.upload(t, args, source, options));
    return { ...result, path: t.path, remotePath: t.remotePath, sessionId: args.sessionId };
  }
  /** The file's description, its size and its bytes as they arrive from the remote host, and last the digest both sides computed. */
  async function* download(args, options = {}) {
    const t = await target(args);
    const ext = basename(t.path).split('.').pop().toLowerCase(); const mime = MIME[ext] || 'application/octet-stream';
    const described = { name: basename(t.path), mime, inline: args.inline === true && mime.startsWith('image/') };
    for await (const part of transfers.download(t, options)) yield Buffer.isBuffer(part) ? part : { ...described, ...part };
  }
  async function snapshotAttachment(args) {
    // An image is asked for with no more room than it may take (IMAGE_ATTACHMENT_LIMIT), so one beyond it is refused by
    // its size before a byte of it is read; a text attachment keeps its own, smaller limit below.
    const t = await target(args); const image = MIME[basename(t.path).split('.').pop().toLowerCase()];
    const result = await readTarget(t, 'read', image ? IMAGE_ATTACHMENT_LIMIT : TEXT_LIMIT);
    if (!result.ok) {
      // An image beyond what may be attached is said as that, not as a file that could not be read.
      if (result.code === 'file_too_large' && image) throw error('attachment_too_large', `Image path attachments are limited to ${IMAGE_ATTACHMENT_LIMIT / (1024 * 1024)} MiB`);
      throw error(result.code, result.error);
    }
    const bytes = Buffer.from(result.data, 'base64'); const name = basename(t.path);
    const mimeType = image;
    if (mimeType) {
      if (bytes.length > IMAGE_ATTACHMENT_LIMIT) throw error('attachment_too_large', `Image path attachments are limited to ${IMAGE_ATTACHMENT_LIMIT / (1024 * 1024)} MiB`);
      return { type: 'image', mimeType, name, data: bytes.toString('base64') };
    }
    if (bytes.length > 1048576) throw error('attachment_too_large', 'Text path attachments are limited to 1 MiB');
    if (bytes.includes(0)) throw error('attachment_unsupported', 'This binary file cannot be attached');
    let text; try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw error('attachment_unsupported', 'Only UTF-8 text and supported raster images can be attached'); }
    return { name, mimeType: 'text/plain', text };
  }
  async function attachmentTarget(args, reference = false) {
    const identity = attachmentIdentity(args, { reference });
    const t = await target({ sessionId: args.sessionId, path: '.' });
    if (t.binding.archived) throw error('session_archived', 'Archived Sessions cannot attach files');
    // Attachment storage is workspace-root relative, independent of Session cwd.
    t.path = join(t.binding.workspace.mirrorPath, ...identity.parts);
    return { ...t, identity };
  }
  /** `source` is the file's bytes: a Buffer, or what the page sends, an iterable of chunks whose size is stated in `options.size`.
   * Nothing of it is held whole here: it is forwarded chunk by chunk to the remote staging file (lib/file-attachments.js).
   * `signal` ends an upload that is no longer wanted before anything is published. */
  async function uploadAttachment(args, source, { beforeWrite = () => {}, size, signal } = {}) {
    const bytes = Buffer.isBuffer(source) ? source.length : size;
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw error('invalid_size', 'The size of the file is required for an upload');
    if (bytes > TRANSFER_LIMIT) throw error('file_too_large', 'Upload limit is 64 MiB');
    const initial = await attachmentTarget(args);
    // Serialize the entire UUID, not only the filename: changing a name on a
    // retry must not publish a second file under the same upload identity.
    return mutate({ ...initial, path: join(initial.path, '..') }, async () => {
      const t = await attachmentTarget(args);
      if (t.root !== initial.root || t.binding.workspace.id !== initial.binding.workspace.id || t.binding.cwd !== initial.binding.cwd || t.binding.workspace.profileId !== initial.binding.workspace.profileId) throw error('binding_mismatch', 'Session workspace changed during upload');
      await beforeWrite();
      // Access is confirmed once more after the last byte has arrived on the host and before the digest that publishes it is sent.
      const result = await streamAttachmentUpload({ ssh, acquire, profile: t.profile, command: attachmentCommand({ action: 'upload', root: t.root, identity: t.identity, size: bytes }), source, size: bytes, signal, beforeEnd: beforeWrite });
      return { ok: true, attachment: { type: 'remote_file', uploadId: t.identity.uploadId, name: t.identity.name, version: result.version, size: result.size, remotePath: result.remotePath } };
    });
  }
  async function verifyAttachment(args) {
    const t = await attachmentTarget(args, true);
    if (args.type !== 'remote_file' || !/^sha256:[0-9a-f]{64}$/.test(args.version) || !Number.isSafeInteger(args.size) || args.size < 0 || args.size > TRANSFER_LIMIT) throw error('bad_attachment', 'Use a valid uploaded file descriptor');
    const result = parsePublication(await ssh.run(t.profile, attachmentCommand({ action: 'reference', root: t.root, identity: t.identity, version: args.version }), { timeoutMs: 120000 }));
    if (!result.ok) throw error(result.code, result.error);
    return { ok: true, attachment: { type: 'remote_file', uploadId: t.identity.uploadId, name: t.identity.name, version: result.version, size: result.size, remotePath: result.remotePath } };
  }
  async function referenceAttachment(args) {
    const t = await attachmentTarget(args, true);
    if (args.type !== 'remote_file' || !/^sha256:[0-9a-f]{64}$/.test(args.version) || !Number.isSafeInteger(args.size) || args.size < 0 || args.size > TRANSFER_LIMIT) throw error('bad_attachment', 'Use a valid uploaded file descriptor');
    const result = parsePublication(await ssh.run(t.profile, attachmentCommand({ action: 'reference', root: t.root, identity: t.identity, version: args.version }), { timeoutMs: 120000 }));
    if (!result.ok) throw error(result.code, result.error);
    if (result.size !== args.size || result.remotePath !== args.remotePath) throw error('file_conflict', 'Uploaded file descriptor does not match its Session file');
    return attachmentText({ ...result, name: t.identity.name });
  }
  async function readAttachmentText(args) {
    const t = await target({ sessionId: args?.sessionId, path: '.' });
    const raw = args?.remotePath, size = args?.size;
    if (typeof raw !== 'string' || !raw.startsWith('/') || raw.includes('\0') || !Number.isSafeInteger(size) || size < 0 || size > REFERENCE_TEXT_LIMIT) throw error('bad_attachment', 'A bounded uploaded text-file descriptor is required');
    const session = createHash('sha256').update(args.sessionId).digest('hex');
    // Canonical namespace containment is enforced remotely after expanduser and
    // realpath. A lexical JS prefix rejects valid ~/ workspaces and misses links.
    const result = await runPython(ssh, t.profile, FILE_SCRIPT, ['read-attachment', raw, t.root, String(REFERENCE_TEXT_LIMIT), session], { maxBytes: Math.ceil(REFERENCE_TEXT_LIMIT * 1.4) + 1024 * 1024 });
    if (!result.ok) throw error(result.code || 'file_io_error', result.error || 'Attachment preview failed');
    if (result.size !== size || typeof result.attachmentName !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(result.version || '')) throw error('file_conflict', 'The uploaded file descriptor does not match its Session file');
    const bytes = Buffer.from(result.data, 'base64');
    if (bytes.includes(0)) throw error('attachment_unsupported', 'This binary file cannot be previewed as text');
    let content; try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw error('attachment_unsupported', 'Only UTF-8 text attachments can be previewed'); }
    return { ok: true, type: 'file', name: result.attachmentName, size, version: result.version, remotePath: raw, content };
  }
  return { sessionFiles, sessionFileText, sessionFileMedia, listDir, upload, download, snapshotAttachment, uploadAttachment, verifyAttachment, referenceAttachment, readAttachmentText };
}
