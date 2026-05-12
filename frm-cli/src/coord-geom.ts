// Generic 3D geometry helpers — extracted from commands/beltGraph.ts so that
// other commands (factoryMap, future zone code) can reuse them without
// pulling in belt-specific types or creating a cyclic import.

import { distance3D } from './coord.js';

export interface Point3D { x: number; y: number; z: number }
export interface AABB { min: Point3D; max: Point3D }

// Uniform-grid 3D spatial index. Stores arbitrary payloads keyed by a point;
// findNear() returns payloads whose stored point is within `radius` of the
// query point. cellSize ≈ 2× the expected query radius gives the best balance
// (the lookup scans a 3×3×3 neighbourhood of cells).
export class SpatialIndex<T> {
  private grid = new Map<string, Array<{ payload: T; pt: Point3D }>>();
  private cell: number;

  constructor(cellSize: number) {
    this.cell = Math.max(cellSize, 0.1);
  }

  private key(x: number, y: number, z: number): string {
    return `${Math.floor(x / this.cell)},${Math.floor(y / this.cell)},${Math.floor(z / this.cell)}`;
  }

  add(pt: Point3D, payload: T): void {
    const k = this.key(pt.x, pt.y, pt.z);
    let bucket = this.grid.get(k);
    if (!bucket) { bucket = []; this.grid.set(k, bucket); }
    bucket.push({ payload, pt });
  }

  findNear(pt: Point3D, radius: number): T[] {
    const cx = Math.floor(pt.x / this.cell);
    const cy = Math.floor(pt.y / this.cell);
    const cz = Math.floor(pt.z / this.cell);
    const out: T[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = this.grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!bucket) continue;
          for (const e of bucket) {
            if (distance3D(pt, e.pt) <= radius) out.push(e.payload);
          }
        }
      }
    }
    return out;
  }
}

// Returns 0 if the point is inside the box; otherwise the Euclidean distance
// from the point to the nearest face of the box.
export function ptToAABB(p: Point3D, box: AABB): number {
  const dx = Math.max(box.min.x - p.x, 0, p.x - box.max.x);
  const dy = Math.max(box.min.y - p.y, 0, p.y - box.max.y);
  const dz = Math.max(box.min.z - p.z, 0, p.z - box.max.z);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

// 3D point-to-segment Euclidean distance (segment endpoints a, b).
export function pointToSegmentDist3D(p: Point3D, a: Point3D, b: Point3D): number {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const len2 = dx * dx + dy * dy + dz * dz;
  if (len2 === 0) return distance3D(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy + (p.z - a.z) * dz) / len2));
  return distance3D(p, { x: a.x + t * dx, y: a.y + t * dy, z: a.z + t * dz });
}
