import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { inflateRawSync } from 'node:zlib';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createAcpRuntime } from '../lib/acp.js';
import { createDurableSession } from '../lib/durable-session.js';
import { createDurableLink } from '../lib/durable-link.js';
import { buildDurableLaunchSpec, durableRemoteHelper } from '../lib/durable-launch.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
const NODE = '/home/alice/.nvm/versions/node/v22.23.2/bin/node';
const profile = { id: 'p', host: 'example.invalid', user: 'alice', port: 22, authMethod: 'kerberos' };
const identity = { id: 'owner-0123456789abcdef', token: 'ab'.repeat(32), binding: { remotePath: '/remote/work', agent: 'claude' } };
const spec = options => buildDurableLaunchSpec({ profile, agent: 'claude', remotePath: '/remote/work', identity, ...options });
const inTemp = (t, prefix) => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  t.after(() => { assert.equal(dirname(directory), realpathSync(tmpdir())); rmSync(directory, { recursive: true, force: true }); });
  return directory;
};

/* ------------------------------------------------------------------ *
 * The launch spec: which command an attach is given
 * ------------------------------------------------------------------ */

test('an attach runs the remembered node directly and keeps the shell command as the way back', () => {
  const shell = spec(), direct = spec({ nodePath: NODE });
  assert.match(shell.remoteCommand, /^exec \/bin\/bash -ic '/);
  assert.equal(shell.fallbackArgs, undefined, 'with nothing remembered there is nothing to go back to');
  assert.equal(direct.remoteCommand.split(' -e ', 1)[0], `exec '${NODE}'`, 'no shell is started on the way to a remembered node');
  const data = /Buffer\.from\("([A-Za-z0-9+/=]+)","base64"\),\{maxOutputLength:(\d+)\}/.exec(direct.remoteCommand);
  assert.ok(data, 'the helper uses a bounded inline encoding');
  const source = inflateRawSync(Buffer.from(data[1], 'base64'), { maxOutputLength: Number(data[2]) });
  assert.equal(String(source), '(' + durableRemoteHelper.toString() + ')()');
  assert.equal(Number(data[2]), source.length);
  assert.ok(Buffer.byteLength(direct.remoteCommand) < 25_000, 'the inline command stays below the transport budget');
  assert.ok(!direct.remoteCommand.includes(identity.token), 'credentials still arrive only on stdin');
  assert.equal(direct.args.at(-1), direct.remoteCommand);
  assert.equal(direct.fallbackArgs.at(-1), shell.remoteCommand, 'the way back is the command every attach used to run');
  assert.deepEqual(direct.fallbackArgs.slice(0, -1), shell.args.slice(0, -1), 'over the same ssh options');
  assert.deepEqual(direct.bootstrap, shell.bootstrap, 'the helper is told nothing about how it was started');
  assert.equal(direct.command, shell.command);
});

test('only a launch that starts no owner skips the shell', () => {
  const shell = spec().remoteCommand;
  for (const options of [{ create: true }, { recreate: true }, { recover: { seq: 3, turnId: 't', requestId: 'r', code: -32603, closeOpId: 'c' } }]) {
    const launch = spec({ ...options, nodePath: NODE });
    assert.equal(launch.remoteCommand, shell, JSON.stringify(options), 'an owner starts under the environment of the user\'s shell');
    assert.equal(launch.fallbackArgs, undefined);
  }
  const attach = spec({ create: false, nodePath: NODE });
  assert.notEqual(attach.remoteCommand, shell);
  assert.equal(attach.bootstrap.create, false);
});

test('an attach-only launch never loads or sends the replacement worker', () => {
  const options = { profile, agent: 'claude', remotePath: '/remote/work', identity, create: false, nodePath: NODE };
  Object.defineProperty(options, 'workerSource', { get: () => assert.fail('worker file is not needed for an attach') });
  const attach = buildDurableLaunchSpec(options);
  assert.equal(Object.hasOwn(attach.bootstrap, 'workerSource'), false);
  assert.equal(Object.hasOwn(attach.bootstrap, 'workerHash'), false);
  const launch = spec({ create: true, workerSource: 'fixture-worker' });
  assert.equal(launch.bootstrap.workerSource, 'fixture-worker');
  assert.match(launch.bootstrap.workerHash, /^[0-9a-f]{64}$/);
});

test('only a plain absolute path is run in place of the shell\'s own lookup', () => {
  const shell = spec().remoteCommand;
  for (const nodePath of [undefined, null, 22, '', 'node', 'usr/bin/node', './node', '/usr/bin/node\n', '/usr/bin/node\r', '/usr/\0bin/node']) {
    assert.equal(spec({ nodePath }).remoteCommand, shell, JSON.stringify(nodePath));
    assert.equal(spec({ nodePath }).fallbackArgs, undefined);
  }
  assert.notEqual(spec({ nodePath: "/opt/it's here/node" }).remoteCommand, shell, 'a space or a quote in a path is quoted, not refused');
  assert.ok(spec({ nodePath: "/opt/it's here/node" }).remoteCommand.startsWith(`exec '/opt/it'\\''s here/node' -e '`));
});

test('the shell names the node it resolved before it is replaced by it', () => {
  const { remoteCommand } = spec();
  // As the remote shell reads it: one argument to printf, named between two quoted parts.
  assert.match(remoteCommand, /printf '\\''\[dsh-acp-launcher\] %s\\n'\\'' "\$\(command -v node\)" >&2; exec node -e /);
  // After the answer a host without node has always given, never instead of it.
  const named="exit 127; }; printf '\\''[dsh-acp-launcher] %s\\n'\\'' \"$(command -v node)\" >&2; exec node -e ";
  assert.ok(remoteCommand.indexOf(named) > remoteCommand.indexOf('remote_node_missing') && remoteCommand.indexOf(named) < remoteCommand.indexOf('inflateRawSync'), remoteCommand.slice(0, 420));
for (const command of [remoteCommand, spec({ nodePath: NODE }).remoteCommand]) assert.equal(spawnSync('/bin/bash', ['-n', '-c', command]).status, 0, 'parses as a shell command');
});

/* ------------------------------------------------------------------ *
 * The two commands, run as the remote login shell would run them
 * ------------------------------------------------------------------ */

test('run for real: the shell names its node on stderr, and the direct command runs the helper with no shell at all', { timeout: 20000 }, t => {
  // A private directory as the only place `node` comes from, and an empty home, so
  // no start-up file of this machine is read.
  const home = inTemp(t, 'dsh-launch-home-'), bin = join(home, 'bin');
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, 'node'));
  chmodSync(home, 0o700);
  const shell = spec(), direct = spec({ nodePath: join(bin, 'node') });
  const run = (command, path) => {
    const result = spawnSync('/bin/sh', ['-c', command], { env: { PATH: path, HOME: home }, input: '{"v":1,"type":"bootstrap"}\n', encoding: 'utf8', timeout: 15000 });
    return { code: result.status, out: result.stdout, err: result.stderr };
  };
  const viaShell = run(shell.remoteCommand, bin);
  assert.equal(viaShell.code, 2, viaShell.err);
  assert.match(viaShell.out, /^\{"v":1,"type":"fatal","error":\{"code":"remote_bad_bootstrap"/, 'the helper ran and refused the incomplete bootstrap');
  assert.ok(viaShell.err.split('\n').includes(`[dsh-acp-launcher] ${join(bin, 'node')}`), viaShell.err);
  const withoutShell = run(direct.remoteCommand, '');
  assert.equal(withoutShell.code, 2, withoutShell.err);
  assert.equal(withoutShell.out, viaShell.out, 'the same helper gives the same answer');
  assert.equal(withoutShell.err, '', 'no shell ran, so nothing was named and nothing else was said');
  const missing = run(spec({ nodePath: join(bin, 'gone') }).remoteCommand, bin);
  // bash answers 126 for a path it cannot run and 127 for one it cannot find; both mean the same here.
  assert.ok([126, 127].includes(missing.code), 'a path that is no longer there is the shell\'s own refusal: ' + missing.code);
  assert.match(missing.err, /gone/);
  assert.equal(missing.out, '');
  // Something else standing where the node was, answering as a node too old for this plugin would.
  writeFileSync(join(home, 'old-node'), '#!/bin/sh\nprintf \'%s\\n\' \'{"v":1,"type":"fatal","error":{"code":"remote_node_unsupported","message":"Remote persistent sessions require Node.js >=22"}}\'\nexit 2\n', { mode: 0o700 });
  const tooOld = run(spec({ nodePath: join(home, 'old-node') }).remoteCommand, '');
  assert.equal(tooOld.out, '{"v":1,"type":"fatal","error":{"code":"remote_node_unsupported","message":"Remote persistent sessions require Node.js >=22"}}\n');
  assert.equal(tooOld.code, 2);
});

/* ------------------------------------------------------------------ *
 * The link: what happens when the remembered node does not serve
 * ------------------------------------------------------------------ */

function link(t, { onSpawn, onFrame, ...options } = {}) {
  const spawned = [];
  const spawn = (command, args) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => { if (child.killed) return; child.killed = true; child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy(); queueMicrotask(() => child.emit('close', null, 'SIGTERM')); };
    const entry = { command, args, child, frames: [] };
    spawned.push(entry);
    let input = '';
    child.stdin.on('data', chunk => {
      input += chunk;
      for (const line of input.split('\n').filter(Boolean)) entry.frames.push(JSON.parse(line));
    });
    onSpawn?.(entry, spawned.length - 1);
    return child;
  };
  const value = createDurableLink({ identity: { ...identity, epoch: 'owner-epoch' }, launchSpec: { command: 'ssh', args: ['direct'], fallbackArgs: ['shell'], bootstrap: { v: 1, type: 'bootstrap' } },
    spawn, retryDelays: [5], startTimeoutMs: 1500, ...options });
  t.after(() => value.close());
  return { link: value, spawned };
}
// The owner's answer to an attach, as the stand-in ssh for one process would deliver it.
const attached = entry => () => setImmediate(() => { if (!entry.child.killed) entry.child.stdout.write(JSON.stringify({ v: 1, type: 'attached', id: identity.id, epoch: 'owner-epoch', binding: identity.binding, headSeq: 0, fence: 1, state: { status: 'ready' } }) + '\n'); });

