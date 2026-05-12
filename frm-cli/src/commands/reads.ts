import { get } from '../client.js';
import type { Config } from '../env.js';
import { distance3D } from '../coord.js';
import type {
  FrmProdStat, FrmBuilding, FrmGenerator, FrmSignal,
  FrmSplitterMerger, FrmThroughputCounter, FrmArtifact,
  FrmPowerSlug, FrmResearchTree, FrmLift, FrmMapMarker, FrmResourceSink,
} from '../frm-types.js';
import type {
  FrmFactoryOut, FrmProdOut, FrmGeneratorOut, FrmThroughputOut,
  FrmSignalOut, FrmSplitterOut, FrmLiftOut,
  FrmArtifactOut, FrmSlugOut, FrmResearchTreeOut, FrmSinkOut,
} from '../frm-types-out.js';

export const power = (cfg: Config) => get(cfg, '/getPower');

export async function prod(cfg: Config, opts: { starved?: boolean; threshold?: number; item?: string; top?: number }): Promise<FrmProdOut[]> {
  const data = await get<FrmProdStat[]>(cfg, '/getProdStats');
  let items = data.map((r) => ({
    name: r.Name,
    className: r.ClassName,
    type: r.Type,
    prodPerMin: r.ProdPerMin,
    prodPercent: r.ProdPercent,
    consPercent: r.ConsPercent,
    currentProd: r.CurrentProd,
    maxProd: r.MaxProd,
    currentConsumed: r.CurrentConsumed,
    maxConsumed: r.MaxConsumed,
  }));
  if (opts.item) {
    const q = opts.item.toLowerCase();
    items = items.filter((i) => i.name.toLowerCase().includes(q) || i.className.toLowerCase().includes(q));
  }
  if (opts.starved) {
    const t = opts.threshold ?? 90;
    items = items.filter((i) => i.consPercent < t && i.maxConsumed > 0);
  }
  items.sort((a, b) => (a.consPercent ?? 0) - (b.consPercent ?? 0));
  if (opts.top) items = items.slice(0, opts.top);
  return items;
}

// Shared mapping from FRM's PascalCase getFactory shape to our camelCase view.
// Exported so other commands (input-check, output-check) can fetch and map without
// re-implementing the field translation.
/** @deprecated Import FrmFactoryOut from frm-types-out.js instead. */
export type FactoryBuilding = FrmFactoryOut;

export function mapFactoryBuilding(r: FrmBuilding): FrmFactoryOut {
  return {
    id: r.ID,
    name: r.Name,
    className: r.ClassName,
    recipe: r.Recipe,
    recipeClassName: r.RecipeClassName,
    isProducing: r.IsProducing,
    isPaused: r.IsPaused,
    isConfigured: r.IsConfigured,
    productivity: r.Productivity,
    manuSpeed: r.ManuSpeed,
    powerShards: r.PowerShards,
    somersloops: r.Somersloops,
    powerConsumed: r.PowerInfo?.PowerConsumed,
    location: r.location,
    production: r.production,
    ingredients: r.ingredients,
    inputInventory: r.InputInventory,
    outputInventory: r.OutputInventory,
  };
}

export async function fetchFactory(cfg: Config): Promise<FrmFactoryOut[]> {
  const data = await get<FrmBuilding[]>(cfg, '/getFactory');
  return (Array.isArray(data) ? data : []).map(mapFactoryBuilding);
}

export async function factory(cfg: Config, opts: { idle?: boolean; recipe?: string; class?: string }) {
  let items = await fetchFactory(cfg);
  if (opts.recipe) {
    const q = opts.recipe.toLowerCase();
    items = items.filter((i) => (i.recipe ?? '').toLowerCase().includes(q) || (i.recipeClassName ?? '').toLowerCase().includes(q));
  }
  if (opts.class) {
    const q = opts.class.toLowerCase();
    items = items.filter((i) => i.className.toLowerCase().includes(q));
  }
  if (opts.idle) {
    items = items.filter((i) => i.isConfigured && (!i.isProducing || (i.productivity ?? 0) === 0));
  }
  return items;
}

