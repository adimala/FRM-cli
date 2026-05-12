import { get } from '../client.js';
import type { Config } from '../env.js';
import { distance3D } from '../coord.js';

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
  // Splitters, mergers, and pipe-junctions all expose a world-space BoundingBox that already
  // encompasses their belt/pipe ports (~200 cm half-extent in XY). Used to make junction snap
  // distance directly comparable with building snap distance.
  BoundingBox?: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } };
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
  tier: string;  // belts & lifts: 'Mk1'…'Mk6' (or 'Mk6+'); pipes: 'Mk1'|'Mk2'; 'unknown' otherwise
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
  location: { x: number; y: number; z: number; rotation?: number };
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

export interface FloorHoleEnd {
  end: 'start' | 'end';
  partnerChainId: number;
  partnerEnd: 'start' | 'end';
  distanceCm: number;
}

// A chain end that connects through a storage container to another chain.
// buildingId matches the startBuilding.id or endBuilding.id already resolved on this chain.
// A chain can loop back to the same container at both ends (self-loop) — that's valid topology.
export interface StoragePassthroughEnd {
  end: 'start' | 'end';
  buildingId: string;
  partnerChainId: number;
  partnerEnd: 'start' | 'end';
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
  // Lift ends matched to another lift through a conveyor floor-hole building.
  // The floor-hole itself is not in FRM data; matched by same-Z proximity (ΔZ<100cm, ΔXY<800cm).
  floorHoleEnds: FloorHoleEnd[];
  // Chain ends that connect through a storage container to another chain (topology traversal).
  storagePassthroughEnds: StoragePassthroughEnd[];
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
  floorHoleEnds: FloorHoleEnd[];
  storagePassthroughEnds: StoragePassthroughEnd[];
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
  floorHoleChainCount: number;  // chains with ≥1 floor-hole end matched to a partner
  storagePassthroughChainCount: number;  // chains with ≥1 storage container pass-through link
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

// ---------- point-to-AABB distance ----------

// Returns 0 if the point is inside the box; otherwise returns the Euclidean distance
// from the point to the nearest face of the box.
function ptToAABB(
  p: { x: number; y: number; z: number },
  box: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } },
): number {
  const dx = Math.max(box.min.x - p.x, 0, p.x - box.max.x);
  const dy = Math.max(box.min.y - p.y, 0, p.y - box.max.y);
  const dz = Math.max(box.min.z - p.z, 0, p.z - box.max.z);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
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
    // Closest-wins: at a Y-merge or dense bend, multiple seg-starts can land within snapRadius;
    // the physically-correct next link is the one closest to current.location1.
    let bestIdx = candidates[0].segIdx;
    let bestDist = distance3D(current.raw.location1, segs[bestIdx].raw.location0);
    for (let k = 1; k < candidates.length; k++) {
      const d = distance3D(current.raw.location1, segs[candidates[k].segIdx].raw.location0);
      if (d < bestDist) { bestDist = d; bestIdx = candidates[k].segIdx; }
    }
    const segIdx = bestIdx;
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
        // Lifts share the belt tier ladder (Mk1=60 … Mk6=1200) and contribute to bottleneck calc.
        tier: t.kind === 'belt' || t.kind === 'lift' ? capacityToTier(rawIpm, 'belt')
            : 'unknown',
      };
    });

    const nominalIpm: number = firstNonLift.kind === 'pipe'
      ? pipeClassToCapacity(firstNonLift.raw.ClassName ?? '').ipm
      : firstNonLift.raw.ItemsPerMinute ?? 0;
    const nominalTier: string = firstNonLift.kind === 'pipe'
      ? pipeClassToCapacity(firstNonLift.raw.ClassName ?? '').tier
      : capacityToTier(nominalIpm, 'belt');

    // Bottleneck = lowest-capacity conveyor segment. Lifts use the same belt tier ladder
    // (Mk1=60 … Mk6=1200) so a low-tier lift on a high-tier belt run is a real downgrade.
    const conveyorSegs = mappedSegments.filter((s) => s.kind === 'belt' || s.kind === 'pipe' || s.kind === 'lift');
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
      floorHoleEnds: [],
      storagePassthroughEnds: [],
      monitors: [],
    });
  }

  chains.sort((a, b) => b.totalLengthCm - a.totalLengthCm);
  return chains;
}