test('a remembered node the remote shell could not run sends the same link through the interactive shell at once', { timeout: 3000 }, async t => {
  for (const code of [126, 127]) {
    const f = link(t, { onSpawn(entry, index) { if (index === 0) setImmediate(() => entry.child.emit('close', code, null)); else attached(entry)(); }, retryDelays: [60000] });
    await f.link.start();
    assert.deepEqual(f.spawned.map(entry => entry.args), [['direct'], ['shell']], 'exit ' + code);
    // The first process closed by itself (that is what 126/127 looked like); a process that already
    // closed and owns no group is let go without a signal.
    assert.equal(f.spawned[0].child.killed, undefined);
  }
});

test('another outcome of the first launch is an ordinary retry of the same command', { timeout: 3000 }, async t => {
  // A connection that failed for its own reasons (255 is ssh's own).
  const failed = link(t, { onSpawn(entry, index) { if (index === 0) setImmediate(() => entry.child.emit('close', 255, null)); else attached(entry)(); } });
  await failed.link.start();
  assert.deepEqual(failed.spawned.map(entry => entry.args), [['direct'], ['direct']]);
  // The helper did run and said something before it was lost: the node was there.
  const lost = link(t, { onSpawn(entry, index) { if (index === 0) setImmediate(() => { entry.child.stdout.write('{"v":1,"type":"state"}\n'); entry.child.emit('close', 127, null); }); else attached(entry)(); } });
  await lost.link.start();
  assert.deepEqual(lost.spawned.map(entry => entry.args), [['direct'], ['direct']]);
});

