// Search, the Git view, port forwards and the terminal launcher on real hosts, over real SSH.
// Opt in with the hosts to use: DSH_REAL_HOSTS=devbox,devbox2,10.251.254.29 node --test tests/real-host-host-access.test.mjs
// Everything this creates on a host is in one temporary directory of its own, removed at the end.
import nodeTest from 'node:test';
import { realHostTest } from './helpers/real-host-lock.mjs';

// Every test here works on the real host and holds it while it runs (tests/helpers/real-host-lock.mjs).
const test = realHostTest(nodeTest);
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSshExecutor } from '../lib/ssh.js';
import { createSearch } from '../lib/search.js';
import { createGit } from '../lib/git.js';
import { createForwards } from '../lib/forwards.js';
import { createRemoteTerminal } from '../lib/remote-terminal.js';

const hosts = (process.env.DSH_REAL_HOSTS || '').split(',').map(value => value.trim()).filter(Boolean);
const here = dirname(fileURLToPath(import.meta.url));
const USER = process.env.DSH_REAL_USER || 'wujiaming.ai';
const ssh = createSshExecutor();
const retries = { count: 0, where: [] };
// The launcher, started where DSH would start it, typed into as a person would; what came of it is returned as is.
const terminalSession = (cwd, launcher) => spawnSync('python3', [join(here, 'helpers', 'pty-session.py'), '45', '/bin/bash', launcher], { cwd, encoding: 'utf8', timeout: 70000,
  input: 'printf "DSH_HOST=%s\\n" "$(hostname)"; printf "DSH_DIR=%s\\n" "$PWD"' });
// A new connection now and then does not come up towards a distant host. That is the link, not what is under test,
// so a command whose connection never opened is tried again, at most twice — and every such time is reported.
async function run(profile, command, options) {
  for (let attempt = 0; ; attempt++) {
    const result = await ssh.run(profile, command, options);
    const notConnected = !result.ok && result.exitCode === 255 && /Operation timed out|Connection timed out|Connection reset|closed by remote host/.test(result.stderr);
    if (!notConnected || attempt >= 2) return result;
    retries.count++; retries.where.push(command.slice(0, 40));
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
}

async function remoteText(profile, command) {
  const result = await run(profile, command, { timeoutMs: 60000 });
  assert.equal(result.ok, true, result.stderr || result.error || ('exit ' + result.exitCode));
  return result.stdout.replace(/\r\n/g, '\n');
}
const inUse = port => new Promise(resolve => { const probe = createServer(); probe.once('error', () => resolve(true)); probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(false))); });
async function freePort() { for (;;) { const port = 20000 + Math.floor(Math.random() * 20000); if (!(await inUse(port))) return port; } }
// Each look is a connection of its own, so they are spaced out: a host limits how many it takes at once.
async function until(read, accepts, ms = 30000) { let last = null; for (const end = Date.now() + ms; Date.now() < end;) { last = await read(); if (accepts(last)) return last; await new Promise(resolve => setTimeout(resolve, 1500)); } return last; }

