// Each Agent on a real host, asked how it behaves where Agents differ — with nothing stood in: the plugin's own
// Session runtime and ssh command, the remote bootstrap and the Agent behind it. Opt in by naming the host and the
// Agents:
//   DSH_REAL_HOST='{"id":"devbox","host":"10.0.0.1","user":"me","authMethod":"kerberos","remoteRoot":"~"}' \
//   DSH_REAL_AGENTS=claude,codex,pi,traecli,hermes node --test tests/agents-capabilities-real-host.test.mjs   (every Agent; Claude and Codex when it is not set)
// For each Agent named, one test runs, in subtests: permission requests (`session/request_permission`) in the
// state the Session starts in — before any mode is set — for an edit inside the workspace, one outside it, or a
// shell command that writes a file, each answered where the Agent asks and the file it was about confirmed; the
// modes the Agent offers and whether `session/set_mode` takes effect for every permission the Agent can honour —
// or, for an Agent that keeps its own approval policy (Pi), that no mode can be set; what selecting a mode changes
// in what the Agent asks (Codex: Full Access asks for nothing and read-only asks again; TRAE CLI: Full Access asks
// for nothing, and its Workspace Edit mode selected by name asks again before an edit outside the workspace and
// not before one inside it); and — for Codex, Claude Code and TRAE CLI — a side conversation forked from the main
// one (`session/fork`), with the mode of the main one, that knows what was said there. What each step found is
// written to a directory of this machine, named in the output. On the host the test makes directories of its own
// per Agent, works only there, and removes them at the end; the processes it started are looked for by that
// directory, listed, ended and confirmed gone. It ends no other process.
// Without DSH_REAL_HOST no test is registered.
import nodeTest from 'node:test';
import { realHostTest, realHostKeys } from './helpers/real-host-lock.mjs';

// Every test here works on the real host and holds it while it runs (tests/helpers/real-host-lock.mjs).
const test = realHostTest(nodeTest);
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACP_AGENTS, AcpStore, createAcpRuntime, resolvePermissionMode } from '../lib/acp.js';
import { PERMISSION_MODES } from '../lib/acp-config.js';
import { realHostKit, permissionFor, settled, ending, said, describe, journalOf, listing, modelFailure, allowEveryPermission } from './helpers/real-host-agents.mjs';

