import type { Config } from '../env.js';
import { distance2D } from '../coord.js';
import { resolvePlayerLocation } from '../coord.js';
import { ping, chat } from './writes.js';
import { appendErrorLog, classifyError } from '../errorLog.js';
import { FrmError } from '../client.js';

export interface NavigateToResult {
  arrived: boolean;
  reason?: 'arrived' | 'ctrl-c' | 'timeout' | 'error';
  target: { x: number; y: number; z: number };
  finalLocation: { x: number; y: number; z: number } | null;
  distanceCm: number | null;
  elapsed_s: number;
  iterations: number;
  lastError?: string;
}

export async function navigateTo(
  cfg: Config,
  opts: {
    x: number;
    y: number;
    z?: number;
    from?: string;
    intervalS?: number;
    arrivalRadiusM?: number;
    timeoutMinutes?: number;
    chat?: boolean;
    label?: string;
  }
): Promise<NavigateToResult> {
  const target = { x: opts.x, y: opts.y, z: opts.z ?? 0 };
  const intervalMs = (opts.intervalS ?? 10) * 1000;
  const arrivalRadiusCm = (opts.arrivalRadiusM ?? 10) * 100;
  const timeoutMs = opts.timeoutMinutes != null ? opts.timeoutMinutes * 60 * 1000 : null;
  const playerName = opts.from ?? process.env.DEFAULT_PLAYER;

  if (!playerName) {
    throw new Error('no player: provide --from <name> or set DEFAULT_PLAYER in .env');
  }

  const startTime = Date.now();
  let iterations = 0;
  let lastLocation: { x: number; y: number; z: number } | null = null;
  let consecutiveLocateErrors = 0;
  let consecutivePingErrors = 0;
  let lastError: string | null = null;
  let stopReason: NavigateToResult['reason'] = 'ctrl-c';
  let stopped = false;

  process.on('SIGINT', () => { stopped = true; });

  const elapsed = () => Math.round((Date.now() - startTime) / 1000);

  const logError = (op: 'resolvePlayerLocation' | 'ping', err: unknown): string => {
    const baseMsg = err instanceof FrmError ? `[${err.endpoint}] ${err.message}` : (err instanceof Error ? err.message : String(err));
    const msg = `${op}: ${baseMsg}`;
    appendErrorLog({
      command: 'navigate-to',
      class: classifyError(err),
      message: msg,
      stack: err instanceof Error ? err.stack : undefined,
      httpStatus: err instanceof FrmError ? err.status : undefined,
      endpoint: err instanceof FrmError ? err.endpoint : undefined,
      durationMs: Date.now() - startTime,
      exitCode: 0,
    }, { url: cfg.url, token: cfg.token });
    return msg;
  };

  while (!stopped) {
    if (timeoutMs !== null && Date.now() - startTime >= timeoutMs) {
      stopReason = 'timeout';
      break;
    }

    iterations++;
    let loc: { x: number; y: number; z: number } | null = null;
    try {
      const raw = await resolvePlayerLocation(cfg, playerName);
      loc = { x: raw.x, y: raw.y, z: raw.z ?? 0 };
      lastLocation = loc;
      consecutiveLocateErrors = 0;
    } catch (err) {
      lastError = logError('resolvePlayerLocation', err);
      consecutiveLocateErrors++;
      if (consecutiveLocateErrors >= 3) {
        stopReason = 'error';
        break;
      }
    }

    try {
      await ping(cfg, target.x, target.y, target.z);
      consecutivePingErrors = 0;
    } catch (err) {
      lastError = logError('ping', err);
      consecutivePingErrors++;
      if (consecutivePingErrors >= 3) {
        stopReason = 'error';
        break;
      }
    }

    if (loc) {
      const dist = distance2D(loc, target);
      if (dist <= arrivalRadiusCm) {
        stopReason = 'arrived';
        stopped = true;
        if (opts.chat) {
          const label = opts.label ?? `${Math.round(target.x)}, ${Math.round(target.y)}`;
          await chat(cfg, `Arrived at ${label}`).catch(() => undefined);
        }
        return {
          arrived: true,
          reason: 'arrived',
          target,
          finalLocation: loc,
          distanceCm: Math.round(dist),
          elapsed_s: elapsed(),
          iterations,
        };
      }
    }

    // Sleep in short chunks so SIGINT is handled promptly.
    const deadline = Date.now() + intervalMs;
    while (!stopped && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, Math.min(200, deadline - Date.now())));
    }
  }

  return {
    arrived: false,
    reason: stopReason,
    target,
    finalLocation: lastLocation,
    distanceCm: lastLocation != null ? Math.round(distance2D(lastLocation, target)) : null,
    elapsed_s: elapsed(),
    iterations,
    ...(stopReason === 'error' && lastError ? { lastError } : {}),
  };
}
