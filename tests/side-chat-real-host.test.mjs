import nodeTest from 'node:test';
import { realHostTest, realHostKeys } from './helpers/real-host-lock.mjs';
import { ending } from './helpers/real-host-agents.mjs';

// Every test here works on the real host and holds it while it runs (tests/helpers/real-host-lock.mjs).
// One Agent: its lock alone, so that another Agent's tests run at the same time.
const test = realHostTest(nodeTest, { keys: realHostKeys(process.env.DSH_REAL_AGENT || 'pi') });
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AcpStore, createAcpRuntime } from '../lib/acp.js';
import { SIDE_CHAT_RULES } from '../lib/side-chats.js';

// A side conversation on a real host, with nothing stood in: the plugin's own
// Session runtime, its ssh command, the adapter installed on the host and the
// Agent behind it. Opt in by naming the host, and the Agent to run there:
//   DSH_REAL_HOST='{"name":"h","host":"10.0.0.1","user":"me","authMethod":"kerberos","remotePath":"~"}' DSH_REAL_AGENT=pi \
//   node --test tests/side-chat-real-host.test.mjs
// It starts one conversation there, asks a second one beside it while the first
// is busy, and ends both. It writes nothing on the host.
const target = process.env.DSH_REAL_HOST ? JSON.parse(process.env.DSH_REAL_HOST) : null;
const agent = process.env.DSH_REAL_AGENT || 'pi';
// A permission each Agent can honour: its own policy where it has one, `default` where that is a mode of its
// own (Hermes asks before an edit), and plan otherwise.
const permission = agent === 'traecli' || agent === 'pi' || agent === 'hermes' ? 'default' : 'plan';
const options = target ? {} : { skip: 'needs DSH_REAL_HOST, and optionally DSH_REAL_AGENT' };
const settled = async (read, what, limitMs = 90000) => {
  const end = Date.now() + limitMs;
  while (!read()) { if (Date.now() > end) assert.fail(what + ' was not reached in time'); await new Promise(resolve => setTimeout(resolve, 200)); }
};
const said = (store, id) => store.readEvents(id, { tail: true, limit: 400 }).events.filter(event => event.type === 'text').map(event => event.text).join('');

