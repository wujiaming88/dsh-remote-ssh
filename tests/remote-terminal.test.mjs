import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { createRemoteTerminal, launcherSource, workspaceSource, remoteLoginCommand, LAUNCHER_NAME } from '../lib/remote-terminal.js';

const profile = { id: 'p1', name: 'box', host: '10.0.0.5', user: 'me', authMethod: 'kerberos', remoteRoot: '~' };
const snapshotFor = mirrorPath => ({ schemaVersion: 3, profiles: [profile], workspaces: [{ id: 'w1', profileId: 'p1', title: 'proj', remotePath: '~/my proj', mirrorPath }] });

function fixture(t, { platform = 'darwin', executable = 'ssh' } = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), 'dsh-terminal-')); t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  const terminal = createRemoteTerminal({ stateDir, platform, executable });
  return { stateDir, terminal };
}

test('The remote shell starts in the workspace directory, or says where it starts instead', () => {
  assert.equal(remoteLoginCommand('~/my proj'), "if cd -- ~/'my proj' 2>/dev/null; then :; else printf 'dsh-remote-ssh: cannot enter ~/my proj, starting in the home directory\\n' >&2; cd -- ~ 2>/dev/null; fi; exec \"$SHELL\" -l");
  assert.equal(remoteLoginCommand('~'), 'if cd -- ~ 2>/dev/null; then :; else printf \'dsh-remote-ssh: cannot enter ~, starting in the home directory\\n\' >&2; cd -- ~ 2>/dev/null; fi; exec "$SHELL" -l');
});

test('The launcher hands ssh what the workspace file says, and any other Session gets the local shell', async t => {
  const { stateDir, terminal } = fixture(t);
  const mirror = join(stateDir, 'workspaces', 'w1'); mkdirSync(mirror, { recursive: true });
  // A stand-in for ssh and one for the person's shell, each saying what it was started with.
  const bin = join(stateDir, 'bin'); mkdirSync(bin);
  writeFileSync(join(bin, 'ssh'), '#!/bin/sh\nprintf ssh; printf " %s" "$@"; printf "\\n"\n'); writeFileSync(join(bin, 'myshell'), '#!/bin/sh\nprintf "local shell"; printf " %s" "$@"; printf "\\n"\n');
  chmodSync(join(bin, 'ssh'), 0o755); chmodSync(join(bin, 'myshell'), 0o755);
  const env = { ...process.env, PATH: bin + delimiter + process.env.PATH, SHELL: join(bin, 'myshell') };
  const run = cwd => spawnSync('/bin/bash', [terminal.launcher, '-i'], { cwd, encoding: 'utf8', env });

  assert.deepEqual(await terminal.sync(snapshotFor(mirror)), { offered: true, workspaces: 1, skipped: [] });
  const files = readdirSync(terminal.directory).sort(); assert.deepEqual(files, [LAUNCHER_NAME, 'workspace-w1.sh']);
  assert.equal(statSync(terminal.launcher).mode & 0o777, 0o700); assert.equal(statSync(join(terminal.directory, 'workspace-w1.sh')).mode & 0o777, 0o600);
  const out = run(mirror);
  assert.equal(out.status, 0, out.stderr);
  assert.ok(out.stdout.startsWith('ssh -tt -o BatchMode=yes'), out.stdout);
  assert.ok(out.stdout.includes(" me@10.0.0.5 if cd -- ~/'my proj' 2>/dev/null; then :; else printf 'dsh-remote-ssh: cannot enter ~/my proj, starting in the home directory"), out.stdout);
  // A Session of this machine: the directory is not a remote workspace's, and the shell is the person's own.
  const home = join(stateDir, 'elsewhere'); mkdirSync(home);
  assert.equal(run(home).stdout, 'local shell -i\n', 'the shell DSH would have started, in the same way: interactive, as a login shell is not');
});

