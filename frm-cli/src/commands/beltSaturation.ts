import type { Config } from '../env.js';
import { beltGraph } from './beltGraph.js';
import type { BuildingRef, ChainSummary } from './beltGraph.js';

export interface SaturatedChain {
  chainId: number;
  bottleneckCapacityPerMin: number;
  bottleneckTier: string;
  peakMeasuredIPM: number;
  saturationRatio: number;
  monitorCount: number;
  startBuilding: BuildingRef | null;
  endBuilding: BuildingRef | null;
}

export async function beltSaturation(
  cfg: Config,
  opts: {
    threshold?: number;
    snapRadiusCm?: number;
    junctionSnapCm?: number;
    buildingSnapCm?: number;
  } = {}
): Promise<{ threshold: number; saturatedCount: number; monitoredChainCount: number; chains: SaturatedChain[] }> {
  const threshold = opts.threshold ?? 0.95;

  const result = await beltGraph(cfg, {
    snapRadiusCm: opts.snapRadiusCm,
    junctionSnapCm: opts.junctionSnapCm,
    buildingSnapCm: opts.buildingSnapCm,
    stats: true,
  });

  const saturated: SaturatedChain[] = [];

  for (const chain of result.chains as ChainSummary[]) {
    if (chain.monitors.length === 0) continue;
    if (chain.bottleneckCapacityPerMin <= 0) continue;

    const peakMeasuredIPM = Math.max(...chain.monitors.map((m) => m.measuredIPM));
    const saturationRatio = peakMeasuredIPM / chain.bottleneckCapacityPerMin;

    if (saturationRatio < threshold) continue;

    saturated.push({
      chainId: chain.chainId,
      bottleneckCapacityPerMin: chain.bottleneckCapacityPerMin,
      bottleneckTier: chain.bottleneckTier,
      peakMeasuredIPM,
      saturationRatio,
      monitorCount: chain.monitors.length,
      startBuilding: chain.startBuilding,
      endBuilding: chain.endBuilding,
    });
  }

  saturated.sort((a, b) => b.saturationRatio - a.saturationRatio);

  return {
    threshold,
    saturatedCount: saturated.length,
    monitoredChainCount: result.monitoredChainCount,
    chains: saturated,
  };
}
