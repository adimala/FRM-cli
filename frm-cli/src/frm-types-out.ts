// Output shapes for frm CLI wrappers (post-transform, camelCase).
// Each interface documents what the corresponding `frm <command>` emits on stdout
// in JSON mode. Distinct from frm-types.ts which holds raw FRM API input shapes.
//
// Pass-through commands that re-emit raw PascalCase API data use types from
// frm-types.ts directly: frm power → FrmPowerCircuit[], frm trains → FrmTrain[],
// frm players → FrmPlayer[], frm markers → FrmMapMarker[].

import type { FrmLocation, FrmInventorySlot, FrmBuildingFlowItem } from './frm-types.js';

// ─── frm factory ─────────────────────────────────────────────────────────────
// Also used internally by frm input-check and frm output-check.

export interface FrmFactoryOut {
  id: string;
  name: string;
  className: string;
  recipe: string;
  recipeClassName: string;
  isProducing: boolean;
  isPaused: boolean;
  isConfigured: boolean;
  productivity: number;
  manuSpeed: number;
  powerShards: number;
  somersloops: number;
  powerConsumed: number | undefined;
  location: FrmLocation;
  production: FrmBuildingFlowItem[];
  ingredients: FrmBuildingFlowItem[];
  inputInventory: FrmInventorySlot[];
  outputInventory: FrmInventorySlot[];
}

// ─── frm prod ────────────────────────────────────────────────────────────────

export interface FrmProdOut {
  name: string;
  className: string;
  type: string | undefined;
  prodPerMin: number;
  prodPercent: number;
  consPercent: number;
  currentProd: number;
  maxProd: number;
  currentConsumed: number;
  maxConsumed: number;
}

// ─── frm generators ──────────────────────────────────────────────────────────

export interface FrmGeneratorOut {
  id: string;
  name: string;
  className: string;
  fuelResource: string | undefined;
  loadPercentage: number;
  isFullSpeed: boolean | undefined;
  canStart: boolean | undefined;
  powerProductionPotential: number | undefined;
  productionCapacity: number | undefined;
  currentPotential: number | undefined;
  fuelAmount: number | undefined;
  fuelInventory: FrmInventorySlot[] | undefined;
  supplement: unknown;
  wasteInventory: FrmInventorySlot[] | undefined;
  nuclearWarning: string | undefined;
  location: FrmLocation;
}

// ─── frm throughput ──────────────────────────────────────────────────────────

export interface FrmThroughputOut {
  name: string;
  className: string;
  beltName: string | undefined;
  beltClass: string | undefined;
  beltMaxPerMin: number;
  measuredPerMin: number;
  /** Measured / rated capacity. 1.0 = fully utilized. */
  saturation: number;
  /** FRM's 0–1 reliability score for the measurement window. */
  confidence: number;
  location: FrmLocation;
}

// ─── frm status ──────────────────────────────────────────────────────────────

export interface FrmStatusCircuit {
  circuit: number;
  production: number;
  consumed: number;
  capacity: number;
  maxConsumed: number;
  batteryPercent: number | undefined;
  batteryCapacity: number | undefined;
  headroomMW: number;
  fuseRisk: boolean;
}

export interface FrmStatusStarvedItem {
  name: string;
  consPercent: number;
  currentConsumed: number;
  maxConsumed: number;
}

export interface FrmStatusTrainEntry {
  name: string;
  status: string;
  selfDriving: string;
  derailed: boolean;
  station: string;
  payloadMass: number | undefined;
  maxPayloadMass: number | undefined;
}

export interface FrmStatusPlayerEntry {
  name: string;
  hp: number | undefined;
  location: FrmLocation | undefined;
}

export interface FrmStatusOut {
  timestamp: string;
  fetchErrors?: string[];
  power: {
    totalProductionMW: number;
    totalConsumedMW: number;
    totalCapacityMW: number;
    headroomMW: number;
    circuits: FrmStatusCircuit[];
  };
  production: {
    itemsTracked: number;
    starvedTop10: FrmStatusStarvedItem[];
  };
  machines: {
    total: number;
    idle: number;
    idleByRecipe: Record<string, number>;
  };
  generators: {
    total: number;
    idle: number;
  };
  trains: {
    total: number;
    derailed: number;
    list: FrmStatusTrainEntry[];
  };
  players: {
    total: number;
    online: number;
    onlineList: FrmStatusPlayerEntry[];
  };
  alerts: string[];
}

