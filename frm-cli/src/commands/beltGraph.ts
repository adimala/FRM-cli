import { get } from '../client.js';
import type { Config } from '../env.js';
import { distance3D } from '../coord.js';
import { fetchFactory } from './reads.js';
import { withBench } from '../bench/instrument.js';

// Raw shape from /getBelts and /getPipes (identical structure).
interface RawSegment {
  ID: string;
  Name: string;
  ClassName: string;
  location0: { x: number; y: number; z: number };
  Connected0: boolean | string;  // boolean on belts/pipes; string on lifts — normalise with !!
  location1: { x: number; y: number; z: number };
  Connected1: boolean | string;
  Length: number;         // cm
  ItemsPerMinute: number; // tier capacity (Mk1=60, Mk2=120, Mk3=270, Mk4=480, Mk5=780)
}

// Raw shape from /getSplitterMerger (belt mode) and /getPipeJunctions (pipe mode).
// Belt /getSplitterMerger: despite official docs claiming otherwise, plain (dumb)
// splitters/mergers ARE returned — they lack Splitter/PriorityMerger fields → type: 'plain'.
// Pipe /getPipeJunctions: all entries are Build_PipelineJunction_Cross_C, no rule fields → type: 'pipe-junction'.
// The two endpoints are SEPARATE — belt junctions never appear in /getPipeJunctions and vice versa.
interface RawJunction {
  ID: string;
  Name: string;
  ClassName: string;
  location: { x: number; y: number; z: number };
  Splitter?: { Left: string[]; Center: string[]; Right: string[] };
  PriorityMerger?: { Left: number; Center: number; Right: number };
}

// Raw shape from /getThroughputCounter (belt mode only; no pipe equivalent exists in-game).
interface RawThroughputMonitor {
  ID: string;
  location: { x: number; y: number; z: number };
  Belt: { ClassName: string; ItemsPerMinute: number };
  CalculatedAverage: number;
  Confidence: number;  // 0–10000 (10000 = fully converged average)
}

interface TaggedSegment {
  raw: RawSegment;
  kind: 'belt' | 'pipe' | 'lift';
}

// Belt tier capacities in items/min. Mk6+ exists in later game but typically unlocked later.
const BELT_TIERS: Array<{ tier: string; ipm: number }> = [
  { tier: 'Mk1', ipm: 60 },
  { tier: 'Mk2', ipm: 120 },
  { tier: 'Mk3', ipm: 270 },
  { tier: 'Mk4', ipm: 480 },
  { tier: 'Mk5', ipm: 780 },
  { tier: 'Mk6', ipm: 1200 },
];

// Pipe tier capacities in m³/min. Only Mk1/Mk2 exist (more may be added in future updates).
const PIPE_TIERS: Array<{ tier: string; ipm: number }> = [
  { tier: 'Mk1', ipm: 300 },
  { tier: 'Mk2', ipm: 600 },
];

export function capacityToTier(ipm: number, mode: 'belt' | 'pipe' = 'belt'): string {
  if (ipm <= 0) return 'unknown';
  const tiers = mode === 'pipe' ? PIPE_TIERS : BELT_TIERS;
  const match = tiers.find((t) => t.ipm === ipm);
  if (match) return match.tier;
  const above = tiers.find((t) => t.ipm > ipm);
  return above ? `${above.tier}-` : `Mk${tiers.length}+`;
}

// FRM returns ItemsPerMinute=0 for all pipe segments — derive tier and capacity from class name.
// Known variants: Build_Pipeline_C / Build_Pipeline_NoIndicator_C (Mk1, 300 m³/min),
//                 Build_PipelineMK2_C / Build_PipelineMK2_NoIndicator_C (Mk2, 600 m³/min).
// Matches on 'MK2' or 'Mk2' in the class name; everything else defaults to Mk1.
export function pipeClassToCapacity(className: string): { tier: string; ipm: number } {
  if (className.includes('MK2') || className.includes('Mk2')) return { tier: 'Mk2', ipm: 600 };
  return { tier: 'Mk1', ipm: 300 };
}

export interface Segment {
  id: string;
  name: string;
  className: string;
  kind: 'belt' | 'pipe' | 'lift';
  location0: { x: number; y: number; z: number };
  connected0: boolean;
  location1: { x: number; y: number; z: number };
  connected1: boolean;
  lengthCm: number;
  capacityPerMin: number;
  tier: string;  // 'Mk1'–'Mk5' (or 'Mk6+', 'unknown' for lifts/pipes/non-standard)
}

