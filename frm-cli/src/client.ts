import type { Config } from './env.js';
import { emitSlowCallDiagnostic } from './serverState.js';
import { withBench } from './bench/instrument.js';

export class FrmError extends Error {
  constructor(message: string, public endpoint: string, public status?: number) {
    super(message);
  }
}

// Threshold for triggering the slow-call diagnostic. FRM normally responds in <1s;
// pause-induced hangs take >timeoutMs (15s default). 5s is well past normal but well
// before the timeout, giving useful early signal.
const SLOW_CALL_HINT_MS = 5000;

async function request<T = unknown>(
  cfg: Config,
  method: 'GET' | 'POST',
  endpoint: string,
  body?: unknown
): Promise<T> {
  const ep = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const params: Record<string, unknown> = { method, endpoint: ep };
  return withBench(`http:${ep}`, params, async () => {
  const url = `${cfg.url}${ep}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs);

  // Slow-call diagnostic: if this request is still in flight after SLOW_CALL_HINT_MS,
  // probe the Satisfactory dedicated server's HTTPS API and emit a hint to stderr.
  // Fire-and-forget; does not block the main request.
  let diagTimer: ReturnType<typeof setTimeout> | null = null;
  if (cfg.sfApiUrl) {
    diagTimer = setTimeout(() => {
      emitSlowCallDiagnostic(cfg.sfApiUrl!, ep, cfg.sfApiToken).catch(() => {});
    }, SLOW_CALL_HINT_MS);
  }

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: {
        'X-FRM-Authorization': cfg.token,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
  } catch (err: any) {
    clearTimeout(timer);
    if (diagTimer) clearTimeout(diagTimer);
    throw new FrmError(`request failed: ${err?.message ?? err}`, ep);
  }
  clearTimeout(timer);
  if (diagTimer) clearTimeout(diagTimer);

  const text = await res.text();
  params.status = res.status;
  params.bytes = text.length;
  let data: unknown;
  try {
    data = text.length ? JSON.parse(text) : null;
  } catch {
    throw new FrmError(`non-JSON response: ${text.slice(0, 200)}`, ep, res.status);
  }
  if (!res.ok) {
    throw new FrmError(`HTTP ${res.status}: ${text.slice(0, 200)}`, ep, res.status);
  }
  // FRM returns [{"error":"..."}] for unknown/retired endpoints with HTTP 200.
  if (Array.isArray(data) && data.length === 1 && (data[0] as any)?.error) {
    throw new FrmError((data[0] as any).error, ep, res.status);
  }
  if (data && typeof data === 'object' && !Array.isArray(data) && (data as any).error) {
    throw new FrmError((data as any).error, ep, res.status);
  }
  if (Array.isArray(data)) params.itemCount = data.length;
  return data as T;
  });
}

export const get = <T = unknown>(cfg: Config, endpoint: string) => request<T>(cfg, 'GET', endpoint);
export const post = <T = unknown>(cfg: Config, endpoint: string, body: unknown) =>
  request<T>(cfg, 'POST', endpoint, body);
