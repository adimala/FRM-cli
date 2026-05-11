import { createRequire } from 'module';
import type { Config } from '../env.js';
import { buildRecipeDb, reachableRecipes, BASE_POWER_MW, type NormalizedRecipe, type RecipeDb } from './recipeDb.js';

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
  /** One or more target items to produce simultaneously from a shared resource pool. */
  targets: Array<{ className: string; rate: number }>;
  unlockedOnly?: boolean;
  resourceWeights?: Record<string, number>;
  /** Pre-available inputs: className → rate/min. Solver draws from these before mining raw resources. */
  inputBudgets?: Record<string, number>;
  /** Forced inputs: className → rate/min. LP must consume exactly this rate (equality constraint). */
  forcedInputs?: Record<string, number>;
  /** Recipe classNames to force. For each pinned recipe's products, all competing recipes are removed from the pool. */
  pinnedRecipeClassNames?: string[];
}

export interface PlanResult {
  feasible: boolean;
  infeasibleReason?: string;
  targets: Array<{ item: string; className: string; ratePerMin: number }>;
  objective: { type: string; totalCost: number };
  production: Array<{
    recipe: string;
    className: string;
    machineType: string;
    rate: number;
    machinesNeeded: number;
    powerMW: number | null;
    ingredients: Array<{ item: string; ratePerMin: number }>;
    products: Array<{ item: string; ratePerMin: number }>;
  }>;
  /** Total power for machines with fixed draw. Excludes variable-power machines (see variablePowerMachineTypes). */
  totalPowerMW: number;
  /** Machine types excluded from totalPowerMW because their draw is recipe-dependent. */
  variablePowerMachineTypes: string[];
  rawResources: Array<{ item: string; className: string; ratePerMin: number; weight: number }>;
  sinkItems: Array<{ item: string; ratePerMin: number }>;
  /** Budget/forced inputs and how much was consumed by the plan. Only present when --input or --force-input were provided. */
  budgetInputs?: Array<{ item: string; className: string; budgetRate: number; usedRate: number; forced?: boolean }>;
  /** Installed capacity already in the factory (--match-capacity only). */
  currentCapacity?: number;
  /** Rate this plan covers = target - currentCapacity (--match-capacity only). */
  deltaRate?: number;
  /** How much currentCapacity exceeds target (--match-capacity only, when delta ≤ 0). */
  overshoot?: number;
  /** Recipes bypassed unlock filter because they were explicitly pinned. */
  pinnedUnlockedWarnings?: string[];
}

export async function solvePlan(cfg: Config, opts: PlanOptions): Promise<PlanResult> {
  const db = await buildRecipeDb(cfg);
  return solvePlanFromDb(db, opts);
}

