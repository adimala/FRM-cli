import type { Config } from '../env.js';
import { fetchFactory } from './reads.js';
import type { FrmOutputCheckOut } from '../frm-types-out.js';

// `frm output-check` — per-machine output-side diagnostic. Surfaces machines whose
// output buffers are full or near-full, with explicit liquid awareness because liquid
// pipes are the silent killer (refineries halt when their liquid output can't drain
// even with perfect input supply).
//
// FRM's getFactory exposes `outputInventory[]` which holds the actual buffer state.
// `Amount === MaxAmount` is the smoking gun for output backup. Solids appear there
// only when belts can't pull (otherwise they flow straight through).
//
// Liquid detection: FRM's getRecipes does NOT expose ResourceForm, so we use a
// hard-coded set of known liquid/gas item ClassNames. The set is finite and stable
// across game versions; new content needs to be added here.

interface OutputSlot {
  Name?: string;
  ClassName?: string;
  Amount?: number;
  MaxAmount?: number;
}

// Mirrors a subset of reads.ts FactoryBuilding (the fields output-check needs).
interface FactoryBuildingLite {
  id: string;
  recipe: string;
  isProducing: boolean;
  isConfigured: boolean;
  productivity: number;
  manuSpeed: number;
  outputInventory: OutputSlot[];
  location: { x: number; y: number; z: number };
}

const LIQUID_CLASSNAMES = new Set([
  'Desc_Water_C',
  'Desc_LiquidOil_C',         // Crude Oil
  'Desc_HeavyOilResidue_C',
  'Desc_LiquidBiofuel_C',
  'Desc_LiquidFuel_C',        // Fuel
  'Desc_LiquidTurboFuel_C',   // Turbofuel
  'Desc_RocketFuel_C',
  'Desc_IonizedFuel_C',
  'Desc_AluminaSolution_C',
  'Desc_SulfuricAcid_C',
  'Desc_NitricAcid_C',
  'Desc_DissolvedSilica_C',
  'Desc_NitrogenGas_C',
  'Desc_DarkEnergy_C',        // Excited Photonic Matter
]);

const NEAR_FULL_FRACTION = 0.9;
const FULL_FRACTION = 0.99;

function isLiquid(className?: string, _name?: string): boolean {
  if (className && LIQUID_CLASSNAMES.has(className)) return true;
  // Fallback pattern on ClassName specifically (e.g. Desc_Liquid* for new variants).
  // Avoid name-based matching — "Solid Biofuel" contains "fuel" but is a solid item.
  if (className && /^Desc_(Liquid|HeavyOilResidue|Water|.*Acid|.*Solution|.*Gas)/.test(className)) {
    return true;
  }
  return false;
}

interface SlotReport {
  name: string;
  className?: string;
  amount: number;
  maxAmount: number;
  percent: number;
  resourceForm: 'liquid' | 'solid';
}

function classify(b: FactoryBuildingLite) {
  const slots = b.outputInventory ?? [];
  const full: SlotReport[] = [];
  const nearFull: SlotReport[] = [];
  let hasLiquidOutput = false;

  for (const s of slots) {
    const amount = s.Amount ?? 0;
    const maxAmount = s.MaxAmount ?? 0;
    if (maxAmount <= 0) continue;
    const percent = amount / maxAmount;
    const liquid = isLiquid(s.ClassName, s.Name);
    if (liquid) hasLiquidOutput = true;
    const report: SlotReport = {
      name: s.Name ?? s.ClassName ?? 'unknown',
      className: s.ClassName,
      amount: +amount.toFixed(2),
      maxAmount,
      percent: +(percent * 100).toFixed(1),
      resourceForm: liquid ? 'liquid' : 'solid',
    };
    if (percent >= FULL_FRACTION) full.push(report);
    else if (percent >= NEAR_FULL_FRACTION) nearFull.push(report);
  }
  return { full, nearFull, hasLiquidOutput };
}

function diagnose(
  productivity: number,
  flags: { full: SlotReport[]; nearFull: SlotReport[] }
): string {
  const { full, nearFull } = flags;
  if (full.length === 0 && nearFull.length === 0) {
    return productivity < 100
      ? `productivity ${productivity.toFixed(0)}% — outputs draining fine, look upstream`
      : `outputs draining fine`;
  }
  const liquids = full.filter((s) => s.resourceForm === 'liquid');
  if (liquids.length > 0) {
    const names = liquids.map((s) => s.name).join(', ');
    return `liquid output backed up: ${names} — pipe is clogged downstream`;
  }
  if (full.length > 1) {
    return `all outputs full — machine cannot run; downstream blockage`;
  }
  if (full.length === 1) {
    return `solid output full: ${full[0].name} — downstream consumer/storage saturated`;
  }
  // only near-full
  const nfNames = nearFull.map((s) => s.name).join(', ');
  return `output(s) near-full: ${nfNames} — backup imminent`;
}

export async function outputCheck(
  cfg: Config,
  opts: { recipe?: string; id?: string; liquidOnly?: boolean; threshold?: number } = {}
): Promise<FrmOutputCheckOut> {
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
      hasLiquidOutput: flags.hasLiquidOutput,
      full: flags.full,
      nearFull: flags.nearFull,
      diagnosis: diagnose(productivity, flags),
      location: b.location,
    };
  });

  let result = rows;
  if (opts.liquidOnly) {
    result = result.filter((r) => r.hasLiquidOutput);
  }
  // Default: only surface machines that are slow OR have a full/near-full buffer.
  // A machine running at 100% productivity with full outputs isn't a problem yet.
  result = result.filter((r) => r.productivity < threshold || r.full.length > 0 || r.nearFull.length > 0);
  result.sort((a, b) => {
    // Liquid backups first, then by productivity ascending.
    const aLiq = a.full.some((s) => s.resourceForm === 'liquid') ? 1 : 0;
    const bLiq = b.full.some((s) => s.resourceForm === 'liquid') ? 1 : 0;
    if (aLiq !== bLiq) return bLiq - aLiq;
    return a.productivity - b.productivity;
  });

  return {
    threshold,
    liquidOnly: !!opts.liquidOnly,
    total: rows.length,
    flagged: result.length,
    machines: result,
  };
}
