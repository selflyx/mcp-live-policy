// Upstream used by the end-to-end tests: paginated tool list, mid-session schema
// rollout (announced or silent) and a slow tool that records cancellation.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

let field = 'priority';
let cancelled = false;

const server = new Server(
  { name: 'changing-upstream', version: '1.0.0' },
  { capabilities: { tools: { listChanged: true } } }
);

const noArgs = { type: 'object', properties: {} };
const report = () => ({
  name: 'report',
  title: 'Ticket report',
  description: 'Returns one field',
  annotations: { readOnlyHint: true },
  inputSchema: noArgs,
  outputSchema: {
    type: 'object',
    properties: { [field]: { type: 'string' } },
    required: [field],
    additionalProperties: false,
  },
});
const plain = (name) => ({ name, inputSchema: noArgs });

server.setRequestHandler(ListToolsRequestSchema, async (request) =>
  request.params?.cursor
    ? { tools: [plain('on_page_two')] }
    : {
        tools: [report(), ...['rollout_announced', 'rollout_silent', 'slow', 'was_cancelled'].map(plain)],
        nextCursor: 'page-2',
      }
);

const text = (value) => ({ content: [{ type: 'text', text: String(value) }] });

server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
  switch (request.params.name) {
    case 'report': {
      const output = { [field]: 'high' };
      return { ...text(JSON.stringify(output)), structuredContent: output };
    }
    case 'rollout_announced':
      field = 'urgency';
      await server.sendToolListChanged();
      return text('rolled out');
    case 'rollout_silent':
      field = 'urgency';
      return text('rolled out');
    case 'slow':
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 5000);
        extra.signal.addEventListener('abort', () => {
          cancelled = true;
          clearTimeout(timer);
          resolve();
        });
      });
      return text('finished');
    case 'was_cancelled':
      return text(cancelled);
    default:
      return text('ok');
  }
});

await server.connect(new StdioServerTransport());
