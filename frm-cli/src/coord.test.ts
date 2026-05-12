import { describe, it, expect } from 'vitest';
import {
  distance2D, distance3D, bbox, inside, clusterDBSCAN,
  type Located,
} from './coord.js';

describe('distance helpers', () => {
  it('distance2D ignores z', () => {
    expect(distance2D({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
    expect(distance2D({ x: 0, y: 0, z: 100 }, { x: 3, y: 4, z: -50 })).toBe(5);
  });

  it('distance3D treats missing z as 0', () => {
    expect(distance3D({ x: 0, y: 0 }, { x: 0, y: 0, z: 7 })).toBe(7);
    expect(distance3D({ x: 0, y: 0, z: 0 }, { x: 1, y: 2, z: 2 })).toBe(3);
  });
});

describe('bbox', () => {
  it('returns null on empty input', () => {
    expect(bbox([])).toBeNull();
  });

  it('computes min/max/center/size correctly', () => {
    const b = bbox([
      { x: 0, y: 0, z: 0 },
      { x: 10, y: 20, z: 30 },
      { x: -5, y: 10, z: 15 },
    ]);
    expect(b).not.toBeNull();
    expect(b!.min).toEqual({ x: -5, y: 0, z: 0 });
    expect(b!.max).toEqual({ x: 10, y: 20, z: 30 });
    expect(b!.center).toEqual({ x: 2.5, y: 10, z: 15 });
    expect(b!.size).toEqual({ x: 15, y: 20, z: 30 });
    expect(b!.count).toBe(3);
  });
});

describe('inside', () => {
  it('respects 2D bounds', () => {
    const box = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
    expect(inside({ x: 5, y: 5 }, box)).toBe(true);
    expect(inside({ x: -1, y: 5 }, box)).toBe(false);
    expect(inside({ x: 5, y: 11 }, box)).toBe(false);
  });

  it('respects optional 3D bounds when present', () => {
    const box = { minX: 0, minY: 0, maxX: 10, maxY: 10, minZ: 0, maxZ: 10 };
    expect(inside({ x: 5, y: 5, z: 5 }, box)).toBe(true);
    expect(inside({ x: 5, y: 5, z: 20 }, box)).toBe(false);
  });
});

function pt(x: number, y: number, id = `id-${x}-${y}`): Located {
  return { x, y, z: 0, id, name: id, raw: {} };
}

describe('clusterDBSCAN', () => {
  it('groups dense points into one cluster', () => {
    const items = [pt(0, 0), pt(1, 0), pt(2, 0), pt(3, 0)];
    const { clusters, noise } = clusterDBSCAN(items, 2, 2);
    expect(clusters.length).toBe(1);
    expect(clusters[0].count).toBe(4);
    expect(noise.length).toBe(0);
  });

  it('separates two well-spaced clusters', () => {
    const items = [pt(0, 0), pt(1, 0), pt(100, 100), pt(101, 100)];
    const { clusters, noise } = clusterDBSCAN(items, 2, 2);
    expect(clusters.length).toBe(2);
    expect(noise.length).toBe(0);
  });

  it('reports isolated points as noise', () => {
    const items = [pt(0, 0), pt(1, 0), pt(500, 500)];
    const { clusters, noise } = clusterDBSCAN(items, 2, 2);
    expect(clusters.length).toBe(1);
    expect(clusters[0].count).toBe(2);
    expect(noise.length).toBe(1);
  });

  it('returns empty on empty input', () => {
    const { clusters, noise } = clusterDBSCAN([], 10, 2);
    expect(clusters.length).toBe(0);
    expect(noise.length).toBe(0);
  });
});
