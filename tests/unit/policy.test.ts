import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAuditLog, parsePolicy, PolicyFile } from '../../src/policy.js';
import { applyFilters } from '../../src/filter.js';

const tools = ['read_ticket', 'delete_ticket'].map((name) => ({ name, inputSchema: {} }));
const allowed = (patterns: ReturnType<typeof parsePolicy>): string[] =>
  applyFilters(tools, patterns).allowed.map((tool) => tool.name);

describe('parsePolicy', () => {
  it('leaves tools open when allow is missing, and applies deny', () => {
    expect(allowed(parsePolicy('{}'))).toEqual(['read_ticket', 'delete_ticket']);
    expect(allowed(parsePolicy('{"deny":["^delete_"]}'))).toEqual(['read_ticket']);
  });

  it('treats an empty allow list as nothing allowed', () => {
    expect(allowed(parsePolicy('{"allow":[]}'))).toEqual([]);
  });

  it('accepts a UTF-8 byte order mark', () => {
    expect(allowed(parsePolicy('﻿{"allow":["^read_"]}'))).toEqual(['read_ticket']);
  });

  it.each([
    ['{"denny":["x"]}', 'Unknown policy key'],
    ['[]', 'must be a JSON object'],
    ['{"allow":"read"}', 'array of non-empty strings'],
    ['{"allow":[""]}', 'array of non-empty strings'],
    ['{"deny":[1]}', 'array of non-empty strings'],
    ['{"allow":["(a+)+"]}', 'Unsafe regex'],
    ['{"allow":["^[a-z"]}', 'Invalid regex'],
    ['{"allow":', 'JSON'],
  ])('rejects %s', (source, message) => {
    expect(() => parsePolicy(source)).toThrow(message);
  });
});

describe('PolicyFile and audit log', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'policy-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reloads changes, denies all on a broken or missing file, then recovers', () => {
    const path = join(dir, 'policy.json');
    writeFileSync(path, '{"allow":["^read_"]}');
    const policy = new PolicyFile(path);

    expect(policy.reload()).toBe(false);
    writeFileSync(path, '{"allow":["^delete_"]}');
    expect(policy.reload()).toBe(true);
    expect(allowed(policy.current())).toEqual(['delete_ticket']);

    writeFileSync(path, '{"allow":["^delete_"]');
    expect(policy.reload()).toBe(true);
    expect(allowed(policy.current())).toEqual([]);

    writeFileSync(path, '{}');
    policy.reload();
    rmSync(path);
    expect(policy.reload()).toBe(true);
    expect(allowed(policy.current())).toEqual([]);

    writeFileSync(path, '{}');
    policy.reload();
    expect(allowed(policy.current())).toHaveLength(2);
  });

  it('appends one JSON line per entry and does nothing without a path', () => {
    const path = join(dir, 'audit.jsonl');
    createAuditLog(undefined)({ event: 'ignored' });
    const audit = createAuditLog(path);
    audit({ event: 'a' });
    audit({ event: 'b' });

    const lines = readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(lines.map((line) => line.event)).toEqual(['a', 'b']);
    expect(Number.isNaN(Date.parse(lines[0].ts))).toBe(false);
  });
});
