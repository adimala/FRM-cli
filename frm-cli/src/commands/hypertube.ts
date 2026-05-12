import { resolvePlayerLocation, type Point } from '../coord.js';
import { readCache } from './factoryMap.js';
import type { FrmFactoryMapClusterOut } from '../frm-types-out.js';
import { ping, chat } from './writes.js';
import type { Config } from '../env.js';

// --- Constants (sourced from satisfactory.wiki.gg/wiki/Tutorial:Hypertube_cannon) ---

// Velocity per N entrances (m/s): v = V_BASE * V_GROWTH^N
const V_BASE = 12.3951;
const V_GROWTH = 1.203;

// Distance @ 45° (m): d = D45_BASE * D45_GROWTH^N
const D45_BASE = 16.6356;
const D45_GROWTH = 1.4108;

// Wiki's flat-ground formula: d = v² · sin(2α) / g, where g = 11.76 m/s².
// Not real gravity — accounts for UE physics quirks and player drag.
// Exposed as a flag so it can be recalibrated from in-game test launches.
const G_EFFECTIVE_DEFAULT = 11.76;

const MAX_OPEN_ENTRANCES = 17; // exceeding this overshoots map on open cannons

// Buildable rotation/angle increments (vanilla Ctrl-rotate).
const ANGLE_SNAP_DEFAULT = 5; // degrees
const HEADING_SNAP_DEFAULT = 10; // degrees (Hypertube Support Ctrl-rotate snap)

// Coords
const CM_PER_M = 100;

// --- Math helpers ---

function velocityForEntrances(n: number): number {
  return V_BASE * Math.pow(V_GROWTH, n);
}

function distance45ForEntrances(n: number): number {
  return D45_BASE * Math.pow(D45_GROWTH, n);
}

function distanceFlat(v: number, alphaDeg: number, g = G_EFFECTIVE_DEFAULT): number {
  const a = (alphaDeg * Math.PI) / 180;
  return (v * v * Math.sin(2 * a)) / g;
}

// Ballistic range with launch–landing height offset:
//   d = (v·cosα / g) · (v·sinα + sqrt((v·sinα)² + 2·g·Δh))
// Δh is positive when landing is BELOW launch (i.e. landing_z - launch_z, then negate).
// Convention here: deltaH = launch_z - landing_z. Positive Δh = drop, negative Δh = climb.
function distanceWithDeltaH(
  v: number,
  alphaDeg: number,
  deltaH: number,
  g = G_EFFECTIVE_DEFAULT
): number | null {
  const a = (alphaDeg * Math.PI) / 180;
  const vy = v * Math.sin(a);
  const vx = v * Math.cos(a);
  const disc = vy * vy + 2 * g * deltaH;
  if (disc < 0) return null; // climb too high — projectile doesn't reach landing height
  return (vx / g) * (vy + Math.sqrt(disc));
}

// Solve angle for given v + horizontal range + Δh. Returns [lowArcDeg, highArcDeg].
// Sweeps 5..85° in 0.05° steps; picks the two crossings of `target` (low + high arc).
function solveAngles(
  v: number,
  targetD: number,
  deltaH: number,
  g = G_EFFECTIVE_DEFAULT
): { low?: number; high?: number } {
  const samples: Array<{ a: number; d: number }> = [];
  for (let a = 5; a <= 85; a += 0.05) {
    const d = distanceWithDeltaH(v, a, deltaH, g);
    if (d !== null && Number.isFinite(d)) samples.push({ a, d });
  }
  if (samples.length === 0) return {};
  // Find peak; left of peak = low arc, right of peak = high arc.
  let peakIdx = 0;
  for (let i = 1; i < samples.length; i++) if (samples[i].d > samples[peakIdx].d) peakIdx = i;
  if (samples[peakIdx].d < targetD) return {}; // unreachable
  const findCrossing = (from: number, to: number): number | undefined => {
    const step = from < to ? 1 : -1;
    for (let i = from; i !== to; i += step) {
      const a = samples[i];
      const b = samples[i + step];
      if (!a || !b) return undefined;
      if ((a.d - targetD) * (b.d - targetD) <= 0) {
        // linear interpolate
        const t = (targetD - a.d) / (b.d - a.d);
        return a.a + t * (b.a - a.a);
      }
    }
    return undefined;
  };
  const low = findCrossing(0, peakIdx);
  const high = findCrossing(samples.length - 1, peakIdx);
  return { low, high };
}

