// Render PlanResult as an ASCII DAG (default) or flat collapsed table (--flat).
// Default glyphs are ASCII (+--, |) for PowerShell/Git Bash portability.

import type { PlanResult } from '../commands/plan.js';

interface RenderOpts {
  flat?: boolean;
}

type ProductionStep = PlanResult['production'][number];

const TEE = '+-- ';
const ELBOW = '+-- '; // last-child glyph; same as TEE since we don't draw L-corners in ASCII
const SPACE = '    ';
const PIPE_PAD = '|   ';

export function renderPlanTree(result: PlanResult, opts: RenderOpts = {}): string {
  if (opts.flat) return renderPlanFlat(result);
  return renderPlanDAG(result);
}

function fmtRate(n: number): string {
  // 2 decimals max, trim trailing zeros
  return (Math.round(n * 100) / 100).toString();
}

function fmtMachines(n: number): string {
  return (Math.round(n * 100) / 100).toString();
}

function fmtPower(p: number | null): string {
  if (p === null) return '~variable';
  return `${Math.round(p * 10) / 10} MW`;
}

function indexProducersByItem(production: ProductionStep[]): Map<string, ProductionStep[]> {
  const map = new Map<string, ProductionStep[]>();
  for (const step of production) {
    for (const p of step.products) {
      const arr = map.get(p.item) ?? [];
      arr.push(step);
      map.set(p.item, arr);
    }
  }
  return map;
}

function renderPlanDAG(result: PlanResult): string {
  const lines: string[] = [];

  // Header
  const targetStr = result.targets.map((t) => `${t.item} ${fmtRate(t.ratePerMin)}/min`).join(', ');
  lines.push(`Plan: ${targetStr}`);
  lines.push('');

  if (!result.feasible) {
    lines.push('INFEASIBLE');
    if (result.infeasibleReason) lines.push(`  reason: ${result.infeasibleReason}`);
    if (result.pinnedUnlockedWarnings?.length) {
      for (const w of result.pinnedUnlockedWarnings) lines.push(`  warning: ${w}`);
    }
    return lines.join('\n') + '\n';
  }

  // --match-capacity overshoot short-circuit
  if (result.production.length === 0 && result.currentCapacity !== undefined) {
    lines.push(`Already at capacity: ${fmtRate(result.currentCapacity)}/min installed >= ${fmtRate(result.targets[0]?.ratePerMin ?? 0)}/min target`);
    if (result.overshoot !== undefined) lines.push(`  overshoot: +${fmtRate(result.overshoot)}/min`);
    return lines.join('\n') + '\n';
  }

  const producersByItem = indexProducersByItem(result.production);
  const budgetByItem = new Map(
    (result.budgetInputs ?? []).map((b) => [b.item, b]),
  );
  const rawByItem = new Map(result.rawResources.map((r) => [r.item, r]));
  const visitedRecipes = new Set<string>();
  const expandedItems = new Set<string>();

  // Render each target
  for (let i = 0; i < result.targets.length; i++) {
    const target = result.targets[i];
    const producers = producersByItem.get(target.item) ?? [];
    if (producers.length === 0) {
      lines.push(`${target.item}  ${fmtRate(target.ratePerMin)}/min  (no producer found)`);
      continue;
    }
    expandedItems.add(target.item);
    if (producers.length === 1) {
      renderRecipeSubtree(
        lines, producers[0], target.item, '', '', '', null,
        producersByItem, budgetByItem, rawByItem, visitedRecipes, expandedItems,
      );
    } else {
      lines.push(`${target.item}  ${fmtRate(target.ratePerMin)}/min  (from ${producers.length} recipes)`);
      for (let j = 0; j < producers.length; j++) {
        const isLast = j === producers.length - 1;
        const pBranch = isLast ? ELBOW : TEE;
        const pCont = isLast ? SPACE : PIPE_PAD;
        renderRecipeSubtree(
          lines, producers[j], target.item, '', pBranch, pCont,
          `via ${producers[j].recipe}`,
          producersByItem, budgetByItem, rawByItem, visitedRecipes, expandedItems,
        );
      }
    }
    if (i < result.targets.length - 1) lines.push('');
  }

  // Footer summary
  lines.push('');
  lines.push('-- summary --');
  lines.push(`recipes: ${result.production.length}    total power: ${fmtRate(result.totalPowerMW)} MW${result.variablePowerMachineTypes.length ? ` (+ variable: ${result.variablePowerMachineTypes.join(', ')})` : ''}`);
  if (result.rawResources.length > 0) {
    const rawSummary = result.rawResources
      .map((r) => `${r.item} ${fmtRate(r.ratePerMin)}/min`)
      .join('   ');
    lines.push(`raws:    ${rawSummary}`);
  }
  if (result.budgetInputs?.length) {
    const inputs = result.budgetInputs
      .map((b) => `${b.item} ${fmtRate(b.usedRate)}/${fmtRate(b.budgetRate)}/min${b.forced ? ' (forced)' : ''}`)
      .join('   ');
    lines.push(`inputs:  ${inputs}`);
  }
  if (result.currentCapacity !== undefined && result.deltaRate !== undefined) {
    lines.push(`installed capacity: ${fmtRate(result.currentCapacity)}/min   plan covers delta: ${fmtRate(result.deltaRate)}/min`);
  }
  if (result.pinnedUnlockedWarnings?.length) {
    for (const w of result.pinnedUnlockedWarnings) lines.push(`warning: ${w}`);
  }

  return lines.join('\n') + '\n';
}