for (const host of hosts) test(`search, Git, port forwards and the terminal launcher work on ${host}`, { skip: !hosts.length, timeout: 240000 }, async t => {
  const profile = { id: 'real', name: host, host, user: USER, port: 22, authMethod: 'kerberos', remoteRoot: '~' };
  const local = await mkdtemp(join(tmpdir(), 'dsh-real-host-access-'));
  const created = [], services = [];
  const forwards = createForwards({ stateFile: join(local, 'forwards.json'), profileOf: id => id === 'real' ? profile : (() => { throw Object.assign(new Error('unknown'), { code: 'invalid_profile' }); })() });
  await forwards.load();
  let remoteDirectory = '';
  try {
    // A directory on the host with a file that matches, one in a subdirectory, and others that must not be found.
    const who = '-c user.name=dsh -c user.email=dsh@invalid';
    remoteDirectory = (await remoteText(profile, `d=$(mktemp -d ~/dsh-host-access.XXXXXX) && cd "$d" && printf 'hello remote needle\\nsecond line\\n' > match.txt && printf 'nothing here\\n' > other.log && printf 'NEEDLE upper\\n' > case.txt && mkdir sub && printf 'nested needle\\n' > sub/deep.js && printf 'ignored needle\\n' > skip.log && printf 'skip.log\\n' > .gitignore && printf '\\000\\001binary needle\\000\\n' > bin.dat && printf 'hidden needle\\n' > .hidden && git init -q -b main && git ${who} add -A && git ${who} commit -q -m base && printf 'hello remote needle\\nCHANGED\\n' > match.txt && printf 'staged\\n' > staged.txt && git add staged.txt && printf 'untracked\\n' > new.txt && git --version && hostname && printf '%s\\n' "$d"`)).trim().split('\n');
    const hostname = remoteDirectory.at(-2), directory = remoteDirectory.at(-1);
    const root = '~/' + directory.slice(directory.lastIndexOf('/') + 1);
    created.push(directory);
    const bound = { remote: true, workspace: { id: 'w', profileId: 'real', remotePath: root, mirrorPath: join(local, 'workspaces', 'w') }, cwd: join(local, 'workspaces', 'w'), canonicalRemotePath: root };
    // The modules are given the same entry point, so a connection that never opened is tried again for them too.
    const modules = { ssh: { run }, configuration: { profile: id => id === 'real' ? profile : (() => { throw Object.assign(new Error('unknown'), { code: 'invalid_profile' }); })() }, resolveSession: async () => bound };
    const search = createSearch(modules), gitView = createGit(modules);

    // Search: ripgrep on the host, as it decides what to skip.
    const found = await search.search({ sessionId: 's', query: 'needle', caseSensitive: true });
    assert.equal(found.ok, true); assert.equal(found.root, root);
    assert.deepEqual(found.results.map(result => [result.path, result.line, result.text]), [['match.txt', 1, 'hello remote needle'], ['sub/deep.js', 1, 'nested needle']], 'gitignored, hidden and binary files are not reported; with case mattering, NEEDLE is not a match');
    assert.equal(found.truncated, false);
    const insensitive = await search.search({ sessionId: 's', query: 'needle', caseSensitive: false });
    assert.deepEqual(insensitive.results.map(result => result.path), ['case.txt', 'match.txt', 'sub/deep.js']);
    assert.deepEqual((await search.search({ sessionId: 's', query: 'deep', kind: 'names', caseSensitive: true })).results, [{ path: 'sub/deep.js' }]);
    assert.deepEqual((await search.search({ sessionId: 's', query: 'match', kind: 'names', caseSensitive: false })).results, [{ path: 'match.txt' }]);
    await assert.rejects(search.search({ sessionId: 's', query: '' }), { code: 'invalid_search' });
    await assert.rejects(search.search({ sessionId: 's', query: 'needle' }), { code: 'invalid_search' }, 'whether case matters is said, never assumed');

    // The Git view: what differs, and the text before and after.
    const status = await gitView.status({ sessionId: 's' });
    assert.equal(status.ok, true); assert.equal(status.branch, 'main');
    assert.deepEqual(status.staged.map(entry => [entry.path, entry.status, entry.additions, entry.deletions]), [['staged.txt', 'added', 1, 0]]);
    assert.deepEqual(status.unstaged.map(entry => [entry.path, entry.status, entry.additions ?? null, entry.deletions ?? null]), [['match.txt', 'modified', 1, 1], ['new.txt', 'untracked', null, null]]);
    const changed = await gitView.file({ sessionId: 's', path: 'match.txt' });
    assert.deepEqual([changed.old, changed.new], ['hello remote needle\nsecond line\n', 'hello remote needle\nCHANGED\n']);
    const staged = await gitView.file({ sessionId: 's', path: 'staged.txt', staged: true });
    assert.deepEqual([staged.old, staged.new], ['', 'staged\n']);
    assert.deepEqual((await gitView.file({ sessionId: 's', path: 'new.txt' })).new, 'untracked\n');
    await assert.rejects(gitView.file({ sessionId: 's', path: '../.bashrc' }), { code: 'invalid_path' }, 'a file is named from the workspace root and cannot climb out of it');
    // A directory that is not in a repository is reported as that, and nothing else.
    const plain = (await remoteText(profile, 'p=$(mktemp -d ~/dsh-host-access-plain.XXXXXX) && printf \'%s\\n\' "$p"')).trim();
    created.push(plain);
    const plainRoot = '~/' + plain.slice(plain.lastIndexOf('/') + 1);
    assert.deepEqual(await createGit({ ...modules, resolveSession: async () => ({ ...bound, canonicalRemotePath: plainRoot, workspace: { ...bound.workspace, remotePath: plainRoot } }) }).status({ sessionId: 's' }),
      { ok: false, code: 'not_git_repository', error: 'The workspace directory is not inside a Git repository', sessionId: 's', workspaceId: 'w' });
    assert.deepEqual(await createSearch({ ...modules, resolveSession: async () => ({ ...bound, canonicalRemotePath: '~/dsh-host-access-absent', workspace: { ...bound.workspace, remotePath: '~/dsh-host-access-absent' } }) }).search({ sessionId: 's', query: 'x', caseSensitive: true }),
      { ok: false, code: 'remote_directory_missing', error: 'The workspace directory does not exist on the remote host', sessionId: 's', workspaceId: 'w', root: '~/dsh-host-access-absent' });

    // A local port forward: a service on the host, reached through 127.0.0.1 of this machine.
    const servicePort = await freePort(), listenPort = await freePort(); services.push(servicePort);
    await remoteText(profile, `cd -- '${directory}' && (nohup python3 -m http.server ${servicePort} --bind 127.0.0.1 >/dev/null 2>&1 &) && sleep 1 && python3 -c "import urllib.request;print(urllib.request.urlopen('http://127.0.0.1:${servicePort}/match.txt',timeout=5).read().decode().splitlines()[1])"`);
    const localForward = await forwards.set({ profileId: 'real', direction: 'local', listenPort, targetPort: servicePort });
    try {
      const started = await forwards.start({ id: localForward.id });
      assert.equal(started.state, 'running', started.error);
      const page = await until(() => fetch(`http://127.0.0.1:${listenPort}/match.txt`).then(response => response.text(), () => null), value => value !== null);
      assert.equal(page, 'hello remote needle\nCHANGED\n', 'the file on the host, through the forward');
      // A port cannot be listened on twice; ssh says so and the forward is reported as ended, with ssh's words.
      const clashing = await forwards.set({ profileId: 'real', direction: 'local', listenPort, targetPort: servicePort });
      // ssh reports a local port it cannot bind once its connection is up, so on a distant host that takes a moment longer.
      await forwards.start({ id: clashing.id });
      const clash = await until(() => forwards.list(), value => value.forwards.find(forward => forward.id === clashing.id).state === 'exited');
      assert.equal(clash.forwards.find(forward => forward.id === clashing.id).state, 'exited');
      assert.match(clash.forwards.find(forward => forward.id === clashing.id).error, /Address already in use|bind/);
    } finally { await forwards.stop({ id: localForward.id }); }
    assert.equal((await forwards.list()).forwards.find(forward => forward.id === localForward.id).state, 'exited');
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(await inUse(listenPort), false, 'the local port is closed again');
    assert.equal(spawnSync('pgrep', ['-f', '127.0.0.1:' + listenPort + ':']).status, 1, 'no ssh process is left for the forward');

    // A reverse forward: a service of this machine, reached through 127.0.0.1 of the host.
    const marker = 'from this machine ' + Date.now();
    const service = createServer((request, response) => response.end(marker));
    await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
    const reverseListen = await freePort();
    try {
      await assert.rejects(forwards.set({ profileId: 'real', direction: 'reverse', listenPort: reverseListen, targetPort: service.address().port }), { code: 'confirmation_required' });
      const reverse = await forwards.set({ profileId: 'real', direction: 'reverse', listenPort: reverseListen, targetPort: service.address().port, confirm: true });
      assert.equal((await forwards.start({ id: reverse.id })).state, 'running');
      const reached = await until(() => run(profile, `python3 -c "import urllib.request;print(urllib.request.urlopen('http://127.0.0.1:${reverseListen}/',timeout=5).read().decode())"`), value => value.stdout.trim() === marker);
      assert.equal(reached.stdout.trim(), marker, 'from the host, through the forward');
    } finally { await forwards.shutdown(); await new Promise(resolve => service.close(resolve)); }
    const afterStop = await run(profile, `python3 -c "import urllib.request;print(urllib.request.urlopen('http://127.0.0.1:${reverseListen}/',timeout=5).read().decode())" 2>&1 | tail -n 1`);
    assert.notEqual(afterStop.stdout.trim(), marker, 'the port on the host is closed again');

    // The terminal launcher: started where DSH would start it, it ends in a login shell on the host, in the workspace directory.
    const mirror = join(local, 'workspaces', 'w'); await mkdir(mirror, { recursive: true });
    const terminal = createRemoteTerminal({ stateDir: local });
    await terminal.sync({ profiles: [profile], workspaces: [{ id: 'w', profileId: 'real', remotePath: root, mirrorPath: mirror }] });
    assert.deepEqual((await readdir(terminal.directory)).sort(), ['remote-ssh', 'workspace-w.sh']);
    // A pseudo-terminal of its own, as a terminal gives: ssh needs one to put the remote shell in interactive mode.
    // What is typed is what a person would type in that shell: which host this is, and which directory it started in.
    let script = terminalSession(mirror, terminal.launcher);
    if (script.status !== 0 && /Operation timed out|Connection timed out|Connection reset/.test(script.stdout + script.stderr) && retries.count < 6) {
      retries.count++; retries.where.push('terminal launcher'); script = terminalSession(mirror, terminal.launcher);
    }
    assert.equal(script.status, 0, script.stderr + script.stdout);
    const output = script.stdout.replace(/\r\n/g, '\n');
    assert.ok(output.includes('DSH_HOST=' + hostname), output.slice(-600));
    assert.ok(output.includes('DSH_DIR=' + directory), output.slice(-600));
    t.diagnostic('connections that did not open and were tried again: ' + retries.count + (retries.count ? ' (' + retries.where.join(' | ') + ')' : ''));
  } finally {
    await forwards.shutdown().catch(() => {});
    // Only what this test started is stopped: its service, by the port it was given, and its directories.
    for (const port of services) await run(profile, `pkill -f 'http.server ${port} --bind 127.0.0.1'`).catch(() => {});
    for (const directory of created) await run(profile, `rm -rf -- '${directory}'`).catch(() => {});
    await rm(local, { recursive: true, force: true });
  }
});
