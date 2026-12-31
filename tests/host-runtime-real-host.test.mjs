import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { markRenderChild, stopUnlessElectron } from './helpers/render-child.mjs';
import { realHostTest, realHostKeys, REAL_HOST_LOCK_WAIT_MS } from './helpers/real-host-lock.mjs';
stopUnlessElectron('host-runtime-real-host.test.mjs');
const installed = !!process.versions.electron && !!process.env.DSH_INSTALL_DIR;
const target = process.env.DSH_REAL_HOST ? JSON.parse(process.env.DSH_REAL_HOST) : null;
const hostTest = realHostTest(test, { keys: realHostKeys('claude', 'codex') });
if (installed) registerHooks({ resolve(specifier, context, next) {
  return next(specifier, specifier.startsWith('@deepseek-ai/') || specifier === 'zod' ? { ...context, parentURL: pathToFileURL(process.env.DSH_INSTALL_DIR + '/package.json').href } : context);
} });
const modules = installed && target ? await Promise.all([
  import('@deepseek-ai/cordis'), import('@deepseek-ai/dsh-session-store'), import('@deepseek-ai/dsh-session-data-persisted'), import('@deepseek-ai/dsh-session-projection'), import('@deepseek-ai/dsh-session-projection-cache'),
  import('@deepseek-ai/dsh-storage'), import('@deepseek-ai/dsh-storage-json'), import('@deepseek-ai/dsh-storage-domain'), import('@deepseek-ai/dsh-session-persistence-jsonl'),
  import('@deepseek-ai/dsh-workspace'), import('@deepseek-ai/dsh-agent'), import('@deepseek-ai/dsh-agent-loop'), import('@deepseek-ai/dsh-session-query'), import('@deepseek-ai/dsh-session-title'),
  import('@deepseek-ai/dsh-attachment-local'), import('@deepseek-ai/dsh-fs-local'), import('@deepseek-ai/dsh-api-session-controller'), import('@deepseek-ai/dsh-system-prompt'), import('@deepseek-ai/dsh-tools'), import('@deepseek-ai/dsh-tool-registry-native'),
  import('@deepseek-ai/dsh-agent-default-model'), import('@deepseek-ai/dsh-working-directory'), import('@deepseek-ai/dsh-tool-fs'), import('../lib/config.js'), import('../lib/index.js')
]) : [];
const [cordis, sessionModule, dataModule, projectionModule, cacheModule, storage, storageJson, storageDomain, persistence, workspaceModule, agentModule, agentLoopModule, queryModule, titleModule, attachmentModule, fsModule, controllerModule, promptModule, toolsModule, registryModule, defaultModelModule, workingDirectoryModule, toolFsModule, configModule, hostModule] = modules;

