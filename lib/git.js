// What has changed in a Session's remote workspace, read from Git on the host.
//
// Read-only: status and the text of a file before and after a change. Nothing
// here stages, commits or checks out. The text comes as it is in the
// repository's index, its last commit and the working tree, so the reader's own
// diff view shows it the same way it shows an Agent's edit.
import { error, quote, quotePath } from './ssh.js';
import { workspaceOf } from './files.js';

export const GIT_LIMITS = Object.freeze({ sectionBytes: 1024 * 1024, textBytes: 1024 * 1024, files: 2000, timeoutMs: 20000 });
const SEPARATOR = '__dsh_remote_ssh_git__';
const NO_DIRECTORY = { ok: false, code: 'remote_directory_missing', error: 'The workspace directory does not exist on the remote host' };
const NOT_A_REPOSITORY = { ok: false, code: 'not_git_repository', error: 'The workspace directory is not inside a Git repository' };
// Columns of `git status --porcelain`: what the index and the working tree each hold against their parent.
const MEANING = Object.freeze({ M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', T: 'type-change', U: 'conflict' });

const report = value => "printf '%s\\n' " + quote(JSON.stringify(value));
const at = root => 'cd -- ' + quotePath(root) + ' >/dev/null 2>&1 || { ' + report(NO_DIRECTORY) + '; exit 0; }; ';

/** One round trip: whether this is a repository, its branch, and what differs — working tree against index, index against HEAD. */
export function gitStatusCommand(root) {
  const inside = 'git rev-parse --is-inside-work-tree >/dev/null 2>&1 || { ' + report(NOT_A_REPOSITORY) + '; exit 0; }; ';
  const section = (name, command) => "printf '\\n" + SEPARATOR + ' ' + name + "\\n'; " + command + ' | head -c ' + GIT_LIMITS.sectionBytes + '; ';
  return at(root) + inside
    + "printf 'branch %s\\n' \"$(git rev-parse --abbrev-ref HEAD 2>/dev/null)\"; "
    + section('unstaged', 'git diff --numstat -z -- .')
    + section('staged', 'git diff --cached --numstat -z -- .')
    + section('status', 'git status --porcelain=v1 -z --untracked-files=all -- .');
}

function sections(stdout) {
  const text = Buffer.isBuffer(stdout) ? stdout.toString('utf8') : String(stdout);
  if (text.startsWith('{')) { try { const found = JSON.parse(text.trim()); if (found?.ok === false && typeof found.code === 'string') return found; } catch { /* read on */ } }
  const parts = text.split('\n' + SEPARATOR + ' ').map(part => [part.slice(0, part.indexOf('\n')), part.slice(part.indexOf('\n') + 1)]);
  const out = { branch: (text.match(/^branch (.*)$/m) || [])[1] ?? '' };
  for (const [name, body] of parts) if (name) out[name] = body;
  return out;
}

// `--numstat -z`: added, deleted and path between tabs, records apart with NUL; a rename names both paths.
function counts(body) {
  const out = new Map(); const fields = body.split('\0');
  for (let i = 0; i < fields.length - 1; i++) {
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(fields[i]);
    if (!match) continue;
    const path = match[3] || fields[++i];
    if (match[3] === '') i++; // the path it had before a rename or a copy
    out.set(path, { additions: match[1] === '-' ? null : Number(match[1]), deletions: match[2] === '-' ? null : Number(match[2]), binary: match[1] === '-' });
  }
  return out;
}

/** Read the three sections into two lists: what is not staged yet, and what is. */
export function parseGitStatus(stdout) {
  const found = sections(stdout);
  if (found.ok === false) return found;
  const unstagedCounts = counts(found.unstaged || ''), stagedCounts = counts(found.staged || '');
  const staged = [], unstaged = [];
  const fields = (found.status || '').split('\0');
  let truncated = Buffer.byteLength(found.status || '') >= GIT_LIMITS.sectionBytes;
  for (let i = 0; i < fields.length - 1; i++) {
    const record = fields[i];
    if (record.length < 4) continue;
    const x = record[0], y = record[1], path = record.slice(3);
    if (path === '..' || path.startsWith('../') || path.startsWith('/')) continue;
    const before = (x === 'R' || x === 'C' || y === 'R' || y === 'C') ? fields[++i] : undefined;
    const entry = (status, name, extra) => ({ path: name, status, ...(extra ? { from: extra } : {}), ...(unstagedCounts.get(name) || stagedCounts.get(name) || {}) });
    if (y === '?') unstaged.push(entry('untracked', path));
    else {
      if (MEANING[y] && y !== ' ') unstaged.push(entry(MEANING[y], path, y === 'R' || y === 'C' ? before : undefined));
      if (MEANING[x] && x !== ' ') staged.push(entry(MEANING[x], path, x === 'R' || x === 'C' ? before : undefined));
    }
  }
  // Git lists tracked changes before files it has not seen; the reader gets one order, by path.
  for (const list of [staged, unstaged]) { list.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0); if (list.length > GIT_LIMITS.files) { list.length = GIT_LIMITS.files; truncated = true; } }
  return { ok: true, branch: found.branch || '', staged, unstaged, truncated };
}

// A file of the workspace, named by its path from the workspace root: no way up, no way out.
export function workspaceRelativePath(value) {
  if (typeof value !== 'string' || !value || value.includes('\0') || value.includes('\n') || value.startsWith('/') || value.split('/').some(part => part === '..' || part === '')) throw error('invalid_path', 'A file path inside the workspace is required');
  return value;
}

/** One round trip: the file's text before and after. Against the index when not staged, against HEAD when staged. */
export function gitFileCommand(root, rel, { staged }) {
  // Each text is read into a file of its own first, so its size is known before anything is said about it.
  const emit = 'dsh_emit() { cat > "$dsh_tmp"; if [ "$(wc -c < "$dsh_tmp")" -gt ' + GIT_LIMITS.textBytes + ' ]; then printf \'%s_too_large\\n\' "$1"; else printf \'%s %s\\n\' "$1" "$(base64 -w0 < "$dsh_tmp")"; fi; }; ';
  const tracked = 'dsh_p=$(git ls-files --full-name -- ' + quote(rel) + ' 2>/dev/null | head -n 1); if [ -n "$dsh_p" ]; then printf \'tracked yes\\n\'; else printf \'tracked no\\n\'; fi; ';
  const now = staged ? '{ git show ":$dsh_p"; }' : '{ cat -- ' + quote(rel) + '; }';
  const before = '{ git show "' + (staged ? 'HEAD' : '') + ':$dsh_p"; }';
  return at(root)
    + 'dsh_tmp=$(mktemp) || exit 3; trap \'rm -f "$dsh_tmp"\' EXIT; ' + emit + tracked
    + now + ' 2>/dev/null | dsh_emit new; '
    + 'if [ -n "$dsh_p" ]; then ' + before + ' 2>/dev/null | dsh_emit old; fi; '
    + 'printf \'end\\n\'';
}

/** Read the file's two texts. A binary file is said to be one and shown as none. */
export function parseGitFile(stdout, rel) {
  const text = Buffer.isBuffer(stdout) ? stdout.toString('utf8') : String(stdout);
  if (text.startsWith('{')) { try { const found = JSON.parse(text.trim()); if (found?.ok === false) return found; } catch { /* read on */ } }
  const lines = text.split('\n');
  const decode = label => {
    const line = lines.find(value => value === label + '_too_large' || value.startsWith(label + ' ')) || '';
    if (line === label + '_too_large') return { tooLarge: true };
    const bytes = Buffer.from(line.slice(label.length + 1), 'base64');
    return bytes.includes(0) ? { binary: true, bytes } : { bytes };
  };
  const tracked = lines.includes('tracked yes');
  // A file Git does not track has no earlier text; one that is tracked and missing from the tree has none now.
  const old = tracked ? decode('old') : {}, fresh = decode('new');
  return { ok: true, path: rel, old: old.binary ? '' : old.tooLarge ? '' : (old.bytes || Buffer.alloc(0)).toString('utf8'), oldBinary: !!old.binary, oldTooLarge: !!old.tooLarge, new: fresh.binary ? '' : fresh.tooLarge ? '' : (fresh.bytes || Buffer.alloc(0)).toString('utf8'), newBinary: !!fresh.binary, newTooLarge: !!fresh.tooLarge };
}

export function createGit({ ssh, configuration, resolveSession }) {
  async function status(args) {
    const workspace = await workspaceOf(configuration, resolveSession, args.sessionId);
    const result = await ssh.run(workspace.profile, gitStatusCommand(workspace.root), { timeoutMs: GIT_LIMITS.timeoutMs, maxBytes: GIT_LIMITS.sectionBytes * 3 + 64 * 1024 });
    if (!result.ok) throw error(result.code || 'git_failed', result.error || 'Git did not answer on the remote host');
    return { ...parseGitStatus(result.stdout), sessionId: args.sessionId, workspaceId: workspace.binding.workspace.id };
  }
  async function file(args) {
    const rel = workspaceRelativePath(args.path);
    const workspace = await workspaceOf(configuration, resolveSession, args.sessionId);
    const staged = args.staged === true;
    const result = await ssh.run(workspace.profile, gitFileCommand(workspace.root, rel, { staged }), { timeoutMs: GIT_LIMITS.timeoutMs, maxBytes: Math.ceil(GIT_LIMITS.textBytes * 1.4) * 2 + 64 * 1024 });
    if (!result.ok) throw error(result.code || 'git_failed', result.error || 'Git did not answer on the remote host');
    return { ...parseGitFile(result.stdout, rel), staged, sessionId: args.sessionId };
  }
  return { status, file };
}
