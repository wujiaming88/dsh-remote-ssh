import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { createHostMcp } from '../lib/host-mcp-provider.js';

const require = createRequire(import.meta.url);
const sdkRoot = resolve(dirname(require.resolve('@agentclientprotocol/sdk')), '../../..');
const { connectionContextOf } = await import(pathToFileURL(join(sdkRoot, 'dist/core/connection-access.js')).href);
const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
const envelope = (overrides = {}) => ({ serverId: 'dsh-host-tools', requestId: 1, method: 'tools/list', params: { _meta: meta }, ...overrides });
const connection = () => { const agent = {}; agent[connectionContextOf] = () => agent; return { agent, context: { [connectionContextOf]: () => agent } }; };

test('Host MCP provider validates its bridge and serves tools/list and tools/call over ACP', async () => {
  assert.throws(() => createHostMcp({}), /requires listTools and callTool/);
  const calls = [];
  const host = createHostMcp({ bridge: {
    listTools: async args => { calls.push(['list', args]); return [{ name: 'echo', description: 'Echo', parameters: { type: 'object', properties: { message: { type: 'string' } }, required: ['message'] }, annotations: { readOnlyHint: true } }]; },
    callTool: async args => { calls.push(['call', args]); return { content: [{ type: 'text', text: 'ECHO:' + args.arguments.message }], isError: false }; }
  }, getPermissionMode: () => ({ permission: 'plan', agent: 'claude' }) });
  const { agent, context } = connection();
  const registration = host.register(context);
  assert.deepEqual(registration.declaration, { type: 'acp', name: 'dsh', serverId: 'dsh-host-tools' });
  const listed = await host.provider.handleRequest({ agent, params: envelope(), signal: new AbortController().signal });
  assert.equal(listed.result.tools[0].name, 'echo'); assert.equal(listed.result.tools[0].annotations.readOnlyHint, true);
  assert.deepEqual(calls[0], ['list', { sessionId: undefined }]);
  const controller = new AbortController();
  const called = await host.provider.handleRequest({ agent, params: envelope({ requestId: 2, method: 'tools/call', params: { _meta: meta, name: 'echo', arguments: { message: 'hello' } }, sessionId: 's1', toolCallId: 't1' }), signal: controller.signal });
  assert.equal(called.result.content[0].text, 'ECHO:hello'); assert.equal(called.result.isError, false);
  const calledArgs = calls.find(([kind]) => kind === 'call')[1];
  assert.equal(calledArgs.name, 'echo'); assert.deepEqual(calledArgs.arguments, { message: 'hello' });
  assert.equal(calledArgs.sessionId, 's1'); assert.equal(calledArgs.toolCallId, 't1'); assert.equal(calledArgs.signal instanceof AbortSignal, true);
  assert.deepEqual(calledArgs.permission, { permission: 'plan', agent: 'claude' });
  assert.throws(() => host.register(context), /already registered/);
  await host.close();
});

test('Host MCP provider turns bridge failures into tool errors and reports server tool errors', async () => {
  const host = createHostMcp({ bridge: {
    listTools: async () => [{ name: 'fail', description: '', parameters: { type: 'object', properties: {} } }, { name: 'bad', description: '', parameters: { type: 'object', properties: {} } }],
    callTool: async ({ name }) => { if (name === 'fail') throw new Error('bridge exploded'); return { content: [{ type: 'text', text: 'nope' }], isError: true }; }
  } });
  const { agent, context } = connection(); host.register(context);
  const failed = await host.provider.handleRequest({ agent, params: envelope({ requestId: 2, method: 'tools/call', params: { _meta: meta, name: 'fail', arguments: {} } }), signal: new AbortController().signal });
  assert.equal(failed.result.isError, true); assert.match(failed.result.content[0].text, /bridge exploded/);
  const bad = await host.provider.handleRequest({ agent, params: envelope({ requestId: 3, method: 'tools/call', params: { _meta: meta, name: 'bad', arguments: {} } }), signal: new AbortController().signal });
  assert.equal(bad.result.isError, true); assert.equal(bad.result.content[0].text, 'nope');
  await host.close();
});

test('Host MCP provider supports custom names and unregisters its server on close', async () => {
  const host = createHostMcp({ bridge: { listTools: async () => [], callTool: async () => ({ content: [] }) }, serverName: 'custom', serverId: 'custom-id', maxActiveRequests: 1 });
  const { agent, context } = connection();
  const registration = host.register(context);
  assert.deepEqual(registration.declaration, { type: 'acp', name: 'custom', serverId: 'custom-id' });
  await registration.dispose();
  await assert.rejects(host.provider.handleRequest({ agent, params: envelope({ serverId: 'custom-id' }), signal: new AbortController().signal }), /MCP server registration unavailable/);
  await host.close();
});
