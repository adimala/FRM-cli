import https from 'node:https';

// Satisfactory dedicated server HTTPS API client (subset).
// Docs: https://satisfactory.wiki.gg/wiki/Dedicated_servers/HTTPS_API
//
// We use node:https directly so we can pass `rejectUnauthorized: false` per request
// without flipping the global NODE_TLS_REJECT_UNAUTHORIZED env var. The dedicated
// server presents a self-signed cert by default.
//
// Endpoints used:
// - HealthCheck (no auth) — returns { health: "healthy" | "slow" }
// - QueryServerState (Bearer auth, Client privilege) — returns isGamePaused, numConnectedPlayers, etc.

function postJson(
  apiUrl: string,
  body: unknown,
  opts: { timeoutMs: number; token?: string }
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    let u: URL;
    try {
      u = new URL(`${apiUrl.replace(/\/+$/, '')}/api/v1/`);
    } catch (err) {
      reject(err);
      return;
    }
    const data = Buffer.from(JSON.stringify(body));
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Content-Length': String(data.length),
    };
    if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`;

    const req = https.request(
      {
        hostname: u.hostname,
        port: u.port || 443,
        path: u.pathname,
        method: 'POST',
        headers,
        rejectUnauthorized: false,
        timeout: opts.timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : null });
          } catch (err) {
            reject(err);
          }
        });
        res.on('error', reject);
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

export interface HealthCheckResult {
  reachable: boolean;
  health?: 'healthy' | 'slow';
  error?: string;
  raw?: unknown;
}

export async function healthCheck(apiUrl: string, timeoutMs = 5000): Promise<HealthCheckResult> {
  try {
    const res = await postJson(
      apiUrl,
      { function: 'HealthCheck', data: { clientCustomData: '' } },
      { timeoutMs }
    );
    if (res.status !== 200) return { reachable: false, error: `HTTP ${res.status}`, raw: res.body };
    const health = res.body?.data?.health;
    return { reachable: true, health, raw: res.body };
  } catch (err: any) {
    return { reachable: false, error: err?.message ?? String(err) };
  }
}

export interface ServerStateResult {
  reachable: boolean;
  isGamePaused?: boolean;
  numConnectedPlayers?: number;
  playerLimit?: number;
  averageTickRate?: number;
  isGameRunning?: boolean;
  error?: string;
  raw?: unknown;
}

export async function queryServerState(
  apiUrl: string,
  token: string,
  timeoutMs = 5000
): Promise<ServerStateResult> {
  try {
    const res = await postJson(
      apiUrl,
      { function: 'QueryServerState' },
      { timeoutMs, token }
    );
    if (res.status !== 200) return { reachable: false, error: `HTTP ${res.status}`, raw: res.body };
    const s = res.body?.data?.serverGameState ?? {};
    return {
      reachable: true,
      isGamePaused: s.isGamePaused,
      numConnectedPlayers: s.numConnectedPlayers,
      playerLimit: s.playerLimit,
      averageTickRate: s.averageTickRate,
      isGameRunning: s.isGameRunning,
      raw: res.body,
    };
  } catch (err: any) {
    return { reachable: false, error: err?.message ?? String(err) };
  }
}

export interface LoginResult {
  ok: boolean;
  token?: string;
  error?: string;
  raw?: unknown;
}

// PasswordlessLogin — works when no client password is set on the server.
// privilegeLevel: "Client" (default), "Administrator", or "InitialAdmin" (only on a fresh
// unclaimed server). Most uses want "Client" for read-only API access.
export async function passwordlessLogin(
  apiUrl: string,
  privilegeLevel: 'Client' | 'Administrator' | 'InitialAdmin' = 'Client',
  timeoutMs = 5000
): Promise<LoginResult> {
  try {
    const res = await postJson(
      apiUrl,
      { function: 'PasswordlessLogin', data: { MinimumPrivilegeLevel: privilegeLevel } },
      { timeoutMs }
    );
    if (res.status !== 200) {
      const errMsg = (res.body as any)?.errorMessage ?? `HTTP ${res.status}`;
      return { ok: false, error: errMsg, raw: res.body };
    }
    const token = (res.body as any)?.data?.authenticationToken;
    if (!token) return { ok: false, error: 'no authenticationToken in response', raw: res.body };
    return { ok: true, token, raw: res.body };
  } catch (err: any) {
    return { ok: false, error: err?.message ?? String(err) };
  }
}

// PasswordLogin — for servers that have a client password set.
export async function passwordLogin(
  apiUrl: string,
  password: string,
  privilegeLevel: 'Client' | 'Administrator' = 'Client',
  timeoutMs = 5000
): Promise<LoginResult> {
  try {
    const res = await postJson(
      apiUrl,
      {
        function: 'PasswordLogin',
        data: { MinimumPrivilegeLevel: privilegeLevel, Password: password },
      },
      { timeoutMs }
    );
    if (res.status !== 200) {
      const errMsg = (res.body as any)?.errorMessage ?? `HTTP ${res.status}`;
      return { ok: false, error: errMsg, raw: res.body };
    }
    const token = (res.body as any)?.data?.authenticationToken;
    if (!token) return { ok: false, error: 'no authenticationToken in response', raw: res.body };
    return { ok: true, token, raw: res.body };
  } catch (err: any) {
    return { ok: false, error: err?.message ?? String(err) };
  }
}

// One-shot diagnostic emitted to stderr when an FRM call is slow.
// Uses HealthCheck (no auth) by default; if a token is provided, uses QueryServerState
// for richer info (player count + paused flag).
export async function emitSlowCallDiagnostic(
  apiUrl: string,
  endpointLabel: string,
  token?: string
): Promise<void> {
  if (token) {
    const s = await queryServerState(apiUrl, token, 4000);
    if (!s.reachable) {
      process.stderr.write(
        `[frm] ${endpointLabel} slow; Satisfactory HTTPS API unreachable: ${s.error}\n`
      );
      return;
    }
    if (s.isGamePaused || s.numConnectedPlayers === 0) {
      process.stderr.write(
        `[frm] ${endpointLabel} slow; Satisfactory game is PAUSED (${s.numConnectedPlayers ?? 0} players online). FRM endpoints don't respond while paused — connect a player to resume.\n`
      );
      return;
    }
    process.stderr.write(
      `[frm] ${endpointLabel} slow; Satisfactory server is running normally (${s.numConnectedPlayers} players, tick ${s.averageTickRate?.toFixed?.(1)}). FRM may be processing a heavy query.\n`
    );
    return;
  }

  const h = await healthCheck(apiUrl, 4000);
  if (!h.reachable) {
    process.stderr.write(
      `[frm] ${endpointLabel} slow; Satisfactory HTTPS API unreachable: ${h.error}\n`
    );
    return;
  }
  if (h.health === 'slow') {
    process.stderr.write(
      `[frm] ${endpointLabel} slow; Satisfactory server reports tick rate "slow" (game may be paused or under load).\n`
    );
    return;
  }
  process.stderr.write(
    `[frm] ${endpointLabel} slow; Satisfactory HealthCheck=${h.health ?? 'unknown'}. If "healthy" but FRM still hangs, the game is likely paused (no players online).\n`
  );
}