// Renders one recipe node and recurses into its ingredients.
// `prefix` is the indent string before the branch glyph; `branch` is the
// branch glyph itself (empty for root).
function renderRecipeSubtree(
  lines: string[],
  step: ProductionStep,
  producedItem: string,
  prefix: string,
  branch: string,
  childContinuation: string,
  recipeLabelOverride: string | null,
  producersByItem: Map<string, ProductionStep[]>,
  budgetByItem: Map<string, NonNullable<PlanResult['budgetInputs']>[number]>,
  rawByItem: Map<string, PlanResult['rawResources'][number]>,
  visitedRecipes: Set<string>,
  expandedItems: Set<string>,
): void {
  const productEntry = step.products.find((p) => p.item === producedItem);
  const outputRate = productEntry?.ratePerMin ?? 0;
  const label = recipeLabelOverride ?? producedItem;

  const header = `${label}  ${fmtRate(outputRate)}/min  [${step.recipe} | ${step.machineType} x${fmtMachines(step.machinesNeeded)}, ${fmtPower(step.powerMW)}]`;
  lines.push(prefix + branch + header);

  if (visitedRecipes.has(step.className)) {
    lines.push(prefix + childContinuation + ELBOW + '(already expanded above)');
    return;
  }
  visitedRecipes.add(step.className);
  // Mark all products of this recipe as expanded so byproducts also short-circuit on re-encounter
  for (const p of step.products) expandedItems.add(p.item);

  // Inline byproducts before ingredients
  const byproducts = step.products.filter((p) => p.item !== producedItem);
  const ingredients = step.ingredients;
  const totalChildren = byproducts.length + ingredients.length;
  let childIdx = 0;

  for (const bp of byproducts) {
    const isLast = ++childIdx === totalChildren;
    const cBranch = isLast ? ELBOW : TEE;
    lines.push(prefix + childContinuation + cBranch + `~ byproduct: ${bp.item} ${fmtRate(bp.ratePerMin)}/min`);
  }

  for (let i = 0; i < ingredients.length; i++) {
    const ing = ingredients[i];
    const isLast = ++childIdx === totalChildren;
    const cBranch = isLast ? ELBOW : TEE;
    const cPrefix = prefix + childContinuation;
    const cContinuation = isLast ? SPACE : PIPE_PAD;

    const producers = producersByItem.get(ing.item);
    if (producers && producers.length > 0) {
      if (expandedItems.has(ing.item)) {
        // Already expanded under another consumer — short reference
        lines.push(cPrefix + cBranch + `${ing.item}  ${fmtRate(ing.ratePerMin)}/min  (see above)`);
        continue;
      }
      expandedItems.add(ing.item);
      if (producers.length === 1) {
        renderRecipeSubtree(
          lines, producers[0], ing.item, cPrefix, cBranch, cContinuation, null,
          producersByItem, budgetByItem, rawByItem, visitedRecipes, expandedItems,
        );
      } else {
        lines.push(cPrefix + cBranch + `${ing.item}  ${fmtRate(ing.ratePerMin)}/min  (from ${producers.length} recipes)`);
        for (let j = 0; j < producers.length; j++) {
          const pLast = j === producers.length - 1;
          const pBranch = pLast ? ELBOW : TEE;
          const pCont = pLast ? SPACE : PIPE_PAD;
          renderRecipeSubtree(
            lines, producers[j], ing.item, cPrefix + cContinuation, pBranch, pCont,
            `via ${producers[j].recipe}`,
            producersByItem, budgetByItem, rawByItem, visitedRecipes, expandedItems,
          );
        }
      }
    } else if (budgetByItem.has(ing.item)) {
      const b = budgetByItem.get(ing.item)!;
      const tag = b.forced ? 'forced input' : 'budget input';
      lines.push(cPrefix + cBranch + `${ing.item}  ${fmtRate(ing.ratePerMin)}/min  (${tag}: ${fmtRate(b.usedRate)}/${fmtRate(b.budgetRate)})`);
    } else if (rawByItem.has(ing.item)) {
      lines.push(cPrefix + cBranch + `${ing.item}  ${fmtRate(ing.ratePerMin)}/min  (raw)`);
    } else {
      lines.push(cPrefix + cBranch + `${ing.item}  ${fmtRate(ing.ratePerMin)}/min  (unsourced)`);
    }
  }
}

