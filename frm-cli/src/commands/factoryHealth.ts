import type { Config } from '../env.js';
import { fetchFactory } from './reads.js';

export type HealthState = 'healthy' | 'output-clogged' | 'input-limited' | 'input-limited-and-worse';

export interface BuildingHealth {
  id: string;
  name: string;
  className: string;
  recipe: string;
  productivity: number;
  manuSpeed: number;
  lowestConsPercent: number | null;
  expected: number;
  residual: number;
  state: HealthState;
}

// Margin within which deviations are considered noise, not a fault.
const TOLERANCE = 5;

export async function factoryHealth(
  cfg: Config,
  opts: { state?: HealthState; unhealthyOnly?: boolean } = {}
): Promise<{ summary: Record<HealthState, number>; buildings: BuildingHealth[] }> {
  const buildings = await fetchFactory(cfg);

  const results: BuildingHealth[] = [];

  for (const b of buildings) {
    if (!b.isConfigured || b.isPaused) continue;

    const clockPct = b.manuSpeed ?? 100;
    const productivity = b.productivity ?? 0;

    // Lowest ConsPercent across all ingredients — the binding input constraint.
    let lowestConsPercent: number | null = null;
    for (const ing of b.ingredients ?? []) {
      if (ing.ConsPercent !== undefined && ing.ConsPercent !== null) {
        lowestConsPercent =
          lowestConsPercent === null
            ? ing.ConsPercent
            : Math.min(lowestConsPercent, ing.ConsPercent);
      }
    }

    // expected: what productivity should be given inputs and clock speed.
    const inputStarved =
      lowestConsPercent !== null && lowestConsPercent < clockPct - TOLERANCE;
    const expected = inputStarved ? lowestConsPercent! : clockPct;
    const residual = productivity - expected;

    let state: HealthState;
    if (inputStarved) {
      // Productivity worse than even the starved input rate explains.
      state = residual <= -TOLERANCE ? 'input-limited-and-worse' : 'input-limited';
    } else if (residual <= -TOLERANCE) {
      // Inputs consumed fine but output not going anywhere — output buffer full.
      state = 'output-clogged';
    } else {
      state = 'healthy';
    }

    results.push({
      id: b.id,
      name: b.name,
      className: b.className,
      recipe: b.recipe,
      productivity,
      manuSpeed: clockPct,
      lowestConsPercent,
      expected,
      residual,
      state,
    });
  }

  const summary: Record<HealthState, number> = {
    healthy: 0,
    'output-clogged': 0,
    'input-limited': 0,
    'input-limited-and-worse': 0,
  };
  for (const r of results) summary[r.state]++;

  let filtered = results;
  if (opts.state) {
    filtered = filtered.filter((r) => r.state === opts.state);
  } else if (opts.unhealthyOnly) {
    filtered = filtered.filter((r) => r.state !== 'healthy');
  }

  // Worst residual first.
  filtered.sort((a, b) => a.residual - b.residual);

  return { summary, buildings: filtered };
}
