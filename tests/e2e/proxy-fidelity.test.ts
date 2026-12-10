// Each test here fails against the upstream project at the commit named in NOTICE
// (the startup-error one fails on Windows only). See README, "Check the claims".
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolResultSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { connectThroughProxy, names, runCli, until, upstreamServer } from './helpers.js';

describe('the proxy does not change what the upstream server offers', () => {
  let client: Client | undefined;
  afterEach(() => client?.close());

  it('lists and calls tools from every page of tools/list', async () => {
    ({ client } = await connectThroughProxy());

    expect(await names(client)).toContain('on_page_two');
    const result = await client.callTool({ name: 'on_page_two' });
    expect(result.content).toEqual([{ type: 'text', text: 'ok' }]);
  });

  it('passes title, annotations and outputSchema through', async () => {
    ({ client } = await connectThroughProxy());

    const report = (await client.listTools()).tools.find((tool) => tool.name === 'report');
    expect(report?.title).toBe('Ticket report');
    expect(report?.annotations).toEqual({ readOnlyHint: true });
    expect(report?.outputSchema?.required).toEqual(['priority']);
  });

  it('forwards tools/list_changed and serves the new schema', async () => {
    const proxy = await connectThroughProxy();
    client = proxy.client;
    await client.listTools();

    await client.callTool({ name: 'rollout_announced' });
    await until(() => proxy.changes() > 0);

    const report = (await client.listTools()).tools.find((tool) => tool.name === 'report');
    expect(report?.outputSchema?.required).toEqual(['urgency']);
    const result = await client.callTool({ name: 'report' });
    expect(result.structuredContent).toEqual({ urgency: 'high' });
  });

  it('does not reject results with a stale schema after an unannounced rollout', async () => {
    ({ client } = await connectThroughProxy());
    await client.callTool({ name: 'rollout_silent' });

    // client.request skips the client's own validation, so only the proxy could reject this.
    const result = await client.request(
      { method: 'tools/call', params: { name: 'report' } },
      CallToolResultSchema
    );
    expect(result.structuredContent).toEqual({ urgency: 'high' });
  });

  it('cancels the upstream call when the client cancels', async () => {
    ({ client } = await connectThroughProxy());
    const abort = new AbortController();
    const slow = client.callTool({ name: 'slow' }, undefined, { signal: abort.signal });
    setTimeout(() => abort.abort(), 200);
    await expect(slow).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 300));

    const result = await client.callTool({ name: 'was_cancelled' });
    expect(result.content).toEqual([{ type: 'text', text: 'true' }]);
  });
});

describe('process lifecycle', () => {
  it('exits when the client closes stdin', async () => {
    const run = await runCli(['--upstream-stdio', '--', process.execPath, upstreamServer], {
      closeStdinWhenServing: true,
    });

    expect(run.timedOut).toBe(false);
    expect(run.code).toBe(0);
  }, 15000);

  it('exits with code 1 on a startup error with an HTTP upstream', async () => {
    const http = createServer((request, response) => {
      const server = new Server({ name: 'h', version: '1' }, { capabilities: { tools: {} } });
      server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      void server.connect(transport).then(() => transport.handleRequest(request, response));
    });
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
    try {
      const run = await runCli(['--upstream', url, '--allow', '(a+)+']);

      expect(run.stderr).toContain('Unsafe regex pattern');
      expect(run.code, run.stderr).toBe(1);
    } finally {
      http.closeAllConnections();
      http.close();
    }
  }, 15000);
});
