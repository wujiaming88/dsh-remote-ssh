// Each Agent on a real host, asked whether one of its Sessions survives the process that served it: with nothing
// stood in — the plugin's own Session runtime and ssh command, the remote bootstrap and the Agent behind it.
// Opt in by naming the host, and the Agents:
//   DSH_REAL_HOST='{"id":"devbox","host":"10.0.0.1","user":"me","authMethod":"kerberos","remoteRoot":"~"}' \
//   DSH_REAL_AGENTS=claude,codex,pi,traecli,hermes node --test tests/agents-resume-real-host.test.mjs   (every Agent; Claude and Codex when it is not set)
// For each Agent named, one test runs. A Session is started through the plugin and told a word; the Agent's
// processes on the host — those whose command line names this test's directory or the Session, and their children —
// are listed, ended with SIGKILL and confirmed gone; a new transport then initializes and asks the Agent to resume
// that Session, and asks for the word. What comes of it is recorded, not asserted: `unavailable` (the Agent could
// not be started, or did not answer its first prompt), `refused` (session/resume answered an error, kept as the
// Agent gave it), `resumed+remembered`, `resumed+not remembered`, or `resumed+prompt failed`. The test fails only
// when a step itself could not be carried out. Each Agent is asked at most two prompts. The resume transport is then
// let go without session/close — as a Session put to sleep is — and the Agent's processes are watched for; the
// plugin's own resume of the record is asked for as well, in another new process, with no prompt.
// What was recorded is written to a directory of this machine, named in the output. On the host the test makes one
// directory of its own, works only there, and removes it at the end; it ends no other process.
import nodeTest from 'node:test';
import { realHostTest, realHostKeys } from './helpers/real-host-lock.mjs';
import { allowEveryPermission } from './helpers/real-host-agents.mjs';

// Every test here works on the real host and holds it while it runs (tests/helpers/real-host-lock.mjs).
const test = realHostTest(nodeTest);
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn as nodeSpawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RequestError } from '@agentclientprotocol/sdk';
import { createSshExecutor } from '../lib/ssh.js';
import { withTimeout } from '../lib/acp-core.js';
import { ACP_AGENTS, AcpStore, createAcpRuntime } from '../lib/acp.js';
import { cancelledOutcome } from '../lib/acp-requests.js';
import { buildRemoteAcpLaunchSpec, connectAcp, supportsSessionAction } from '../lib/acp-transport.js';

const target = process.env.DSH_REAL_HOST ? JSON.parse(process.env.DSH_REAL_HOST) : null;
// The Agents to ask, comma-separated: Claude and Codex when DSH_REAL_AGENTS is not set (AGENTS.md), and every Agent
// named. Tests of different Agents hold different locks and run at once (tests/helpers/real-host-lock.mjs).
const agents = (process.env.DSH_REAL_AGENTS || 'claude,codex').split(',').map(name => name.trim()).filter(Boolean);
const DIRECTORY = 'dsh-agents-resume.';
const DIRECTORY_PATTERN = /\/dsh-agents-resume\.[A-Za-z0-9]+$/;
// A permission each Agent can honour: its own policy where it has one, `default` where that is a mode of its own
// (Hermes asks before an edit), and plan otherwise.
const permissionFor = agent => agent === 'traecli' || agent === 'pi' || agent === 'hermes' ? 'default' : 'plan';
const START_LIMIT_MS = 240000, PROMPT_LIMIT_MS = 180000;
// Two words out of a hat, joined: what the Session is told to remember.
const WORDS = ['otter', 'plum', 'kettle', 'marble', 'tundra', 'violin', 'cinder', 'harbor', 'lantern', 'meadow', 'pebble', 'quartz', 'ribbon', 'saddle', 'thistle', 'walnut',
  'zephyr', 'basil', 'copper', 'ember', 'falcon', 'garnet', 'hazel', 'indigo', 'lagoon', 'maple', 'nectar', 'onyx', 'parsley', 'topaz'];
