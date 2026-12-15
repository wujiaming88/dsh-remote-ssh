// The person's terminal on the Session's remote host, offered to DSH as one more shell.
//
// DSH starts a shell in the Session's working directory. A Session of a remote
// workspace works in a local directory that belongs to that workspace, so that
// directory is how the launcher knows which host the workspace is on: a file
// beside it, written here from the configuration, carries the ssh arguments.
// Any other Session — one of this machine — gets the shell DSH would have started
// for it, in the same way: the person's own shell, interactive, as if this launcher
// had not been chosen. Nothing is asked for on the way: with a
// key or a Kerberos ticket there is nothing to answer, and ssh says plainly
// when it cannot get in.
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { terminalSshArgs, quote, quotePath, sshOptions } from './ssh.js';

export const LAUNCHER_NAME = 'remote-ssh';
const SAFE_NAME = /^[A-Za-z0-9._-]+$/;

/** Where the remote shell starts: the workspace's directory, or the home directory when that one is gone — said, not hidden. */
export function remoteLoginCommand(remotePath) {
  return 'if cd -- ' + quotePath(remotePath) + ' 2>/dev/null; then :; else printf ' + quote('dsh-remote-ssh: cannot enter ' + remotePath + ', starting in the home directory\\n') + ' >&2; cd -- ~ 2>/dev/null; fi; exec "$SHELL" -l';
}

export function launcherSource(directory, { executable = 'ssh' } = {}) {
  if (!/^[A-Za-z0-9_./-]+$/.test(executable)) throw new Error('Unsafe ssh executable');
  return [
    '#!/bin/bash',
    '# Written by dsh-remote-ssh, and offered to DSH as a shell.',
    "# DSH starts it in the Session's working directory. A Session of a remote workspace works in a",
    '# local directory that belongs to that workspace; the file beside it names the host. Any other',
    "# Session gets this machine's own shell, as if this launcher had not been chosen.",
    'dsh_file=' + quote(join(directory, 'workspace-')) + '"${PWD##*/}".sh',
    'if [ -r "$dsh_file" ]; then',
    '  . "$dsh_file"',
    '  exec ' + executable + ' "${DSH_REMOTE_SSH_ARGS[@]}"',
    'fi',
    'exec "${SHELL:-/bin/sh}" -i',
    '',
  ].join('\n');
}

/** The ssh arguments for one workspace, as a bash array the launcher hands to ssh untouched. */
export function workspaceSource(args) {
  return ['# dsh-remote-ssh: how to reach the host of this workspace. Read by the launcher kept in this directory.', 'DSH_REMOTE_SSH_ARGS=( ' + args.map(quote).join(' ') + ' )', ''].join('\n');
}

// The launcher finds this file by the last name of the workspace's local directory, so that name has to be plain.
const localName = mirrorPath => typeof mirrorPath === 'string' && SAFE_NAME.test(mirrorPath.split(/[\\/]/).pop() || '') ? mirrorPath.split(/[\\/]/).pop() : '';

export function createRemoteTerminal({ stateDir, executable = 'ssh', platform = process.platform }) {
  const directory = join(stateDir, 'terminal'), launcher = join(directory, LAUNCHER_NAME);
  // DSH starts a shell with a POSIX script only where there is one to start.
  const offered = platform !== 'win32';
  const skipped = new Map();
  let controller;
  // A sync that was in flight when the plugin was removed must not write its files afterwards:
  // the removal uninstalls them, and a late write would leave launchers behind for a plugin
  // that is no longer there. `uninstall` waits for the sync it interrupted, then removes.
  let epoch = 0, inflight = null, removed = false;

  /** Bring the files in line with the configuration: one for each remote workspace, none for any other. */
  async function sync(snapshot) {
    if (!offered) return { offered: false };
    if (removed) return { offered: true, workspaces: 0, skipped: [...skipped.values()], removed: true };
    const mine = epoch;
    const run = async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const wanted = new Map(); skipped.clear();
      for (const workspace of snapshot.workspaces) {
        const name = localName(workspace.mirrorPath);
        if (!name || wanted.has(name)) { skipped.set(workspace.id, 'The workspace has no local directory of its own to start a terminal in'); continue; }
        const profile = snapshot.profiles.find(item => item.id === workspace.profileId);
        if (!profile) { skipped.set(workspace.id, 'The workspace belongs to no saved connection'); continue; }
        wanted.set(join(directory, 'workspace-' + name + '.sh'), workspaceSource(terminalSshArgs(profile, remoteLoginCommand(workspace.remotePath))));
      }
      wanted.set(launcher, launcherSource(directory, { executable }));
      for (const existing of await readdir(directory)) {
        const path = join(directory, existing);
        if ((existing.startsWith('workspace-') || existing === LAUNCHER_NAME) && !wanted.has(path)) await rm(path, { force: true });
      }
      for (const [path, text] of wanted) {
        if (mine !== epoch) return { offered: true, workspaces: 0, skipped: [...skipped.values()], superseded: true };
        let current = ''; try { current = await readFile(path, 'utf8'); } catch { /* not there yet */ }
        if (current === text) continue;
        await writeFile(path, text, { mode: path === launcher ? 0o700 : 0o600 });
      }
      await chmod(directory, 0o700);
      return { offered: true, workspaces: wanted.size - 1, skipped: [...skipped.values()] };
    };
    const started = inflight = run();
    try { return await started; } finally { if (inflight === started) inflight = null; }
  }

  /** Offer the launcher to DSH. Only the terminal controller is told; nothing else of DSH is touched. */
  function install(target) {
    controller = target;
    const candidates = controller?.config?.shellCandidates;
    if (!offered || !Array.isArray(candidates)) return false;
    if (!candidates.includes(launcher)) candidates.push(launcher);
    return true;
  }
  async function uninstall() {
    epoch++; removed = true;
    await (inflight || Promise.resolve()).catch(() => {});
    const candidates = controller?.config?.shellCandidates;
    if (Array.isArray(candidates)) { const at = candidates.indexOf(launcher); if (at >= 0) candidates.splice(at, 1); }
    await rm(directory, { recursive: true, force: true });
  }
  // `ok` is what the client's `api()` looks for in every answer; without it a successful call reads as a failure.
  const status = () => ({ ok: true, offered, installed: Array.isArray(controller?.config?.shellCandidates) && controller.config.shellCandidates.includes(launcher), launcher, skipped: [...skipped.values()] });
  return { directory, launcher, sync, install, uninstall, status };
}
