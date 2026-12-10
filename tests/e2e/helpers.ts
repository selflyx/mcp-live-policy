import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';

export const upstreamServer = 'tests/fixtures/changing-mcp-server.mjs';

/** Starts the built proxy in front of the fixture server and connects a real client. */
export async function connectThroughProxy(
  proxyArgs: string[] = []
): Promise<{ client: Client; changes: () => number }> {
  let changes = 0;
  const client = new Client({ name: 'e2e', version: '1.0.0' });
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
    changes += 1;
  });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        'dist/index.js',
        '--upstream-stdio',
        ...proxyArgs,
        '--',
        process.execPath,
        upstreamServer,
      ],
      stderr: 'ignore',
    })
  );
  return { client, changes: () => changes };
}

export async function names(client: Client): Promise<string[]> {
  return (await client.listTools()).tools.map((tool) => tool.name);
}

export async function until(condition: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Runs the built CLI and reports how it ended. Optionally closes stdin once it is serving. */
export function runCli(
  args: string[],
  { closeStdinWhenServing = false } = {}
): Promise<{ code: number | null; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['dist/index.js', ...args], {
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    let stderr = '';
    let closed = false;
    child.stderr.on('data', (data) => {
      stderr += data;
      if (closeStdinWhenServing && !closed && stderr.includes('running on stdio')) {
        closed = true;
        setTimeout(() => child.stdin.end(), 100);
      }
    });
    let timedOut = false;
    const killer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, 8000);
    child.on('exit', (code) => {
      clearTimeout(killer);
      resolve({ code, stderr, timedOut });
    });
  });
}
