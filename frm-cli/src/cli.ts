#!/usr/bin/env node
import { getConfig } from './env.js';
import * as reads from './commands/reads.js';
import { status } from './commands/status.js';
import { ping, chat, pingHeading } from './commands/writes.js';
import { dispatch as coordDispatch } from './commands/coord.js';
import { buildFactoryMap, writeCache, readCache, cachePath } from './commands/factoryMap.js';
import { factoryZone } from './commands/factoryZone.js';
import { bottlenecks } from './commands/bottlenecks.js';
import { inputCheck } from './commands/inputCheck.js';
import { outputCheck } from './commands/outputCheck.js';
import { trainsHealth } from './commands/trainsHealth.js';
import { dispatch as hypertubeDispatch } from './commands/hypertube.js';
import { serve } from './commands/serve.js';
import { baselineAllPlayers } from './commands/sessionDiff.js';
import { beltGraph } from './commands/beltGraph.js';
import { buildRecipeDb, formatRecipeDb } from './commands/recipeDb.js';
import { solvePlan } from './commands/plan.js';
import { get, post, FrmError } from './client.js';
import { healthCheck, queryServerState, passwordlessLogin, passwordLogin } from './serverState.js';
import { withBench } from './bench/instrument.js';

const HELP = `
Usage: frm <command> [options]

Read commands (output JSON to stdout for piping into jq / ConvertFrom-Json):
  power                            Per-circuit power state
  prod [--starved] [--threshold N] Production stats
       [--item NAME] [--top N]     --starved filters ConsPercent < threshold (default 90)
  factory [--idle] [--recipe R]    Production buildings (assemblers, smelters, etc.)
          [--class C]              --idle = configured but not producing
  generators [--idle]              Power generators
  trains                           Trains, payloads, status
  signals [--invalid] [--top N]    Railroad signals with Aspect + BlockValid.
          [--aspect VAL]           --invalid filters BlockValid != RBV_Valid.
  trains-health                    Composite: trains with issues correlated with
                                   nearby signals (likely culprits).
  storage [--item NAME]            Storage container inventories
  throughput [--low-sat N]         Conveyor belt monitors. Saturation = measured/rated.
             [--min-confidence N]  --low-sat 0.7 = belts under 70%% utilized.
             [--item NAME] [--top N]
  splitters [--item NAME] [--all]  Smart splitters + priority mergers with their rules.
            [--type smart-splitter|priority-merger]
            [--near BUILDING_ID]   --all also includes plain mergers (no rules).
            [--radius CM]          --near filters to splitters/mergers within radius
                                   (default 1500 cm = 15m) of a target building. In
                                   --near mode, plain splitters are included; smart
                                   and priority-merger types are tagged suspect.
  players                          All players (online + offline)
  resources                        Resource nodes (purity, exploited)
  artifacts [--type sphere|sloop]  Mercer Spheres + Somersloops in the world.
            [--top N]
  slugs [--color blue|yellow|      Power slugs (1/2/5 shards).
        purple] [--top N]
  research-trees [--state STATE]   MAM tree nodes. Default hides Purchased + Hidden.
                 [--tree NAME]     Use --all to include both.
                 [--all]
  recipes                          Recipe DB
  recipe-db [--unlocked-only]      Normalized manufacturing recipe DB with unlock state.
            [--item NAME]          --unlocked-only hides recipes from unpurchased milestones/alts.
                                   --item filters to recipes producing a matching item.
  plan --target ITEM --rate N      Production plan: recipe tree + machine counts for N/min of ITEM.
       [--unlocked-only]           Uses LP to minimize weighted raw-resource consumption.
       [--weights key:val,...]     --unlocked-only restricts to purchased recipes.
                                   --weights overrides per-item resource weights (e.g. Desc_OreIron_C:2).
  schematics                       Schematics / tier progression
  mods                             Installed mod list
  status                           Aggregate snapshot (power + prod + machines + alerts)
  factory-map [--radius N]         Cluster all producing buildings into named factory zones.
              [--auto] [--min N]   --auto picks radius from data; --min sets min cluster size (default 2).
              [--no-cache]         Caches result to .frm-cache/factory-map.json for factory-zone.
  belt-graph [--pipes]             Stitch belt (or pipe) segments into connected chains.
             [--snap N]            Belt-to-belt snap radius in cm (default 10).
             [--junction-snap N]   Belt-to-splitter/merger snap radius in cm (default 300).
             [--building-snap N]   Belt-to-building snap radius in cm (default 600).
             [--dangling]          Use --pipes for getPipes instead of getBelts.
             [--stats]             Belt mode also fetches getLifts, getSplitterMerger,
                                   and getFactory to annotate chain endpoints.
                                   --dangling shows only chains with unconnected ends.
                                   --stats returns summary rows instead of full segment
                                   lists. Check avgSegmentsPerChain: >> 1 = FRM returns
                                   individual pieces; ≈ 1 = FRM returns full runs.
  bottlenecks [--threshold N]      Classify each starved item as producer-starved,
              [--top N]            producer-capped, or distribution-issue. Surfaces
                                   saturated belts globally. Headline diagnostic.
  input-check [--recipe NAME]      Per-machine input diagnostic. Diffs recipe
              [--id BUILDING_ID]   ingredients vs actual inputInventory; flags
              [--threshold N]      missing/empty/low/full slots. Sorted by
                                   productivity ascending. Default threshold 99
                                   skips machines at full efficiency. Use this
                                   first when productivity is 0% — missing slots
                                   indicate splitter/belt misconnections.
  output-check [--recipe NAME]     Per-machine output diagnostic. Flags machines
               [--id BUILDING_ID]  with full or near-full output buffers,
               [--liquid-only]     especially liquid clogs (refineries halt when
               [--threshold N]     output pipes can't drain). --liquid-only filters
                                   to machines with at least one liquid output.
  factory-zone <id|label>          On-demand live throughput / power / starved-recipe report
                                   for a cluster from the cached map.
  factory-zones                    List clusters from the cache (id + label + size).
  endpoints                        Probe known FRM endpoints, report which respond
  login [--password P]             Generate a Satisfactory dedicated server API token.
        [--level Client|            Default level=Client. Uses PasswordlessLogin if no
        Administrator|InitialAdmin] password given, else PasswordLogin. Outputs the
                                   token; copy it to SF_API_TOKEN in your .env.
                                   Requires SF_API_URL.
  server-state                     Probe the Satisfactory dedicated server's HTTPS
                                   API (HealthCheck, or QueryServerState if a token
                                   is set). Useful when FRM endpoints hang — server
                                   pauses when no players are online, and FRM stops
                                   responding in that state.
                                   Requires SF_API_URL=https://host:port (game port).
                                   Optional SF_API_TOKEN for richer info.
  get <endpoint>                   Raw passthrough, e.g. \`frm get getCrateInv\`
  session-baseline                 Capture a login snapshot for every known player right now.
                                   Run this once before starting \`frm serve\` so all players
                                   get a summary on their next login.
  serve [--port N] [--model M]     Start webhook receiver (default port 7070).
                                   FRM posts to this; Claude handles each event.
                                   Default model: haiku.

Write commands:
  ping <x> <y> <z>                 Drop a world ping at coordinates
  ping-heading --heading DEG       Ping a point in a heading direction from a
               [--distance M]      player so the compass shows the heading.
               [--from me|<name>]  Compass: 0°=N, 90°=E, 180°=S, 270°=W.
                                   Defaults: distance 100m, from=me.
  chat <message>                   Send a chat message
  post <endpoint> <json>           Raw POST passthrough

Coord tooling (math + landmark lookup; reads stdin JSON for nearest/bbox):
  coord distance <x1> <y1> <x2> <y2> [<z1> <z2>] [--3d]
  coord nearest [<x> <y> [z]] [--from <player|me>] [--top N] [--3d]
                                   Reads JSON from stdin, ranks by distance
  coord bbox                       Bounding box of stdin JSON points
  coord nearest-landmark [<x> <y> [z]] [--from me] [--top N]
  coord cluster --radius N [--3d]  Group stdin points into spatial clusters
  coord inside <x> <y> [z] --bbox minX,minY,maxX,maxY[,minZ,maxZ]
  coord to-map <x> <y> [z]         Convert UE centimeters to meters (in-game map units)

Hypertube cannon planner / calculator:
  hypertube distance --entrances N [--angle DEG]
                                   Distance for N entrances at given launch angle (default 45°).
  hypertube entrances --distance M [--angle DEG]
                                   Minimum entrances to reach M meters at angle.
  hypertube velocity --entrances N
                                   Launch velocity in m/s and km/h.
  hypertube angle --entrances N --distance M
                                   Required launch angle (low + high arc) for given N + distance.
  hypertube plan <from> <to>       Approximate entrances + launch angle + heading for
            [--max-entrances 17]   a hypertube cannon between two refs. Pings launch
            [--snap-angle 5]       and predicted landing (no per-entrance pings).
            [--snap-heading 10]    <from>/<to> = "me", player name, factory-zone
            [--no-ping] [--g 5.88] id/label, or "x,y[,z]" coords.
  coord from-map <x> <y> [z]       Convert meters to UE centimeters
  coord me                         Default-player coordinates
  coord player <name>              Named-player coordinates

Global flags:
  --url <url>          Override FRM_URL
  --token <tok>        Override FRM_AUTH_TOKEN
  --timeout <ms>       Request timeout (default 15000)
  --sf-api-url <url>   Override SF_API_URL (e.g. https://216.158.233.130:27083)
  --sf-api-token <tok> Override SF_API_TOKEN (Bearer JWT for QueryServerState)
`.trim();

