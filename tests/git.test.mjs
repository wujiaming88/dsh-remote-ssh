import test from 'node:test';
import { isAccepted } from '../src/client/api.js';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { gitStatusCommand, parseGitStatus, gitFileCommand, parseGitFile, workspaceRelativePath, createGit, GIT_LIMITS } from '../lib/git.js';

// A repository with every kind of change, made by real Git, so the parser is read what Git writes.
function repository(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-git-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => { const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  const put = (name, data) => writeFileSync(join(dir, name), data);
  put('tracked.txt', 'one\ntwo\nthree\n'); put('staged.txt', 'keep\n'); put('gone.txt', 'bye\n'); put('old name.txt', 'renamed\n'); put('bin.dat', Buffer.from([0, 1, 2]));
  mkdirSync(join(dir, 'src')); put('src/app.js', 'a\n');
  git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-q', '-m', 'base');
  // Working tree against the index: a change, a deletion, a binary change, a file Git has not seen.
  put('tracked.txt', 'one\nTWO\nthree\n'); rmSync(join(dir, 'gone.txt')); put('bin.dat', Buffer.from([0, 9, 9])); put('new.txt', 'fresh\n');
  // Index against HEAD: a change, an addition, a rename.
  put('staged.txt', 'keep\nmore\n'); put('src/added.js', 'x\n'); git('add', 'staged.txt', 'src/added.js'); git('mv', 'old name.txt', 'new name.txt');
  return { dir, git, put };
}

// The remote hosts have GNU base64 (-w0); a machine running these tests may not.
function shell(t, dir) {
  const bin = mkdtempSync(join(tmpdir(), 'dsh-git-bin-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  // The real one, by its path: a bare name would find this stand-in again.
  writeFileSync(join(bin, 'base64'), '#!/bin/sh\n[ "$1" = "-w0" ] && shift\nexec /usr/bin/base64 "$@" | tr -d "\\n"\n'); chmodSync(join(bin, 'base64'), 0o755);
  return (command, cwd = dir) => { const r = spawnSync('/bin/sh', ['-c', command], { cwd, encoding: 'utf8', env: { ...process.env, PATH: bin + delimiter + process.env.PATH } }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
}

test('The lists come from what Git says: working tree against index, index against the last commit', t => {
  const { dir } = repository(t);
  const run = shell(t, dir);
  const parsed = parseGitStatus(run(gitStatusCommand(dir)));
  assert.equal(parsed.ok, true); assert.equal(parsed.branch, 'main'); assert.equal(parsed.truncated, false);
  assert.deepEqual(parsed.unstaged.map(e => [e.path, e.status]), [['bin.dat', 'modified'], ['gone.txt', 'deleted'], ['new.txt', 'untracked'], ['tracked.txt', 'modified']]);
  assert.deepEqual(parsed.staged.map(e => [e.path, e.status]), [['new name.txt', 'renamed'], ['src/added.js', 'added'], ['staged.txt', 'modified']]);
  const byName = Object.fromEntries([...parsed.unstaged, ...parsed.staged].map(e => [e.path, e]));
  assert.deepEqual([byName['tracked.txt'].additions, byName['tracked.txt'].deletions], [1, 1]);
  assert.equal(byName['bin.dat'].binary, true); assert.equal(byName['bin.dat'].additions, null);
  assert.equal(byName['new.txt'].additions, undefined, 'a file Git has not seen has no counts yet');
  assert.equal(byName['new name.txt'].from, 'old name.txt');
  assert.deepEqual([byName['staged.txt'].additions, byName['staged.txt'].deletions], [1, 0]);
});

test('A directory that is not a repository, or is not there, is reported as that', t => {
  const plain = mkdtempSync(join(tmpdir(), 'dsh-plain-')); t.after(() => rmSync(plain, { recursive: true, force: true }));
  const run = shell(t, plain);
  assert.deepEqual(parseGitStatus(run(gitStatusCommand(plain))), { ok: false, code: 'not_git_repository', error: 'The workspace directory is not inside a Git repository' });
  assert.deepEqual(parseGitStatus(run(gitStatusCommand(join(plain, 'absent')))), { ok: false, code: 'remote_directory_missing', error: 'The workspace directory does not exist on the remote host' });
});

test('A file is read before and after: against the index when not staged, against the last commit when staged', t => {
  const { dir, put } = repository(t);
  const run = shell(t, dir);
  const read = (rel, staged) => parseGitFile(run(gitFileCommand(dir, rel, { staged })), rel);
  let file = read('tracked.txt', false);
  assert.deepEqual([file.ok, file.old, file.new, file.oldBinary, file.newBinary, file.oldTooLarge], [true, 'one\ntwo\nthree\n', 'one\nTWO\nthree\n', false, false, false]);
  file = read('staged.txt', false); assert.deepEqual([file.old, file.new], ['keep\nmore\n', 'keep\nmore\n'], 'nothing differs from the index any more');
  file = read('staged.txt', true); assert.deepEqual([file.old, file.new], ['keep\n', 'keep\nmore\n']);
  file = read('new.txt', false); assert.deepEqual([file.old, file.new], ['', 'fresh\n'], 'a file Git has not seen had no earlier text');
  file = read('gone.txt', false); assert.deepEqual([file.old, file.new], ['bye\n', ''], 'a deleted file has none now');
  file = read('bin.dat', false); assert.equal(file.newBinary, true); assert.equal(file.oldBinary, true); assert.equal(file.new, '');
  put('big.txt', 'x'.repeat(GIT_LIMITS.textBytes + 1));
  file = read('big.txt', false); assert.equal(file.newTooLarge, true); assert.equal(file.new, '');
  file = read('src/app.js', false); assert.deepEqual([file.old, file.new], ['a\n', 'a\n'], 'a file in a directory of the workspace');
});

test('A file is named from the workspace root and cannot climb out of it', () => {
  assert.equal(workspaceRelativePath('src/a.js'), 'src/a.js');
  for (const bad of ['', '/etc/passwd', '../x', 'a/../b', 'a//b', 'a\nb', 'a\0b', undefined, 5]) assert.throws(() => workspaceRelativePath(bad), { code: 'invalid_path' }, JSON.stringify(bad));
});

test('The Git view works on the Session workspace, through the profile it belongs to', async () => {
  const ran = [];
  const configuration = { profile: id => ({ id, name: id, host: '10.0.0.9', user: 'me', authMethod: 'kerberos', remoteRoot: '~' }) };
  const resolveSession = async sessionId => sessionId === 'local' ? { remote: false } : { remote: true, workspace: { id: 'w1', profileId: 'p1', remotePath: '~/proj', mirrorPath: '/m/w1' } };
  const ssh = { run: async (profile, command, options) => { ran.push({ profile: profile.id, command, options }); return { ok: true, exitCode: 0, stdout: 'branch main\n\n__dsh_remote_ssh_git__ unstaged\n\n__dsh_remote_ssh_git__ staged\n\n__dsh_remote_ssh_git__ status\n M a.txt\0', stderr: '' }; } };
  const git = createGit({ ssh, configuration, resolveSession });
  const status = await git.status({ sessionId: 's1' });
  assert.equal(isAccepted(status), true, 'the answer is one the client\'s api() accepts');
  assert.equal(status.branch, 'main'); assert.deepEqual(status.unstaged, [{ path: 'a.txt', status: 'modified' }]); assert.equal(status.workspaceId, 'w1');
  assert.ok(ran[0].command.startsWith("cd -- ~/'proj' >/dev/null 2>&1"), ran[0].command); assert.equal(ran[0].profile, 'p1');
  const file = await git.file({ sessionId: 's1', path: 'a.txt', staged: true });
  assert.equal(isAccepted(file), true);
  assert.equal(file.staged, true); assert.ok(ran[1].command.includes('git show "HEAD:$dsh_p"'), ran[1].command);
  await assert.rejects(git.status({ sessionId: 'local' }), { code: 'not_remote_workspace' });
  await assert.rejects(git.file({ sessionId: 's1', path: '../x' }), { code: 'invalid_path' });
  ssh.run = async () => ({ ok: false, exitCode: 255, stdout: '', stderr: '', code: 'ssh_connection_failed', error: 'x' });
  await assert.rejects(git.status({ sessionId: 's1' }), { code: 'ssh_connection_failed' });
});