export async function generators(cfg: Config, opts: { idle?: boolean }): Promise<FrmGeneratorOut[]> {
  const data = await get<FrmGenerator[]>(cfg, '/getGenerators');
  let items = data.map((r) => ({
    id: r.ID,
    name: r.Name,
    className: r.ClassName,
    fuelResource: r.FuelResource,
    loadPercentage: r.LoadPercentage,
    isFullSpeed: r.IsFullSpeed,
    canStart: r.CanStart,
    powerProductionPotential: r.PowerProductionPotential,
    productionCapacity: r.ProductionCapacity,
    currentPotential: r.CurrentPotential,
    fuelAmount: r.FuelAmount,
    fuelInventory: r.FuelInventory,
    supplement: r.Supplement,
    wasteInventory: r.WasteInventory,
    nuclearWarning: r.NuclearWarning,
    location: r.location,
  }));
  if (opts.idle) {
    items = items.filter((i) => (i.loadPercentage ?? 0) === 0);
  }
  return items;
}

export const trains = (cfg: Config) => get(cfg, '/getTrains');
export const storage = async (cfg: Config, opts: { item?: string }) => {
  const data = (await get(cfg, '/getStorageInv')) as any[];
  if (!opts.item) return data;
  const q = opts.item.toLowerCase();
  return data
    .filter((r) => {
      r.Inventory = (r.Inventory ?? []).filter(
        (it: any) => it.Name?.toLowerCase().includes(q) || it.ClassName?.toLowerCase().includes(q)
      );
      return r.Inventory.length > 0;
    });
};

export const players = (cfg: Config) => get(cfg, '/getPlayer');
export const resources = (cfg: Config) => get(cfg, '/getResourceNode');
export const recipes = (cfg: Config) => get(cfg, '/getRecipes');
export const schematics = (cfg: Config) => get(cfg, '/getSchematics');
export const mods = (cfg: Config) => get(cfg, '/getModList');
export const powerUsage = (cfg: Config) => get(cfg, '/getPowerUsage');

// Conveyor belt monitors. Compares measured throughput against the belt's rated speed.
// `saturation` = measured / max (1.0 = belt fully utilized, <1 = under-supplied or under-demanded).
// `confidence` is FRM's own 0–1 reliability score for the measurement window.
export async function throughput(
  cfg: Config,
  opts: { lowSat?: number; minConfidence?: number; item?: string; top?: number } = {}
): Promise<FrmThroughputOut[]> {
  const data = await get<FrmThroughputCounter[]>(cfg, '/getThroughputCounter');
  let items = (Array.isArray(data) ? data : []).map((c) => {
    const measured = Number(c.CalculatedAverage ?? 0);
    const max = Number(c.Belt?.ItemsPerMinute ?? 0);
    return {
      name: c.Name,
      className: c.ClassName,
      beltName: c.Belt?.Name,
      beltClass: c.Belt?.ClassName,
      beltMaxPerMin: max,
      measuredPerMin: measured,
      saturation: max > 0 ? +(measured / max).toFixed(3) : 0,
      confidence: Number(c.Confidence ?? 0),
      location: c.location,
    };
  });
  if (opts.item) {
    const q = opts.item.toLowerCase();
    items = items.filter(
      (i) => i.name?.toLowerCase().includes(q) || i.beltName?.toLowerCase().includes(q)
    );
  }
  if (opts.minConfidence !== undefined) items = items.filter((i) => i.confidence >= opts.minConfidence!);
  if (opts.lowSat !== undefined) items = items.filter((i) => i.saturation < opts.lowSat!);
  items.sort((a, b) => b.saturation - a.saturation);
  if (opts.top) items = items.slice(0, opts.top);
  return items;
}

// Collectible artifacts — Mercer Spheres and Somersloops. The endpoint reports actor
// locations; we infer "type" from the Name field. No Collected/Looted flag is exposed,
// so this is "what FRM currently sees in the world" — interpret as remaining pickups.
export async function artifacts(
  cfg: Config,
  opts: { type?: 'sphere' | 'sloop' | string; top?: number } = {}
): Promise<FrmArtifactOut[]> {
  const data = await get<FrmArtifact[]>(cfg, '/getArtifacts');
  let items = (Array.isArray(data) ? data : []).map((a) => {
    const name = String(a.Name ?? '');
    const lc = name.toLowerCase();
    const type: FrmArtifactOut['type'] = lc.includes('mercer') ? 'sphere' : lc.includes('somersloop') ? 'sloop' : 'unknown';
    return {
      id: a.ID,
      name,
      className: a.ClassName,
      type,
      location: a.location,
    };
  });
  if (opts.type) items = items.filter((a) => a.type === opts.type);
  if (opts.top) items = items.slice(0, opts.top);
  return items;
}