export interface JunctionRef {
  id: string;
  name: string;
  type: 'smart-splitter' | 'priority-merger' | 'plain' | 'pipe-junction';
  location: { x: number; y: number; z: number };
}

export interface JunctionNode extends JunctionRef {
  connectedChainEnds: Array<{ chainId: number; end: 'start' | 'end' }>;
  // smart-splitter: left/center/right are string[] (item ClassNames).
  // priority-merger: left/center/right are numbers (lower = higher priority).
  rules: {
    left: string[] | number;
    center: string[] | number;
    right: string[] | number;
  } | null;
}

export interface BuildingRef {
  id: string;
  name: string;
  className: string;
  location: { x: number; y: number; z: number };
}

// A single in-game Conveyor Throughput Monitor matched to a chain segment.
export interface ThroughputMonitor {
  id: string;
  segmentId: string;           // segment the monitor sits on
  location: { x: number; y: number; z: number };
  measuredIPM: number;         // CalculatedAverage — actual measured flow rate
  confidence: number;          // 0–10000; 10000 = fully converged measurement
  beltClassName: string;       // Belt.ClassName reported by the monitor
}

// Top-level monitor entry in BeltGraphResult — same as ThroughputMonitor but includes chainId.
export interface ThroughputMonitorResult extends ThroughputMonitor {
  chainId: number | null;      // null if the monitor could not be matched to any chain
}

export interface Chain {
  chainId: number;
  segments: Segment[];        // ordered start→end (best-effort)
  segmentCount: number;
  totalLengthCm: number;
  totalLengthM: number;
  capacityPerMin: number;     // from first non-lift segment; mixed-tier chains show first-segment value
  tier: string;               // tier of the first non-lift segment (nominal chain tier)
  bottleneckCapacityPerMin: number;  // capacity of the lowest-tier belt segment in the chain
  bottleneckTier: string;     // tier name of the bottleneck segment
  mixedTiers: boolean;        // true if segments span more than one tier (tier downgrade present)
  startConnected: boolean;    // Connected0 of the first segment (raw, normalised)
  endConnected: boolean;      // Connected1 of the last segment (raw, normalised)
  startJunction: JunctionRef | null;  // smart splitter / priority merger at the start end
  endJunction: JunctionRef | null;    // smart splitter / priority merger at the end end
  startBuilding: BuildingRef | null;  // factory building at the start end
  endBuilding: BuildingRef | null;    // factory building at the end end
  // Connected=false: the game reports nothing attached. Safe to flag as broken.
  danglingEnds: ('start' | 'end')[];
  // Connected=true but no junction/building found within snap radius.
  // Likely an inline attachment (lift into belt, belt into inline splitter/merger) or
  // snap radius too small. NOT a false positive from a nearby-but-unconnected building.
  unresolvedEnds: ('start' | 'end')[];
  // Throughput monitors sitting on this chain's segments (belt mode only; always [] in pipe mode).
  monitors: ThroughputMonitor[];
}

export interface ChainSummary {
  chainId: number;
  segmentCount: number;
  totalLengthM: number;
  capacityPerMin: number;
  tier: string;
  bottleneckCapacityPerMin: number;
  bottleneckTier: string;
  mixedTiers: boolean;
  startConnected: boolean;
  endConnected: boolean;
  startJunction: JunctionRef | null;
  endJunction: JunctionRef | null;
  startBuilding: BuildingRef | null;
  endBuilding: BuildingRef | null;
  danglingEnds: ('start' | 'end')[];
  unresolvedEnds: ('start' | 'end')[];
  monitors: ThroughputMonitor[];
  startLocation: { x: number; y: number; z: number } | undefined;
  endLocation: { x: number; y: number; z: number } | undefined;
}