// Find minimum N (1..maxN) and angle that hits target. Prefers low arc (faster travel).
function solveBallistic(
  targetD: number,
  deltaH: number,
  maxN = MAX_OPEN_ENTRANCES,
  g = G_EFFECTIVE_DEFAULT
): { entrances: number; angle: number; v: number; alt?: number } | null {
  for (let n = 1; n <= maxN; n++) {
    const v = velocityForEntrances(n);
    const angles = solveAngles(v, targetD, deltaH, g);
    if (angles.low !== undefined) {
      return { entrances: n, angle: angles.low, v, alt: angles.high };
    }
  }
  return null;
}

// --- Reference resolution ---

function parseCoords(s: string): Point | null {
  const parts = s.split(',').map((p) => parseFloat(p.trim()));
  if (parts.length < 2 || parts.some((n) => !Number.isFinite(n))) return null;
  return { x: parts[0], y: parts[1], z: parts[2] };
}

function clusterCenter(c: FrmFactoryMapClusterOut): Point {
  if (c.bbox?.center) return c.bbox.center;
  throw new Error(`cluster ${c.id} has no bbox`);
}

async function resolveRef(cfg: Config, ref: string): Promise<{ ref: string; coord: Point; kind: string }> {
  // 1. literal coords?
  const coord = parseCoords(ref);
  if (coord) return { ref, coord, kind: 'coord' };

  // 2. "me" or known player name (checked BEFORE zones to avoid "me" matching
  // any zone label containing the substring "me", e.g. "Mexico City").
  if (ref === 'me') {
    const p = await resolvePlayerLocation(cfg, 'me');
    return { ref: 'player:me', coord: p, kind: 'player' };
  }
  try {
    const p = await resolvePlayerLocation(cfg, ref);
    return { ref: `player:${ref}`, coord: p, kind: 'player' };
  } catch {
    // not a player — fall through to zone lookup
  }

  // 3. cached factory zone (exact id match, or label substring with min 4 chars)?
  const map = readCache();
  if (map) {
    const q = ref.toLowerCase();
    const cluster = map.clusters.find((c) => {
      if (c.id === ref || c.id.toLowerCase() === q) return true;
      if (q.length >= 4 && c.label.toLowerCase().includes(q)) return true;
      return false;
    });
    if (cluster) {
      return { ref: `zone:${cluster.id} (${cluster.label})`, coord: clusterCenter(cluster), kind: 'zone' };
    }
  }

  throw new Error(`could not resolve "${ref}" as coords (x,y[,z]), player name, or factory-zone id/label.`);
}

// --- Geometry helpers ---

function bearingDeg(from: Point, to: Point): number {
  // Standard compass: 0°=N=-Y, 90°=E=+X, 180°=S=+Y, 270°=W=-X.
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const rad = Math.atan2(dx, -dy);
  let deg = (rad * 180) / Math.PI;
  if (deg < 0) deg += 360;
  return deg;
}

function snapAngle(deg: number, increment: number): number {
  if (increment <= 0) return deg;
  return Math.round(deg / increment) * increment;
}

function round(n: number, d = 2): number {
  const f = 10 ** d;
  return Math.round(n * f) / f;
}

// Strip non-ASCII characters. Satisfactory's chat box only renders ASCII.
function asciiOnly(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[^\x20-\x7E]/g, '');
}

// --- Subcommand dispatch ---

interface Flags {
  [k: string]: string | boolean | undefined;
}

function flagNum(flags: Flags, key: string, fallback?: number): number | undefined {
  const v = flags[key];
  if (v === undefined || v === true || v === false) return fallback;
  const n = parseFloat(String(v));
  return Number.isFinite(n) ? n : fallback;
}

