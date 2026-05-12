import type { Config } from '../env.js';
import { beltGraph } from './beltGraph.js';
import type { BuildingRef, ChainSummary } from './beltGraph.js';
import { buildRecipeDb } from './recipeDb.js';
import { fetchFactory } from './reads.js';
import type { FrmBuildingFlowItem } from '../frm-types.js';

// Storage buildings share an inventory pool — any item entering from any port mixes
// into one pool, making item attribution from their output chains impossible.
const STORAGE_PASSTHROUGH_CLASSES = new Set([
  'Build_StorageContainerMk1_C',
  'Build_StorageContainerMk2_C',
  'Build_CentralStorage_C',
]);

export interface ChainItemAttribution {
  chainId: number;
  startBuilding: BuildingRef | null;
  endBuilding: BuildingRef | null;
  // true when the destination is a storage container — item identity is unknowable from recipe.
  destinationUnconstrained: boolean;
  inferredItem: string | null;       // className when candidates narrows to exactly one
  inferredItemName: string | null;   // display name when inferredItem is set
  inferredCandidates: string[];      // all className candidates (always populated)
  inferredCandidateNames: string[];  // display names aligned with inferredCandidates
  // null when either building is absent or its recipe has no relevant flow items.
  attributionSource: 'recipe-intersect' | 'source-only' | 'dest-only' | 'none';
}

// Resolve the building at one end of a chain, following floor-hole links transitively.
// floor-hole: a conveyor lift passes through a floor. The lift end is matched to the
// partner chain at the same hole; the OPPOSITE end of the partner chain carries the
// real producing/consuming building.
function resolveEndBuilding(
  chainId: number,
  end: 'start' | 'end',
  chainMap: Map<number, ChainSummary>,
  visited = new Set<string>()
): BuildingRef | null {
  const key = `${chainId}:${end}`;
  if (visited.has(key)) return null;
  visited.add(key);

  const chain = chainMap.get(chainId);
  if (!chain) return null;

  const building = end === 'start' ? chain.startBuilding : chain.endBuilding;
  if (building) return building;

  // No building — look for a floor-hole link at this end.
  const hole = chain.floorHoleEnds.find((fh) => fh.end === end);
  if (!hole) return null;

  // The partner chain's `partnerEnd` is closest to this floor-hole.
  // The building we want is at the OPPOSITE end of the partner chain.
  const partnerOtherEnd: 'start' | 'end' = hole.partnerEnd === 'start' ? 'end' : 'start';
  return resolveEndBuilding(hole.partnerChainId, partnerOtherEnd, chainMap, visited);
}

export async function beltItems(
  cfg: Config,
  opts: {
    snapRadiusCm?: number;
    junctionSnapCm?: number;
    buildingSnapCm?: number;
    chainId?: number;
    unresolved?: boolean;
  } = {}
): Promise<{ attributedCount: number; unresolvedCount: number; chains: ChainItemAttribution[] }> {
  const [graphResult, db, buildings] = await Promise.all([
    beltGraph(cfg, {
      snapRadiusCm: opts.snapRadiusCm,
      junctionSnapCm: opts.junctionSnapCm,
      buildingSnapCm: opts.buildingSnapCm,
      stats: true,
    }),
    buildRecipeDb(cfg),
    fetchFactory(cfg),
  ]);

  // Build lookups.
  const chainMap = new Map<number, ChainSummary>(
    (graphResult.chains as ChainSummary[]).map((c) => [c.chainId, c])
  );

  // Map building ID → set of produced item classNames (from recipe products).
  const producedBy = new Map<string, Set<string>>();
  // Map building ID → set of consumed item classNames (from recipe ingredients).
  const consumedBy = new Map<string, Set<string>>();

  // Index by recipeClassName to look up flow items from recipe DB.
  const recipeByClass = new Map(db.recipes.map((r) => [r.className, r]));

  for (const b of buildings) {
    if (!b.recipeClassName) continue;
    const recipe = recipeByClass.get(b.recipeClassName);
    if (!recipe) continue;

    const produced = new Set(recipe.products.map((p) => p.className));
    const consumed = new Set(recipe.ingredients.map((i) => i.className));

    if (produced.size > 0) producedBy.set(b.id, produced);
    if (consumed.size > 0) consumedBy.set(b.id, consumed);
  }

  const results: ChainItemAttribution[] = [];

  for (const chain of graphResult.chains as ChainSummary[]) {
    if (opts.chainId !== undefined && chain.chainId !== opts.chainId) continue;

    const srcBuilding = resolveEndBuilding(chain.chainId, 'start', chainMap);
    const dstBuilding = resolveEndBuilding(chain.chainId, 'end', chainMap);

    const destinationUnconstrained =
      dstBuilding !== null && STORAGE_PASSTHROUGH_CLASSES.has(dstBuilding.className);

    let candidates: string[] = [];
    let attributionSource: ChainItemAttribution['attributionSource'] = 'none';

    const srcItems = srcBuilding ? producedBy.get(srcBuilding.id) : undefined;
    const dstItems = dstBuilding && !destinationUnconstrained ? consumedBy.get(dstBuilding.id) : undefined;

    if (srcItems && dstItems) {
      // Ideal case: intersect source products with destination ingredients.
      candidates = [...srcItems].filter((cn) => dstItems.has(cn));
      attributionSource = 'recipe-intersect';
    } else if (srcItems) {
      candidates = [...srcItems];
      attributionSource = 'source-only';
    } else if (dstItems) {
      candidates = [...dstItems];
      attributionSource = 'dest-only';
    }

    const inferredItem = candidates.length === 1 ? candidates[0] : null;
    const inferredItemName = inferredItem ? (db.itemNames.get(inferredItem) ?? inferredItem) : null;
    const inferredCandidateNames = candidates.map((cn) => db.itemNames.get(cn) ?? cn);

    results.push({
      chainId: chain.chainId,
      startBuilding: srcBuilding,
      endBuilding: dstBuilding,
      destinationUnconstrained,
      inferredItem,
      inferredItemName,
      inferredCandidates: candidates,
      inferredCandidateNames,
      attributionSource,
    });
  }

  const attributedCount = results.filter((r) => r.inferredItem !== null).length;
  const unresolvedCount = results.filter((r) => r.attributionSource === 'none').length;

  const filtered = opts.unresolved
    ? results.filter((r) => r.attributionSource === 'none')
    : results;

  return { attributedCount, unresolvedCount, chains: filtered };
}
