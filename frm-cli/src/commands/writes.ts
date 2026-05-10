import { post } from '../client.js';
import type { Config } from '../env.js';
import { resolvePlayerLocation } from '../coord.js';

export const ping = (cfg: Config, x: number, y: number, z: number) =>
  post(cfg, '/createPing', { x, y, z });

export const chat = (cfg: Config, message: string) =>
  post(cfg, '/sendChatMessage', { Message: message });

const CM_PER_M = 100;

// Drop a ping at (origin + distance · unitVector(heading)) so the in-game
// compass shows the heading. Standard compass convention:
//   0° = North = -Y, 90° = East = +X, 180° = South = +Y, 270° = West = -X
export async function pingHeading(
  cfg: Config,
  opts: { from: string; heading: number; distanceM: number }
) {
  const origin = await resolvePlayerLocation(cfg, opts.from);
  const rad = (opts.heading * Math.PI) / 180;
  const target = {
    x: Math.round(origin.x + Math.sin(rad) * opts.distanceM * CM_PER_M),
    y: Math.round(origin.y - Math.cos(rad) * opts.distanceM * CM_PER_M),
    z: origin.z ?? 0,
  };
  const response = await ping(cfg, target.x, target.y, target.z);
  return { from: opts.from, origin, heading_deg: opts.heading, distance_m: opts.distanceM, target, response };
}
