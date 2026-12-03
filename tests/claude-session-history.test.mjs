import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  claudeSessionHistoryScript,
  parseClaudeSessionHistoryResult,
  readClaudeSessionHistory,
} from '../lib/claude-session-history.js';

const LIMIT = 32 * 1024 * 1024;
const code = expected => error => { assert.equal(error.code, expected); return true; };

async function fixture(t) {
  const parent = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(join(parent, 'dsh-claude-history-')));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const home = join(root, 'home');
  const projects = join(home, '.claude', 'projects');
  await mkdir(projects, { recursive: true });
  return { root, home, projects };
}

function runProcess(executable, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = [], stderr = [];
    child.on('error', reject);
    child.stdout.on('data', chunk => stdout.push(chunk));
    child.stderr.on('data', chunk => stderr.push(chunk));
    child.on('close', exitCode => resolve({
      ok: exitCode === 0,
      exitCode,
      stdout: Buffer.concat(stdout).toString('utf8'),
      stderr: Buffer.concat(stderr).toString('utf8'),
      ...(exitCode ? { code: 'ssh_command_failed', error: Buffer.concat(stderr).toString('utf8') } : {}),
    }));
  });
}

async function execute(home, sessionId, cwd, configDir) {
  const env = { PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8' };
  if (configDir) env.CLAUDE_CONFIG_DIR = configDir;
  return runProcess('python3', ['-c', claudeSessionHistoryScript, sessionId, cwd], env);
}

async function read(home, sessionId, cwd, configDir) {
  return parseClaudeSessionHistoryResult(await execute(home, sessionId, cwd, configDir));
}

async function sessionFile(projects, directory, sessionId, lines, ending = '\n') {
  const parent = join(projects, directory);
  await mkdir(parent, { recursive: true });
  const path = join(parent, sessionId + '.jsonl');
  const body = lines.map(line => typeof line === 'string' ? line : JSON.stringify(line)).join('\n') + ending;
  await writeFile(path, body);
  return { path, body };
}

let sequence = 0;
function row(sessionId, cwd, type, extra = {}) {
  sequence += 1;
  return {
    sessionId,
    cwd,
    uuid: `uuid-${sequence}`,
    timestamp: `2026-01-02T03:04:${String(sequence % 60).padStart(2, '0')}.000Z`,
    type,
    ...extra,
  };
}

function messageRow(sessionId, cwd, type, content, extra = {}) {
  return row(sessionId, cwd, type, { message: { role: type, content }, ...extra });
}

function validEnvelope(record = { version: 1, id: 'u1', role: 'user', timestamp: '2026-01-01T00:00:00Z', blocks: [{ type: 'text', text: 'ok' }] }) {
  const ndjson = JSON.stringify(record) + '\n';
  return {
    ok: true,
    sourceKind: 'claude-session',
    sourceSessionId: 'session',
    cut: { path: '/remote/session.jsonl', offset: Buffer.byteLength(ndjson) },
    ndjson,
    stats: { sourceLines: 1, records: 1 },
  };
}

function sshResult(value, extra = {}) {
  return { ok: true, exitCode: 0, stdout: typeof value === 'string' ? value : JSON.stringify(value), stderr: '', ...extra };
}

test('real Python filters runtime rows and normalizes conversation, tools, systems and attachments', async t => {
  const f = await fixture(t);
  const sid = 'conversation';
  const cwd = join(f.root, 'repo');
  const rows = [
    messageRow(sid, cwd, 'user', [
      { type: 'text', text: 'Inspect this image' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'PNG_BASE64_SECRET' } },
    ], { promptId: 'prompt-preferred', turnAttributionKey: 'turn-fallback', isSidechain: false }),
    messageRow(sid, cwd, 'assistant', [
      { type: 'thinking', thinking: 'A private thought', signature: 'SIGNATURE_SECRET' },
      { type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: '/tmp/a.txt' } },
      { type: 'text', text: 'I will read it.' },
    ], { turnAttributionKey: 'turn-fallback', isSidechain: true }),
    messageRow(sid, cwd, 'user', [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'file text', is_error: true }]),
    messageRow(sid, cwd, 'user', [{ type: 'tool_result', tool_use_id: 'tool-2', content: [
      { type: 'text', text: 'tool image follows' },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'JPG_BASE64_SECRET' } },
    ], is_error: false }]),
    row(sid, cwd, 'system', { subtype: 'compact_boundary', content: 'Context compacted' }),
    row(sid, cwd, 'system', { subtype: 'api_error', error: { message: 'Rate limited' } }),
    row(sid, cwd, 'attachment', { attachment: { rendered: 'Rendered attachment text', data: 'ATTACHMENT_BINARY_SECRET' } }),
    row(sid, cwd, 'system', { subtype: 'mode', content: 'Plan mode' }),
    row(sid, cwd, 'api-request', { message: { role: 'assistant', content: 'not conversation' } }),
    row(sid, cwd, 'api-request-usage', { content: 'not conversation' }),
    row(sid, cwd, 'queue-operation', { content: 'queued' }),
    row(sid, cwd, 'cost', { content: '$1.00' }),
    row(sid, cwd, 'mode', { content: 'bypass' }),
    row(sid, cwd, 'title', { content: 'generated title' }),
  ];
  const written = await sessionFile(f.projects, 'project', sid, rows);
  const result = await read(f.home, sid, cwd);
  assert.equal(result.ok, true);
  assert.equal(result.sourceKind, 'claude-session');
  assert.equal(result.sourceSessionId, sid);
  assert.equal(result.cut.path, written.path);
  assert.equal(result.cut.offset, Buffer.byteLength(written.body));
  assert.deepEqual(result.stats, { sourceLines: rows.length, records: 7 });
  const records = result.ndjson.trim().split('\n').map(JSON.parse);
  assert.deepEqual(records.map(record => record.role), ['user', 'assistant', 'user', 'user', 'system', 'system', 'attachment']);
  assert.equal(records[0].id, rows[0].uuid);
  assert.equal(records[0].turnId, 'prompt-preferred');
  assert.equal(records[0].sidechain, false);
  assert.deepEqual(records[0].blocks, [
    { type: 'text', text: 'Inspect this image' },
    { type: 'omitted', description: 'image content omitted' },
  ]);
  assert.equal(records[1].turnId, 'turn-fallback');
  assert.equal(records[1].sidechain, true);
  assert.deepEqual(records[1].blocks, [
    { type: 'thinking', thinking: 'A private thought' },
    { type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: '/tmp/a.txt' } },
    { type: 'text', text: 'I will read it.' },
  ]);
  assert.deepEqual(records[2].blocks, [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'file text', is_error: true }]);
  assert.deepEqual(records[3].blocks[0].content, [
    { type: 'text', text: 'tool image follows' },
    { type: 'omitted', description: 'image content omitted' },
  ]);
  assert.deepEqual(records[4].blocks, [{ type: 'text', text: 'Context compacted' }]);
  assert.deepEqual(records[5].blocks, [{ type: 'text', text: 'Rate limited' }]);
  assert.deepEqual(records[6].blocks, [{ type: 'text', text: 'Rendered attachment text' }]);
  assert.doesNotMatch(result.ndjson, /PNG_BASE64_SECRET|JPG_BASE64_SECRET|SIGNATURE_SECRET|ATTACHMENT_BINARY_SECRET/);
  assert.doesNotMatch(result.ndjson, /queued|generated title|Plan mode|\$1\.00/);
});

