import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

function searchUp(start: string, depth = 6): string | null {
  let dir = resolve(start);
  for (let i = 0; i < depth; i++) {
    const candidate = resolve(dir, '.env');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function findEnvFile(): string | null {
  // Prefer .env relative to cwd (so `cd project; frm ...` works for a global install),
  // then fall back to walking up from the script location.
  return searchUp(process.cwd()) ?? searchUp(__dirname);
}

function loadDotEnv(): void {
  const path = findEnvFile();
  if (!path) return;
  const text = readFileSync(path, 'utf8');
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (!m) continue;
    const key = m[1];
    let val = m[2];
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

loadDotEnv();

export interface Config {
  url: string;
  token: string;
  timeoutMs: number;
  // Satisfactory dedicated server HTTPS API URL, e.g. https://216.158.233.130:27083.
  // Optional. If set, slow FRM calls trigger a diagnostic that probes this URL to
  // distinguish "FRM mod is slow" from "game is paused (no players online)".
  sfApiUrl?: string;
  // Optional Bearer token (Client privilege min) for richer pause diagnostics via
  // QueryServerState. Without it, the diagnostic uses HealthCheck (no auth).
  sfApiToken?: string;
}

export function getConfig(overrides: Partial<Config> = {}): Config {
  const url = overrides.url ?? process.env.FRM_URL;
  const token = overrides.token ?? process.env.FRM_AUTH_TOKEN;
  if (!url) throw new Error('FRM_URL not set (env or --url)');
  if (!token) throw new Error('FRM_AUTH_TOKEN not set (env or --token)');
  const sfApiUrl = overrides.sfApiUrl ?? process.env.SF_API_URL;
  const sfApiToken = overrides.sfApiToken ?? process.env.SF_API_TOKEN;
  return {
    url: url.replace(/\/+$/, ''),
    token,
    timeoutMs: overrides.timeoutMs ?? 15000,
    sfApiUrl: sfApiUrl?.replace(/\/+$/, ''),
    sfApiToken,
  };
}
