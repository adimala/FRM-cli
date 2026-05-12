import type { Config } from '../env.js';
import { readCache } from './factoryMap.js';
import { beltGraph } from './beltGraph.js';
import { buildRecipeDb } from './recipeDb.js';
import { fetchFactory } from './reads.js';
import type { ChainSummary } from './beltGraph.js';

const SAT_THRESHOLD = 0.95;
// Tolerance matches factoryHealth — within ±5% is considered noise, not a fault.
const TOLERANCE = 5;

export type ZoneDiagnosis = 'supply-constrained' | 'missing-connection' | 'unknown';

export interface ZoneCoherenceInboundChain {
  chainId: number;
  inferredItem: string | null;
  inferredItemName: string | null;
  saturationRatio: number | null;  // null if no monitors on this chain
  isSaturated: boolean;
}

export interface ZoneCoherenceBuilding {
  id: string;
  name: string;
  recipe: string;
  state: 'input-limited' | 'input-limited-and-worse';
  lowestConsPercent: number;
  inboundChains: ZoneCoherenceInboundChain[];
  diagnosis: ZoneDiagnosis;
}

export interface ZoneCoherenceOut {
  zoneId: string;
  zoneLabel: string;
  inputLimitedCount: number;
  supplyConstrained: number;
  missingConnection: number;
  unknown: number;
  buildings: ZoneCoherenceBuilding[];
}