test('a node too old for this plugin is left for the shell; any other refusal is final', { timeout: 3000 }, async t => {
  const refused = (code) => link(t, { onSpawn(entry, index) { if (index === 0) queueMicrotask(() => entry.child.stdout.write(JSON.stringify({ v: 1, type: 'fatal', error: { code, message: 'refused' } }) + '\n')); else attached(entry)(); } });
  await assert.rejects(refused('remote_node_missing').link.start(), { code: 'remote_node_missing' });
  await assert.rejects(refused('remote_broker_lost').link.start(), { code: 'remote_broker_lost' });
  const old = refused('remote_node_unsupported');
  await old.link.start();
  assert.deepEqual(old.spawned.map(entry => entry.args), [['direct'], ['shell']]);
});

test('once attached, a link never changes the command it reconnects with', { timeout: 3000 }, async t => {
  const f = link(t, { onSpawn(entry, index) { attached(entry)(); if (index === 0) setImmediate(() => setImmediate(() => entry.child.emit('close', 127, null))); } });
  await f.link.start();
  for (const deadline = Date.now() + 1000; f.spawned.length < 2 && Date.now() < deadline;) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(f.spawned.map(entry => entry.args), [['direct'], ['direct']]);
});

test('without a shell command to go back to, 127 is an ordinary disconnect', { timeout: 3000 }, async t => {
  const f = link(t, { launchSpec: { command: 'ssh', args: ['only'], bootstrap: { v: 1, type: 'bootstrap' } },
    onSpawn(entry, index) { if (index === 0) setImmediate(() => entry.child.emit('close', 127, null)); else attached(entry)(); } });
  await f.link.start();
  assert.deepEqual(f.spawned.map(entry => entry.args), [['only'], ['only']]);
});