interface Flags {
  [key: string]: string | boolean | undefined;
}

// Flags that take a value (--flag <value>). Any flag NOT in this set is treated as
// boolean, preventing the parser from greedily eating a positional arg as a flag value
// (e.g. `frm chat --something hi` would previously eat "hi" as --something's value).
const VALUE_FLAGS = new Set([
  'url', 'token', 'timeout', 'sf-api-url', 'sf-api-token',
  'threshold', 'item', 'top', 'recipe', 'class', 'color', 'type', 'aspect',
  'low-sat', 'min-confidence', 'near', 'radius', 'min', 'port-pad',
  'snap', 'junction-snap', 'building-snap', 'model', 'port',
  'password', 'level', 'target', 'rate', 'weights',
  'heading', 'distance', 'from', 'max-entrances', 'snap-angle', 'snap-heading', 'g',
  'id',
]);

function parseArgs(argv: string[]): { positional: string[]; flags: Flags } {
  const positional: string[] = [];
  const flags: Flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      if (VALUE_FLAGS.has(key)) {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function num(v: unknown, fallback?: number): number | undefined {
  if (v === undefined || v === true || v === false) return fallback;
  const n = parseFloat(String(v));
  return Number.isFinite(n) ? n : fallback;
}

function out(data: unknown): void {
  process.stdout.write(JSON.stringify(data, null, 2) + '\n');
}

function die(msg: string, code = 1): never {
  process.stderr.write(`Error: ${msg}\n`);
  process.exit(code);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    console.log(HELP);
    return;
  }
  const { positional, flags } = parseArgs(argv);
  const command = positional[0];

  // SF-only commands: require SF_API_URL but NOT FRM_URL/FRM_AUTH_TOKEN.
  // Handle these before calling getConfig() so fresh installs can run `frm login`
  // without FRM credentials configured yet.
  const sfApiUrl = typeof flags['sf-api-url'] === 'string' ? flags['sf-api-url'] : process.env.SF_API_URL;
  const sfApiToken = typeof flags['sf-api-token'] === 'string' ? flags['sf-api-token'] : process.env.SF_API_TOKEN;

  if (command === 'login') {
    if (!sfApiUrl) die('SF_API_URL not set (env or --sf-api-url). Format: https://host:port');
    const password = typeof flags.password === 'string' ? flags.password : undefined;
    const levelInput = typeof flags.level === 'string' ? flags.level : 'Client';
    if (!['Client', 'Administrator', 'InitialAdmin'].includes(levelInput)) {
      die(`invalid --level: ${levelInput}. Must be Client, Administrator, or InitialAdmin.`);
    }
    const result = password
      ? await passwordLogin(sfApiUrl, password, levelInput as 'Client' | 'Administrator')
      : await passwordlessLogin(sfApiUrl, levelInput as 'Client' | 'Administrator' | 'InitialAdmin');
    if (!result.ok) die(`login failed: ${result.error}`);
    out({
      ok: true,
      token: result.token,
      level: levelInput,
      hint: 'Add this to your .env as: SF_API_TOKEN=<token>',
    });
    return;
  }

  if (command === 'server-state') {
    if (!sfApiUrl) die('SF_API_URL not set (env or --sf-api-url). Format: https://host:port');
    if (sfApiToken) {
      out(await queryServerState(sfApiUrl, sfApiToken));
    } else {
      out(await healthCheck(sfApiUrl));
    }
    return;
  }

  const cfg = getConfig({
    url: typeof flags.url === 'string' ? flags.url : undefined,
    token: typeof flags.token === 'string' ? flags.token : undefined,
    timeoutMs: num(flags.timeout, undefined),
    sfApiUrl,
    sfApiToken,
  });

  switch (command) {
    case 'power': out(await reads.power(cfg)); return;
    case 'power-usage': out(await reads.powerUsage(cfg)); return;
    case 'prod':
      out(await reads.prod(cfg, {
        starved: flags.starved === true,
        threshold: num(flags.threshold, 90),
        item: typeof flags.item === 'string' ? flags.item : undefined,
        top: num(flags.top),
      }));
      return;
    case 'factory':
      out(await reads.factory(cfg, {
        idle: flags.idle === true,
        recipe: typeof flags.recipe === 'string' ? flags.recipe : undefined,
        class: typeof flags.class === 'string' ? flags.class : undefined,
      }));
      return;
    case 'generators':
      out(await reads.generators(cfg, { idle: flags.idle === true }));
      return;
    case 'trains': out(await reads.trains(cfg)); return;
    case 'signals':
      out(await reads.signals(cfg, {
        aspect: typeof flags.aspect === 'string' ? flags.aspect : undefined,
        invalid: flags.invalid === true,
        top: num(flags.top),
      }));
      return;
    case 'trains-health': out(await trainsHealth(cfg)); return;
    case 'storage':
      out(await reads.storage(cfg, { item: typeof flags.item === 'string' ? flags.item : undefined }));
      return;
    case 'throughput':
      out(await reads.throughput(cfg, {
        lowSat: num(flags['low-sat']),
        minConfidence: num(flags['min-confidence']),
        item: typeof flags.item === 'string' ? flags.item : undefined,
        top: num(flags.top),
      }));
      return;
    case 'splitters':
      out(await reads.splitters(cfg, {
        item: typeof flags.item === 'string' ? flags.item : undefined,
        type: typeof flags.type === 'string' ? flags.type : undefined,
        all: flags.all === true,
        near: typeof flags.near === 'string' ? flags.near : undefined,
        radius: num(flags.radius),
      }));
      return;
    case 'input-check':
      out(await inputCheck(cfg, {
        recipe: typeof flags.recipe === 'string' ? flags.recipe : undefined,
        id: typeof flags.id === 'string' ? flags.id : undefined,
        threshold: num(flags.threshold),
      }));
      return;
    case 'output-check':
      out(await outputCheck(cfg, {
        recipe: typeof flags.recipe === 'string' ? flags.recipe : undefined,
        id: typeof flags.id === 'string' ? flags.id : undefined,
        liquidOnly: flags['liquid-only'] === true,
        threshold: num(flags.threshold),
      }));
      return;
    case 'players': out(await reads.players(cfg)); return;
    case 'resources': out(await reads.resources(cfg)); return;
    case 'artifacts':
      out(await reads.artifacts(cfg, {
        type: typeof flags.type === 'string' ? flags.type : undefined,
        top: num(flags.top),
      }));
      return;
    case 'slugs':
      out(await reads.slugs(cfg, {
        color: typeof flags.color === 'string' ? flags.color : undefined,
        top: num(flags.top),
      }));
      return;
    case 'research-trees':
      out(await reads.researchTrees(cfg, {
        state: typeof flags.state === 'string' ? flags.state : undefined,
        tree: typeof flags.tree === 'string' ? flags.tree : undefined,
        all: flags.all === true,
      }));
      return;
    case 'recipes': out(await reads.recipes(cfg)); return;
    case 'recipe-db': {
      const db = await buildRecipeDb(cfg);
      out(formatRecipeDb(db, {
        unlockedOnly: flags['unlocked-only'] === true,
        item: typeof flags.item === 'string' ? flags.item : undefined,
      }));
      return;
    }
    case 'plan': {
      const target = typeof flags.target === 'string' ? flags.target : undefined;
      const rate = num(flags.rate);
      if (!target) die('plan requires --target <item-name-or-className>');
      if (!rate || rate <= 0) die('plan requires --rate <N> (items per minute)');
      const weightsRaw = typeof flags.weights === 'string' ? flags.weights : undefined;
      const resourceWeights: Record<string, number> = {};
      if (weightsRaw) {
        for (const pair of weightsRaw.split(',')) {
          const [k, v] = pair.split(':');
          const w = parseFloat(v ?? '');
          if (k && Number.isFinite(w)) resourceWeights[k.trim()] = w;
        }
      }
      // Resolve target className: try exact match, then case-insensitive name search
      const db = await buildRecipeDb(cfg);
      let targetClassName = target;
      if (!target.startsWith('Desc_')) {
        const q = target.toLowerCase();
        for (const [cn, name] of db.itemNames) {
          if (name.toLowerCase().includes(q)) { targetClassName = cn; break; }
        }
      }
      out(await solvePlan(cfg, {
        targetClassName,
        targetRate: rate,
        unlockedOnly: flags['unlocked-only'] !== false,
        resourceWeights,
      }));
      return;
    }
    case 'schematics': out(await reads.schematics(cfg)); return;
    case 'mods': out(await reads.mods(cfg)); return;
    case 'status': out(await status(cfg)); return;
    case 'endpoints': out(await reads.endpoints(cfg)); return;
    case 'get': {
      const ep = positional[1];
      if (!ep) die('get requires an endpoint name');
      out(await get(cfg, ep));
      return;
    }
    case 'ping': {
      const x = num(positional[1]);
      const y = num(positional[2]);
      const z = num(positional[3]);
      if (x === undefined || y === undefined || z === undefined) die('ping requires <x> <y> <z>');
      const result = await ping(cfg, x, y, z);
      out({ ok: true, action: 'ping', x, y, z, response: result });
      return;
    }
    case 'ping-heading': {
      const heading = num(flags.heading);
      if (heading === undefined) die('ping-heading requires --heading DEG (0=north/+X, 90=east/+Y)');
      const distance = num(flags.distance, 100)!;
      const from = typeof flags.from === 'string' ? flags.from : 'me';
      out(await pingHeading(cfg, { from, heading, distanceM: distance }));
      return;
    }
    case 'chat': {
      const msg = positional.slice(1).join(' ');
      if (!msg) die('chat requires a message');
      const result = await chat(cfg, msg);
      out({ ok: true, action: 'chat', message: msg, response: result });
      return;
    }
    case 'factory-map': {
      const radius = num(flags.radius);
      const auto = flags.auto === true || radius === undefined;
      const minSize = num(flags.min, 2);
      const portPad = num(flags['port-pad']);
      const map = await buildFactoryMap(cfg, { radius, auto, minSize, portPaddingCm: portPad });
      let cache: string | null = null;
      if (flags['no-cache'] !== true) cache = writeCache(map);
      out({ ...map, cachedTo: cache });
      return;
    }
    case 'belt-graph':
      out(await beltGraph(cfg, {
        pipes: flags.pipes === true,
        snapRadiusCm: num(flags.snap, 10),
        junctionSnapCm: num(flags['junction-snap'], 300),
        buildingSnapCm: num(flags['building-snap'], 600),
        danglingOnly: flags.dangling === true,
        stats: flags.stats === true,
      }));
      return;
    case 'bottlenecks':
      out(await bottlenecks(cfg, {
        threshold: num(flags.threshold, 90),
        top: num(flags.top),
      }));
      return;
    case 'factory-zone': {
      const target = positional[1];
      if (!target) die('factory-zone requires <id|label>');
      out(await factoryZone(cfg, target));
      return;
    }
    case 'factory-zones': {
      const map = readCache();
      if (!map) die(`no cache at ${cachePath()}. Run \`frm factory-map\` first.`);
      out({
        cachePath: cachePath(),
        generatedAt: map.generatedAt,
        radius: map.radius,
        clusters: map.clusters.map((c) => ({
          id: c.id,
          label: c.label,
          buildings: c.memberIds.length,
          power: c.power,
          nearestLandmark: c.nearestLandmark,
        })),
      });
      return;
    }
    case 'session-baseline': {
      const written = await baselineAllPlayers(cfg);
      out({ baselined: written });
      return;
    }
    case 'serve': {
      await serve(cfg, {
        port: num(flags.port),
        model: typeof flags.model === 'string' ? flags.model : undefined,
      });
      return;
    }
    case 'coord': {
      out(await coordDispatch(cfg, positional.slice(1), flags));
      return;
    }
    case 'hypertube': {
      out(await hypertubeDispatch(cfg, positional.slice(1), flags));
      return;
    }
    case 'post': {
      const ep = positional[1];
      const body = positional[2];
      if (!ep) die('post requires <endpoint> <json>');
      let parsed: unknown = {};
      if (body) {
        try { parsed = JSON.parse(body); } catch { die(`invalid JSON body: ${body}`); }
      }
      out(await post(cfg, ep, parsed));
      return;
    }
    default:
      die(`unknown command: ${command}. Run: frm --help`);
  }
}

const argvForBench = process.argv.slice(2);
withBench(`command:${argvForBench[0] ?? 'help'}`, { argv: argvForBench }, main).catch((err) => {
  if (err instanceof FrmError) {
    die(`[${err.endpoint}] ${err.message}`);
  }
  die(err?.message ?? String(err));
});