export async function dispatch(cfg: Config, positional: string[], flags: Flags) {
  const op = positional[0];
  const rest = positional.slice(1);
  const g = flagNum(flags, 'g', G_EFFECTIVE_DEFAULT)!;

  switch (op) {
    case 'distance': {
      const n = flagNum(flags, 'entrances');
      if (n === undefined) throw new Error('distance requires --entrances N');
      const angle = flagNum(flags, 'angle', 45)!;
      const v = velocityForEntrances(n);
      // Use the wiki's empirical 45° formula when angle is exactly 45 (headline case);
      // fall back to v²·sin(2α)/(2G) for other angles. The two formulas are not
      // perfectly self-consistent (the 45° empirical includes momentum effects the
      // pure ballistic formula doesn't), but both come straight from the wiki.
      const d = angle === 45 ? distance45ForEntrances(n) : distanceFlat(v, angle, g);
      return {
        entrances: n,
        angle_deg: angle,
        velocity_mps: round(v, 2),
        velocity_kmh: round(v * 3.6, 1),
        distance_m: round(d, 1),
        formula: angle === 45 ? `${D45_BASE} * ${D45_GROWTH}^N` : `v² · sin(2α) / (2·G), G=${g}`,
      };
    }

    case 'entrances': {
      const target = flagNum(flags, 'distance');
      if (target === undefined) throw new Error('entrances requires --distance M');
      const angle = flagNum(flags, 'angle', 45)!;
      for (let n = 1; n <= MAX_OPEN_ENTRANCES; n++) {
        const v = velocityForEntrances(n);
        const d = angle === 45 ? distance45ForEntrances(n) : distanceFlat(v, angle, g);
        if (d >= target) {
          return {
            target_distance_m: target,
            angle_deg: angle,
            entrances: n,
            achieved_m: round(d, 1),
            overshoot_m: round(d - target, 1),
            velocity_kmh: round(v * 3.6, 1),
          };
        }
      }
      return {
        target_distance_m: target,
        angle_deg: angle,
        entrances: null,
        note: `unreachable in ≤${MAX_OPEN_ENTRANCES} open entrances; consider an enclosed cannon.`,
      };
    }

    case 'velocity': {
      const n = flagNum(flags, 'entrances');
      if (n === undefined) throw new Error('velocity requires --entrances N');
      const v = velocityForEntrances(n);
      return {
        entrances: n,
        velocity_mps: round(v, 2),
        velocity_kmh: round(v * 3.6, 1),
        compare_walking_kmh: 6.7, // pioneer base run speed
        compare_jetpack_kmh: 27, // jetpack horizontal max
      };
    }

    case 'angle': {
      const n = flagNum(flags, 'entrances');
      const target = flagNum(flags, 'distance');
      if (n === undefined || target === undefined) throw new Error('angle requires --entrances N --distance M');
      const v = velocityForEntrances(n);
      const angles = solveAngles(v, target, 0, g);
      return {
        entrances: n,
        target_distance_m: target,
        velocity_kmh: round(v * 3.6, 1),
        low_arc_deg: angles.low !== undefined ? round(angles.low, 2) : null,
        high_arc_deg: angles.high !== undefined ? round(angles.high, 2) : null,
        note: angles.low === undefined
          ? 'unreachable at this entrance count'
          : 'flat ground only — use plan <from> <to> for elevation-adjusted angles',
      };
    }

    case 'plan': {
      const fromRef = rest[0];
      const toRef = rest[1];
      if (!fromRef || !toRef) throw new Error('plan requires <from> <to>');
      const maxN = flagNum(flags, 'max-entrances', MAX_OPEN_ENTRANCES)!;
      const noPing = flags['no-ping'] === true;
      const angleSnap = flagNum(flags, 'snap-angle', ANGLE_SNAP_DEFAULT)!;
      const headingSnap = flagNum(flags, 'snap-heading', HEADING_SNAP_DEFAULT)!;

      const from = await resolveRef(cfg, fromRef);
      const to = await resolveRef(cfg, toRef);

      const dxCm = to.coord.x - from.coord.x;
      const dyCm = to.coord.y - from.coord.y;
      const horizontalM = Math.sqrt(dxCm * dxCm + dyCm * dyCm) / CM_PER_M;
      const deltaH = ((from.coord.z ?? 0) - (to.coord.z ?? 0)) / CM_PER_M;
      const heading = bearingDeg(from.coord, to.coord);

      const solved = solveBallistic(horizontalM, deltaH, maxN, g);
      const warnings: string[] = [
        'FPS-dependent: actual range varies; higher FPS yields less speed per entrance.',
      ];
      if (!solved) {
        return {
          from,
          to,
          horizontal_m: round(horizontalM, 1),
          elevation_delta_m: round(deltaH, 1),
          entrances: null,
          angle_deg: null,
          heading_deg: round(heading, 1),
          warnings: [...warnings, `unreachable in <=${maxN} open entrances.`],
          pinged: false,
        };
      }

      const snappedHeading = snapAngle(heading, headingSnap);
      const snappedAngle = snapAngle(solved.angle, angleSnap);

      let pinged = false;
      if (!noPing) {
        const summary = asciiOnly(
          `[hypertube] ${solved.entrances} entrances, ${snappedAngle} deg, heading ${snappedHeading} deg, ${round(horizontalM, 0)} m.`
        );
        await chat(cfg, summary);
        await ping(cfg, from.coord.x, from.coord.y, from.coord.z ?? 0);
        await ping(cfg, to.coord.x, to.coord.y, to.coord.z ?? 0);
        pinged = true;
      }

      return {
        from,
        to,
        horizontal_m: round(horizontalM, 1),
        elevation_delta_m: round(deltaH, 1),
        entrances: solved.entrances,
        angle_deg: snappedAngle,
        heading_deg: snappedHeading,
        warnings,
        pinged,
      };
    }

    case undefined:
      throw new Error('hypertube requires a sub-op: distance | entrances | velocity | angle | plan');

    default:
      throw new Error(`unknown hypertube op: ${op}`);
  }
}
