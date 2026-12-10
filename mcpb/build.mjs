// Builds the MCP bundle. Run `npm run build`, then: node mcpb/build.mjs <output.mcpb>
import { execSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = resolve(process.argv[2] ?? 'mcp-live-policy.mcpb');
const stage = mkdtempSync(join(tmpdir(), 'mcp-live-policy-mcpb-'));

try {
  for (const item of ['dist', 'package.json', 'package-lock.json', 'LICENSE.txt', 'NOTICE', 'README.md']) {
    cpSync(join(root, item), join(stage, item), { recursive: true });
  }
  cpSync(join(root, 'mcpb', 'manifest.json'), join(stage, 'manifest.json'));
  execSync('npm ci --omit=dev --ignore-scripts --no-audit --no-fund', { cwd: stage, stdio: 'inherit' });
  execSync(`npx -y @anthropic-ai/mcpb@2.1.2 pack "${stage}" "${output}"`, { stdio: 'inherit' });
} finally {
  rmSync(stage, { recursive: true, force: true });
}