export interface BeltGraphResult {
  endpoint: string;
  includesLifts: boolean;
  snapRadiusCm: number;
  junctionSnapCm: number;
  buildingSnapCm: number;
  rawSegments: number;      // belt/pipe count (excludes lifts)
  rawLifts: number;         // lift count (0 in pipe mode)
  rawJunctions: number;     // smart splitters + priority mergers visible to /getSplitterMerger
  rawBuildings: number;     // factory buildings from /getFactory
  chainCount: number;
  danglingChainCount: number;    // chains with ≥1 end where Connected=false
  unresolvedChainCount: number;  // chains with ≥1 end where Connected=true but no junction/building matched
  junctionNodeCount: number;     // junctions with ≥1 connected chain end
  singleSegmentChains: number;
  multiSegmentChains: number;
  longestChain: { chainId: number; segmentCount: number; totalLengthM: number } | null;
  // Ratios help answer the core question: rawSegments/chainCount >> 1 → individual pieces;
  // rawSegments/chainCount ≈ 1 → FRM already returns full runs as single entries.
  avgSegmentsPerChain: number;
  // Distribution of chain bottleneck tiers — keyed by tier name ('Mk1'…'Mk5'), value = chain count.
  // Shows how many chains are constrained by each tier; mixedTierChainCount flags downgrade problems.
  tierDistribution: Record<string, number>;
  mixedTierChainCount: number;  // chains where bottleneckTier !== tier (a downgrade exists)
  rawMonitors: number;          // total Conveyor Throughput Monitors (0 in pipe mode)
  monitoredChainCount: number;  // chains that have ≥1 monitor assigned
  junctionNodes: JunctionNode[];
  monitors: ThroughputMonitorResult[];  // all monitors with chain assignments (belt mode only)
  chains: Chain[] | ChainSummary[];
}

// ---------- spatial index ----------

class SpatialIndex {
  private grid = new Map<string, Array<{ segIdx: number; end: 0 | 1; pt: { x: number; y: number; z: number } }>>();
  private cell: number;

  constructor(cellSize: number) {
    this.cell = Math.max(cellSize, 0.1);
  }

  private key(x: number, y: number, z: number): string {
    return `${Math.floor(x / this.cell)},${Math.floor(y / this.cell)},${Math.floor(z / this.cell)}`;
  }

  add(segIdx: number, end: 0 | 1, pt: { x: number; y: number; z: number }): void {
    const k = this.key(pt.x, pt.y, pt.z);
    let bucket = this.grid.get(k);
    if (!bucket) { bucket = []; this.grid.set(k, bucket); }
    bucket.push({ segIdx, end, pt });
  }

  findNear(pt: { x: number; y: number; z: number }, radius: number): Array<{ segIdx: number; end: 0 | 1 }> {
    const cx = Math.floor(pt.x / this.cell);
    const cy = Math.floor(pt.y / this.cell);
    const cz = Math.floor(pt.z / this.cell);
    const out: Array<{ segIdx: number; end: 0 | 1 }> = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = this.grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
          if (!bucket) continue;
          for (const e of bucket) {
            if (distance3D(pt, e.pt) <= radius) out.push({ segIdx: e.segIdx, end: e.end });
          }
        }
      }
    }
    return out;
  }
}

// ---------- point-to-segment distance ----------

function pointToSegmentDist3D(
  p: { x: number; y: number; z: number },
  a: { x: number; y: number; z: number },
  b: { x: number; y: number; z: number },
): number {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const len2 = dx * dx + dy * dy + dz * dz;
  if (len2 === 0) return distance3D(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy + (p.z - a.z) * dz) / len2));
  return distance3D(p, { x: a.x + t * dx, y: a.y + t * dy, z: a.z + t * dz });
}

// ---------- union-find ----------

class UnionFind {
  private parent: number[];
  constructor(n: number) { this.parent = Array.from({ length: n }, (_, i) => i); }
  find(x: number): number {
    while (this.parent[x] !== x) { this.parent[x] = this.parent[this.parent[x]]; x = this.parent[x]; }
    return x;
  }
  union(a: number, b: number): void {
    const ra = this.find(a); const rb = this.find(b);
    if (ra !== rb) this.parent[ra] = rb;
  }
}

// ---------- chain ordering ----------