// Flat / collapsed view. Stubbed for the next iteration.
function renderPlanFlat(result: PlanResult): string {
  // Aggregate production by produced item
  const byItem = new Map<string, { totalRate: number; recipes: string[]; machineType: string; machines: number; power: number; variable: boolean }>();
  for (const step of result.production) {
    for (const p of step.products) {
      const cur = byItem.get(p.item) ?? { totalRate: 0, recipes: [], machineType: step.machineType, machines: 0, power: 0, variable: false };
      cur.totalRate += p.ratePerMin;
      cur.recipes.push(step.recipe);
      cur.machines += step.machinesNeeded;
      if (step.powerMW === null) cur.variable = true;
      else cur.power += step.powerMW;
      byItem.set(p.item, cur);
    }
  }

  const targetItems = new Set(result.targets.map((t) => t.item));
  // Direct inputs: items consumed by any target-producing recipe
  const directInputs = new Set<string>();
  for (const step of result.production) {
    const producesTarget = step.products.some((p) => targetItems.has(p.item));
    if (producesTarget) {
      for (const ing of step.ingredients) directInputs.add(ing.item);
    }
  }

  const lines: string[] = [];
  const targetStr = result.targets.map((t) => `${t.item} ${fmtRate(t.ratePerMin)}/min`).join(', ');
  lines.push(`Plan (flat): ${targetStr}`);
  lines.push('');

  if (!result.feasible) {
    lines.push('INFEASIBLE');
    if (result.infeasibleReason) lines.push(`  reason: ${result.infeasibleReason}`);
    return lines.join('\n') + '\n';
  }

  // Targets
  lines.push('# targets');
  for (const t of result.targets) {
    const row = byItem.get(t.item);
    if (!row) { lines.push(`  ${t.item}  ${fmtRate(t.ratePerMin)}/min  (not produced by plan)`); continue; }
    lines.push(`  ${padRight(t.item, 32)} ${padLeft(fmtRate(row.totalRate) + '/min', 14)}  [${row.machineType} x${fmtMachines(row.machines)}, ${row.variable ? '~variable' : fmtPower(row.power)}]`);
  }
  lines.push('');

  // Direct inputs (excluding targets themselves)
  const directRows = [...byItem.entries()]
    .filter(([item]) => directInputs.has(item) && !targetItems.has(item))
    .sort((a, b) => b[1].power - a[1].power);
  if (directRows.length > 0) {
    lines.push('# direct inputs to targets');
    for (const [item, row] of directRows) {
      lines.push(`  ${padRight(item, 32)} ${padLeft(fmtRate(row.totalRate) + '/min', 14)}  [${row.machineType} x${fmtMachines(row.machines)}, ${row.variable ? '~variable' : fmtPower(row.power)}]`);
    }
    lines.push('');
  }

  // Intermediates: everything produced that isn't a target and isn't a direct input
  const intermediates = [...byItem.entries()]
    .filter(([item]) => !targetItems.has(item) && !directInputs.has(item))
    .sort((a, b) => b[1].power - a[1].power);
  if (intermediates.length > 0) {
    lines.push('# intermediates');
    for (const [item, row] of intermediates) {
      lines.push(`  ${padRight(item, 32)} ${padLeft(fmtRate(row.totalRate) + '/min', 14)}  [${row.machineType} x${fmtMachines(row.machines)}, ${row.variable ? '~variable' : fmtPower(row.power)}]`);
    }
    lines.push('');
  }

  // Raws + budget/forced inputs
  if (result.rawResources.length > 0 || (result.budgetInputs?.length ?? 0) > 0) {
    lines.push('# raws + inputs');
    for (const r of result.rawResources) {
      lines.push(`  ${padRight(r.item, 32)} ${padLeft(fmtRate(r.ratePerMin) + '/min', 14)}  (raw)`);
    }
    for (const b of (result.budgetInputs ?? [])) {
      lines.push(`  ${padRight(b.item, 32)} ${padLeft(fmtRate(b.usedRate) + '/min', 14)}  (${b.forced ? 'forced input' : 'budget input'}: ${fmtRate(b.usedRate)}/${fmtRate(b.budgetRate)})`);
    }
    lines.push('');
  }

  // Footer
  lines.push(`-- total power: ${fmtRate(result.totalPowerMW)} MW${result.variablePowerMachineTypes.length ? ` (+ variable: ${result.variablePowerMachineTypes.join(', ')})` : ''}`);
  if (result.pinnedUnlockedWarnings?.length) {
    for (const w of result.pinnedUnlockedWarnings) lines.push(`warning: ${w}`);
  }

  return lines.join('\n') + '\n';
}

function padRight(s: string, n: number): string {
  return s.length >= n ? s : s + ' '.repeat(n - s.length);
}
function padLeft(s: string, n: number): string {
  return s.length >= n ? s : ' '.repeat(n - s.length) + s;
}
