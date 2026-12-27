// Defects found on the Host side while coverage was being worked on, each fixed
// where it was and checked by what the person or the operator is told. The code
// under test is the exact text that is serialized to the remote host: the
// launch helper runs here in a vm context whose `process` and `node:net` are
// stand-ins, and the ACP bootstrap runs in a real child Node.js, as it does
// remotely (`node -e <program> <payload>`), with only its home directory
// replaced. Nothing is contacted and no SSH is started.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs, { mkdtempSync, mkdirSync, realpathSync, chmodSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { join, dirname } from 'node:path';
import zlib from 'node:zlib';
import { isDeepStrictEqual } from 'node:util';
import crypto, { createHash } from 'node:crypto';
import { PassThrough, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { spawn as spawnNode } from 'node:child_process';
import { buildRemoteAcpLaunchSpec, probeRemoteAcp } from '../lib/acp-transport.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const inTemp = (t, prefix) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  t.after(() => { assert.equal(dirname(dir), realpathSync(tmpdir())); rmSync(dir, { recursive: true, force: true }); });
  return dir;
};

/* ------------------------------------------------------------------ *
 * The launch helper (lib/durable-launch.js) attaching to a closed owner
 * ------------------------------------------------------------------ */

// The helper is the module's own text up to the end of the function, with its
// imports blanked out and a call appended, so the real lines are what runs.
const HELPER_URL = new URL('../lib/durable-launch.js', import.meta.url);
const HELPER_SOURCE = readFileSync(HELPER_URL, 'utf8');
const HELPER_START = HELPER_SOURCE.indexOf('export function durableRemoteHelper() {');
const HELPER_PROGRAM = HELPER_SOURCE.slice(0, HELPER_SOURCE.indexOf('\n}\n', HELPER_START) + 2)
  .split('\n').map(line => line.startsWith('import ') ? ' '.repeat(line.length) : line).join('\n').replace(/^export /gm, '       ');
const HELPER_SCRIPT = new vm.Script(HELPER_PROGRAM + '\ndurableRemoteHelper();\n', { filename: fileURLToPath(HELPER_URL) });

const TOKEN = 'ab'.repeat(32);
const OWNER = { id: 'owner-0123456789abcdef', token: TOKEN, binding: { remotePath: '/remote/work', agent: 'claude', generation: 'g' }, epoch: 'epoch-1' };

/** The remote login shell as the helper finds it: a closed owner directory whose socket no longer answers. */
function closedOwner(t, { snapshot }) {
  const root = inTemp(t, 'dsh-closed-owner-');
  chmodSync(root, 0o700);
  const directory = join(root, 'durable-runs', OWNER.id);
  const privateFile = (file, value) => { mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); writeFileSync(file, value, { mode: 0o600 }); return file; };
  // The socket directory of an owner that has ended: private, and nothing listens there any more.
  const sockets = inTemp(t, 'dsh-acp-');
  chmodSync(sockets, 0o700);
  privateFile(join(directory, 'launch.json'), JSON.stringify({ protocol: 'dsh-acp-broker/1', id: OWNER.id, epoch: OWNER.epoch, binding: OWNER.binding, tokenHash: sha256(TOKEN), socketPath: join(sockets, 'broker.sock'), workerHash: sha256('// worker\n') }));
  privateFile(join(directory, 'ready.json'), JSON.stringify({ pid: 0x7fffffff }));
  // The journal the owner left: its session, one answer, the end of its only turn.
  const events = [{ eventVersion: 1, generation: 'g', seq: 1, type: 'session' }, { eventVersion: 1, generation: 'g', seq: 2, type: 'text', text: 'last answer' }, { eventVersion: 1, generation: 'g', seq: 3, type: 'stop', stopReason: 'end_turn' }];
  privateFile(join(directory, 'broker-events.ndjson'), events.map(event => JSON.stringify(event) + '\n').join(''));
  privateFile(join(directory, 'broker-operations.ndjson'), '');
  privateFile(join(directory, 'terminal.json'), snapshot);
  const written = [];
  const stdout = new Writable({ highWaterMark: 1, write(chunk, _encoding, done) { written.push(String(chunk)); setImmediate(done); } });
  const stdin = new PassThrough();
  const observed = { exitCode: undefined };
  const shell = { versions: { node: '22.1.0' }, getuid: () => process.getuid(), pid: process.pid, execPath: process.execPath, env: {}, stdout, stdin,
    get exitCode() { return observed.exitCode; }, set exitCode(value) { observed.exitCode = value; }, on() {} };
  // Every connection to the owner socket is refused: the owner is gone, so its journal is served instead.
  const net = { createConnection() { const socket = new PassThrough(); setImmediate(() => socket.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))); return socket; } };
  const modules = { 'node:fs': fs, 'node:path': path, 'node:os': { homedir: () => root, hostname: () => 'remote-host' },
    'node:net': net, 'node:crypto': crypto, 'node:zlib': zlib, 'node:util': { isDeepStrictEqual }, 'node:perf_hooks': { performance }, 'node:child_process': { spawn() { throw new Error('an attach never starts a worker'); } } };
  const context = vm.createContext({ require: name => { if (!(name in modules)) throw new Error('unexpected module ' + name); return modules[name]; }, process: shell, Buffer, setImmediate, setTimeout, clearTimeout, Date, console });
  HELPER_SCRIPT.runInContext(context);
  const messages = () => written.map(line => JSON.parse(line));
  return {
    root, directory, stdin, messages,
    /** What the Host sends: the bootstrap frame, then the reader's attach behind it. */
    async attach() {
      const bootstrap = { v: 1, type: 'bootstrap', identity: OWNER, create: false, runtimeDir: root, sessionOptions: {}, bootstrapSpec: { packages: {}, adapterPackage: '', server: true }, adapterBootstrapSource: '' };
      stdin.write(JSON.stringify(bootstrap) + '\n' + JSON.stringify({ v: 1, type: 'attach', id: OWNER.id, token: TOKEN, mode: 'observe', consumerId: 'reader-1', afterSeq: 0 }) + '\n');
      await tick();
    },
    async settle() {
      for (const deadline = Date.now() + 3000; observed.exitCode === undefined && Date.now() < deadline;) await tick();
      assert.notEqual(observed.exitCode, undefined, 'the helper always ends with an exit code');
      return observed.exitCode;
    },
  };
}

