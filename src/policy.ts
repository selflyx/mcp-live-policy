import { appendFileSync, readFileSync } from 'node:fs';
import { RegexFilter } from './filter.js';
import type { FilterPatterns } from './types.js';

const DENY_ALL: FilterPatterns = { allowPatterns: [], denyPatterns: ['.*'] };

export function parsePolicy(source: string): FilterPatterns {
  // Windows PowerShell and Notepad can write a UTF-8 BOM, which JSON.parse rejects.
  const policy: unknown = JSON.parse(source.replace(/^﻿/, ''));
  if (typeof policy !== 'object' || policy === null || Array.isArray(policy)) {
    throw new Error('Policy must be a JSON object');
  }

  // A misspelled key would silently widen access, so unknown keys are errors.
  const unknownKeys = Object.keys(policy).filter((key) => key !== 'allow' && key !== 'deny');
  if (unknownKeys.length > 0) {
    throw new Error(`Unknown policy key: ${unknownKeys.join(', ')}`);
  }

  const read = (key: 'allow' | 'deny'): string[] | undefined => {
    const value = (policy as Record<string, unknown>)[key];
    if (value === undefined) {
      return undefined;
    }
    if (!Array.isArray(value) || !value.every((p) => typeof p === 'string' && p.length > 0)) {
      throw new Error(`Policy "${key}" must be an array of non-empty strings`);
    }
    new RegexFilter(value);
    return value;
  };

  const allow = read('allow');
  const deny = read('deny');

  // "allow": [] means nothing is allowed. Only a missing "allow" leaves tools open.
  if (allow?.length === 0) {
    return DENY_ALL;
  }

  return { allowPatterns: allow ?? [], denyPatterns: deny ?? [] };
}

export class PolicyFile {
  private source: string;
  private patterns: FilterPatterns;
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
    this.source = readFileSync(path, 'utf8');
    this.patterns = parsePolicy(this.source);
  }

  current(): FilterPatterns {
    return this.patterns;
  }

  /** Re-reads the file. Returns true when its content changed. */
  reload(): boolean {
    let source = '';
    try {
      source = readFileSync(this.path, 'utf8');
    } catch {
      // A missing or locked file is treated as invalid below.
    }

    if (source === this.source) {
      return false;
    }
    this.source = source;

    try {
      this.patterns = parsePolicy(source);
    } catch (error) {
      // Fail closed: keeping the old policy would ignore a revocation that has a typo.
      this.patterns = DENY_ALL;
      console.error(
        `Policy ${this.path} is missing or invalid, all tools denied: ${(error as Error).message}`
      );
    }
    return true;
  }
}

export type AuditLog = (entry: Record<string, unknown>) => void;

/** One JSON object per line. Tool arguments are never written: they can hold secrets. */
export function createAuditLog(path: string | undefined): AuditLog {
  return (entry) => {
    if (path) {
      appendFileSync(path, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`);
    }
  };
}