test('active JSONL reads only the initially sized complete-line prefix', async t => {
  const f = await fixture(t);
  const sid = 'active';
  const cwd = '/work/active';
  const complete = messageRow(sid, cwd, 'user', 'complete message');
  const partial = JSON.stringify(messageRow(sid, cwd, 'assistant', 'still being appended')).slice(0, -12);
  const written = await sessionFile(f.projects, 'project', sid, [complete, partial], '');
  // sessionFile joins with one newline: the first row is complete, the second is not.
  const firstLine = JSON.stringify(complete) + '\n';
  assert.equal(written.body, firstLine + partial);
  const result = await read(f.home, sid, cwd);
  assert.equal(result.cut.offset, Buffer.byteLength(firstLine));
  assert.deepEqual(result.stats, { sourceLines: 1, records: 1 });
  assert.equal(JSON.parse(result.ndjson).blocks[0].text, 'complete message');
  assert.doesNotMatch(result.ndjson, /still being appended/);
});

test('multiple candidates require one cwd match and selected files enforce identity and content', async t => {
  const f = await fixture(t);
  const sid = 'ambiguous';
  const a = messageRow(sid, '/work/a', 'user', 'from a');
  const b = messageRow(sid, '/work/b', 'user', 'from b');
  await sessionFile(f.projects, 'a', sid, [a]);
  const selectedPath = (await sessionFile(f.projects, 'b', sid, [b])).path;
  const selected = await read(f.home, sid, '/work/b');
  assert.equal(selected.cut.path, selectedPath);
  assert.match(selected.ndjson, /from b/);
  await assert.rejects(read(f.home, sid, '/work/missing'), code('remote_history_ambiguous'));
  await sessionFile(f.projects, 'a', sid, [messageRow(sid, '/work/b', 'user', 'also b')]);
  await assert.rejects(read(f.home, sid, '/work/b'), code('remote_history_ambiguous'));

  const wrong = messageRow('another-session', '/work/wrong', 'user', 'wrong identity');
  await sessionFile(f.projects, 'wrong', 'wrong-identity', [wrong]);
  await assert.rejects(read(f.home, 'wrong-identity', '/work/wrong'), code('remote_history_invalid'));
  await sessionFile(f.projects, 'empty', 'no-messages', [row('no-messages', '/work/empty', 'queue-operation', { content: 'queued' })]);
  await assert.rejects(read(f.home, 'no-messages', '/work/empty'), code('remote_history_invalid'));
  await sessionFile(f.projects, 'cwd', 'wrong-cwd', [messageRow('wrong-cwd', '/work/other', 'user', 'text')]);
  await assert.rejects(read(f.home, 'wrong-cwd', '/work/expected'), code('remote_history_invalid'));
});

