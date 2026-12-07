import test from 'node:test';
import { isAccepted } from '../src/client/api.js';
import assert from 'node:assert/strict';
import { validateSearch, searchCommand, parseSearch, createSearch, SEARCH_LIMITS } from '../lib/search.js';

const content = { query: 'PONG', kind: 'content', caseSensitive: false };
const match = (path, line, text) => JSON.stringify({ type: 'match', data: { path: { text: path }, lines: { text }, line_number: line, submatches: [] } });

test('A search is one line of literal text, for content or for names', () => {
  assert.deepEqual(validateSearch({ query: 'a b', caseSensitive: false }), { query: 'a b', kind: 'content', caseSensitive: false });
  assert.deepEqual(validateSearch({ query: 'x', kind: 'names', caseSensitive: true }), { query: 'x', kind: 'names', caseSensitive: true });
  for (const bad of [{}, { query: 'x' }, { query: 'x', caseSensitive: 'yes' }, { query: '' }, { query: 'a\nb' }, { query: 'a\0b' }, { query: 'x'.repeat(257) }, { query: 5 }, { query: 'x', kind: 'regex' }]) {
    assert.throws(() => validateSearch(bad), { code: 'invalid_search' }, JSON.stringify(bad));
  }
});

test('The command runs ripgrep at the root, matches text as written, and bounds its answer', () => {
  const names = searchCommand('/w/proj', { query: "it's *", kind: 'names', caseSensitive: false });
  const noDirectory = JSON.stringify({ ok: false, code: 'remote_directory_missing', error: 'The workspace directory does not exist on the remote host' });
  const expected = "cd -- '/w/proj' >/dev/null 2>&1 || { printf '%s\\n' '" + noDirectory + "'; exit 0; }; rg --no-config --files -- . | grep -i -F -e 'it'\\''s *' | head -c " + SEARCH_LIMITS.bytes;
  assert.ok(names.endsWith(expected), names);
  const text = searchCommand('~', content);
  assert.ok(text.includes("cd -- ~ >/dev/null 2>&1"), text);
  assert.ok(text.endsWith("rg --no-config --json --fixed-strings --ignore-case -e 'PONG' -- . | head -c " + SEARCH_LIMITS.bytes), text);
  assert.ok(searchCommand('~/a b', { ...content, caseSensitive: true }).includes("cd -- ~/'a b' >/dev/null 2>&1"), 'a home-relative root keeps its tilde');
  assert.ok(!searchCommand('~', { ...content, caseSensitive: true }).includes('--ignore-case'));
  // A host without ripgrep says so before anything is searched.
  assert.ok(text.startsWith("command -v rg >/dev/null 2>&1 || { printf '%s\\n' '{\"ok\":false,\"code\":\"remote_ripgrep_missing\""));
});

test("ripgrep's answer becomes results under the root, and nothing else does", () => {
  const stdout = [
    JSON.stringify({ type: 'begin', data: { path: { text: './src/a.ts' } } }),
    JSON.stringify({ type: 'context', data: { path: { text: './src/a.ts' }, lines: { text: 'nearby\n' }, line_number: 1 } }),
    match('./src/a.ts', 2, 'export const PONG = 1;\n'),
    match('./src/a.ts', 9, 'x'.repeat(500) + 'PONG\n'),
    JSON.stringify({ type: 'end', data: { path: { text: './src/a.ts' } } }),
    match('../outside.txt', 1, 'PONG'),
    match('/etc/passwd', 1, 'PONG'),
    match('./src/../../up.txt', 1, 'PONG'),
    JSON.stringify({ type: 'summary', data: { stats: {} } }),
    'not json at all',
  ].join('\n') + '\n';
  const parsed = parseSearch(stdout, content);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.results.map(r => r.path), ['src/a.ts', 'src/a.ts']);
  assert.deepEqual(parsed.results[0], { path: 'src/a.ts', line: 2, text: 'export const PONG = 1;' });
  assert.equal(parsed.results[1].line, 9);
  assert.equal([...parsed.results[1].text].length, SEARCH_LIMITS.line + 1, 'a long line is cut to its limit and marked');
  assert.equal(parsed.truncated, true, 'a cut line is said');
});

