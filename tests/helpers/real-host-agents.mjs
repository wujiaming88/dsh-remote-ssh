// What the per-Agent real-host matrix tests share: the Host profile, a command on the host over the plugin's own
// ssh executor, and the script that names — and ends — the processes of one test on the host, and nothing else.
// The script is the one of tests/agents-resume-real-host.test.mjs: a process belongs to the test when its command
// line carries the launch of one of the test's Sessions (the bootstrap's payload names the test's directory), or
// the Session's id, or when its working directory is the test's directory; the children of those belong to it too.
import assert from 'node:assert/strict';
import { spawn as nodeSpawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSshExecutor } from '../../lib/ssh.js';
import { buildRemoteAcpLaunchSpec } from '../../lib/acp-transport.js';

export { nodeSpawn };

const quote = value => "'" + String(value).replace(/'/g, "'\\''") + "'";

/**
 * The script run on the host, under bash by name. Lists the processes of the test; with `kill`, ends them with
 * SIGKILL after a bound against a match gone wrong, and lists what is left.
 */
export function remoteScript({ marker, sessionId = '', directory = '', directoryPattern, kill = false }) {
  assert.ok(marker.length > 100, 'the launch marker is missing');
  if (sessionId) assert.match(sessionId, /^[A-Za-z0-9._:-]{1,200}$/, 'a session id that can be put in a shell word');
  if (directory) assert.ok(directoryPattern.test(directory) && directory.startsWith('/'), 'only a directory of this test is matched');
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
  return 'bash -c ' + quote(lines.join('\n'));
}
export const parseProcesses = output => String(output).split('\n').filter(line => line.startsWith('PID ')).map(line => {
  const found = /^PID (\d+) cwd=(.*) :: (.*)$/.exec(line);
  return found ? { pid: Number(found[1]), cwd: found[2], command: found[3] } : { raw: line };
});
export const parseLeft = output => (String(output).match(/^LEFT(.*)$/m) || ['', ''])[1].trim();
export const parseRefused = output => (String(output).match(/^REFUSED.*$/m) || [''])[0];
export const listing = processes => processes.map(process => process.pid ? `${process.pid} cwd=${process.cwd} :: ${process.command.slice(0, 160)}` : process.raw).join('\n');

/** The Host connection profile of a real-host target, in the shape the runtime takes. */
export function profileFor(target) {
  return { id: 'real', name: target.name || target.host, host: target.host, user: target.user, port: target.port || 22, authMethod: target.authMethod || 'kerberos',
    keyPath: '', proxyJump: '', remoteRoot: target.remoteRoot || '~' };
}
// A permission each Agent can honour: its own policy where it has one, `default` where that is a mode of its own
// (Hermes asks before an edit), and plan otherwise — as tests/real-host-rebuild.test.mjs does.
export const permissionFor = agent => agent === 'traecli' || agent === 'pi' || agent === 'hermes' ? 'default' : 'plan';

// How long a Session may produce nothing while a step waits for it. Measured over four full runs on 2026-12-17: the
// longest step that did end took 24 s, and a turn that ended late on a loaded host 37 s at the ninetieth percentile;
// every step that never ended had a Session silent from its first seconds to the end of a limit of 240–600 s, and the
// waiting past the first minute and a half said nothing more.
export const SILENT_LIMIT_MS = 90000;
/** Waits until `read()` is truthy; fails the test when that is not reached in time — and, given the `session`, as soon as it has produced nothing for `silentMs`: an Agent that has gone silent does not end its turn. */
export async function settled(read, what, limitMs = 120000, { session = null, silentMs = SILENT_LIMIT_MS } = {}) {
  const end = Date.now() + limitMs;
  // Only a Session that counts its events can be watched for silence.
  let last = session?.eventSeq ?? null, since = Date.now();
  while (!read()) {
    const now = Date.now();
    if (now > end) assert.fail(what + ' was not reached in time');
    const seq = session ? session.eventSeq : null;
    if (seq !== last) { last = seq; since = now; }
    else if (last !== null && now - since > silentMs) assert.fail(what + ' was not reached in time: the Session has produced nothing for ' + Math.round((now - since) / 1000) + ' s');
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}
/** Awaits a turn's own promise — resolved when the turn ends — and fails first when the `session` has produced nothing for `silentMs`, as `settled` does for a wait. */
export async function ending(turn, session, what, { silentMs = SILENT_LIMIT_MS } = {}) {
  if (session?.eventSeq == null) return turn;
  let timer;
  const silent = new Promise((_, reject) => {
    let last = session.eventSeq, since = Date.now();
    timer = setInterval(() => {
      const now = Date.now();
      if (session.eventSeq !== last) { last = session.eventSeq; since = now; }
      else if (now - since > silentMs) reject(new Error(what + ' was not reached in time: the Session has produced nothing for ' + Math.round((now - since) / 1000) + ' s'));
    }, 1000);
  });
  try { return await Promise.race([turn, silent]); } finally { clearInterval(timer); }
}
/** Waits up to `limitMs` for `read()`; true when it was reached, false when the time passed. */
export async function reached(read, limitMs) {
  for (const end = Date.now() + limitMs; !read();) { if (Date.now() > end) return false; await new Promise(resolve => setTimeout(resolve, 200)); }
  return true;
}
export const said = events => events.filter(event => event.type === 'text').map(event => event.text).join('');
export const ofTypes = (events, types) => events.filter(event => types.includes(event.type));
/** An error as the Agent or the transport gave it, in a form that can be written down. */
export function describe(error) {
  const out = { name: error?.name || null, code: error?.code ?? null, message: String(error?.message ?? error) };
  for (const key of ['data', 'reason', 'titleStatus', 'outcome']) if (error?.[key] !== undefined) { try { out[key] = JSON.parse(JSON.stringify(error[key])); } catch { out[key] = String(error[key]); } }
  return out;
}
/**
 * Whether an error event of a journal is a failure of the Agent's model service — a rate limit, a transient error,
 * a request the service asks to have repeated — rather than of the Host or of the step. Known shapes: Pi's `429:
 * {"code":"ModelAccountTpmRateLimitExceeded"…}`, TRAE CLI's `Internal error` with the reason `Model Request failed.
 * Please try again later. (3003)`.
 */
export function modelFailure(event) {
  if (event?.type !== 'error') return false;
  const text = [event.message, event.reason, event.code, JSON.stringify(event.data ?? '')].join(' ');
  return /\b429\b|rate ?limit|too many requests|\btpm\b|overloaded|model request failed|please try again later|\b3003\b|modelaccount/i.test(text);
}
/** A journal of a Session, from its first event. */
export function journalOf(session) { const events = []; session.subscribe(event => events.push(event), { replay: true }); return events; }

/**
 * The Host side of one Agent's test: a directory of its own on the host, a command runner, the marks by which the
 * processes of the test are told from every other on the host, and the clean-up that ends them and removes the
 * directory. `agent` is fixed per kit: the launch mark names the Agent and the directory.
 */
export function realHostKit({ target, agent, prefix, directoryPattern, evidence }) {
  const profile = profileFor(target);
  const ssh = createSshExecutor();
  // A command on the host, over the same connection the plugin uses.
  const onHost = async (command, timeoutMs = 60000) => {
    const result = await ssh.run(profile, command, { timeoutMs });
    const out = result.stdout.replace(/\r\n/g, '\n');
    if (!result.ok) throw Object.assign(new Error('the command on the host failed: ' + (result.stderr || result.error || ('exit ' + result.exitCode)) + (out.trim() ? '\n' + out.trim() : '')), { stdout: out });
    return out;
  };
  const directories = [];
  let marker = '', sessionId = '';
  const kit = {
    profile, onHost, directories, ssh,
    get marker() { return marker; }, get sessionId() { return sessionId; },
    /** Makes a directory of this test on the host and makes it the working directory the processes are matched by. */
    async makeDirectory() {
      const directory = (await onHost('d=$(mktemp -d ~/' + prefix + 'XXXXXX) && cd "$d" && pwd -P')).trim();
      assert.match(directory, directoryPattern, 'the directory the test made on the host');
      directories.push(directory);
      return directory;
    },
    /** From the first start on, the launch of a Session names this test's directory: the processes of every Session of the test carry it. */
    mark(directory, id) {
      marker = Buffer.from(JSON.stringify(buildRemoteAcpLaunchSpec({ profile, agent, remotePath: directory }).payload)).toString('base64');
      sessionId = id || '';
    },
    /** The processes of this test on the host, as the script lists them. */
    async list(file) {
      const out = await onHost(remoteScript({ marker, sessionId, directory: directories[0] || '', directoryPattern }), 90000);
      if (file) writeFileSync(join(evidence, file), out);
      return { processes: parseProcesses(out), raw: out };
    },
    /** Watches up to `limitMs` whether the processes end by themselves; what is there at the end of it is reported. */
    async watch(limitMs) {
      const began = Date.now();
      let still = [];
      for (const end = began + limitMs; ; await new Promise(resolve => setTimeout(resolve, 2000))) {
        still = (await kit.list()).processes;
        if (!still.length || Date.now() > end) break;
      }
      return { watchedMs: Date.now() - began, goneAfterMs: still.length ? null : Date.now() - began, stillThere: still };
    },
    /** Ends what is left of the test on the host with SIGKILL and confirms nothing is left. */
    async endWhatIsThere(file) {
      const out = await onHost(remoteScript({ marker, sessionId, directory: directories[0] || '', directoryPattern, kill: true }), 90000);
      if (file) writeFileSync(join(evidence, file), out);
      return { processes: parseProcesses(out), left: parseLeft(out), refused: parseRefused(out) };
    },
    /** Removes every directory the test made, and only those, confirming each is gone. */
    async removeDirectories() {
      const removed = [];
      for (const directory of directories) {
        assert.ok(directoryPattern.test(directory) && directory.startsWith('/'), 'only a directory of this test is removed');
        await onHost(`rm -rf -- '${directory}'`);
        const state = (await onHost(`test -d '${directory}' && echo present || echo gone`)).trim();
        removed.push({ directory, state });
      }
      return removed;
    },
    shutdown() { ssh.shutdown(); },
  };
  return kit;
}

/**
 * Answers every permission request of a Session with its first allowing option, as a person would who is not the
 * subject of the test; what was asked is kept. A request the Host already resolved by itself is left alone.
 */
export function allowEveryPermission(session) {
  const asked = [];
  const stop = session.subscribe(event => {
    if (event.type !== 'permission' || event.autoResolved) return;
    asked.push(event);
    const allow = event.options.find(option => option.kind === 'allow_once') || event.options.find(option => option.kind === 'allow_always') || event.options.find(option => /allow/i.test(option.optionId));
    if (allow) session.permission({ requestId: event.requestId, optionId: allow.optionId }).catch(() => {});
  });
  return { asked, stop };
}

/** An answer to a form, from the form's own schema: the first choice offered, or a value of the field's type. */
export function answerFor(schema) {
  const content = {};
  for (const [name, property] of Object.entries(schema?.properties || {})) {
    const choices = property.enum || property.oneOf?.map(choice => choice.const);
    if (choices?.length) content[name] = choices[0];
    else if (property.type === 'boolean') content[name] = true;
    else if (property.type === 'number' || property.type === 'integer') content[name] = property.minimum ?? 1;
    else if (property.type === 'array') content[name] = [];
    else content[name] = 'teal';
  }
  return content;
}
