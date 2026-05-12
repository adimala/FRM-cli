import { get } from '../client.js';
import type { Config } from '../env.js';
import { readCache } from './factoryMap.js';
import type { FrmFactoryZoneOut } from '../frm-types-out.js';

interface Throughput {
  item: string;
  theoreticalPerMin: number;
  currentPerMin: number;
  utilizationPct: number;
}

export async function factoryZone(cfg: Config, idOrLabel: string): Promise<FrmFactoryZoneOut> {
  const map = readCache();
  if (!map) {
    throw new Error('no factory-map cache. Run `frm factory-map` first.');
  }
  const q = idOrLabel.toLowerCase();
  const cluster = map.clusters.find(
    (c) => c.id === idOrLabel || c.id.toLowerCase() === q || c.label.toLowerCase().includes(q)
  );
  if (!cluster) {
    const ids = map.clusters.map((c) => `${c.id} — ${c.label}`).slice(0, 20).join('\n  ');
    throw new Error(`cluster "${idOrLabel}" not found. Known:\n  ${ids}`);
  }

  const [factory, generatorsRaw] = await Promise.all([
    get(cfg, '/getFactory') as Promise<any[]>,
    get(cfg, '/getGenerators').catch(() => []) as Promise<any[]>,
  ]);
  const memberSet = new Set(cluster.memberIds);
  const live = factory.filter((b) => memberSet.has(b.ID));
  const liveGens = (Array.isArray(generatorsRaw) ? generatorsRaw : []).filter((g: any) => memberSet.has(g.ID));

  const produced = new Map<string, { current: number; theoretical: number }>();
  const consumed = new Map<string, { current: number; theoretical: number }>();
  let totalPowerConsumed = 0;
  let totalPowerMax = 0;
  let producing = 0;
  let idle = 0;
  const starvedDetail: Array<{ buildingId: string; recipe: string; ingredient: string; consPercent: number }> = [];

  for (const b of live) {
    totalPowerConsumed += b.PowerInfo?.PowerConsumed ?? 0;
    totalPowerMax += b.PowerInfo?.MaxPowerConsumed ?? 0;
    if (b.IsConfigured && b.IsProducing && (b.Productivity ?? 0) > 0) producing++;
    else if (b.IsConfigured) idle++;
    for (const p of b.production ?? []) {
      const cur = produced.get(p.Name) ?? { current: 0, theoretical: 0 };
      cur.current += p.CurrentProd ?? 0;
      cur.theoretical += p.MaxProd ?? 0;
      produced.set(p.Name, cur);
    }
    for (const ing of b.ingredients ?? []) {
      const cur = consumed.get(ing.Name) ?? { current: 0, theoretical: 0 };
      cur.current += ing.CurrentConsumed ?? 0;
      cur.theoretical += ing.MaxConsumed ?? 0;
      consumed.set(ing.Name, cur);
    }
    for (const ing of b.ingredients ?? []) {
      if ((ing.ConsPercent ?? 100) < 90 && (ing.MaxConsumed ?? 0) > 0) {
        starvedDetail.push({
          buildingId: b.ID,
          recipe: b.Recipe,
          ingredient: ing.Name,
          consPercent: round(ing.ConsPercent, 1),
        });
      }
    }
  }

  function tput(map: Map<string, { current: number; theoretical: number }>): Throughput[] {
    return [...map.entries()]
      .map(([item, v]) => ({
        item,
        theoreticalPerMin: round(v.theoretical, 2),
        currentPerMin: round(v.current, 2),
        utilizationPct: v.theoretical > 0 ? round((v.current / v.theoretical) * 100, 1) : 0,
      }))
      .sort((a, b) => b.theoreticalPerMin - a.theoreticalPerMin);
  }

  const itemSet = new Set([...produced.keys(), ...consumed.keys()]);
  const inputs: Throughput[] = [];
  const intermediates: Array<Throughput & { consumedPerMin: number; netPerMin: number }> = [];
  const outputs: Throughput[] = [];
  for (const item of itemSet) {
    const p = produced.get(item);
    const c = consumed.get(item);
    if (p && !c) outputs.push({ item, theoreticalPerMin: round(p.theoretical, 2), currentPerMin: round(p.current, 2), utilizationPct: p.theoretical > 0 ? round((p.current / p.theoretical) * 100, 1) : 0 });
    else if (c && !p) inputs.push({ item, theoreticalPerMin: round(c.theoretical, 2), currentPerMin: round(c.current, 2), utilizationPct: c.theoretical > 0 ? round((c.current / c.theoretical) * 100, 1) : 0 });
    else if (p && c) {
      intermediates.push({
        item,
        theoreticalPerMin: round(p.theoretical, 2),
        currentPerMin: round(p.current, 2),
        consumedPerMin: round(c.current, 2),
        netPerMin: round(p.current - c.current, 2),
        utilizationPct: p.theoretical > 0 ? round((p.current / p.theoretical) * 100, 1) : 0,
      });
    }
  }
  inputs.sort((a, b) => b.theoreticalPerMin - a.theoreticalPerMin);
  outputs.sort((a, b) => b.theoreticalPerMin - a.theoreticalPerMin);
  intermediates.sort((a, b) => b.theoreticalPerMin - a.theoreticalPerMin);

  let generationSummary: { producedMW: number; capacityMW: number; generatorCount: number; idle: number } | null = null;
  if (liveGens.length > 0) {
    let produced = 0;
    let capacity = 0;
    let genIdle = 0;
    for (const g of liveGens) {
      const loadPct: number = g.LoadPercentage ?? 0;
      const clockFactor = (g.CurrentPotential ?? 100) / 100;
      const cap = (g.ProductionCapacity ?? 0) || (g.PowerProductionPotential ?? 0) * clockFactor;
      capacity += cap;
      produced += cap * (loadPct / 100);
      if (loadPct === 0) genIdle++;
    }
    generationSummary = {
      producedMW: round(produced, 2),
      capacityMW: round(capacity, 2),
      generatorCount: liveGens.length,
      idle: genIdle,
    };
  }

  return {
    cluster: { id: cluster.id, label: cluster.label, members: cluster.memberIds.length },
    bbox: cluster.bbox,
    nearestLandmark: cluster.nearestLandmark,
    cacheAge: cacheAge(map.generatedAt),
    live: {
      buildings: live.length + liveGens.length,
      producing,
      idle,
      power: { consumedMW: round(totalPowerConsumed, 2), maxMW: round(totalPowerMax, 2) },
      generation: generationSummary,
      throughput: { inputs, intermediates, outputs },
      starved: starvedDetail.slice(0, 25),
    },
  };
}

function round(n: number, d = 2) {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

function cacheAge(generatedAt: string): string {
  const ageMs = Date.now() - new Date(generatedAt).getTime();
  const m = Math.round(ageMs / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  return `${Math.round(m / 60)}h ago`;
}
