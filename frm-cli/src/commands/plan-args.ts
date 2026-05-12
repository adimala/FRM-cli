// CLI-side orchestration for `frm plan`: parses the option strings, resolves
// recipe pins / multiplier / match-capacity, then delegates to solvePlan.
// Extracted from cli.ts to keep that file's command registrations thin —
// behaviour is identical to the prior inline .action() body.

import { renderTo } from '../render/index.js';
import { renderPlanTree } from '../render/planTree.js';
import { buildRecipeDb } from './recipeDb.js';
import { solvePlan, type PlanResult } from './plan.js';
import { fetchFactory } from './reads.js';
import type { Config } from '../env.js';

export interface PlanCliOpts {
  target: string[];
  rate?: string;
  unlockedOnly: boolean;
  weights?: string;
  input?: string;
  forceInput?: string;
  recipe: string[];
  multiplier?: string;
  matchCapacity?: boolean;
  format: string;
  flat?: boolean;
}

export async function runPlanCommand(
  opts: PlanCliOpts,
  cfg: Config,
  die: (msg: string) => never,
  out: (data: unknown) => void,
): Promise<void> {
  const targetStrings = opts.target;
  if (targetStrings.length === 0) die('--target is required');

  const db = await buildRecipeDb(cfg);

  // Parse --target strings: each may be "item" or "item:rate"
  const parsedTargets: Array<{ className: string; rate: number }> = [];
  for (const tStr of targetStrings) {
    const colonIdx = tStr.lastIndexOf(':');
    let itemStr: string;
    let rateStr: string | undefined;
    if (colonIdx !== -1) {
      const candidate = parseFloat(tStr.slice(colonIdx + 1));
      if (Number.isFinite(candidate) && candidate > 0) {
        itemStr = tStr.slice(0, colonIdx).trim();
        rateStr = tStr.slice(colonIdx + 1);
      } else {
        itemStr = tStr;
      }
    } else {
      itemStr = tStr;
    }

    // Rate resolution
    let resolvedRate: number;
    if (rateStr !== undefined) {
      resolvedRate = parseFloat(rateStr);
      if (!Number.isFinite(resolvedRate) || resolvedRate <= 0) die(`--target "${tStr}": invalid rate`);
      if (targetStrings.length === 1 && opts.rate !== undefined) die('specify rate either in --target item:rate or via --rate, not both');
      if (opts.multiplier !== undefined) die('specify rate either in --target item:rate or via --multiplier, not both');
    } else {
      if (targetStrings.length > 1) die(`--target "${tStr}": multi-target requires embedded rate, e.g. --target "${itemStr}:300"`);
      const hasRate = opts.rate !== undefined;
      const hasMultiplier = opts.multiplier !== undefined;
      if (hasRate && hasMultiplier) die('--rate and --multiplier are mutually exclusive');
      if (!hasRate && !hasMultiplier) die('--target without embedded rate requires --rate or --multiplier');
      if (hasRate) {
        resolvedRate = parseFloat(opts.rate as string);
        if (!Number.isFinite(resolvedRate) || resolvedRate <= 0) die('--rate must be a positive number');
      } else {
        resolvedRate = 0; // sentinel — replaced after recipe pin resolution below
      }
    }

    // Resolve item name → className
    let className = itemStr;
    if (!className.startsWith('Desc_')) {
      const q = className.toLowerCase();
      for (const [cn, name] of db.itemNames) {
        if (name.toLowerCase().includes(q)) { className = cn; break; }
      }
    }
    parsedTargets.push({ className, rate: resolvedRate });
  }

  const weightsRaw = opts.weights;
  const resourceWeights: Record<string, number> = {};
  if (weightsRaw) {
    for (const pair of weightsRaw.split(',')) {
      const [k, v] = pair.split(':');
      const w = parseFloat(v ?? '');
      if (k && Number.isFinite(w)) resourceWeights[k.trim()] = w;
    }
  }

  function parseInputPairs(raw: string): Record<string, number> {
    const result: Record<string, number> = {};
    for (const pair of raw.split(',')) {
      const colonIdx = pair.lastIndexOf(':');
      if (colonIdx === -1) continue;
      const itemStr = pair.slice(0, colonIdx).trim();
      const rate = parseFloat(pair.slice(colonIdx + 1));
      if (!itemStr || !Number.isFinite(rate) || rate <= 0) continue;
      let cn = itemStr;
      if (!cn.startsWith('Desc_')) {
        const q = cn.toLowerCase();
        for (const [itemCn, name] of db.itemNames) {
          if (name.toLowerCase().includes(q)) { cn = itemCn; break; }
        }
      }
      result[cn] = rate;
    }
    return result;
  }

  const inputBudgets = opts.input ? parseInputPairs(opts.input) : {};
  const forcedInputs = opts.forceInput ? parseInputPairs(opts.forceInput) : {};

  // Resolve --recipe pins: exact match first, then substring; error on ambiguity
  const pinnedRecipeClassNames: string[] = [];
  for (const pinRaw of opts.recipe) {
    if (pinRaw.startsWith('Recipe_')) {
      pinnedRecipeClassNames.push(pinRaw);
      continue;
    }
    const q = pinRaw.toLowerCase();
    const exact = db.recipes.filter((r) => r.name.toLowerCase() === q);
    const matches = exact.length > 0 ? exact : db.recipes.filter((r) => r.name.toLowerCase().includes(q));
    if (matches.length === 0) die(`--recipe "${pinRaw}": no matching recipe found`);
    if (matches.length > 1 && exact.length === 0) {
      die(`--recipe "${pinRaw}": ambiguous — matches: ${matches.map((r) => r.name).join(', ')}. Use a more specific name or Recipe_ className.`);
    }
    pinnedRecipeClassNames.push(matches[0].className);
  }

  // --multiplier: compute rate = N × pinned recipe's output rate for the target item
  if (opts.multiplier !== undefined) {
    const mult = parseFloat(opts.multiplier);
    if (!Number.isFinite(mult) || mult <= 0) die('--multiplier must be a positive number');
    if (parsedTargets.length > 1) die('--multiplier only supports single-target plans');
    if (pinnedRecipeClassNames.length !== 1) die('--multiplier requires exactly one --recipe pin');
    const pinnedRecipe = db.recipes.find((r) => r.className === pinnedRecipeClassNames[0]);
    if (!pinnedRecipe) die('--multiplier: pinned recipe not found in DB');
    const { className: targetCn } = parsedTargets[0];
    const targetProduct = pinnedRecipe.products.find((p) => p.className === targetCn);
    if (!targetProduct) {
      die(`--multiplier: "${pinnedRecipe.name}" does not produce ${db.itemNames.get(targetCn) ?? targetCn}`);
    }
    parsedTargets[0] = { className: targetCn, rate: Math.round(mult * targetProduct.ratePerMin * 1000) / 1000 };
  }

  // --match-capacity: only valid for single-target
  let currentCapacity: number | undefined;
  let planTargets = parsedTargets;
  if (opts.matchCapacity) {
    if (parsedTargets.length > 1) die('--match-capacity only supports single-target plans');
    const { className: targetCn, rate: targetRate } = parsedTargets[0];
    const machines = await fetchFactory(cfg);
    currentCapacity = 0;
    const recipeFilterActive = pinnedRecipeClassNames.length > 0;
    let recipeMatchCount = 0;
    for (const m of machines) {
      if (!m.isConfigured || m.isPaused) continue;
      if (recipeFilterActive && !pinnedRecipeClassNames.includes(m.recipeClassName)) continue;
      for (const prod of m.production ?? []) {
        if (prod.ClassName === targetCn) {
          currentCapacity += prod.MaxProd ?? 0;
          recipeMatchCount++;
        }
      }
    }
    if (recipeFilterActive && recipeMatchCount === 0) {
      process.stderr.write(`Warning: no installed machines running pinned recipes produce ${db.itemNames.get(targetCn) ?? targetCn} — currentCapacity will be 0\n`);
    }
    const deltaRate = Math.max(0, targetRate - currentCapacity);
    if (deltaRate === 0) {
      const result: PlanResult = {
        feasible: true,
        targets: [{ item: db.itemNames.get(targetCn) ?? targetCn, className: targetCn, ratePerMin: targetRate }],
        objective: { type: 'weighted-resources', totalCost: 0 },
        production: [],
        totalPowerMW: 0,
        variablePowerMachineTypes: [],
        rawResources: [],
        sinkItems: [],
        currentCapacity: Math.round(currentCapacity * 1000) / 1000,
        deltaRate: 0,
        overshoot: Math.round((currentCapacity - targetRate) * 1000) / 1000,
      };
      renderTo(opts.format, result, {
        json: (r) => out(r),
        tree: (r) => renderPlanTree(r, { flat: opts.flat === true }),
      });
      return;
    }
    planTargets = [{ className: targetCn, rate: deltaRate }];
  }

  const result = await solvePlan(cfg, {
    targets: planTargets,
    unlockedOnly: opts.unlockedOnly,
    resourceWeights,
    inputBudgets,
    forcedInputs,
    pinnedRecipeClassNames,
  });
  if (currentCapacity !== undefined) {
    const deltaRate = planTargets[0].rate;
    result.currentCapacity = Math.round(currentCapacity * 1000) / 1000;
    result.deltaRate = Math.round(deltaRate * 1000) / 1000;
  }
  renderTo(opts.format, result, {
    json: (r) => out(r),
    tree: (r) => renderPlanTree(r, { flat: opts.flat === true }),
  });
}