// ─── frm bottlenecks ─────────────────────────────────────────────────────────

export type FrmBottleneckStatus = 'producer-starved' | 'producer-capped' | 'distribution-issue';

export interface FrmBottleneckItem {
  item: string;
  className: string;
  consPercent: number;
  currentConsumed: number;
  maxConsumed: number;
  prodPercent: number;
  currentProd: number;
  maxProd: number;
  status: FrmBottleneckStatus;
  recommendation: string;
}

export interface FrmSaturatedBelt {
  beltName: string | undefined;
  beltMaxPerMin: number;
  measuredPerMin: number;
  saturation: number;
  confidence: number;
  location: FrmLocation | undefined;
}

export interface FrmBottlenecksOut {
  threshold: number;
  summary: {
    totalStarved: number;
    producerStarved: number;
    producerCapped: number;
    distributionIssue: number;
    saturatedBeltCount: number;
  };
  starvedItems: FrmBottleneckItem[];
  saturatedBelts: FrmSaturatedBelt[];
}

// ─── frm signals ─────────────────────────────────────────────────────────────

export interface FrmSignalOut {
  id: string;
  name: string;
  className: string | undefined;
  aspect: string;
  blockValid: string;
  location: FrmLocation;
}

// ─── frm splitters ───────────────────────────────────────────────────────────

/** Routing rules for a smart splitter (item ClassNames per output). */
export interface FrmSplitterRules {
  left: string[];
  center: string[];
  right: string[];
}

/** Priority rules for a priority merger (lower number = higher priority). */
export interface FrmMergerRules {
  left: number;
  center: number;
  right: number;
}

export interface FrmSplitterOut {
  name: string;
  className: string;
  /** 'smart-splitter' | 'priority-merger' | 'plain' */
  type: 'smart-splitter' | 'priority-merger' | 'plain';
  /** true for smart-splitter and priority-merger — rules are the configurable failure points. */
  suspect: boolean;
  location: FrmLocation;
  /** Non-null for smart-splitter and priority-merger; shape differs by type. */
  rules: FrmSplitterRules | FrmMergerRules | null;
  /** Distance in meters from the --near target building. Only present when --near is used. */
  distanceM?: number;
}

// ─── frm lifts ───────────────────────────────────────────────────────────────

export interface FrmLiftOut {
  id: string;
  name: string;
  className: string;
  lengthM: number;
  itemsPerMin: number;
  /** Belt tier equivalent: 'Mk1'–'Mk6', 'Mk6+', or 'Mk<n>-' for between-tier values. */
  tier: string;
  connectedBottom: boolean;
  connectedTop: boolean;
  /** true only when both ends are connected. */
  connected: boolean;
  location0: FrmLocation;
  location1: FrmLocation;
}

// ─── frm artifacts ───────────────────────────────────────────────────────────

export interface FrmArtifactOut {
  id: string;
  name: string;
  className: string;
  /** Derived from Name: 'sphere' (Mercer Sphere), 'sloop' (Somersloop), or 'unknown'. */
  type: 'sphere' | 'sloop' | 'unknown';
  location: FrmLocation;
}

// ─── frm slugs ───────────────────────────────────────────────────────────────

export interface FrmSlugOut {
  id: string;
  name: string;
  className: string;
  color: 'blue' | 'yellow' | 'purple' | 'unknown';
  /** Power shards yielded if collected: blue=1, yellow=2, purple=5, unknown=0. */
  shards: 0 | 1 | 2 | 5;
  location: FrmLocation;
}

// ─── frm research-trees ──────────────────────────────────────────────────────

export interface FrmResearchNodeOut {
  id: string;
  name: string;
  category: string | undefined;
  state: string;
  techTier: number | undefined;
  timeToComplete: number | undefined;
  cost: Array<{
    name: string;
    className: string;
    /** Amount already donated. */
    donated: number;
    /** Amount required to complete. */
    required: number;
  }>;
}

export interface FrmResearchTreeOut {
  name: string;
  nodes: FrmResearchNodeOut[];
}

// ─── Shared geometry ──────────────────────────────────────────────────────────
// Returned by the coord.ts bbox() helper and embedded in factory-map cluster data.

export interface FrmBBoxResult {
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
  center: { x: number; y: number; z: number };
  size: { x: number; y: number; z: number };
  count: number;
}

// ─── frm sink ────────────────────────────────────────────────────────────────

