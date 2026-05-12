// End-to-end CLI timings: spawn the built CLI and measure wall-clock + maxRSS.
// Gated by BENCH_LIVE=1 so CI / fixture runs never hit the live server.
import { describe, bench } from 'vitest';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const LIVE = process.env.BENCH_LIVE === '1';
const cli = resolve(process.cwd(), 'dist', 'cli.js');

function run(args: string[]) {
  const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  if (r.status !== 0) {
    throw new Error(`frm ${args.join(' ')} failed: ${r.stderr.slice(0, 200)}`);
  }
}

const COMMANDS: string[][] = [
  ['status'],
  ['bottlenecks'],
  ['prod'],
  ['factory', '--idle'],
  ['power'],
  ['factory-map', '--auto', '--no-cache'],
  ['belt-graph', '--stats'],
];

describe.skipIf(!LIVE)('e2e CLI (live)', () => {
  for (const args of COMMANDS) {
    bench(`frm ${args.join(' ')}`, () => { run(args); }, { iterations: 3, warmupIterations: 1 });
  }
});
