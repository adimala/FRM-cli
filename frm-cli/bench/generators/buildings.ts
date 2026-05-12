import type { Located } from '../../src/coord.js';

// Deterministic mulberry32 PRNG so generated datasets are stable across runs.
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Synthesize N buildings in a few spatial clusters (mimics Satisfactory factories
// scattered around a 50 km world map). Each cluster gets a random center and a few
// hundred buildings jittered around it, so DBSCAN actually has structure to find.
export function synthBuildings(n: number, opts: { seed?: number; clusters?: number; spread?: number } = {}): Located[] {
  const seed = opts.seed ?? 1337;
  const r = rng(seed);
  const numClusters = opts.clusters ?? Math.max(1, Math.round(Math.sqrt(n) / 4));
  const spread = opts.spread ?? 5_000_000; // ±50 km in UE cm
  const localSpread = 2500; // ±25 m inside a cluster — tight, factory-line scale
  const centers: Array<{ x: number; y: number; z: number }> = [];
  for (let i = 0; i < numClusters; i++) {
    centers.push({
      x: (r() - 0.5) * spread,
      y: (r() - 0.5) * spread,
      z: (r() - 0.5) * 20_000,
    });
  }
  const items: Located[] = [];
  for (let i = 0; i < n; i++) {
    const c = centers[Math.floor(r() * numClusters)];
    items.push({
      x: c.x + (r() - 0.5) * 2 * localSpread,
      y: c.y + (r() - 0.5) * 2 * localSpread,
      z: c.z + (r() - 0.5) * 1000,
      id: `synth-${i}`,
      name: `Synth_${i}`,
      raw: {},
    });
  }
  return items;
}
