import http from 'node:http';
import { spawn } from 'node:child_process';
import { get } from '../client.js';
import type { Config } from '../env.js';
import type { FrmPlayer } from '../frm-types.js';
import { captureSnapshot, loadSnapshot, computeDiff, buildPrompt } from './sessionDiff.js';

type Payload = Record<string, string>;

// Handlers return zero or more prompts to spawn Claude for.
// Defined inside serve() so they close over knownOnline + model.
type Handler = (p: Payload) => Promise<string[]>;

const HOUR_MS = 60 * 60 * 1000;

// Returns null when FRM is unreachable — callers must skip state mutations on null.
async function fetchOnlinePlayers(cfg: Config): Promise<string[] | null> {
  try {
    const data = await get<FrmPlayer[]>(cfg, '/getPlayer');
    return (Array.isArray(data) ? data : [])
      .filter((p) => p.Online === true || p.Online === 'true' || p.Online === 1)
      .map((p) => String(p.Name ?? p.PlayerName ?? ''))
      .filter(Boolean);
  } catch {
    return null;
  }
}

// Max concurrent Claude subprocesses. Events that arrive when the cap is reached are
// dropped with a stderr log — prevents a noisy webhook source from forking unboundedly.
const MAX_SPAWNS = 4;
let activeSpawns = 0;

export async function serve(cfg: Config, opts: { port?: number; model?: string } = {}) {
  const port = opts.port ?? 7070;
  const model = opts.model ?? 'haiku';

  // Seed tracking set on startup so the first events have a baseline to diff against.
  const initial = await fetchOnlinePlayers(cfg);
  const knownOnline = new Set<string>(initial ?? []);
  process.stdout.write(
    `[session] tracking ${knownOnline.size} online player(s): ${[...knownOnline].join(', ') || 'none'}\n`
  );

  // Extension point: add new handlers here. Each receives the raw FRM payload and returns
  // an array of prompt strings (one per Claude spawn). Return [] to skip spawning entirely.
  const HANDLERS: Record<string, Handler> = {
    player_offline: async () => {
      const current = await fetchOnlinePlayers(cfg);
      if (current === null) {
        process.stderr.write('[session] FRM unavailable, skipping player_offline sync\n');
        return [];
      }
      const currentSet = new Set(current);
      const wentOffline = [...knownOnline].filter((n) => !currentSet.has(n));

      for (const n of wentOffline) knownOnline.delete(n);
      for (const n of current) knownOnline.add(n);

      for (const name of wentOffline) {
        await captureSnapshot(cfg, name);
        process.stdout.write(`[session] snapshot saved for "${name}"\n`);
      }
      return [];
    },

    player_online: async () => {
      const current = await fetchOnlinePlayers(cfg);
      if (current === null) {
        process.stderr.write('[session] FRM unavailable, skipping player_online sync\n');
        return [];
      }
      const cameOnline = current.filter((n) => !knownOnline.has(n));

      for (const n of current) knownOnline.add(n);

      const prompts: string[] = [];
      for (const name of cameOnline) {
        const prev = loadSnapshot(name);
        if (!prev) {
          await captureSnapshot(cfg, name);
          process.stdout.write(`[session] first login for "${name}", baseline captured — no summary yet\n`);
          continue;
        }

        const durationMs = Date.now() - new Date(prev.capturedAt).getTime();
        if (durationMs <= HOUR_MS) {
          await captureSnapshot(cfg, name);
          process.stdout.write(
            `[session] "${name}" was away ${Math.round(durationMs / 60000)}m — under 1h, skipping summary\n`
          );
          continue;
        }

        const curr = await captureSnapshot(cfg, name);
        const diff = await computeDiff(cfg, prev, curr);
        process.stdout.write(`[session] diff for "${name}": ${JSON.stringify(diff)}\n`);

        const prompt = buildPrompt(name, diff);
        if (!prompt) {
          process.stdout.write(`[session] nothing notable changed for "${name}", skipping summary\n`);
          continue;
        }
        prompts.push(prompt);
      }
      return prompts;
    },
  };

  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }

    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
    }
    const body = Buffer.concat(chunks).toString('utf8');

    let payload: Payload;
    try {
      payload = JSON.parse(body);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid JSON body' }));
      return;
    }

    const event = payload.event;
    const handler = HANDLERS[event];
    if (!handler) {
      process.stderr.write(`[frm serve] unhandled event: ${JSON.stringify(event)}\n`);
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Unknown event: ${event}`, known: Object.keys(HANDLERS) }));
      return;
    }

    const ts = new Date().toISOString();
    process.stdout.write(`[${ts}] event=${event}\n`);

    // Acknowledge before async work so FRM doesn't time out waiting.
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, event }));

    // Run handler and spawn Claude for each returned prompt. Exceptions are logged
    // to stderr (the 200 is already sent, so we can't signal failure to FRM).
    try {
      const prompts = await handler(payload);
      for (const prompt of prompts) {
        process.stdout.write(`[${ts}] → ${prompt.slice(0, 120)}...\n`);
        runClaude(prompt, model);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[frm serve] handler error for event=${event}: ${msg}\n`);
    }
  });

  return new Promise<void>((_, reject) => {
    server.on('error', (err) => {
      process.stderr.write(`[frm serve] server error: ${err.message}\n`);
      reject(err);
    });
    server.listen(port, '0.0.0.0', () => {
      process.stdout.write(`[frm serve] listening on port ${port}\n`);
      process.stdout.write(`[frm serve] webhook URL: http://${process.env.FRM_SERVE_HOST ?? '0.0.0.0'}:${port}\n`);
      process.stdout.write(`[frm serve] model: ${model}\n`);
      process.stdout.write(`[frm serve] known events: ${Object.keys(HANDLERS).join(', ')}\n`);
    });
  });
}

function runClaude(prompt: string, model: string): void {
  if (activeSpawns >= MAX_SPAWNS) {
    process.stderr.write(`[frm serve] spawn cap (${MAX_SPAWNS}) reached, dropping prompt\n`);
    return;
  }
  activeSpawns++;
  const child = spawn(
    'claude',
    ['--print', prompt, '--allowedTools', 'Bash', '--dangerously-skip-permissions', '--model', model],
    {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
      shell: false,
    }
  );

  child.stdout?.on('data', (d: Buffer) => process.stdout.write(`[claude] ${d}`));
  child.stderr?.on('data', (d: Buffer) => process.stderr.write(`[claude:err] ${d}`));
  child.on('exit', (code) => {
    activeSpawns--;
    process.stdout.write(`[claude] done (exit ${code ?? '?'})\n`);
  });
  child.on('error', (err) => process.stderr.write(`[claude:spawn] ${err.message}\n`));
}
