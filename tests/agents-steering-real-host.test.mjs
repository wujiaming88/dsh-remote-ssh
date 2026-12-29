// Each Agent on a real host, asked how it behaves where Agents differ — with nothing stood in: the plugin's own
// Session runtime and ssh command, the remote bootstrap and the Agent behind it. Opt in by naming the host and the
// Agents:
//   DSH_REAL_HOST='{"id":"devbox","host":"10.0.0.1","user":"me","authMethod":"kerberos","remoteRoot":"~"}' \
//   DSH_REAL_AGENTS=claude,codex,pi,traecli,hermes node --test tests/agents-steering-real-host.test.mjs   (every Agent; Claude and Codex when it is not set)
// For each Agent named, one test runs, in subtests: what the Agent declares at its handshake (steering, session
// actions, prompt content); a message queued while a tool runs — injected into the running turn at the Host's tool
// boundary, or kept for a turn of its own; explicit steering while a tool runs (steer(), promoteQueued()) and the
// content the Host refuses for it by its written rule; a cancelled turn; a title; a form, if the Agent asks one; and
// last — because content an Agent takes at the protocol level may still fail its model, and a Session whose history
// holds such content may refuse every later turn (measured for TRAE CLI) — every kind of content, one in a turn of
// its own: what the Host admits and sends, what it refuses, and what the Agent itself answers to the same content
// sent past the rule. What each step found is written to a directory of this machine, named in the output. On the
// host the test makes one directory of its own per Agent, works only there, and removes it at the end; the
// processes it started are looked for by that directory, listed, ended and confirmed gone. It ends no other
// process. Without DSH_REAL_HOST no test is registered.
import nodeTest from 'node:test';
import { realHostTest, realHostKeys } from './helpers/real-host-lock.mjs';

// Every test here works on the real host and holds it while it runs (tests/helpers/real-host-lock.mjs).
const test = realHostTest(nodeTest);
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACP_AGENTS, AcpStore, createAcpRuntime } from '../lib/acp.js';
import { supportsSessionAction } from '../lib/acp-transport.js';
import { prepareSteeringPrompt } from '../lib/acp-steering.js';
import { realHostKit, permissionFor, settled, said, ofTypes, describe, journalOf, allowEveryPermission, answerFor, listing, modelFailure } from './helpers/real-host-agents.mjs';