function orderChain(segs: TaggedSegment[], snapRadiusCm: number): TaggedSegment[] {
  if (segs.length <= 1) return segs;

  const idx = new SpatialIndex(snapRadiusCm * 2);
  for (let i = 0; i < segs.length; i++) {
    idx.add(i, 1, segs[i].raw.location1);
  }

  const isStart: boolean[] = segs.map((sg) => {
    const near = idx.findNear(sg.raw.location0, snapRadiusCm);
    return near.length === 0;
  });

  const startIdx = isStart.findIndex(Boolean);
  let current = segs[startIdx >= 0 ? startIdx : 0];

  const ordered: TaggedSegment[] = [current];
  const remaining = new Map(segs.map((s, i) => [s.raw.ID, { seg: s, i }]));
  remaining.delete(current.raw.ID);

  const loc0idx = new SpatialIndex(snapRadiusCm * 2);
  for (const { seg, i } of remaining.values()) loc0idx.add(i, 0, seg.raw.location0);

  const visited = new Set<string>([current.raw.ID]);
  while (remaining.size > 0) {
    const candidates = loc0idx.findNear(current.raw.location1, snapRadiusCm)
      .filter(({ segIdx }) => !visited.has(segs[segIdx].raw.ID));
    if (candidates.length === 0) break;
    const { segIdx } = candidates[0];
    const next = segs[segIdx];
    ordered.push(next);
    remaining.delete(next.raw.ID);
    visited.add(next.raw.ID);
    current = next;
  }

  for (const { seg } of remaining.values()) ordered.push(seg);
  return ordered;
}

// ---------- chain builder ----------

export function buildChains(tagged: TaggedSegment[], snapRadiusCm: number, pipeMode = false): Chain[] {
  return withBench(
    'fn:buildChains',
    { n: tagged.length, snapRadiusCm, pipeMode },
    () => _buildChainsImpl(tagged, snapRadiusCm, pipeMode),
  );
}

function _buildChainsImpl(tagged: TaggedSegment[], snapRadiusCm: number, pipeMode: boolean): Chain[] {
  void pipeMode;
  const n = tagged.length;
  if (n === 0) return [];

  const idx = new SpatialIndex(snapRadiusCm * 2);
  for (let i = 0; i < n; i++) {
    idx.add(i, 0, tagged[i].raw.location0);
    idx.add(i, 1, tagged[i].raw.location1);
  }

  const uf = new UnionFind(n);

  for (let i = 0; i < n; i++) {
    for (const { segIdx, end } of idx.findNear(tagged[i].raw.location1, snapRadiusCm)) {
      if (segIdx !== i && end === 0) uf.union(i, segIdx);
    }
    for (const { segIdx, end } of idx.findNear(tagged[i].raw.location0, snapRadiusCm)) {
      if (segIdx !== i && end === 1) uf.union(i, segIdx);
    }
  }

  const groups = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const root = uf.find(i);
    let g = groups.get(root);
    if (!g) { g = []; groups.set(root, g); }
    g.push(i);
  }

  const chains: Chain[] = [];
  let chainId = 0;
  for (const memberIdxs of groups.values()) {
    const members = memberIdxs.map((i) => tagged[i]);
    const ordered = orderChain(members, snapRadiusCm);
    const first = ordered[0].raw;
    const last = ordered[ordered.length - 1].raw;
    const totalCm = ordered.reduce((s, t) => s + (t.raw.Length ?? 0), 0);
    const startConnected = !!first.Connected0;
    const endConnected = !!last.Connected1;
    // danglingEnds = Connected=false. Never changes after this point.
    // unresolvedEnds = Connected=true but no junction/building found. Set by resolveBuildings.
    const danglingEnds: ('start' | 'end')[] = [];
    if (!startConnected) danglingEnds.push('start');
    if (!endConnected) danglingEnds.push('end');

    const firstNonLift = ordered.find((t) => t.kind !== 'lift') ?? ordered[0];

    const mappedSegments: Segment[] = ordered.map((t) => {
      const rawIpm = t.raw.ItemsPerMinute ?? 0;
      if (t.kind === 'pipe') {
        // FRM returns IPM=0 for all pipe segments — derive from class name instead.
        const { tier, ipm } = pipeClassToCapacity(t.raw.ClassName ?? '');
        return {
          id: t.raw.ID, name: t.raw.Name, className: t.raw.ClassName,
          kind: t.kind, location0: t.raw.location0, connected0: !!t.raw.Connected0,
          location1: t.raw.location1, connected1: !!t.raw.Connected1,
          lengthCm: t.raw.Length ?? 0, capacityPerMin: ipm, tier,
        };
      }
      return {
        id: t.raw.ID,
        name: t.raw.Name,
        className: t.raw.ClassName,
        kind: t.kind,
        location0: t.raw.location0,
        connected0: !!t.raw.Connected0,
        location1: t.raw.location1,
        connected1: !!t.raw.Connected1,
        lengthCm: t.raw.Length ?? 0,
        capacityPerMin: rawIpm,
        tier: t.kind === 'belt' ? capacityToTier(rawIpm, 'belt')
            : t.kind === 'lift' ? 'lift'
            : 'unknown',
      };
    });

    const nominalIpm: number = firstNonLift.kind === 'pipe'
      ? pipeClassToCapacity(firstNonLift.raw.ClassName ?? '').ipm
      : firstNonLift.raw.ItemsPerMinute ?? 0;
    const nominalTier: string = firstNonLift.kind === 'lift' ? 'lift'
      : firstNonLift.kind === 'pipe' ? pipeClassToCapacity(firstNonLift.raw.ClassName ?? '').tier
      : capacityToTier(nominalIpm, 'belt');

    // Bottleneck = lowest-capacity non-lift segment (lifts have a separate capacity curve).
    const conveyorSegs = mappedSegments.filter((s) => s.kind === 'belt' || s.kind === 'pipe');
    let bottleneckIpm = nominalIpm;
    let bottleneckTier = nominalTier;
    if (conveyorSegs.length > 0) {
      const minSeg = conveyorSegs.reduce((a, b) => b.capacityPerMin < a.capacityPerMin ? b : a);
      bottleneckIpm = minSeg.capacityPerMin;
      bottleneckTier = minSeg.tier;
    }
    const mixedTiers = conveyorSegs.length > 0 && conveyorSegs.some((s) => s.capacityPerMin !== bottleneckIpm);

    chains.push({
      chainId: chainId++,
      segments: mappedSegments,
      segmentCount: ordered.length,
      totalLengthCm: Math.round(totalCm),
      totalLengthM: Math.round(totalCm / 100),
      capacityPerMin: nominalIpm,
      tier: nominalTier,
      bottleneckCapacityPerMin: bottleneckIpm,
      bottleneckTier,
      mixedTiers,
      startConnected,
      endConnected,
      startJunction: null,
      endJunction: null,
      startBuilding: null,
      endBuilding: null,
      danglingEnds,
      unresolvedEnds: [],
      monitors: [],
    });
  }

  chains.sort((a, b) => b.totalLengthCm - a.totalLengthCm);
  return chains;
}