export function solvePlanFromDb(db: RecipeDb, opts: PlanOptions): PlanResult {
  const { targets, unlockedOnly = true, inputBudgets = {}, forcedInputs = {}, pinnedRecipeClassNames = [] } = opts;

  const targetClassNames = new Set(targets.map((t) => t.className));
  const targetRates = new Map(targets.map((t) => [t.className, t.rate]));

  // Validate: no item can be both a target and an input/forced-input
  for (const cn of Object.keys(inputBudgets)) {
    if (targetClassNames.has(cn)) {
      const name = db.itemNames.get(cn) ?? cn;
      return infeasible(targets, db, `"${name}" is both a target and a budget input — use one or the other`);
    }
  }
  for (const cn of Object.keys(forcedInputs)) {
    if (targetClassNames.has(cn)) {
      const name = db.itemNames.get(cn) ?? cn;
      return infeasible(targets, db, `"${name}" is both a target and a forced input`);
    }
    if (inputBudgets[cn] !== undefined) {
      const name = db.itemNames.get(cn) ?? cn;
      return infeasible(targets, db, `"${name}" appears in both --input and --force-input — use one or the other`);
    }
  }

  const weights = { ...NODE_RESOURCES, ...opts.resourceWeights };
  // Budget/forced items are free — zero out their objective weight so solver prefers consuming them
  for (const cn of Object.keys(inputBudgets)) weights[cn] = 0;
  for (const cn of Object.keys(forcedInputs)) weights[cn] = 0;

  // Build recipe pool: BFS union from all targets
  const pinnedSet = new Set(pinnedRecipeClassNames);
  const poolMap = new Map<string, NormalizedRecipe>();
  for (const { className } of targets) {
    for (const r of reachableRecipes(db.recipes, className)) poolMap.set(r.className, r);
  }
  let pool = [...poolMap.values()];

  const pinnedUnlockedWarnings: string[] = [];
  if (unlockedOnly) {
    pool = pool.filter((r) => {
      if (r.unlocked) return true;
      if (pinnedSet.has(r.className)) {
        pinnedUnlockedWarnings.push(`${r.name} is locked but was included because it was explicitly pinned`);
        return true;
      }
      return false;
    });
  }

  // Pin enforcement: for each pinned recipe, remove competing recipes that produce the same items.
  if (pinnedSet.size > 0) {
    const pinnedInPool = pool.filter((r) => pinnedSet.has(r.className));
    const notInPool = pinnedRecipeClassNames.filter((rcn) => !pool.some((r) => r.className === rcn));
    const targetNamesStr = targets.map((t) => db.itemNames.get(t.className) ?? t.className).join(', ');
    for (const rcn of notInPool) {
      const name = db.recipes.find((r) => r.className === rcn)?.name ?? rcn;
      pinnedUnlockedWarnings.push(`pinned recipe "${name}" is not reachable from [${targetNamesStr}] and will have no effect`);
    }
    const pinnedProducts = new Set<string>();
    for (const r of pinnedInPool) {
      for (const p of r.products) pinnedProducts.add(p.className);
    }
    pool = pool.filter((r) => pinnedSet.has(r.className) || !r.products.some((p) => pinnedProducts.has(p.className)));
  }

  if (pool.length === 0) {
    const targetNamesStr = targets.map((t) => db.itemNames.get(t.className) ?? t.className).join(', ');
    return infeasible(targets, db,
      `no ${unlockedOnly ? 'unlocked ' : ''}recipes can produce [${targetNamesStr}]`, pinnedUnlockedWarnings);
  }

  // Pre-check: forced inputs must have at least one pool consumer or the LP will be infeasible
  for (const cn of Object.keys(forcedInputs)) {
    const hasConsumer = pool.some((r) => r.ingredients.some((ing) => ing.className === cn));
    if (!hasConsumer) {
      const name = db.itemNames.get(cn) ?? cn;
      return infeasible(targets, db,
        `forced input "${name}" is not consumed by any recipe in the pool — remove --force-input or add a recipe that uses it`,
        pinnedUnlockedWarnings);
    }
  }

  // Compute which items are produced within this pool
  const poolProduced = new Set<string>();
  for (const r of pool) for (const p of r.products) poolProduced.add(p.className);

  // Items in NODE_RESOURCES are extractable from resource nodes and must remain raw (free supply)
  // even when some recipe also produces them as a byproduct (e.g. Water from Aluminum Scrap).
  // Treating node resources as non-raw creates water-loop infeasibility in aluminum chains.
  const nodeResourceClassNames = new Set(Object.keys(NODE_RESOURCES));

  // Collect all items touched by this recipe pool
  const items = new Map<string, { name: string; isFluid: boolean; isRaw: boolean }>();
  for (const r of pool) {
    for (const x of [...r.ingredients, ...r.products]) {
      if (!items.has(x.className)) {
        items.set(x.className, {
          name: x.name,
          isFluid: db.fluidClassNames.has(x.className),
          isRaw: !poolProduced.has(x.className) || nodeResourceClassNames.has(x.className),
        });
      }
    }
  }

  // Identify which fluids have consumers within this pool.
  const fluidConsumersInPool = new Set<string>();
  for (const r of pool) {
    for (const ing of r.ingredients) {
      if (db.fluidClassNames.has(ing.className)) fluidConsumersInPool.add(ing.className);
    }
  }

  // Fluids that are co-products of solid-producing recipes — these can clog pipes if forced to net=0.
  const fluidByproducts = new Set<string>();
  for (const r of pool) {
    const hasFluidProduct = r.products.some((p) => db.fluidClassNames.has(p.className));
    const hasSolidProduct = r.products.some((p) => !db.fluidClassNames.has(p.className));
    if (hasFluidProduct && hasSolidProduct) {
      for (const p of r.products) {
        if (db.fluidClassNames.has(p.className)) fluidByproducts.add(p.className);
      }
    }
  }

  return buildAndSolve(pool, items, targets, targetRates, weights, db, fluidConsumersInPool, fluidByproducts, unlockedOnly, inputBudgets, forcedInputs, pinnedUnlockedWarnings);
}

