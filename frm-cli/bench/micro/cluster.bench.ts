import { bench, describe } from 'vitest';
import { cluster } from '../../src/coord.js';
import { synthBuildings } from '../generators/buildings.js';

for (const n of [100, 500, 2000]) {
  const items = synthBuildings(n);
  describe(`coord.cluster (greedy) n=${n}`, () => {
    bench('radius=5000', () => {
      cluster(items, 5000);
    });
  });
}
