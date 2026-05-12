import { get } from '../client.js';
import type { Config } from '../env.js';
import {
  distance2D,
  distance3D,
  bbox,
  extractPoint,
  toLocated,
  resolvePlayerLocation,
  landmarks,
  cmToMeters,
  metersToCm,
  inside,
  cluster,
  type Point,
  type Located,
  type BBox2,
} from '../coord.js';
import { lookupBiome } from '../biomes.js';

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readItems(): Promise<Located[]> {
  const text = await readStdin();
  if (!text.trim()) {
    throw new Error('no stdin input. Pipe a JSON array (e.g. `frm resources | frm coord nearest --from me`)');
  }
  let data: any;
  try {
    data = JSON.parse(text);
  } catch (err: any) {
    throw new Error(`failed to parse stdin JSON: ${err.message}`);
  }
  const arr = Array.isArray(data) ? data : data && typeof data === 'object' ? Object.values(data).find((v) => Array.isArray(v)) ?? [data] : [];
  const located: Located[] = [];
  for (const item of arr as any[]) {
    const l = toLocated(item);
    if (l) located.push(l);
  }
  return located;
}

async function resolveRefPoint(cfg: Config, args: { x?: number; y?: number; z?: number; from?: string }): Promise<Point> {
  if (args.from) return resolvePlayerLocation(cfg, args.from);
  if (args.x !== undefined && args.y !== undefined) {
    return { x: args.x, y: args.y, z: args.z };
  }
  throw new Error('reference point required: provide <x> <y> [z] or --from <player|me>');
}

function num(v: unknown): number | undefined {
  if (v === undefined || v === null || v === true || v === false) return undefined;
  const n = parseFloat(String(v));
  return Number.isFinite(n) ? n : undefined;
}

export async function dispatch(
  cfg: Config,
  positional: string[],
  flags: Record<string, string | boolean | undefined>
) {
  const op = positional[0];
  const rest = positional.slice(1);
  const use3D = flags['3d'] === true;
  const dist = use3D ? distance3D : distance2D;

  switch (op) {
    case 'distance': {
      const nums = rest.map(num).filter((n): n is number => n !== undefined);
      if (nums.length < 4) throw new Error('distance requires <x1> <y1> <x2> <y2> [<z1> <z2>]');
      const a: Point = { x: nums[0], y: nums[1], z: nums[4] };
      const b: Point = { x: nums[2], y: nums[3], z: nums[5] };
      return { distance: dist(a, b), a, b, mode: use3D ? '3d' : '2d' };
    }

    case 'nearest': {
      const ref = await resolveRefPoint(cfg, {
        x: num(rest[0]),
        y: num(rest[1]),
        z: num(rest[2]),
        from: typeof flags.from === 'string' ? flags.from : undefined,
      });
      const items = await readItems();
      const top = num(flags.top) ?? 5;
      const ranked = items
        .map((it) => ({ ...it, distance: dist(ref, it) }))
        .sort((a, b) => a.distance - b.distance)
        .slice(0, top);
      return { reference: ref, mode: use3D ? '3d' : '2d', count: items.length, results: ranked };
    }

    case 'bbox': {
      const items = await readItems();
      return bbox(items);
    }

    case 'nearest-landmark': {
      const ref = await resolveRefPoint(cfg, {
        x: num(rest[0]),
        y: num(rest[1]),
        z: num(rest[2]),
        from: typeof flags.from === 'string' ? flags.from : undefined,
      });
      const lms = await landmarks(cfg);
      if (lms.length === 0) return { reference: ref, results: [], note: 'no landmarks available on this server' };
      const top = num(flags.top) ?? 3;
      const ranked = lms
        .map((l) => ({ name: l.name, kind: l.raw?._kind, location: { x: l.x, y: l.y, z: l.z }, distance: dist(ref, l) }))
        .sort((a, b) => a.distance - b.distance)
        .slice(0, top);
      return { reference: ref, mode: use3D ? '3d' : '2d', results: ranked };
    }

    case 'to-map': {
      const x = num(rest[0]);
      const y = num(rest[1]);
      const z = num(rest[2]);
      if (x === undefined || y === undefined) throw new Error('to-map requires <x> <y> [z] in centimeters');
      const m = cmToMeters({ x, y, z });
      return { input_cm: { x, y, z }, output_m: m };
    }

    case 'from-map': {
      const x = num(rest[0]);
      const y = num(rest[1]);
      const z = num(rest[2]);
      if (x === undefined || y === undefined) throw new Error('from-map requires <x> <y> [z] in meters');
      const cm = metersToCm({ x, y, z });
      return { input_m: { x, y, z }, output_cm: cm };
    }

    case 'inside': {
      const x = num(rest[0]);
      const y = num(rest[1]);
      const z = num(rest[2]);
      const boxStr = typeof flags.bbox === 'string' ? flags.bbox : undefined;
      if (x === undefined || y === undefined) throw new Error('inside requires <x> <y> [z]');
      if (!boxStr) throw new Error('inside requires --bbox minX,minY,maxX,maxY[,minZ,maxZ]');
      const parts = boxStr.split(',').map((s) => parseFloat(s.trim()));
      if (parts.length < 4 || parts.some((n) => !Number.isFinite(n))) {
        throw new Error('--bbox must be minX,minY,maxX,maxY[,minZ,maxZ]');
      }
      const box: BBox2 = { minX: parts[0], minY: parts[1], maxX: parts[2], maxY: parts[3] };
      if (parts.length >= 6) {
        box.minZ = parts[4];
        box.maxZ = parts[5];
      }
      return { point: { x, y, z }, bbox: box, inside: inside({ x, y, z }, box) };
    }

    case 'cluster': {
      const items = await readItems();
      const radius = num(flags.radius);
      if (radius === undefined) throw new Error('cluster requires --radius <N> (centimeters)');
      const clusters = cluster(items, radius, use3D);
      const summary = clusters
        .map((c) => ({
          count: c.count,
          center: { x: c.center.x, y: c.center.y, z: c.center.z },
          spanX: c.bbox?.size.x,
          spanY: c.bbox?.size.y,
          sampleNames: Array.from(new Set(c.members.map((m) => m.name).filter(Boolean))).slice(0, 5),
        }))
        .sort((a, b) => b.count - a.count);
      return {
        radius,
        mode: use3D ? '3d' : '2d',
        inputCount: items.length,
        clusterCount: clusters.length,
        clusters: summary,
      };
    }

    case 'me': {
      const name = process.env.DEFAULT_PLAYER;
      if (!name) throw new Error('DEFAULT_PLAYER not set in .env');
      return { name, location: await resolvePlayerLocation(cfg, name) };
    }

    case 'player': {
      const name = rest[0];
      if (!name) throw new Error('player requires a name: `frm coord player <name>`');
      return { name, location: await resolvePlayerLocation(cfg, name) };
    }

    case 'biome': {
      let x: number | undefined;
      let y: number | undefined;
      if (typeof flags.from === 'string') {
        const loc = await resolvePlayerLocation(cfg, flags.from);
        x = loc.x;
        y = loc.y;
      } else {
        x = num(rest[0]);
        y = num(rest[1]);
      }
      if (x === undefined || y === undefined) {
        throw new Error('biome requires <x> <y> or --from <player|me>');
      }
      const result = lookupBiome(x, y);
      return { x, y, ...result };
    }

    case undefined:
      throw new Error('coord requires a sub-op: distance | nearest | bbox | nearest-landmark | cluster | inside | to-map | from-map | me | player | biome');

    default:
      throw new Error(`unknown coord op: ${op}`);
  }
}