const quote = value => "'" + String(value).replace(/'/g, "'\\''") + "'";
const settled = async (read, what, limitMs) => {
  const end = Date.now() + limitMs;
  while (!read()) { if (Date.now() > end) assert.fail(what + ' was not reached in time'); await new Promise(resolve => setTimeout(resolve, 200)); }
};
const said = events => events.filter(event => event.type === 'text').map(event => event.text).join('');
const textOf = updates => updates.filter(update => update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text').map(update => update.content.text).join('');
// An error as the Agent or the transport gave it, in a form that can be written down.
const describe = error => {
  const out = { name: error?.name || null, code: error?.code ?? null, message: String(error?.message ?? error) };
  for (const key of ['data', 'reason', 'prepareRequired']) if (error?.[key] !== undefined) { try { out[key] = JSON.parse(JSON.stringify(error[key])); } catch { out[key] = String(error[key]); } }
  if (error instanceof RequestError) out.fromAgent = true;
  return out;
};
let evidenceRoot = '';
const evidenceDirectory = () => evidenceRoot || (evidenceRoot = mkdtempSync(join(tmpdir(), 'dsh-agents-resume-')));

/**
 * The script run on the host: the processes of this test — those whose command line contains the launch of this
 * test's Session (the bootstrap's payload, which names this test's directory) or the Session's id, and those whose
 * working directory is this test's directory — with their children; listed, and ended when asked. The script's own
 * command line is read like any other, so it carries the launch encoded rather than as it is written, and the shell
 * running it and its ancestors are left out. Nothing else is matched: the directory is this test's alone.
 */
function remoteScript({ marker, sessionId = '', directory = '', kill = false }) {
  assert.ok(marker.length > 100, 'the launch marker is missing');
  if (sessionId) assert.match(sessionId, /^[A-Za-z0-9._:-]{1,200}$/, 'a session id that can be put in a shell word');
  if (directory) assert.ok(DIRECTORY_PATTERN.test(directory) && directory.startsWith('/'), 'only a directory of this test is matched');
  // The parent of a process, read from its stat: what follows the last `) `, without the state before it. A process
  // that has ended and waits to be reaped has the state Z and no command line any more: it is not a process left.
  const parent = (field, name) => `${name}=""; st=""; IFS= read -r st < "${field}" 2>/dev/null; rest=\${st##*) }; state=\${rest%% *}; rest=\${rest#* }; ${name}=\${rest%% *}`;
  const gone = name => `case "${name}" in Z) continue;; esac`;
  const lines = [
    'm=$(printf %s ' + quote(Buffer.from(marker).toString('base64')) + ' | base64 -d)',
    ...(sessionId ? ['sid=' + quote(sessionId)] : []),
    'dir=' + quote(directory),
    'ancestors=" $$ "; p=$$',
    'while [ "$p" -gt 1 ]; do',
    '  ' + parent('/proc/$p/stat', 'p'),
    '  case "$state" in Z) break;; esac',
    '  case "$p" in ""|*[!0-9]*) break;; esac',
    '  ancestors="$ancestors$p "',
    'done',
    'scan() {',
    '  matches=""',
    '  for d in /proc/[0-9]*; do',
    '    pid=${d#/proc/}',
    '    case "$ancestors" in *" $pid "*) continue;; esac',
    // A command line is read as one word — its separators are dropped — which is all a match needs.
    '    c=""; IFS= read -r c < "$d/cmdline" 2>/dev/null',
    '    state=""; st=""; IFS= read -r st < "$d/stat" 2>/dev/null; rest=${st##*) }; state=${rest%% *}',
    '    ' + gone('state'),
    '    if [ -n "$dir" ] && { [ "$d/cwd" -ef "$dir" ]; } 2>/dev/null; then matches="$matches $pid"; continue; fi',
    '    case "$c" in *"$m"*' + (sessionId ? '|*"$sid"*' : '') + ') matches="$matches $pid";; esac',
    '  done',
    '  all="$matches"; front="$matches"',
    '  while [ -n "$front" ]; do',
    '    next=""',
    '    for pid in $front; do',
    '      for d in /proc/[0-9]*; do',
    '        cid=${d#/proc/}',
    '        case " $all $next " in *" $cid "*) continue;; esac',
        '        ' + parent('"$d/stat"', 'pp'),
        '        ' + gone('state'),
    '        [ "$pp" = "$pid" ] || continue',
    '        next="$next $cid"',
    '      done',
    '    done',
    '    all="$all$next"; front="$next"',
    '  done',
    '}',
    'scan',
    'for pid in $all; do [ -d "/proc/$pid" ] || continue; echo "PID $pid cwd=$(readlink /proc/$pid/cwd 2>/dev/null) :: $(tr \'\\0\\n\' \'  \' < /proc/$pid/cmdline 2>/dev/null | cut -c1-240)"; done',
    ...(kill ? [
      // A bound against a match gone wrong: a Session has a handful of processes, not dozens.
      'if [ "$(echo $all | wc -w)" -gt 40 ]; then echo "REFUSED: more than 40 processes matched, none ended"; exit 3; fi',
      'for pid in $all; do kill -9 "$pid" 2>/dev/null; done',
      'sleep 1; scan',
      'echo "LEFT$all"',
    ] : []),
  ];
  // Under bash by name: the login shell of the host is not relied on.
  return 'bash -c ' + quote(lines.join('\n'));
}
const parseProcesses = output => String(output).split('\n').filter(line => line.startsWith('PID ')).map(line => {
  const found = /^PID (\d+) cwd=(.*) :: (.*)$/.exec(line);
  return found ? { pid: Number(found[1]), cwd: found[2], command: found[3] } : { raw: line };
});
const parseLeft = output => (String(output).match(/^LEFT(.*)$/m) || ['', ''])[1].trim();
const parseRefused = output => (String(output).match(/^REFUSED.*$/m) || [''])[0];
const listing = processes => processes.map(process => process.pid ? `${process.pid} cwd=${process.cwd} :: ${process.command.slice(0, 160)}` : process.raw).join('\n');

if (!target) {
  test('each Agent on a real host: skipped — name the host with DSH_REAL_HOST and the Agents with DSH_REAL_AGENTS=claude,codex,pi,traecli,hermes to run it', { skip: true }, () => {});
} else {
  for (const agent of agents) realHostTest(nodeTest, { keys: realHostKeys(agent) })(`${agent} on a real host: a Session is resumed by a new process after the one that served it was killed, and is asked for what it was told`, { timeout: 600000 }, async t => {
    assert.ok(Object.hasOwn(ACP_AGENTS, agent), 'DSH_REAL_AGENTS names an Agent the catalog does not know: ' + agent);
    const evidence = join(evidenceDirectory(), agent);
    mkdirSync(evidence, { recursive: true });
    const record = { agent, host: target.host, beganAt: new Date().toISOString(), outcome: 'incomplete', timings: {}, steps: {} };
    const profile = { id: 'real', name: target.name || target.host, host: target.host, user: target.user, port: target.port || 22, authMethod: target.authMethod || 'kerberos',
      keyPath: '', proxyJump: '', remoteRoot: target.remoteRoot || '~' };
    const permission = permissionFor(agent);
    const ssh = createSshExecutor();
    // A command on the host, over the same connection the plugin uses.
    const onHost = async (command, timeoutMs = 60000) => {
      const result = await ssh.run(profile, command, { timeoutMs });
      const out = result.stdout.replace(/\r\n/g, '\n');
      if (!result.ok) throw Object.assign(new Error('the command on the host failed: ' + (result.stderr || result.error || ('exit ' + result.exitCode)) + (out.trim() ? '\n' + out.trim() : '')), { stdout: out });
      return out;
    };
    const save = () => writeFileSync(join(evidence, 'record.json'), JSON.stringify(record, null, 2) + '\n');
    const step = async (what, work) => {
      const began = Date.now();
      const timer = setTimeout(() => t.diagnostic('still waiting: ' + what), 30000);
      try { return await work(); } finally { clearTimeout(timer); record.timings[what] = Date.now() - began; t.diagnostic(what + ': ' + ((Date.now() - began) / 1000).toFixed(1) + ' s'); }
    };
    const bytes = randomBytes(2);
    const nonce = (WORDS[bytes[0] % WORDS.length] + '-' + WORDS[(bytes[1] + (bytes[1] % WORDS.length === bytes[0] % WORDS.length ? 1 : 0)) % WORDS.length]).toUpperCase();
    record.nonce = nonce;
    let runtime = null, transport = null, remoteDirectory = '', marker = '', sessionId = '';
    // The processes of this test on the host, watched for as long as given, and what is there at the end of it;
    // and the pass that ends what is there, confirming nothing is left.
    const watch = async limitMs => {
      const began = Date.now();
      let still = [];
      for (const end = began + limitMs; ; await new Promise(resolve => setTimeout(resolve, 2000))) {
        still = parseProcesses(await onHost(remoteScript({ marker, sessionId, directory: remoteDirectory }), 90000));
        if (!still.length || Date.now() > end) break;
      }
      return { watchedMs: Date.now() - began, goneAfterMs: still.length ? null : Date.now() - began, stillThere: still };
    };
    const endWhatIsThere = async file => {
      const end = await onHost(remoteScript({ marker, sessionId, directory: remoteDirectory, kill: true }), 90000);
      writeFileSync(join(evidence, file), end);
      return { processes: parseProcesses(end), left: parseLeft(end), refused: parseRefused(end) };
    };
    t.after(async () => {
      const closed = Date.now();
      try { await transport?.close(); } catch (error) { t.diagnostic('the resume transport did not close: ' + error.message); }
      try { await runtime?.shutdown(); } catch (error) { t.diagnostic('the runtime did not shut down: ' + error.message); }
      // Whether the Agent's processes end by themselves once the plugin has let go is watched for half a minute: a
      // Session put to sleep relies on it, or on ending them. What is left of this test on the host is then looked
      // for by the same marks, listed, ended and looked for again; then the directory this test made is removed, and
      // only when it is the one it made.
      if (remoteDirectory && DIRECTORY_PATTERN.test(remoteDirectory) && remoteDirectory.startsWith('/')) {
        try {
          record.steps.afterShutdown = await watch(30000);
          if (record.steps.afterShutdown.stillThere.length) t.diagnostic(`processes of this test still on the host ${((Date.now() - closed) / 1000).toFixed(0)} s after the plugin let go:\n${listing(record.steps.afterShutdown.stillThere)}`);
          record.steps.atEnd = await endWhatIsThere('processes-at-end.txt');
          if (record.steps.atEnd.processes.length) t.diagnostic('processes of this test ended with SIGKILL at the end:\n' + listing(record.steps.atEnd.processes));
          assert.equal(record.steps.atEnd.left, '', 'a process of this test was still on the host after SIGKILL at the end');
          assert.equal(record.steps.atEnd.refused, '', 'the host refused to end the processes at the end');
          await onHost(`rm -rf -- '${remoteDirectory}'`);
          record.steps.removed = (await onHost(`test -d '${remoteDirectory}' && echo present || echo gone`)).trim();
          assert.equal(record.steps.removed, 'gone', 'the directory this test made was removed');
        } catch (error) {
          // A failed check is the test's own result and is not hidden behind a failed command.
          if (error.code === 'ERR_ASSERTION') throw error;
          record.steps.atEnd = { error: error.message }; t.diagnostic('the clean-up on the host failed: ' + error.message);
        }
      }
      ssh.shutdown();
      record.endedAt = new Date().toISOString();
      save();
      t.diagnostic(`${agent} on ${target.host}: ${record.outcome}${record.detail ? ' — ' + record.detail : ''}; evidence in ${evidence}`);
    });

    // 1. A Session of this Agent, started through the plugin, told a word.
    remoteDirectory = (await step('making a directory on the host', () => onHost('d=$(mktemp -d ~/' + DIRECTORY + 'XXXXXX) && cd "$d" && pwd -P'))).trim();
    assert.match(remoteDirectory, DIRECTORY_PATTERN, 'the directory the test made on the host');
    record.remoteDirectory = remoteDirectory;
    // The launch of this Session as the bootstrap is given it: it names this test's directory, and so tells the
    // processes of this Session from every other on the host — from the first start on, whatever comes of it.
    marker = Buffer.from(JSON.stringify(buildRemoteAcpLaunchSpec({ profile, agent, remotePath: remoteDirectory }).payload)).toString('base64');
    runtime = createAcpRuntime({ store: new AcpStore({ storePath: join(evidence, 'sessions.json') }), getProfile: async () => profile, startTimeoutMs: START_LIMIT_MS });
    let session = null, first = null;
    const events = [];
    let firstPermission = null;
    try {
      session = await step('starting the Session (initialize and session/new)', () => runtime.create({ id: 'resume-' + agent, profile, agent, remotePath: remoteDirectory, permission }));
      session.subscribe(event => events.push(event), { replay: true });
      const declared = action => supportsSessionAction(session.capabilities, action);
      record.steps.start = { sessionId: session.sessionId, permission: session.permissionMode, agentInfo: session.initialize?.agentInfo ?? null, protocolVersion: session.initialize?.protocolVersion ?? null,
        declared: { resume: declared('resume'), load: declared('load'), fork: declared('fork'), list: declared('list') }, sessionCapabilities: session.capabilities?.agentCapabilities?.sessionCapabilities ?? null };
      sessionId = session.sessionId;
      // TRAE CLI now writes what it is asked to remember to its memory notes before answering, and asks the person
      // for permission to edit that file. A real person would answer; answer every permission it puts for this prompt.
      firstPermission = allowEveryPermission(session);
      try {
        first = await step('the first prompt', () => withTimeout(session.prompt(`Remember the word ${nonce}. Reply with only OK.`), PROMPT_LIMIT_MS, 'the first prompt'));
      } finally { firstPermission.stop(); }
      record.steps.firstPromptPermissions = firstPermission.asked.map(permission => ({ requestId: permission.requestId, tool: permission.tool?.title ?? null, options: permission.options.map(option => [option.optionId, option.kind]) }));
      record.steps.firstPrompt = { stopReason: first?.stopReason ?? null, text: said(events).slice(0, 1000) };
    } catch (error) {
      if (firstPermission) record.steps.firstPromptPermissions = firstPermission.asked.map(permission => ({ requestId: permission.requestId, tool: permission.tool?.title ?? null, options: permission.options.map(option => [option.optionId, option.kind]) }));
      record.outcome = 'unavailable';
      record.detail = (session ? 'the first prompt did not complete: ' : 'the Session could not be started: ') + (error.code ? error.code + ' ' : '') + String(error.message).slice(0, 600);
      record.steps.failure = describe(error);
      save();
      return;
    }
    writeFileSync(join(evidence, 'first-session-events.ndjson'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
    if (first.stopReason !== 'end_turn') {
      record.outcome = 'unavailable';
      record.detail = 'the first prompt ended as ' + first.stopReason + ', so there is nothing to remember';
      save();
      return;
    }

    // 2. The Agent's processes on the host, listed, ended with SIGKILL, and confirmed gone.
    const listed = await step('finding the processes of the Session on the host', () => onHost(remoteScript({ marker, sessionId, directory: remoteDirectory }), 90000));
    writeFileSync(join(evidence, 'processes-before-kill.txt'), listed);
    const processes = parseProcesses(listed);
    t.diagnostic(`processes of this Session on the host, to be ended with SIGKILL:\n${listing(processes)}`);
    assert.ok(processes.length >= 1, 'no process of this Session was found on the host');
    // The Host is watched from before the kill for the moment it sees its Session end.
    let noticedAt = 0;
    const watching = setInterval(() => { if (!noticedAt && !session.alive) noticedAt = Date.now(); }, 100);
    const killSentAt = Date.now();
    const ended = await step('ending them with SIGKILL', () => onHost(remoteScript({ marker, sessionId, directory: remoteDirectory, kill: true }), 90000));
    clearInterval(watching);
    writeFileSync(join(evidence, 'processes-after-kill.txt'), ended);
    record.steps.kill = { processes: parseProcesses(listed), left: parseLeft(ended) };
    assert.equal(parseRefused(ended), '', 'the host refused to end the processes');
    assert.equal(parseLeft(ended), '', 'a process of this Session was still on the host after SIGKILL');
    // The Host holds a Session whose transport ended; it learns of that from the transport itself.
    await settled(() => !session.alive, 'the Host seeing the Session end', 30000).catch(() => {});
    if (!noticedAt && !session.alive) noticedAt = Date.now();
    record.steps.kill.hostNoticedMs = noticedAt ? noticedAt - killSentAt : null;
    record.steps.kill.hostStatus = session.status;
    record.steps.kill.hostLastError = session.lastError;

    // 3. A new transport: initialize, then session/resume of the same Session.
    const updates = [], stderr = [], clientRequests = [];
    transport = await connectAcp({ launchSpec: buildRemoteAcpLaunchSpec({ profile, agent, remotePath: remoteDirectory }), profile, spawn: nodeSpawn, env: { ...process.env },
      resumeSessionId: sessionId, mcpServers: [],
      onPermission: async () => cancelledOutcome(), onElicitation: async () => ({ action: 'decline' }),
      onUpdate: update => updates.push(update), onStderr: chunk => stderr.push(String(chunk)), onClientRequest: method => clientRequests.push(method) });
    let ready = null, refused = null;
    try { ready = await step('initialize and session/resume on a new transport', () => withTimeout(transport.ready, START_LIMIT_MS, 'initialize and session/resume')); }
    catch (error) { refused = error; }
    writeFileSync(join(evidence, 'resume-stderr.log'), stderr.join('').slice(-16000));
    record.steps.resume = { accepted: !!ready, bootstrapReady: stderr.join('').includes('"type":"ready"'), ...(ready ? {
      sessionResponse: ready.sessionResponse, sessionCapabilities: ready.capabilities?.agentCapabilities?.sessionCapabilities ?? null,
      agentInfo: ready.initialize?.agentInfo ?? null, protocolVersion: ready.initialize?.protocolVersion ?? null } : { error: describe(refused) }) };
    if (!ready) {
      record.outcome = 'refused';
      record.detail = (refused.code !== undefined ? refused.code + ' ' : '') + String(refused.message).slice(0, 400);
    } else {
      // 4. Asked for the word in the resumed Session.
      try {
        const second = await step('the second prompt, in the resumed Session', () => withTimeout(transport.prompt('What word did I ask you to remember? Reply with only the word.'), PROMPT_LIMIT_MS, 'the second prompt'));
        const text = textOf(updates);
        const remembered = text.toLowerCase().includes(nonce.toLowerCase());
        record.steps.secondPrompt = { stopReason: second?.stopReason ?? null, text: text.slice(0, 1000), updates: updates.length, clientRequests, remembered };
        record.outcome = remembered ? 'resumed+remembered' : 'resumed+not remembered';
      } catch (error) {
        record.steps.secondPrompt = { error: describe(error), text: textOf(updates).slice(0, 1000), updates: updates.length, clientRequests };
        record.outcome = 'resumed+prompt failed';
        record.detail = (error.code !== undefined ? error.code + ' ' : '') + String(error.message).slice(0, 400);
      }
      writeFileSync(join(evidence, 'resume-updates.ndjson'), updates.map(update => JSON.stringify(update)).join('\n') + '\n');
    }

    // 5. The resume transport is let go without session/close — the way a Session put to sleep is let go — and
    //    whether the Agent's processes end by themselves is watched for. What remains is ended, so that the
    //    plugin's own resume of the record, in another new process, finds the Session as a wake would: it asks for
    //    the Session again, and sets the permission the record was started with. No prompt is sent there.
    await step('letting go of the resume transport', () => withTimeout(transport.dispose(), 30000, 'letting go of the transport'));
    record.steps.afterDispose = await step('watching whether the processes end by themselves', () => watch(30000));
    if (record.steps.afterDispose.stillThere.length) {
      t.diagnostic(`processes still on the host ${Math.round(record.steps.afterDispose.watchedMs / 1000)} s after the transport was let go, ended with SIGKILL:\n${listing(record.steps.afterDispose.stillThere)}`);
      record.steps.afterDispose.ended = await endWhatIsThere('processes-after-dispose.txt');
      assert.equal(record.steps.afterDispose.ended.left, '', 'a process of this test was still on the host after SIGKILL');
    }
    try {
      const resumed = await step("the plugin's own resume of the record", () => withTimeout(runtime.resume(session.id, {}), START_LIMIT_MS, 'runtime.resume'));
      record.steps.pluginResume = { accepted: true, status: resumed.status, sessionId: resumed.sessionId, permissionMode: resumed.permissionMode, permissionStatus: resumed.permissionStatus,
        mode: resumed.config?.mode ?? null, resumedEvent: resumed.events.findLast(event => event.type === 'session')?.session?.resumed ?? null };
    } catch (error) { record.steps.pluginResume = { accepted: false, error: describe(error) }; }
    save();
  });
}