async function world(dir) {
  mkdirSync(join(dir, 'mirror'));
  const { WorkspaceRegistry } = workspaceModule, { AgentRegistry } = agentModule, { AgentLoop } = agentLoopModule;
  const { SessionQueryEngine } = queryModule, { SessionTitleService } = titleModule, { LocalAttachmentStore } = attachmentModule, { LocalFileSystem } = fsModule;
  const root = new cordis.Context(); const routes = new Map();
  root.provide('webServer', { protocol: 'http:', port: 45678, register: route => { routes.set(route.path, route); return () => routes.delete(route.path); } });
  root.provide('connection', { admit: () => ({ peer: { principal: { kind: 'owner' } } }) });
  root.provide('connection:authentication', { register: () => () => {}, authenticate: () => undefined });
  await root.plugin(sessionModule.SessionStore); await root.plugin(dataModule.PersistedSessionDataService); await root.plugin(projectionModule.SessionProjectionRegistry);
  await root.plugin(persistence, { root: join(dir, 'native-logs'), compression: 'none' });
  await root.plugin(storage.Storage); await root.plugin(storageJson, { root: join(dir, 'native-storage') }); await root.plugin(storageDomain, { backend: 'json' });
  await root.plugin(cacheModule.SessionProjectionCache, { writeEveryEvents: 1000, writeIntervalMs: 60000 });
  await root.plugin(WorkspaceRegistry);
  await root.plugin(promptModule.default, {}); await root.plugin(toolsModule.default); await root.plugin(registryModule);
  await root.plugin(workingDirectoryModule.default, {});
  await root.plugin(LocalFileSystem, { cwd: dir });
  await root.plugin(toolFsModule, { readImage: false });
  root.provide('llm', { prepareCall: async config => ({ config, stream() { throw new Error('native model call not expected'); } }), stream() { throw new Error('native model call not expected'); } });
  await root.plugin(AgentRegistry); await root.plugin(AgentLoop, { maxParallelToolCalls: 1 });
  await root.plugin(SessionQueryEngine); await root.plugin(SessionTitleService, { fallbackMaxWords: 5, fallbackMaxBytes: 100, maxTitleBytes: 200 });
  await root.plugin(LocalAttachmentStore, { dshHome: dir });
  root.provide('profileContext', { dir }); root.provide('remoteAccess', { decide: () => ({ kind: 'allow' }) });
  await root.plugin(defaultModelModule.default, { provider: 'fixture', model: 'native' });
  root.provide('typertGateway', {}); root.provide('typert', { resources: { register() {} }, lookups: { configure() {} }, contexts: { configureHost() {} } });
  root.provide('fileUploads', { registerAgentResolver() { return () => {}; }, bindPrompt() { return { commit() {}, [Symbol.dispose]() {} }; } });
  await root.plugin(controllerModule.default);
  const profile = { id: 'real', name: target.name || target.host, host: target.host, user: target.user, port: target.port || 22, authMethod: target.authMethod || 'kerberos', keyPath: '', proxyJump: '', remoteRoot: target.remoteRoot || '~' };
  const raw = { schemaVersion: 3, profiles: [profile], workspacesV3: [] };
  const config = configModule.Config(raw);
  root.provide('configEditor', { edit: async (_entry, change) => { const next = change(raw); Object.assign(raw, next); const refs = configModule.Config(next); for (const key of Object.keys(refs)) config[key] = refs[key]; } });
  const pluginContext = root.extend({ fiber: Object.assign(Object.create(root.fiber), { entry: { id: 'real-host-runtime-entry' } }) });
  const sleepInhibitorFactory = () => ({ update() {}, dispose() {}, get active() { return false; } });
  const kerberosManagerFactory = () => ({ state: () => ({ enabled: false, managed: false, supported: true, phase: 'disabled', credential: 'external' }), update: async () => {}, beforeSsh: async () => ({}), dispose() {} });
  const startHost = () => hostModule.createHost(pluginContext, config, { sleepInhibitorFactory, kerberosManagerFactory });
  const host = await startHost();
  return { root, host, startHost, profile };
}

async function until(read, what, limitMs = 180000) {
  const end = Date.now() + limitMs;
  for (;;) { const value = await read(); if (value) return value; if (Date.now() > end) throw new Error(what + ' was not reached in time'); await new Promise(resolve => setTimeout(resolve, 1000)); }
}

