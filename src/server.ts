import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { ProxyOrchestrator } from './proxy.js';
import { implementationInfo } from './package-info.js';

export class MCPServer {
  private proxy: ProxyOrchestrator;

  constructor(proxy: ProxyOrchestrator) {
    this.proxy = proxy;
  }

  async handleListTools(): Promise<{ tools: Tool[] }> {
    try {
      await this.proxy.refresh();
    } catch (error) {
      console.error(`Could not refresh tools, serving the last list: ${(error as Error).message}`);
    }

    return {
      tools: this.proxy
        .getCachedTools()
        .map((t) => ({ ...t, inputSchema: { type: 'object', ...t.inputSchema } }) as Tool),
    };
  }

  async handleCallTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<{ content?: unknown[]; isError?: boolean }> {
    const allowed = this.proxy.isToolAllowed(name);
    // Written before forwarding: if the audit log cannot be written, the call does not run.
    this.proxy.record({ event: 'call', tool: name, decision: allowed ? 'allow' : 'deny' });

    if (!allowed) {
      throw {
        code: -32601,
        message: `Tool not found: ${name}`,
      };
    }

    const connection = this.proxy.getUpstreamConnection();
    const result = await connection.callTool(name, args || {}, signal);
    return result as { content?: unknown[]; isError?: boolean };
  }

  supportsResources(): boolean {
    return true;
  }

  supportsPrompts(): boolean {
    return true;
  }
}

export async function createMCPServer(proxy: ProxyOrchestrator): Promise<Server> {
  const server = new Server(implementationInfo, {
    capabilities: {
      tools: { listChanged: true },
    },
  });
  const handlers = new MCPServer(proxy);

  server.setRequestHandler(ListToolsRequestSchema, () => handlers.handleListTools());

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: args } = request.params;
    return handlers.handleCallTool(name, args || {}, extra.signal);
  });

  proxy.onToolsChanged(() => {
    server.sendToolListChanged().catch(() => undefined);
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);

  return server;
}