export async function zoneCoherence(
  cfg: Config,
  idOrLabel: string
): Promise<ZoneCoherenceOut> {
  const map = readCache();
  if (!map) throw new Error('no factory-map cache. Run `frm factory-map` first.');

  const q = idOrLabel.toLowerCase();
  const cluster = map.clusters.find(
    (c) => c.id === idOrLabel || c.id.toLowerCase() === q || c.label.toLowerCase().includes(q)
  );
  if (!cluster) {
    const ids = map.clusters.map((c) => `${c.id} — ${c.label}`).slice(0, 20).join('\n  ');
    throw new Error(`cluster "${idOrLabel}" not found. Known:\n  ${ids}`);
  }

  const memberSet = new Set(cluster.memberIds);

  // Single parallel fetch — beltGraph is shared for both attribution and saturation.
  const [graphResult, db, buildings] = await Promise.all([
    beltGraph(cfg, { stats: true }),
    buildRecipeDb(cfg),
    fetchFactory(cfg),
  ]);

  // Recipe lookup for item attribution.
  const recipeByClass = new Map(db.recipes.map((r) => [r.className, r]));
  const producedBy = new Map<string, Set<string>>();
  const consumedBy = new Map<string, Set<string>>();

  // Classify input-limited buildings inline (same logic as factoryHealth).
  const inputLimitedIds = new Set<string>();
  const healthStateById = new Map<string, 'input-limited' | 'input-limited-and-worse'>();
  const lowestConsPctById = new Map<string, number>();

  for (const b of buildings) {
    if (!b.isConfigured || b.isPaused) continue;

    if (b.recipeClassName) {
      const recipe = recipeByClass.get(b.recipeClassName);
      if (recipe) {
        const produced = new Set(recipe.products.map((p) => p.className));
        const consumed = new Set(recipe.ingredients.map((i) => i.className));
        if (produced.size > 0) producedBy.set(b.id, produced);
        if (consumed.size > 0) consumedBy.set(b.id, consumed);
      }
    }

    // Health state classification.
    const clockPct = b.manuSpeed ?? 100;
    const productivity = b.productivity ?? 0;
    let lowestConsPercent: number | null = null;
    for (const ing of b.ingredients ?? []) {
      if (ing.ConsPercent !== undefined && ing.ConsPercent !== null) {
        lowestConsPercent =
          lowestConsPercent === null ? ing.ConsPercent : Math.min(lowestConsPercent, ing.ConsPercent);
      }
    }
    const inputStarved = lowestConsPercent !== null && lowestConsPercent < clockPct - TOLERANCE;
    if (inputStarved) {
      const expected = lowestConsPercent!;
      const residual = productivity - expected;
      const state = residual <= -TOLERANCE ? 'input-limited-and-worse' : 'input-limited';
      inputLimitedIds.add(b.id);
      healthStateById.set(b.id, state);
      lowestConsPctById.set(b.id, lowestConsPercent!);
    }
  }

  const buildingByIdMap = new Map(buildings.map((b) => [b.id, b]));

  // Index chains by endBuilding.id for fast lookup.
  // Limitation: floor-hole stitching (conveyor lift through floor holes) not applied here —
  // chains traversing floor holes won't resolve a direct endBuilding. Covers direct connections.
  const chainsByEndBuilding = new Map<string, ChainSummary[]>();
  for (const chain of graphResult.chains as ChainSummary[]) {
    if (!chain.endBuilding) continue;
    const list = chainsByEndBuilding.get(chain.endBuilding.id) ?? [];
    list.push(chain);
    chainsByEndBuilding.set(chain.endBuilding.id, list);
  }

  const coherenceBuildings: ZoneCoherenceBuilding[] = [];

  for (const buildingId of memberSet) {
    if (!inputLimitedIds.has(buildingId)) continue;

    const b = buildingByIdMap.get(buildingId);
    if (!b) continue;

    const inboundChains: ZoneCoherenceInboundChain[] = [];
    for (const chain of chainsByEndBuilding.get(buildingId) ?? []) {
      // Item attribution: intersect source products with this building's consumed items.
      const srcItems = chain.startBuilding ? producedBy.get(chain.startBuilding.id) : undefined;
      const dstItems = consumedBy.get(buildingId);
      let candidates: string[] = [];
      if (srcItems && dstItems) {
        candidates = [...srcItems].filter((cn) => dstItems.has(cn));
      } else if (srcItems) {
        candidates = [...srcItems];
      } else if (dstItems) {
        candidates = [...dstItems];
      }
      const inferredItem = candidates.length === 1 ? candidates[0] : null;
      const inferredItemName = inferredItem ? (db.itemNames.get(inferredItem) ?? inferredItem) : null;

      // Saturation: peak measured IPM vs bottleneck capacity (same as beltSaturation).
      let saturationRatio: number | null = null;
      let isSaturated = false;
      if (chain.monitors.length > 0 && chain.bottleneckCapacityPerMin > 0) {
        const peak = Math.max(...chain.monitors.map((m) => m.measuredIPM));
        saturationRatio = peak / chain.bottleneckCapacityPerMin;
        isSaturated = saturationRatio >= SAT_THRESHOLD;
      }

      inboundChains.push({ chainId: chain.chainId, inferredItem, inferredItemName, saturationRatio, isSaturated });
    }

    let diagnosis: ZoneDiagnosis;
    if (inboundChains.length === 0) {
      diagnosis = 'unknown';
    } else if (inboundChains.some((c) => c.isSaturated)) {
      diagnosis = 'supply-constrained';
    } else {
      diagnosis = 'missing-connection';
    }

    coherenceBuildings.push({
      id: buildingId,
      name: b.name,
      recipe: b.recipe,
      state: healthStateById.get(buildingId)!,
      lowestConsPercent: lowestConsPctById.get(buildingId) ?? 0,
      inboundChains,
      diagnosis,
    });
  }

  // Sort: supply-constrained first (upstream fix needed), then missing-connection, then unknown.
  const order: Record<ZoneDiagnosis, number> = { 'supply-constrained': 0, 'missing-connection': 1, unknown: 2 };
  coherenceBuildings.sort(
    (a, b) => order[a.diagnosis] - order[b.diagnosis] || a.lowestConsPercent - b.lowestConsPercent
  );

  const supplyConstrained = coherenceBuildings.filter((b) => b.diagnosis === 'supply-constrained').length;
  const missingConnection = coherenceBuildings.filter((b) => b.diagnosis === 'missing-connection').length;
  const unknown = coherenceBuildings.filter((b) => b.diagnosis === 'unknown').length;

  return {
    zoneId: cluster.id,
    zoneLabel: cluster.label,
    inputLimitedCount: coherenceBuildings.length,
    supplyConstrained,
    missingConnection,
    unknown,
    buildings: coherenceBuildings,
  };
}
