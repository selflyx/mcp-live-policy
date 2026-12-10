import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListToolsResultSchema,
  ToolListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { connectThroughProxy, names, runCli, until, upstreamServer } from './helpers.js';

const editor = '{"allow":["^report$","^rollout_silent$"]}';
const viewer = '{"allow":["^report$"]}';

describe('live policy', () => {
  let dir: string;
  let policy: string;
  let audit: string;
  let client: Client | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'live-policy-'));
    policy = join(dir, 'policy.json');
    audit = join(dir, 'audit.jsonl');
    writeFileSync(policy, editor);
  });
  afterEach(async () => {
    await client?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('refuses a revoked tool on the very next call and keeps the rest working', async () => {
    const proxy = await connectThroughProxy(['--policy', policy]);
    client = proxy.client;
    expect(await names(client)).toEqual(['report', 'rollout_silent']);

    writeFileSync(policy, viewer);
    // No wait: the call must be judged by the file as it is now, not by a timer.
    await expect(client.callTool({ name: 'rollout_silent' })).rejects.toThrow('Tool not found');
    const read = await client.callTool({ name: 'report' });
    expect(read.structuredContent).toEqual({ priority: 'high' });
    expect(await names(client)).toEqual(['report']);

    writeFileSync(policy, editor);
    const restored = await client.callTool({ name: 'rollout_silent' });
    expect(restored.content).toEqual([{ type: 'text', text: 'rolled out' }]);
  });

  it('tells the client when the file changes, without any request', async () => {
    const proxy = await connectThroughProxy(['--policy', policy]);
    client = proxy.client;

    writeFileSync(policy, viewer);
    await until(() => proxy.changes() > 0);
  });

  it('denies everything while the file is invalid', async () => {
    ({ client } = await connectThroughProxy(['--policy', policy]));

    writeFileSync(policy, '{"allow":["^report$"]');

    await expect(client.callTool({ name: 'report' })).rejects.toThrow('Tool not found');
    expect(await names(client)).toEqual([]);
  });

  it('records decisions and policy changes, never arguments', async () => {
    ({ client } = await connectThroughProxy(['--policy', policy, '--audit', audit]));
    await client.callTool({ name: 'report', arguments: { token: 'do-not-log-me' } });
    writeFileSync(policy, viewer);
    await expect(client.callTool({ name: 'rollout_silent' })).rejects.toThrow();

    const text = readFileSync(audit, 'utf8');
    const entries = text
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(entries.map((e) => [e.event, e.tool, e.decision])).toEqual([
      ['start', undefined, undefined],
      ['call', 'report', 'allow'],
      ['policy_changed', undefined, undefined],
      ['call', 'rollout_silent', 'deny'],
    ]);
    expect(text).not.toContain('do-not-log-me');
  });

  it('does not run a call it cannot record', async () => {
    ({ client } = await connectThroughProxy(['--audit', audit]));
    rmSync(audit);
    // A directory where the log file should be makes every append fail.
    mkdirSync(audit);

    await expect(client.callTool({ name: 'rollout_silent' })).rejects.toThrow();
    const result = await client.request({ method: 'tools/list' }, ListToolsResultSchema);
    // The upstream was not rolled out, so the refused call never reached it.
    const report = result.tools.find((tool) => tool.name === 'report');
    expect(report?.outputSchema?.required).toEqual(['priority']);
  });

  it('applies the policy file to --list-tools', async () => {
    const out = execFileSync(
      process.execPath,
      [
        'dist/index.js',
        '--upstream-stdio',
        '--policy',
        policy,
        '--list-tools',
        '--format',
        'names',
        '--',
        process.execPath,
        upstreamServer,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    );
    expect(out.trim()).toBe('report,rollout_silent');
  });

  it.each([
    ['a missing policy file', () => ['--policy', join(dir, 'missing.json')], 'ENOENT'],
    ['--policy with --allow', () => ['--policy', policy, '--allow', 'x'], 'cannot be combined'],
    ['an unwritable audit path', () => ['--audit', dir], 'EISDIR'],
  ])(
    'refuses to start with %s',
    async (_label, args, message) => {
      const run = await runCli([
        '--upstream-stdio',
        ...args(),
        '--',
        process.execPath,
        upstreamServer,
      ]);

      expect(run.stderr).toContain(message);
      expect(run.code).toBe(1);
    },
    15000
  );
});

describe('HTTP upstream', () => {
  it('forwards tools/list_changed from a Streamable HTTP server', async () => {
    const server = new Server(
      { name: 'http-upstream', version: '1' },
      { capabilities: { tools: { listChanged: true } } }
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [{ name: 'change', inputSchema: { type: 'object' } }],
    }));
    server.setRequestHandler(CallToolRequestSchema, async () => {
      await server.sendToolListChanged();
      return { content: [] };
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() });
    await server.connect(transport);
    const http = createServer((request, response) => {
      void transport.handleRequest(request, response);
    });
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));

    let changes = 0;
    const client = new Client({ name: 'e2e', version: '1' });
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      changes += 1;
    });
    try {
      const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: ['dist/index.js', '--upstream', url],
          stderr: 'ignore',
        })
      );
      // The upstream sends notifications on a stream the proxy opens just after connecting.
      await new Promise((resolve) => setTimeout(resolve, 500));
      await client.callTool({ name: 'change' });
      await until(() => changes > 0);
    } finally {
      await client.close();
      await server.close();
      http.closeAllConnections();
      http.close();
    }
  }, 20000);
});