test('the node the shell names is reported once, from its own line, whatever surrounds it', { timeout: 3000 }, async t => {
  const named = [];
  const f = link(t, { launchSpec: { command: 'ssh', args: ['shell'], bootstrap: { v: 1, type: 'bootstrap' } }, onLauncher: path => { named.push(path); throw new Error('a note is not worth a link'); },
    onSpawn(entry) { attached(entry)(); entry.child.stderr.write('conda: environment base is not activated\n[dsh-acp-lau'); setImmediate(() => entry.child.stderr.write(`ncher] ${NODE}\nbash: no job control in this shell\n[dsh-acp-launcher] /ignored/second\n`)); } });
  await f.link.start();
  for (let waits = 0; named.length < 1 && waits < 20; waits++) await tick();
  assert.deepEqual(named, [NODE], 'reported when its line is whole, and only the first one');
  const unnamed = [];
  const g = link(t, { launchSpec: { command: 'ssh', args: ['shell'], bootstrap: { v: 1, type: 'bootstrap' } }, onLauncher: path => unnamed.push(path),
    onSpawn(entry) { attached(entry)(); entry.child.stderr.write('[dsh-acp-launcher] node\n[dsh-acp-launcher] \n[dsh-acp-launcher] ~/bin/node\nbash: done\n'); } });
  await g.link.start(); await tick(); await tick();
  assert.deepEqual(unnamed, [], 'a name that is not an absolute path names nothing');
});

/* ------------------------------------------------------------------ *
 * The owner's record: what the Host keeps, and what the next attach does with it
 * ------------------------------------------------------------------ */

// ssh as a byte relay to a stand-in owner: it answers the attach with the identity
// it was given, and the shell launch names a node as the real one does.
function host(t, { shellNode = NODE, onSpawn, createSession = createDurableSession } = {}) {
  const named = typeof shellNode === 'function' ? shellNode : () => shellNode;
  const directory = inTemp(t, 'dsh-attach-node-');
  chmodSync(directory, 0o700);
  const spawned = [], runtimes = [];
  const spawn = (command, args) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => { if (child.killed) return; child.killed = true; child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy(); queueMicrotask(() => child.emit('close', 0)); };
    const entry = { command, args, child, frames: [] };
    spawned.push(entry);
    let input = '';
    child.stdin.on('data', chunk => {
      input += chunk;
      let end;
      while ((end = input.indexOf('\n')) >= 0) {
        const frame = JSON.parse(input.slice(0, end)); input = input.slice(end + 1);
        entry.frames.push(frame);
        if (frame.type !== 'attach') continue;
        const direct = !args.at(-1).startsWith('exec /bin/bash -ic ');
        if (direct) onSpawn?.(entry);
        else child.stderr.write(`bash: no job control in this shell\n[dsh-acp-launcher] ${named(entry)}\n`);
        setImmediate(() => { if (!child.killed) child.stdout.write(JSON.stringify({ v: 1, type: 'attached', id: frame.id, epoch: 'owner-epoch', binding: identityOf(entry).binding, headSeq: 0, fence: 1, state: { status: 'ready', busy: false, pendingTurns: 0 } }) + '\n'); });
      }
    });
    return child;
  };
  const identityOf = entry => entry.frames[0].identity;
  const options = { storePath: join(directory, 'sessions.json'), getProfile: () => profile, createSession, spawn };
  const runtime = () => { const value = createAcpRuntime(options); runtimes.push(value); return value; };
  t.after(async () => { for (const value of runtimes) await value.shutdown(); });
  return { runtime, spawned, args: { id: 'host-session', profile, workspaceId: 'workspace', dshSessionId: 'native-session', cwd: directory, remotePath: '/remote/work', agent: 'claude', permission: 'plan' } };
}
const lastCommand = entry => entry.args.at(-1);