// ---------- junction resolution ----------

// Annotate chain endpoints with nearby smart splitters / priority mergers and recompute
// danglingEnds. Uses a larger snap radius than belt stitching because getSplitterMerger.location
// is the building centre, not a belt port; the port-to-centre offset can be ~100–200 cm.
//
// Plain (dumb) splitters/mergers are invisible to /getSplitterMerger — chains ending at a
// plain splitter will remain in danglingEnds until resolveBuildings clears them (if the
// plain splitter happens to be close to a factory building — unlikely) or stay dangling.
export function resolveJunctions(
  chains: Chain[],
  rawJunctions: RawJunction[],
  junctionSnapCm: number,
): { chains: Chain[]; junctionNodes: JunctionNode[] } {
  return withBench(
    'fn:resolveJunctions',
    { chains: chains.length, junctions: rawJunctions.length, junctionSnapCm },
    () => _resolveJunctionsImpl(chains, rawJunctions, junctionSnapCm),
  );
}

function _resolveJunctionsImpl(
  chains: Chain[],
  rawJunctions: RawJunction[],
  junctionSnapCm: number,
): { chains: Chain[]; junctionNodes: JunctionNode[] } {
  if (rawJunctions.length === 0) return { chains, junctionNodes: [] };

  const junctionRefs: JunctionRef[] = rawJunctions.map((j) => ({
    id: j.ID,
    name: j.Name,
    type: j.Splitter ? 'smart-splitter'
        : j.PriorityMerger ? 'priority-merger'
        : j.ClassName?.includes('PipelineJunction') ? 'pipe-junction'
        : 'plain',
    location: j.location,
  }));

  const jIdx = new SpatialIndex(junctionSnapCm * 2);
  for (let i = 0; i < junctionRefs.length; i++) {
    jIdx.add(i, 0, junctionRefs[i].location);
  }

  const junctionConnections = new Map<number, Array<{ chainId: number; end: 'start' | 'end' }>>();

  const updatedChains = chains.map((chain) => {
    let startJunction: JunctionRef | null = null;
    let endJunction: JunctionRef | null = null;

    const startPt = chain.segments[0]?.location0;
    const endPt = chain.segments[chain.segments.length - 1]?.location1;

    // Only search when Connected=true — prevents false matches from overlapping/nearby belts.
    if (startPt && chain.startConnected) {
      const near = jIdx.findNear(startPt, junctionSnapCm);
      if (near.length > 0) {
        startJunction = junctionRefs[near[0].segIdx];
        const list = junctionConnections.get(near[0].segIdx) ?? [];
        list.push({ chainId: chain.chainId, end: 'start' });
        junctionConnections.set(near[0].segIdx, list);
      }
    }

    if (endPt && chain.endConnected) {
      const near = jIdx.findNear(endPt, junctionSnapCm);
      if (near.length > 0) {
        endJunction = junctionRefs[near[0].segIdx];
        const list = junctionConnections.get(near[0].segIdx) ?? [];
        list.push({ chainId: chain.chainId, end: 'end' });
        junctionConnections.set(near[0].segIdx, list);
      }
    }

    // danglingEnds is set by buildChains from Connected=false and is not recomputed here.
    return { ...chain, startJunction, endJunction };
  });

  const junctionNodes: JunctionNode[] = rawJunctions
    .map((j, i): JunctionNode | null => {
      const connections = junctionConnections.get(i);
      if (!connections || connections.length === 0) return null;
      const ref = junctionRefs[i];
      const rules: JunctionNode['rules'] = j.Splitter
        ? { left: j.Splitter.Left, center: j.Splitter.Center, right: j.Splitter.Right }
        : j.PriorityMerger
        ? { left: j.PriorityMerger.Left, center: j.PriorityMerger.Center, right: j.PriorityMerger.Right }
        : null;
      return { ...ref, connectedChainEnds: connections, rules };
    })
    .filter((j): j is JunctionNode => j !== null);

  return { chains: updatedChains, junctionNodes };
}

