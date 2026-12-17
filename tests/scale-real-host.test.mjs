import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
stopUnlessElectron('scale-real-host.test.mjs');

import test from 'node:test';
import { realHostTest, REAL_HOST_LOCK_WAIT_MS } from './helpers/real-host-lock.mjs';

// The test itself works on the real host and holds it while it runs (tests/helpers/real-host-lock.mjs); the wrapper
// that runs it on the installed runtime does not hold the host while it waits for that lock.
const hostTest = realHostTest(test);
import assert from 'node:assert/strict';
import { registerHooks, createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, rmSync, realpathSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createNativeSession } from './helpers/native-session.mjs';
import { REMOTE_ACP_RUNTIME_DIR } from '../lib/acp-transport.js';

// Three remote conversations on one host — claude, codex and pi — with nothing faked: the real Host, runtime, SSH,
// remote bootstrap, durable owners and Agents. Opt in by naming the host; the Agents are named here, not by
// DSH_REAL_AGENT:
//   DSH_REAL_HOST='{"host":"10.0.0.1","user":"me","authMethod":"kerberos"}' node --test tests/scale-real-host.test.mjs
// Each conversation has had one turn before anything is measured: an Agent keeps a session it was asked something
// in, and an owner is asked to sleep only once it has had a turn (lib/owner-governor.js, minPromptedTurns).
// It measures what a person waits for when several conversations share a host: attaching to three awake owners at
// once, waking three sleeping ones at once (wakes take turns: one wake permit per host, lib/owner-governor.js) and
// reading a 1 MiB file while they wake; then once more with two wake permits per host, to see what that would cost.
// It ends the three owners, checks that nothing of theirs is left on the host, and removes what it created there.
// It touches nothing else on the host: the owner processes are told apart by their execution directories, so the
// conversations other people hold on that host are neither listed nor touched. The measured numbers are printed
// and written next to the other evidence.
const target = process.env.DSH_REAL_HOST ? JSON.parse(process.env.DSH_REAL_HOST) : null;
const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
if (installed) registerHooks({ resolve(specifier, context, next) {
  return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
} });
const modules = installed && target ? await Promise.all([
  import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-session-store'), import('@deepseek-ai/dsh-fs-local'), import('@deepseek-ai/dsh-session-projection'),
  import('../lib/config.js'), import('../lib/index.js'),
]) : [];
const [cordis, sessionModule, fsModule, projectionModule, configModule, hostModule] = modules;
const installedRequire = installed ? createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json')) : null;

// The whole file is to stay within this, the wait for the host apart; the test on the host gets a little less, so
// that it reports what it measured instead of being killed.
const FILE_LIMIT_MS = 6 * 60_000, TEST_LIMIT_MS = FILE_LIMIT_MS - 30_000;
// One Agent per conversation, each with a permission it can honour (lib/acp-agents.js); a turn may take this long.
const CONVERSATIONS = Object.freeze([
  Object.freeze({ agent: 'claude', permission: 'plan' }),
  Object.freeze({ agent: 'codex', permission: 'plan' }),
  Object.freeze({ agent: 'pi', permission: 'default' }),
]);
const TURN_LIMIT_MS = 120_000;
// One wake round per permit setting: on this host a wake is a cold start's equal, three in a row are the better part
// of a minute, and the whole file is to stay within six minutes.
const ATTACH_ROUNDS = 2, WAKE_ROUNDS = 1, WAKE_ROUNDS_AT_TWO = 1, QUIET_READS = 1;
// Regression bounds, loose enough for a host other people use: a wait several times what was measured is a regression.
const ATTACH_LIMIT_MS = 15_000, WAKE_TOTAL_LIMIT_MS = 60_000, READ_LIMIT_MS = 30_000, EXIT_LIMIT_MS = 30_000;
const NAME = 'on a real host: three conversations share one host — attach, wake and read at once';

