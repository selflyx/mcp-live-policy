// The proxy in front of the official MCP reference servers, with every step asserted.
// Needs network: the servers are installed from npm into a temporary folder.
//   npm run build && node examples/reference-servers.mjs
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';

const SERVERS = ['server-filesystem@2.4.2', 'server-everything@2.4.1'];
const proxy = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-live-policy-ref-')));
const installed = (name) =>
  join(sandbox, 'node_modules', '@modelcontextprotocol', name, 'dist', 'index.js');

const show = (text) => console.log(text.replaceAll(sandbox, '<sandbox>'));
const step = (title) => show(`\n== ${title}`);

async function connect(args) {
  let notices = 0;
  const client = new Client({ name: 'reference-check', version: '1.0.0' });
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
    notices += 1;
  });
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args, stderr: 'ignore' })
  );
  return { client, notices: () => notices };
}

const tools = async (client) => (await client.listTools()).tools;
const names = async (client) => (await tools(client)).map((tool) => tool.name);

async function call(client, name, args = {}) {
  try {
    const result = await client.callTool({ name, arguments: args });
    const text = String(result.content[0]?.text ?? '').replace(/\s+/g, ' ');
    show(`  ${name} -> ${result.isError ? 'TOOL ERROR' : 'ok'}: ${text.slice(0, 90)}`);
    return result.isError ? 'tool-error' : 'ok';
  } catch (error) {
    show(`  ${name} -> refused: ${error.message}`);
    return 'refused';
  }
}