// ---------- building resolution ----------

// Annotate chain endpoints with the nearest factory building and recompute danglingEnds.
// Uses a generous snap radius because getFactory.location is the building centre, not a port.
// Large buildings (assemblers, refineries) can have port-to-centre offsets of 500–700 cm.
//
// A chain end is truly dangling only after all three passes (buildChains → resolveJunctions
// → resolveBuildings) leave it unresolved: Connected=false, no junction, no building.
export function resolveBuildings(
  chains: Chain[],
  buildings: Array<{ id: string; name: string; className: string; location: { x: number; y: number; z: number } }>,
  buildingSnapCm: number,
): Chain[] {
  if (buildings.length === 0) return chains;

  const bIdx = new SpatialIndex(buildingSnapCm * 2);
  for (let i = 0; i < buildings.length; i++) {
    bIdx.add(i, 0, buildings[i].location);
  }

  return chains.map((chain) => {
    let startBuilding: BuildingRef | null = null;
    let endBuilding: BuildingRef | null = null;

    const startPt = chain.segments[0]?.location0;
    const endPt = chain.segments[chain.segments.length - 1]?.location1;

    // Only search when Connected=true and no junction already resolved.
    if (startPt && chain.startConnected && !chain.startJunction) {
      const near = bIdx.findNear(startPt, buildingSnapCm);
      if (near.length > 0) {
        const b = buildings[near[0].segIdx];
        startBuilding = { id: b.id, name: b.name, className: b.className, location: b.location };
      }
    }

    if (endPt && chain.endConnected && !chain.endJunction) {
      const near = bIdx.findNear(endPt, buildingSnapCm);
      if (near.length > 0) {
        const b = buildings[near[0].segIdx];
        endBuilding = { id: b.id, name: b.name, className: b.className, location: b.location };
      }
    }

    // unresolvedEnds: Connected=true but nothing matched by either resolution pass.
    // Typical causes: inline attachment (lift/splitter/merger on belt), or snap radius too small.
    const unresolvedEnds: ('start' | 'end')[] = [];
    if (chain.startConnected && !chain.startJunction && !startBuilding) unresolvedEnds.push('start');
    if (chain.endConnected && !chain.endJunction && !endBuilding) unresolvedEnds.push('end');

    return { ...chain, startBuilding, endBuilding, unresolvedEnds };
  });
}