// ---------- junction resolution ----------

// Per-chain-end junction match distance, threaded out of resolveJunctions so that
// resolveBuildings can do cross-entity closest-wins arbitration (promote a building over a
// junction when the building is closer to the same endpoint).
// Per-end match info: AABB face-distance (primary) and AABB-centre distance (tie-break).
// Center-distance is the tiebreaker when multiple entities envelop the same point (dist=0):
// the more-specific match — smaller AABB / closer centre — wins. Large buildings (refinery
// AABB ~1000×2200×3000 cm) can swallow whole junction clusters in their footprint, so a
// junction stacked on a building must out-rank the building via the centre-distance tiebreak.
export type EndMatch = { dist: number; centerDist: number };
export type JunctionMatchDist = Map<number, { start?: EndMatch; end?: EndMatch }>;

// Annotate chain endpoints with the closest nearby junction (smart splitter, priority merger,
// plain splitter/merger, or pipe-junction). Closest-wins, using AABB distance when the
// junction has a BoundingBox (all of them do in current FRM builds) and centre distance as a
// fallback. AABB distance is directly comparable with the building AABB distance computed in
// resolveBuildings, so the same metric can be used for cross-entity arbitration.
//
// Plain (dumb) splitters/mergers ARE returned by /getSplitterMerger (despite older docs
// claiming otherwise). They resolve to type: 'plain' and are matched normally by this pass.
//
// The junctionNodes summary is no longer built here — it is derived from the final chain state
// (after resolveBuildings may have demoted some junction matches) by buildJunctionNodes.
export function resolveJunctions(
  chains: Chain[],
  rawJunctions: RawJunction[],
  junctionMarginCm: number,
): { chains: Chain[]; matchDist: JunctionMatchDist } {
  if (rawJunctions.length === 0) return { chains, matchDist: new Map() };

  const junctionRefs: JunctionRef[] = rawJunctions.map((j) => ({
    id: j.ID,
    name: j.Name,
    type: j.Splitter ? 'smart-splitter'
        : j.PriorityMerger ? 'priority-merger'
        : j.ClassName?.includes('PipelineJunction') ? 'pipe-junction'
        : 'plain',
    location: j.location,
  }));

  // Index by AABB centre (matches the resolveBuildings convention). For junctions with no
  // BoundingBox, fall back to the FRM-reported location.
  const indexed = rawJunctions.map((j, i) => {
    if (j.BoundingBox) {
      const cx = (j.BoundingBox.min.x + j.BoundingBox.max.x) / 2;
      const cy = (j.BoundingBox.min.y + j.BoundingBox.max.y) / 2;
      const cz = (j.BoundingBox.min.z + j.BoundingBox.max.z) / 2;
      const halfDiag = distance3D({ x: cx, y: cy, z: cz }, j.BoundingBox.max);
      return { idx: i, centre: { x: cx, y: cy, z: cz }, halfDiag, box: j.BoundingBox };
    }
    return { idx: i, centre: j.location, halfDiag: 0, box: undefined as undefined };
  });

  const maxHalfDiag = indexed.reduce((m, e) => Math.max(m, e.halfDiag), 0);
  const searchRadius = maxHalfDiag + junctionMarginCm;

  const jIdx = new SpatialIndex(searchRadius * 2);
  for (const e of indexed) jIdx.add(e.idx, 0, e.centre);

  function snapJunction(pt: { x: number; y: number; z: number }): { ref: JunctionRef; dist: number; centerDist: number } | null {
    const candidates = jIdx.findNear(pt, searchRadius);
    if (candidates.length === 0) return null;
    let best: { ref: JunctionRef; dist: number; centerDist: number } | null = null;
    for (const { segIdx } of candidates) {
      const e = indexed[segIdx];
      const dist = e.box ? ptToAABB(pt, e.box) : distance3D(pt, e.centre);
      if (dist > junctionMarginCm) continue;
      const centerDist = distance3D(pt, e.centre);
      // Primary: smallest AABB face-distance. Tie-break: closest AABB centre (more-specific match).
      if (!best || dist < best.dist || (dist === best.dist && centerDist < best.centerDist)) {
        best = { ref: junctionRefs[segIdx], dist, centerDist };
      }
    }
    return best;
  }

  const matchDist: JunctionMatchDist = new Map();

  const updatedChains = chains.map((chain) => {
    let startJunction: JunctionRef | null = null;
    let endJunction: JunctionRef | null = null;
    const dists: { start?: EndMatch; end?: EndMatch } = {};

    const startPt = chain.segments[0]?.location0;
    const endPt = chain.segments[chain.segments.length - 1]?.location1;

    if (startPt && chain.startConnected) {
      const m = snapJunction(startPt);
      if (m) { startJunction = m.ref; dists.start = { dist: m.dist, centerDist: m.centerDist }; }
    }
    if (endPt && chain.endConnected) {
      const m = snapJunction(endPt);
      if (m) { endJunction = m.ref; dists.end = { dist: m.dist, centerDist: m.centerDist }; }
    }

    if (dists.start !== undefined || dists.end !== undefined) matchDist.set(chain.chainId, dists);

    return { ...chain, startJunction, endJunction };
  });

  return { chains: updatedChains, matchDist };
}