function buildAndSolve(
  pool: NormalizedRecipe[],
  items: Map<string, { name: string; isFluid: boolean; isRaw: boolean }>,
  targets: Array<{ className: string; rate: number }>,
  targetRates: Map<string, number>,
  weights: Record<string, number>,
  db: RecipeDb,
  fluidConsumersInPool: Set<string>,
  fluidByproducts: Set<string>,
  unlockedOnly: boolean,
  inputBudgets: Record<string, number>,
  forcedInputs: Record<string, number>,
  pinnedUnlockedWarnings: string[],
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
    const budget = inputBudgets[cn] ?? 0;
    const forced = forcedInputs[cn] ?? 0;
    const isForced = forced > 0;

    // Raw resources normally have no balance constraint (unlimited free supply).
    // Exception: if a budget cap or forced rate is provided, add a constraint.
    if (info.isRaw && budget <= 0 && !isForced) continue;

    const vars: Array<{ name: string; coef: number }> = [];
    for (const r of pool) {
      let net = 0;
      for (const p of r.products) if (p.className === cn) net += p.ratePerMin;
      for (const ing of r.ingredients) if (ing.className === cn) net -= ing.ratePerMin;
      if (net !== 0) vars.push({ name: recipeVarName(r), coef: net });
    }
    if (vars.length === 0) continue;

    let bnds: { type: number; lb: number; ub: number };
    if (targetRates.has(cn)) {
      bnds = { type: glpk.GLP_LO, lb: targetRates.get(cn)!, ub: 0 };  // must produce >= target rate
    } else if (info.isFluid) {
      if (isForced) {
        // --force-input always uses equality regardless of fluid type
        bnds = { type: glpk.GLP_FX, lb: -forced, ub: -forced };
      } else if (fluidByproducts.has(cn) && budget <= 0) {
        // Byproduct fluid (co-product of a solid-producing recipe) with no explicit budget.
        // Allow venting (net >= 0) instead of forcing net = 0, which over-constrains complex chains.
        bnds = { type: glpk.GLP_LO, lb: 0, ub: 0 };
      } else if (fluidConsumersInPool.has(cn)) {
        // Intentionally consumed fluid: balance or draw from external supply
        bnds = budget > 0
          ? { type: glpk.GLP_DB, lb: -budget, ub: 0 }
          : { type: glpk.GLP_FX, lb: 0, ub: 0 };
      } else {
        // Stranded fluid (produced but no consumer in pool): allow venting
        bnds = { type: glpk.GLP_LO, lb: 0, ub: 0 };
      }
    } else if (isForced) {
      // Force exact consumption of this solid item (equality constraint)
      bnds = { type: glpk.GLP_FX, lb: -forced, ub: -forced };
    } else {
      // Solid intermediates and raw-resource budget items:
      // net >= -budget means solver can draw up to `budget` from external supply.
      bnds = { type: glpk.GLP_LO, lb: -budget, ub: 0 };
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

  // Enable presolver: reduces the LP before simplex, avoiding GLP_UNDEF on large/degenerate problems.
  const result = glpk.solve(lp, { msglev: glpk.GLP_MSG_OFF, presolve: glpk.GLP_ON });
  const { status, vars: solvedVars, z } = result.result;

  if (status !== glpk.GLP_OPT && status !== glpk.GLP_FEAS) {
    let reason: string;
    if (status === glpk.GLP_INFEAS || status === glpk.GLP_NOFEAS) {
      reason = `LP infeasible — the recipe pool cannot satisfy these targets. Check that required intermediate recipes are ${unlockedOnly ? 'unlocked' : 'present'}`;
    } else if (status === 1) {
      // GLP_UNDEF: Phase I could not find a feasible solution — LP is structurally infeasible
      reason = `LP has no feasible solution (GLP_UNDEF) — the recipe pool (${pool.length} recipes) has conflicting constraints. Try pinning a recipe with --recipe to reduce the pool size`;
    } else {
      reason = `solver status ${status}`;
    }
    if (Object.keys(forcedInputs).length > 0) {
      reason += '; --force-input equality constraints may also contribute — check that forced rates are compatible with the recipe ratios';
    }
    return infeasible(targets, db, reason, pinnedUnlockedWarnings);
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

  // Solid items with net positive flow (excluding targets) go to the AWESOME Sink.
  // Also include byproduct fluids with positive net flow — these will clog pipes if not routed.
  const sinkItems = [...itemNet.entries()]
    .filter(([cn, net]) => net > EPS && !targetRates.has(cn) && (!db.fluidClassNames.has(cn) || fluidByproducts.has(cn)))
    .map(([cn, net]) => ({ item: db.itemNames.get(cn) ?? cn, ratePerMin: round(net, 3) }));

  // Budget/forced input consumption: how much of each input was actually drawn down
  const allInputs: Record<string, number> = { ...inputBudgets, ...forcedInputs };
  const budgetInputs = Object.keys(allInputs).length > 0
    ? Object.entries(allInputs).map(([cn, budgetRate]) => {
        const net = itemNet.get(cn) ?? 0;
        // net < 0 means recipes consumed more than they produced → drawn from external supply
        const usedRate = round(Math.min(Math.max(-net, 0), budgetRate), 3);
        const entry: { item: string; className: string; budgetRate: number; usedRate: number; forced?: boolean } =
          { item: db.itemNames.get(cn) ?? cn, className: cn, budgetRate, usedRate };
        if (forcedInputs[cn] !== undefined) entry.forced = true;
        return entry;
      })
    : undefined;

  let totalPowerMW = 0;
  const variablePowerMachineTypes: string[] = [];
  const production = activeRecipes.map(({ r, rate }) => {
    const machines = Math.ceil(rate - EPS);
    const basePower = BASE_POWER_MW[r.machineType];
    let powerMW: number | null = null;
    if (basePower === null) {
      // Variable-power machine type
      if (!variablePowerMachineTypes.includes(r.machineLabel)) variablePowerMachineTypes.push(r.machineLabel);
    } else if (basePower !== undefined) {
      powerMW = round(machines * basePower, 2);
      totalPowerMW += powerMW;
    }
    return {
      recipe: r.name,
      className: r.className,
      machineType: r.machineLabel,
      rate: round(rate, 4),
      machinesNeeded: machines,
      powerMW,
      ingredients: r.ingredients.map((ing) => ({
        item: ing.name,
        ratePerMin: round(ing.ratePerMin * rate, 3),
      })),
      products: r.products.map((p) => ({
        item: p.name,
        ratePerMin: round(p.ratePerMin * rate, 3),
      })),
    };
  });

  return {
    feasible: true,
    targets: targets.map((t) => ({ item: db.itemNames.get(t.className) ?? t.className, className: t.className, ratePerMin: t.rate })),
    objective: { type: 'weighted-resources', totalCost: round(z, 4) },
    production,
    totalPowerMW: round(totalPowerMW, 2),
    variablePowerMachineTypes,
    rawResources,
    sinkItems,
    ...(budgetInputs !== undefined && { budgetInputs }),
    ...(pinnedUnlockedWarnings.length > 0 && { pinnedUnlockedWarnings }),
  };
}

function infeasible(
  targets: Array<{ className: string; rate: number }>,
  db: RecipeDb,
  reason: string,
  warnings: string[] = [],
): PlanResult {
  return {
    feasible: false,
    infeasibleReason: reason,
    targets: targets.map((t) => ({ item: db.itemNames.get(t.className) ?? t.className, className: t.className, ratePerMin: t.rate })),
    objective: { type: 'weighted-resources', totalCost: 0 },
    production: [],
    totalPowerMW: 0,
    variablePowerMachineTypes: [],
    rawResources: [],
    sinkItems: [],
    ...(warnings.length > 0 && { pinnedUnlockedWarnings: warnings }),
  };
}

function round(n: number, d = 2) {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}
