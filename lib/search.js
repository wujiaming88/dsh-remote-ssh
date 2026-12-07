// Search in a Session's remote workspace, run where the files are.
//
// ripgrep is the one engine. Its own rules decide what is searched — a
// .gitignore is honoured, hidden and binary files are left out — so the answer
// means the same on every host and nothing here re-implements those rules. A
// host without it says so; no other engine is substituted in its place.
import { error, quote, quotePath } from './ssh.js';
import { workspaceOf } from './files.js';

export const SEARCH_LIMITS = Object.freeze({ results: 500, bytes: 4 * 1024 * 1024, line: 400, query: 256, timeoutMs: 20000, maxFileBytes: '2M' });
const MISSING = Object.freeze({ ok: false, code: 'remote_ripgrep_missing', error: 'ripgrep (rg) is not installed on the remote host; the search needs it' });
const NO_DIRECTORY = Object.freeze({ ok: false, code: 'remote_directory_missing', error: 'The workspace directory does not exist on the remote host' });

export function validateSearch(input) {
  const query = input?.query;
  if (typeof query !== 'string' || !query || query.length > SEARCH_LIMITS.query || /[\0\r\n]/.test(query)) throw error('invalid_search', 'A search text of 1 to 256 characters, on one line, is required');
  const kind = input.kind ?? 'content';
  if (kind !== 'content' && kind !== 'names') throw error('invalid_search', 'A search is for file content or for names');
  // Whether the case of the text matters is said every time; the search engine's default is not relied on.
  if (typeof input.caseSensitive !== 'boolean') throw error('invalid_search', 'Say whether the case of the text matters');
  return { query, kind, caseSensitive: input.caseSensitive };
}

/** What the remote shell runs. The text is matched as it is written, never as a pattern, and ripgrep is asked not to read a configuration file of the host: what is documented is what runs. */
export function searchCommand(root, search) {
  const report = value => "printf '%s\\n' " + quote(JSON.stringify(value));
  const flags = search.kind === 'names'
    ? '--no-config --files -- . | grep ' + (search.caseSensitive ? '' : '-i ') + '-F -e ' + quote(search.query)
    : '--no-config --json --fixed-strings ' + (search.caseSensitive ? '' : '--ignore-case ') + '-e ' + quote(search.query) + ' -- .';
  // Paths come back relative to the root (./a/b), so nothing outside it can be named.
  return 'command -v rg >/dev/null 2>&1 || { ' + report(MISSING) + '; exit 0; }; '
    + 'cd -- ' + quotePath(root) + ' >/dev/null 2>&1 || { ' + report(NO_DIRECTORY) + '; exit 0; }; '
    + 'rg ' + flags + ' | head -c ' + SEARCH_LIMITS.bytes;
}

// A path ripgrep printed for a search that started at the root: ./ then the
// file's own way down, with no way back up.
function within(path) {
  return typeof path === 'string' && path.length > 2 && path.startsWith('./') && !path.includes('\0') && !/(^|\/)\.\.(\/|$)/.test(path);
}

/** Read ripgrep's answer. The lines it printed are all there is; a cut one is dropped and said. */
export function parseSearch(stdout, search) {
  const text = Buffer.isBuffer(stdout) ? stdout.toString('utf8') : String(stdout);
  if (text.startsWith('{')) { try { const report = JSON.parse(text.trim()); if (report?.ok === false && typeof report.code === 'string') return report; } catch { /* not a report: read on */ } }
  const lines = text.split('\n');
  let truncated = Buffer.byteLength(text) >= SEARCH_LIMITS.bytes || lines.pop() !== '';
  const results = [];
  for (const line of lines) {
    if (!line) continue;
    let path, number, snippet;
    if (search.kind === 'names') path = line;
    else {
      let event; try { event = JSON.parse(line); } catch { continue; }
      if (event?.type !== 'match') continue;
      path = event.data?.path?.text; number = event.data?.line_number;
      snippet = String(event.data?.lines?.text ?? '').replace(/\r?\n$/, '');
      if ([...snippet].length > SEARCH_LIMITS.line) { snippet = [...snippet].slice(0, SEARCH_LIMITS.line).join('') + '…'; truncated = true; }
    }
    if (!within(path)) continue;
    results.push(number === undefined ? { path: path.slice(2) } : { path: path.slice(2), line: number, text: snippet });
  }
  results.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : (a.line ?? 0) - (b.line ?? 0));
  if (results.length > SEARCH_LIMITS.results) { results.length = SEARCH_LIMITS.results; truncated = true; }
  return { ok: true, kind: search.kind, caseSensitive: search.caseSensitive, results, truncated };
}

export function createSearch({ ssh, configuration, resolveSession }) {
  async function search(args) {
    const search = validateSearch(args);
    const workspace = await workspaceOf(configuration, resolveSession, args.sessionId);
    const result = await ssh.run(workspace.profile, searchCommand(workspace.root, search), { timeoutMs: SEARCH_LIMITS.timeoutMs, maxBytes: SEARCH_LIMITS.bytes + 64 * 1024 });
    if (!result.ok) throw error(result.code || 'search_failed', result.error || 'The search did not finish on the remote host');
    return { ...parseSearch(result.stdout, search), sessionId: args.sessionId, workspaceId: workspace.binding.workspace.id, root: workspace.root };
  }
  return { search };
}
