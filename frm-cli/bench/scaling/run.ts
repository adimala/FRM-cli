// Scaling-curve runner. Times each hot function across a sweep of n values, records
// per-n mean/p95 + peak memory, and writes a markdown report to bench/reports/.
//
// Implied exponent column: log(t_i / t_{i-1}) / log(n_i / n_{i-1}). For O(n²) we
// expect ~2.0; for O(n log n) ~1.0–1.2.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { clusterDBSCAN, cluster as greedyCluster } from '../../src/coord.js';
import { buildChains } from '../../src/commands/beltGraph.js';
import { synthBuildings } from '../generators/buildings.js';
import { synthSegments } from '../generators/segments.js';
import { withMemSample } from '../memory/memSample.js';

interface Sample { n: number; meanMs: number; p95Ms: number; peakHeapMB: number; peakRssMB: number; }

const REPEATS = 5;

async function timeAt(n: number, fn: () => void | Promise<void>): Promise<Sample> {
  // One warm-up to populate caches and JIT.
  await fn();
  const samples: number[] = [];
  let peakHeap = 0;
  let peakRss = 0;
  for (let i = 0; i < REPEATS; i++) {
    const { mem } = await withMemSample(fn);
    samples.push(mem.durMs);
    if (mem.peakHeapMB > peakHeap) peakHeap = mem.peakHeapMB;
    if (mem.peakRssMB > peakRss) peakRss = mem.peakRssMB;
  }
  samples.sort((a, b) => a - b);
  const mean = samples.reduce((s, v) => s + v, 0) / samples.length;
  const p95 = samples[Math.min(samples.length - 1, Math.ceil(samples.length * 0.95) - 1)];
  return { n, meanMs: round(mean), p95Ms: round(p95), peakHeapMB: peakHeap, peakRssMB: peakRss };
}

function round(x: number): number { return Math.round(x * 1000) / 1000; }

function impliedExponent(curr: Sample, prev?: Sample): string {
  if (!prev || prev.meanMs <= 0 || curr.meanMs <= 0) return '—';
  const r = Math.log(curr.meanMs / prev.meanMs) / Math.log(curr.n / prev.n);
  return `n^${(Math.round(r * 100) / 100).toFixed(2)}`;
}

function table(name: string, samples: Sample[]): string {
  const rows = samples.map((s, i) => {
    const exp = impliedExponent(s, samples[i - 1]);
    return `| ${s.n} | ${s.meanMs} | ${s.p95Ms} | ${exp} | ${s.peakHeapMB} | ${s.peakRssMB} |`;
  });
  return [
    `## ${name}`,
    '',
    '| n | mean ms | p95 ms | implied O | peak heap MB | peak RSS MB |',
    '|---|---------|--------|-----------|--------------|-------------|',
    ...rows,
    '',
  ].join('\n');
}

async function main() {
  const targets: Array<{
    name: string;
    grid: number[];
    setup: (n: number) => unknown;
    run: (data: unknown) => void;
  }> = [
    {
      name: 'clusterDBSCAN',
      grid: [100, 500, 1000, 2000, 5000],
      setup: (n) => synthBuildings(n),
      run: (d) => { clusterDBSCAN(d as ReturnType<typeof synthBuildings>, 5000, 2); },
    },
    {
      name: 'coord.cluster (greedy)',
      grid: [100, 500, 1000, 2000, 5000],
      setup: (n) => synthBuildings(n),
      run: (d) => { greedyCluster(d as ReturnType<typeof synthBuildings>, 5000); },
    },
    {
      name: 'buildChains',
      grid: [200, 1000, 5000, 10000, 20000],
      setup: (n) => synthSegments(n),
      run: (d) => { buildChains(d as Parameters<typeof buildChains>[0], 10); },
    },
  ];

  const sections: string[] = [
    `# frm-cli scaling report`,
    '',
    `Generated: ${new Date().toISOString()}`,
    `Node: ${process.version}  Platform: ${process.platform}/${process.arch}`,
    '',
  ];

  for (const target of targets) {
    process.stderr.write(`[scaling] ${target.name}\n`);
    const samples: Sample[] = [];
    for (const n of target.grid) {
      const data = target.setup(n);
      const s = await timeAt(n, () => target.run(data));
      process.stderr.write(`  n=${n}  mean=${s.meanMs}ms  heap=${s.peakHeapMB}MB\n`);
      samples.push(s);
    }
    sections.push(table(target.name, samples));
  }

  const out = resolve(process.cwd(), 'bench', 'reports', `scaling-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, sections.join('\n'));
  process.stderr.write(`\nwrote ${out}\n`);
}

main().catch((err) => { console.error(err); process.exit(1); });
