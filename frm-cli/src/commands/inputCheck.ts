import type { Config } from '../env.js';
import { fetchFactory } from './reads.js';
import type { FrmInputCheckOut } from '../frm-types-out.js';

// `frm input-check` — per-machine input-side diagnostic. Diff each machine's recipe
// ingredients (from getFactory's `ingredients[]`) against its actual inputInventory[]
// slots to surface missing/empty/low/full inputs. Productivity-sorted; the smoking
// gun for splitter or belt misconnections.
//
// Failure-mode mapping (used to compute `diagnosis`):
//   - missing[] non-empty           → splitter/belt not connected for that ingredient
//   - all-empty + productivity 0    → upstream starved or power off
//   - all-full  + productivity 0    → power or output backup (run output-check)
//   - low[] + partial productivity  → walk upstream against the named ingredient

interface IngredientRow {
  Name?: string;
  ClassName?: string;
  Amount?: number;
  MaxAmount?: number;
  ConsPercent?: number;
  CurrentConsumed?: number;
  MaxConsumed?: number;
}

interface InputSlot {
  Name?: string;
  ClassName?: string;
  Amount?: number;
  MaxAmount?: number;
}

// FactoryBuilding shape comes from reads.ts mapFactoryBuilding(). We re-declare
// only the fields we actually read so the local type stays focused.
interface FactoryBuildingLite {
  id: string;
  recipe: string;
  isProducing: boolean;
  isConfigured: boolean;
  productivity: number;
  manuSpeed: number;
  ingredients: IngredientRow[];
  inputInventory: InputSlot[];
  location: { x: number; y: number; z: number };
}

const LOW_FRACTION = 0.1;
const NEAR_FULL_FRACTION = 0.99;

function shortName(r: IngredientRow | InputSlot): string {
  return r.Name ?? r.ClassName ?? 'unknown';
}

function classify(b: FactoryBuildingLite) {
  const ingredients = b.ingredients ?? [];
  const inputs = b.inputInventory ?? [];
  const inputByClass = new Map<string, InputSlot>();
  for (const s of inputs) {
    if (s.ClassName) inputByClass.set(s.ClassName, s);
  }

  const missing: string[] = [];
  const empty: string[] = [];
  const low: string[] = [];
  const full: string[] = [];

  for (const ing of ingredients) {
    if (!ing.ClassName) continue;
    const slot = inputByClass.get(ing.ClassName);
    if (!slot) {
      missing.push(shortName(ing));
      continue;
    }
    const amount = slot.Amount ?? 0;
    const maxAmount = slot.MaxAmount ?? 0;
    if (amount === 0) {
      empty.push(shortName(ing));
    } else if (maxAmount > 0 && amount / maxAmount < LOW_FRACTION) {
      low.push(shortName(ing));
    } else if (maxAmount > 0 && amount / maxAmount >= NEAR_FULL_FRACTION) {
      full.push(shortName(ing));
    }
  }

  return { missing, empty, low, full };
}

function diagnose(
  productivity: number,
  flags: { missing: string[]; empty: string[]; low: string[]; full: string[] }
): string {
  const { missing, empty, low, full } = flags;
  if (missing.length > 0) {
    return `missing ingredient(s): ${missing.join(', ')} — likely splitter/belt misconnection (no input slot exists)`;
  }
  if (productivity === 0) {
    if (empty.length > 0 && full.length === 0) {
      return `productivity 0% with empty input(s): ${empty.join(', ')} — upstream starved or belt empty`;
    }
    if (full.length > 0 && empty.length === 0) {
      return `productivity 0% but inputs full — check power (fuse?) or output backup`;
    }
    return `productivity 0% — mixed input state, check power and output buffers`;
  }
  if (low.length > 0) {
    return `low input(s): ${low.join(', ')} — partial supply, walk upstream`;
  }
  if (productivity < 100) {
    return `productivity ${productivity.toFixed(0)}% — inputs adequate; check ingredient ConsPercent or output backup`;
  }
  return `running at full efficiency`;
}

export async function inputCheck(
  cfg: Config,
  opts: { recipe?: string; id?: string; threshold?: number } = {}
): Promise<FrmInputCheckOut> {
  const threshold = opts.threshold ?? 99;
  const buildings = (await fetchFactory(cfg)) as unknown as FactoryBuildingLite[];

  let filtered = buildings.filter((b) => b.isConfigured !== false && b.recipe);
  if (opts.id) {
    filtered = filtered.filter((b) => b.id === opts.id);
  }
  if (opts.recipe) {
    const q = opts.recipe.toLowerCase();
    filtered = filtered.filter((b) => (b.recipe ?? '').toLowerCase().includes(q));
  }

  const rows = filtered.map((b) => {
    const flags = classify(b);
    const productivity = +(b.productivity ?? 0).toFixed(1);
    return {
      id: b.id,
      recipe: b.recipe,
      productivity,
      manuSpeed: b.manuSpeed ?? 100,
      isProducing: b.isProducing ?? false,
      missing: flags.missing,
      empty: flags.empty,
      low: flags.low,
      full: flags.full,
      diagnosis: diagnose(productivity, flags),
      location: b.location,
    };
  });

  // Default: only show suboptimal machines. With --threshold 100 you can include
  // healthy ones (e.g. for sanity-checking that the filter caught the right buildings).
  const filteredByThreshold = rows.filter((r) => r.productivity < threshold);
  filteredByThreshold.sort((a, b) => a.productivity - b.productivity);

  return {
    threshold,
    total: rows.length,
    starved: filteredByThreshold.length,
    machines: filteredByThreshold,
  };
}
