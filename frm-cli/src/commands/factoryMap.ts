import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { get } from '../client.js';
import type { Config } from '../env.js';
import { withBench } from '../bench/instrument.js';
import {
  bbox,
  clusterDBSCAN,
  distance2D,
  extractPoint,
  toLocated,
  type Located,
  type Point,
} from '../coord.js';

export const SCHEMA_VERSION = 4;
const CACHE_PATH = resolve(process.cwd(), '.frm-cache', 'factory-map.json');

export interface FactoryMapCluster {
  id: string;
  label: string;
  memberIds: string[];
  bbox: ReturnType<typeof bbox>;
  zRange: { min: number; max: number; span: number };
  buildingClasses: Record<string, number>;
  power: {
    consumedMW: number;
    maxMW: number;
    circuits: number[];
    generation: { producedMW: number; capacityMW: number } | null;
  };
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
  productionLineCount: number;
}

export interface FactoryMap {
  schemaVersion: number;
  generatedAt: string;
  radius: number;
  autoRadius: boolean;
  inputBuildings: number;
  totalBuildings: number;
  noiseBuildings: number;
  clusters: FactoryMapCluster[];
}

interface FactoryRow {
  kind: 'factory' | 'generator';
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
  // generator-only
  generationMW?: number;
  maxGenerationMW?: number;
}

// Fuel consumption rates per item ClassName at 100% overclock (items or m³ per min per generator).
// Water (Desc_Water_C) appears in FuelInventory for coal/nuclear but has no standalone rate here —
// the rate is implicit from the primary fuel entry above it in the FuelInventory array.
const ITEM_FUEL_RATE: Record<string, number> = {
  'Desc_LiquidFuel_C':        45,
  'Desc_LiquidTurboFuel_C':   22.5,
  'Desc_RocketFuel_C':        13.333,
  'Desc_IonizedFuel_C':       6,
  'Desc_Coal_C':              15,
  'Desc_CompactedCoal_C':     8.4,
  'Desc_PetroleumCoke_C':     25,
  'Desc_NuclearFuelRod_C':    0.2,
  'Desc_PlutoniumFuelRod_C':  0.1,
  'Desc_Biofuel_C':           12,
  'Desc_Water_C':             0,  // included to suppress fallback recipe name; rate is generator-class-specific
};

// Fallback recipe label by generator ClassName when FuelInventory is empty.
const CLASS_RECIPE: Record<string, string> = {
  'Build_GeneratorFuel_C':              'Fuel Generator',
  'Build_GeneratorCoal_C':             'Coal Generator',
  'Build_GeneratorNuclear_C':          'Nuclear Generator',
  'Build_GeneratorGeoThermal_C':       'Geothermal Generator',
  'Build_GeneratorBiomass_Automated_C':'Biomass Generator',
  'Build_GeneratorIntegratedBiomass_C':'Biomass Generator',
};

function mapGeneratorToRow(g: any): FactoryRow {
  const clockFactor = (g.CurrentPotential ?? 100) / 100;
  const loadPct: number = g.LoadPercentage ?? 0;

  // Both ProductionCapacity and PowerProductionPotential are already overclock-adjusted.
  // Use ProductionCapacity first (always present when running); fall back to PowerProductionPotential.
  const maxGenMW: number = g.ProductionCapacity ?? g.PowerProductionPotential ?? 0;
  const curGenMW = maxGenMW * (loadPct / 100);

  // Derive ingredients from FuelInventory items. FuelResource is a category string
  // ("Liquid", "Solid", "Geothermal") — not a ClassName — and is unreliable for rate lookup.
  const fuelInventory: Array<{ Name: string; ClassName: string }> = Array.isArray(g.FuelInventory) ? g.FuelInventory : [];
  const primaryFuel = fuelInventory.find((item) => item.ClassName !== 'Desc_Water_C' && item.ClassName in ITEM_FUEL_RATE);
  const recipe = primaryFuel
    ? `${primaryFuel.Name} Generator`
    : (CLASS_RECIPE[g.ClassName ?? ''] ?? (g.ClassName ?? '').replace(/^Build_/, '').replace(/_C$/, ''));

  const ingredients: FactoryRow['ingredients'] = [];
  for (const item of fuelInventory) {
    const baseRate = ITEM_FUEL_RATE[item.ClassName];
    if (baseRate === undefined || baseRate === 0) continue;
    const maxConsumed = baseRate * clockFactor;
    ingredients.push({
      Name: item.Name,
      MaxConsumed: round(maxConsumed, 3),
      CurrentConsumed: round(maxConsumed * (loadPct / 100), 3),
      ConsPercent: loadPct,
    });
  }

  return {
    kind: 'generator',
    id: g.ID,
    name: g.Name ?? 'Generator',
    className: g.ClassName ?? '',
    recipe,
    location: extractPoint(g) ?? { x: 0, y: 0, z: 0 },
    productivity: loadPct / 100,
    manuSpeed: g.CurrentPotential ?? 100,
    somersloops: 0,
    powerShards: 0,
    isConfigured: true,
    isProducing: loadPct > 0,
    powerConsumed: 0,
    maxPowerConsumed: 0,
    circuitId: -1,
    production: [],
    ingredients,
    generationMW: round(curGenMW, 2),
    maxGenerationMW: round(maxGenMW, 2),
  };
}