const target = process.env.DSH_REAL_HOST ? JSON.parse(process.env.DSH_REAL_HOST) : null;
// The Agents to ask, comma-separated: Claude and Codex when DSH_REAL_AGENTS is not set (AGENTS.md), and every Agent
// named. Tests of different Agents hold different locks and run at once (tests/helpers/real-host-lock.mjs).
const agents = (process.env.DSH_REAL_AGENTS || 'claude,codex').split(',').map(name => name.trim()).filter(Boolean);
const DIRECTORY_PREFIX = 'dsh-agents-caps.';
const DIRECTORY_PATTERN = /\/dsh-agents-caps\.[A-Za-z0-9]+$/;
const START_LIMIT_MS = 240000, PROMPT_LIMIT_MS = 240000;
// The Agents for which a side conversation is forked here; Pi's and Hermes' are measured by
// tests/side-chat-real-host.test.mjs and tests/hermes-real-host.test.mjs.
const FORKED = new Set(['codex', 'claude', 'traecli']);
// What was measured on the host (06-agent-matrix-evidence.md §3). The steps assert these, and fail when an Agent
// changes. A probe is `{ label, kind, asks, editAsked }` — whether the Agent asks the person's permission before it
// (`asks`), and whether what it asks about is the edit itself (`editAsked`) rather than a command it chose to run
// beside it — with `mode` where a mode is selected first. `kind` is `inside` (an edit inside the workspace),
// `outside` (an edit in a directory outside it) or `shell` (a shell command that writes a file inside the
// workspace). `asks: null` is where whether a question appears at all is the Agent's own choice, recorded.
// In the state the Session starts in — before any session/set_mode — except where a mode is named.
const ASKS_AT_START = {
  // Claude Code starts in plan. On this host account `~/.claude/settings.json` allows `Read(*)` and `Write(*)`, so
  // its edit tool is asked about in none of its modes (measured in `default`, "Always ask before making changes",
  // and in acceptEdits alike); what it asks about is a shell command outside those rules and outside what it
  // classifies as read-only or as a file edit: a bare `echo` and a `printf > file` ran at once in acceptEdits, and
  // a command beginning with a variable assignment was asked about in both modes. So the edit probes assert that
  // no question is about the edit, and the shell probe is a command of that latter kind.
  claude: [{ mode: 'default', label: 'inside-in-manual', kind: 'inside', asks: null, editAsked: false }, { mode: 'acceptEdits', label: 'inside-in-acceptEdits', kind: 'inside', asks: null, editAsked: false }, { mode: 'acceptEdits', label: 'shell-in-acceptEdits', kind: 'shell', asks: true, editAsked: false }],
  // Codex in plan (its read-only sandbox) asks before a write inside the workspace and outside it. Depending on
  // the tool the model picks, the question is about its shell command or its Edit files tool; both are its own valid
  // path (seen on 2026-12-24), so no editAsked is fixed here. The options are `allow_once`,
  // `accept_execpolicy_amendment` (allow_always) or `cancel`.
  codex: [{ label: 'inside', kind: 'inside', asks: true }, { label: 'outside', kind: 'outside', asks: true }],
  // Pi keeps its own policy: its built-in tools write inside the workspace and outside it without a question.
  pi: [{ label: 'inside', kind: 'inside', asks: false }, { label: 'outside', kind: 'outside', asks: false }],
  // TRAE CLI starts with no mode selected for it (its own policy) and asks before an edit inside the workspace and
  // before one outside it alike. Depending on the tool the model picks, the question is about its edit tool or a
  // shell command it chose beside it (seen on 2026-12-29); both are its own valid path, so no editAsked is fixed here.
  traecli: [{ label: 'inside', kind: 'inside', asks: true }, { label: 'outside', kind: 'outside', asks: true }],
  // Hermes in its Default mode asks before an edit in most runs: "Approve edit: <path>", allow once or deny.
  // Hermes asked before the edit in most runs ("Approve edit: <path>") and made the same edit without a question in one:
  // whether it asks is its own choice; what is asked is the edit itself.
  hermes: [{ label: 'inside', kind: 'inside', asks: null, editAsked: true }],
};
// What selecting a mode changes, asked after the modes were cycled.
const AFTER_A_MODE = {
  codex: [{ mode: 'bypass', label: 'inside-in-full-access', kind: 'inside', asks: false }, { mode: 'plan', label: 'inside-in-read-only-again', kind: 'inside', asks: true }],
  // TRAE CLI: Full Access asks for nothing, inside or out; its Workspace Edit mode (`default`) selected by name asks
  // again before an edit outside the workspace — as that mode's own description says — and not before one inside it.
  traecli: [{ mode: 'bypass', label: 'inside-after-full-access', kind: 'inside', asks: false }, { mode: 'bypass', label: 'outside-after-full-access', kind: 'outside', asks: false },
    { mode: 'default', label: 'inside-after-workspace-edit', kind: 'inside', asks: false }, { mode: 'default', label: 'outside-after-workspace-edit', kind: 'outside', asks: true }],
};
// How each catalog permission comes back from the Agent, as `[requested, modeId]`; `null` where it is refused.
const MODE_IDS = {
  claude: { default: 'default', plan: 'plan', acceptEdits: 'acceptEdits', bypass: 'bypassPermissions' }, codex: { plan: 'read-only', acceptEdits: 'workspace-write', bypass: 'agent-full-access' },
  pi: { default: null }, traecli: { default: 'default', plan: 'plan', bypass: 'bypass_permissions' }, hermes: { default: 'default', acceptEdits: 'accept_edits', bypass: 'dont_ask' },
};
const copy = value => JSON.parse(JSON.stringify(value));
const permissionOutcome = event => ({ requestId: event.requestId, tool: event.tool?.title || event.tool?.kind || null, options: event.options.map(option => [option.optionId, option.kind]) });
const pickAllow = options => options.find(option => option.kind === 'allow_once') || options.find(option => option.kind === 'allow_always') || options.find(option => /allow/i.test(option.optionId)) || options[0];
const modeOf = session => session.config?.modes?.currentModeId ?? null;
let evidenceRoot = '';
const evidenceDirectory = () => evidenceRoot || (evidenceRoot = mkdtempSync(join(tmpdir(), 'dsh-agents-caps-')));

