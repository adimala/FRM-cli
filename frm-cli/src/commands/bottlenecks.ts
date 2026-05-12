import { get } from '../client.js';
import type { Config } from '../env.js';
import type { FrmBottlenecksOut } from '../frm-types-out.js';

// `frm bottlenecks` — classify each starved item by producer-side data, then surface
// saturated belts globally. Does not attempt to attach belts to specific items
// (FRM throughput counters carry no item attribution); use `belt-trace` per-item
// for the distribution-issue category.

interface ProdRow {
  Name: string;
  ClassName: string;
  CurrentProd: number;
  MaxProd: number;
  ProdPercent: number;
  CurrentConsumed: number;
  MaxConsumed: number;
  ConsPercent: number;
}

interface ThroughputRow {
  Belt?: { Name?: string; ClassName?: string; ItemsPerMinute?: number };
  CalculatedAverage?: number;
  Confidence?: number;
  location?: { x: number; y: number; z: number };
}

type Status = 'producer-starved' | 'producer-capped' | 'distribution-issue';

function classify(r: ProdRow): { status: Status; recommendation: string } {
  const producerHealthy = r.ProdPercent >= 99.5;
  const capacityAdequate = r.MaxProd >= r.MaxConsumed;

  if (!producerHealthy) {
    return {
      status: 'producer-starved',
      recommendation: `Producer is itself at ${r.ProdPercent.toFixed(0)}%. Run triage-starvation on the producer recipe.`,
    };
  }
  if (!capacityAdequate) {
    const shortfall = r.MaxConsumed - r.MaxProd;
    return {
      status: 'producer-capped',
      recommendation: `Producer at 100% but capped by ${shortfall.toFixed(1)}/min. Add producer buildings or switch alt recipe.`,
    };
  }
  return {
    status: 'distribution-issue',
    recommendation: `Producer fine; item not reaching consumers. Run belt-trace on this item to find the routing or belt break.`,
  };
}

export async function bottlenecks(
  cfg: Config,
  opts: { threshold?: number; top?: number } = {}
): Promise<FrmBottlenecksOut> {
  const threshold = opts.threshold ?? 90;

  const [prodData, throughputData] = await Promise.all([
    get(cfg, '/getProdStats') as Promise<ProdRow[]>,
    get(cfg, '/getThroughputCounter').catch(() => [] as ThroughputRow[]) as Promise<ThroughputRow[]>,
  ]);

  const starvedRows = (Array.isArray(prodData) ? prodData : []).filter(
    (r) => r.MaxConsumed > 0 && r.ConsPercent < threshold
  );

  const starvedItems = starvedRows
    .map((r) => {
      const { status, recommendation } = classify(r);
      return {
        item: r.Name,
        className: r.ClassName,
        consPercent: +r.ConsPercent.toFixed(1),
        currentConsumed: +r.CurrentConsumed.toFixed(1),
        maxConsumed: +r.MaxConsumed.toFixed(1),
        prodPercent: +r.ProdPercent.toFixed(1),
        currentProd: +r.CurrentProd.toFixed(1),
        maxProd: +r.MaxProd.toFixed(1),
        status,
        recommendation,
      };
    })
    .sort((a, b) => a.consPercent - b.consPercent);

  const saturatedBelts = (Array.isArray(throughputData) ? throughputData : [])
    .map((c) => {
      const measured = Number(c.CalculatedAverage ?? 0);
      const max = Number(c.Belt?.ItemsPerMinute ?? 0);
      return {
        beltName: c.Belt?.Name,
        beltMaxPerMin: max,
        measuredPerMin: +measured.toFixed(1),
        saturation: max > 0 ? +(measured / max).toFixed(3) : 0,
        confidence: Number(c.Confidence ?? 0),
        location: c.location,
      };
    })
    .filter((b) => b.saturation >= 0.95)
    .sort((a, b) => b.saturation - a.saturation);

  const summary = {
    totalStarved: starvedItems.length,
    producerStarved: starvedItems.filter((c) => c.status === 'producer-starved').length,
    producerCapped: starvedItems.filter((c) => c.status === 'producer-capped').length,
    distributionIssue: starvedItems.filter((c) => c.status === 'distribution-issue').length,
    saturatedBeltCount: saturatedBelts.length,
  };

  return {
    threshold,
    summary,
    starvedItems: opts.top ? starvedItems.slice(0, opts.top) : starvedItems,
    saturatedBelts: opts.top ? saturatedBelts.slice(0, opts.top) : saturatedBelts,
  };
}
