// Always-on opportunistic perf instrumentation.
//
// Wrap any sync or async function with `withBench(name, params, fn)`. When
// FRM_BENCH is unset the wrapper is effectively identity (one env-var read).
// When set, appends one JSONL line per call to $FRM_BENCH_LOG (default
// ~/.frm/bench.log) with timing, memory deltas, and the caller-supplied
// parameters. Failures are swallowed so instrumentation never breaks the CLI.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

export interface BenchRecord {
  ts: string;
  name: string;
  params: Record<string, unknown>;
  durMs: number;
  heapBeforeMB: number;
  heapAfterMB: number;
  heapDeltaMB: number;
  rssMB: number;
  rssPeakMB?: number;
  pid: number;
  cliVersion?: string;
}

function enabled(): boolean {
  return !!process.env.FRM_BENCH;
}

function fullMem(): boolean {
  return process.env.FRM_BENCH_MEM === 'full';
}

function logPath(): string {
  const fromEnv = process.env.FRM_BENCH_LOG;
  if (fromEnv) return fromEnv;
  return join(homedir(), '.frm', 'bench.log');
}

let cachedVersion: string | undefined;
function cliVersion(): string | undefined {
  if (cachedVersion !== undefined) return cachedVersion;
  try {
    // package.json sits one level above dist/ (compiled) or one level above src/ (tsx).
    // Try both — best-effort.
    // Avoid pulling node:fs sync into the hot path; only runs once.
    const here = import.meta.dirname ?? '.';
    const tries = [
      join(here, '..', '..', 'package.json'),
      join(here, '..', 'package.json'),
    ];
    for (const p of tries) {
      if (existsSync(p)) {
        const pkg = JSON.parse(readFileSync(p, 'utf8')) as { version?: string };
        cachedVersion = pkg.version;
        return cachedVersion;
      }
    }
  } catch {
    /* ignore */
  }
  cachedVersion = '';
  return undefined;
}

function bytesToMB(b: number): number {
  return Math.round((b / 1024 / 1024) * 100) / 100;
}

function append(record: BenchRecord): void {
  try {
    const p = logPath();
    mkdirSync(dirname(p), { recursive: true });
    appendFileSync(p, JSON.stringify(record) + '\n');
  } catch {
    /* swallow — instrumentation must never break the user's command */
  }
}

interface PeakSampler {
  stop(): { peakRss: number; peakHeap: number };
}

function startPeakSampler(intervalMs = 25): PeakSampler {
  let peakRss = 0;
  let peakHeap = 0;
  const tick = () => {
    const m = process.memoryUsage();
    if (m.rss > peakRss) peakRss = m.rss;
    if (m.heapUsed > peakHeap) peakHeap = m.heapUsed;
  };
  tick();
  const id = setInterval(tick, intervalMs);
  // Avoid keeping the event loop alive just for sampling.
  id.unref?.();
  return {
    stop() {
      tick();
      clearInterval(id);
      return { peakRss, peakHeap };
    },
  };
}

export function withBench<T>(
  name: string,
  params: Record<string, unknown>,
  fn: () => T,
): T;
export function withBench<T>(
  name: string,
  params: Record<string, unknown>,
  fn: () => Promise<T>,
): Promise<T>;
export function withBench<T>(
  name: string,
  params: Record<string, unknown>,
  fn: () => T | Promise<T>,
): T | Promise<T> {
  if (!enabled()) return fn();

  const heapBefore = process.memoryUsage().heapUsed;
  const t0 = process.hrtime.bigint();
  const sampler = fullMem() ? startPeakSampler() : null;

  const finish = (): void => {
    const t1 = process.hrtime.bigint();
    const durMs = Number(t1 - t0) / 1e6;
    const after = process.memoryUsage();
    const peak = sampler?.stop();
    append({
      ts: new Date().toISOString(),
      name,
      params,
      durMs: Math.round(durMs * 1000) / 1000,
      heapBeforeMB: bytesToMB(heapBefore),
      heapAfterMB: bytesToMB(after.heapUsed),
      heapDeltaMB: bytesToMB(after.heapUsed - heapBefore),
      rssMB: bytesToMB(peak?.peakRss ?? after.rss),
      rssPeakMB: peak ? bytesToMB(peak.peakRss) : undefined,
      pid: process.pid,
      cliVersion: cliVersion(),
    });
  };

  let result: T | Promise<T>;
  try {
    result = fn();
  } catch (err) {
    finish();
    throw err;
  }

  if (result && typeof (result as Promise<T>).then === 'function') {
    return (result as Promise<T>).then(
      (v) => { finish(); return v; },
      (err) => { finish(); throw err; },
    );
  }
  finish();
  return result;
}

// Convenience for call sites that just want to measure a bare promise.
export function benchPromise<T>(name: string, params: Record<string, unknown>, p: Promise<T>): Promise<T> {
  return withBench(name, params, () => p);
}