// Derive junctionNodes from the final chain state (post resolveBuildings, post any other
// arbitration). This is the single source of truth for the .connectedChainEnds map — any earlier
// match that was demoted to a building will not appear here.
export function buildJunctionNodes(chains: Chain[], rawJunctions: RawJunction[]): JunctionNode[] {
  if (rawJunctions.length === 0) return [];

  const byId = new Map<string, number>();
  rawJunctions.forEach((j, i) => byId.set(j.ID, i));

  const connections = new Map<number, Array<{ chainId: number; end: 'start' | 'end' }>>();
  for (const chain of chains) {
    if (chain.startJunction) {
      const i = byId.get(chain.startJunction.id);
      if (i !== undefined) {
        const list = connections.get(i) ?? [];
        list.push({ chainId: chain.chainId, end: 'start' });
        connections.set(i, list);
      }
    }
    if (chain.endJunction) {
      const i = byId.get(chain.endJunction.id);
      if (i !== undefined) {
        const list = connections.get(i) ?? [];
        list.push({ chainId: chain.chainId, end: 'end' });
        connections.set(i, list);
      }
    }
  }

  return rawJunctions
    .map((j, i): JunctionNode | null => {
      const list = connections.get(i);
      if (!list || list.length === 0) return null;
      const ref: JunctionRef = {
        id: j.ID,
        name: j.Name,
        type: j.Splitter ? 'smart-splitter'
            : j.PriorityMerger ? 'priority-merger'
            : j.ClassName?.includes('PipelineJunction') ? 'pipe-junction'
            : 'plain',
        location: j.location,
      };
      const rules: JunctionNode['rules'] = j.Splitter
        ? { left: j.Splitter.Left, center: j.Splitter.Center, right: j.Splitter.Right }
        : j.PriorityMerger
        ? { left: j.PriorityMerger.Left, center: j.PriorityMerger.Center, right: j.PriorityMerger.Right }
        : null;
      return { ...ref, connectedChainEnds: list, rules };
    })
    .filter((j): j is JunctionNode => j !== null);
}

// ---------- building resolution ----------

type BuildingAABB = { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } };
type SnapBuilding = { id: string; name: string; className: string; location: { x: number; y: number; z: number; rotation?: number }; boundingBox?: BuildingAABB };