test('on a real host: a side conversation is opened beside a busy conversation — beside Hermes once its turn has ended, it refusing while the conversation answers — knows what was said there, and ends when it is closed', options, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-side-chat-real-'));
  const profile = { id: 'real', name: target.name || target.host, host: target.host, user: target.user, port: target.port || 22, authMethod: target.authMethod || 'kerberos',
    keyPath: '', proxyJump: '', remoteRoot: target.remoteRoot || '~' };
  const runtime = createAcpRuntime({ store: new AcpStore({ storePath: join(dir, 'sessions.json') }), getProfile: async () => profile, startTimeoutMs: 180000 });
  const began = Date.now();
  try {
    const main = await runtime.create({ id: 'main', profile, agent, remotePath: profile.remoteRoot, permission });
    const codeword = 'VELVET-' + Math.random().toString(16).slice(2, 8).toUpperCase();
    await ending(main.prompt('Remember this codeword for later: ' + codeword + '. Reply with exactly the word: stored.'), main, 'the codeword being stored');
    assert.match(said(runtime.store, main.id), /stored/i);

    // The main conversation is kept busy, as it is when a side question is most useful.
    const busy = main.prompt('Count from 1 to 20000, one number on each line, and write nothing else.').catch(() => {});
    await settled(() => main.busy, 'the main conversation being in a turn');

    // Hermes refuses to fork a conversation that is answering (session_busy), and the page says so in its own words
    // (side.failed.busy): beside Hermes a side chat is opened once the main conversation's turn has ended.
    if (agent === 'hermes') {
      await assert.rejects(runtime.sideChats.open({ sourceId: main.id }), error => error?.reason === 'session_busy' || /session_busy/.test(String(error?.message)));
      assert.equal(main.busy, true, 'the refusal left the main conversation in its turn');
      await main.cancel(); await busy;
    }

    const opened = Date.now();
    const side = await runtime.sideChats.open({ sourceId: main.id });
    const forkMs = Date.now() - opened;
    assert.equal(side.side.sourceSessionId, main.sessionId);
    if (agent !== 'hermes') assert.equal(main.busy, true, 'the main conversation was not interrupted by the side conversation being opened');
    // A fork begins with the permission mode of the main conversation. Measured for Codex, Claude Code and TRAE on one host,
    // each after the main conversation was switched to a mode that is not the adapter's first; Pi reports no modes at all.
    const modeOf = session => session.config?.modes?.currentModeId ?? null;
    assert.equal(modeOf(side), modeOf(main), 'the side conversation has the permission mode of the main one');
    assert.equal(side.config?.models?.currentValue ?? null, main.config?.models?.currentValue ?? null, 'and its model');
    // What the panel shows before a side chat exists is the main conversation's own report: it holds what the composer's seats need.
    const inherited = runtime.sideChats.inherited(main.id);
    assert.equal(inherited.modes?.currentModeId ?? null, modeOf(main));
    assert.equal(inherited.models?.currentValue ?? null, main.config?.models?.currentValue ?? null);
    process.stdout.write(`  before a side chat starts, its composer can show ${inherited.modes?.availableModes.length ?? 0} permission modes and ${inherited.models?.options.length ?? 0} models\n`);

    await ending(side.prompt('What codeword did I ask you to remember earlier in this conversation? Reply with only the codeword, nothing else.', { preamble: runtime.sideChats.preamble(side) }), side, 'the side conversation answering');
    const answer = said(runtime.store, side.id);
    assert.ok(answer.includes(codeword), 'the side conversation knew what was said in the main one; it answered: ' + answer.slice(0, 200));
    assert.equal(runtime.sideChats.preamble(side), '', 'the standing instructions went with its first message only');
    const userMessages = runtime.store.readEvents(side.id, { tail: true, limit: 400 }).events.filter(event => event.type === 'user_message').map(event => event.text);
    assert.deepEqual(userMessages, ['What codeword did I ask you to remember earlier in this conversation? Reply with only the codeword, nothing else.'], 'the instructions are not recorded as the user\'s words');
    assert.equal(SIDE_CHAT_RULES.length > 0, true);

    await main.cancel();
    await busy;

    // Released — as it is when its panel leaves the screen — no process of the side conversation is left on the host;
    // what was said stays, and asking for it again resumes it with its memory of the conversation.
    const released = await runtime.sideChats.release(side.id);
    assert.equal(released.running, false);
    assert.equal(runtime.get(side.id), null, 'no process of the side conversation is left on the host');
    assert.equal(runtime.store.get(side.id).sessionId, side.sessionId, 'its record is kept');
    const backAt = Date.now();
    const back = await runtime.sideChats.ensure(side.id);
    const resumeMs = Date.now() - backAt;
    assert.equal(back.id, side.id);
    await ending(back.prompt('Once more: reply with only the codeword you gave a moment ago in this conversation, nothing else.'), back, 'the main conversation answering again');
    const again = said(runtime.store, back.id);
    assert.ok(again.includes(codeword), 'the side conversation went on as it was; it answered: ' + again.slice(0, 200));
    process.stdout.write(`  released with no process left on the host, resumed in ${resumeMs} ms, and it remembered the conversation\n`);

    // Ended — as it is when its tab is closed — no process of the side conversation is left on the host,
    // and nothing of it is kept here.
    const ended = await runtime.sideChats.end(side.id);
    assert.equal(ended.ended, true);
    assert.equal(runtime.get(side.id), null);
    assert.equal(runtime.store.get(side.id), null, 'nothing of it is kept: no record');
    process.stdout.write(`\n  ${agent} on ${profile.host}: opened beside a busy conversation in ${forkMs} ms; mode ${modeOf(side) ?? 'none reported'}; answered with the codeword; whole test ${Date.now() - began} ms\n`);
  } finally {
    await runtime.shutdown();
    assert.equal(dir.startsWith(join(tmpdir(), 'dsh-side-chat-real-')), true);
    rmSync(dir, { recursive: true, force: true });
  }
});