const target = process.env.DSH_REAL_HOST ? JSON.parse(process.env.DSH_REAL_HOST) : null;
// The Agents to ask, comma-separated: Claude and Codex when DSH_REAL_AGENTS is not set (AGENTS.md), and every Agent
// named. Tests of different Agents hold different locks and run at once (tests/helpers/real-host-lock.mjs).
const agents = (process.env.DSH_REAL_AGENTS || 'claude,codex').split(',').map(name => name.trim()).filter(Boolean);
const DIRECTORY_PREFIX = 'dsh-agents-steering.';
const DIRECTORY_PATTERN = /\/dsh-agents-steering\.[A-Za-z0-9]+$/;
const START_LIMIT_MS = 240000, PROMPT_LIMIT_MS = 240000;
// The permission each Session starts with. Claude Code in plan mode will not run a command that changes nothing
// without a long deliberation (measured: 50 s and 150 s of thought before its first tool call, or none), so it
// starts in acceptEdits here and asks before the command, which the test answers. The others start as
// tests/real-host-rebuild.test.mjs starts them.
const steeringPermission = agent => agent === 'claude' ? 'acceptEdits' : permissionFor(agent);
// What the design note (notes/remote-architecture-impl/04-agent-matrix.md §2) predicted, replaced by what was
// measured on the host (06-agent-matrix-evidence.md §3) wherever the two differ. `steering` is
// `_meta.steering.supported`; `priorities` is the list beside it (the Claude adapter is patched to declare `now`
// and `later`; Pi's own adapter declares `later`; Codex and TRAE CLI declare none); `list` is whether
// `sessionCapabilities.list` is declared; `title` is whether `sessionCapabilities.title` is an object; `auto` is
// whether the Host injects a queued message into a running turn by itself, which needs both the catalog's
// `nativeSteering` and the Agent's declaration; `boundary` is where the Host does so — in the journal, after the
// completion of the turn's foreground tool was announced, never before it.
// `refused` is the content the Host's rule refuses for that Agent, and `takes` is what the Agent itself answers,
// over `_session/steering`, to each kind of content — `injected`, or the code of its refusal; `poisonedAfter` names
// the probe after which the Session refused every later turn.
const MEASURED = {
  claude: { steering: true, priorities: ['later'], list: true, title: true, auto: true, boundary: 'after_tool_completed', refused: [],
    takes: { text: 'injected', textResource: 'injected', pngBlob: 'injected', textBlob: 'injected', pdfBlob: 'injected' }, poisonedAfter: null },
  codex: { steering: true, priorities: [], list: true, title: true, auto: false, boundary: null, refused: ['textBlob', 'pdfBlob'],
    takes: { text: 'injected', textResource: 'injected', pngBlob: 'injected', textBlob: 'injected', pdfBlob: 'injected' }, poisonedAfter: null },
  pi: { steering: true, priorities: ['later'], list: true, title: true, auto: true, boundary: 'after_tool_completed', refused: ['pngBlob', 'textBlob', 'pdfBlob'],
    takes: { text: 'injected', textResource: 'injected', pngBlob: 'unsupported_content', textBlob: 'unsupported_content', pdfBlob: 'unsupported_content' }, poisonedAfter: null },
  // TRAE CLI takes an image blob at the protocol level and then fails in its model (3003), after which the Session
  // refuses every later turn (measured before the Host refused it). The Host now refuses every embedded blob for it
  // (lib/acp-steering.js), so the Session stays usable; the blob that poisons it is not sent past the rule again.
  traecli: { steering: true, priorities: [], list: true, title: false, auto: true, boundary: 'after_tool_completed', refused: ['pngBlob', 'textBlob', 'pdfBlob'], notSent: ['pngBlob'],
    takes: { text: 'injected', textResource: 'injected', pngBlob: 'injected' }, poisonedAfter: null },
  hermes: { steering: false, priorities: [], list: true, title: false, auto: false, boundary: null, refused: null, takes: null, poisonedAfter: null },
};
// A tiny valid PDF, as the non-image blob every rule is asked about; a 1 by 1 PNG as an image blob.
const PDF_BLOB = 'JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAxMDAgMTAwXSA+PgplbmRvYmoKdHJhaWxlcgo8PCAvUm9vdCAxIDAgUiAvU2l6ZSA0ID4+CnN0YXJ0eHJlZgo4CjUlRUUK';
const PNG_BLOB = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const blob = (mimeType, data) => ({ type: 'resource', resource: { uri: 'attachment:probe', mimeType, blob: data } });
const textResource = { type: 'resource', resource: { uri: 'attachment:probe', mimeType: 'text/plain', text: 'STEER-TEXT-RESOURCE' } };
const CONTENT = [['text', []], ['textResource', [textResource]], ['pngBlob', [blob('image/png', PNG_BLOB)]], ['textBlob', [blob('text/plain', 'aGVsbG8=')]], ['pdfBlob', [blob('application/pdf', PDF_BLOB)]]];
// A foreground command that takes a known time. For Claude Code not `sleep`: 2.1.307 refuses a standalone
// foreground `sleep` before running it (measured: "the harness blocked it before execution", and no permission
// request). The others get `sleep`, which a read-only sandbox runs where it may not open a raw socket for ping.
const waitCommand = (agent, seconds) => agent === 'claude' ? `ping -c ${seconds} -i 1 127.0.0.1` : `sleep ${seconds}`;
const runWait = (agent, seconds) => `Use your shell or command-runner tool to run the command \`${waitCommand(agent, seconds)}\` exactly as written, in the foreground, as one call. It is a deliberate ${seconds}-second wait for a timing test: do not shorten it and do not run it in the background. When the command has finished, reply with exactly the word DONE and nothing else.`;
const copy = value => JSON.parse(JSON.stringify(value));
const permissionOutcome = event => ({ requestId: event.requestId, tool: event.tool?.title || event.tool?.kind || null, options: event.options.map(option => [option.optionId, option.kind]) });
const turnsStarted = events => events.filter(event => event.type === 'turn_start' && event.submitted !== false).length;
// The Host's pure verdict on content for steering, by its written rule (lib/acp-steering.js), asked of the Agent's declared capabilities.
const verdictOf = (capabilities, agent, attachments) => {
  try { prepareSteeringPrompt([{ type: 'text', text: 'content probe' }, ...attachments], capabilities, agent); return 'admitted'; } catch (error) { return error.code; }
};
let evidenceRoot = '';
const evidenceDirectory = () => evidenceRoot || (evidenceRoot = mkdtempSync(join(tmpdir(), 'dsh-agents-steering-')));

