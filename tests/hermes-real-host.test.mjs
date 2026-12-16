// Hermes on a real host, with nothing stood in: the plugin's own Session runtime, its ssh command, the
// remote bootstrap and Hermes behind it. Opt in by naming the host, and the Agent:
//   DSH_REAL_HOST='{"name":"devbox-krb","host":"10.37.91.120","user":"wujiaming.ai","authMethod":"kerberos","remotePath":"~"}' DSH_REAL_AGENT=hermes \
//   node --test tests/hermes-real-host.test.mjs
// It makes one directory of its own on the host, runs every Session there, and removes the directory at
// the end. What it leaves behind is Hermes' own: its record of these Sessions in its session store, and the
// background service it starts for them, which retires by itself after about eleven minutes. Nothing of it
// is stopped here. What each Session recorded is written to a directory of this machine, named in the output.
import nodeTest from 'node:test';
import { realHostTest, realHostKeys } from './helpers/real-host-lock.mjs';

// Every test here works on the real host and holds it while it runs (tests/helpers/real-host-lock.mjs).
// Hermes alone: its lock alone, so that another Agent's tests run at the same time.
const test = realHostTest(nodeTest, { keys: realHostKeys('hermes') });
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSshExecutor } from '../lib/ssh.js';
import { AcpStore, createAcpRuntime } from '../lib/acp.js';

const target = process.env.DSH_REAL_HOST ? JSON.parse(process.env.DSH_REAL_HOST) : null;
// Only when the Agent named is Hermes; with another Agent named, or none, nothing of this file runs.
const asked = process.env.DSH_REAL_AGENT === 'hermes';
// A 256 by 256 picture: a red disc on a white ground.
const RED_DISC = 'iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAIAAADTED8xAAAFfUlEQVR42u3dQU4cQRBE0ZK4GTfjZtxsPNLICy+MwUxXJ/1fKJbIBpM/M7KqwOtGFNbyT0AAIAIAEQCIAEAEACIAEAGACABEACACABEAiABABAAiABABgAgARAAgAgARAIgAQAQAIgAQAYAIAEQAIAJARO/vt7e3T/n+kQSAH1/lr6+3l5cn+P7nYAMA0yv+KbX+eeMBAKfplIr/DA8EgGM7/bNSzXF+5CWTAQDPrPvhRf/BWEACAHJ1jwQAfCvfz88530lHBIDrt3wDAQBfKP2rtvx/DgQYpAHIlj4M6gAofRhEAVD6MOgCoPQ/iQEALni4qbK/elIEgItkHtX83w4koksDIPNIRFEANH6joAuAxm8URAHQ+I2CLgCOehwQdQEQe8ShKABijzjUBUD1Y6ALgNBvJegCIPRbCboAqH4MdAFQ/RjoAqD6MdAFQPVjoAuA6sdAFwDVj4EuAKofA10AVD8GugCofgx0AfDSwVuJLgBeuXkz1wVA9WMgDYByuaQBYPG1EAPA4mshBoDobxkAgOhvGQCA6G8ZAIDwIwilAVAQglAXAOFHEOoCIPwIQmkAFIEg1AXAtReffTW2tH8uD4HzALD78oBt+CQA7L48Yxte2j+Xh8DS/rk8BJb2z+UhsLR/Lg+Bpf1zeQgs7Z/LQ2Bp/1weAkv75/IQ2AiAlz8873XQRgB8a3ne66Cl/XN5COwCwPrLI1fhLQBYf3nqKrzkHy6noGX95fIqvOQfLqegJf9wOQUt+YfLKWjJP1xOQUv+4XIKOhgA9188+0ZsWQC4vAYs+YfLKQgADAD5h6spCAAMADcAXL0NWBYALq8BAGAAWAC4ugYAgAFgA+bqHrwsAFxeAwDAAAAAA8AraA6+i16OgLh8EAQABgAAGAAAYAC4BePWXdgBADgD5Z9zEgoABgAAGAAAYAAAgAEAAAYAABgAAGAAAIABAAAGAAAYAABgAACAAeA1KHsN6ucB2M8DAIABAAAGAAAYAH4vED/ZP+z3AjkJ5Z9wBgoABgAAGADuwjh4C3bzP8Rw+QgIAAyAg2QN4PELAAAYAAfJHszjN+AjAbAG8PgFAAAMgONkDeDZCwAAGACHyvePB+ef4wHwLppHvoLeBYAUxIPzz/EAuA3gqTcAWwCwBvDgBWALAFIQT80/WwCQgnhq/tkCgBTEU/PPLgCkIB6Zf3YBIAXxyPyzCwA3Yjzs/ms7AFIQz8s/GwGwCvOw9Xc7AIYAD2v/ewGwCvOk9Xc7AFZhnrT+ngGAIcCT2v92AAwBntT+zwDAEOAx7f8MAAwBHtP+TwLAEOAZ7f8kAAwBntH+zwPAEOAB7f88AAwBHtD+TwXA6yDe/vJnGABeB/Helz/DADAE+GydDYBt2O6bBsA2bPetAyAICT91AAQh4ScNgCAk/NQBEISEnzoAgpDwkwbA1ZhrrzoAlgHRvw6AZUD0rwNgGRD90wBgQPXXAbAQW3zrAFiILb51ADCg+usAYED11wHAgOqvA4AB1V8HAAOqvw4ABlR/HQAMqP46ABhQ/XUAMKD66wB4K+GlQx2AmzdzXrnFAcCA6q8DYCUQ+gFgJRD68wCIQ2JPHQBxSOwBgFGg8ecBMAo0fgAYBRp/HgAHRI56ACARyTwA+J2IYPBB6QcyTxsAGCh9AMBA6QMgj0G+9AHwJwadk6L7V6r0AfDXA9OrDoT715U53ASAgaDlAyBOgroHwJNJmJ+OHjlH3QPg2D1h2lh4fEoEgHMmw34eHn+pTg+AoTw8MS89Uo2KB8B12PjYqhwARAAgAgARAIgAQAQAIgAQAYAIAEQAIAIAEQCIAEAEACIAEAGACABEACACABEAiABABAACABEAiABABAAiABABgOjy+gXirH5+5e2wXAAAAABJRU5ErkJggg==';
const permission = 'default';
const settled = async (read, what, limitMs = 120000) => {
  const end = Date.now() + limitMs;
  while (!read()) { if (Date.now() > end) assert.fail(what + ' was not reached in time'); await new Promise(resolve => setTimeout(resolve, 200)); }
};

