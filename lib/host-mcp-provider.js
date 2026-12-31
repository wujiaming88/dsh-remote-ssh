/** Host-side MCP over ACP provider for the local DSH workspace + remote Agent Runtime mode. */
import { McpOverAcpProvider } from '@agentclientprotocol/sdk/experimental/v2/unstable';
import { fromMcpServer } from '@agentclientprotocol/sdk/experimental/mcp-server';
import { McpServer, fromJsonSchema } from '@modelcontextprotocol/server';

const SERVER_NAME = 'dsh';
const SERVER_ID = 'dsh-host-tools';

/**
 * Build the ACP MCP provider backed by a Host bridge. The bridge is supplied by
 * the plugin Host and owns tool discovery, permission checks and execution.
 * `listTools` returns { name, description, parameters, annotations? } entries;
 * `callTool` returns { content, isError } in MCP content shape.
 */
export function createHostMcp({ bridge, serverName = SERVER_NAME, serverId = SERVER_ID, maxActiveRequests = 16, getPermissionMode } = {}) {
  if (!bridge || typeof bridge.listTools !== 'function' || typeof bridge.callTool !== 'function') throw new TypeError('Host MCP bridge requires listTools and callTool');
  const provider = new McpOverAcpProvider();
  const tools = fromMcpServer(async (ctx, attribution) => {
    const server = new McpServer({ name: serverName, version: '1.0.0' });
    const listed = await bridge.listTools({ sessionId: attribution.sessionId });
    for (const tool of Array.isArray(listed) ? listed : []) {
      if (!tool || typeof tool.name !== 'string' || !tool.name) continue;
      const parameters = tool.parameters && typeof tool.parameters === 'object' ? tool.parameters : { type: 'object', properties: {} };
      server.registerTool(tool.name, {
        description: typeof tool.description === 'string' ? tool.description : '',
        inputSchema: fromJsonSchema(parameters),
        ...(tool.annotations && typeof tool.annotations === 'object' ? { annotations: tool.annotations } : {})
      }, async (args) => {
        try {
          const permission = typeof getPermissionMode === 'function' ? getPermissionMode() : undefined;
          const result = await bridge.callTool({ name: tool.name, arguments: args ?? {}, sessionId: attribution.sessionId, toolCallId: attribution.toolCallId, signal: ctx?.requestInfo?.signal, permission });
          return { content: Array.isArray(result?.content) ? result.content : [], isError: result?.isError === true };
        } catch (error) {
          return { content: [{ type: 'text', text: String(error?.message || error || 'Host tool failed') }], isError: true };
        }
      });
    }
    return server;
  });
  return {
    provider,
    tools,
    register(context) {
      return provider.registerServer(context, { name: serverName, serverId, handler: tools.handler, maxActiveRequests });
    },
    async close() {
      try { await tools.close(); } catch {}
    }
  };
}
