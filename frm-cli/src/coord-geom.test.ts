import { describe, it, expect } from 'vitest';
import { SpatialIndex, ptToAABB, pointToSegmentDist3D } from './coord-geom.js';

describe('ptToAABB', () => {
  const box = { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } };

  it('returns 0 inside the box', () => {
    expect(ptToAABB({ x: 5, y: 5, z: 5 }, box)).toBe(0);
    expect(ptToAABB({ x: 0, y: 0, z: 0 }, box)).toBe(0);
    expect(ptToAABB({ x: 10, y: 10, z: 10 }, box)).toBe(0);
  });

  it('returns distance to nearest face when outside', () => {
    expect(ptToAABB({ x: 15, y: 5, z: 5 }, box)).toBe(5);   // 5 east of east face
    expect(ptToAABB({ x: -3, y: 5, z: 5 }, box)).toBe(3);
    expect(ptToAABB({ x: 13, y: 14, z: 5 }, box)).toBe(5); // sqrt(3²+4²)
  });
});

describe('pointToSegmentDist3D', () => {
  it('returns endpoint distance for degenerate segment', () => {
    const a = { x: 1, y: 2, z: 3 };
    expect(pointToSegmentDist3D({ x: 4, y: 2, z: 3 }, a, a)).toBe(3);
  });

  it('returns perpendicular distance when projection falls inside', () => {
    const d = pointToSegmentDist3D(
      { x: 5, y: 1, z: 0 },
      { x: 0, y: 0, z: 0 },
      { x: 10, y: 0, z: 0 },
    );
    expect(d).toBeCloseTo(1, 9);
  });

  it('returns endpoint distance when projection is past an end', () => {
    const d = pointToSegmentDist3D(
      { x: 20, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
      { x: 10, y: 0, z: 0 },
    );
    expect(d).toBeCloseTo(10, 9);
  });
});

describe('SpatialIndex', () => {
  it('returns nearby payloads within radius', () => {
    const idx = new SpatialIndex<string>(50);
    idx.add({ x: 0, y: 0, z: 0 }, 'origin');
    idx.add({ x: 10, y: 0, z: 0 }, 'east');
    idx.add({ x: 1000, y: 0, z: 0 }, 'far');

    const near = idx.findNear({ x: 0, y: 0, z: 0 }, 20);
    expect(near.sort()).toEqual(['east', 'origin']);
  });

  it('excludes payloads outside radius', () => {
    const idx = new SpatialIndex<number>(10);
    idx.add({ x: 0, y: 0, z: 0 }, 1);
    idx.add({ x: 100, y: 0, z: 0 }, 2);
    expect(idx.findNear({ x: 0, y: 0, z: 0 }, 10)).toEqual([1]);
  });

  it('handles cellSize larger than radius (3×3 neighbourhood)', () => {
    const idx = new SpatialIndex<string>(1000);
    idx.add({ x: 0, y: 0, z: 0 }, 'a');
    idx.add({ x: 5, y: 5, z: 5 }, 'b');
    const near = idx.findNear({ x: 1, y: 1, z: 1 }, 50);
    expect(near.sort()).toEqual(['a', 'b']);
  });

  it('returns empty for empty index', () => {
    const idx = new SpatialIndex<string>(10);
    expect(idx.findNear({ x: 0, y: 0, z: 0 }, 100)).toEqual([]);
  });
});
