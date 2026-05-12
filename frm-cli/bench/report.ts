// Aggregate ~/.frm/bench.log (JSONL written by withBench) into a markdown summary.
// Groups by `name`, reports count + p50/p95/p99 duration and peak heap/RSS per group.

import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { homedir } from 'node:os';

interface Record { name: string; durMs: number; heapDeltaMB: number; rssMB: number; params?: Record<string, unknown>; }

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.ceil(sorted.length * q) - 1);
  return sorted[Math.max(0, i)];
}

function load(): Record[] {
  const path = process.env.FRM_BENCH_LOG ?? join(homedir(), '.frm', 'bench.log');
  if (!existsSync(path)) {
    throw new Error(`no bench log at ${path}. Run a command with FRM_BENCH=1 first.`);
  }
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => {
      try { return JSON.parse(l) as Record; } catch { return null; }
    })
    .filter((r): r is Record => r !== null && typeof r.durMs === 'number');
}

function main() {
  const records = load();
  const groups = new Map<string, Record[]>();
  for (const r of records) {
    const g = groups.get(r.name) ?? [];
    g.push(r);
    groups.set(r.name, g);
  }

  const rows: string[] = [];
  rows.push('# frm-cli bench log report');
  rows.push('');
  rows.push(`Generated: ${new Date().toISOString()}`);
  rows.push(`Records: ${records.length}  Groups: ${groups.size}`);
  rows.push('');
  rows.push('| name | count | p50 ms | p95 ms | p99 ms | max ms | mean heapΔ MB | max RSS MB |');
  rows.push('|------|-------|--------|--------|--------|--------|---------------|------------|');

  const sorted = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
  for (const [name, recs] of sorted) {
    const durs = recs.map((r) => r.durMs).sort((a, b) => a - b);
    const heaps = recs.map((r) => r.heapDeltaMB ?? 0);
    const rss = recs.map((r) => r.rssMB ?? 0);
    rows.push([
      `| \`${name}\``,
      recs.length,
      quantile(durs, 0.5).toFixed(2),
      quantile(durs, 0.95).toFixed(2),
      quantile(durs, 0.99).toFixed(2),
      durs[durs.length - 1].toFixed(2),
      (heaps.reduce((s, v) => s + v, 0) / heaps.length).toFixed(2),
      Math.max(...rss).toFixed(2),
      '',
    ].join(' | '));
  }

  const out = resolve(process.cwd(), 'bench', 'reports', `log-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, rows.join('\n'));
  process.stderr.write(`wrote ${out}\n`);
  process.stdout.write(rows.join('\n') + '\n');
}

main();