test('CLAUDE_CONFIG_DIR is honored and recursive discovery remains read-only', async t => {
  const f = await fixture(t);
  const config = join(f.root, "config ' quoted");
  const projects = join(config, 'projects');
  const sid = 'custom-home';
  const cwd = join(f.root, "repo ' quoted");
  const written = await sessionFile(projects, 'one/two/three', sid, [messageRow(sid, cwd, 'user', 'custom config')]);
  const before = await realpath(written.path);
  const result = await read(f.home, sid, cwd, config);
  assert.equal(result.cut.path, before);
  assert.match(result.ndjson, /custom config/);
  assert.equal(await realpath(written.path), before);
});

test('filtered NDJSON over 32 MiB fails closed instead of emitting an oversized response', async t => {
  const f = await fixture(t);
  const sid = 'oversized';
  const cwd = '/work/oversized';
  await sessionFile(f.projects, 'project', sid, [messageRow(sid, cwd, 'user', 'x'.repeat(LIMIT))]);
  const result = await execute(f.home, sid, cwd);
  assert.equal(result.ok, false);
  assert.ok(Buffer.byteLength(result.stdout) < 4096);
  assert.throws(() => parseClaudeSessionHistoryResult(result), code('remote_history_too_large'));
});

test('SSH result parsing validates envelopes, records, sizes and sanitizes typed binary input', async () => {
  const valid = validEnvelope();
  assert.deepEqual(parseClaudeSessionHistoryResult(sshResult(valid)), valid);
  assert.throws(() => parseClaudeSessionHistoryResult(sshResult('not json')), code('remote_protocol_error'));
  assert.throws(() => parseClaudeSessionHistoryResult(sshResult({ ...valid, sourceKind: 'other' })), code('remote_protocol_error'));
  assert.throws(() => parseClaudeSessionHistoryResult(sshResult({ ...valid, cut: { path: '/x', offset: -1 } })), code('remote_protocol_error'));
  assert.throws(() => parseClaudeSessionHistoryResult(sshResult({ ...valid, stats: { sourceLines: 1, records: 2 } })), code('remote_protocol_error'));
  assert.throws(() => parseClaudeSessionHistoryResult(sshResult({ ...valid, ndjson: '{bad}\n' })), code('remote_protocol_error'));
  assert.throws(() => parseClaudeSessionHistoryResult(sshResult({ ...valid, ndjson: JSON.stringify({ version: 1, id: 'u', role: 'user', blocks: [] }) + '\n' })), code('remote_protocol_error'));
  assert.throws(() => parseClaudeSessionHistoryResult(sshResult({ ...valid, ndjson: 'x'.repeat(LIMIT + 1) })), code('remote_history_too_large'));
  assert.throws(() => parseClaudeSessionHistoryResult(sshResult({ ok: false, code: 'remote_history_ambiguous', error: 'ambiguous' }, { ok: false, exitCode: 1 })), code('remote_history_ambiguous'));
  assert.throws(() => parseClaudeSessionHistoryResult(sshResult(valid, { ok: false, exitCode: 255, code: 'ssh_connection_failed', error: 'closed' })), code('ssh_connection_failed'));
  assert.throws(() => parseClaudeSessionHistoryResult({ ok: false, stdout: '', stderr: 'Permission denied', code: 'ssh_authentication_failed' }), code('ssh_authentication_failed'));

  const binary = validEnvelope({ version: 1, id: 'a', role: 'assistant', timestamp: 'now', blocks: [
    { type: 'tool_use', id: 'tool', name: 'Image', input: { image: { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'REMOTE_SECRET' } } } },
  ] });
  const cleaned = parseClaudeSessionHistoryResult(sshResult(binary));
  assert.doesNotMatch(cleaned.ndjson, /REMOTE_SECRET/);
  assert.match(cleaned.ndjson, /image content omitted/);
});