// A chain end is truly dangling only after all three passes (buildChains → resolveJunctions
// → resolveBuildings) leave it unresolved: Connected=false, no junction, no building.
//
// marginCm is an AABB inflation margin — a belt endpoint is considered connected to a building
// if ptToAABB(endpoint, building.BoundingBox) ≤ marginCm. Buildings without BoundingBox fall
// back to centre+margin. Typical value: 100cm (covers belt port misalignment at building edges).
//
// Cross-entity arbitration: if a chain end already has a junction match from resolveJunctions,
// this pass still runs and compares AABB distances. The closer match wins; the loser is cleared.
// Both passes now use ptToAABB so the distances are directly comparable.
export function resolveBuildings(
  chains: Chain[],
  buildings: SnapBuilding[],
  marginCm: number,
  junctionMatchDist: JunctionMatchDist = new Map(),
): Chain[] {
  if (buildings.length === 0) return chains;

  // Derive AABB centre and half-diagonal for each building.
  // AABB centre is used as the SpatialIndex key — FRM location (actor pivot) can be offset from
  // the geometric centre for large buildings like train stations, which would break the 3×3×3
  // cell search if keyed on pivot.
  const indexed = buildings.map(b => {
    if (b.boundingBox) {
      const cx = (b.boundingBox.min.x + b.boundingBox.max.x) / 2;
      const cy = (b.boundingBox.min.y + b.boundingBox.max.y) / 2;
      const cz = (b.boundingBox.min.z + b.boundingBox.max.z) / 2;
      const halfDiag = distance3D({ x: cx, y: cy, z: cz }, b.boundingBox.max);
      return { bldg: b, centre: { x: cx, y: cy, z: cz }, halfDiag };
    }
    return { bldg: b, centre: b.location, halfDiag: 0 };
  });

  const maxHalfDiag = indexed.reduce((m, e) => Math.max(m, e.halfDiag), 0);
  const searchRadius = maxHalfDiag + marginCm;

  const bIdx = new SpatialIndex(searchRadius * 2);
  for (let i = 0; i < indexed.length; i++) {
    bIdx.add(i, 0, indexed[i].centre);
  }

  function snapPoint(pt: { x: number; y: number; z: number }): { ref: BuildingRef; dist: number; centerDist: number } | null {
    const candidates = bIdx.findNear(pt, searchRadius);
    if (candidates.length === 0) return null;
    let best: { ref: BuildingRef; dist: number; centerDist: number } | null = null;
    for (const { segIdx } of candidates) {
      const { bldg, centre } = indexed[segIdx];
      const dist = bldg.boundingBox
        ? ptToAABB(pt, bldg.boundingBox)
        : distance3D(pt, bldg.location);
      if (dist > marginCm) continue;
      const centerDist = distance3D(pt, centre);
      if (!best || dist < best.dist || (dist === best.dist && centerDist < best.centerDist)) {
        best = {
          ref: { id: bldg.id, name: bldg.name, className: bldg.className, location: bldg.location },
          dist, centerDist,
        };
      }
    }
    return best;
  }

  // Cross-entity arbitration: smaller AABB face-distance wins; on AABB-distance tie, smaller
  // centre-distance wins (more-specific match). This handles the common case where a junction
  // sits inside a refinery's huge AABB (both at AABB-dist 0) — the junction's centre is much
  // closer than the refinery's, so the junction correctly wins.
  return chains.map((chain) => {
    const startPt = chain.segments[0]?.location0;
    const endPt = chain.segments[chain.segments.length - 1]?.location1;
    const juncDists = junctionMatchDist.get(chain.chainId);

    let startJunction: JunctionRef | null = chain.startJunction;
    let endJunction: JunctionRef | null = chain.endJunction;
    let startBuilding: BuildingRef | null = null;
    let endBuilding: BuildingRef | null = null;

    const buildingBeats = (b: EndMatch, j: EndMatch | undefined): boolean => {
      if (!j) return true;
      if (b.dist < j.dist) return true;
      if (b.dist > j.dist) return false;
      return b.centerDist < j.centerDist;
    };

    if (startPt && chain.startConnected) {
      const m = snapPoint(startPt);
      if (m && buildingBeats({ dist: m.dist, centerDist: m.centerDist }, juncDists?.start)) {
        startBuilding = m.ref;
        startJunction = null;
      }
    }

    if (endPt && chain.endConnected) {
      const m = snapPoint(endPt);
      if (m && buildingBeats({ dist: m.dist, centerDist: m.centerDist }, juncDists?.end)) {
        endBuilding = m.ref;
        endJunction = null;
      }
    }

    // unresolvedEnds: Connected=true but nothing matched after arbitration.
    const unresolvedEnds: ('start' | 'end')[] = [];
    if (chain.startConnected && !startJunction && !startBuilding) unresolvedEnds.push('start');
    if (chain.endConnected && !endJunction && !endBuilding) unresolvedEnds.push('end');

    return { ...chain, startJunction, endJunction, startBuilding, endBuilding, unresolvedEnds };
  });
}