// ---------- monitor resolution ----------

// Match each Conveyor Throughput Monitor to the chain segment it physically sits on using
// point-to-segment distance. Belt pieces are spline curves; the straight-line chord
// underestimates the true path length on curved pieces. Empirically: straight pieces give
// distance ~0 cm, curved pieces up to ~400 cm. 400 cm threshold captures curved belts while
// leaving only orphaned monitors (removed belt, belt in a separate area) unmatched.
// Unmatched monitors (no segment within 100 cm) get chainId: null in the top-level list.
export function resolveMonitors(
  chains: Chain[],
  rawMonitors: RawThroughputMonitor[],
): { chains: Chain[]; monitors: ThroughputMonitorResult[] } {
  if (rawMonitors.length === 0) return { chains, monitors: [] };

  // Flat list: each entry maps a segment back to its chain and index.
  type SegEntry = { chain: Chain; chainIndex: number; seg: { id: string; loc0: { x: number; y: number; z: number }; loc1: { x: number; y: number; z: number } } };
  const segEntries: SegEntry[] = [];
  for (let ci = 0; ci < chains.length; ci++) {
    const chain = chains[ci];
    for (const seg of chain.segments) {
      segEntries.push({ chain, chainIndex: ci, seg: { id: seg.id, loc0: seg.location0, loc1: seg.location1 } });
    }
  }

  const topLevel: ThroughputMonitorResult[] = [];
  // Per-chain accumulator: chainIndex → monitor list
  const byChain = new Map<number, ThroughputMonitor[]>();

  for (const raw of rawMonitors) {
    let bestDist = Infinity;
    let bestEntry: SegEntry | null = null;

    for (const entry of segEntries) {
      const d = pointToSegmentDist3D(raw.location, entry.seg.loc0, entry.seg.loc1);
      if (d < bestDist) { bestDist = d; bestEntry = entry; }
    }

    const mon: ThroughputMonitor = {
      id: raw.ID,
      segmentId: bestEntry?.seg.id ?? '',
      location: raw.location,
      measuredIPM: raw.CalculatedAverage,
      confidence: raw.Confidence,
      beltClassName: raw.Belt?.ClassName ?? '',
    };

    const matched = bestEntry !== null && bestDist <= 400;
    topLevel.push({ ...mon, chainId: matched ? bestEntry!.chain.chainId : null });

    if (matched) {
      const list = byChain.get(bestEntry!.chainIndex) ?? [];
      list.push(mon);
      byChain.set(bestEntry!.chainIndex, list);
    }
  }

  const updatedChains = chains.map((c, i) => {
    const mons = byChain.get(i);
    return mons ? { ...c, monitors: mons } : c;
  });

  return { chains: updatedChains, monitors: topLevel };
}

// ---------- CLI entry point ----------