test('the owner\'s record keeps the node its shell named, and the next attach runs that node with no shell', { timeout: 10000 }, async t => {
  const f = host(t), first = f.runtime(), created = await first.create(f.args);
  assert.match(lastCommand(f.spawned[0]), /^exec \/bin\/bash -ic /, 'an owner starts through the interactive shell');
  assert.equal(first.store.get(created.id).remoteExecution.nodePath, NODE, 'kept with the owner\'s record');
  assert.equal('nodePath' in created.state().remoteExecution, false, 'and not in what the browser is shown');
  assert.equal('nodePath' in first.list()[0].remoteExecution, false);
  await first.shutdown();
  const second = f.runtime(), resumed = await second.resume(created.id);
  assert.ok(lastCommand(f.spawned.at(-1)).startsWith(`exec '${NODE}' -e '`), lastCommand(f.spawned.at(-1)).slice(0, 70));
  assert.equal(resumed.transportState, 'connected');
  assert.equal(second.store.get(created.id).remoteExecution.epoch, 'owner-epoch', 'the attach still adopted the owner\'s epoch');
});

test('when the remembered node is gone the attach goes through the shell and keeps the node it names then', { timeout: 10000 }, async t => {
  const f = host(t, { shellNode: entry => entry.frames[0].create ? '/home/alice/.nvm/versions/node/v20.11.0/bin/node' : '/usr/local/bin/node',
    // On this host the nvm version has been removed since the owner was started.
    onSpawn(entry) { entry.child.emit('close', 126, null); } });
  const first = f.runtime(), created = await first.create(f.args);
  assert.equal(first.store.get(created.id).remoteExecution.nodePath, '/home/alice/.nvm/versions/node/v20.11.0/bin/node');
  await first.shutdown();
  const before = f.spawned.length;
  const second = f.runtime(), resumed = await second.resume(created.id);
  const commands = f.spawned.slice(before).map(lastCommand);
  assert.equal(commands.length, 2);
  assert.ok(commands[0].startsWith(`exec '/home/alice/.nvm/versions/node/v20.11.0/bin/node' -e '`), 'the remembered node is tried first');
  assert.match(commands[1], /^exec \/bin\/bash -ic /, 'then the shell, as before this was remembered');
  assert.equal(resumed.transportState, 'connected');
  const kept = second.store.get(created.id).remoteExecution;
  assert.equal(kept.nodePath, '/usr/local/bin/node', 'the record names the node the shell resolved this time');
  assert.equal(kept.epoch, 'owner-epoch');
});

test('a name that is not an absolute path is not kept, and an attach that follows starts the shell', { timeout: 10000 }, async t => {
  const f = host(t, { shellNode: 'node' });
  const first = f.runtime(), created = await first.create(f.args);
  assert.equal('nodePath' in first.store.get(created.id).remoteExecution, false);
  await first.shutdown();
  const second = f.runtime();
  await second.resume(created.id);
  assert.match(lastCommand(f.spawned.at(-1)), /^exec \/bin\/bash -ic /);
});