if (!installed && target) {
  // The contracts need the installed runtime; this process starts it.
  test(NAME, () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, ['--test', fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: FILE_LIMIT_MS + REAL_HOST_LOCK_WAIT_MS, killSignal: 'SIGKILL' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    process.stdout.write(result.stdout);
  });
} else if (installed && target) {
  // The test's own round trips to the host (loads, process scans, the file, the clean-up) share one multiplexed
  // connection: a fresh connection to this host takes 2.4–8 s to set up, and that is not what is measured. What is
  // measured goes through the Host's own SSH, which the test does not touch.
  const controlPath = join(tmpdir(), 'scale-real-host-mux-' + process.pid);
  const sshArgs = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ControlMaster=auto', '-o', 'ControlPersist=300', '-o', 'ControlPath=' + controlPath, `${target.user}@${target.host}`];
  // A script run on the host, given through its stdin: no shell here or there reads it as a word.
  const onHost = (script, { timeoutMs = 60000 } = {}) => {
    const result = spawnSync('ssh', [...sshArgs, 'sh -s'], { encoding: 'utf8', timeout: timeoutMs, input: script });
    if (result.status !== 0) throw new Error('ssh to the host failed: ' + (result.stderr || result.stdout));
    return result.stdout;
  };
  const closeConnection = () => { spawnSync('ssh', [...sshArgs, '-O', 'exit'], { encoding: 'utf8', timeout: 15000 }); rmSync(controlPath, { force: true }); };
  const shellWord = value => "'" + value.replace(/'/g, "'\\''") + "'";
  const ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/, FILE_NAME_PATTERN = /^[A-Za-z0-9._-]{1,120}$/;
  // The processes of these executions on the host: a process holding a file in an execution's directory under
  // `durable-runs` (the owner keeps its worker.log open for its whole life) or naming that directory on its command
  // line, and every process descended from it (the Agent adapter and the Agent's own processes). Each line is
  // `pid`, the execution id and the command line, apart by tabs. The command lines are read from /proc directly, and
  // the open files are one pass of `find` by the link's target: a `readlink` per open file of every process — this
  // host has hundreds of processes with thousands of files — took six seconds a scan, and a scan is made at every
  // check that the owners have ended. (No command line is searched with `grep`, whose own command line would name
  // the directory it was looking for.)
  const processesScript = (ids) => {
    ids.forEach(id => assert.match(id, ID_PATTERN));
    return [
      'ids=' + shellWord(ids.join(' ')),
      'roots=""',
      'for id in $ids; do',
      '  for p in $(find /proc/[0-9]*/fd -lname "*/durable-runs/$id*" 2>/dev/null); do',
      '    p=${p#/proc/}; pid=${p%%/*}',
      '    case " $roots " in *" $pid:"*) continue;; esac',
      '    roots="$roots $pid:$id"',
      '  done',
      'done',
      'for d in /proc/[0-9]*; do',
      '  pid=${d#/proc/}; case " $roots " in *" $pid:"*) continue;; esac',
      '  c=""; IFS= read -r c 2>/dev/null < "$d/cmdline"',
      '  for id in $ids; do case "$c" in *"/durable-runs/$id"*) roots="$roots $pid:$id"; break;; esac; done',
      'done',
      'all=""; for e in $roots; do all="$all ${e%%:*}"; done',
      'front="$roots"',
      'while [ -n "$front" ]; do',
      '  next=""',
      '  for e in $front; do',
      '    printf "%s\t%s\t" "${e%%:*}" "${e##*:}"; c=""; IFS= read -r c 2>/dev/null < "/proc/${e%%:*}/cmdline"; printf "%s\n" "$c"',
      '  done',
      '  for d in /proc/[0-9]*; do',
      '    cid=${d#/proc/}; case " $all " in *" $cid "*) continue;; esac',
      '    state=""; st=""; IFS= read -r st 2>/dev/null < "$d/stat"; rest=${st##*) }; state=${rest%% *}; rest=${rest#* }; ppid=${rest%% *}',
      '    [ "$state" = Z ] && continue',
      '    for e in $front; do if [ "${e%%:*}" = "$ppid" ]; then next="$next $cid:${e##*:}"; all="$all $cid"; break; fi; done',
      '  done',
      '  front="$next"',
      'done',
      'echo scan-done',
    ].join('\n') + '\n';
  };
  // What this test created on the host: everything named after the three executions under `durable-runs` — the
  // directory itself and every copy a wake, a recreate or a recovery sets aside beside it (`.slept-*`, `.recreated-*`,
  // `.recovery-*`, `.interrupted-*`, the locks; lib/durable-launch.js) — and the file it read. Says what it left, if
  // anything. An execution id is a UUID, so nothing of anyone else's begins with it.
  const cleanupScript = (ids, fileName) => {
    ids.forEach(id => assert.match(id, ID_PATTERN)); assert.match(fileName, FILE_NAME_PATTERN);
    return [
      'runs=' + shellWord(REMOTE_ACP_RUNTIME_DIR.replace(/^~\//, '$HOME/') + '/durable-runs'),
      ...ids.map(id => 'rm -rf -- "$runs/' + id + '"*'),
      'rm -f -- "$HOME/' + fileName + '"',
      ...ids.map(id => 'for left in "$runs/' + id + '"*; do [ -e "$left" ] && echo "left $left"; done'),
      '[ -e "$HOME/' + fileName + '" ] && echo "left-file ' + fileName + '"',
      'echo cleanup-done',
    ].join('\n') + '\n';
  };
  // Ends what is left of these executions, by the pids the scan attributed to them, when asking the Host to end
  // the conversations did not (an owner still awake after a failed round). Nothing else is named.
  const killScript = (pids, signal) => { pids.forEach(pid => assert.ok(Number.isSafeInteger(pid) && pid > 1, 'a pid of this test\'s executions')); return 'kill -' + signal + ' ' + pids.join(' ') + ' 2>/dev/null; echo kill-sent\n'; };
  const percentile = (list, fraction) => { const sorted = [...list].sort((a, b) => a - b), position = (sorted.length - 1) * fraction; return sorted[Math.floor(position)] + (sorted[Math.ceil(position)] - sorted[Math.floor(position)]) * (position - Math.floor(position)); };
  const describe = (list) => list.length ? list.join(', ') + ' ms (p50 ' + Math.round(percentile(list, 0.5)) + ', p95 ' + Math.round(percentile(list, 0.95)) + ', max ' + Math.max(...list) + ')' : 'no sample';

  hostTest(NAME, { timeout: TEST_LIMIT_MS }, async t => {
    const beganAt = Date.now();
    const directory = mkdtempSync(join(tmpdir(), 'scale-real-host-'));
    const fileName = 'dsh-scale-1mib-' + process.pid + '-' + beganAt + '.txt';
    const samples = {}, steps = {}, loads = {}, logs = [];
    const record = (name, ms) => { (samples[name] ||= []).push(Math.round(ms)); return ms; };
    // When each phase began and ended, in ms since the test began: what says where the time of the whole file went.
    const mark = name => { (steps.timeline ||= {})[name] = Date.now() - beganAt; };
    // What the stream route answers on: the frames it wrote, and when (the same stand-in for the response the
    // latency-budgets test uses). Nothing of the route is replaced.
    const openResponse = () => {
      const res = new EventEmitter(); const frames = [];
      Object.assign(res, { headersSent: false, writableEnded: false, writableFinished: false, destroyed: false, closed: false, statusCode: 200,
        writeHead() { this.headersSent = true; return this; }, flushHeaders() {}, write(line) { frames.push({ at: Date.now(), line: String(line) }); return true; },
        end(value) { if (value != null) this.write(value); this.writableEnded = this.writableFinished = true; this.emit('close'); return this; },
        destroy() { this.destroyed = true; this.emit('close'); return this; } });
      return { res, frames };
    };
    // How long `work` took, counted from `from` — the moment its round began, so that a wait in a queue is part of
    // what is measured; recorded under `name` and answered as `{ value, ms }`.
    const measure = async (name, work, from = Date.now()) => { const value = await work(); const ms = Date.now() - from; record(name, ms); return { value, ms }; };
    const waitFor = async (read, what, limitMs, everyMs = 500) => { const deadline = Date.now() + limitMs; while (!read() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, everyMs)); assert.ok(read(), what + ' in time'); };
    // Each round trip to the host is timed too: it is a fresh SSH connection (no multiplexed socket), and there is one per
    // load, scan and check.
    const timedHost = (name, script, options) => { const from = Date.now(); const out = onHost(script, options); record(name, Date.now() - from); return out; };
    const load = async name => { const [one, five, fifteen] = timedHost('ssh.load', 'cat /proc/loadavg\n').trim().split(/\s+/); loads[name] = { one: +one, five: +five, fifteen: +fifteen }; };
    const executionIds = []; const conversations = [];
    // The processes of these executions on the host now; none are looked for before the first owner exists.
    const scan = () => executionIds.length ? timedHost('scan', processesScript(executionIds), { timeoutMs: 90000 }).split('\n').filter(line => line && line !== 'scan-done').map(line => { const [pid, id, ...cmd] = line.split('\t'); return { pid: Number(pid), id, cmd: cmd.join('\t').slice(0, 160) }; }) : [];
    let host = null, cleaned = false;
    // Everything this test created, in the order that leaves nothing behind: the owners are asked to end, the Host is
    // let go, then the host's directories and file go, then the local directory. Safe to run twice.
    const cleanup = async () => {
      if (cleaned) return; cleaned = true;
      const cleanupBegan = Date.now();
      for (const c of conversations) {
        const stored = host ? host.runtime.store.get(c.id) : null;
        const from = Date.now();
        // A sleeping owner's process is gone by the time its record says so (lib/durable-session.js hibernate): there is
        // nothing to ask, and asking the Host to close it is a path this test found failing (see the note it writes).
        const sleeping = stored?.remoteExecution?.sleeping === true && !host.runtime.get(c.id);
        if (host && sleeping) { (steps.closeFailures ||= []).push(c.agent + ' was asleep: its owner process is gone, nothing was asked of the Host'); continue; }
        try { if (host && (host.runtime.get(c.id) || stored && stored.status !== 'closed' && stored.remoteExecution?.taskStatus !== 'closed')) { await host.api.acpClose({ confirm: true, id: c.id, dshSessionId: c.dshSessionId }); record('cleanup.close.' + c.agent, Date.now() - from); } }
        catch (failure) { (steps.closeFailures ||= []).push(c.agent + ' after ' + (Date.now() - from) + ' ms: ' + (failure?.code || '') + ' ' + (failure?.message || failure)); }
      }
      if (host) await host.dispose().catch(() => {});
      // What the Host did not end: asked to end, then made to, and what remained is written down.
      if (executionIds.length) {
        try {
          let left = scan();
          if (left.length) {
            onHost(killScript(left.map(p => p.pid), 'TERM'));
            await waitFor(() => (left = scan().length) === 0, 'the remaining processes ending', 10_000, 1000).catch(() => {});
            if (left.length) { onHost(killScript(scan().map(p => p.pid), 'KILL')); await new Promise(resolve => setTimeout(resolve, 2000)); }
            steps.leftAfterKill = scan();
          }
        } catch (failure) { steps.leftAfterKill = ['failed: ' + (failure?.message || failure)]; }
      }
      if (executionIds.length) {
        try { steps.cleanup = onHost(cleanupScript(executionIds, fileName)).trim().split('\n'); } catch (failure) { steps.cleanup = ['failed: ' + (failure?.message || failure)]; }
      }
      rmSync(directory, { recursive: true, force: true });
      closeConnection();
      steps.cleanupMs = Date.now() - cleanupBegan;
    };
    t.after(() => cleanup());
    try {
      await load('before');
      const cpus = Number(timedHost('ssh.nproc', 'nproc\n').trim());
      mark('hostSetupBegan');
      const mirror = join(directory, 'mirror'); mkdirSync(mirror, { recursive: true });
      const root = new cordis.Context(); await root.plugin(sessionModule.SessionStore);
      await root.plugin((await import('@deepseek-ai/dsh-session-data-persisted')).PersistedSessionDataService); await root.plugin(projectionModule.SessionProjectionRegistry);
      const listModule = await import(pathToFileURL(join(dirname(installedRequire.resolve('@deepseek-ai/dsh-api-session-controller/package.json')), 'lib/types/list.js')).href);
      // The app's session query, which registers the Session-list metadata projection the list and the Host read (DSH 0.3.0).
      await root.plugin((await import('@deepseek-ai/dsh-session-query')).SessionQueryEngine);
      const list = new listModule.ApiSessionList({ sessionProjections: root.sessionProjections, sessionQuery: root.sessionQuery,
        agents: { get: () => undefined }, attachments: { imageLimits: { maxImageBytes: 1024, maxImagesPerMessage: 1, maxMessageImageBytes: 1024, maxMessageBytes: 1024, maxImagePixels: 1, maxImageDimension: 1, mediaTypes: ['image/png'] } },
        logger: root.logger }, 5);
      await list.initialize();
      await root.plugin(fsModule.LocalFileSystem, { cwd: directory });
      const remoteRoot = target.remoteRoot || target.remotePath || '~';
      const profile = { id: 'real', name: target.name || target.host, host: target.host, user: target.user, port: target.port || 22, authMethod: target.authMethod || 'kerberos', keyPath: '', proxyJump: '', remoteRoot };
      const raw = { schemaVersion: 3, profiles: [profile], workspacesV3: [{ id: 'w1', profileId: 'real', title: 'real host', remotePath: remoteRoot, mirrorPath: mirror, shellWorkspaceId: 'native-w1', backend: { type: CONVERSATIONS[0].agent, permission: CONVERSATIONS[0].permission } }] };
      const buildConfig = () => configModule.Config(raw);
      root.provide('profileContext', { dir: directory });
      // Host preferences are saved through the profile config editor, as the settings page does: here into the same configuration.
      root.provide('configEditor', { edit: async (_entry, change) => { Object.assign(raw, change(raw)); } });
      root.provide('attachments', { admitPromptContent: async parts => parts });
      root.provide('sessionController', { resolveAgent: async id => ({ agent: { session: root.sessions.get(id) } }) });
      root.provide('workspaceRegistry', { archivedSessionIds: [], get: () => null, create: async (path, title) => ({ id: 'new-native', path: await realpathSync(path), title, setTitle: async () => {} }), delete: async () => true });
      // What the Host warns about or reports as an error while the rounds run is kept, and still goes to the log.
      const base = root.logger;
      const pass = level => (...args) => { if (level === 'warn' || level === 'error') logs.push({ at: Date.now(), level, text: args.map(arg => typeof arg === 'string' ? arg : String(arg?.message ?? arg)).join(' ') }); return base[level](...args); };
      const recorder = Object.assign((...args) => base(...args), { error: pass('error'), warn: pass('warn'), info: pass('info'), debug: pass('debug') });
      const pluginContext = root.extend({ fiber: Object.assign(Object.create(root.fiber), { entry: { id: 'scale-real-host-entry' } }), logger: recorder });
      steps.loggerKept = pluginContext.logger === recorder;
      const startHost = () => measure('start.host', () => hostModule.createHost(pluginContext, buildConfig(), {
        sleepInhibitorFactory: () => ({ update() {}, dispose() {}, get active() { return false; } }),
        kerberosManagerFactory: () => ({ state: () => ({ enabled: true, managed: false, supported: true, phase: 'ready', credential: 'external' }), update: async () => {}, beforeSsh: async () => ({}), dispose() {} }),
      }));
      // This Host is built with one wake permit per host, the setting before 3.0.0-rc.163, to measure both against each other.
      raw.ownerSleep = { ...(raw.ownerSleep || {}), wakeConcurrencyPerHost: 1 };
      host = (await startHost()).value;
      mark('hostReady');
      assert.equal(host.configuration.snapshot().ownerSleep.wakeConcurrencyPerHost, 1, 'the Host starts with one wake permit per host');

      // Three conversations, one Agent each, started one after the other: a cold start is not what is measured here.
      for (const [index, c] of CONVERSATIONS.entries()) {
        const { value: native } = await measure('start.native.' + c.agent, () => createNativeSession(root, 'scale-real-host-' + c.agent, { meta: { cwd: mirror } }));
        await measure('start.backend.' + c.agent, () => host.api.selectSessionBackend({ sessionId: native.id, backend: { type: c.agent, permission: c.permission } }));
        const { value: started } = await measure('start.cold.' + c.agent, () => host.api.acpStart({ dshSessionId: native.id }));
        assert.equal(started.session.status, 'ready', c.agent + ' started');
        assert.ok(started.session.remoteExecution?.id, c.agent + ' names its execution');
        executionIds.push(started.session.remoteExecution.id);
        conversations.push({ ...c, dshSessionId: native.id, id: started.session.id, execution: started.session.remoteExecution.id, index });
      }
      mark('conversationsStarted');
      await load('afterStart');
      // One turn in each conversation, the three at once, sent the way the page sends one (the Host's stream route,
      // with its native admission): the Agent keeps the session it answered in, which is the session a wake asks it
      // to resume.
      const turns = await Promise.all(conversations.map(async c => {
        const { res, frames } = openResponse();
        const stream = host.stream({ id: c.id, dshSessionId: c.dshSessionId, text: 'Reply with only OK.', requestId: 'scale-turn-' + c.agent, cursor: host.runtime.get(c.id).state().cursor }, { aborted: false, on() {}, removeListener() {} }, res, true, () => true);
        let timer;
        try { await measure('turn.' + c.agent, () => Promise.race([stream, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(c.agent + "'s turn did not end in time")), TURN_LIMIT_MS); })])); }
        finally { clearTimeout(timer); }
        return frames;
      }));
      turns.forEach((frames, i) => assert.ok(frames.some(frame => frame.line.includes('"text"')), conversations[i].agent + "'s turn streamed its text"));
      await waitFor(() => conversations.every(c => { const facade = host.runtime.get(c.id); return facade?.status === 'ready' && !facade.busy; }), 'the three conversations idle', 60_000, 200);
      mark('turnsDone');
      // The processes of these three executions, as the end of the test looks for them: each owner is found by its
      // execution directory, which is what makes finding none of them later mean something.
      steps.processesWhileRunning = scan();
      for (const c of conversations) assert.ok(steps.processesWhileRunning.some(p => p.id === c.execution), 'the processes of ' + c.agent + ' are found by its execution directory while it runs');
      mark('scanned');

      // A 1 MiB text file of the workspace, read over the raw read path every displayed image takes (lib/file-stream.js):
      // a text file, because the files API hands binary back only as a flag, while the bytes travel the same way.
      timedHost('ssh.file', 'head -c 1048576 /dev/zero | tr "\\0" a > "$HOME/' + fileName + '"\n');
      const readFile = (name, from) => measure(name, async () => {
        const read = await host.api.sessionFiles({ sessionId: conversations[0].dshSessionId, action: 'read', path: fileName });
        assert.equal(read.content?.length, 1048576, 'the whole file came back');
        return read;
      }, from);
      // The same read with nothing else going on: what the reads during the rounds are compared with.
      for (let round = 1; round <= QUIET_READS; round++) await readFile('file.read.1MiB.quiet');
      // A read made while a round runs. One that fails is written down, not thrown: the round's own numbers are
      // collected first, and every read is judged against its limit at the end.
      const readDuring = (name, from) => readFile(name, from).then(result => result, failure => { const ms = record(name, Date.now() - from); (steps.readFailures ||= {})[name] = { code: String(failure?.code || ''), message: String(failure?.message || failure).slice(0, 200), ms }; return { ms, failed: true }; });
      mark('quietReadsDone');
      await load('beforeAttach');

      // Opening three conversations whose owners are awake and whose facades the Host does not hold: three attaches
      // at once, and a file read at the same moment.
      for (let round = 1; round <= ATTACH_ROUNDS; round++) {
        for (const c of conversations) await measure('detach.attachRound', () => host.runtime.detach(c.id, 'scale-measure'));
        assert.ok(conversations.every(c => host.runtime.get(c.id) === null), 'the Host holds no facade of the three');
        const begun = Date.now(); const order = [];
        const attaches = conversations.map(c => measure('open.attach', () => host.api.acpResume({ id: c.id, dshSessionId: c.dshSessionId }), begun).then(result => { order.push(c.agent); return result; }));
        const read = readDuring('file.read.1MiB.duringAttach', begun);
        const [results, readResult] = await Promise.all([Promise.all(attaches), read]);
        results.forEach((result, i) => assert.equal(result.value.session?.status, 'ready', conversations[i].agent + ' attached again'));
        const eachMs = Object.fromEntries(conversations.map((c, i) => [c.agent, results[i].ms]));
        steps['attach.' + round] = { order, eachMs, totalMs: Date.now() - begun, readMs: readResult.ms };
        assert.ok(order.length === conversations.length, 'the three attaches ended');
        assert.ok(results.every(result => result.ms < ATTACH_LIMIT_MS), 'attaching stays well under fifteen seconds: ' + JSON.stringify(eachMs));
      }
      mark('attachRoundsDone');
      await load('afterAttach');

      // Opening three conversations whose owners are asleep: three wakes at once, a file read at the same moment,
      // and what the governor did with its permits meanwhile.
      const wakeRound = async (label, perHost) => {
        for (const c of conversations) {
          const facade = host.runtime.get(c.id);
          assert.ok(facade, label + ': the Host holds ' + c.agent);
          const { value: slept } = await measure('hibernate.' + c.agent, () => facade.hibernate());
          assert.equal(slept?.ok, true, c.agent + ' was asked to sleep'); assert.equal(slept?.sleeping, true, c.agent + "'s owner is gone before the record says so");
          await waitFor(() => host.runtime.store.get(c.id)?.remoteExecution?.sleeping === true, c.agent + "'s record saying asleep", 30_000, 100);
          // The Host lets go of the facade once hibernate has answered: `onHibernated` (lib/index.js) starts the runtime's
          // detach and returns before it is done, and the facade is out of the runtime only after its link has closed
          // (lib/acp.js detach awaits the facade's dispose). So the Host no longer holding it is waited for, as a
          // conversation's next wake waits behind the same lock.
          const letGoAt = Date.now();
          await waitFor(() => host.runtime.get(c.id) === null, c.agent + "'s facade let go by the Host", 30_000, 100);
          record('hibernate.letGo.' + c.agent, Date.now() - letGoAt);
        }
        mark('hibernated' + label);
        assert.ok(conversations.every(c => host.runtime.get(c.id) === null), label + ': the Host holds no facade of the three sleeping ones');
        await load('beforeWake' + label);
        const permits = { perHost, heldMax: 0, waitingMax: 0, samples: 0 }; let sampling = true;
        const sampler = (async () => { while (sampling) { const p = host.ownerGovernor.metrics().wake_permits; permits.heldMax = Math.max(permits.heldMax, p.held); permits.waitingMax = Math.max(permits.waitingMax, p.waiting); permits.samples++; await new Promise(resolve => setTimeout(resolve, 20)); } })();
        // The sampler stops whatever the round ends with: left running, its timer would keep the process alive.
        let results, readResult;
        try {
          const begun = Date.now(); const order = [];
          const wakes = conversations.map(c => measure('open.wake' + label, () => host.api.acpResume({ id: c.id, dshSessionId: c.dshSessionId }), begun).then(result => { order.push(c.agent); ((steps['wakeTimes' + label] ||= {})[c.agent] = result.ms); return result; }));
          const read = readDuring('file.read.1MiB.duringWake' + label, begun);
          [results, readResult] = await Promise.all([Promise.all(wakes), read]);
          steps['wake' + label] = { perHost, order, eachMs: Object.fromEntries(conversations.map((c, i) => [c.agent, results[i].ms])), totalMs: Date.now() - begun, readMs: readResult.ms, ...(readResult.failed ? { readFailed: true } : {}) };
        } finally { sampling = false; await sampler; }
        const { order } = steps['wake' + label];
        results.forEach((result, i) => { assert.equal(result.value.session?.status, 'ready', conversations[i].agent + ' woke'); assert.ok(!result.value.session?.remoteExecution?.sleeping, conversations[i].agent + ' is no longer recorded as sleeping'); });
        const { totalMs, eachMs } = steps['wake' + label];
        steps['wake' + label].permits = permits;
        assert.ok(permits.heldMax >= 1 && permits.heldMax <= perHost, label + ': at most ' + perHost + ' wake permit per host is held: ' + JSON.stringify(permits));
        assert.ok(permits.waitingMax >= 1, label + ': a wake waited for a permit: ' + JSON.stringify(permits));
        assert.ok(totalMs < WAKE_TOTAL_LIMIT_MS, label + ': the three wakes together stay well under a minute: ' + totalMs);
        await load('afterWake' + label);
        mark('wakeRoundDone' + label);
      };
      for (let round = 1; round <= WAKE_ROUNDS; round++) await wakeRound(round === 1 ? '' : '.again', 1);
      // The same with two wake permits per host — the setting a person could make. The setting is read when the Host is built,
      // so the Host is started again with it, on the same conversations: their records are what the new Host loads.
      const firstHost = host;
      steps.firstReported = (await firstHost.api.hostMetrics({ sessionId: conversations[0].dshSessionId })).latency;
      await measure('close.host', () => firstHost.dispose());
      raw.ownerSleep = { ...(raw.ownerSleep || {}), wakeConcurrencyPerHost: 2 };
      host = (await startHost()).value;
      assert.equal(host.configuration.snapshot().ownerSleep.wakeConcurrencyPerHost, 2, 'the Host started again with two wake permits per host');
      // The conversations are attached again as a page opening them would: that wakes them, and gives the Host their facades.
      for (const c of conversations) { const attached = await host.api.acpResume({ id: c.id, dshSessionId: c.dshSessionId }); assert.equal(attached.ok, true, c.agent + ' attached again'); }
      for (let round = 1; round <= WAKE_ROUNDS_AT_TWO; round++) await wakeRound('.perHost2', 2);
      t.diagnostic('second Host: ' + JSON.stringify({ setting: host.configuration.snapshot().ownerSleep.wakeConcurrencyPerHost, permits: host.ownerGovernor.metrics().wake_permits, openWake: (await host.api.hostMetrics({ sessionId: conversations[0].dshSessionId })).latency['open.wake'] }));

      // The end of the three conversations: each owner is asked to end, and nothing of theirs is left on the host.
      for (const c of conversations) await measure('close.' + c.agent, () => host.api.acpClose({ confirm: true, id: c.id, dshSessionId: c.dshSessionId }));
      mark('closed');
      const exitedAt = Date.now(); let left = scan().length;
      await waitFor(() => (left = scan().length) === 0, 'the three owners ending', EXIT_LIMIT_MS, 2000);
      steps.exit = { ms: Date.now() - exitedAt };
      mark('ownersGone');
      assert.equal(left, 0, 'no process of the three executions is left on the host');
      await load('afterClose');
      const reported = await host.api.hostMetrics({ sessionId: conversations[0].dshSessionId });
      steps.reported = { latency: reported.latency, owners: reported.owners };
      assert.equal(host.ownerGovernor.metrics().wake_permits.timedOut, 0, 'no wake permit was held past its limit');
      // The Host measured here is the one started again with two permits: its own round is the one it acquired for.
      assert.equal(host.ownerGovernor.metrics().wake_permits.acquired, conversations.length * WAKE_ROUNDS_AT_TWO, 'one permit per wake');
      steps.cpus = cpus; steps.wholeMs = Date.now() - beganAt;
      mark('done');
    } catch (failure) {
      steps.failure = String(failure?.code || '') + ' ' + String(failure?.message || failure).slice(0, 600);
      steps.failedAfterMs = Date.now() - beganAt;
      throw failure;
    } finally {
      // What the Host itself timed, read before the Host is let go: the rounds' own samples are among them.
      if (host && conversations.length) { try { steps.latencyAtEnd = (await host.api.hostMetrics({ sessionId: conversations[0].dshSessionId })).latency; } catch (failure) { steps.latencyAtEnd = 'failed: ' + (failure?.message || failure); } }
      try { await cleanup(); } finally {
        // Kept after the test's own directory goes: the numbers are the evidence the budgets are written from.
        const evidenceDir = join(tmpdir(), 'dsh-scale-evidence'); mkdirSync(evidenceDir, { recursive: true });
        const evidence = join(evidenceDir, new Date().toISOString().replace(/[:.]/g, '-') + '.json');
        writeFileSync(evidence, JSON.stringify({ host: target.host, at: new Date().toISOString(), samples, loads, logs, steps }, null, 2));
        for (const [name, list] of Object.entries(samples)) t.diagnostic(name + ': ' + describe(list));
        for (const [name, value] of Object.entries(loads)) t.diagnostic('host load (' + name + '), 1/5/15 min: ' + value.one + ' ' + value.five + ' ' + value.fifteen);
        for (const [name, step] of Object.entries(steps)) if (name !== 'processesWhileRunning') t.diagnostic('step ' + name + ': ' + JSON.stringify(step));
        t.diagnostic('processes of the three executions, found by execution directory while they ran: ' + (steps.processesWhileRunning || []).map(p => p.id.slice(0, 8) + ' ' + p.cmd.slice(-60)).join(' ; '));
        t.diagnostic('Host log lines at warn/error: ' + logs.length + (logs.length ? ' — ' + [...new Set(logs.map(line => line.level + ' ' + line.text.slice(0, 200)))].join(' | ') : ''));
        t.diagnostic('evidence: ' + evidence);
      }
    }
    // What the Host reports is what was measured: every attach and wake of the rounds is among its own samples.
    // Attaches were measured by the first Host; wakes by both.
    assert.ok(steps.firstReported['open.attach']?.count >= ATTACH_ROUNDS * conversations.length, 'open.attach is reported by hostMetrics');
    assert.ok(steps.reported.latency['open.wake']?.count >= WAKE_ROUNDS * conversations.length, 'open.wake is reported by hostMetrics');
    assert.ok(percentile(samples['open.attach'], 0.5) < ATTACH_LIMIT_MS, 'attaching stays well under fifteen seconds');
    const wakes = Object.keys(samples).filter(name => name.startsWith('open.wake')).flatMap(name => samples[name]);
    assert.ok(wakes.length === conversations.length * (WAKE_ROUNDS + WAKE_ROUNDS_AT_TWO) && percentile(wakes, 0.5) < 60_000, 'every wake is timed and waking stays well under a minute: ' + describe(wakes));
    for (const name of ['file.read.1MiB.quiet', 'file.read.1MiB.duringAttach', 'file.read.1MiB.duringWake']) assert.ok(samples[name]?.length && samples[name].every(ms => ms < READ_LIMIT_MS), name + ' stays well under half a minute: ' + describe(samples[name] || []) + (steps.readFailures?.[name] ? ' — ' + JSON.stringify(steps.readFailures[name]) : ''));
    assert.deepEqual(steps.cleanup.filter(line => line !== 'cleanup-done'), [], 'nothing of this test is left on the host');
  });
}
