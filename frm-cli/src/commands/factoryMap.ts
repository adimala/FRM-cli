import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { get } from '../client.js';
import type { Config } from '../env.js';
import {
  bbox,
  cluster,
  distance2D,
  extractPoint,
  toLocated,
  type Located,
  type Point,
} from '../coord.js';

export const SCHEMA_VERSION = 1;
const CACHE_PATH = resolve(process.cwd(), '.frm-cache', 'factory-map.json');

export interface FactoryMapCluster {
  id: string;
  label: string;
  memberIds: string[];
  bbox: ReturnType<typeof bbox>;
  zRange: { min: number; max: number; span: number };
  buildingClasses: Record<string, number>;
  power: { consumedMW: number; maxMW: number; circuits: number[] };
  overclock: { boostedCount: number; sloopedCount: number; avgClock: number; maxClock: number };
  health: { total: number; idle: number; idlePct: number; starvedRecipes: string[] };
  quadrant: string;
  stories: { count: number; floors: Array<{ z: number; buildings: number; dominantOutputs: string[] }> };
  recipeFlow: {
    inputs: Array<{ item: string; theoreticalPerMin: number }>;
    intermediates: Array<{ item: string; producedPerMin: number; consumedPerMin: number }>;
    outputs: Array<{ item: string; theoreticalPerMin: number }>;
  };
  ports: {
    trainStations: Array<{ id: string; name: string; location: Point; loadingPlatforms: number; unloadingPlatforms: number; activeItems: string[] }>;
    droneStations: Array<{ id: string; name: string; location: Point; pairedStation: string; outboundItems: string[]; inboundItems: string[] }>;
  };
  storage: Array<{ id: string; name: string; location: Point; items: Array<{ item: string; amount: number }> }>;
  nearestLandmark: { name: string; kind: string; distance: number } | null;
}

export interface FactoryMap {
  schemaVersion: number;
  generatedAt: string;
  radius: number;
  autoRadius: boolean;
  inputBuildings: number;
  totalBuildings: number;
  clusters: FactoryMapCluster[];
}

interface FactoryRow {
  id: string;
  name: string;
  className: string;
  recipe: string;
  location: Point;
  productivity: number;
  manuSpeed: number;
  somersloops: number;
  powerShards: number;
  isConfigured: boolean;
  isProducing: boolean;
  powerConsumed: number;
  maxPowerConsumed: number;
  circuitId: number;
  production: Array<{ Name: string; MaxProd: number; CurrentProd: number }>;
  ingredients: Array<{ Name: string; MaxConsumed: number; CurrentConsumed: number; ConsPercent: number }>;
}

function autoRadius(points: Point[]): number {
  if (points.length < 2) return 5000;
  // Median nearest-neighbor distance × 4, clamped.
  const dists: number[] = [];
  for (let i = 0; i < points.length; i++) {
    let best = Infinity;
    for (let j = 0; j < points.length; j++) {
      if (i === j) continue;
      const d = distance2D(points[i], points[j]);
      if (d < best) best = d;
    }
    if (Number.isFinite(best)) dists.push(best);
  }
  dists.sort((a, b) => a - b);
  const median = dists[Math.floor(dists.length / 2)] ?? 1000;
  const r = median * 4;
  return Math.max(2000, Math.min(20000, r));
}

function clusterId(memberIds: string[]): string {
  const h = createHash('sha1').update([...memberIds].sort().join('|')).digest('hex');
  return `cluster:${h.slice(0, 8)}`;
}

