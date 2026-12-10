// Runs the whole story against the built proxy and checks every step: node examples/demo.mjs
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'mcp-live-policy-demo-'));
const policy = join(dir, 'policy.json');
const audit = join(dir, 'audit.jsonl');
const v2Flag = join(dir, 'deploy-v2');
copyFileSync(here('policy.editor.json'), policy);

let notices = 0;
const client = new Client({ name: 'demo-agent', version: '1.0.0' });
client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
  notices += 1;
});

const step = (title) => console.log(`\n== ${title}`);
const toolList = async () => (await client.listTools()).tools;
const showTools = async () => {
  const names = (await toolList()).map((tool) => tool.name);
  console.log(`agent sees: ${names.join(', ') || '(nothing)'}`);
  return names;
};
const call = async (name, args = {}) => {
  try {
    const result = await client.callTool({ name, arguments: args });
    console.log(`${name} -> ${result.content[0].text}`);
    return result.isError ? 'tool-error' : 'ok';
  } catch (error) {
    console.log(`${name} -> REFUSED (${error.message})`);
    return 'refused';
  }
};
const noticeAfter = async (change) => {
  const before = notices;
  change();
  for (let i = 0; notices === before && i < 100; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(notices > before, 'no tools/list_changed notice');
  console.log('proxy told the agent: tool list changed');
};

try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        here('../dist/index.js'),
        '--upstream-stdio',
        '--policy', policy,
        '--audit', audit,
        '--env', `TICKETS_V2_FLAG=${v2Flag}`,
        '--',
        process.execPath, here('ticket-server.mjs'),
      ],
      stderr: 'ignore',
    })
  );

  step('1. Role: editor. delete_ticket is not in the policy.');
  assert.deepEqual(await showTools(), ['list_tickets', 'update_ticket']);
  assert.equal(await call('update_ticket', { id: 'T-1', priority: 'high' }), 'ok');
  assert.equal(await call('delete_ticket', { id: 'T-1' }), 'refused');

  step('2. The ticket server ships v2 mid-session: priority is renamed to urgency.');
  await noticeAfter(() => writeFileSync(v2Flag, ''));
  const update = (await toolList()).find((tool) => tool.name === 'update_ticket');
  console.log(`update_ticket now takes: ${Object.keys(update.inputSchema.properties).join(', ')}`);
  assert.ok('urgency' in update.inputSchema.properties);
  assert.equal(await call('update_ticket', { id: 'T-1', urgency: 'critical' }), 'ok');

  step('3. Role drops to viewer while the agent is paused. No restart.');
  await noticeAfter(() => copyFileSync(here('policy.viewer.json'), policy));
  assert.equal(await call('update_ticket', { id: 'T-1', urgency: 'low' }), 'refused');
  assert.equal(await call('list_tickets'), 'ok');
  assert.deepEqual(await showTools(), ['list_tickets']);

  step('4. Someone saves a broken policy file. Everything is denied.');
  writeFileSync(policy, '{ "allow": ["^list_tickets$"] ');
  assert.equal(await call('list_tickets'), 'refused');

  step('5. Audit log: every decision, no arguments');
  for (const line of readFileSync(audit, 'utf8').trim().split('\n')) {
    const { event, tool, decision, allow, deny } = JSON.parse(line);
    console.log(tool ? `${event} ${tool} ${decision}` : `${event} ${JSON.stringify({ allow, deny })}`);
  }

  console.log('\nAll checks passed.');
} finally {
  await client.close();
  rmSync(dir, { recursive: true, force: true });
}
