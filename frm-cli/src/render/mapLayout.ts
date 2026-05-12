import type { FrmFactoryMapOut, FrmFactoryMapClusterOut } from '../frm-types-out.js';
import type { FrmPlayer } from '../frm-types.js';

export interface MapBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface ClusterPin {
  kind: 'cluster';
  index: number;
  x: number;
  y: number;
  cluster: FrmFactoryMapClusterOut;
}

export interface PlayerPin {
  kind: 'player';
  x: number;
  y: number;
  name: string;
  online: boolean;
}

export type MapPin = ClusterPin | PlayerPin;

export interface MapLayout {
  bounds: MapBounds;
  pins: MapPin[];
  generatedAt: string;
  totalClusters: number;
  filteredClusters: number;
  minBuildings: number;
}

export function buildMapLayout(
  map: FrmFactoryMapOut,
  players: FrmPlayer[],
  opts?: { minBuildings?: number },
): MapLayout {
  const minBuildings = opts?.minBuildings ?? 5;
  const totalClusters = map.clusters.length;
  const visible = map.clusters.filter((c) => c.memberIds.length >= minBuildings);
  const filteredClusters = totalClusters - visible.length;

  const pins: MapPin[] = [];

  for (let i = 0; i < visible.length; i++) {
    const cluster = visible[i];
    const center = cluster.bbox?.center;
    if (!center) continue;
    pins.push({ kind: 'cluster', index: i, x: center.x, y: center.y, cluster });
  }

  for (const p of players) {
    // Online can be boolean | string | number depending on FRM version
    const online = p.Online === true || p.Online === 1 || p.Online === '1' || p.Online === 'true';
    if (!online || !p.location) continue;
    pins.push({ kind: 'player', x: p.location.x, y: p.location.y, name: p.Name, online: true });
  }

  let bounds: MapBounds;
  if (pins.length === 0) {
    bounds = { minX: -100000, maxX: 100000, minY: -100000, maxY: 100000 };
  } else {
    const xs = pins.map((p) => p.x);
    const ys = pins.map((p) => p.y);
    const dataMinX = Math.min(...xs);
    const dataMaxX = Math.max(...xs);
    const dataMinY = Math.min(...ys);
    const dataMaxY = Math.max(...ys);
    // 3% padding so edge clusters don't sit flush against the border
    const padX = (dataMaxX - dataMinX) * 0.03 || 5000;
    const padY = (dataMaxY - dataMinY) * 0.03 || 5000;
    bounds = {
      minX: dataMinX - padX,
      maxX: dataMaxX + padX,
      minY: dataMinY - padY,
      maxY: dataMaxY + padY,
    };
  }

  return { bounds, pins, generatedAt: map.generatedAt, totalClusters, filteredClusters, minBuildings };
}

// Shared projection used by both ASCII and HTML renderers.
// col = 1 at left interior edge, cols-2 at right interior edge.
// row = 1 at top interior edge (North), rows-2 at bottom (South).
// +Y = South in UE, so higher Y maps to higher row (further down screen) — no inversion needed.
export function projectPin(
  pin: MapPin,
  bounds: MapBounds,
  cols: number,
  rows: number,
): { col: number; row: number } {
  const { minX, maxX, minY, maxY } = bounds;
  const rangeX = maxX - minX;
  const rangeY = maxY - minY;

  const col = rangeX === 0
    ? Math.floor(cols / 2)
    : Math.round(((pin.x - minX) / rangeX) * (cols - 3)) + 1;

  const row = rangeY === 0
    ? Math.floor(rows / 2)
    : Math.round(((pin.y - minY) / rangeY) * (rows - 3)) + 1;

  return { col, row };
}
