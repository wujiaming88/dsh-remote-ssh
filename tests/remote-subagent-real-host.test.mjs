// One-shot remote subagents on a real host: the real SSH command, remote bootstrap and ACP adapters for
// Claude Code, Codex and Pi. Opt in with DSH_REAL_HOST (the same JSON the other real-host tests use).
// It creates one temporary directory on the host, runs the delegations there, and removes that directory.
//   DSH_REAL_HOST='{"name":"devbox-krb","host":"...","user":"...","authMethod":"kerberos"}' \
//   node --test tests/remote-subagent-real-host.test.mjs
import test from 'node:test';
import { realHostTest, realHostKeys } from './helpers/real-host-lock.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRemoteSubagents, REMOTE_SUBAGENTS } from '../lib/remote-subagent.js';
import { normalizeRemoteSubagents, remoteSubagentDefaults } from '../lib/config.js';
import { createSshExecutor, quote } from '../lib/ssh.js';

const target = process.env.DSH_REAL_HOST ? JSON.parse(process.env.DSH_REAL_HOST) : null;

if (target) {
  // The real-host cases below hold the host one at a time (tests/helpers/real-host-lock.mjs).
  // Three Agents in one test: a lock for each, so that no test of one of them runs at the same time.
  const hostTest = realHostTest(test, { keys: realHostKeys('claude', 'codex', 'pi') });
  hostTest('on a real host: Claude Code, Codex and Pi each run a one-shot delegation through the remote subagent runner', { timeout: 360000 }, async t => {
    const profile = { id: 'real', name: target.name || target.host, host: target.host, user: target.user, port: target.port || 22,
      authMethod: target.authMethod || 'kerberos', keyPath: '', proxyJump: '', remoteRoot: target.remotePath || '~' };
    const ssh = createSshExecutor();
    const onHost = async command => {
      const result = await ssh.run(profile, command, { timeoutMs: 60000 });
      assert.equal(result.ok, true, result.error || result.stderr || ('exit ' + result.exitCode));
      return result.stdout.replace(/\r\n/g, '\n').trim();
    };
    const step = async (what, work) => {
      const began = Date.now();
      const timer = setTimeout(() => t.diagnostic('still waiting: ' + what), 30000);
      try { return await work(); }
      finally { clearTimeout(timer); t.diagnostic(`${what}: ${((Date.now() - began) / 1000).toFixed(1)} s`); }
    };
    const remoteDirectory = await step('making a temporary directory on the host', () => onHost('d=$(mktemp -d "$HOME/dsh-remote-subagent-tests.XXXXXX") && mkdir -p "$d/sub" && printf "The passcode is 4711.\\n" > "$d/note.txt" && printf "%s\\n" "$d"'));
    assert.match(remoteDirectory, /^\/.*\/dsh-remote-subagent-tests\.[A-Za-z0-9]+$/);
    const mirror = mkdtempSync(join(tmpdir(), 'remote-subagent-real-'));
    mkdirSync(join(mirror, 'sub'), { recursive: true });
    let settings = normalizeRemoteSubagents({ ...remoteSubagentDefaults(), claude: { enabled: true, permission: 'plan' }, codex: { enabled: false, permission: 'bypass' }, pi: { enabled: false } });
    const warnings = [];
    const configuration = {
      snapshot: () => ({ profiles: [profile], workspaces: [{ id: 'w1', profileId: 'real', title: target.name || 'real', remotePath: remoteDirectory, mirrorPath: mirror, shellWorkspaceId: '' }], remoteSubagents: settings }),
      subscribe: () => () => {},
    };
    const remote = createRemoteSubagents({ configuration, logger: { warn: (...args) => warnings.push(args.join(' ')) } });
    t.after(async () => {
      await remote.dispose().catch(() => {});
      if (remoteDirectory.includes('/dsh-remote-subagent-tests.')) await onHost(`rm -rf -- ${quote(remoteDirectory)}`).catch(error => t.diagnostic('the remote directory was not removed: ' + error.message));
      await ssh.shutdown?.();
      rmSync(mirror, { recursive: true, force: true });
    });
    const wait = async (started, what) => {
      let timer;
      try { return await Promise.race([started.result, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(what + ' did not finish in 150 s')), 150000); })]); }
      finally { clearTimeout(timer); }
    };
    const provider = remote.provider('claude');
    assert.equal(provider.name, REMOTE_SUBAGENTS.claude.provider);

    const plan = await step('the plan delegation (claude, read-only)', async () => {
      const started = await provider.start({ cwd: join(mirror, 'sub'), prompt: [{ type: 'text', text: 'Reply with exactly PONG and nothing else.' }], parent: {}, signal: new AbortController().signal });
      const result = await wait(started, 'the plan delegation');
      await started.dispose();
      return result;
    });
    assert.equal(plan.stopReason, 'completed', JSON.stringify(plan));
    assert.match(plan.output.map(block => block.text).join(''), /PONG/i);
    assert.equal(warnings.length, 0, warnings.join('\n'));

    settings = normalizeRemoteSubagents({ ...settings, claude: { enabled: true, permission: 'acceptEdits' } });
    const edited = await step('the acceptEdits delegation (claude, writes a file)', async () => {
      const started = await provider.start({ cwd: mirror, prompt: [{ type: 'text', text: 'Create a file named hello.txt in the current directory containing exactly hello-remote-subagent, then reply with exactly DONE.' }], parent: {}, signal: new AbortController().signal });
      const result = await wait(started, 'the acceptEdits delegation');
      await started.dispose();
      return result;
    });
    assert.equal(edited.stopReason, 'completed', JSON.stringify(edited));
    assert.match(edited.output.map(block => block.text).join(''), /DONE/i);
    assert.equal(await onHost(`cat ${quote(remoteDirectory + '/hello.txt')}`), 'hello-remote-subagent');
    assert.equal(warnings.length, 0, warnings.join('\n'));

    settings = normalizeRemoteSubagents({ ...settings, codex: { enabled: true, permission: 'bypass' }, pi: { enabled: true } });
    for (const [agent, label, mode] of [['codex', 'Codex', 'bypass'], ['pi', 'Pi', 'its own policy']]) {
      assert.equal(remote.provider(agent).name, REMOTE_SUBAGENTS[agent].provider);
      const result = await step(`the ${label} delegation (${agent}, ${mode})`, async () => {
        const started = await remote.provider(agent).start({ cwd: join(mirror, 'sub'), prompt: [{ type: 'text', text: 'Reply with exactly PONG and nothing else.' }], parent: {}, signal: new AbortController().signal });
        const value = await wait(started, `the ${label} delegation`);
        await started.dispose();
        return value;
      });
      assert.equal(result.stopReason, 'completed', `${label}: ${JSON.stringify(result)}`);
      assert.match(result.output.map(block => block.text).join(''), /PONG/i);
    }
    assert.equal(warnings.length, 0, warnings.join('\n'));
  });
}