async function noticeAfter(session, change) {
  const before = session.notices();
  await change();
  for (let i = 0; session.notices() === before && i < 100; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(session.notices() > before, 'no tools/list_changed notice reached the client');
  show('  client was told: tool list changed');
}

function showAudit(path) {
  for (const line of readFileSync(path, 'utf8').trim().split('\n')) {
    const { event, tool, decision, allow, deny } = JSON.parse(line);
    show(`  ${event} ${tool ? `${tool} ${decision}` : JSON.stringify({ allow, deny })}`);
  }
}

function policyFile(name, policy) {
  const path = join(sandbox, `${name}.policy.json`);
  const write = (value) =>
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  write(policy);
  return { path, audit: join(sandbox, `${name}.audit.jsonl`), write };
}

/** Every tool the proxy shows must be exactly what the server itself sends. */
async function sameDefinitions(via, direct, hidden) {
  const seen = await tools(via);
  const all = await tools(direct);
  for (const tool of seen) {
    assert.deepEqual(tool, all.find((other) => other.name === tool.name), tool.name);
  }
  const missing = all.map((t) => t.name).filter((n) => !seen.some((t) => t.name === n));
  assert.ok(
    missing.every((name) => hidden.test(name)),
    `hidden without a rule: ${missing.join(', ')}`
  );
  show(`  server offers ${all.length} tools, agent sees ${seen.length}, definitions identical`);
}

async function filesystem() {
  const files = join(sandbox, 'files');
  mkdirSync(files);
  const file = (name) => join(files, name);
  writeFileSync(file('note.txt'), 'hello from the sandbox');

  const editor = { allow: ['^read_', '^list_', '^write_file$'] };
  const viewer = { allow: ['^read_', '^list_'] };
  const policy = policyFile('filesystem', editor);
  const upstream = [installed('server-filesystem'), files];

  const direct = await connect(upstream);
  const via = await connect([
    proxy, '--upstream-stdio', '--policy', policy.path, '--audit', policy.audit,
    '--', process.execPath, ...upstream,
  ]);
  const { client } = via;
  const write = (name) => call(client, 'write_file', { path: file(name), content: 'x' });
  const read = () => call(client, 'read_text_file', { path: file('note.txt') });

  step('server-filesystem: editor policy');
  await sameDefinitions(client, direct.client, /^(?!read_|list_|write_file$)/);
  assert.equal(await write('a.txt'), 'ok');
  assert.ok(existsSync(file('a.txt')));
  assert.equal(await read(), 'ok');
  assert.equal(
    await call(client, 'move_file', { source: file('note.txt'), destination: file('moved.txt') }),
    'refused'
  );
  assert.ok(existsSync(file('note.txt')) && !existsSync(file('moved.txt')));

  step('server-filesystem: policy file changed to viewer, same session');
  await noticeAfter(via, () => policy.write(viewer));
  assert.equal(await write('b.txt'), 'refused');
  assert.ok(!existsSync(file('b.txt')), 'a refused write reached the server');
  show('  b.txt does not exist on disk');
  assert.equal(await read(), 'ok');

  step('server-filesystem: broken policy file');
  policy.write('{"allow": ["^read_"');
  assert.equal(await read(), 'refused');
  assert.deepEqual(await names(client), []);
  show('  agent sees 0 tools');
  policy.write(viewer);
  assert.equal(await read(), 'ok');

  step('server-filesystem: audit log');
  showAudit(policy.audit);
  await via.client.close();
  await direct.client.close();
}

async function everythingStdio() {
  // get-env returns environment variables and gzip-file-as-resource fetches any URL.
  const policy = policyFile('everything', { deny: ['^get-env$', '^gzip-file-as-resource$'] });
  const upstream = [installed('server-everything'), 'stdio'];

  const direct = await connect(upstream);
  const via = await connect([
    proxy, '--upstream-stdio', '--policy', policy.path, '--audit', policy.audit,
    '--', process.execPath, ...upstream,
  ]);
  const { client } = via;

  step('server-everything (stdio): two risky tools denied');
  await sameDefinitions(client, direct.client, /^(get-env|gzip-file-as-resource)$/);
  assert.equal(await call(client, 'echo', { message: 'hi' }), 'ok');
  assert.equal(await call(client, 'get-structured-content', { location: 'Chicago' }), 'ok');
  assert.equal(await call(client, 'get-env'), 'refused');

  step("server-everything: the server's own list_changed reaches the client");
  await noticeAfter(via, () => call(client, 'trigger-list-changed', { list: 'tools' }));

  step('server-everything: policy file narrowed to echo, same session');
  await noticeAfter(via, () => policy.write({ allow: ['^echo$'] }));
  assert.equal(await call(client, 'get-sum', { a: 1, b: 2 }), 'refused');
  assert.equal(await call(client, 'echo', { message: 'still here' }), 'ok');
  assert.deepEqual(await names(client), ['echo']);

  step('server-everything: broken policy file');
  policy.write('not json');
  assert.equal(await call(client, 'echo', { message: 'hi' }), 'refused');

  step('server-everything: audit log');
  showAudit(policy.audit);
  await via.client.close();
  await direct.client.close();
}

async function everythingHttp() {
  const port = await new Promise((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
  const url = `http://127.0.0.1:${port}/mcp`;
  const server = spawn(process.execPath, [installed('server-everything'), 'streamableHttp'], {
    env: { ...process.env, PORT: String(port) },
    stdio: 'ignore',
  });
  try {
    for (let i = 0; ; i += 1) {
      try {
        await fetch(url);
        break;
      } catch (error) {
        if (i > 100) throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    const policy = policyFile('http', { allow: ['^echo$', '^trigger-list-changed$'] });
    const via = await connect([proxy, '--upstream', url, '--policy', policy.path]);

    step('server-everything (Streamable HTTP)');
    assert.deepEqual((await names(via.client)).sort(), ['echo', 'trigger-list-changed']);
    assert.equal(await call(via.client, 'echo', { message: 'over http' }), 'ok');
    await noticeAfter(via, () => call(via.client, 'trigger-list-changed', { list: 'tools' }));
    await noticeAfter(via, () => policy.write({ allow: [] }));
    assert.equal(await call(via.client, 'echo', { message: 'hi' }), 'refused');
    await via.client.close();
  } finally {
    server.kill();
  }
}

try {
  show(`installing ${SERVERS.join(' and ')} into <sandbox>`);
  execSync(
    `npm install --prefix "${sandbox}" --ignore-scripts --no-audit --no-fund ` +
      SERVERS.map((name) => `@modelcontextprotocol/${name}`).join(' '),
    { stdio: 'ignore' }
  );
  await filesystem();
  await everythingStdio();
  await everythingHttp();
  show('\nAll checks passed against the reference servers.');
} finally {
  rmSync(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