test('a note that arrives after the Host let go of the owner writes nothing', async t => {
  const directory = inTemp(t, 'dsh-attach-node-'), written = [];
  let launch;
  const session = createDurableSession({ id: 'late', profile, cwd: directory, remotePath: '/remote/work', agent: 'claude', generation: 'g',
    persistMetadata: () => written.push(session.remoteExecution),
    buildDurableLaunchSpec: async () => ({}),
    createDurableLink: options => { launch = options; return { start: async () => ({ type: 'attached', state: { status: 'ready' } }), async close() {} }; } });
  await session.start();
  const before = written.length;
  launch.onLauncher(NODE);
  assert.equal(session.remoteExecution.nodePath, NODE, 'reported while attached, it is kept');
  await session.dispose();
  launch.onLauncher('/usr/local/bin/node');
  assert.equal(session.remoteExecution.nodePath, NODE, 'after the detach nothing more is kept');
  assert.equal(written.length, before + 1, 'and nothing more was written');
});

test('a note that cannot be written is not kept in memory either, and the attach is not disturbed', { timeout: 10000 }, async t => {
  let refused = 0;
  const f = host(t, { createSession: value => createDurableSession({ ...value,
    persistMetadata(session) { if (session.remoteExecution?.nodePath) { refused++; throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); } value.persistMetadata(session); } }) });
  const runtime = f.runtime(), session = await runtime.create(f.args);
  assert.equal(refused, 1, 'the note was written once and refused');
  assert.equal(session.remoteExecution.nodePath, undefined);
  assert.equal('nodePath' in runtime.store.get(session.id).remoteExecution, false);
  assert.equal(session.transportState, 'connected');
  assert.match(lastCommand(f.spawned.at(-1)), /^exec \/bin\/bash -ic /, 'nothing being remembered, the next launch is the shell\'s');
});

test('the first attach of a Session waits as long as its Agent declares for a start, and no other Agent\'s does', async t => {
  const directory = inTemp(t, 'dsh-attach-node-');
  const firstWaitOf = async agent => {
    let options;
    const session = createDurableSession({ id: 'wait-' + agent, profile, cwd: directory, remotePath: '/remote/work', agent, generation: 'g',
      buildDurableLaunchSpec: async () => ({}),
      createDurableLink: opts => { options = opts; return { start: async () => ({ type: 'attached', state: { status: 'ready' } }), async close() {} }; } });
    await session.start();
    await session.dispose();
    return options.firstAttachTimeoutMs;
  };
  assert.equal(await firstWaitOf('hermes'), 600000);
  for (const agent of ['claude', 'codex', 'pi', 'traecli']) assert.equal(await firstWaitOf(agent), undefined, agent);
});

test('a fork that the owner\'s Agent refused is that refusal, with its code and reason; anything else is as it was', async t => {
  const directory = inTemp(t, 'dsh-attach-node-');
  // An owner whose Agent answered the fork with an error: its journal holds the event, and its state says it failed to start.
  const attach = async (state, events) => {
    let options;
    const session = createDurableSession({ id: 'side-1', profile, cwd: directory, remotePath: '/remote/work', agent: 'hermes', generation: 'g', forkSessionId: 'local-source',
      persistMetadata() {}, onEvent() {},
      createDurableLink: opts => { options = opts; return { start: async () => { for (const event of events) opts.onEvent(event); opts.onState({ type: 'attached', state }); return { type: 'attached', state }; }, async close() {} }; } });
    return { session, options: () => options };
  };
  const failed = { status: 'error', lastError: 'Internal error · session_busy', lastErrorCode: -32603, lastErrorReason: 'session_busy', generation: 'g' };
  // Measured on three hosts: Hermes refuses to fork a conversation that is in a turn.
  const refused = await attach(failed, []);
  await assert.rejects(refused.session.start(), error => error.code === -32603 && error.message === 'Internal error · session_busy' && error.reason === 'session_busy');
  // An owner that failed with words but no code or reason of its own: its words, and not "no distinct session".
  await assert.rejects((await attach({ status: 'error', lastError: 'Adapter exited', generation: 'g' }, [])).session.start(), error => error.code === 'session_error' && error.message === 'Adapter exited' && !('reason' in error));
  // An owner that started well but answered no session of its own: that is what is reported, as before.
  await assert.rejects((await attach({ status: 'ready', sessionId: 'local-source', generation: 'g' }, [])).session.start(), { code: 'fork_invalid_response' });
});
