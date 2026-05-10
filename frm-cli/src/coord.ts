import { get } from './client.js';
import type { Config } from './env.js';

export interface Point {
  x: number;
  y: number;
  z?: number;
}

export interface Located extends Point {
  name?: string;
  id?: string;
  raw: any;
}

export function distance2D(a: Point, b: Point): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

export function distance3D(a: Point, b: Point): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = (a.z ?? 0) - (b.z ?? 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export function bbox(points: Point[]) {
  if (points.length === 0) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    const z = p.z ?? 0;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
    center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 },
    size: { x: maxX - minX, y: maxY - minY, z: maxZ - minZ },
    count: points.length,
  };
}

export function extractPoint(item: any): Point | null {
  if (!item || typeof item !== 'object') return null;
  if (item.location && typeof item.location.x === 'number') {
    return { x: item.location.x, y: item.location.y, z: item.location.z };
  }
  if (typeof item.x === 'number' && typeof item.y === 'number') {
    return { x: item.x, y: item.y, z: item.z };
  }
  const coords = item.features?.geometry?.coordinates;
  if (coords && typeof coords.x === 'number') {
    return { x: coords.x, y: coords.y, z: coords.z };
  }
  return null;
}

export function toLocated(item: any): Located | null {
  const p = extractPoint(item);
  if (!p) return null;
  return {
    ...p,
    name: item.Name ?? item.name,
    id: item.ID ?? item.id,
    raw: item,
  };
}

export async function resolvePlayerLocation(cfg: Config, name: string): Promise<Point> {
  const players = (await get(cfg, '/getPlayer')) as any[];
  const target = name === 'me' ? process.env.DEFAULT_PLAYER : name;
  if (!target) {
    throw new Error('--from me requires DEFAULT_PLAYER in .env');
  }
  const lc = target.toLowerCase();
  const match = players.find((p) => (p.Name ?? '').toLowerCase() === lc);
  if (!match) {
    const names = players.map((p) => p.Name).join(', ');
    throw new Error(`player "${target}" not found. Known: ${names}`);
  }
  const p = extractPoint(match);
  if (!p) throw new Error(`player "${target}" has no location`);
  return p;
}

// ---------- conversions ----------
// Satisfactory's compass/map UI shows distances in meters (rounded).
// FRM and save files report UE world coordinates in centimeters.
// 1 meter = 100 cm. No origin shift; +X, +Y, +Z axes match.

export function cmToMeters(p: Point): Point {
  return { x: p.x / 100, y: p.y / 100, z: p.z !== undefined ? p.z / 100 : undefined };
}

export function metersToCm(p: Point): Point {
  return { x: p.x * 100, y: p.y * 100, z: p.z !== undefined ? p.z * 100 : undefined };
}

// ---------- point-in-box ----------

export interface BBox2 {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  minZ?: number;
  maxZ?: number;
}

export function inside(p: Point, box: BBox2): boolean {
  if (p.x < box.minX || p.x > box.maxX) return false;
  if (p.y < box.minY || p.y > box.maxY) return false;
  if (box.minZ !== undefined && box.maxZ !== undefined && p.z !== undefined) {
    if (p.z < box.minZ || p.z > box.maxZ) return false;
  }
  return true;
}

// ---------- agglomerative clustering ----------
// Greedy single-link: for each point, attach to first cluster whose centroid is
// within `radius`; otherwise start a new cluster. Centroid updates on attach.
// Order-dependent (good enough for "give me a quick spatial summary").

export interface Cluster {
  center: Point;
  count: number;
  members: Located[];
  bbox: ReturnType<typeof bbox>;
}

export function cluster(items: Located[], radius: number, use3D = false): Cluster[] {
  const dist = use3D ? distance3D : distance2D;
  const clusters: Cluster[] = [];
  for (const item of items) {
    let attached = false;
    for (const c of clusters) {
      if (dist(c.center, item) <= radius) {
        const n = c.count;
        c.center = {
          x: (c.center.x * n + item.x) / (n + 1),
          y: (c.center.y * n + item.y) / (n + 1),
          z:
            c.center.z !== undefined && item.z !== undefined
              ? (c.center.z * n + item.z) / (n + 1)
              : c.center.z ?? item.z,
        };
        c.members.push(item);
        c.count += 1;
        attached = true;
        break;
      }
    }
    if (!attached) {
      clusters.push({
        center: { x: item.x, y: item.y, z: item.z },
        count: 1,
        members: [item],
        bbox: null,
      });
    }
  }
  for (const c of clusters) c.bbox = bbox(c.members);
  return clusters;
}

export async function landmarks(cfg: Config): Promise<Located[]> {
  const sources: Array<[string, string]> = [
    ['/getTrainStation', 'TrainStation'],
    ['/getDroneStation', 'DroneStation'],
    ['/api/factory/hub-terminals', 'Hub'],
    ['/api/factory/space-elevators', 'SpaceElevator'],
  ];
  const results: Located[] = [];
  for (const [ep, kind] of sources) {
    try {
      const data = (await get(cfg, ep)) as any;
      const arr = Array.isArray(data) ? data : Array.isArray(data?.[Object.keys(data)[0]]) ? data[Object.keys(data)[0]] : [];
      for (const item of arr) {
        const located = toLocated(item);
        if (!located) continue;
        located.raw = { ...located.raw, _kind: kind };
        results.push(located);
      }
    } catch {
      // endpoint not present on this server — skip
    }
  }
  return results;
}