// Power slugs (Blue / Yellow / Purple → 1 / 2 / 5 power shards).
export async function slugs(cfg: Config, opts: { color?: string; top?: number } = {}): Promise<FrmSlugOut[]> {
  const data = await get<FrmPowerSlug[]>(cfg, '/getPowerSlug');
  let items = (Array.isArray(data) ? data : []).map((s) => {
    const name = String(s.Name ?? '');
    const color: FrmSlugOut['color'] = name.toLowerCase().includes('blue')
      ? 'blue'
      : name.toLowerCase().includes('yellow')
      ? 'yellow'
      : name.toLowerCase().includes('purple')
      ? 'purple'
      : 'unknown';
    return {
      id: s.ID,
      name,
      className: s.ClassName,
      color,
      shards: (color === 'blue' ? 1 : color === 'yellow' ? 2 : color === 'purple' ? 5 : 0) as FrmSlugOut['shards'],
      location: s.location,
    };
  });
  if (opts.color) {
    const want = opts.color.toLowerCase();
    items = items.filter((s) => s.color === want);
  }
  if (opts.top) items = items.slice(0, opts.top);
  return items;
}

// MAM research trees with per-node state.
// State values: `Purchased` (done), `Available`, `Hidden`, etc. Default filters out
// `Hidden` (not yet unhidden) and `Purchased` (done) — leaving what the player can act on.
export async function researchTrees(
  cfg: Config,
  opts: { state?: string; tree?: string; all?: boolean } = {}
): Promise<FrmResearchTreeOut[]> {
  const data = await get<FrmResearchTree[]>(cfg, '/getResearchTrees');
  let trees = (Array.isArray(data) ? data : []).map((t) => ({
    name: t.Name,
    nodes: (t.Nodes ?? []).map((n) => ({
      id: n.ID,
      name: n.Name,
      category: n.Category,
      state: n.State,
      techTier: n.TechTier,
      timeToComplete: n.TimeToComplete,
      cost: (n.Cost ?? []).map((c) => ({
        name: c.Name,
        className: c.ClassName,
        donated: c.Amount,
        required: c.MaxAmount,
      })),
    })),
  }));
  if (opts.tree) {
    const q = opts.tree.toLowerCase();
    trees = trees.filter((t) => t.name?.toLowerCase().includes(q));
  }
  if (!opts.all) {
    trees = trees
      .map((t) => ({
        ...t,
        nodes: t.nodes.filter((n: any) => {
          if (opts.state) return n.state === opts.state;
          return n.state !== 'Hidden' && n.state !== 'Purchased';
        }),
      }))
      .filter((t) => t.nodes.length > 0);
  } else if (opts.state) {
    trees = trees
      .map((t) => ({ ...t, nodes: t.nodes.filter((n: any) => n.state === opts.state) }))
      .filter((t) => t.nodes.length > 0);
  }
  return trees;
}

// Railroad signals with current Aspect + BlockValid state.
// Aspect enum values look like `RBV_Proceed`, `RBV_Stop`, `RBV_NoExitSignals`, etc.
// BlockValid values: `RBV_Valid` (good) or other (block has a problem).
export async function signals(
  cfg: Config,
  opts: { aspect?: string; invalid?: boolean; top?: number } = {}
): Promise<FrmSignalOut[]> {
  const data = await get<FrmSignal[]>(cfg, '/getTrainSignals');
  let items = (Array.isArray(data) ? data : []).map((s) => ({
    id: s.ID,
    name: s.Name,
    className: s.ClassName,
    aspect: s.Aspect,
    blockValid: s.BlockValid,
    location: s.location,
  }));
  if (opts.aspect) items = items.filter((s) => s.aspect === opts.aspect);
  if (opts.invalid) items = items.filter((s) => s.blockValid && s.blockValid !== 'RBV_Valid');
  if (opts.top) items = items.slice(0, opts.top);
  return items;
}

