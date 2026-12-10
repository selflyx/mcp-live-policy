// A small MCP server with made-up tickets, used by demo.mjs.
// When the file named in TICKETS_V2_FLAG appears, it "deploys" version 2 mid-session:
// update_ticket's argument is renamed from priority to urgency.
import { existsSync } from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const tickets = { 'T-1': 'low', 'T-2': 'medium' };
let field = 'priority';

const server = new Server(
  { name: 'tickets', version: '1.0.0' },
  { capabilities: { tools: { listChanged: true } } }
);

const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties) });
const string = { type: 'string' };

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: 'list_tickets', inputSchema: object({}), annotations: { readOnlyHint: true } },
    { name: 'update_ticket', inputSchema: object({ id: string, [field]: string }) },
    { name: 'delete_ticket', inputSchema: object({ id: string }) },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const { name, arguments: args = {} } = params;
  const text = (value, isError = false) => ({ content: [{ type: 'text', text: value }], isError });

  if (name === 'list_tickets') return text(JSON.stringify(tickets));
  if (!(args.id in tickets)) return text(`No ticket ${args.id}`, true);
  if (name === 'delete_ticket') {
    delete tickets[args.id];
    return text(`deleted ${args.id}`);
  }
  if (typeof args[field] !== 'string') return text(`Missing argument: ${field}`, true);
  tickets[args.id] = args[field];
  return text(`${args.id} is now ${args[field]}`);
});

await server.connect(new StdioServerTransport());

const flag = process.env.TICKETS_V2_FLAG;
if (flag) {
  const watch = setInterval(() => {
    if (!existsSync(flag)) return;
    clearInterval(watch);
    field = 'urgency';
    void server.sendToolListChanged();
  }, 100);
  watch.unref();
}