test('readClaudeSessionHistory uses bounded ssh.run, literal quoting and verifies returned identity', async t => {
  const f = await fixture(t);
  const sid = 'ssh-api';
  const cwd = join(f.root, "repo ' $(not-executed)");
  await sessionFile(f.projects, 'project', sid, [messageRow(sid, cwd, 'user', 'through ssh api')]);
  const calls = [];
  const controller = new AbortController();
  const ssh = {
    async run(profile, command, options) {
      calls.push({ profile, command, options });
      return runProcess('/bin/sh', ['-c', command], { PATH: process.env.PATH, HOME: f.home, LANG: 'C.UTF-8' });
    },
  };
  const profile = { id: 'fixture' };
  const result = await readClaudeSessionHistory({ ssh, profile, agentSessionId: sid, remoteCwd: cwd, signal: controller.signal });
  assert.match(result.ndjson, /through ssh api/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].profile, profile);
  assert.equal(calls[0].options.signal, controller.signal);
  assert.equal(calls[0].options.timeoutMs, 120000);
  assert.ok(calls[0].options.maxBytes > LIMIT && calls[0].options.maxBytes <= 65 * 1024 * 1024);
  assert.match(calls[0].command, /python3 -c/);
  assert.doesNotMatch(calls[0].command, /acp/i);

  const wrongIdentity = {
    async run() { return sshResult(validEnvelope()); },
  };
  await assert.rejects(readClaudeSessionHistory({ ssh: wrongIdentity, profile, agentSessionId: sid, remoteCwd: cwd }), code('remote_history_invalid'));
});