// Smart splitters and priority mergers with their routing rules.
// Note: FRM's /getSplitterMerger also returns regular mergers (no rules). They're filtered out
// by default since they have no diagnostic value — pass --all to include them, or use raw `frm get`.
// Smart splitter: rules.{left,center,right} are arrays of item ClassNames routed that way.
// Priority merger: rules.{left,center,right} are priority numbers (lower = higher priority).
//
// `--near <building-id>` filters to splitters/mergers within `--radius` (cm, default
// 1500 = 15m) of a target building. Use after input-check flags productivity 0% to
// narrow down suspect splitters. Smart and priority-merger types are tagged
// `suspect: true` because their rules are the configurable failure points; plain
// splitters near a starved machine usually mean a missing belt connection.
export async function splitters(
  cfg: Config,
  opts: { item?: string; type?: string; all?: boolean; near?: string; radius?: number } = {}
): Promise<FrmSplitterOut[]> {
  const [data, factoryBuildings] = await Promise.all([
    get<FrmSplitterMerger[]>(cfg, '/getSplitterMerger'),
    opts.near ? fetchFactory(cfg) : Promise.resolve([] as FactoryBuilding[]),
  ]);
  let items = (Array.isArray(data) ? data : []).map((s) => {
    const isSplitter = !!s.Splitter;
    const isMerger = !!s.PriorityMerger;
    const type: FrmSplitterOut['type'] = isSplitter ? 'smart-splitter' : isMerger ? 'priority-merger' : 'plain';
    return {
      name: s.Name,
      className: s.ClassName,
      type,
      suspect: type === 'smart-splitter' || type === 'priority-merger',
      location: s.location,
      rules: isSplitter && s.Splitter
        ? {
            left: s.Splitter.Left ?? [],
            center: s.Splitter.Center ?? [],
            right: s.Splitter.Right ?? [],
          }
        : isMerger && s.PriorityMerger
        ? {
            left: s.PriorityMerger.Left,
            center: s.PriorityMerger.Center,
            right: s.PriorityMerger.Right,
          }
        : null,
    };
  });
  // --near must run BEFORE the default --all filter; plain splitters are the most
  // common kind near a machine and we want them in the proximity report.
  let nearReport: { distanceM: number }[] | null = null;
  if (opts.near) {
    const target = factoryBuildings.find((b) => b.id === opts.near);
    if (!target) {
      throw new Error(`--near: no factory building with id "${opts.near}"`);
    }
    if (!target.location || typeof target.location.x !== 'number') {
      throw new Error(`--near: building "${opts.near}" has no location`);
    }
    const radius = opts.radius ?? 1500;
    const t = target.location;
    nearReport = items
      .map((s, idx) => {
        const loc = s.location;
        if (!loc || typeof loc.x !== 'number') return null;
        const distCm = distance3D(loc, t);
        return { idx, distCm };
      })
      .filter((x): x is { idx: number; distCm: number } => x !== null && x.distCm <= radius)
      .sort((a, b) => a.distCm - b.distCm)
      .map(({ idx, distCm }) => ({ ...items[idx], distanceM: +(distCm / 100).toFixed(1) }));

    // For --near mode we always include plain splitters (the user is asking "what's
    // near this machine") regardless of --all. Item/type filters still apply.
    let result = nearReport as any[];
    if (opts.type) result = result.filter((s) => s.type === opts.type);
    if (opts.item) {
      const q = opts.item.toLowerCase();
      result = result.filter((s) => {
        if (s.type !== 'smart-splitter' || !s.rules) return false;
        const r = s.rules as { left: string[]; center: string[]; right: string[] };
        const all = [...r.left, ...r.center, ...r.right].map(String);
        return all.some((cn) => cn.toLowerCase().includes(q));
      });
    }
    return result;
  }
  if (!opts.all) items = items.filter((s) => s.type !== 'plain');
  if (opts.type) items = items.filter((s) => s.type === opts.type);
  if (opts.item) {
    const q = opts.item.toLowerCase();
    items = items.filter((s) => {
      if (s.type !== 'smart-splitter' || !s.rules) return false;
      const r = s.rules as { left: string[]; center: string[]; right: string[] };
      const all = [...r.left, ...r.center, ...r.right].map(String);
      return all.some((cn) => cn.toLowerCase().includes(q));
    });
  }
  return items;
}

