import { createRequire } from 'module';
import type { Config } from '../env.js';
import { buildRecipeDb, reachableRecipes, type NormalizedRecipe, type RecipeDb } from './recipeDb.js';
import { withBench } from '../bench/instrument.js';

const require = createRequire(import.meta.url);

// Node-extractable raw resources with scarcity weights.
// These are items that come ONLY from resource nodes/extractors — never from any recipe,
// even after Converter recipes are included. Used as the LP objective.
// Water is 0 (unlimited from water extractors). Higher = solver avoids using this resource.
const NODE_RESOURCES: Record<string, number> = {
  'Desc_OreIron_C': 1,
  'Desc_OreCopper_C': 1,
  'Desc_Stone_C': 1,
  'Desc_Coal_C': 1,
  'Desc_Water_C': 0,
  'Desc_LiquidOil_C': 3,
  'Desc_OreGold_C': 4,       // Caterium Ore
  'Desc_RawQuartz_C': 4,
  'Desc_Sulfur_C': 4,
  'Desc_OreBauxite_C': 6,
  'Desc_SAM_C': 8,
  'Desc_OreUranium_C': 8,
  'Desc_NitrogenGas_C': 2,
  // Non-automatable: requires player to chainsaw trees/plants
  'Desc_Leaves_C': 1000,
  'Desc_Wood_C': 1000,
  'Desc_Mycelia_C': 1000,
  'Desc_FlowerPetals_C': 1000,
  // Non-automatable: requires player to kill and collect creature remains
  'Desc_HogParts_C': 1000,
  'Desc_HatcherParts_C': 1000,
  'Desc_StingerParts_C': 1000,
  'Desc_SpitterParts_C': 1000,
  // Non-automatable: finite world pickups, no extractor
  'Desc_Crystal_C': 1000,
  'Desc_Crystal_mk2_C': 1000,
  'Desc_Crystal_mk3_C': 1000,
};

export interface PlanOptions {
  targetClassName: string;
  targetRate: number;
  unlockedOnly?: boolean;
  resourceWeights?: Record<string, number>;
}

export interface PlanResult {
  feasible: boolean;
  infeasibleReason?: string;
  target: { item: string; className: string; ratePerMin: number };
  objective: { type: string; totalCost: number };
  production: Array<{
    recipe: string;
    className: string;
    machineType: string;
    rate: number;
    machinesNeeded: number;
    ingredients: Array<{ item: string; ratePerMin: number }>;
    products: Array<{ item: string; ratePerMin: number }>;
  }>;
  rawResources: Array<{ item: string; className: string; ratePerMin: number; weight: number }>;
  sinkItems: Array<{ item: string; ratePerMin: number }>;
}

export async function solvePlan(cfg: Config, opts: PlanOptions): Promise<PlanResult> {
  const db = await buildRecipeDb(cfg);
  return solvePlanFromDb(db, opts);
}

export function solvePlanFromDb(db: RecipeDb, opts: PlanOptions): PlanResult {
  const { targetClassName, targetRate, unlockedOnly = true } = opts;
  const weights = { ...NODE_RESOURCES, ...opts.resourceWeights };

  const targetName = db.itemNames.get(targetClassName) ?? targetClassName;

  // Resolve recipe pool: reachable from target, filtered by unlock state
  let pool = reachableRecipes(db.recipes, targetClassName);
  if (unlockedOnly) pool = pool.filter((r) => r.unlocked);

  if (pool.length === 0) {
    return infeasible(targetClassName, targetName, targetRate,
      `no ${unlockedOnly ? 'unlocked ' : ''}recipes can produce ${targetName}`);
  }

  // Compute which items are produced within this pool (may differ from global raw resources
  // because the pool is a reachability-filtered subset of all recipes)
  const poolProduced = new Set<string>();
  for (const r of pool) for (const p of r.products) poolProduced.add(p.className);

  // Collect all items touched by this recipe pool
  const items = new Map<string, { name: string; isFluid: boolean; isRaw: boolean }>();
  for (const r of pool) {
    for (const x of [...r.ingredients, ...r.products]) {
      if (!items.has(x.className)) {
        items.set(x.className, {
          name: x.name,
          isFluid: db.fluidClassNames.has(x.className),
          // An item is "raw" for this pool if it's never produced by any pool recipe.
          // This covers both global raw resources AND items only producible outside the pool.
          isRaw: !poolProduced.has(x.className),
        });
      }
    }
  }

  // Identify which fluids have consumers within this pool.
  // Fluids with consumers will be equality-constrained (must balance).
  // Fluids with no consumer (stranded, e.g. Rocket Fuel from a co-product recipe)
  // use >= 0 so the LP can drive those recipe rates to 0 without becoming infeasible.
  const fluidConsumersInPool = new Set<string>();
  for (const r of pool) {
    for (const ing of r.ingredients) {
      if (db.fluidClassNames.has(ing.className)) fluidConsumersInPool.add(ing.className);
    }
  }

  // Build LP using glpk.js (loaded lazily to keep startup fast)
  return buildAndSolve(pool, items, targetClassName, targetRate, targetName, weights, db, fluidConsumersInPool, unlockedOnly);
}