export async function beltGraph(
  cfg: Config,
  opts: {
    pipes?: boolean;
    snapRadiusCm?: number;
    junctionSnapCm?: number;
    buildingSnapCm?: number;
    danglingOnly?: boolean;
    stats?: boolean;
  } = {}
): Promise<BeltGraphResult> {
  const segmentEndpoint = opts.pipes ? '/getPipes' : '/getBelts';
  const snapRadius = opts.snapRadiusCm ?? 10;
  const junctionSnap = opts.junctionSnapCm ?? 300;
  const buildingSnap = opts.buildingSnapCm ?? 600;
  const includesLifts = !opts.pipes;

  // Belt mode: /getSplitterMerger for belt junctions (splitters/mergers).
  // Pipe mode: /getPipeJunctions for pipe junctions (all inline; endpoint matching may not resolve them).
  // The two endpoints are mutually exclusive — belt junction data is irrelevant in pipe mode.
  const junctionEndpoint = opts.pipes ? '/getPipeJunctions' : '/getSplitterMerger';

  // Fetch all sources in parallel.
  const [rawSegs, rawJunc, buildings, rawLiftsData, rawMonData] = await Promise.all([
    get(cfg, segmentEndpoint),
    get(cfg, junctionEndpoint),
    fetchFactory(cfg),
    includesLifts ? get(cfg, '/getLifts') : Promise.resolve([]),
    !opts.pipes ? get(cfg, '/getThroughputCounter') : Promise.resolve([]),
  ]) as [unknown, unknown, unknown, unknown, unknown];

  const segments: RawSegment[] = Array.isArray(rawSegs) ? rawSegs : [];
  const rawJunctions: RawJunction[] = Array.isArray(rawJunc) ? rawJunc : [];
  const factoryBuildings = Array.isArray(buildings) ? buildings : [];
  const lifts: RawSegment[] = Array.isArray(rawLiftsData) ? rawLiftsData : [];
  const rawMonitors: RawThroughputMonitor[] = Array.isArray(rawMonData) ? rawMonData : [];

  const segmentKind: 'belt' | 'pipe' = opts.pipes ? 'pipe' : 'belt';
  const tagged: TaggedSegment[] = [
    ...segments.map((raw) => ({ raw, kind: segmentKind as 'belt' | 'pipe' })),
    ...lifts.map((raw) => ({ raw, kind: 'lift' as const })),
  ];

  const chains = buildChains(tagged, snapRadius, opts.pipes);
  const { chains: junctionChains, junctionNodes } = resolveJunctions(chains, rawJunctions, junctionSnap);
  const buildingChains = resolveBuildings(junctionChains, factoryBuildings, buildingSnap);
  const { chains: resolvedChains, monitors: topLevelMonitors } = resolveMonitors(buildingChains, rawMonitors);

  const displayed = opts.danglingOnly
    ? resolvedChains.filter((c) => c.danglingEnds.length > 0)
    : resolvedChains;

  const dangling = resolvedChains.filter((c) => c.danglingEnds.length > 0);
  const unresolved = resolvedChains.filter((c) => c.unresolvedEnds.length > 0);
  const single = resolvedChains.filter((c) => c.segmentCount === 1);
  const multi = resolvedChains.filter((c) => c.segmentCount > 1);
  const longest = resolvedChains[0] ?? null;

  const tierDistribution: Record<string, number> = {};
  let mixedTierChainCount = 0;
  for (const c of resolvedChains) {
    tierDistribution[c.bottleneckTier] = (tierDistribution[c.bottleneckTier] ?? 0) + 1;
    if (c.mixedTiers) mixedTierChainCount++;
  }

  const chainOutput: Chain[] | ChainSummary[] = opts.stats
    ? displayed.map((c) => ({
        chainId: c.chainId,
        segmentCount: c.segmentCount,
        totalLengthM: c.totalLengthM,
        capacityPerMin: c.capacityPerMin,
        tier: c.tier,
        bottleneckCapacityPerMin: c.bottleneckCapacityPerMin,
        bottleneckTier: c.bottleneckTier,
        mixedTiers: c.mixedTiers,
        startConnected: c.startConnected,
        endConnected: c.endConnected,
        startJunction: c.startJunction,
        endJunction: c.endJunction,
        startBuilding: c.startBuilding,
        endBuilding: c.endBuilding,
        danglingEnds: c.danglingEnds,
        unresolvedEnds: c.unresolvedEnds,
        monitors: c.monitors,
        startLocation: c.segments[0]?.location0,
        endLocation: c.segments[c.segments.length - 1]?.location1,
      }))
    : displayed;

  return {
    endpoint: segmentEndpoint,
    includesLifts,
    snapRadiusCm: snapRadius,
    junctionSnapCm: junctionSnap,
    buildingSnapCm: buildingSnap,
    rawSegments: segments.length,
    rawLifts: lifts.length,
    rawJunctions: rawJunctions.length,
    rawBuildings: factoryBuildings.length,
    chainCount: resolvedChains.length,
    danglingChainCount: dangling.length,
    unresolvedChainCount: unresolved.length,
    junctionNodeCount: junctionNodes.length,
    singleSegmentChains: single.length,
    multiSegmentChains: multi.length,
    longestChain: longest
      ? { chainId: longest.chainId, segmentCount: longest.segmentCount, totalLengthM: longest.totalLengthM }
      : null,
    avgSegmentsPerChain: resolvedChains.length > 0
      ? Math.round((tagged.length / resolvedChains.length) * 10) / 10
      : 0,
    tierDistribution,
    mixedTierChainCount,
    rawMonitors: rawMonitors.length,
    monitoredChainCount: resolvedChains.filter((c) => c.monitors.length > 0).length,
    junctionNodes,
    monitors: topLevelMonitors,
    chains: chainOutput,
  };
}