// Belt tier lookup — mirrors beltGraph.ts capacityToTier but kept local to avoid a circular import.
function liftTier(ipm: number): string {
  if (ipm <= 0) return 'unknown';
  const tiers = [
    { tier: 'Mk1', ipm: 60 }, { tier: 'Mk2', ipm: 120 }, { tier: 'Mk3', ipm: 270 },
    { tier: 'Mk4', ipm: 480 }, { tier: 'Mk5', ipm: 780 }, { tier: 'Mk6', ipm: 1200 },
  ];
  const match = tiers.find((t) => t.ipm === ipm);
  if (match) return match.tier;
  const above = tiers.find((t) => t.ipm > ipm);
  return above ? `${above.tier}-` : 'Mk6+';
}

// Conveyor lifts (vertical conveyors). Same underlying data as getBelts but lift actors only.
// `connected` = both ends have a connected belt or building. `--disconnected` surfaces orphaned lifts.
export async function lifts(
  cfg: Config,
  opts: { disconnected?: boolean; top?: number } = {}
): Promise<FrmLiftOut[]> {
  const data = await get<FrmLift[]>(cfg, '/getLifts');
  let items = (Array.isArray(data) ? data : []).map((l) => ({
    id: l.ID,
    name: l.Name,
    className: l.ClassName,
    lengthM: +(l.Length / 100).toFixed(1),
    itemsPerMin: l.ItemsPerMinute,
    tier: liftTier(l.ItemsPerMinute),
    connectedBottom: !!l.Connected0,
    connectedTop: !!l.Connected1,
    connected: !!l.Connected0 && !!l.Connected1,
    location0: l.location0,
    location1: l.location1,
  }));
  if (opts.disconnected) items = items.filter((l) => !l.connected);
  if (opts.top) items = items.slice(0, opts.top);
  return items;
}

// Player-placed map markers. Name filter is case-insensitive substring match.
export async function markers(
  cfg: Config,
  opts: { name?: string; top?: number } = {}
) {
  const data = await get<FrmMapMarker[]>(cfg, '/getMapMarkers');
  let items = Array.isArray(data) ? data : [];
  if (opts.name) {
    const q = opts.name.toLowerCase();
    items = items.filter((m) => (m.Name ?? '').toLowerCase().includes(q));
  }
  if (opts.top) items = items.slice(0, opts.top);
  return items;
}

export async function sink(cfg: Config): Promise<FrmSinkOut | null> {
  const data = await get<FrmResourceSink[]>(cfg, '/getResourceSink');
  const s = data[0];
  if (!s) return null;
  return {
    coupons: s.NumCoupon,
    percentToNext: Math.round(s.Percent * 10000) / 100,
    pointsTotal: s.TotalPoints,
    pointsToNextCoupon: s.PointsToCoupon,
    recentTicks: s.GraphPoints,
  };
}

const KNOWN = [
  'getPlayer', 'getPower', 'getPowerUsage', 'getProdStats', 'getFactory',
  'getGenerators', 'getTrains', 'getTrainStation', 'getTrainRails',
  'getStorageInv', 'getCrateInv', 'getWorldInv', 'getDroneStation',
  'getVehicles', 'getVehiclePaths', 'getResourceNode', 'getRecipes',
  'getSchematics', 'getSinkList', 'getArtifacts', 'getModList',
  'getPipeJunctions', 'getPipes', 'getBelts', 'getRadarTowers',
  'getSpaceElevator', 'getHubTerminal', 'getSwitches',
];

export async function endpoints(cfg: Config) {
  const results = await Promise.all(
    KNOWN.map(async (ep) => {
      try {
        const data = await get(cfg, `/${ep}`);
        const count = Array.isArray(data) ? data.length : data ? 1 : 0;
        return { endpoint: ep, ok: true, count };
      } catch (err: any) {
        return { endpoint: ep, ok: false, error: err.message };
      }
    })
  );
  return results;
}