function buildAndSolve(
  pool: NormalizedRecipe[],
  items: Map<string, { name: string; isFluid: boolean; isRaw: boolean }>,
  targetClassName: string,
  targetRate: number,
  targetName: string,
  weights: Record<string, number>,
  db: RecipeDb,
  fluidConsumersInPool: Set<string>,
  unlockedOnly: boolean,
): PlanResult {
  return withBench(
    'fn:plan.buildAndSolve',
    { recipes: pool.length, items: items.size, targetClassName, targetRate, unlockedOnly },
    () => _buildAndSolveImpl(pool, items, targetClassName, targetRate, targetName, weights, db, fluidConsumersInPool, unlockedOnly),
  );
}

function _buildAndSolveImpl(
  pool: NormalizedRecipe[],
  items: Map<string, { name: string; isFluid: boolean; isRaw: boolean }>,
  targetClassName: string,
  targetRate: number,
  targetName: string,
  weights: Record<string, number>,
  db: RecipeDb,
  fluidConsumersInPool: Set<string>,
  unlockedOnly: boolean,
): PlanResult {
  const GLPK = require('glpk.js');
  const glpk = GLPK();  // v4 is synchronous

  // Variable names: r_{recipeClassName} — execution rate (machines at 100% clock)
  const recipeVarName = (r: NormalizedRecipe) => `r_${r.className}`;

  // Objective: minimize weighted consumption of node-extractable resources.
  // Use NODE_RESOURCES (hardcoded) rather than derived rawResourceClassNames so that
  // Converter recipes (which can produce ores) don't accidentally zero-out the objective.
  const objectiveVars = pool.map((r) => {
    let coef = 0;
    for (const ing of r.ingredients) {
      const w = weights[ing.className];
      if (w !== undefined && w > 0) coef += w * ing.ratePerMin;
    }
    return { name: recipeVarName(r), coef };
  }).filter((v) => v.coef > 0);

  // Constraints: item balance
  // For each non-raw item, compute the net rate coefficient from each recipe
  const constraints: Array<{ name: string; vars: Array<{ name: string; coef: number }>; bnds: { type: number; lb: number; ub: number } }> = [];

  for (const [cn, info] of items) {
    if (info.isRaw) continue;  // raw resources have no balance constraint

    const vars: Array<{ name: string; coef: number }> = [];
    for (const r of pool) {
      let net = 0;
      for (const p of r.products) if (p.className === cn) net += p.ratePerMin;
      for (const ing of r.ingredients) if (ing.className === cn) net -= ing.ratePerMin;
      if (net !== 0) vars.push({ name: recipeVarName(r), coef: net });
    }
    if (vars.length === 0) continue;

    let bnds: { type: number; lb: number; ub: number };
    if (cn === targetClassName) {
      bnds = { type: glpk.GLP_LO, lb: targetRate, ub: 0 };  // must produce >= target
    } else if (info.isFluid) {
      if (fluidConsumersInPool.has(cn)) {
        // Consumed fluid: net must equal zero (can't overproduce or run short).
        bnds = { type: glpk.GLP_FX, lb: 0, ub: 0 };
      } else {
        // Stranded fluid (produced but no consumer in pool, e.g. Rocket Fuel
        // as Compacted Coal co-product): allow >= 0 so solver drives rate to 0.
        bnds = { type: glpk.GLP_LO, lb: 0, ub: 0 };
      }
    } else {
      bnds = { type: glpk.GLP_LO, lb: 0, ub: 0 };  // solids: excess goes to sink
    }

    constraints.push({ name: `c_${cn}`, vars, bnds });
  }

  // Variable bounds: all recipe rates >= 0
  const bounds = pool.map((r) => ({
    name: recipeVarName(r),
    type: glpk.GLP_LO,
    lb: 0,
    ub: 0,
  }));

  const lp = {
    name: 'satisfactory-plan',
    objective: {
      direction: glpk.GLP_MIN,
      name: 'resource_cost',
      vars: objectiveVars.length > 0 ? objectiveVars : [{ name: recipeVarName(pool[0]), coef: 0 }],
    },
    subjectTo: constraints,
    bounds,
  };

  const result = glpk.solve(lp, glpk.GLP_MSG_OFF);
  const { status, vars: solvedVars, z } = result.result;

  if (status !== glpk.GLP_OPT && status !== glpk.GLP_FEAS) {
    const reason = status === glpk.GLP_INFEAS || status === glpk.GLP_NOFEAS || status === 1
      ? `LP infeasible — fluid byproducts may require recipes not in the ${unlockedOnly ? 'unlocked ' : ''}pool`
      : `solver status ${status}`;
    return infeasible(targetClassName, targetName, targetRate, reason);
  }

  // Extract active recipes (rate > threshold)
  const EPS = 1e-6;
  const activeRecipes = pool
    .map((r) => ({ r, rate: solvedVars[recipeVarName(r)] ?? 0 }))
    .filter(({ rate }) => rate > EPS)
    .sort((a, b) => b.rate - a.rate);

  // Compute net item flows across active recipes
  const itemNet = new Map<string, number>();
  for (const { r, rate } of activeRecipes) {
    for (const p of r.products) {
      itemNet.set(p.className, (itemNet.get(p.className) ?? 0) + p.ratePerMin * rate);
    }
    for (const ing of r.ingredients) {
      itemNet.set(ing.className, (itemNet.get(ing.className) ?? 0) - ing.ratePerMin * rate);
    }
  }

  // Raw resource consumption — items with no pool producer (negative net = consumed)
  const rawResources = [...items.entries()]
    .filter(([, info]) => info.isRaw)
    .map(([cn, info]) => {
      const net = itemNet.get(cn) ?? 0;
      const consumed = -net;
      if (consumed < EPS) return null;
      return {
        item: info.name,
        className: cn,
        ratePerMin: round(consumed, 3),
        weight: weights[cn] ?? 1,
      };
    })
    .filter(Boolean) as PlanResult['rawResources'];
  rawResources.sort((a, b) => b.weight * b.ratePerMin - a.weight * a.ratePerMin);

  // Solid items with net positive flow go to the AWESOME Sink
  const sinkItems = [...itemNet.entries()]
    .filter(([cn, net]) => net > EPS && !db.fluidClassNames.has(cn) && cn !== targetClassName)
    .map(([cn, net]) => ({ item: db.itemNames.get(cn) ?? cn, ratePerMin: round(net, 3) }));

  const production = activeRecipes.map(({ r, rate }) => ({
    recipe: r.name,
    className: r.className,
    machineType: r.machineLabel,
    rate: round(rate, 4),
    machinesNeeded: Math.ceil(rate - EPS),
    ingredients: r.ingredients.map((ing) => ({
      item: ing.name,
      ratePerMin: round(ing.ratePerMin * rate, 3),
    })),
    products: r.products.map((p) => ({
      item: p.name,
      ratePerMin: round(p.ratePerMin * rate, 3),
    })),
  }));

  return {
    feasible: true,
    target: { item: targetName, className: targetClassName, ratePerMin: targetRate },
    objective: { type: 'weighted-resources', totalCost: round(z, 4) },
    production,
    rawResources,
    sinkItems,
  };
}

function infeasible(cn: string, name: string, rate: number, reason: string): PlanResult {
  return {
    feasible: false,
    infeasibleReason: reason,
    target: { item: name, className: cn, ratePerMin: rate },
    objective: { type: 'weighted-resources', totalCost: 0 },
    production: [],
    rawResources: [],
    sinkItems: [],
  };
}

function round(n: number, d = 2) {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}