// ---------- lift floor-hole passthrough ----------

// Conveyor floor-hole buildings are not in FRM data, but they physically connect two lift ends
// at the same Z level with a small horizontal offset (~400 cm observed). This pass identifies
// those pairs: both ends must be Connected=true, kind=lift, still in unresolvedEnds, ΔZ<100cm,
// ΔXY<800cm. Matched ends move from unresolvedEnds to floorHoleEnds.
export function resolveLiftPassthrough(
  chains: Chain[],
  toleranceZcm = 100,
  toleranceXYcm = 800,
): Chain[] {
  // Collect candidate endpoints: unresolved lift ends with Connected=true.
  type Candidate = {
    chainIndex: number;
    end: 'start' | 'end';
    pt: { x: number; y: number; z: number };
  };

  const candidates: Candidate[] = [];
  for (let ci = 0; ci < chains.length; ci++) {
    const chain = chains[ci];
    const firstSeg = chain.segments[0];
    const lastSeg = chain.segments[chain.segments.length - 1];

    if (
      chain.unresolvedEnds.includes('start') &&
      firstSeg?.kind === 'lift' &&
      chain.startConnected
    ) {
      candidates.push({ chainIndex: ci, end: 'start', pt: firstSeg.location0 });
    }
    if (
      chain.unresolvedEnds.includes('end') &&
      lastSeg?.kind === 'lift' &&
      chain.endConnected
    ) {
      candidates.push({ chainIndex: ci, end: 'end', pt: lastSeg.location1 });
    }
  }

  if (candidates.length < 2) return chains;

  // Greedy closest-first matching. Each candidate matched at most once.
  const matched = new Set<number>(); // index into candidates[]
  const pairs: Array<[number, number, number]> = []; // [candA, candB, distCm]

  for (let i = 0; i < candidates.length; i++) {
    if (matched.has(i)) continue;
    const a = candidates[i];
    let bestJ = -1;
    let bestDist = Infinity;

    for (let j = i + 1; j < candidates.length; j++) {
      if (matched.has(j)) continue;
      const b = candidates[j];
      // Skip same chain — a chain can't be its own floor-hole partner.
      if (a.chainIndex === b.chainIndex) continue;
      const dz = Math.abs(a.pt.z - b.pt.z);
      if (dz > toleranceZcm) continue;
      const dxy = Math.sqrt((a.pt.x - b.pt.x) ** 2 + (a.pt.y - b.pt.y) ** 2);
      if (dxy > toleranceXYcm) continue;
      const d3d = Math.sqrt(dxy ** 2 + dz ** 2);
      if (d3d < bestDist) { bestDist = d3d; bestJ = j; }
    }

    if (bestJ >= 0) {
      matched.add(i);
      matched.add(bestJ);
      pairs.push([i, bestJ, Math.round(bestDist)]);
    }
  }

  if (pairs.length === 0) return chains;

  // Apply annotations.
  const updatedChains = chains.map((c) => ({ ...c, unresolvedEnds: [...c.unresolvedEnds], floorHoleEnds: [...c.floorHoleEnds] }));

  for (const [ai, bi, distCm] of pairs) {
    const a = candidates[ai];
    const b = candidates[bi];
    const chainA = updatedChains[a.chainIndex];
    const chainB = updatedChains[b.chainIndex];

    chainA.floorHoleEnds.push({ end: a.end, partnerChainId: chainB.chainId, partnerEnd: b.end, distanceCm: distCm });
    chainA.unresolvedEnds = chainA.unresolvedEnds.filter((e) => e !== a.end);

    chainB.floorHoleEnds.push({ end: b.end, partnerChainId: chainA.chainId, partnerEnd: a.end, distanceCm: distCm });
    chainB.unresolvedEnds = chainB.unresolvedEnds.filter((e) => e !== b.end);
  }

  return updatedChains;
}