function dominantOutputs(buildings: FactoryRow[]): string[] {
  const counts = new Map<string, number>();
  for (const b of buildings) {
    for (const p of b.production ?? []) {
      counts.set(p.Name, (counts.get(p.Name) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n);
}

function dominantStem(buildings: FactoryRow[]): string {
  const ranked = dominantOutputs(buildings);
  if (ranked.length === 0) return 'Empty zone';
  const total = buildings.length;
  const counts = new Map<string, number>();
  for (const b of buildings) for (const p of b.production ?? []) counts.set(p.Name, (counts.get(p.Name) ?? 0) + 1);
  const top = counts.get(ranked[0]) ?? 0;
  if (top / total >= 0.5) return `${ranked[0]} zone`;
  const top3 = ranked.slice(0, 3).join(' + ');
  return `Mixed: ${top3}`;
}

function quadrant(p: Point): string {
  const ns = p.x >= 0 ? 'N' : 'S';
  const ew = p.y >= 0 ? 'E' : 'W';
  return ns + ew;
}

// Bin building Z values into "floors". Tolerance ~400cm = standard Satisfactory
// floor height. A band counts as a floor if it holds ≥2 buildings.
function detectStories(buildings: FactoryRow[], tolerance = 400): FactoryMapCluster['stories'] {
  if (buildings.length === 0) return { count: 0, floors: [] };
  const sorted = [...buildings].sort((a, b) => (a.location.z ?? 0) - (b.location.z ?? 0));
  const bands: FactoryRow[][] = [];
  for (const b of sorted) {
    const z = b.location.z ?? 0;
    const last = bands[bands.length - 1];
    const lastZ = last ? (last[last.length - 1].location.z ?? 0) : null;
    if (last && lastZ !== null && z - lastZ <= tolerance) last.push(b);
    else bands.push([b]);
  }
  const floors = bands
    .filter((band) => band.length >= 2)
    .map((band) => {
      const avgZ = band.reduce((sum, b) => sum + (b.location.z ?? 0), 0) / band.length;
      return { z: Math.round(avgZ), buildings: band.length, dominantOutputs: dominantOutputs(band).slice(0, 3) };
    })
    .sort((a, b) => a.z - b.z);
  return { count: floors.length, floors };
}

function buildLabel(
  buildings: FactoryRow[],
  stories: FactoryMapCluster['stories'],
  quad: string,
  landmark: { name: string } | null
): string {
  const stem = dominantStem(buildings);
  const sizeBits = [`${buildings.length} bldgs`];
  if (stories.count > 1) sizeBits.push(`${stories.count} floors`);
  const where = landmark ? `${quad} near ${landmark.name}` : quad;
  return `${stem} (${sizeBits.join(', ')}) - ${where}`;
}

function classifyFlow(buildings: FactoryRow[]): FactoryMapCluster['recipeFlow'] {
  const produced = new Map<string, number>();
  const consumed = new Map<string, number>();
  for (const b of buildings) {
    for (const p of b.production ?? []) {
      produced.set(p.Name, (produced.get(p.Name) ?? 0) + (p.MaxProd ?? 0));
    }
    for (const ing of b.ingredients ?? []) {
      consumed.set(ing.Name, (consumed.get(ing.Name) ?? 0) + (ing.MaxConsumed ?? 0));
    }
  }
  const inputs: FactoryMapCluster['recipeFlow']['inputs'] = [];
  const intermediates: FactoryMapCluster['recipeFlow']['intermediates'] = [];
  const outputs: FactoryMapCluster['recipeFlow']['outputs'] = [];
  const items = new Set([...produced.keys(), ...consumed.keys()]);
  for (const item of items) {
    const p = produced.get(item) ?? 0;
    const c = consumed.get(item) ?? 0;
    if (p > 0 && c === 0) outputs.push({ item, theoreticalPerMin: round(p) });
    else if (c > 0 && p === 0) inputs.push({ item, theoreticalPerMin: round(c) });
    else if (p > 0 && c > 0) intermediates.push({ item, producedPerMin: round(p), consumedPerMin: round(c) });
  }
  inputs.sort((a, b) => b.theoreticalPerMin - a.theoreticalPerMin);
  outputs.sort((a, b) => b.theoreticalPerMin - a.theoreticalPerMin);
  intermediates.sort((a, b) => (b.producedPerMin + b.consumedPerMin) - (a.producedPerMin + a.consumedPerMin));
  return { inputs, intermediates, outputs };
}

function round(n: number, d = 2) {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

function summarizeOverclock(buildings: FactoryRow[]) {
  let boosted = 0;
  let slooped = 0;
  let clockSum = 0;
  let maxClock = 100;
  for (const b of buildings) {
    if ((b.manuSpeed ?? 100) > 100) boosted++;
    if ((b.somersloops ?? 0) > 0) slooped++;
    clockSum += b.manuSpeed ?? 100;
    if (b.manuSpeed > maxClock) maxClock = b.manuSpeed;
  }
  return {
    boostedCount: boosted,
    sloopedCount: slooped,
    avgClock: buildings.length ? round(clockSum / buildings.length, 1) : 100,
    maxClock: round(maxClock, 1),
  };
}

function summarizeHealth(buildings: FactoryRow[]) {
  let idle = 0;
  const starved = new Set<string>();
  for (const b of buildings) {
    if (b.isConfigured && (!b.isProducing || (b.productivity ?? 0) === 0)) idle++;
    for (const ing of b.ingredients ?? []) {
      if ((ing.ConsPercent ?? 100) < 90 && (ing.MaxConsumed ?? 0) > 0) {
        starved.add(`${b.recipe}:${ing.Name}`);
      }
    }
  }
  return {
    total: buildings.length,
    idle,
    idlePct: buildings.length ? round((idle / buildings.length) * 100, 1) : 0,
    starvedRecipes: [...starved].slice(0, 20),
  };
}

function summarizePower(buildings: FactoryRow[]) {
  let consumed = 0;
  let max = 0;
  const circuits = new Set<number>();
  for (const b of buildings) {
    consumed += b.powerConsumed ?? 0;
    max += b.maxPowerConsumed ?? 0;
    if (b.circuitId !== undefined && b.circuitId !== null) circuits.add(b.circuitId);
  }
  return { consumedMW: round(consumed, 2), maxMW: round(max, 2), circuits: [...circuits].sort((a, b) => a - b) };
}

function summarizeClasses(buildings: FactoryRow[]) {
  const counts: Record<string, number> = {};
  for (const b of buildings) {
    const short = b.name || b.className.replace(/^Build_/, '').replace(/_C$/, '');
    counts[short] = (counts[short] ?? 0) + 1;
  }
  return counts;
}

function pointsInBBox(items: Array<{ location: Point; [k: string]: any }>, box: ReturnType<typeof bbox>) {
  if (!box) return [];
  return items.filter((it) => {
    const p = it.location;
    return (
      p.x >= box.min.x && p.x <= box.max.x &&
      p.y >= box.min.y && p.y <= box.max.y
    );
  });
}

function expandBBox(box: ReturnType<typeof bbox>, padding: number) {
  if (!box) return null;
  return {
    min: { x: box.min.x - padding, y: box.min.y - padding, z: box.min.z - padding },
    max: { x: box.max.x + padding, y: box.max.y + padding, z: box.max.z + padding },
    center: box.center,
    size: box.size,
    count: box.count,
  };
}

async function fetchSafe<T>(cfg: Config, ep: string): Promise<T[]> {
  try {
    const data = await get(cfg, ep) as any;
    if (Array.isArray(data)) return data;
    if (data && typeof data === 'object') {
      const firstArr = Object.values(data).find(Array.isArray);
      if (firstArr) return firstArr as T[];
    }
    return [];
  } catch {
    return [];
  }
}

export async function buildFactoryMap(
  cfg: Config,
  opts: { radius?: number; auto?: boolean; minSize?: number; portPaddingCm?: number } = {}
): Promise<FactoryMap> {
  const factory = await get(cfg, '/getFactory') as any[];
  const rows: FactoryRow[] = factory.map((r) => ({
    id: r.ID,
    name: r.Name,
    className: r.ClassName,
    recipe: r.Recipe ?? '',
    location: extractPoint(r) ?? { x: 0, y: 0, z: 0 },
    productivity: r.Productivity ?? 0,
    manuSpeed: r.ManuSpeed ?? 100,
    somersloops: r.Somersloops ?? 0,
    powerShards: r.PowerShards ?? 0,
    isConfigured: !!r.IsConfigured,
    isProducing: !!r.IsProducing,
    powerConsumed: r.PowerInfo?.PowerConsumed ?? 0,
    maxPowerConsumed: r.PowerInfo?.MaxPowerConsumed ?? 0,
    circuitId: r.PowerInfo?.CircuitID,
    production: r.production ?? [],
    ingredients: r.ingredients ?? [],
  })).filter((r) => r.location.x !== 0 || r.location.y !== 0);

  const located: Located[] = rows.map((r) => ({ ...r.location, name: r.recipe || r.name, id: r.id, raw: r }));

  const radius = opts.auto || opts.radius === undefined ? autoRadius(located) : opts.radius;
  const autoApplied = opts.auto || opts.radius === undefined;
  const clusters = cluster(located, radius);
  const minSize = opts.minSize ?? 3;
  const filtered = clusters.filter((c) => c.count >= minSize);

  // Pre-fetch ancillary data once
  const portPad = opts.portPaddingCm ?? 15000;
  const [stations, drones, storage] = await Promise.all([
    fetchSafe<any>(cfg, '/getTrainStation'),
    fetchSafe<any>(cfg, '/getDroneStation'),
    fetchSafe<any>(cfg, '/getStorageInv'),
  ]);

  // Landmarks for nearest-landmark labeling (cheap subset)
  const landmarks: Array<{ name: string; kind: string; location: Point }> = [];
  for (const s of stations) {
    const p = extractPoint(s);
    if (p) landmarks.push({ name: s.Name, kind: 'TrainStation', location: p });
  }
  for (const d of drones) {
    const p = extractPoint(d);
    if (p) landmarks.push({ name: d.Name, kind: 'DroneStation', location: p });
  }

  const rowById = new Map(rows.map((r) => [r.id, r]));

  const built: FactoryMapCluster[] = filtered.map((c) => {
    const memberIds = c.members.map((m) => m.id!).filter(Boolean);
    const buildings = memberIds.map((id) => rowById.get(id)!).filter(Boolean);
    const box = c.bbox!;
    const paddedBox = expandBBox(box, portPad)!;

    // Train stations inside padded bbox
    const trainPorts = pointsInBBox(
      stations.map((s: any) => ({ ...s, location: extractPoint(s) ?? { x: 0, y: 0 } })),
      paddedBox
    ).map((s: any) => {
      const platforms = (s.CargoInventory ?? []) as any[];
      const loading = platforms.filter((p) => p.LoadingMode === 'Loading');
      const unloading = platforms.filter((p) => p.LoadingMode === 'Unloading');
      const activeItems = new Set<string>();
      for (const p of platforms) for (const it of p.Inventory ?? []) if (it.Name) activeItems.add(it.Name);
      return {
        id: s.ID,
        name: s.Name,
        location: s.location,
        loadingPlatforms: loading.length,
        unloadingPlatforms: unloading.length,
        activeItems: [...activeItems],
      };
    });

    // Drone stations inside padded bbox
    const dronePorts = pointsInBBox(
      drones.map((d: any) => ({ ...d, location: extractPoint(d) ?? { x: 0, y: 0 } })),
      paddedBox
    ).map((d: any) => ({
      id: d.ID,
      name: d.Name,
      location: d.location,
      pairedStation: d.PairedStation ?? 'None',
      outboundItems: (d.OutputInventory ?? []).map((it: any) => it.Name).filter(Boolean),
      inboundItems: (d.InputInventory ?? []).map((it: any) => it.Name).filter(Boolean),
    }));

    // Storage inside (unpadded) bbox
    const storeInZone = pointsInBBox(
      storage.map((s: any) => ({ ...s, location: extractPoint(s) ?? { x: 0, y: 0 } })),
      box
    ).map((s: any) => ({
      id: s.ID,
      name: s.Name,
      location: s.location,
      items: (s.Inventory ?? [])
        .filter((it: any) => it.Name && it.Amount > 0)
        .map((it: any) => ({ item: it.Name, amount: it.Amount })),
    }));

    // Nearest landmark to cluster center
    const center: Point = box.center;
    let nearest: FactoryMapCluster['nearestLandmark'] = null;
    for (const lm of landmarks) {
      const d = distance2D(center, lm.location);
      if (!nearest || d < nearest.distance) nearest = { name: lm.name, kind: lm.kind, distance: round(d, 0) };
    }

    const stories = detectStories(buildings);
    const quad = quadrant(box.center);
    return {
      id: clusterId(memberIds),
      label: buildLabel(buildings, stories, quad, nearest),
      memberIds,
      bbox: box,
      zRange: { min: round(box.min.z, 1), max: round(box.max.z, 1), span: round(box.size.z, 1) },
      buildingClasses: summarizeClasses(buildings),
      power: summarizePower(buildings),
      overclock: summarizeOverclock(buildings),
      health: summarizeHealth(buildings),
      quadrant: quad,
      stories,
      recipeFlow: classifyFlow(buildings),
      ports: { trainStations: trainPorts, droneStations: dronePorts },
      storage: storeInZone,
      nearestLandmark: nearest,
    };
  });

  built.sort((a, b) => b.health.total - a.health.total);

  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    radius: round(radius, 0),
    autoRadius: autoApplied,
    inputBuildings: rows.length,
    totalBuildings: factory.length,
    clusters: built,
  };
}

export function writeCache(map: FactoryMap, path: string = CACHE_PATH): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(map, null, 2));
  return path;
}

export function readCache(path: string = CACHE_PATH): FactoryMap | null {
  if (!existsSync(path)) return null;
  try {
    const data = JSON.parse(readFileSync(path, 'utf8')) as FactoryMap;
    if (data.schemaVersion !== SCHEMA_VERSION) return null;
    return data;
  } catch {
    return null;
  }
}

export function cachePath(): string {
  return CACHE_PATH;
}