export interface FrmSinkOut {
  coupons: number;
  /** Percentage progress toward the next coupon (0–100). */
  percentToNext: number;
  pointsTotal: number;
  pointsToNextCoupon: number;
  /** Last 10 throughput measurement ticks from FRM. */
  recentTicks: number[];
}

// ─── frm factory-map ─────────────────────────────────────────────────────────
// `frm factory-map` — clusters all factory buildings via DBSCAN into named zones
// and writes a cache file. Output mirrors the FactoryMap / FactoryMapCluster shape
// in commands/factoryMap.ts (those interfaces are aliases of these types).

export interface FrmFactoryMapTrainStation {
  id: string;
  name: string;
  location: { x: number; y: number; z?: number };
  loadingPlatforms: number;
  unloadingPlatforms: number;
  activeItems: string[];
}

export interface FrmFactoryMapDroneStation {
  id: string;
  name: string;
  location: { x: number; y: number; z?: number };
  pairedStation: string;
  outboundItems: string[];
  inboundItems: string[];
}

export interface FrmFactoryMapStorageEntry {
  id: string;
  name: string;
  location: { x: number; y: number; z?: number };
  items: Array<{ item: string; amount: number }>;
}

export interface FrmFactoryMapClusterOut {
  id: string;
  label: string;
  memberIds: string[];
  /** Bounding box of all member buildings. Non-null (always populated at construction). */
  bbox: FrmBBoxResult;
  zRange: { min: number; max: number; span: number };
  buildingClasses: Record<string, number>;
  power: {
    consumedMW: number;
    maxMW: number;
    circuits: number[];
    generation: { producedMW: number; capacityMW: number } | null;
  };
  overclock: { boostedCount: number; sloopedCount: number; avgClock: number; maxClock: number };
  health: { total: number; idle: number; idlePct: number; starvedRecipes: string[] };
  quadrant: string;
  stories: {
    count: number;
    floors: Array<{ z: number; buildings: number; dominantOutputs: string[] }>;
  };
  recipeFlow: {
    inputs: Array<{ item: string; theoreticalPerMin: number }>;
    intermediates: Array<{ item: string; producedPerMin: number; consumedPerMin: number }>;
    outputs: Array<{ item: string; theoreticalPerMin: number }>;
  };
  ports: {
    trainStations: FrmFactoryMapTrainStation[];
    droneStations: FrmFactoryMapDroneStation[];
  };
  storage: FrmFactoryMapStorageEntry[];
  nearestLandmark: { name: string; kind: string; distance: number } | null;
  productionLineCount: number;
}

export interface FrmFactoryMapOut {
  schemaVersion: number;
  generatedAt: string;
  radius: number;
  autoRadius: boolean;
  inputBuildings: number;
  totalBuildings: number;
  noiseBuildings: number;
  clusters: FrmFactoryMapClusterOut[];
}

// ─── frm factory-zone ─────────────────────────────────────────────────────────
// `frm factory-zone <id|label>` — live drill-in for one cluster from the map cache.

export interface FrmFactoryZoneThroughputItem {
  item: string;
  theoreticalPerMin: number;
  currentPerMin: number;
  utilizationPct: number;
}

export interface FrmFactoryZoneIntermediateItem extends FrmFactoryZoneThroughputItem {
  consumedPerMin: number;
  netPerMin: number;
}

export interface FrmFactoryZoneOut {
  cluster: { id: string; label: string; members: number };
  bbox: FrmBBoxResult | null;
  nearestLandmark: { name: string; kind: string; distance: number } | null;
  /** Human-readable age of the factory-map cache (e.g. "5m ago"). */
  cacheAge: string;
  live: {
    buildings: number;
    producing: number;
    idle: number;
    power: { consumedMW: number; maxMW: number };
    generation: {
      producedMW: number;
      capacityMW: number;
      generatorCount: number;
      idle: number;
    } | null;
    throughput: {
      inputs: FrmFactoryZoneThroughputItem[];
      intermediates: FrmFactoryZoneIntermediateItem[];
      outputs: FrmFactoryZoneThroughputItem[];
    };
    starved: Array<{
      buildingId: string;
      recipe: string;
      ingredient: string;
      consPercent: number;
    }>;
  };
}

// ─── frm coord <op> ──────────────────────────────────────────────────────────
// `frm coord <op>` — geometry and player-location utilities.
// Each sub-op returns a distinct shape; the dispatch function is not annotated
// with a single return type. These interfaces serve as per-op documentation.

/** Shared point used across coord outputs. */
export interface FrmCoordPoint {
  x: number;
  y: number;
  z?: number;
}