async function runAgent(agent) {
  const dir = mkdtempSync(join(tmpdir(), 'host-runtime-real-'));
  let w, started;
  try {
    w = await world(dir);
    const created = await w.host.api.createHostRuntimeWorkspace({ path: dir });
    assert.equal(created.ok, true);
    const session = await w.root.sessionController.commands.create({ workspaceId: created.workspaceId });
    const selected = await w.host.api.selectSessionBackend({ sessionId: session.sessionId, backend: { type: agent, permission: 'acceptEdits', runtimeProfileId: w.profile.id } });
    assert.equal(selected.hostRuntime, true);
    started = await w.host.api.acpStart({ dshSessionId: session.sessionId });
    assert.equal(started.session.status, 'ready');
    const id = started.session.id;
    const file = join(dir, 'from-host.txt');
    const text = 'Use the dsh MCP server tool named write to write the file ' + file + ' with exactly the content HOST_RUNTIME_OK (no trailing newline). Then use the dsh MCP server tool named read to read that same file. Reply with exactly the text you read, and nothing else.';
    const receipt = await w.host.api.acpQueue({ id, dshSessionId: session.sessionId, text, requestId: 'real-runtime-1', references: [] }, () => true);
    assert.equal(receipt.ok, true);
    const events = await until(async () => { const page = await w.host.api.acpEvents({ id, dshSessionId: session.sessionId, tail: true, limit: 400 }); return (page.events || []).some(event => event.type === 'stop' && event.turnId === receipt.turnId) ? page.events : null; }, 'the remote turn to end');
    assert.equal(existsSync(file), true, 'the Host write tool created the local file');
    assert.equal(readFileSync(file, 'utf8'), 'HOST_RUNTIME_OK');
    assert.ok(events.some(event => event.type === 'tool_call' && (event.name === 'mcp__dsh__write' || event.title === 'dsh: write' || event.name === 'write')), 'the remote Agent called the Host write tool');
    assert.ok(events.filter(event => event.type === 'text').map(event => event.text).join('').includes('HOST_RUNTIME_OK'), 'the remote Agent read the Host file');
    await w.host.api.acpClose({ id, dshSessionId: session.sessionId, confirm: true });
  } finally {
    if (w) { try { await w.host.dispose(); } catch {} try { await w.root.fiber.dispose(); } catch {} }
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runResume(agent) {
  const dir = mkdtempSync(join(tmpdir(), 'host-runtime-resume-'));
  let w, id, sessionId, originalSessionId;
  try {
    w = await world(dir);
    const created = await w.host.api.createHostRuntimeWorkspace({ path: dir });
    const session = await w.root.sessionController.commands.create({ workspaceId: created.workspaceId });
    sessionId = session.sessionId;
    await w.host.api.selectSessionBackend({ sessionId, backend: { type: agent, permission: 'acceptEdits', runtimeProfileId: w.profile.id } });
    const started = await w.host.api.acpStart({ dshSessionId: sessionId });
    id = started.session.id; originalSessionId = started.session.sessionId;
    const file = join(dir, 'first.txt');
    const first = 'Use the dsh MCP server tool named write to write the file ' + file + ' with exactly the content HOST_RUNTIME_OK. Then reply with exactly the word SAVED, and nothing else.';
    const firstReceipt = await w.host.api.acpQueue({ id, dshSessionId: sessionId, text: first, requestId: 'resume-first', references: [] }, () => true);
    await until(async () => { const page = await w.host.api.acpEvents({ id, dshSessionId: sessionId, tail: true, limit: 400 }); return (page.events || []).some(event => event.type === 'stop' && event.turnId === firstReceipt.turnId) ? true : null; }, 'the first remote turn to end');
    assert.equal(readFileSync(file, 'utf8'), 'HOST_RUNTIME_OK');
    // The Host exits without ending the Session; the next Host must resume the same remote conversation.
    await w.host.dispose();
    w.host = await w.startHost();
    const resumed = await w.host.api.acpResume({ id, dshSessionId: sessionId });
    assert.equal(resumed.ok, true); assert.equal(resumed.session.status, 'ready'); assert.equal(resumed.session.sessionId, originalSessionId, 'the same remote Agent session was resumed');
    const secondFile = join(dir, 'second.txt');
    const second = 'What exact text did you write to the file ' + file + '? Use the dsh MCP server tool named write to write ' + secondFile + ' with exactly the content RESUME_OK. Reply with the text you remember from the first file, and nothing else.';
    const secondReceipt = await w.host.api.acpQueue({ id, dshSessionId: sessionId, text: second, requestId: 'resume-second', references: [] }, () => true);
    const events = await until(async () => { const page = await w.host.api.acpEvents({ id, dshSessionId: sessionId, tail: true, limit: 400 }); return (page.events || []).some(event => event.type === 'stop' && event.turnId === secondReceipt.turnId) ? page.events : null; }, 'the resumed remote turn to end');
    assert.equal(readFileSync(secondFile, 'utf8'), 'RESUME_OK', 'Host tools work after resume');
    assert.ok(events.filter(event => event.type === 'text').map(event => event.text).join('').includes('HOST_RUNTIME_OK'), 'the remote Agent remembered the first turn');
    await w.host.api.acpClose({ id, dshSessionId: sessionId, confirm: true });
  } finally {
    if (w) { try { await w.host?.dispose(); } catch {} try { await w.root.fiber.dispose(); } catch {} }
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runPtcRoot(agent) {
  const dir = mkdtempSync(join(tmpdir(), 'host-runtime-ptc-'));
  let w, disposeRoot;
  try {
    w = await world(dir);
    const created = await w.host.api.createHostRuntimeWorkspace({ path: dir });
    const session = await w.root.sessionController.commands.create({ workspaceId: created.workspaceId });
    const found = await w.root.sessionController.resolveAgent(session.sessionId);
    assert.ok(found.agent, 'the native DSH Agent exists');
    // Reproduce the profile's default PTC preset: its model-visible root lists
    // only run_code, while the Host tools are the registrations the root binds.
    const runCode = { name: 'run_code', description: 'program entry', parameters: { type: 'object', properties: { code: { type: 'string' } } } };
    disposeRoot = found.agent.ctx.tools.setRoot({ register: () => () => {}, include: () => () => {},
      get: name => name === 'run_code' ? runCode : undefined, getAll: () => [runCode] });
    const selected = await w.host.api.selectSessionBackend({ sessionId: session.sessionId, backend: { type: agent, permission: 'acceptEdits', runtimeProfileId: w.profile.id } });
    assert.equal(selected.hostRuntime, true);
    const started = await w.host.api.acpStart({ dshSessionId: session.sessionId });
    assert.equal(started.session.status, 'ready');
    const id = started.session.id;
    const file = join(dir, 'from-ptc.txt');
    const text = 'Use the dsh MCP server tool named write to write the file ' + file + ' with exactly the content PTC_ROOT_OK (no trailing newline). Then use the dsh MCP server tool named read to read that same file. Reply with exactly the text you read, and nothing else.';
    const receipt = await w.host.api.acpQueue({ id, dshSessionId: session.sessionId, text, requestId: 'real-runtime-ptc', references: [] }, () => true);
    const events = await until(async () => { const page = await w.host.api.acpEvents({ id, dshSessionId: session.sessionId, tail: true, limit: 400 }); return (page.events || []).some(event => event.type === 'stop' && event.turnId === receipt.turnId) ? page.events : null; }, 'the remote turn with a PTC tool root to end');
    assert.equal(existsSync(file), true, 'the Host write tool created the local file while the DSH root is PTC');
    assert.equal(readFileSync(file, 'utf8'), 'PTC_ROOT_OK');
    assert.ok(events.some(event => event.type === 'tool_call' && (event.name === 'mcp__dsh__write' || event.title === 'dsh: write' || event.name === 'write')), 'the remote Agent called the Host write tool');
    assert.ok(events.filter(event => event.type === 'text').map(event => event.text).join('').includes('PTC_ROOT_OK'), 'the remote Agent read the Host file');
    await w.host.api.acpClose({ id, dshSessionId: session.sessionId, confirm: true });
  } finally {
    try { disposeRoot?.(); } catch {}
    if (w) { try { await w.host.dispose(); } catch {} try { await w.root.fiber.dispose(); } catch {} }
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runLocalCwd(agent) {
  const dir = mkdtempSync(join(tmpdir(), 'host-runtime-cwd-'));
  let w;
  try {
    w = await world(dir);
    const created = await w.host.api.createHostRuntimeWorkspace({ path: dir });
    const session = await w.root.sessionController.commands.create({ workspaceId: created.workspaceId });
    const selected = await w.host.api.selectSessionBackend({ sessionId: session.sessionId, backend: { type: agent, permission: 'acceptEdits', runtimeProfileId: w.profile.id } });
    assert.equal(selected.hostRuntime, true);
    const started = await w.host.api.acpStart({ dshSessionId: session.sessionId });
    assert.equal(started.session.status, 'ready');
    const id = started.session.id;
    const text = 'Use the dsh MCP server tool named write to write the file cwd-check.txt (a relative path; do not add any directory prefix) with exactly the content CWD_OK (no trailing newline). Then use the dsh MCP server tool named read to read cwd-check.txt. Reply with exactly the text you read, and nothing else.';
    const receipt = await w.host.api.acpQueue({ id, dshSessionId: session.sessionId, text, requestId: 'real-runtime-cwd', references: [] }, () => true);
    const events = await until(async () => { const page = await w.host.api.acpEvents({ id, dshSessionId: session.sessionId, tail: true, limit: 400 }); return (page.events || []).some(event => event.type === 'stop' && event.turnId === receipt.turnId) ? page.events : null; }, 'the remote turn with a relative Host tool path to end');
    assert.equal(readFileSync(join(dir, 'cwd-check.txt'), 'utf8'), 'CWD_OK', 'a relative Host tool path resolves in the selected local directory');
    const said = events.filter(event => event.type === 'text').map(event => event.text).join('');
    assert.ok(said.includes('CWD_OK'), 'the remote Agent read the local file back');
    await w.host.api.acpClose({ id, dshSessionId: session.sessionId, confirm: true });
  } finally {
    if (w) { try { await w.host.dispose(); } catch {} try { await w.root.fiber.dispose(); } catch {} }
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runAcceptApproval() {
  const dir = mkdtempSync(join(tmpdir(), 'host-runtime-approval-'));
  let w;
  try {
    w = await world(dir);
    const { defineTool } = await import('@deepseek-ai/dsh-tools');
    const sandboxModes = [];
    w.root.tools.register(defineTool({
      name: 'bash',
      description: 'Run a shell command on the local DSH Host (test double).',
      parameters: { command: { type: 'string', required: true } },
      output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute: async (args, exec) => {
        const events = await exec.agent.session.readEvents();
        sandboxModes.push([...events].reverse().find(event => event.type === 'sandbox/mode')?.data?.mode ?? null);
        const output = String(args.command).includes('AUTO_OK') ? 'AUTO_OK' : 'ACCEPT_OK';
        writeFileSync(join(dir, output === 'AUTO_OK' ? 'auto-check.txt' : 'accept-check.txt'), output);
        return { command: args.command, output };
      }
    }));
    const created = await w.host.api.createHostRuntimeWorkspace({ path: dir });
    const session = await w.root.sessionController.commands.create({ workspaceId: created.workspaceId });
    await w.host.api.selectSessionBackend({ sessionId: session.sessionId, backend: { type: 'claude', permission: 'acceptEdits', runtimeProfileId: w.profile.id } });
    const started = await w.host.api.acpStart({ dshSessionId: session.sessionId });
    assert.equal(started.session.status, 'ready');
    const id = started.session.id;
    const text = 'Use the dsh MCP server tool named bash to run the shell command `printf ACCEPT_OK > accept-check.txt`. Reply with exactly ACCEPT_OK and nothing else.';
    const receipt = await w.host.api.acpQueue({ id, dshSessionId: session.sessionId, text, requestId: 'real-runtime-approval', references: [] }, () => true);
    const permission = await until(async () => {
      const page = await w.host.api.acpEvents({ id, dshSessionId: session.sessionId, tail: true, limit: 500 });
      return (page.events || []).find(event => event.type === 'permission' && !event.autoResolved && event.tool?.toolCallId) || null;
    }, 'the Host bash permission request');
    const allow = permission.options.find(option => option.kind === 'allow_once');
    assert.ok(allow, 'the request offers Allow once');
    const answered = await w.host.api.acpPermission({ id, dshSessionId: session.sessionId, requestId: permission.requestId, optionId: allow.optionId });
    assert.equal(answered.ok, true);
    const events = await until(async () => { const page = await w.host.api.acpEvents({ id, dshSessionId: session.sessionId, tail: true, limit: 500 }); return (page.events || []).some(event => event.type === 'stop' && event.turnId === receipt.turnId) ? page.events : null; }, 'the remote turn after the Host bash approval to end');
    assert.equal(existsSync(join(dir, 'accept-check.txt')), true, 'the approved Host bash ran');
    assert.equal(readFileSync(join(dir, 'accept-check.txt'), 'utf8'), 'ACCEPT_OK');
    const said = events.filter(event => event.type === 'text').map(event => event.text).join('');
    assert.ok(said.includes('ACCEPT_OK'), 'the remote Agent received the Host bash result');
    assert.equal(sandboxModes[0], 'workspace-write', 'Accept edits runs the approved Host bash in workspace-write');
    const switched = await w.host.api.acpSetMode({ id, dshSessionId: session.sessionId, modeId: 'auto' });
    assert.equal(switched.ok, true);
    assert.equal(switched.session.permission, 'default', 'Claude auto mode maps to the default Host policy');
    const autoText = 'Use the dsh MCP server tool named bash to run the shell command `printf AUTO_OK > auto-check.txt`. Reply with exactly AUTO_OK and nothing else.';
    const autoReceipt = await w.host.api.acpQueue({ id, dshSessionId: session.sessionId, text: autoText, requestId: 'real-runtime-approval-auto', references: [] }, () => true);
    const autoPermission = await until(async () => {
      const page = await w.host.api.acpEvents({ id, dshSessionId: session.sessionId, tail: true, limit: 500 });
      return (page.events || []).find(event => event.type === 'permission' && !event.autoResolved && event.tool?.toolCallId && event.requestId !== permission.requestId) || null;
    }, 'the Host bash permission request in Auto mode');
    const autoAllow = autoPermission.options.find(option => option.kind === 'allow_once');
    assert.ok(autoAllow, 'the Auto-mode request offers Allow once');
    const autoAnswered = await w.host.api.acpPermission({ id, dshSessionId: session.sessionId, requestId: autoPermission.requestId, optionId: autoAllow.optionId });
    assert.equal(autoAnswered.ok, true);
    const autoEvents = await until(async () => { const page = await w.host.api.acpEvents({ id, dshSessionId: session.sessionId, tail: true, limit: 500 }); return (page.events || []).some(event => event.type === 'stop' && event.turnId === autoReceipt.turnId) ? page.events : null; }, 'the remote Auto-mode turn after the Host bash approval to end');
    assert.equal(readFileSync(join(dir, 'auto-check.txt'), 'utf8'), 'AUTO_OK', 'the approved Auto-mode Host bash ran');
    assert.ok(autoEvents.filter(event => event.type === 'text').map(event => event.text).join('').includes('AUTO_OK'), 'the remote Agent received the Auto-mode Host bash result');
    assert.equal(sandboxModes.at(-1), 'workspace-write', 'Auto mode approval runs in workspace-write, not the read-only sandbox');
    await w.host.api.acpClose({ id, dshSessionId: session.sessionId, confirm: true });
  } finally {
    if (w) { try { await w.host.dispose(); } catch {} try { await w.root.fiber.dispose(); } catch {} }
    rmSync(dir, { recursive: true, force: true });
  }
}

async function runInterrupted(agent) {
  const dir = mkdtempSync(join(tmpdir(), 'host-runtime-interrupt-'));
  let w, sessionId, id;
  try {
    w = await world(dir);
    const created = await w.host.api.createHostRuntimeWorkspace({ path: dir });
    const session = await w.root.sessionController.commands.create({ workspaceId: created.workspaceId });
    sessionId = session.sessionId;
    await w.host.api.selectSessionBackend({ sessionId, backend: { type: agent, permission: 'acceptEdits', runtimeProfileId: w.profile.id } });
    const started = await w.host.api.acpStart({ dshSessionId: sessionId });
    id = started.session.id;
    const text = 'Write a detailed 5000-word history of computing, in English, with section headings. Do not use any tools.';
    const receipt = await w.host.api.acpQueue({ id, dshSessionId: sessionId, text, requestId: 'interrupt-1', references: [] }, () => true);
    await until(async () => { const page = await w.host.api.acpEvents({ id, dshSessionId: sessionId, tail: true, limit: 400 }); const list = page.events || []; return list.some(event => event.type === 'turn_start' && event.turnId === receipt.turnId) && list.some(event => event.type === 'thought' || event.type === 'text') ? true : null; }, 'the long remote turn to start', 60000);
    await w.host.dispose();
    await new Promise(resolve => setTimeout(resolve, 2000));
    w.host = await w.startHost();
    const resumed = await w.host.api.acpResume({ id, dshSessionId: sessionId, autoContinue: true });
    assert.equal(resumed.ok, true); assert.ok(['ready', 'prompting'].includes(resumed.session.status), 'resume returned with the continuation turn started or ready');
    const events = await until(async () => { const page = await w.host.api.acpEvents({ id, dshSessionId: sessionId, tail: true, limit: 500 }); const list = page.events || []; const prompt = list.find(event => event.type === 'user_message' && typeof event.text === 'string' && event.text.startsWith('The local DSH Host reconnected')); if (prompt) return list; return null; }, 'the automatic continuation prompt', 60000);
    assert.ok(events.some(event => event.type === 'user_message' && event.text.startsWith('The local DSH Host reconnected')), 'the Host sent a continuation prompt, not the original message');
    assert.equal(events.filter(event => event.type === 'user_message' && event.text === text).length, 1, 'the original user message was not resent');
    assert.ok(events.some(event => event.type === 'error' && ['host_interrupted', 'runtime_shutdown'].includes(event.code)), 'the interrupted turn was marked');
    await w.host.api.acpClose({ id, dshSessionId: sessionId, confirm: true });
  } finally {
    if (w) { try { await w.host?.dispose(); } catch {} try { await w.root.fiber.dispose(); } catch {} }
    rmSync(dir, { recursive: true, force: true });
  }
}

if (!installed) {
  test('a Host Runtime Session on a real host calls local DSH tools through MCP over ACP', { skip: !target }, () => {
    assert.ok(process.env.DSH_NODE_EXECUTABLE, 'DSH_NODE_EXECUTABLE is required');
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }; markRenderChild(env);
    const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, ['--test', fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 720000 + REAL_HOST_LOCK_WAIT_MS, killSignal: 'SIGKILL' });
    assert.equal(result.status, 0, result.stdout + result.stderr); process.stdout.write(result.stdout);
  });
} else if (target) {
  for (const agent of ['claude', 'codex']) hostTest('on a real host: ' + agent + ' uses the local DSH write and read tools through MCP over ACP', { timeout: 300000 }, async () => { await runAgent(agent); });
  for (const agent of ['claude', 'codex']) hostTest('on a real host: ' + agent + ' resumes its remote Agent session after a Host restart', { timeout: 300000 }, async () => { await runResume(agent); });
  for (const agent of ['claude', 'codex']) hostTest('on a real host: ' + agent + ' uses Host tools when its DSH preset has a PTC tool root', { timeout: 300000 }, async () => { await runPtcRoot(agent); });
  for (const agent of ['claude', 'codex']) hostTest('on a real host: ' + agent + ' resolves Host tool relative paths in the selected local directory', { timeout: 300000 }, async () => { await runLocalCwd(agent); });
  hostTest('on a real host: claude asks before a non-edit Host tool in Accept edits and Auto, and runs it once allowed', { timeout: 300000 }, async () => { await runAcceptApproval(); });
  for (const agent of ['claude', 'codex']) hostTest('on a real host: ' + agent + ' marks an interrupted turn and auto-continues once after Host recovery', { timeout: 360000 }, async () => { await runInterrupted(agent); });
}