test('a closed owner whose terminal snapshot cannot be read as JSON is reported as a corrupt snapshot', async t => {
  // Before: the snapshot's parse error has no code of its own, so the attach ended with
  // "remote_broker_unavailable" and V8's parse message — as if the owner had never started.
  for (const [snapshot, reason] of [['not json', /not valid JSON/], ['{"v":1,"id":', /not valid JSON/], ['null', /identity or closed state is invalid/]]) {
    const owner = closedOwner(t, { snapshot });
    await owner.attach();
    assert.equal(await owner.settle(), 2, JSON.stringify(owner.messages()));
    const messages = owner.messages();
    assert.equal(messages.length, 1, JSON.stringify(messages));
    assert.equal(messages[0].type, 'fatal');
    assert.equal(messages[0].error.code, 'remote_terminal_corrupt', JSON.stringify(messages[0]) + ' — the code of every other unreadable recovery state');
    assert.match(messages[0].error.message, reason);
    assert.equal(messages[0].error.message.length <= 2000, true);
  }
});

test('a closed owner whose terminal snapshot can be read is still served to the reader', async t => {
  // The control for the test above: the same attach, with the snapshot an owner actually writes.
  const state = { status: 'closed', busy: false, pendingTurns: 0, activeTurn: null };
  const snapshot = JSON.stringify({ v: 1, id: OWNER.id, epoch: OWNER.epoch, binding: OWNER.binding, state, headSeq: 3, generation: 'g', requests: [], forkReservation: null });
  const owner = closedOwner(t, { snapshot });
  await owner.attach();
  for (const deadline = Date.now() + 3000; !owner.messages().some(message => message.type === 'attached') && Date.now() < deadline;) await tick();
  const messages = owner.messages();
  assert.deepEqual(messages.map(message => [message.type, message.event?.seq]), [['event', 1], ['event', 2], ['event', 3], ['attached', undefined]], JSON.stringify(messages));
  assert.equal(messages.at(-1).terminal, true);
  assert.equal(messages.at(-1).state.status, 'closed');
  owner.stdin.end();
  assert.equal(await owner.settle(), 0, JSON.stringify(owner.messages()));
});

/* ------------------------------------------------------------------ *
 * The ACP bootstrap (lib/acp-transport.js) and the runtime directory
 * ------------------------------------------------------------------ */

test('a remote home directory that is not an absolute path is refused by its own reason, not as a generic preflight failure', async t => {
  const directory = inTemp(t, 'dsh-broken-home-');
  // The only thing replaced in the remote login shell is its notion of the home directory.
  const hook = join(directory, 'home.cjs');
  writeFileSync(hook, "if (process.env.DSH_TEST_BROKEN_HOME !== undefined) require('node:os').homedir = () => process.env.DSH_TEST_BROKEN_HOME;\n");
  const profile = { id: 'p', host: 'example.invalid', user: 'alice', authMethod: 'kerberos' };
  // The runtime directory the Host asks for unless the person chose another: under the home directory.
  const launch = buildRemoteAcpLaunchSpec({ profile, agent: 'claude', remotePath: '/remote/work' });
  assert.equal(launch.payload.runtimeDir, '~/.local/share/dsh-remote-acp/v1');
  // The stand-in for ssh runs the very program the remote command would: `node -e <program> <payload>`.
  const payload = Buffer.from(JSON.stringify(launch.payload)).toString('base64');
  const spawn = (_command, _args, options) => spawnNode(process.execPath, ['--require', hook, '-e', launch.bootstrapSource, payload], options);
  async function probe(home) {
    process.env.DSH_TEST_BROKEN_HOME = home;
    try { return await probeRemoteAcp({ profile, agent: 'claude', remotePath: '/remote/work', spawn, timeoutMs: 20000 }).then(() => null, error => error); }
    finally { delete process.env.DSH_TEST_BROKEN_HOME; }
  }
  // Before: both were reported as "remote_preflight_failed", the code of a failure no reason is given for.
  for (const home of ['', 'relative/home']) {
    const error = await probe(home);
    assert.ok(error, 'a runtime directory that cannot be resolved to an absolute path is refused');
    assert.equal(error.code, 'bad_remote_runtime_dir', JSON.stringify({ home, code: error.code, message: error.message }));
    assert.match(error.message, /remoteRuntimeDir must be absolute or ~\/relative/);
    assert.equal(error.prepareRequired, false, 'this is not fixed by preparing the runtime');
  }
  // The control: with a home directory, the same program gets past this check and fails later, for its real reason.
  const later = await probe(directory);
  assert.ok(later);
  assert.equal(later.code, 'remote_prepare_required');
  assert.equal(later.prepareRequired, true);
});
