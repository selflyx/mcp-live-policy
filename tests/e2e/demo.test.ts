import { execFileSync } from 'node:child_process';

it('the demo runs and all its checks pass', () => {
  const out = execFileSync(process.execPath, ['examples/demo.mjs'], { encoding: 'utf8' });

  expect(out).toContain('All checks passed.');
}, 30000);
