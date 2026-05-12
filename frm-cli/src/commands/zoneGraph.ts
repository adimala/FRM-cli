import { get } from '../client.js';
import type { Config } from '../env.js';
import { distance2D, extractPoint } from '../coord.js';
import { readCache, cachePath } from './factoryMap.js';
import { beltGraph } from './beltGraph.js';
import type { FrmZoneGraphOut, FrmZoneEdge, FrmZoneBeltEdge, FrmZoneDroneEdge } from '../frm-types-out.js';

export interface ZoneGraphOptions {
  beltChains?: boolean;  // default true
}

function cacheAge(generatedAt: string): string {
  const diffMs = Date.now() - new Date(generatedAt).getTime();
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  return `${diffHr}h ago`;
}

export async function zoneGraph(cfg: Config, opts: ZoneGraphOptions = {}): Promise<FrmZoneGraphOut> {
  const includeBelts = opts.beltChains !== false;

  // Step 1 — load factory-map cache
  const map = readCache();
  if (!map) {
    throw new Error(`no cache at ${cachePath()}. Run \`frm factory-map\` first.`);
  }

  // Step 2 — build memberSet: buildingId → zoneId
  const memberSet = new Map<string, string>();
  for (const cluster of map.clusters) {
    for (const id of cluster.memberIds) {
      memberSet.set(id, cluster.id);
    }
  }

  // Step 3 — build clusterList for spatial drone assignment
  const clusterList = map.clusters.map((c) => ({
    id: c.id,
    bbox: c.bbox,
    center: c.bbox.center,
  }));

  // Step 4 — fetch drone stations live
  const rawDrones = (await get(cfg, '/getDroneStation')) as any[];

  // Step 5 — assign each drone station to a zone using unpadded bbox containment
  interface DroneInfo {
    id: string;
    name: string;
    pairedStation: string;
    outboundItems: string[];
    inboundItems: string[];
    zoneId: string | null;
    location: { x: number; y: number; z: number };
  }

  function assignZone(loc: { x: number; y: number; z: number }): string | null {
    const matches: typeof clusterList = [];
    for (const cl of clusterList) {
      const b = cl.bbox;
      if (loc.x >= b.min.x && loc.x <= b.max.x && loc.y >= b.min.y && loc.y <= b.max.y) {
        matches.push(cl);
      }
    }
    if (matches.length === 0) return null;
    if (matches.length === 1) return matches[0].id;
    // Multiple overlapping bboxes — pick closest cluster center
    let best = matches[0];
    let bestDist = distance2D(loc, best.center);
    for (let i = 1; i < matches.length; i++) {
      const d = distance2D(loc, matches[i].center);
      if (d < bestDist) { best = matches[i]; bestDist = d; }
    }
    return best.id;
  }

  const droneMap = new Map<string, DroneInfo>();
  for (const d of rawDrones) {
    const rawLoc = extractPoint(d);
    const loc = { x: rawLoc?.x ?? 0, y: rawLoc?.y ?? 0, z: rawLoc?.z ?? 0 };
    const info: DroneInfo = {
      id: d.ID ?? d.id ?? '',
      name: d.Name ?? d.name ?? '',
      pairedStation: d.PairedStation ?? 'None',
      outboundItems: (d.OutputInventory ?? []).map((it: any) => it.Name).filter(Boolean),
      inboundItems: (d.InputInventory ?? []).map((it: any) => it.Name).filter(Boolean),
      zoneId: assignZone(loc),
      location: loc,
    };
    droneMap.set(info.name, info);
  }

  // Step 6 & 7 — build drone edges (dedup by sorted zone-ID pair)
  const droneEdges: FrmZoneDroneEdge[] = [];
  const droneEdgeKeys = new Set<string>();
  const unresolvedDroneStations: FrmZoneGraphOut['unresolvedDroneStations'] = [];

  for (const station of droneMap.values()) {
    if (station.pairedStation === 'None') continue;
    const partner = droneMap.get(station.pairedStation);

    if (!partner) {
      // Partner not found in live data
      unresolvedDroneStations.push({
        id: station.id,
        name: station.name,
        pairedStation: station.pairedStation,
        zoneId: station.zoneId,
      });
      continue;
    }

    if (partner.zoneId === null) {
      unresolvedDroneStations.push({
        id: station.id,
        name: station.name,
        pairedStation: station.pairedStation,
        zoneId: station.zoneId,
      });
      continue;
    }

    if (station.zoneId === null) {
      unresolvedDroneStations.push({
        id: station.id,
        name: station.name,
        pairedStation: station.pairedStation,
        zoneId: station.zoneId,
      });
      continue;
    }

    if (station.zoneId === partner.zoneId) continue;  // intra-zone — skip

    // Dedup by sorted pair
    const [a, b] = station.zoneId < partner.zoneId
      ? [station.zoneId, partner.zoneId]
      : [partner.zoneId, station.zoneId];
    const key = `${a}|${b}`;
    if (droneEdgeKeys.has(key)) continue;
    droneEdgeKeys.add(key);

    // Station whose zoneId === a is stationA
    const [stA, stB] = station.zoneId === a ? [station, partner] : [partner, station];
    droneEdges.push({
      type: 'drone',
      zoneAId: a,
      zoneBId: b,
      stationA: { id: stA.id, name: stA.name, outboundItems: stA.outboundItems, inboundItems: stA.inboundItems },
      stationB: { id: stB.id, name: stB.name, outboundItems: stB.outboundItems, inboundItems: stB.inboundItems },
    });
  }

  // Steps 8–13 — belt edges (optional)
  const beltEdges: FrmZoneBeltEdge[] = [];

  if (includeBelts) {
    const graph = await beltGraph(cfg, { stats: true });
    const chains = graph.chains as any[];  // ChainSummary[] in stats mode

    // Directed edge accumulator: "fromZoneId|toZoneId" → chain refs
    const directed = new Map<string, { chains: Array<{ chainId: number; cap: number; tier: string }> }>();

    function addDirected(fromZone: string, toZone: string, chainId: number, cap: number, tier: string) {
      if (fromZone === toZone) return;
      const key = `${fromZone}|${toZone}`;
      let entry = directed.get(key);
      if (!entry) { entry = { chains: [] }; directed.set(key, entry); }
      entry.chains.push({ chainId, cap, tier });
    }

    for (const chain of chains) {
      const startZone = chain.startBuilding?.id ? memberSet.get(chain.startBuilding.id) : undefined;
      const endZone = chain.endBuilding?.id ? memberSet.get(chain.endBuilding.id) : undefined;

      // Step 10 — direct cross-zone chains
      if (startZone && endZone && startZone !== endZone) {
        addDirected(startZone, endZone, chain.chainId, chain.capacityPerMin, chain.tier);
      }

      // Step 11 — storage-mediated edges
      for (const spe of (chain.storagePassthroughEnds ?? []) as any[]) {
        const partnerChain = chains[spe.partnerChainId];
        if (!partnerChain) continue;

        // Entering chain: this chain's end = spe.end = 'end', endBuilding = container
        // Exiting chain: partner chain's spe.partnerEnd = 'start', startBuilding = container
        // Flow direction: this chain's startBuilding zone → partner's endBuilding zone
        if (spe.end === 'end') {
          const upstreamZone = chain.startBuilding?.id ? memberSet.get(chain.startBuilding.id) : undefined;
          const downstreamZone = partnerChain.endBuilding?.id ? memberSet.get(partnerChain.endBuilding.id) : undefined;
          if (upstreamZone && downstreamZone) {
            addDirected(upstreamZone, downstreamZone, chain.chainId, chain.capacityPerMin, chain.tier);
          }
        }
      }

      // Step 12 — floor-hole-mediated edges
      for (const fhe of (chain.floorHoleEnds ?? []) as any[]) {
        if (fhe.end !== 'end') continue;  // only process the "entering" side
        const partnerChain = chains[fhe.partnerChainId];
        if (!partnerChain) continue;

        // Chain A (this) flows up through the hole; chain B (partner) exits above.
        // Upstream: chain A's startBuilding zone; Downstream: chain B's endBuilding zone.
        const upstreamZone = chain.startBuilding?.id ? memberSet.get(chain.startBuilding.id) : undefined;
        const downstreamZone = partnerChain.endBuilding?.id ? memberSet.get(partnerChain.endBuilding.id) : undefined;
        if (upstreamZone && downstreamZone) {
          addDirected(upstreamZone, downstreamZone, chain.chainId, chain.capacityPerMin, chain.tier);
        }
      }
    }

    // Step 13 — emit belt edges
    for (const [key, { chains: refs }] of directed) {
      const [fromZoneId, toZoneId] = key.split('|');
      beltEdges.push({
        type: 'belt',
        fromZoneId,
        toZoneId,
        chainCount: refs.length,
        totalCapacityPerMin: refs.reduce((s, r) => s + r.cap, 0),
        chains: refs.map((r) => ({ chainId: r.chainId, capacityPerMin: r.cap, tier: r.tier })),
      });
    }
  }

  const edges: FrmZoneEdge[] = [...droneEdges, ...beltEdges];

  return {
    factoryMapAge: cacheAge(map.generatedAt),
    zoneCount: map.clusters.length,
    droneEdgeCount: droneEdges.length,
    beltEdgeCount: beltEdges.length,
    unresolvedDroneStations,
    edges,
  };
}