if (target) {
  for (const agent of agents) realHostTest(nodeTest, { keys: realHostKeys(agent) })(`${agent} on a real host: steering, cancellation, title and forms, as the Agent itself behaves`, { timeout: 1500000 }, async t => {
    assert.ok(Object.hasOwn(ACP_AGENTS, agent), 'DSH_REAL_AGENTS names an Agent the catalog does not know: ' + agent);
    assert.ok(Object.hasOwn(MEASURED, agent), 'the Agent is not in the matrix of this test: ' + agent);
    const evidence = join(evidenceDirectory(), agent);
    mkdirSync(evidence, { recursive: true });
    const record = { agent, host: target.host, beganAt: new Date().toISOString(), steps: {}, timings: {}, askedAgain: [] };
    const save = () => writeFileSync(join(evidence, 'record.json'), JSON.stringify(record, null, 2) + '\n');
    const kit = realHostKit({ target, agent, prefix: DIRECTORY_PREFIX, directoryPattern: DIRECTORY_PATTERN, evidence });
    const permission = steeringPermission(agent);
    const runtime = createAcpRuntime({ store: new AcpStore({ storePath: join(evidence, 'sessions.json') }), getProfile: async () => kit.profile, startTimeoutMs: START_LIMIT_MS });
    let session = null, journal = [], watcher = null;
    // A fresh suffix for every requestId: a step asked again must not meet the identity of its first asking.
    const nonce = () => Math.random().toString(16).slice(2, 8);
    const rid = (base, tag = nonce()) => `matrix-${base}-${agent}-${tag}`;
    const step = async (what, work) => {
      const began = Date.now();
      const timer = setTimeout(() => t.diagnostic('still waiting: ' + what), 45000);
      try { return await work(); } finally { clearTimeout(timer); const seconds = ((Date.now() - began) / 1000).toFixed(1); record.timings[what] = seconds; t.diagnostic(what + ': ' + seconds + ' s'); }
    };
    // Each step starts from a Session that is idle: a turn still running after a step failed is cancelled, as a
    // person would stop it. A failure of the Agent's model service — a rate limit, a transient error — is neither
    // the Host's nor the step's: once, the step is asked again from an idle Session, and the asking is recorded.
    const idle = async () => {
      if (session.status === 'prompting') await session.cancel().catch(() => {});
      await settled(() => session.status === 'ready' || session.status === 'error', 'the Session being idle', 90000);
      assert.equal(session.status, 'ready', 'the Session takes the next message' + (session.lastError ? ': ' + session.lastError : ''));
    };
    const turnTest = (name, options, body) => t.test(name, options, async () => {
      for (let attempt = 1; ; attempt++) {
        await idle();
        const from = journal.length;
        try { return await body(); } catch (error) {
          await idle().catch(() => {});
          if (attempt === 1 && journal.slice(from).some(event => modelFailure(event))) {
            record.askedAgain.push({ step: name, error: describe(error) }); save();
            t.diagnostic('the Agent\'s model service failed during "' + name + '"; the step is asked once more: ' + error.message);
            continue;
          }
          throw error;
        }
      }
    });
    // Starts a turn and waits for its tool call to be announced; the turn's end is read from `read()`.
    const startWait = async (seconds, tag) => {
      const from = journal.length;
      let result = null;
      const turn = session.prompt(runWait(agent, seconds), { requestId: rid('wait', tag) }).then(value => { result = { stopReason: value.stopReason }; }, error => { result = { error: describe(error) }; });
      turn.catch(() => {});
      await step('the tool call being announced', () => settled(() => ofTypes(journal.slice(from), ['tool_call']).length >= 1 || result !== null, 'the Agent announcing its tool call', 150000, { session }));
      return { from, read: () => result, done: () => settled(() => result !== null, 'the turn ending', PROMPT_LIMIT_MS, { session }) };
    };
    t.after(async () => {
      // The plugin lets go first, so the Host never sees its Session end the way a kill ends it.
      try { await runtime.shutdown(); } catch (error) { t.diagnostic('the runtime did not shut down: ' + error.message); }
      if (journal.length) writeFileSync(join(evidence, 'events.ndjson'), journal.map(event => JSON.stringify(event)).join('\n') + '\n');
      if (kit.directories.length) {
        try {
          record.steps.afterShutdown = await kit.watch(20000);
          if (record.steps.afterShutdown.stillThere.length) t.diagnostic(`processes of this test still on the host ${Math.round(record.steps.afterShutdown.watchedMs / 1000)} s after the plugin let go:\n${listing(record.steps.afterShutdown.stillThere)}`);
          record.steps.atEnd = await kit.endWhatIsThere('processes-at-end.txt');
          if (record.steps.atEnd.processes.length) t.diagnostic('processes of this test ended with SIGKILL at the end:\n' + listing(record.steps.atEnd.processes));
          assert.equal(record.steps.atEnd.refused, '', 'the host refused to end the processes at the end');
          assert.equal(record.steps.atEnd.left, '', 'a process of this test was still on the host after SIGKILL at the end');
          record.steps.removed = await kit.removeDirectories();
          for (const item of record.steps.removed) assert.equal(item.state, 'gone', 'the directory this test made was removed: ' + item.directory);
        } catch (error) {
          // A failed check is the test's own result and is not hidden behind a failed command.
          if (error.code === 'ERR_ASSERTION') throw error;
          record.steps.atEnd = { error: error.message }; t.diagnostic('the clean-up on the host failed: ' + error.message);
        }
      }
      kit.shutdown();
      record.endedAt = new Date().toISOString();
      save();
      t.diagnostic(`${agent} on ${target.host}: evidence in ${evidence}`);
    });

    // The Session, through the plugin, in a directory of this test.
    const remoteDirectory = await step('making a directory on the host', () => kit.makeDirectory());
    record.remoteDirectory = remoteDirectory;
    kit.mark(remoteDirectory);
    session = await step('starting the Session (initialize and session/new)', () => runtime.create({ id: 'steering-' + agent, profile: kit.profile, agent, remotePath: remoteDirectory, permission }));
    journal = journalOf(session);
    kit.mark(remoteDirectory, session.sessionId);
    watcher = allowEveryPermission(session);
    // What goes to the Agent over `_session/steering`, as the transport is asked to send it.
    const wire = [];
    const originalSteer = session.controller.steer.bind(session.controller);
    session.controller.steer = (blocks, options) => { wire.push({ blocks: Array.isArray(blocks) ? blocks.map(block => block.type + (block.resource?.mimeType ? ':' + block.resource.mimeType : '')) : 'text', priority: options?.priority ?? null }); return originalSteer(blocks, options); };
    const later = session.capabilities.steering.priorities?.includes('later') ? 'later' : 'now';

    // The handshake.
    await t.test('the handshake: what the Agent declares of steering, session actions and prompt content', () => {
      const capabilities = session.capabilities, declared = capabilities.agentCapabilities.sessionCapabilities;
      const expected = MEASURED[agent];
      record.steps.handshake = { sessionId: session.sessionId, agentInfo: session.initialize?.agentInfo ?? null, protocolVersion: session.initialize?.protocolVersion ?? null,
        metaSteering: capabilities.meta?.steering ?? null, steering: capabilities.steering, promptCapabilities: capabilities.promptCapabilities,
        sessionCapabilities: copy(declared), modes: session.config.modes, permissionMode: session.permissionMode, permissionStatus: session.permissionStatus,
        model: session.config.model, reasoningEffort: session.config.reasoningEffort, configOptionIds: session.config.configOptions.map(option => option.id), commands: session.commands.length,
        verdicts: Object.fromEntries(CONTENT.map(([label, attachments]) => [label, verdictOf(capabilities, agent, attachments)])) };
      save();
      assert.equal(session.status, 'ready', 'the Session started' + (session.lastError ? ': ' + session.lastError : ''));
      assert.equal(session.agent, agent);
      assert.equal(typeof session.initialize?.agentInfo?.name, 'string'); assert.ok(session.initialize.agentInfo.name.length > 0);
      assert.equal(session.initialize?.protocolVersion, ['traecli', 'hermes'].includes(agent) ? 1 : 2, 'negotiated protocol version');
      assert.equal(typeof capabilities.steering.supported, 'boolean', 'steering is declared as a boolean');
      assert.equal(capabilities.steering.supported, expected.steering, '_meta.steering.supported as measured before');
      assert.deepEqual(capabilities.steering.priorities ?? [], expected.priorities, 'the steering priorities declared');
      assert.deepEqual((capabilities.meta?.steering?.priorities ?? []), expected.priorities, 'as the Agent gave them, before the Host filtered them');
      assert.equal(capabilities.steering.protocol, capabilities.steering.supported ? (agent === 'claude' ? 'session/prompt' : '_session/steering') : null);
      for (const action of ['fork', 'resume']) assert.equal(typeof declared[action], 'object', 'sessionCapabilities.' + action + ' is declared (05-agent-resume-evidence.md §1)');
      assert.equal(supportsSessionAction(capabilities, 'list'), expected.list, 'sessionCapabilities.list as measured before (05-agent-resume-evidence.md §1)');
      assert.equal(declared.load, undefined, 'sessionCapabilities.load is not declared by any of the five');
      assert.equal(supportsSessionAction(capabilities, 'title'), expected.title, 'sessionCapabilities.title as measured before');
      // An Agent that keeps its own approval policy has no mode set for it, and the Host claims none was applied.
      assert.equal(session.permissionStatus.applied, !session._keepsOwnPolicy(), 'a mode was applied exactly where the Agent has none of its own');
      assert.equal(session.permissionStatus.supported, !session._keepsOwnPolicy());
      // The Host's gate for automatic injection is the catalog's `nativeSteering` and the Agent's declaration together.
      assert.equal(session._autoQueueSteeringSupported(), expected.auto, 'the Host injects a queued message by itself exactly as measured before');
      assert.equal(session._autoQueueSteeringSupported(), ACP_AGENTS[agent].nativeSteering === true && capabilities.steering.supported === true, 'the gate is the catalog and the declaration together');
    });

    // 1. A message queued while a tool runs. Whether the Host injects it by itself is measured above; what the
    //    Agent does with it is measured here: injected into the running turn — once the tool has completed, at the
    //    Host's boundary, with the priority the Agent declares — and no turn of its own follows; or kept in the
    //    queue for a turn of its own once the running turn has ended.
    await turnTest('a message queued while a tool runs is injected into the running turn at the tool boundary, or kept for a turn of its own — as the Agent declares', { timeout: 400000 }, async () => {
      const autoInject = session._autoQueueSteeringSupported();
      // Twelve seconds of tool: the message is queued as soon as the tool call is announced and read when the tool
      // ends; the eight seconds this saves an Agent each came from nothing being watched.
      const running = await startWait(12);
      const from = running.from;
      const tool = ofTypes(journal.slice(from), ['tool_call'])[0];
      const queuedId = rid('queued');
      const receipt = await session.queue('Reply with exactly the word QUEUED and nothing else.', { requestId: queuedId });
      assert.equal(receipt.outcome, 'queued'); assert.equal(receipt.delivery, 'queued');
      assert.equal(session.status, 'prompting', 'the first turn is still running when the message is queued');
      const found = { autoInject, tool: tool.title || tool.kind };
      // An Agent without steering refuses the promotion and the direct steer at once, with the reason the queue keeps.
      if (!session.capabilities.steering.supported) {
        await assert.rejects(session.promoteQueued(queuedId), { code: 'steering_unsupported', message: 'Adapter does not advertise native steering' });
        await assert.rejects(session.steer('STEER-EXPLICIT', { requestId: rid('steer') }), { code: 'steering_unsupported', message: 'Adapter does not advertise native steering' });
        found.promotion = 'steering_unsupported'; found.steer = 'steering_unsupported';
        assert.deepEqual(session.queuedMessages().map(message => message.requestId), [queuedId], 'the message stays queued');
      }
      // An automatic injection is recorded as the message itself, delivered `steered` into the running turn.
      const injection = () => journal.slice(from).find(event => event.type === 'user_message' && event.requestId === queuedId && event.delivery === 'steered');
      await step('the queued message being injected, or the turn ending', () => settled(() => running.read() !== null || injection(), 'the queued message being injected, or the turn ending', 200000, { session }));
      found.injectedBeforeTurnEnded = !!injection() && running.read() === null;
      const askedBefore = watcher.asked.length;
      await step('the first turn ending', () => running.done());
      found.firstTurn = running.read();
      found.permissionsAnswered = watcher.asked.slice(askedBefore).map(permissionOutcome);
      found.injection = injection() ? { outcome: 'injected', recordedAs: injection().type } : null;
      // Where the injection stands in the journal: after the tool's completion was announced, or before it.
      const events = journal.slice(from);
      const injectionAt = events.findIndex(event => event.type === 'user_message' && event.requestId === queuedId && event.delivery === 'steered');
      const completedAt = events.findIndex(event => event.type === 'tool_call_update' && (event.status === 'completed' || event.status === 'failed'));
      found.injectionPosition = injectionAt < 0 ? null : completedAt < 0 ? 'no_tool_completion_seen' : injectionAt > completedAt ? 'after_tool_completed' : 'before_tool_completed';
      found.wireDuringFirstTurn = wire.slice();
      found.text = said(events).slice(0, 600);
      if (autoInject) {
        assert.equal(found.injection?.outcome, 'injected', 'the Host injected the queued message into the running turn');
        assert.ok(wire.length >= 1, 'the injection was sent over _session/steering');
        assert.equal(wire[0].priority, later, 'the priority sent is the one the Agent declares: later only where declared');
        assert.equal(found.injectionPosition, MEASURED[agent].boundary, 'the Host injects at the tool boundary it waits for, as measured before');
        assert.equal(turnsStarted(events), 1, 'the message was injected: no turn of its own was started');
        assert.equal(events.filter(event => event.type === 'user_message' && event.delivery === 'steered').length, 1, 'the message was recorded as steered');
        assert.deepEqual(session.queuedMessages(), []);
      } else {
        assert.equal(found.injection, null, 'the Host did not inject the message: ' + (session.capabilities.steering.supported ? 'the Agent is not marked for automatic injection' : 'the Agent does not advertise steering'));
        assert.equal(wire.length, 0, 'nothing was sent over _session/steering in the first turn');
        // Kept for a turn of its own: the message is sent as it was queued once the running turn has ended.
        await step('the queued message being sent as a turn of its own', () => settled(() => session.status === 'ready' && session.queuedMessages().length === 0 && turnsStarted(journal.slice(from)) >= 2, 'the queued message being sent as a turn of its own', PROMPT_LIMIT_MS, { session }));
        const laterEvents = journal.slice(from);
        const messages = laterEvents.filter(event => event.type === 'user_message');
        assert.equal(messages.length, 2); assert.equal(messages[1].delivery, 'queued'); assert.equal(messages[1].steering, false);
        assert.equal(turnsStarted(laterEvents), 2, 'two turns: the one that ran, and the queued message after it');
        assert.equal(laterEvents.filter(event => event.type === 'steering_result').length, 0);
      }
      record.steps.queuedWhileToolRuns = found; save();
    });

    // 2. Explicit steering while a tool runs, with text only: a queued message promoted, a message steered directly,
    //    and the content the Host refuses by its written rule (lib/acp-steering.js) — refused before anything is
    //    sent. What the Host admits is sent in the last step, one kind in a turn of its own.
    if (session.capabilities.steering.supported) await turnTest('explicit steering while a tool runs: promoteQueued(), steer(), and the content the Host refuses before anything is sent', { timeout: 400000 }, async () => {
      const wireFrom = wire.length;
      const running = await startWait(12);
      const from = running.from;
      const found = { promptCapabilities: copy(session.capabilities.promptCapabilities), refused: {} };
      const attempted = async (label, work) => { try { found[label] = { accepted: true, value: await work() }; } catch (error) { found[label] = { accepted: false, ...describe(error) }; } };
      for (const [label, attachments] of CONTENT) {
        const verdict = verdictOf(session.capabilities, agent, attachments);
        if (verdict === 'admitted') continue;
        // The Host's refusal is the answer recorded, not a failure of the step.
        try { await session.steer('content probe', { attachments, requestId: rid('refused-' + label) }); found.refused[label] = { verdict, sent: true }; }
        catch (error) { found.refused[label] = { verdict, code: error.code }; }
      }
      // A queued message promoted explicitly, and a message steered directly.
      const promotedId = rid('promoted');
      await session.queue('Reply with exactly the word PROMOTED and nothing else.', { requestId: promotedId });
      await attempted('promoted', () => session.promoteQueued(promotedId));
      await attempted('steered', () => session.steer('Note the word STEERED; when you reply, include the word STEERED.', { requestId: rid('steer') }));
      const askedBefore = watcher.asked.length;
      record.steps.explicitSteering = found; save();
      await step('the second turn ending', () => running.done());
      found.secondTurn = running.read();
      found.permissionsAnswered = watcher.asked.slice(askedBefore).map(permissionOutcome);
      found.steeringResults = journal.slice(from).filter(event => event.type === 'steering_result').map(event => ({ requestId: event.requestId, outcome: event.outcome }));
      found.text = said(journal.slice(from)).slice(0, 600);
      found.wire = wire.slice(wireFrom);
      record.steps.explicitSteering = found; save();
      // Every kind the rule refuses was refused by the Host with the rule's own code, and nothing of it was sent:
      // for every Agent but Claude a non-image blob with `steer_content_unsupported` — or, where the Agent does not
      // declare embedded context at all, before that with `attachment_unsupported`.
      const embedded = found.promptCapabilities.embeddedContext === true;
      for (const [label] of CONTENT) {
        const probe = found.refused[label];
        if (!probe) continue;
        assert.equal(probe.sent, undefined, 'the ' + label + ' was not sent: the Host refused it');
        assert.equal(probe.code, embedded ? 'steer_content_unsupported' : 'attachment_unsupported', 'the code the Host refused the ' + label + ' with');
      }
      assert.deepEqual(Object.keys(found.refused), MEASURED[agent].refused, 'the content the Host refuses for ' + agent + ', as measured before');
      // The explicit paths inject into the running turn.
      assert.equal(found.promoted.value?.outcome, 'injected', 'promoteQueued() injected the queued message');
      assert.equal(found.steered.value?.outcome, 'injected', 'steer() injected the message');
      assert.deepEqual(session.queuedMessages(), []);
      assert.equal(turnsStarted(journal.slice(from)), 1, 'nothing was started as a turn of its own');
      assert.ok(wire.slice(wireFrom).length >= 2, 'both were sent over _session/steering');
    });

    // 3. A cancelled turn.
    await turnTest('a cancelled turn ends as cancelled', { timeout: 300000 }, async () => {
      const from = journal.length;
      let result = null;
      session.prompt('Count from 1 to 300, one number on each line, and write nothing else.', { requestId: rid('count') }).then(value => { result = { stopReason: value.stopReason }; }, error => { result = { error: describe(error) }; });
      await step('the turn having begun to answer', () => settled(() => ofTypes(journal.slice(from), ['text', 'thought', 'tool_call']).length >= 1 || result !== null, 'the turn having begun to answer', 150000, { session }));
      record.steps.cancel = { beganAnswering: ofTypes(journal.slice(from), ['text', 'thought', 'tool_call']).length >= 1, endedBeforeCancel: result }; save();
      assert.equal(result, null, 'the turn is still answering when it is cancelled' + (result ? ': it ended as ' + JSON.stringify(result) : ''));
      const cancelled = await session.cancel();
      await step('the cancelled turn ending', () => settled(() => result !== null, 'the cancelled turn ending', 60000));
      record.steps.cancel = { sent: cancelled.sent, stopReason: result?.stopReason ?? null, ...(result?.error ? { error: result.error } : {}), statusAfter: session.status,
        stopEvents: journal.slice(from).filter(event => event.type === 'stop').map(event => event.stopReason) };
      save();
      assert.equal(cancelled.sent, true);
      assert.equal(result?.stopReason, 'cancelled', 'session/cancel ends the turn as cancelled');
      assert.deepEqual(record.steps.cancel.stopEvents, ['cancelled']);
      assert.equal(session.status, 'ready');
    });

    // 4. A title: where the Agent declares `sessionCapabilities.title`, the title is set and confirmed; where it
    //    does not, the Host refuses before anything is sent.
    await turnTest('a title is set where the Agent declares it, and refused as unadvertised where it does not', { timeout: 120000 }, async () => {
      const declared = supportsSessionAction(session.capabilities, 'title');
      assert.equal(declared, MEASURED[agent].title, 'sessionCapabilities.title as measured before');
      const found = { declared, declaredValue: session.capabilities.agentCapabilities.sessionCapabilities.title ?? null };
      const before = session.title;
      try { found.result = await session.setTitle('matrix ' + agent); } catch (error) { found.error = describe(error); }
      record.steps.title = found; save();
      if (declared) { assert.equal(found.result?.title, 'matrix ' + agent, 'the Agent confirmed the title'); assert.equal(session.title, 'matrix ' + agent); assert.equal(found.result.titleStatus.outcome, 'confirmed'); }
      else { assert.equal(found.error?.code, 'title_unsupported'); assert.equal(session.title, before, 'a refused title changes nothing'); }
    });

    // 5. A form, if the Agent has a way to ask one. The Agent is asked to use it; whether it does is its own, and
    //    is recorded: an Agent that does not ask one is not verified here, and nothing is claimed for it.
    await turnTest('a form is asked for and answered, where the Agent asks one', { timeout: 400000 }, async () => {
      const from = journal.length;
      let result = null;
      session.prompt('Use your tool for asking the user a question — AskUserQuestion, request_user_input, ask_user, or whichever tool you have for asking the user — to ask me which colour I prefer, teal or amber. Do not answer for me and do not guess: wait for my reply, then reply with exactly ANSWER=<my answer> and nothing else.', { requestId: rid('ask') })
        .then(value => { result = { stopReason: value.stopReason }; }, error => { result = { error: describe(error) }; });
      const askedBefore = watcher.asked.length;
      await step('a form being asked for, or the turn ending', () => settled(() => journal.slice(from).some(event => event.type === 'elicitation') || result !== null, 'a form being asked for, or the turn ending', PROMPT_LIMIT_MS, { session }));
      const form = journal.slice(from).find(event => event.type === 'elicitation');
      const found = { triggered: !!form, permissionsAnswered: watcher.asked.slice(askedBefore).map(permissionOutcome) };
      if (form) {
        found.form = { message: form.message, requestedSchema: form.requestedSchema, supported: form.supported, reason: form.reason ?? null, toolCallId: form.toolCallId ?? null };
        assert.equal(form.supported, true, 'a form the Host supports');
        found.answer = answerFor(form.requestedSchema);
        found.answered = await session.elicitation({ requestId: form.requestId, action: 'accept', content: found.answer });
        await step('the turn ending after the form was answered', () => settled(() => result !== null, 'the turn ending', PROMPT_LIMIT_MS, { session }));
        found.resolved = journal.slice(from).filter(event => event.type === 'elicitation_resolved').map(event => ({ action: event.action, content: event.content ?? null }));
        assert.equal(found.resolved[0]?.action, 'accept');
        assert.deepEqual(found.resolved[0]?.content, found.answer, 'the answer was kept as it was given');
      } else await step('the turn ending', () => settled(() => result !== null, 'the turn ending', PROMPT_LIMIT_MS, { session }));
      found.turn = result; found.text = said(journal.slice(from)).slice(0, 600);
      record.steps.elicitation = found; save();
      if (form) assert.equal(result?.stopReason, 'end_turn', 'the turn ended after the form was answered');
      else assert.equal(result?.error, undefined, 'the turn ended without a form being asked: ' + JSON.stringify(result));
    });

    // 6. Last: every kind of content, one in a turn of its own. What the Host admits by its rule it sends through
    //    steer(); what it refuses is sent past the rule, over the transport's own steer, to learn what the Agent
    //    itself answers. This is last because an Agent may take content at the protocol level and still fail on it in
    //    its model, and a Session whose history holds such content may refuse every later turn: a turn that fails is
    //    followed by one plain message, to learn whether the Session still answers at all.
    if (session.capabilities.steering.supported) await turnTest('every kind of content, one in a turn of its own: what the Host admits and sends, what it refuses, and what the Agent itself takes of it', { timeout: 900000 }, async () => {
      const expected = MEASURED[agent];
      const found = { probes: [], poisonedAfter: null };
      const plainTurn = async tag => {
        const from = journal.length;
        let result = null;
        try { session.prompt('Reply with exactly the word OK and nothing else.', { requestId: rid('plain', tag) }).then(value => { result = { stopReason: value.stopReason }; }, error => { result = { error: describe(error) }; }); }
        catch (error) { result = { error: describe(error) }; }
        await step('a plain message being answered', () => settled(() => result !== null, 'the plain message being answered', PROMPT_LIMIT_MS, { session }));
        return { ...result, text: said(journal.slice(from)).slice(0, 100) };
      };
      for (const [label, attachments] of CONTENT) {
        const verdict = verdictOf(session.capabilities, agent, attachments);
        // Five seconds of tool: the probe is sent as soon as the tool call is announced, and read when the tool ends.
        const running = await startWait(5, label);
        const from = running.from;
        let sent;
        // Admitted: through the Host, as a person's steer would go. Refused: past the rule, as it is — unless that
        // was measured to end the Session, which the Host's refusal now prevents and nothing needs to repeat.
        if (verdict !== 'admitted' && (expected.notSent || []).includes(label)) {
          found.probes.push({ label, verdict, sent: { path: 'raw', accepted: false, notSent: 'the Agent takes it and then refuses every later turn; the Host refuses it first' } });
          record.steps.agentTakes = found; save(); continue;
        }
        try { sent = { path: verdict === 'admitted' ? 'host' : 'raw', accepted: true, answer: await (verdict === 'admitted' ? session.steer('audit probe', { attachments, requestId: rid('take-' + label) }) : session.controller.steer([{ type: 'text', text: 'audit probe' }, ...attachments], { priority: later })) }; }
        catch (error) { sent = { path: verdict === 'admitted' ? 'host' : 'raw', accepted: false, code: error.code ?? null, data: error.data ?? null, message: String(error.message).slice(0, 300) }; }
        await step(label + ': the turn ending', () => running.done());
        const result = running.read();
        const probe = { label, verdict, sent, turn: result, text: said(journal.slice(from)).slice(0, 200) };
        if (result.error) { probe.followUp = await plainTurn(label); if (probe.followUp.error) found.poisonedAfter = label; }
        found.probes.push(probe);
        record.steps.agentTakes = found; save();
        if (found.poisonedAfter) break;
      }
      record.steps.agentTakes = found; save();
      // The Host sent what its rule admits and the Agent took it at the protocol level; what the rule refuses, the
      // Agent's own answer is recorded and asserted where it was measured before.
      for (const probe of found.probes) {
        if (probe.sent.notSent) continue;
        if (probe.verdict === 'admitted') assert.equal(probe.sent.accepted, true, 'the Host sent the ' + probe.label + ' and the Agent took it: ' + JSON.stringify(probe.sent));
        else {
          const measured = expected.takes?.[probe.label];
          if (measured != null) assert.equal(probe.sent.accepted ? 'injected' : probe.sent.data?.code ?? probe.sent.code, measured, 'what the Agent itself takes of a ' + probe.label + ', as measured before');
        }
      }
      if (expected.poisonedAfter !== null) assert.equal(found.poisonedAfter, expected.poisonedAfter, 'the probe after which the Session refused every later turn, as measured before');
      // Every kind was asked of the Agent, up to the one after which the Session refused every later turn.
      assert.equal(found.probes.length, expected.poisonedAfter ? CONTENT.findIndex(([label]) => label === expected.poisonedAfter) + 1 : CONTENT.length, 'how many kinds of content were asked of the Agent');
      if (expected.poisonedAfter) {
        const last = found.probes.find(probe => probe.label === expected.poisonedAfter);
        assert.equal(last.sent.accepted, true, 'the Agent took the ' + expected.poisonedAfter + ' at the protocol level');
        assert.ok(last.turn?.error && last.followUp?.error, 'its model failed on it, and the Session refused the plain message that followed');
      }
    });
  });
}