if (!target) {
  test('Hermes on a real host: skipped — name the host with DSH_REAL_HOST and the Agent with DSH_REAL_AGENT=hermes to run it', { skip: true }, () => {});
} else if (asked) {
  test('Hermes on a real host: from its handshake to a resumed Session, through the plugin', { timeout: 900000 }, async t => {
    const evidence = mkdtempSync(join(tmpdir(), 'dsh-hermes-real-host-'));
    const local = mkdtempSync(join(tmpdir(), 'dsh-hermes-real-store-'));
    const profile = { id: 'real', name: target.name || target.host, host: target.host, user: target.user, port: target.port || 22, authMethod: target.authMethod || 'kerberos',
      keyPath: '', proxyJump: '', remoteRoot: target.remoteRoot || '~' };
    const ssh = createSshExecutor();
    // A command on the host, over the same connection the plugin uses.
    const onHost = async command => {
      const result = await ssh.run(profile, command, { timeoutMs: 60000 });
      assert.equal(result.ok, true, result.stderr || result.error || ('exit ' + result.exitCode));
      return result.stdout.replace(/\r\n/g, '\n');
    };
    const storePath = join(local, 'sessions.json');
    let runtime = null, remoteDirectory = '';
    const open = async () => createAcpRuntime({ store: new AcpStore({ storePath }), getProfile: async () => profile });
    // What a Session recorded, from its first event: the Host's own journal of the Session.
    const journal = session => { const events = []; session.subscribe(event => events.push(event), { replay: true }); return events; };
    const said = events => events.filter(event => event.type === 'text').map(event => event.text).join('');
    const ofTypes = (events, types) => events.filter(event => types.includes(event.type));
    // One Session runs every step, so each starts from a Session that is idle and leaves one for the next:
    // a turn still running after a step failed is cancelled, as a person would stop it.
    const idle = async () => {
      if (main.status === 'prompting') await main.cancel().catch(() => {});
      await settled(() => main.status === 'ready' || main.status === 'error', 'the Session being idle', 90000);
      assert.equal(main.status, 'ready', 'the Session takes the next message');
    };
    const turnTest = (name, options, body) => t.test(name, options, async () => {
      await idle();
      try { return await body(); } catch (error) { await idle().catch(() => {}); throw error; }
    });
    const step = async (what, work) => { const began = Date.now(); const timer = setTimeout(() => t.diagnostic('still waiting: ' + what), 40000); try { return await work(); } finally { clearTimeout(timer); t.diagnostic(what + ': ' + ((Date.now() - began) / 1000).toFixed(1) + ' s'); } };
    t.after(async () => {
      await runtime?.shutdown().catch(() => {});
      // Only the directory this test made is removed, and only when it is the one it made.
      if (remoteDirectory && remoteDirectory.includes('/dsh-hermes-real.') && remoteDirectory.startsWith('/')) await onHost(`rm -rf -- '${remoteDirectory}'`).catch(error => t.diagnostic('the directory was not removed: ' + error.message));
      rmSync(local, { recursive: true, force: true });
      t.diagnostic('what the Sessions recorded is in ' + evidence);
    });
    remoteDirectory = (await step('making a directory on the host', () => onHost('d=$(mktemp -d ~/dsh-hermes-real.XXXXXX) && cd "$d" && printf "The passcode is 4711.\\n" > note.txt && pwd'))).trim();
    assert.match(remoteDirectory, /\/dsh-hermes-real\.[A-Za-z0-9]+$/);
    runtime = await open();

    let main;
    await t.test('the handshake and the capabilities', { timeout: 240000 }, async () => {
      main = await step('starting the Session (initialize and session/new)', () => runtime.create({ id: 'main', profile, agent: 'hermes', remotePath: remoteDirectory, permission }));
      main.record = journal(main);
      assert.equal(main.status, 'ready'); assert.equal(main.agent, 'hermes'); assert.equal(main.def.label, 'Hermes');
      assert.match(main.sessionId, /^local-[a-f0-9]{64}$/);
      // What Hermes said of itself, and nothing more.
      assert.deepEqual(main.capabilities.promptCapabilities, { image: true });
      assert.equal(main.capabilities.steering.supported, false);
      for (const action of ['fork', 'list', 'resume']) assert.equal(typeof main.capabilities.agentCapabilities.sessionCapabilities[action], 'object', action);
      assert.equal(main.capabilities.agentCapabilities.sessionCapabilities.title, undefined);
      assert.equal(main.initialize.agentInfo.name, 'hermes-agent');
      // The modes are the three Hermes advertised, with its own words for them; its default permission is one of them.
      assert.deepEqual(main.config.modes.availableModes.map(mode => [mode.id, mode.description]), [
        ['default', 'Ask before edits.'], ['accept_edits', 'Auto-allow workspace and temp-dir edits; still asks for sensitive paths.'], ['dont_ask', 'Auto-allow file edits for this session except sensitive paths.']]);
      assert.equal(main.permissionMode, 'default'); assert.equal(main.permissionStatus.applied, true); assert.equal(main.permissionStatus.modeId, 'default');
      // Only the models and the reasoning efforts Hermes advertised are offered.
      assert.ok(main.config.models.options.length >= 1); assert.equal(main.config.reasoning.configId, 'reasoning_effort'); assert.ok(main.config.reasoning.options.length >= 2);
      t.diagnostic(`Hermes ${main.initialize.agentInfo.version} offered ${main.config.models.options.length} models and ${main.config.reasoning.options.length} reasoning efforts; ${main.commands.length} commands`);
    });

    const codeword = 'VELVET-' + Math.random().toString(16).slice(2, 8).toUpperCase();
    await turnTest('a new Session answers a prompt with text, thoughts and usage', { timeout: 240000 }, async () => {
      const from = main.record.length;
      await main.prompt(`Remember this codeword for later: ${codeword}. Then tell me what 17 times 23 is. Reply with the codeword and the result only, in one line.`);
      const turn = main.record.slice(from);
      const answer = said(turn);
      assert.ok(answer.includes(codeword) && /391/.test(answer), 'the codeword and the result; it answered: ' + answer.slice(0, 200));
      assert.ok(ofTypes(turn, ['thought']).length >= 1, 'the thoughts it reported');
      const stop = turn.find(event => event.type === 'stop');
      assert.equal(stop.stopReason, 'end_turn'); assert.ok(stop.response.usage.inputTokens > 0, 'the tokens of the turn');
      assert.deepEqual([turn[0].agent, turn[0].agentLabel], ['hermes', 'Hermes']);
    });

    await turnTest('an image reaches Hermes as an image block, and the turn is answered', { timeout: 400000 }, async () => {
      const from = main.record.length;
      const turn = main.prompt('What colour is the large disc in this picture? Answer with the colour only.', { attachments: [{ type: 'image', mimeType: 'image/png', data: RED_DISC }] });
      await settled(() => ofTypes(main.record.slice(from), ['user_message']).length === 1, 'the message being recorded');
      const sent = main.record.slice(from).find(event => event.type === 'user_message');
      assert.deepEqual(sent.attachments.map(attachment => [attachment.type, attachment.mimeType]), [['image', 'image/png']], 'sent as a picture, as the Host sends one');
      await turn;
      const events = main.record.slice(from);
      assert.equal(events.find(event => event.type === 'stop').stopReason, 'end_turn');
      assert.equal(events.some(event => event.type === 'error'), false);
      // What Hermes made of the picture is its own: on this host its model does not see the picture itself and calls a
      // vision tool for it, so what it answered is reported with the run, not asserted.
      const answer = said(events).trim();
      t.diagnostic(`for the picture Hermes called: ${ofTypes(events, ['tool_call']).map(event => (event.title || '').split(':')[0]).join(', ') || 'no tool'}; it answered: ${JSON.stringify(answer.slice(0, 200))}`);
      assert.ok(answer.length > 0, 'an answer was given');
    });

    await turnTest('the modes offered are three, and the Session switches between two of them', { timeout: 120000 }, async () => {
      const toAccept = await main.setMode('acceptEdits');
      assert.equal(toAccept.modeId, 'accept_edits'); assert.equal(main.permissionMode, 'acceptEdits'); assert.equal(main.permissionStatus.applied, true);
      await settled(() => main.config.modes.currentModeId === 'accept_edits', 'the mode as Hermes reports it', 60000);
      const back = await main.setMode('default');
      assert.equal(back.modeId, 'default'); assert.equal(main.permissionMode, 'default');
      await assert.rejects(main.setMode('plan'), { code: 'mode_unsupported' });
    });

    await turnTest('a file edit asks the person first; allowed once, the edit is made and its call completes', { timeout: 240000 }, async () => {
      const from = main.record.length;
      const turn = main.prompt('Create a file named hermes-real-probe.txt in the current working directory containing the word probe, then tell me its name.');
      await settled(() => main.record.slice(from).some(event => event.type === 'permission'), 'the request to approve the edit');
      const asked = main.record.slice(from).find(event => event.type === 'permission');
      assert.deepEqual(asked.options.map(option => [option.optionId, option.kind]), [['allow_once', 'allow_once'], ['deny', 'reject_once']]);
      assert.equal(main.permissionMode, 'default');
      await main.permission({ requestId: asked.requestId, optionId: 'allow_once' });
      await turn;
      const events = main.record.slice(from);
      assert.ok(events.some(event => event.type === 'tool_call' && event.kind === 'edit'), 'the edit was announced as a call');
      assert.ok(events.some(event => event.type === 'tool_call_update' && event.status === 'completed'), 'the call of the edit was completed');
      assert.equal(events.find(event => event.type === 'permission_resolved').optionId, 'allow_once');
      assert.equal(events.find(event => event.type === 'stop').stopReason, 'end_turn');
      // The word is in the file; whether Hermes ended it with a newline is its own.
      assert.equal((await onHost(`cat '${remoteDirectory}/hermes-real-probe.txt'`)).trim(), 'probe');
    });

    await turnTest('a cancelled turn ends as cancelled', { timeout: 240000 }, async () => {
      const from = main.record.length;
      const turn = main.prompt('List 60 animal names, one per line, each followed by a short sentence about it.').catch(error => error);
      await settled(() => ofTypes(main.record.slice(from), ['thought', 'text']).length >= 1, 'the turn having begun to answer');
      const cancelled = await main.cancel();
      assert.equal(cancelled.sent, true);
      const result = await turn;
      assert.equal(result.stopReason, 'cancelled');
      assert.equal(main.record.slice(from).find(event => event.type === 'stop').stopReason, 'cancelled');
      assert.equal(main.status, 'ready');
    });

    await turnTest('a message for a running turn waits in the queue, and is sent after that turn', { timeout: 240000 }, async () => {
      const from = main.record.length;
      const first = main.prompt('Count from 1 to 40, one number on each line, and write nothing else.');
      await settled(() => main.status === 'prompting', 'the first turn running');
      const receipt = await main.queue('Reply with exactly the word QUEUED and nothing else.', { requestId: 'real-host-queued-1' });
      assert.equal(receipt.outcome, 'queued'); assert.equal(receipt.delivery, 'queued');
      // Hermes has no method to take a message into a running turn: the message stays in the queue, for the reason the queue gives.
      await assert.rejects(main.promoteQueued('real-host-queued-1'), { code: 'steering_unsupported', message: 'Adapter does not advertise native steering' });
      assert.deepEqual(main.queuedMessages().map(message => message.text), ['Reply with exactly the word QUEUED and nothing else.']);
      await first;
      await settled(() => main.record.slice(from).filter(event => event.type === 'turn_start').length === 2, 'the queued message being sent as a turn of its own');
      const second = main.record.slice(from).filter(event => event.type === 'user_message')[1];
      assert.equal(second.delivery, 'queued');
      await settled(() => main.status === 'ready', 'the second turn ending');
      assert.match(said(main.record.slice(from)), /QUEUED/);
      assert.equal(main.record.slice(from).filter(event => event.type === 'steering_result').length, 0);
    });

    await turnTest('a remote file is never sent as a resource block: by its path it is refused, and as text its content goes as text', { timeout: 240000 }, async () => {
      const before = main.record.length;
      // Read on the host, this would be a resource block. Hermes reports no embeddedContext, so nothing is sent for it.
      await assert.rejects(main.prompt('What is the passcode in the attached file?', { attachments: [{ name: 'note.txt', mimeType: 'text/plain', text: 'The passcode is 4711.\n' }] }),
        { code: 'attachment_unsupported', message: 'Adapter does not support attachment type: resource' });
      await assert.rejects(main.prompt('What is the passcode in the attached file?', { attachments: [{ uri: 'file://' + remoteDirectory + '/note.txt', name: 'note.txt', mimeType: 'text/plain' }] }),
        { code: 'attachment_unsupported', message: 'Adapter does not support attachment type: resource_link' });
      assert.equal(main.record.length, before, 'nothing was recorded, and so nothing was sent');
      // The file's content as a text attachment: a text block, with no address for Hermes to look up on the disk.
      const from = main.record.length;
      await main.prompt('What is the passcode in the attached file? Answer with the number only.', { attachments: [{ type: 'text', name: 'note.txt', mimeType: 'text/plain', text: 'The passcode is 4711.\n' }] });
      const turn = main.record.slice(from);
      assert.deepEqual(turn.find(event => event.type === 'user_message').content.map(block => block.type), ['text', 'text']);
      assert.match(said(turn), /4711/);
      assert.deepEqual(ofTypes(turn, ['tool_call']), [], 'the content came as text: nothing was looked up on the disk');
    });

    await turnTest('a turn that fails with a request error ends with its reason, and the Session can be used again', { timeout: 240000 }, async () => {
      // Hermes takes a model that does not exist as set, and fails every turn after it with a request error.
      // The Host never sends such a model (it refuses one the Agent did not advertise), so it is set here through
      // the Host's own transport, to bring that failure about.
      const model = main.config.model;
      await main.controller.setConfig('model', 'no-such-model-xyz');
      try {
        const from = main.record.length;
        await assert.rejects(main.prompt('Reply with the word NEVER.'), /Internal error/);
        const events = main.record.slice(from);
        const failure = events.find(event => event.type === 'error');
        assert.deepEqual([failure.code, failure.message, failure.fatal], [-32603, 'Internal error', false]);
        assert.equal(events.find(event => event.type === 'stop').stopReason, 'error');
        assert.equal(main.status, 'ready', 'the Session takes the next message');
      } finally { await main.setConfig('model', model); }
      await settled(() => main.config.model === model, 'the model as it was');
      const from = main.record.length;
      await main.prompt('Reply with exactly the word RECOVERED.');
      assert.match(said(main.record.slice(from)), /RECOVERED/);
    });

    await t.test('no cost is reported anywhere: Hermes reports tokens, and no money', () => {
      const usage = ofTypes(main.record, ['usage']);
      assert.ok(usage.length >= 1, 'usage was reported');
      for (const event of usage) assert.equal(event.cost, null);
      for (const event of ofTypes(main.record, ['stop'])) if (event.response) assert.equal(Object.hasOwn(event.response, 'cost'), false);
      assert.equal(JSON.stringify(main.record).includes('"cost":{"amount"'), false);
    });

    await t.test('a side conversation cannot be opened beside a conversation that is in a turn: Hermes refuses the fork, and says why', { timeout: 300000 }, async () => {
      await idle();
      const from = main.record.length;
      const busy = main.prompt('Count from 1 to 400, one number on each line, and write nothing else.');
      // The fork is asked for only once the conversation is answering, so that it is certainly in its turn.
      await settled(() => main.status === 'prompting' && ofTypes(main.record.slice(from), ['text', 'thought']).length >= 3, 'the main conversation answering');
      // Measured on the three hosts: Hermes answers the fork of a conversation that is in a turn with an error whose
      // reason is `session_busy`. Nothing is sent to the busy conversation, and no side conversation is kept.
      await assert.rejects(runtime.sideChats.open({ sourceId: main.id }), error => error.code === -32603 && /Internal error · session_busy/.test(error.message));
      assert.equal(runtime.store.list({ side: true }).filter(record => record.side?.sourceId === main.id).length, 0, 'no side conversation was kept');
      assert.equal(main.status, 'prompting', 'the main conversation was not interrupted');
      assert.equal(main.record.slice(from).filter(event => event.type === 'stop').length, 0, 'its turn had not been ended');
      await main.cancel();
      assert.equal((await busy).stopReason, 'cancelled');
    });

    let side = null;
    await t.test('a side conversation is opened beside the main one, as the plugin forks a Session', { timeout: 300000 }, async () => {
      side = await runtime.sideChats.open({ sourceId: main.id });
      side.record = journal(side);
      assert.equal(side.side.sourceSessionId, main.sessionId); assert.notEqual(side.sessionId, main.sessionId);
      assert.equal(side.config?.models?.currentValue ?? null, main.config?.models?.currentValue ?? null, 'the model of the main conversation');
      assert.equal(side.permissionMode, main.permissionMode, 'the permission of the main conversation');
      await side.prompt('What codeword did I ask you to remember earlier in this conversation? Reply with only the codeword, nothing else.', { preamble: runtime.sideChats.preamble(side) });
      const answer = said(side.record);
      assert.ok(answer.includes(codeword), 'the side conversation knew what was said in the main one; it answered: ' + answer.slice(0, 200));
      assert.equal((await runtime.sideChats.end(side.id)).ended, true);
      writeFileSync(join(evidence, 'side-events.ndjson'), side.record.map(event => JSON.stringify(event)).join('\n') + '\n');
    });

    await t.test('the Session is resumed through the plugin for its existing record, and remembers its earlier answer', { timeout: 300000 }, async () => {
      const store = runtime.store, id = main.id, sessionId = main.sessionId;
      writeFileSync(join(evidence, 'main-events.ndjson'), main.record.map(event => JSON.stringify(event)).join('\n') + '\n');
      // The Host lets go of the Session without ending it on the host.
      await runtime.shutdown();
      // A new owner for the existing record: it resumes the Session Hermes still holds, instead of making a new one.
      runtime = await open();
      const at = Date.now();
      const resumed = await runtime.resume(id, {});
      t.diagnostic('resumed in ' + ((Date.now() - at) / 1000).toFixed(1) + ' s');
      assert.equal(resumed.sessionId, sessionId); assert.equal(resumed.status, 'ready');
      assert.equal(runtime.store.get(id).sessionId, sessionId);
      const events = journal(resumed);
      await resumed.prompt('What codeword did I ask you to remember earlier in this conversation? Reply with only the codeword, nothing else.');
      assert.ok(said(events).includes(codeword), 'the resumed Session remembered; it answered: ' + said(events).slice(0, 200));
      writeFileSync(join(evidence, 'resumed-events.ndjson'), events.map(event => JSON.stringify(event)).join('\n') + '\n');
      assert.equal(runtime.get(id).agent, 'hermes');
    });

    await t.test('no process of this test is left on the host', { timeout: 120000 }, async () => {
      await runtime.shutdown().catch(() => {});
      runtime = null;
      // Hermes' own background service retires by itself and is left alone; only the processes started for these
      // Sessions are looked for, and none may remain.
      let left = '';
      for (const end = Date.now() + 30000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 2000))) {
        left = await onHost("pgrep -af 'hermes acp' | grep -v pgrep; true");
        if (!left.trim()) break;
      }
      assert.equal(left.trim(), '', 'a process started for these Sessions is still running');
      const own = await onHost("pgrep -af 'hermes' | grep -v pgrep | cut -c1-200; true");
      t.diagnostic('processes of Hermes on the host afterwards (its own service, if any, retires by itself):\n' + (own.trim() || '(none)'));
      // The directory this test made is removed here, where it can be seen to be gone.
      assert.ok(remoteDirectory.includes('/dsh-hermes-real.') && remoteDirectory.startsWith('/'));
      await onHost(`rm -rf -- '${remoteDirectory}'`);
      assert.equal(await onHost(`test -d '${remoteDirectory}' && echo present || echo gone`), 'gone\n');
    });
  });
}