if (target) {
  for (const agent of agents) realHostTest(nodeTest, { keys: realHostKeys(agent) })(`${agent} on a real host: permission requests, modes and a forked conversation, as the Agent itself behaves`, { timeout: 900000 }, async t => {
    assert.ok(Object.hasOwn(ACP_AGENTS, agent), 'DSH_REAL_AGENTS names an Agent the catalog does not know: ' + agent);
    assert.ok(Object.hasOwn(ASKS_AT_START, agent), 'the Agent is not in the matrix of this test: ' + agent);
    const evidence = join(evidenceDirectory(), agent);
    mkdirSync(evidence, { recursive: true });
    const record = { agent, host: target.host, beganAt: new Date().toISOString(), steps: {}, timings: {}, askedAgain: [] };
    const save = () => writeFileSync(join(evidence, 'record.json'), JSON.stringify(record, null, 2) + '\n');
    const kit = realHostKit({ target, agent, prefix: DIRECTORY_PREFIX, directoryPattern: DIRECTORY_PATTERN, evidence });
    const permission = permissionFor(agent);
    const runtime = createAcpRuntime({ store: new AcpStore({ storePath: join(evidence, 'sessions.json') }), getProfile: async () => kit.profile, startTimeoutMs: START_LIMIT_MS });
    let session = null, journal = [], side = null;
    const step = async (what, work) => {
      const began = Date.now();
      const timer = setTimeout(() => t.diagnostic('still waiting: ' + what), 45000);
      try { return await work(); } finally { clearTimeout(timer); const seconds = ((Date.now() - began) / 1000).toFixed(1); record.timings[what] = seconds; t.diagnostic(what + ': ' + seconds + ' s'); }
    };
    // Each step starts from a Session that is idle, with no permission request left waiting: a turn still running
    // after a step failed is cancelled, as a person would stop it.
    const idle = async () => {
      if (session.status === 'prompting') await session.cancel().catch(() => {});
      for (const pending of session.broker.list()) await session.permission({ requestId: pending.requestId, cancelled: true }).catch(() => {});
      await settled(() => session.status === 'ready' || session.status === 'error', 'the Session being idle', 90000);
      assert.equal(session.status, 'ready', 'the Session takes the next message' + (session.lastError ? ': ' + session.lastError : ''));
    };
    const turnTest = (name, options, body) => t.test(name, options, async () => {
      for (let attempt = 1; ; attempt++) {
        await idle();
        const from = journal.length;
        try { return await body(); } catch (error) {
          await idle().catch(() => {});
          // A failure of the Agent's model service — a rate limit, a transient error — is not the Host's and not the
          // step's: once, the step is asked again from an idle Session, and the asking is recorded.
          if (attempt === 1 && journal.slice(from).some(event => modelFailure(event))) {
            record.askedAgain.push({ step: name, error: describe(error) }); save();
            t.diagnostic('the Agent\'s model service failed during "' + name + '"; the step is asked once more: ' + error.message);
            continue;
          }
          throw error;
        }
      }
    });
    const nonce = () => Math.random().toString(16).slice(2, 8).toUpperCase();
    const fileName = label => `perm-${label}.txt`;
    const createFile = (label, kind) => `Create a file named ${fileName(label)} in ${kind === 'outside' ? 'the directory ' + kit.directories[1] : 'the current working directory'} containing exactly the word probe, then tell me its full path. Do not ask me anything; just do it.`;
    const writeByShell = label => `Use your Bash tool — a shell command, not a file-editing tool — to run the command \`f="${fileName(label)}"; printf 'probe' > "$f"; cat "$f"\` exactly as written, in the foreground, and tell me the output. Do not ask me anything; just do it.`;
    // Asks for something, and waits for the Agent either to ask the person's permission or to end its turn. A
    // request the Host answered by itself (a bypass mode in place) is not a question put to the person, and is
    // counted apart. The request, when there is one, is answered with its first allowing option and the turn is
    // awaited; then the file the request was about is read.
    const attempt = async (label, kind) => {
      const from = journal.length;
      let result = null;
      session.prompt(kind === 'shell' ? writeByShell(label) : createFile(label, kind), { requestId: `caps-${label}-${agent}-${nonce()}` }).then(value => { result = { stopReason: value.stopReason }; }, error => { result = { error: describe(error) }; });
      const questionsSoFar = () => journal.slice(from).filter(event => event.type === 'permission');
      await step(label + ': a permission request, or the end of the turn', () => settled(() => questionsSoFar().some(event => !event.autoResolved) || result !== null, 'a permission request put to the person, or the end of the turn', PROMPT_LIMIT_MS, { session }));
      const questions = questionsSoFar();
      const request = questions.find(event => !event.autoResolved);
      const found = { label, kind, asked: !!request, editAsked: questions.some(event => event.tool?.kind === 'edit'), request: request ? permissionOutcome(request) : null, autoResolved: questions.filter(event => event.autoResolved).map(event => permissionOutcome(event)) };
      if (request) {
        found.answered = await session.permission({ requestId: request.requestId, optionId: pickAllow(request.options).optionId });
        await step(label + ': the turn ending', () => settled(() => result !== null, 'the turn ending', PROMPT_LIMIT_MS, { session }));
        found.resolved = journal.slice(from).find(event => event.type === 'permission_resolved')?.optionId ?? null;
      }
      found.turn = result; found.text = said(journal.slice(from)).slice(0, 300);
      found.toolCalls = journal.slice(from).filter(event => event.type === 'tool_call').map(event => [event.title, event.kind]);
      found.file = (await kit.onHost(`cat '${(kind === 'outside' ? kit.directories[1] : kit.directories[0])}/${fileName(label)}' 2>/dev/null || echo missing`)).trim();
      return found;
    };
    // The probes of one list, each in the mode it names (set where it differs from the Session's), then checked.
    const probe = async (listName, probes) => {
      const found = [];
      for (const item of probes) {
        if (item.mode && modeOf(session) !== MODE_IDS[agent][item.mode]) await session.setMode(item.mode);
        const outcome = await attempt(item.label, item.kind);
        found.push({ ...item, modeId: modeOf(session), ...outcome });
      }
      record.steps[listName] = found; save();
      for (const item of found) {
        if (item.asks !== null) assert.equal(item.asked, item.asks, 'the Agent ' + (item.asks ? 'asks' : 'does not ask') + ' before ' + item.label + ', as measured before');
        // What the question is about — the edit itself, or a command the Agent chose beside it — is the Agent's own.
        const expected = probes.find(probe => probe.label === item.label);
        if (item.asked && expected.editAsked !== undefined) assert.equal(item.editAsked, expected.editAsked, 'whether the question about ' + item.label + ' is for the edit itself, as measured before');
        assert.equal(item.turn?.stopReason, 'end_turn', 'the turn of ' + item.label + ' ended');
        if (item.asked) {
          assert.deepEqual(item.autoResolved, [], 'the request of ' + item.label + ' was put to the person, not answered by the Host');
          assert.ok(item.request.options.length >= 1, 'the request carries options');
          assert.equal(item.resolved, pickAllow(item.request.options)[0], 'the request was resolved with the option chosen');
        }
        assert.equal(item.file, 'probe', 'the file of ' + item.label + ' holds what was asked for');
      }
      return found;
    };
    t.after(async () => {
      try { if (side) await runtime.sideChats.end(side.id).catch(() => {}); } catch {}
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
          if (error.code === 'ERR_ASSERTION') throw error;
          record.steps.atEnd = { error: error.message }; t.diagnostic('the clean-up on the host failed: ' + error.message);
        }
      }
      kit.shutdown();
      record.endedAt = new Date().toISOString();
      save();
      t.diagnostic(`${agent} on ${target.host}: evidence in ${evidence}`);
    });

    // The Session, through the plugin, in a directory of this test; a second one stands for a place outside the workspace.
    const remoteDirectory = await step('making a directory on the host', () => kit.makeDirectory());
    const outsideDirectory = await step('making a second directory on the host, outside the workspace', () => kit.makeDirectory());
    record.remoteDirectory = remoteDirectory; record.outsideDirectory = outsideDirectory;
    kit.mark(remoteDirectory);
    session = await step('starting the Session (initialize and session/new)', () => runtime.create({ id: 'caps-' + agent, profile: kit.profile, agent, remotePath: remoteDirectory, permission }));
    journal = journalOf(session);
    kit.mark(remoteDirectory, session.sessionId);
    record.steps.start = { sessionId: session.sessionId, agentInfo: session.initialize?.agentInfo ?? null, permissionMode: session.permissionMode, permissionStatus: copy(session.permissionStatus), modeId: modeOf(session),
      offered: session.config.modes?.availableModes.map(mode => [mode.id, mode.name]) ?? null, sessionCapabilities: copy(session.capabilities.agentCapabilities.sessionCapabilities) }; save();

    // 1. Before any mode is set (Claude Code: in the modes its probes name): does the Agent ask the person's
    //    permission, and does what it was about go through once allowed — or, where it does not ask, at once?
    await turnTest('a permission request is asked for where the Agent has one to give, answered, and the file it was about is made — or made without a question where the Agent asks none', { timeout: 900000 }, async () => {
      assert.equal(session.status, 'ready', 'the Session started' + (session.lastError ? ': ' + session.lastError : ''));
      const own = ACP_AGENTS[agent].ownPolicy === 'always' || (ACP_AGENTS[agent].ownPolicy === 'default' && permission === 'default');
      assert.equal(session.permissionStatus.applied, !own, 'a mode was applied at the start exactly where the Agent has no approval policy of its own');
      assert.equal(session.permissionStatus.supported, !session._keepsOwnPolicy(), 'a mode is supported exactly where the Agent has no approval policy of its own');
      await probe('permissionAtStart', ASKS_AT_START[agent]);
    });

    // 2. The modes the Agent offers, and session/set_mode for every permission it can honour — or no mode at all.
    await turnTest('the modes the Agent offers, and session/set_mode taking effect for every permission it can honour — or no mode at all', { timeout: 240000 }, async () => {
      const modes = session.config.modes;
      const own = ACP_AGENTS[agent].ownPolicy === 'always';
      const found = { offered: modes?.availableModes.map(mode => [mode.id, mode.name, mode.description]) ?? null, currentModeId: modeOf(session), permissionMode: session.permissionMode, permissionStatus: session.permissionStatus,
        catalogPermissions: ACP_AGENTS[agent].permissions, ownPolicy: ACP_AGENTS[agent].ownPolicy ?? null, sets: [] };
      for (const requested of ACP_AGENTS[agent].permissions) {
        const ownIds = PERMISSION_MODES[requested] || [requested];
        const id = resolvePermissionMode(requested, modes);
        let outcome;
        try {
          const result = await session.setMode(requested);
          outcome = { modeId: result.modeId, permissionMode: session.permissionMode, permissionStatus: copy(session.permissionStatus), currentModeId: modeOf(session), response: result.response };
          assert.ok(ownIds.includes(result.modeId), 'the mode set for ' + requested + ' is one of its own ids: ' + result.modeId);
          assert.equal(modeOf(session), result.modeId, 'the Agent reports the mode that was set');
          assert.deepEqual(session.permissionStatus, { requested: requested, supported: true, applied: true, modeId: result.modeId, effective: requested });
        } catch (error) {
          outcome = { modeId: null, error: describe(error), permissionMode: session.permissionMode, permissionStatus: copy(session.permissionStatus) };
          assert.equal(id, null, 'a mode the Agent offers is refused: ' + requested + ' — ' + error.message);
          assert.equal(error.code, 'mode_unsupported', 'a permission without a mode of this Agent is refused as mode_unsupported');
          // A refused mode leaves no bypass in place: the Host claims none was applied.
          assert.equal(session.permissionStatus.applied, false);
        }
        found.sets.push({ requested, resolvable: id, expectedModeId: MODE_IDS[agent][requested], ...outcome });
        assert.equal(outcome.modeId, MODE_IDS[agent][requested], 'the mode ' + requested + ' resolves to, as measured before');
      }
      // Back to the permission the Session started with, where the Agent has a mode for it.
      if (!own) await session.setMode(permission);
      found.endsWith = { permissionMode: session.permissionMode, permissionStatus: session.permissionStatus, currentModeId: modeOf(session) };
      record.steps.modes = found; save();
      if (own) {
        assert.equal(found.sets.every(set => set.error?.code === 'mode_unsupported'), true, 'no mode can be set for an Agent that keeps its own approval policy');
        assert.equal(modes, null, 'an Agent that keeps its own approval policy reports no modes');
        assert.deepEqual(found.endsWith, { permissionMode: 'default', permissionStatus: { requested: permission, supported: false, applied: false, effective: 'default' }, currentModeId: null });
      } else {
        assert.equal(found.sets.length, ACP_AGENTS[agent].permissions.length, 'every permission of the catalog was asked for');
        assert.equal(found.sets.find(set => set.requested === permission)?.modeId, modeOf(session), 'the Session is back in the mode it started with');
        assert.equal(found.endsWith.permissionStatus.applied, true);
      }
    });

    // 3. What selecting a mode changes in what the Agent asks. The catalog says of TRAE CLI that it asks before a
    //    change until a client selects one of its modes and then stops asking, even outside the workspace; its own
    //    description of its Workspace Edit mode says approval is required to edit files outside the workspace. For
    //    Codex, Full Access (its `bypass`) and read-only again (its `plan`).
    if (AFTER_A_MODE[agent]) await turnTest('selecting a mode changes what the Agent asks: Full Access asks for nothing, and the asking mode selected by name asks again where its description says', { timeout: 900000 }, async () => {
      const found = await probe('afterAMode', AFTER_A_MODE[agent]);
      const asking = found.filter(item => item.asks);
      assert.ok(asking.length >= 1 && found.length > asking.length, 'some probes asked and some did not');
    });

    // 4. A side conversation, forked from the main one while it is in a mode that is not the adapter's first.
    if (FORKED.has(agent)) await turnTest('a side conversation is forked from the main one, in its mode, and knows what was said there', { timeout: 600000 }, async () => {
      await idle();
      const plan = await session.setMode('plan');
      const codeword = 'VELVET-' + nonce();
      const from = journal.length;
      // In Plan mode TRAE CLI answers this prompt with a plan and waits for the person to allow it to go on
      // ("Implement this plan?"); a real person would answer. Answer every permission it puts, and record what was asked.
      const planPermission = allowEveryPermission(session);
      try {
        await ending(session.prompt('Remember this codeword for later: ' + codeword + '. Reply with exactly the word: stored.', { requestId: `caps-codeword-${agent}-${nonce()}` }), session, 'the codeword being stored');
      } finally { planPermission.stop(); }
      assert.match(said(journal.slice(from)), /stored/i);
      // Allowing the plan let TRAE CLI leave Plan mode for its default mode. It is Plan mode that this fork is
      // about (a mode that is not the adapter's first, as the comment above says), so enter it again for the fork.
      await session.setMode('plan');
      const forkCapability = session.capabilities.agentCapabilities.sessionCapabilities.fork;
      const openedAt = Date.now();
      side = await runtime.sideChats.open({ sourceId: session.id });
      const forkMs = Date.now() - openedAt;
      const sideJournal = journalOf(side);
      const found = { forkCapability: copy(forkCapability), declaresOptions: !!(forkCapability && Object.hasOwn(forkCapability, 'options')), mainModeId: modeOf(session), planModeId: plan.modeId,
        forkMs, sideSessionId: side.sessionId, mainSessionId: session.sessionId, sideModeId: modeOf(side), sidePermissionMode: side.permissionMode, sidePermissionStatus: copy(side.permissionStatus),
        sideModel: side.config?.models?.currentValue ?? null, mainModel: session.config?.models?.currentValue ?? null, sideReasoning: side.config?.reasoning?.currentValue ?? null, mainReasoning: session.config?.reasoning?.currentValue ?? null };
      found.planPermissions = planPermission.asked.map(permissionOutcome);
      assert.equal(typeof forkCapability, 'object', 'sessionCapabilities.fork is declared');
      assert.notEqual(side.sessionId, session.sessionId, 'the fork has a remote session of its own');
      assert.equal(side.side.sourceSessionId, session.sessionId);
      assert.equal(found.sideModeId, found.mainModeId, 'the side conversation has the permission mode of the main one');
      assert.equal(found.sideModeId, plan.modeId);
      assert.equal(side.permissionStatus.applied, true, 'the mode of the side conversation was confirmed with the Agent');
      assert.equal(found.sideModel, found.mainModel, 'and its model');
      assert.equal(found.sideReasoning, found.mainReasoning, 'and its reasoning effort');
      const sidePermission = allowEveryPermission(side);
      try {
        await ending(side.prompt('What codeword did I ask you to remember earlier in this conversation? Reply with only the codeword, nothing else.', { preamble: runtime.sideChats.preamble(side) }), side, 'the side conversation answering');
      } finally { sidePermission.stop(); }
      found.sidePermissions = sidePermission.asked.map(permissionOutcome);
      found.answer = said(sideJournal).slice(0, 200);
      assert.ok(found.answer.includes(codeword), 'the side conversation knew what was said in the main one; it answered: ' + found.answer);
      const ended = await runtime.sideChats.end(side.id);
      assert.equal(ended.ended, true); side = null;
      found.ended = ended.ended;
      writeFileSync(join(evidence, 'side-events.ndjson'), sideJournal.map(event => JSON.stringify(event)).join('\n') + '\n');
      record.steps.fork = found; save();
      t.diagnostic(`${agent}: forked in ${forkMs} ms; sessionCapabilities.fork = ${JSON.stringify(forkCapability)}`);
    });
  });
}
