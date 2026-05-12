import type { Config } from '../env.js';
import { buildRecipeDb } from './recipeDb.js';
import { fetchFactory } from './reads.js';
import type { FrmLocation } from '../frm-types.js';

export interface BuildingDepth {
  id: string;
  name: string;
  className: string;
  recipe: string;
  recipeClassName: string;
  recipeDepth: number;
  location: FrmLocation;
}

// Iterations per relaxation pass. Min-depth converges in O(depth) passes.
const MAX_ITER = 60;

// Sentinel for "depth unknown" — larger than any real production chain.
const INF = 999;

// Compute the MINIMUM production depth for every item (shortest recipe path from raw resources).
//
// Min-depth semantics (vs max-depth):
//   - Avoids byproduct inflation: Compacted Coal from Rocket Fuel keeps depth 1 (standard recipe).
//   - Correctly handles alternate recipes: uses whichever recipe is shallowest.
//
// Two-round strategy handles items that are extractable but not in rawResourceClassNames (e.g.
// Water, which is also produced as a byproduct by Aluminum Scrap):
//   Round 1 — relax from true raw resources; items unreachable without extractor knowledge stay INF.
//   Fix-up  — set remaining INF items to 0 (they are environmentally extractable).
//   Round 2 — re-relax so items depending on those resources get correct depths.
function computeItemDepths(
  recipes: { ingredients: { className: string }[]; products: { className: string }[] }[],
  rawResourceClassNames: Set<string>
): Map<string, number> {
  // Collect every item that appears in any recipe.
  const allItems = new Set<string>();
  for (const r of recipes) {
    for (const i of r.ingredients) allItems.add(i.className);
    for (const p of r.products) allItems.add(p.className);
  }

  const itemDepth = new Map<string, number>();
  for (const cn of allItems) {
    itemDepth.set(cn, rawResourceClassNames.has(cn) ? 0 : INF);
  }

  function relax() {
    for (let iter = 0; iter < MAX_ITER; iter++) {
      let changed = false;
      for (const recipe of recipes) {
        const maxIngDepth = recipe.ingredients.reduce(
          (mx, ing) => Math.max(mx, itemDepth.get(ing.className) ?? INF),
          0
        );
        if (maxIngDepth >= INF) continue;  // ingredient unknown — skip this recipe
        const candidateDepth = 1 + maxIngDepth;
        for (const product of recipe.products) {
          if (rawResourceClassNames.has(product.className)) continue;
          const cur = itemDepth.get(product.className) ?? INF;
          if (candidateDepth < cur) {
            itemDepth.set(product.className, candidateDepth);
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
  }

  relax();  // Round 1: resolve everything reachable from true raw resources.

  // Fix-up: items still at INF are environmentally extractable resources not in rawResourceClassNames
  // (e.g. Water, which appears as a byproduct in recipes and is therefore excluded from that set).
  for (const [cn, depth] of itemDepth) {
    if (depth >= INF) itemDepth.set(cn, 0);
  }

  relax();  // Round 2: propagate corrected depths through chains that depend on those resources.

  return itemDepth;
}

export async function factoryDepth(
  cfg: Config,
  opts: { top?: number; min?: number } = {}
): Promise<{ maxDepth: number; buildings: BuildingDepth[] }> {
  const [db, buildings] = await Promise.all([buildRecipeDb(cfg), fetchFactory(cfg)]);

  const itemDepth = computeItemDepths(db.recipes, db.rawResourceClassNames);

  // Index recipes by className for fast lookup.
  const recipeByClass = new Map(db.recipes.map((r) => [r.className, r]));

  let results: BuildingDepth[] = buildings
    .filter((b) => b.isConfigured && b.recipeClassName)
    .map((b) => {
      const recipe = recipeByClass.get(b.recipeClassName);
      const depth = recipe
        ? recipe.products.reduce((mx, p) => Math.max(mx, itemDepth.get(p.className) ?? 0), 0)
        : 0;
      return {
        id: b.id,
        name: b.name,
        className: b.className,
        recipe: b.recipe,
        recipeClassName: b.recipeClassName,
        recipeDepth: depth,
        location: b.location,
      };
    });

  results.sort((a, b) => b.recipeDepth - a.recipeDepth);
  const maxDepth = results.length > 0 ? results[0].recipeDepth : 0;

  if (opts.min !== undefined) results = results.filter((r) => r.recipeDepth >= opts.min!);
  if (opts.top) results = results.slice(0, opts.top);

  return { maxDepth, buildings: results };
}