// ---------- storage container pass-through ----------

// Storage containers can pass items from one belt chain to another (Mk1: 1-in/1-out,
// Mk2: 2-in/2-out). This pass links chain-ends that already resolved to the same
// storage container building via resolveBuildings, recording them as pass-through partners.
// Personal lockers and integrated storage have no external belts and are excluded.
const STORAGE_PASSTHROUGH_CLASSES = new Set([
  'Build_StorageContainerMk1_C',
  'Build_StorageContainerMk2_C',
  'Build_CentralStorage_C',
]);

export function resolveStoragePassthrough(chains: Chain[]): Chain[] {
  type Entry = {
    chainIndex: number;
    end: 'start' | 'end';
    endPos: { x: number; y: number; z: number };
    containerLoc: { x: number; y: number; z: number; rotation?: number };
  };

  // Map buildingId → entries for all storage-class buildings.
  const byBuilding = new Map<string, Entry[]>();

  for (let i = 0; i < chains.length; i++) {
    const chain = chains[i];
    const firstPt = chain.segments[0]?.location0;
    const lastPt = chain.segments[chain.segments.length - 1]?.location1;

    if (chain.startBuilding && STORAGE_PASSTHROUGH_CLASSES.has(chain.startBuilding.className) && firstPt) {
      const list = byBuilding.get(chain.startBuilding.id) ?? [];
      list.push({ chainIndex: i, end: 'start', endPos: firstPt, containerLoc: chain.startBuilding.location });
      byBuilding.set(chain.startBuilding.id, list);
    }
    if (chain.endBuilding && STORAGE_PASSTHROUGH_CLASSES.has(chain.endBuilding.className) && lastPt) {
      const list = byBuilding.get(chain.endBuilding.id) ?? [];
      list.push({ chainIndex: i, end: 'end', endPos: lastPt, containerLoc: chain.endBuilding.location });
      byBuilding.set(chain.endBuilding.id, list);
    }
  }

  const updatedChains = chains.map((c) => ({
    ...c,
    storagePassthroughEnds: [...c.storagePassthroughEnds],
  }));

  for (const [buildingId, entries] of byBuilding) {
    if (entries.length < 2) continue;

    // Determine which face each endpoint is on using the container's length axis.
    // Storage containers are long in their local Y direction (bbox_y=1100cm for Mk1/Mk2).
    // At FRM rotation θ (compass degrees: 0=North, 90=East) the length axis in world space is
    // (sin(θ_rad), cos(θ_rad)) — North-South at θ=0, East-West at θ=90.
    // Sign of the projection onto this axis tells us which of the two end faces the belt connects to.
    // Endpoints with OPPOSITE signs are on opposite faces and can pass through.
    const θ = (entries[0].containerLoc.rotation ?? 0) * (Math.PI / 180);
    const axisX = Math.sin(θ);
    const axisY = Math.cos(θ);
    const cx = entries[0].containerLoc.x;
    const cy = entries[0].containerLoc.y;

    const withFace = entries.map((e) => {
      const proj = (e.endPos.x - cx) * axisX + (e.endPos.y - cy) * axisY;
      return { ...e, faceSign: Math.sign(proj) };  // +1 or -1; 0 = ambiguous (endpoint at center)
    });

    // A container is a shared inventory: any item that enters from any port mixes into one pool,
    // and any output port draws from that same pool. This makes the container a full intersection —
    // once the container has chain-ends on BOTH faces (i.e. it's active as both a receiver and
    // a supplier), ALL connected chains are reachable from ALL others, including same-face ones
    // (e.g. two output ports on the same face both draw from the same source).
    // A container where all chain-ends are on one face only is a terminal (pure input or pure
    // output): no pass-through links are created.
    const hasBothFaces = withFace.some((e) => e.faceSign === 1) && withFace.some((e) => e.faceSign === -1);
    if (!hasBothFaces) continue;

    for (const entry of withFace) {
      const chain = updatedChains[entry.chainIndex];
      for (const partner of withFace) {
        // A chain can loop back to the same container at both ends — skip only exact duplicates.
        if (partner.chainIndex === entry.chainIndex && partner.end === entry.end) continue;
        chain.storagePassthroughEnds.push({
          end: entry.end,
          buildingId,
          partnerChainId: updatedChains[partner.chainIndex].chainId,
          partnerEnd: partner.end,
        });
      }
    }
  }

  return updatedChains;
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
  // Both junction and building snap are now AABB-margins (distance to the AABB face) and use
  // the same metric, so closest-wins arbitration between them is well-defined. Defaults of
  // 100 cm tolerate normal port misalignment without admitting nearby-but-unconnected entities.
  // Junction default was 500 cm pre-AABB (it was distance-to-centre); 100 cm is the equivalent
  // tightness now that the AABB extent already encodes port reach.
  const junctionSnap = opts.junctionSnapCm ?? 100;
  const buildingSnap = opts.buildingSnapCm ?? 100;
  const includesLifts = !opts.pipes;

  // Belt mode: /getSplitterMerger for belt junctions (splitters/mergers).
  // Pipe mode: /getPipeJunctions for pipe junctions (all inline; endpoint matching may not resolve them).
  // The two endpoints are mutually exclusive — belt junction data is irrelevant in pipe mode.
  const junctionEndpoint = opts.pipes ? '/getPipeJunctions' : '/getSplitterMerger';

  // Fetch all sources in parallel.
  const [rawSegs, rawJunc, buildings, rawLiftsData, rawMonData,
         rawSinks, rawExtractors, rawGenerators, rawTrainStations, rawTruckStations, rawDroneStations,
         rawStorage, rawHubTerminals, rawPortals] = await Promise.all([
    get(cfg, segmentEndpoint),
    get(cfg, junctionEndpoint),
    get(cfg, '/getFactory'),  // raw — preserves BoundingBox; fetchFactory() would drop it
    includesLifts ? get(cfg, '/getLifts') : Promise.resolve([]),
    !opts.pipes ? get(cfg, '/getThroughputCounter') : Promise.resolve([]),
    !opts.pipes ? get(cfg, '/getResourceSinkBuilding') : Promise.resolve([]),
    !opts.pipes ? get(cfg, '/getExtractor') : Promise.resolve([]),
    !opts.pipes ? get(cfg, '/getGenerators') : Promise.resolve([]),
    !opts.pipes ? get(cfg, '/getTrainStation') : Promise.resolve([]),
    !opts.pipes ? get(cfg, '/getTruckStation') : Promise.resolve([]),
    !opts.pipes ? get(cfg, '/getDroneStation') : Promise.resolve([]),
    !opts.pipes ? get(cfg, '/getStorageInv') : Promise.resolve([]),
    !opts.pipes ? get(cfg, '/getHUBTerminal') : Promise.resolve([]),
    !opts.pipes ? get(cfg, '/getPortal') : Promise.resolve([]),
  ]) as [unknown, unknown, unknown, unknown, unknown, unknown, unknown, unknown, unknown, unknown, unknown, unknown, unknown, unknown];

  const segments: RawSegment[] = Array.isArray(rawSegs) ? rawSegs : [];
  const rawJunctions: RawJunction[] = Array.isArray(rawJunc) ? rawJunc : [];
  const factoryBuildings: any[] = Array.isArray(buildings) ? buildings : [];
  const lifts: RawSegment[] = Array.isArray(rawLiftsData) ? rawLiftsData : [];
  const rawMonitors: RawThroughputMonitor[] = Array.isArray(rawMonData) ? rawMonData : [];

  // Normalise all belt-terminating building sources into a uniform shape for resolveBuildings.
  // All FRM endpoints return BoundingBox as a world-space AABB — capture it so resolveBuildings
  // can do accurate point-to-AABB distance matching instead of centre+radius.
  function normBldg(arr: unknown[]): SnapBuilding[] {
    return (arr as any[]).filter(b => b.location).map(b => ({
      id: b.ID ?? b.id ?? '',
      name: b.Name ?? b.name ?? '',
      className: b.ClassName ?? b.className ?? '',
      location: b.location,
      boundingBox: b.BoundingBox ?? b.boundingBox ?? undefined,
    }));
  }
  const allBuildings: SnapBuilding[] = [
    ...normBldg(factoryBuildings),
    ...normBldg(Array.isArray(rawSinks) ? rawSinks : []),
    ...normBldg(Array.isArray(rawExtractors) ? rawExtractors : []),
    ...normBldg(Array.isArray(rawGenerators) ? rawGenerators : []),
    ...normBldg(Array.isArray(rawTrainStations) ? rawTrainStations : []),
    ...normBldg(Array.isArray(rawTruckStations) ? rawTruckStations : []),
    ...normBldg(Array.isArray(rawDroneStations) ? rawDroneStations : []),
    ...normBldg(Array.isArray(rawStorage) ? rawStorage : []),
    ...normBldg(Array.isArray(rawHubTerminals) ? rawHubTerminals : []),
    ...normBldg(Array.isArray(rawPortals) ? rawPortals : []),
  ];

  const segmentKind: 'belt' | 'pipe' = opts.pipes ? 'pipe' : 'belt';
  const tagged: TaggedSegment[] = [
    ...segments.map((raw) => ({ raw, kind: segmentKind as 'belt' | 'pipe' })),
    ...lifts.map((raw) => ({ raw, kind: 'lift' as const })),
  ];

  const chains = buildChains(tagged, snapRadius, opts.pipes);
  const { chains: junctionChains, matchDist } = resolveJunctions(chains, rawJunctions, junctionSnap);
  // resolveBuildings does cross-entity arbitration: building wins over junction when AABB
  // distance is lower or equal. matchDist threads the junction distances through for comparison.
  const buildingChains = resolveBuildings(junctionChains, allBuildings, buildingSnap, matchDist);
  const storageChains = resolveStoragePassthrough(buildingChains);
  const liftChains = includesLifts ? resolveLiftPassthrough(storageChains) : storageChains;
  const { chains: resolvedChains, monitors: topLevelMonitors } = resolveMonitors(liftChains, rawMonitors);
  // junctionNodes derived from the FINAL chain state — any junction match demoted to a building
  // by cross-entity arbitration is correctly absent here.
  const junctionNodes = buildJunctionNodes(resolvedChains, rawJunctions);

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
        floorHoleEnds: c.floorHoleEnds,
        storagePassthroughEnds: c.storagePassthroughEnds,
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
    floorHoleChainCount: resolvedChains.filter((c) => c.floorHoleEnds.length > 0).length,
    storagePassthroughChainCount: resolvedChains.filter((c) => c.storagePassthroughEnds.length > 0).length,
    junctionNodes,
    monitors: topLevelMonitors,
    chains: chainOutput,
  };
}
