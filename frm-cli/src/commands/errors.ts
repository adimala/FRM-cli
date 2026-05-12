import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { ErrorLogEntry, ErrorClass } from '../errorLog.js';

export interface ErrorsOpts {
  last?: number;
  command?: string;
  class?: ErrorClass;
  since?: string;
}

interface ErrorsCommandOutput {
  logPath: string;
  totalInLog: number;
  count: number;
  entries: ErrorLogEntry[];
}

export function readErrors(opts: ErrorsOpts = {}): ErrorsCommandOutput {
  const logPath = path.join(os.homedir(), '.frm', 'errors.jsonl');
  if (!existsSync(logPath)) {
    return { logPath, totalInLog: 0, count: 0, entries: [] };
  }
  const lines = readFileSync(logPath, 'utf8').split('\n').filter(Boolean);
  const all: ErrorLogEntry[] = lines.flatMap((l) => {
    try { return [JSON.parse(l) as ErrorLogEntry]; } catch { return []; }
  });
  const sinceMs = opts.since ? new Date(opts.since).getTime() : undefined;
  let filtered = all.filter((e) => {
    if (opts.command && e.command !== opts.command) return false;
    if (opts.class && e.class !== opts.class) return false;
    if (sinceMs && new Date(e.ts).getTime() < sinceMs) return false;
    return true;
  });
  const total = all.length;
  filtered = filtered.slice(-(opts.last ?? 50));
  return { logPath, totalInLog: total, count: filtered.length, entries: filtered };
}