test('A search that reached its bounds says so, and one that did not does not', () => {
  assert.equal(parseSearch(match('./a', 1, 'PONG\n') + '\n', content).truncated, false);
  // ripgrep writes one record a line; output that stopped inside the last one has no final newline.
  const cut = parseSearch(match('./a', 1, 'PONG\n') + '\n' + match('./b', 1, 'PONG\n'), content);
  assert.deepEqual(cut.results.map(r => r.path), ['a'], 'the line that was cut is dropped');
  assert.equal(cut.truncated, true);
  const full = match('./a', 1, 'PONG\n').repeat(3);
  const capped = parseSearch(full + 'x'.repeat(SEARCH_LIMITS.bytes), content);
  assert.equal(capped.truncated, true, 'the byte cap was reached');
  const many = Array.from({ length: SEARCH_LIMITS.results + 5 }, (_, i) => match(`./f${String(i).padStart(4, '0')}`, 1, 'PONG\n')).join('\n') + '\n';
  const limited = parseSearch(many, content);
  assert.equal(limited.results.length, SEARCH_LIMITS.results); assert.equal(limited.truncated, true);
});

test('Names come back as paths under the root, in order', () => {
  const parsed = parseSearch('./z/b.ts\n./a/c.ts\n../escape\n./\n', { query: 'c', kind: 'names', caseSensitive: false });
  assert.deepEqual(parsed.results.map(r => r.path), ['a/c.ts', 'z/b.ts']);
  assert.equal(parsed.truncated, false);
  assert.equal(parsed.kind, 'names');
});

test('A report from the host is returned as it was written', () => {
  assert.deepEqual(parseSearch('{"ok":false,"code":"remote_ripgrep_missing","error":"ripgrep (rg) is not installed on the remote host; the search needs it"}\n', content),
    { ok: false, code: 'remote_ripgrep_missing', error: 'ripgrep (rg) is not installed on the remote host; the search needs it' });
});

test('The search works on the Session workspace, through the profile it belongs to', async () => {
  const ran = [];
  const configuration = { profile: id => ({ id, name: id, host: '10.0.0.' + (id === 'p1' ? 1 : 2), user: 'me', authMethod: 'kerberos', remoteRoot: '~' }) };
  const resolveSession = async sessionId => sessionId === 'local' ? { remote: false } : { remote: true, workspace: { id: 'w1', profileId: 'p1', remotePath: '~/proj', mirrorPath: '/m/w1' } };
  const ssh = { run: async (profile, command, options) => { ran.push({ profile: profile.id, command, options }); return { ok: true, exitCode: 0, stdout: match('./src/i.ts', 3, 'PONG here\n') + '\n', stderr: '' }; } };
  const { search } = createSearch({ ssh, configuration, resolveSession });
  const result = await search({ sessionId: 's1', query: 'PONG', caseSensitive: false });
  assert.equal(isAccepted(result), true, 'the answer is one the client\'s api() accepts');
  assert.equal(ran.length, 1); assert.equal(ran[0].profile, 'p1');
  assert.ok(ran[0].command.includes("cd -- ~/'proj' >/dev/null 2>&1"), ran[0].command);
  assert.equal(ran[0].options.timeoutMs, SEARCH_LIMITS.timeoutMs);
  assert.deepEqual(result.results, [{ path: 'src/i.ts', line: 3, text: 'PONG here' }]);
  assert.equal(result.root, '~/proj'); assert.equal(result.workspaceId, 'w1'); assert.equal(result.sessionId, 's1');
  await assert.rejects(search({ sessionId: 'local', query: 'x', caseSensitive: false }), { code: 'not_remote_workspace' });
  ssh.run = async () => ({ ok: false, exitCode: 255, stdout: '', stderr: '', code: 'ssh_timeout', error: 'SSH operation timed out' });
  await assert.rejects(search({ sessionId: 's1', query: 'x', caseSensitive: false }), { code: 'ssh_timeout' });
});