/** frm coord distance */
export interface FrmCoordDistanceOut {
  distance: number;
  a: FrmCoordPoint;
  b: FrmCoordPoint;
  mode: '2d' | '3d';
}

/** One item in frm coord nearest results. Includes all fields from the input row plus distance. */
export interface FrmCoordNearestItem {
  x: number;
  y: number;
  z?: number;
  name?: string;
  id?: string;
  /** Original input row (pass-through). */
  raw: unknown;
  distance: number;
}

/** frm coord nearest */
export interface FrmCoordNearestOut {
  reference: FrmCoordPoint;
  mode: '2d' | '3d';
  /** Total items in the piped input before slicing to top-N. */
  count: number;
  results: FrmCoordNearestItem[];
}

/** frm coord nearest-landmark */
export interface FrmCoordNearestLandmarkOut {
  reference: FrmCoordPoint;
  mode: '2d' | '3d';
  results: Array<{
    name: string;
    kind: string;
    location: FrmCoordPoint;
    distance: number;
  }>;
  /** Only present when no landmarks are available on this server. */
  note?: string;
}

/** frm coord bbox — returns FrmBBoxResult or null when input is empty. */
export type FrmCoordBBoxOut = FrmBBoxResult | null;

/** frm coord inside */
export interface FrmCoordInsideOut {
  point: FrmCoordPoint;
  bbox: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    minZ?: number;
    maxZ?: number;
  };
  inside: boolean;
}

/** One cluster entry in frm coord cluster output. */
export interface FrmCoordClusterEntry {
  count: number;
  center: FrmCoordPoint;
  spanX: number | undefined;
  spanY: number | undefined;
  sampleNames: string[];
}

/** frm coord cluster */
export interface FrmCoordClusterOut {
  radius: number;
  mode: '2d' | '3d';
  inputCount: number;
  clusterCount: number;
  clusters: FrmCoordClusterEntry[];
}

/** frm coord to-map */
export interface FrmCoordToMapOut {
  input_cm: FrmCoordPoint;
  output_m: FrmCoordPoint;
}

/** frm coord from-map */
export interface FrmCoordFromMapOut {
  input_m: FrmCoordPoint;
  output_cm: FrmCoordPoint;
}

/** frm coord me / frm coord player */
export interface FrmCoordPlayerOut {
  name: string;
  location: FrmCoordPoint;
}

/** frm coord biome */
export interface FrmCoordBiomeOut {
  x: number;
  y: number;
  /** Biome name, or null when the point falls outside all named cells. */
  biome: string | null;
  cell: { biomeX: number; biomeY: number };
  /** Approximate bounding box of the ~512 m × 512 m grid cell in UE cm. */
  cellBounds: { minX: number; maxX: number; minY: number; maxY: number };
}

// ─── frm hypertube <op> ───────────────────────────────────────────────────────
// `frm hypertube <op>` — hypertube cannon planner.
// Five sub-ops, each with its own return shape.

/** frm hypertube distance */
export interface FrmHypertubeDistanceOut {
  entrances: number;
  angle_deg: number;
  velocity_mps: number;
  velocity_kmh: number;
  distance_m: number;
  formula: string;
}

/** frm hypertube entrances — null entrances + note when target is unreachable. */
export interface FrmHypertubeEntrancesOut {
  target_distance_m: number;
  angle_deg: number;
  entrances: number | null;
  achieved_m?: number;
  overshoot_m?: number;
  velocity_kmh?: number;
  note?: string;
}

/** frm hypertube velocity */
export interface FrmHypertubeVelocityOut {
  entrances: number;
  velocity_mps: number;
  velocity_kmh: number;
  compare_walking_kmh: number;
  compare_jetpack_kmh: number;
}

/** frm hypertube angle */
export interface FrmHypertubeAngleOut {
  entrances: number;
  target_distance_m: number;
  velocity_kmh: number;
  /** null when unreachable at this entrance count. */
  low_arc_deg: number | null;
  high_arc_deg: number | null;
  note: string;
}

/** Resolved reference point (player, coord, or zone) in hypertube plan. */
export interface FrmHypertubeRef {
  ref: string;
  coord: FrmCoordPoint;
  kind: 'coord' | 'player' | 'zone';
}

/** frm hypertube plan */
export interface FrmHypertubePlanOut {
  from: FrmHypertubeRef;
  to: FrmHypertubeRef;
  horizontal_m: number;
  elevation_delta_m: number;
  entrances: number | null;
  angle_deg: number | null;
  heading_deg: number | null;
  warnings: string[];
  pinged: boolean;
}

