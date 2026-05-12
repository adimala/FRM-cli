import { bench, describe } from 'vitest';
import { clusterDBSCAN } from '../../src/coord.js';
import { synthBuildings } from '../generators/buildings.js';

for (const n of [100, 500, 2000]) {
  const items = synthBuildings(n);
  describe(`clusterDBSCAN n=${n}`, () => {
    bench('eps=5000 minPts=2', () => {
      clusterDBSCAN(items, 5000, 2);
    });
  });
}