function autoRadius(points: Point[], minR = 2000, maxR = 20000): number {
  return withBench('fn:autoRadius', { n: points.length, minR, maxR }, () =>
    _autoRadiusImpl(points, minR, maxR),
  );
}

function _autoRadiusImpl(points: Point[], minR: number, maxR: number): number {
  if (points.length < 2) return minR;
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
  return Math.max(minR, Math.min(maxR, r));
}

function clusterId(memberIds: string[]): string {
  const h = createHash('sha1').update([...memberIds].sort().join('|')).digest('hex');
  return `cluster:${h.slice(0, 8)}`;
}

interface ProductionLine {
  centroid: Located;
  members: Located[];
  recipe: string;
}

// Pass 1: group same-recipe buildings into production lines using per-recipe dynamic epsilon.
// Each group that DBSCAN clusters becomes one production line with a centroid for pass 2.
// Buildings with no recipe and lone recipe buildings fall through as singletons.
function groupByRecipe(
  located: Located[],
  rowById: Map<string, FactoryRow>,
): { productionLines: ProductionLine[]; singletons: Located[] } {
  const byRecipe = new Map<string, Located[]>();
  const singletons: Located[] = [];

  for (const loc of located) {
    const recipe = (loc.id ? rowById.get(loc.id)?.recipe : undefined) ?? '';
    if (!recipe) { singletons.push(loc); continue; }
    const grp = byRecipe.get(recipe) ?? [];
    grp.push(loc);
    byRecipe.set(recipe, grp);
  }

  const productionLines: ProductionLine[] = [];

  for (const [recipe, members] of byRecipe) {
    if (members.length === 1) { singletons.push(members[0]); continue; }
    // Tight per-recipe epsilon: calibrated for same-line building spacing (400–6000 cm)
    const ε = autoRadius(members, 400, 6000);
    const { clusters: lineClusters, noise: lineNoise } = clusterDBSCAN(members, ε, 2);
    for (const lc of lineClusters) {
      const ids = lc.members.map((m) => m.id!).filter(Boolean);
      productionLines.push({
        centroid: {
          x: lc.center.x,
          y: lc.center.y,
          z: lc.center.z ?? 0,
          name: recipe,
          id: clusterId(ids),
          raw: {},
        },
        members: lc.members,
        recipe,
      });
    }
    for (const loc of lineNoise) singletons.push(loc);
  }

  return { productionLines, singletons };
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

// Highest ingredient count among buildings that produce a specific item.
// Assembler (2 inputs) > Constructor (1 input), so higher-tier products rank first.
function outputTier(buildings: FactoryRow[], item: string): number {
  let max = 0;
  for (const b of buildings) {
    if ((b.production ?? []).some((p) => p.Name === item)) {
      max = Math.max(max, (b.ingredients ?? []).length);
    }
  }
  return max;
}

// Derive a zone name from its net-output flow.
// Ranks net outputs by building complexity tier first (assembler > constructor),
// then by throughput within the same tier. This prevents bulk commodities like
// Concrete (constructor, 45/min) from outranking Modular Frame (assembler, 2/min)
// just because they have higher item throughput.
function flowStem(flow: FactoryMapCluster['recipeFlow'], buildings: FactoryRow[]): string {
  // Generator-dominant zone: power wins the label when generators are the majority
  // or there are enough to form a meaningful power plant (≥4 avoids single singletons winning).
  const gens = buildings.filter((b) => b.kind === 'generator');
  if (gens.length >= 4 || (gens.length > 0 && gens.length * 2 >= buildings.length)) {
    const fuelNames = [...new Set(gens.map((b) => b.recipe.replace(/ Generator$/, '')).filter(Boolean))];
    const capacityMW = gens.reduce((s, b) => s + (b.maxGenerationMW ?? 0), 0);
    const stem = fuelNames.length === 1 ? `${fuelNames[0]} Power` : 'Mixed Power';
    const mwStr = capacityMW > 0 ? ` (${gens.length} gens, ${Math.round(capacityMW)} MW)` : ` (${gens.length} gens)`;
    return stem + mwStr;
  }

  const { outputs, intermediates } = flow;

  if (outputs.length > 0) {
    const ranked = [...outputs].sort((a, b) => {
      const ta = outputTier(buildings, a.item);
      const tb = outputTier(buildings, b.item);
      if (tb !== ta) return tb - ta;               // higher tier first
      return b.theoreticalPerMin - a.theoreticalPerMin; // throughput as tiebreaker
    });
    const top = ranked[0];
    if (ranked.length === 1) return `${top.item} zone`;
    // "X zone" if top item is the only one at its tier, or 60%+ of same-tier throughput
    const sameTier = ranked.filter((o) => outputTier(buildings, o.item) === outputTier(buildings, top.item));
    const tierTotal = sameTier.reduce((s, o) => s + o.theoreticalPerMin, 0);
    // TODO: when the top item wins its tier, append lower-tier net outputs up to N
    // items — e.g. "Modular Frame zone (+Concrete, Screws)" — so the dominant product
    // wins the name but bulk commodity exports are still visible. Requires a
    // maxSecondaryOutputs option threaded from buildLabel → flowStem.
    if (sameTier.length === 1 || top.theoreticalPerMin / tierTotal >= 0.6) return `${top.item} zone`;
    return `Mixed: ${ranked.slice(0, 3).map((o) => o.item).join(' + ')}`;
  }

  // No net outputs — everything produced here is also consumed here.
  // Use top intermediate by combined throughput volume.
  if (intermediates.length > 0) {
    const top = intermediates[0]; // already sorted by producedPerMin + consumedPerMin desc
    const total = intermediates.reduce((s, i) => s + i.producedPerMin + i.consumedPerMin, 0);
    const topVol = top.producedPerMin + top.consumedPerMin;
    if (intermediates.length === 1 || topVol / total >= 0.6) return `${top.item} zone`;
    return `Mixed: ${intermediates.slice(0, 3).map((i) => i.item).join(' + ')}`;
  }

  // Truly empty/unconfigured zone — fall back to building count heuristic
  const ranked = dominantOutputs(buildings);
  if (ranked.length === 0) return 'Empty zone';
  return `${ranked[0]} zone`;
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
  landmark: { name: string } | null,
  flow: FactoryMapCluster['recipeFlow'],
): string {
  const stem = flowStem(flow, buildings);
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
    if (b.kind === 'generator') {
      if ((b.productivity ?? 0) === 0) idle++;
    } else {
      if (b.isConfigured && (!b.isProducing || (b.productivity ?? 0) === 0)) idle++;
    }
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
  let maxConsumed = 0;
  let produced = 0;
  let capacity = 0;
  const circuits = new Set<number>();
  for (const b of buildings) {
    if (b.kind === 'generator') {
      produced += b.generationMW ?? 0;
      capacity += b.maxGenerationMW ?? 0;
    } else {
      consumed += b.powerConsumed ?? 0;
      maxConsumed += b.maxPowerConsumed ?? 0;
      if (b.circuitId !== undefined && b.circuitId !== null && b.circuitId >= 0) circuits.add(b.circuitId);
    }
  }
  return {
    consumedMW: round(consumed, 2),
    maxMW: round(maxConsumed, 2),
    circuits: [...circuits].sort((a, b) => a - b),
    generation: capacity > 0 ? { producedMW: round(produced, 2), capacityMW: round(capacity, 2) } : null,
  };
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
  const params: Record<string, unknown> = { ...opts };
  return withBench('fn:buildFactoryMap', params, async () => {
    const result = await _buildFactoryMapImpl(cfg, opts);
    params.inputBuildings = result.inputBuildings;
    params.totalBuildings = result.totalBuildings;
    params.clusters = result.clusters.length;
    params.noiseBuildings = result.noiseBuildings;
    return result;
  });
}

async function _buildFactoryMapImpl(
  cfg: Config,
  opts: { radius?: number; auto?: boolean; minSize?: number; portPaddingCm?: number },
): Promise<FactoryMap> {
  const [factory, generatorsRaw] = await Promise.all([
    get(cfg, '/getFactory') as Promise<any[]>,
    fetchSafe<any>(cfg, '/getGenerators'),
  ]);
  const rows: FactoryRow[] = factory.map((r) => ({
    kind: 'factory' as const,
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

  const genRows: FactoryRow[] = generatorsRaw
    .map(mapGeneratorToRow)
    .filter((r) => r.location.x !== 0 || r.location.y !== 0);
  const allRows = [...rows, ...genRows];
  console.error(`[factory-map] generators: ${genRows.length} from /getGenerators`);

  const rowById = new Map(allRows.map((r) => [r.id, r]));
  const located: Located[] = allRows.map((r) => ({ ...r.location, name: r.recipe || r.name, id: r.id, raw: r }));

  // Pass 1: recipe-based production line grouping
  const { productionLines, singletons } = groupByRecipe(located, rowById);
  console.error(`[factory-map] pass1: ${productionLines.length} production lines, ${singletons.length} singletons`);

  // Pass 2 input: one centroid per production line + standalone singletons
  const pass2Input: Located[] = [
    ...productionLines.map((pl, i) => ({ ...pl.centroid, raw: { _plIdx: i } })),
    ...singletons,
  ];

  const radius = opts.auto || opts.radius === undefined ? autoRadius(pass2Input) : opts.radius;
  const autoApplied = opts.auto || opts.radius === undefined;
  console.error(`[factory-map] pass2 ε: ${Math.round(radius)} cm`);

  // minPoints=1: every production line centroid and singleton is its own core point; no zone lost to noise
  const { clusters } = clusterDBSCAN(pass2Input, radius, 1);
  const minSize = opts.minSize ?? 2;

  // Filter by underlying building count (not centroid/singleton count in pass2)
  const filtered = clusters.filter((c) => {
    let count = 0;
    for (const point of c.members) {
      count += point.raw?._plIdx !== undefined ? productionLines[point.raw._plIdx].members.length : 1;
    }
    return count >= minSize;
  });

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

  const built: FactoryMapCluster[] = filtered.map((c) => {
    // Resolve each pass2 point back to its underlying building locations
    const allMembers: Located[] = [];
    let plCount = 0;
    for (const point of c.members) {
      if (point.raw?._plIdx !== undefined) {
        allMembers.push(...productionLines[point.raw._plIdx].members);
        plCount++;
      } else {
        allMembers.push(point);
      }
    }
    const memberIds = allMembers.map((m) => m.id!).filter(Boolean);
    const buildings = memberIds.map((id) => rowById.get(id)!).filter(Boolean);
    const box = bbox(allMembers)!;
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
    const flow = classifyFlow(buildings);
    return {
      id: clusterId(memberIds),
      label: buildLabel(buildings, stories, quad, nearest, flow),
      memberIds,
      bbox: box,
      zRange: { min: round(box.min.z, 1), max: round(box.max.z, 1), span: round(box.size.z, 1) },
      buildingClasses: summarizeClasses(buildings),
      power: summarizePower(buildings),
      overclock: summarizeOverclock(buildings),
      health: summarizeHealth(buildings),
      quadrant: quad,
      stories,
      recipeFlow: flow,
      ports: { trainStations: trainPorts, droneStations: dronePorts },
      storage: storeInZone,
      nearestLandmark: nearest,
      productionLineCount: plCount,
    };
  });

  built.sort((a, b) => b.health.total - a.health.total);

  const clusteredIds = new Set(built.flatMap((c) => c.memberIds));
  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    radius: round(radius, 0),
    autoRadius: autoApplied,
    inputBuildings: allRows.length,
    totalBuildings: factory.length + genRows.length,
    noiseBuildings: allRows.filter((r) => !clusteredIds.has(r.id)).length,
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