// ─── frm trains-health ───────────────────────────────────────────────────────

export interface FrmTrainsHealthSignal {
  id: string;
  name: string;
  aspect: string;
  blockValid: string;
  location: FrmLocation;
}

export interface FrmTrainsHealthEntry {
  id: string;
  name: string;
  status: string;
  derailed: boolean;
  pendingDerail: boolean;
  selfDriving: string;
  docking: string | undefined;
  path: string;
  forwardSpeed: number;
  throttlePercent: number;
  station: string;
  timetableNext: string | undefined;
  location: FrmLocation;
  issues: string[];
  nearestSignals: Array<FrmTrainsHealthSignal & { distanceCm: number }>;
}

export interface FrmTrainsHealthOut {
  summary: {
    totalTrains: number;
    problemTrains: number;
    derailedOrPending: number;
    idle: number;
    pathErrors: number;
    totalSignals: number;
    nonProceedAspects: number;
    invalidBlocks: number;
  };
  problemTrains: FrmTrainsHealthEntry[];
  /** Up to 10 signals with an invalid block state. */
  invalidBlocks: FrmTrainsHealthSignal[];
}

// ─── frm input-check ─────────────────────────────────────────────────────────

export interface FrmInputCheckMachine {
  id: string;
  recipe: string;
  productivity: number;
  manuSpeed: number;
  isProducing: boolean;
  /** Ingredient slots with no corresponding input inventory slot (belt not connected). */
  missing: string[];
  /** Input slots that exist but are completely empty. */
  empty: string[];
  /** Input slots below 10% capacity. */
  low: string[];
  /** Input slots at or above 99% capacity (potential output backup feeding back). */
  full: string[];
  diagnosis: string;
  location: FrmLocation;
}

export interface FrmInputCheckOut {
  threshold: number;
  total: number;
  starved: number;
  machines: FrmInputCheckMachine[];
}

// ─── frm output-check ────────────────────────────────────────────────────────

export interface FrmOutputSlot {
  name: string;
  className?: string;
  amount: number;
  maxAmount: number;
  /** 0–100 percent full. */
  percent: number;
  resourceForm: 'liquid' | 'solid';
}

export interface FrmOutputCheckMachine {
  id: string;
  recipe: string;
  productivity: number;
  manuSpeed: number;
  hasLiquidOutput: boolean;
  /** Output slots at ≥99% capacity. */
  full: FrmOutputSlot[];
  /** Output slots at ≥90% but <99% capacity. */
  nearFull: FrmOutputSlot[];
  diagnosis: string;
  location: FrmLocation;
}

export interface FrmOutputCheckOut {
  threshold: number;
  liquidOnly: boolean;
  total: number;
  flagged: number;
  machines: FrmOutputCheckMachine[];
}

// ─── frm zone-graph ──────────────────────────────────────────────────────────
// `frm zone-graph` — builds an inter-zone connectivity graph from drone station
// pairs (soft edges) and cross-zone belt chains (hard edges).

export interface FrmZoneDroneEdge {
  type: 'drone';
  /** Lexicographically smaller zone ID. */
  zoneAId: string;
  /** Lexicographically larger zone ID. */
  zoneBId: string;
  stationA: { id: string; name: string; outboundItems: string[]; inboundItems: string[] };
  stationB: { id: string; name: string; outboundItems: string[]; inboundItems: string[] } | null;
}

export interface FrmZoneBeltEdgeChain {
  chainId: number;
  capacityPerMin: number;
  tier: string;
}

export interface FrmZoneBeltEdge {
  type: 'belt';
  fromZoneId: string;
  toZoneId: string;
  chainCount: number;
  totalCapacityPerMin: number;
  chains: FrmZoneBeltEdgeChain[];
}

export type FrmZoneEdge = FrmZoneDroneEdge | FrmZoneBeltEdge;

export interface FrmZoneGraphOut {
  /** Human-readable age of the factory-map cache, e.g. "5m ago". */
  factoryMapAge: string;
  zoneCount: number;
  droneEdgeCount: number;
  beltEdgeCount: number;
  /** Drone stations whose paired station's zone could not be determined. */
  unresolvedDroneStations: Array<{
    id: string;
    name: string;
    pairedStation: string;
    zoneId: string | null;
  }>;
  edges: FrmZoneEdge[];
}
