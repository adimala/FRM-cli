// Snapshot FRM endpoint responses into bench/fixtures/ so micro-benches can run
// on representative data without hitting the live server. Requires FRM_URL +
// FRM_AUTH_TOKEN in env (same as the CLI). Skips endpoints that error.

import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getConfig } from '../src/env.js';
import { get } from '../src/client.js';

const ENDPOINTS = [
  'getFactory',
  'getGenerators',
  'getPower',
  'getBelts',
  'getLifts',
  'getPipes',
  'getSplitterMerger',
  'getPipeJunctions',
  'getThroughputCounter',
  'getProdStats',
  'getTrainStation',
  'getDroneStation',
  'getStorageInv',
  'getTrains',
  'getRailroadSignal',
  'getPlayer',
];

async function main() {
  const cfg = getConfig({});
  const dir = resolve(process.cwd(), 'bench', 'fixtures');
  mkdirSync(dir, { recursive: true });
  for (const ep of ENDPOINTS) {
    try {
      const data = await get(cfg, ep);
      const out = resolve(dir, `${ep}.json`);
      writeFileSync(out, JSON.stringify(data));
      const size = JSON.stringify(data).length;
      const count = Array.isArray(data) ? data.length : '?';
      process.stderr.write(`  ${ep.padEnd(28)} ${String(count).padStart(6)} items  ${size} bytes\n`);
    } catch (err: any) {
      process.stderr.write(`  ${ep.padEnd(28)} SKIP: ${err?.message ?? err}\n`);
    }
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