test("What is written follows the configuration: a workspace that is gone leaves no file, and an unchanged one is not rewritten", async t => {
  const { stateDir, terminal } = fixture(t);
  const mirror = join(stateDir, 'workspaces', 'w1');
  await terminal.sync(snapshotFor(mirror));
  const file = join(terminal.directory, 'workspace-w1.sh'); const before = statSync(file).mtimeMs;
  await new Promise(resolve => setTimeout(resolve, 12));
  await terminal.sync(snapshotFor(mirror)); assert.equal(statSync(file).mtimeMs, before, 'the same content is left as it is');
  await terminal.sync({ profiles: [profile], workspaces: [] }); assert.deepEqual(readdirSync(terminal.directory), [LAUNCHER_NAME], 'only the launcher is left');
  // A workspace whose local directory has no plain name of its own cannot be found by the launcher, and that is said.
  const odd = snapshotFor('/tmp/w 1/x y'); odd.workspaces[0].mirrorPath = '/tmp/w 1/x y';
  assert.deepEqual((await terminal.sync(odd)).skipped, ['The workspace has no local directory of its own to start a terminal in']);
  assert.deepEqual(readdirSync(terminal.directory), [LAUNCHER_NAME]);
  const none = { profiles: [], workspaces: snapshotFor(mirror).workspaces };
  assert.deepEqual((await terminal.sync(none)).skipped, ['The workspace belongs to no saved connection']);
});

test('DSH is offered the launcher once, as a shell candidate, and no longer after the plugin is gone', async t => {
  const { stateDir, terminal } = fixture(t);
  await terminal.sync(snapshotFor(join('w', 'w1')));
  assert.equal(terminal.install(undefined), false);
  const controller = { config: { shellCandidates: ['zsh', 'bash'] } };
  assert.equal(terminal.install(controller), true); terminal.install(controller);
  assert.deepEqual(controller.config.shellCandidates, ['zsh', 'bash', terminal.launcher]);
  assert.equal(terminal.status().installed, true);
  await terminal.uninstall();
  assert.deepEqual(controller.config.shellCandidates, ['zsh', 'bash']);
  assert.deepEqual(readdirSync(stateDir), [], 'nothing of it is left behind');
  // Where DSH could not start it, it is not offered at all.
  const windows = createRemoteTerminal({ stateDir, platform: 'win32' });
  assert.deepEqual(await windows.sync(snapshotFor(join('w', 'w1'))), { offered: false });
  assert.equal(windows.install(controller), false); assert.deepEqual(controller.config.shellCandidates, ['zsh', 'bash']);
});

test('A sync that was in flight when the plugin was removed writes nothing afterwards, and a removed one writes nothing again', async t => {
  const { stateDir, terminal } = fixture(t);
  const late = terminal.sync(snapshotFor(join('w', 'w1')));
  await terminal.uninstall();
  assert.deepEqual((await late).workspaces, 0, 'the sync the removal interrupted wrote no workspace file');
  assert.equal(existsSync(terminal.directory), false, 'nothing of it is left behind');
  assert.equal((await terminal.sync(snapshotFor(join('w', 'w1')))).removed, true, 'a configuration change after the removal writes nothing');
  assert.equal(existsSync(terminal.directory), false);
  assert.deepEqual(readdirSync(stateDir), []);
});

test('Nothing but a plain path to ssh goes into the launcher', () => {
  assert.throws(() => launcherSource('/x', { executable: 'ssh; rm -rf /' }), /Unsafe ssh executable/);
  assert.equal(workspaceSource(['-tt', "me@h", 'cd -- ~/"a b" && exec "$SHELL" -l']), '# dsh-remote-ssh: how to reach the host of this workspace. Read by the launcher kept in this directory.\nDSH_REMOTE_SSH_ARGS=( \'-tt\' \'me@h\' \'cd -- ~/"a b" && exec "$SHELL" -l\' )\n');
});
