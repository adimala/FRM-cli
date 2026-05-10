#!/usr/bin/env node
import { Command } from 'commander';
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
import { baselineAllPlayers } from './commands/sessionDiff.js';
import { beltGraph } from './commands/beltGraph.js';
import { buildRecipeDb, formatRecipeDb } from './commands/recipeDb.js';
import { solvePlan } from './commands/plan.js';
import { get, post, FrmError } from './client.js';
import { healthCheck, queryServerState, passwordlessLogin, passwordLogin } from './serverState.js';

function out(data: unknown): void {
  process.stdout.write(JSON.stringify(data, null, 2) + '\n');
}

function die(msg: string, code = 1): never {
  process.stderr.write(`Error: ${msg}\n`);
  process.exit(code);
}

function num(v: string | undefined, fallback?: number): number | undefined {
  if (v === undefined) return fallback;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}

const program = new Command('frm')
  .description('FRM CLI — live Satisfactory telemetry. All commands output JSON to stdout.')
  .option('--url <url>', 'Override FRM_URL')
  .option('--token <tok>', 'Override FRM_AUTH_TOKEN')
  .option('--timeout <ms>', 'Request timeout ms (default 15000)')
  .option('--sf-api-url <url>', 'Override SF_API_URL (e.g. https://host:port)')
  .option('--sf-api-token <tok>', 'Override SF_API_TOKEN (Bearer JWT for QueryServerState)');

if (process.argv.slice(2).length === 0) {
  // Print help synchronously before commander parses; no async needed.
  // (commander's parseAsync would also handle -h/--help automatically)
  process.argv.push('--help');
}

function cfg() {
  const g = program.opts();
  return getConfig({
    url: typeof g.url === 'string' ? g.url : undefined,
    token: typeof g.token === 'string' ? g.token : undefined,
    timeoutMs: typeof g.timeout === 'string' ? parseFloat(g.timeout) : undefined,
    sfApiUrl: typeof g.sfApiUrl === 'string' ? g.sfApiUrl : process.env.SF_API_URL,
    sfApiToken: typeof g.sfApiToken === 'string' ? g.sfApiToken : process.env.SF_API_TOKEN,
  });
}

// ---- Read commands ----

program.command('power')
  .description('Per-circuit power state')
  .action(async () => out(await reads.power(cfg())));

program.command('power-usage')
  .description('Power usage breakdown')
  .action(async () => out(await reads.powerUsage(cfg())));

program.command('prod')
  .description('Production stats. --starved filters ConsPercent < threshold (default 90)')
  .option('--starved', 'Filter items running below threshold')
  .option('--threshold <n>', 'Starved threshold % (default 90)')
  .option('--item <name>', 'Filter by item name')
  .option('--top <n>', 'Limit results')
  .action(async (opts) => {
    out(await reads.prod(cfg(), {
      starved: opts.starved === true,
      threshold: num(opts.threshold, 90),
      item: opts.item as string | undefined,
      top: num(opts.top),
    }));
  });

program.command('factory')
  .description('Production buildings (assemblers, smelters, etc.). --idle = configured but not producing')
  .option('--idle', 'Show only idle machines')
  .option('--recipe <name>', 'Filter by recipe name')
  .option('--class <name>', 'Filter by class name')
  .action(async (opts) => {
    out(await reads.factory(cfg(), {
      idle: opts.idle === true,
      recipe: opts.recipe as string | undefined,
      class: opts.class as string | undefined,
    }));
  });

program.command('generators')
  .description('Power generators')
  .option('--idle', 'Show only idle generators')
  .action(async (opts) => {
    out(await reads.generators(cfg(), { idle: opts.idle === true }));
  });

program.command('trains')
  .description('Trains, payloads, status')
  .action(async () => out(await reads.trains(cfg())));

program.command('signals')
  .description('Railroad signals with Aspect + BlockValid. --invalid filters BlockValid != RBV_Valid')
  .option('--invalid', 'Show only invalid signals')
  .option('--aspect <val>', 'Filter by aspect value')
  .option('--top <n>', 'Limit results')
  .action(async (opts) => {
    out(await reads.signals(cfg(), {
      aspect: opts.aspect as string | undefined,
      invalid: opts.invalid === true,
      top: num(opts.top),
    }));
  });

program.command('trains-health')
  .description('Trains with issues correlated with nearby signals (likely culprits)')
  .action(async () => out(await trainsHealth(cfg())));

program.command('storage')
  .description('Storage container inventories')
  .option('--item <name>', 'Filter by item name')
  .action(async (opts) => {
    out(await reads.storage(cfg(), { item: opts.item as string | undefined }));
  });

program.command('throughput')
  .description('Conveyor belt monitors. Saturation = measured/rated. --low-sat 0.7 = belts under 70% utilized')
  .option('--low-sat <n>', 'Show belts below this saturation (e.g. 0.7)')
  .option('--min-confidence <n>', 'Minimum confidence threshold')
  .option('--item <name>', 'Filter by item name')
  .option('--top <n>', 'Limit results')
  .action(async (opts) => {
    out(await reads.throughput(cfg(), {
      lowSat: num(opts.lowSat),
      minConfidence: num(opts.minConfidence),
      item: opts.item as string | undefined,
      top: num(opts.top),
    }));
  });

program.command('splitters')
  .description('Smart splitters + priority mergers with rules. --all includes plain mergers')
  .option('--item <name>', 'Filter by item name')
  .option('--type <type>', 'Filter by type: smart-splitter | priority-merger')
  .option('--all', 'Also include plain mergers (no rules)')
  .option('--near <building-id>', 'Filter to splitters/mergers within radius of building')
  .option('--radius <cm>', 'Search radius in cm when using --near (default 1500)')
  .action(async (opts) => {
    out(await reads.splitters(cfg(), {
      item: opts.item as string | undefined,
      type: opts.type as string | undefined,
      all: opts.all === true,
      near: opts.near as string | undefined,
      radius: num(opts.radius),
    }));
  });

program.command('input-check')
  .description('Per-machine input diagnostic. Diffs recipe ingredients vs actual inputInventory; flags missing/empty/low/full slots')
  .option('--recipe <name>', 'Filter by recipe name')
  .option('--id <building-id>', 'Filter to specific building')
  .option('--threshold <n>', 'Productivity threshold % — skip machines at or above (default 99)')
  .action(async (opts) => {
    out(await inputCheck(cfg(), {
      recipe: opts.recipe as string | undefined,
      id: opts.id as string | undefined,
      threshold: num(opts.threshold),
    }));
  });

program.command('output-check')
  .description('Per-machine output diagnostic. Flags machines with full/near-full output buffers')
  .option('--recipe <name>', 'Filter by recipe name')
  .option('--id <building-id>', 'Filter to specific building')
  .option('--liquid-only', 'Show only machines with at least one liquid output')
  .option('--threshold <n>', 'Buffer fullness threshold')
  .action(async (opts) => {
    out(await outputCheck(cfg(), {
      recipe: opts.recipe as string | undefined,
      id: opts.id as string | undefined,
      liquidOnly: opts.liquidOnly === true,
      threshold: num(opts.threshold),
    }));
  });

program.command('players')
  .description('All players (online + offline)')
  .action(async () => out(await reads.players(cfg())));

program.command('resources')
  .description('Resource nodes (purity, exploited)')
  .action(async () => out(await reads.resources(cfg())));

program.command('artifacts')
  .description('Mercer Spheres + Somersloops in the world')
  .option('--type <type>', 'Filter by type: sphere | sloop')
  .option('--top <n>', 'Limit results')
  .action(async (opts) => {
    out(await reads.artifacts(cfg(), {
      type: opts.type as string | undefined,
      top: num(opts.top),
    }));
  });

program.command('slugs')
  .description('Power slugs (1/2/5 shards)')
  .option('--color <color>', 'Filter by color: blue | yellow | purple')
  .option('--top <n>', 'Limit results')
  .action(async (opts) => {
    out(await reads.slugs(cfg(), {
      color: opts.color as string | undefined,
      top: num(opts.top),
    }));
  });

program.command('research-trees')
  .description('MAM tree nodes. Default hides Purchased + Hidden. Use --all to include both')
  .option('--state <state>', 'Filter by state')
  .option('--tree <name>', 'Filter by tree name')
  .option('--all', 'Include Purchased and Hidden nodes')
  .action(async (opts) => {
    out(await reads.researchTrees(cfg(), {
      state: opts.state as string | undefined,
      tree: opts.tree as string | undefined,
      all: opts.all === true,
    }));
  });

program.command('recipes')
  .description('Recipe DB')
  .action(async () => out(await reads.recipes(cfg())));

program.command('recipe-db')
  .description('Normalized manufacturing recipe DB with unlock state')
  .option('--unlocked-only', 'Hide recipes from unpurchased milestones/alts')
  .option('--item <name>', 'Filter to recipes producing a matching item')
  .action(async (opts) => {
    const db = await buildRecipeDb(cfg());
    out(formatRecipeDb(db, {
      unlockedOnly: opts.unlockedOnly === true,
      item: opts.item as string | undefined,
    }));
  });

program.command('plan')
  .description('Production plan: recipe tree + machine counts. Uses LP to minimize raw resource consumption')
  .requiredOption('--target <item>', 'Target item name or className (e.g. "Iron Plate" or Desc_IronPlate_C)')
  .requiredOption('--rate <n>', 'Target production rate in items/min')
  .option('--no-unlocked-only', 'Include locked recipes (default: unlocked recipes only)')
  .option('--weights <pairs>', 'Override resource weights, e.g. Desc_OreIron_C:2,Desc_OreCopper_C:1')
  .action(async (opts) => {
    const rate = num(opts.rate as string);
    if (!rate || rate <= 0) die('--rate must be a positive number');
    const weightsRaw = opts.weights as string | undefined;
    const resourceWeights: Record<string, number> = {};
    if (weightsRaw) {
      for (const pair of weightsRaw.split(',')) {
        const [k, v] = pair.split(':');
        const w = parseFloat(v ?? '');
        if (k && Number.isFinite(w)) resourceWeights[k.trim()] = w;
      }
    }
    const db = await buildRecipeDb(cfg());
    let targetClassName = opts.target as string;
    if (!targetClassName.startsWith('Desc_')) {
      const q = targetClassName.toLowerCase();
      for (const [cn, name] of db.itemNames) {
        if (name.toLowerCase().includes(q)) { targetClassName = cn; break; }
      }
    }
    out(await solvePlan(cfg(), {
      targetClassName,
      targetRate: rate,
      unlockedOnly: opts.unlockedOnly as boolean,
      resourceWeights,
    }));
  });

program.command('schematics')
  .description('Schematics / tier progression')
  .action(async () => out(await reads.schematics(cfg())));

program.command('mods')
  .description('Installed mod list')
  .action(async () => out(await reads.mods(cfg())));

program.command('status')
  .description('Aggregate snapshot (power + prod + machines + alerts)')
  .action(async () => out(await status(cfg())));

program.command('endpoints')
  .description('Probe known FRM endpoints, report which respond')
  .action(async () => out(await reads.endpoints(cfg())));

program.command('factory-map')
  .description('Cluster all producing buildings into named factory zones. Caches to .frm-cache/factory-map.json')
  .option('--radius <cm>', 'DBSCAN clustering radius in cm')
  .option('--auto', 'Auto-pick radius from data (default when --radius is omitted)')
  .option('--min <n>', 'Minimum cluster size (default 2)')
  .option('--no-cache', 'Skip writing the cache file')
  .option('--port-pad <cm>', 'Port detection padding in cm')
  .action(async (opts) => {
    const radius = num(opts.radius as string | undefined);
    const auto = opts.auto === true || radius === undefined;
    const map = await buildFactoryMap(cfg(), {
      radius,
      auto,
      minSize: num(opts.min as string | undefined, 2),
      portPaddingCm: num(opts.portPad as string | undefined),
    });
    const cache = opts.cache ? writeCache(map) : null;
    out({ ...map, cachedTo: cache });
  });

program.command('factory-zones')
  .description('List clusters from the factory-map cache (id + label + size + power + landmark)')
  .action(() => {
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
  });

program.command('factory-zone')
  .description('On-demand live throughput / power / starved-recipe report for a cached zone')
  .argument('<id-or-label>', 'Zone id or label from frm factory-map')
  .action(async (target: string) => {
    out(await factoryZone(cfg(), target));
  });

program.command('belt-graph')
  .description('Stitch belt (or pipe) segments into connected chains')
  .option('--pipes', 'Use getPipes instead of getBelts')
  .option('--snap <cm>', 'Belt-to-belt snap radius in cm (default 10)')
  .option('--junction-snap <cm>', 'Belt-to-splitter/merger snap radius in cm (default 300)')
  .option('--building-snap <cm>', 'Belt-to-building snap radius in cm (default 600)')
  .option('--dangling', 'Show only chains with unconnected ends')
  .option('--stats', 'Return summary rows instead of full segment lists')
  .action(async (opts) => {
    out(await beltGraph(cfg(), {
      pipes: opts.pipes === true,
      snapRadiusCm: num(opts.snap as string | undefined, 10),
      junctionSnapCm: num(opts.junctionSnap as string | undefined, 300),
      buildingSnapCm: num(opts.buildingSnap as string | undefined, 600),
      danglingOnly: opts.dangling === true,
      stats: opts.stats === true,
    }));
  });

program.command('bottlenecks')
  .description('Classify each starved item as producer-starved, producer-capped, or distribution-issue')
  .option('--threshold <n>', 'Starved threshold % (default 90)')
  .option('--top <n>', 'Limit results')
  .action(async (opts) => {
    out(await bottlenecks(cfg(), {
      threshold: num(opts.threshold as string | undefined, 90),
      top: num(opts.top as string | undefined),
    }));
  });

// ---- Write commands ----

program.command('ping')
  .description('Drop a world ping at coordinates')
  .argument('<x>', 'X coordinate (UE centimeters)')
  .argument('<y>', 'Y coordinate (UE centimeters)')
  .argument('<z>', 'Z coordinate (UE centimeters)')
  .action(async (xStr: string, yStr: string, zStr: string) => {
    const x = parseFloat(xStr);
    const y = parseFloat(yStr);
    const z = parseFloat(zStr);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      die('ping requires numeric <x> <y> <z> coordinates');
    }
    const result = await ping(cfg(), x, y, z);
    out({ ok: true, action: 'ping', x, y, z, response: result });
  });

program.command('ping-heading')
  .description('Ping a point in a compass direction from a player. Compass: 0°=N, 90°=E, 180°=S, 270°=W')
  .requiredOption('--heading <deg>', 'Compass heading in degrees')
  .option('--distance <m>', 'Distance in meters (default 100)')
  .option('--from <player>', 'Reference player name or "me" (default: me)')
  .action(async (opts) => {
    const heading = num(opts.heading as string);
    if (heading === undefined) die('--heading must be a number');
    out(await pingHeading(cfg(), {
      from: (opts.from as string | undefined) ?? 'me',
      heading,
      distanceM: num(opts.distance as string | undefined, 100)!,
    }));
  });

program.command('chat')
  .description('Send a chat message to all players')
  .argument('<message...>', 'Message text (multiple words OK)')
  .action(async (words: string[]) => {
    const msg = words.join(' ');
    const result = await chat(cfg(), msg);
    out({ ok: true, action: 'chat', message: msg, response: result });
  });

// ---- Raw passthrough ----

program.command('get')
  .description('Raw GET passthrough, e.g. `frm get getCrateInv`')
  .argument('<endpoint>', 'FRM endpoint name')
  .action(async (endpoint: string) => {
    out(await get(cfg(), endpoint));
  });

program.command('post')
  .description('Raw POST passthrough')
  .argument('<endpoint>', 'FRM endpoint name')
  .argument('[body]', 'JSON body (default: {})')
  .action(async (endpoint: string, body?: string) => {
    let parsed: unknown = {};
    if (body) {
      try { parsed = JSON.parse(body); } catch { die(`invalid JSON body: ${body}`); }
    }
    out(await post(cfg(), endpoint, parsed));
  });

// ---- SF-only commands (no FRM credentials needed) ----

program.command('login')
  .description('Generate a Satisfactory dedicated server API token. Requires SF_API_URL')
  .option('--password <p>', 'Server password (omit for passwordless login)')
  .option('--level <level>', 'Auth level: Client | Administrator | InitialAdmin (default: Client)')
  .action(async (opts) => {
    const g = program.opts();
    const sfApiUrl = typeof g.sfApiUrl === 'string' ? g.sfApiUrl : process.env.SF_API_URL;
    if (!sfApiUrl) die('SF_API_URL not set (env or --sf-api-url). Format: https://host:port');
    const level = (opts.level as string | undefined) ?? 'Client';
    if (!['Client', 'Administrator', 'InitialAdmin'].includes(level)) {
      die(`invalid --level: ${level}. Must be Client, Administrator, or InitialAdmin.`);
    }
    const password = opts.password as string | undefined;
    const result = password
      ? await passwordLogin(sfApiUrl, password, level as 'Client' | 'Administrator')
      : await passwordlessLogin(sfApiUrl, level as 'Client' | 'Administrator' | 'InitialAdmin');
    if (!result.ok) die(`login failed: ${result.error}`);
    out({ ok: true, token: result.token, level, hint: 'Add this to your .env as: SF_API_TOKEN=<token>' });
  });

program.command('server-state')
  .description('Probe the Satisfactory dedicated server HTTPS API. Requires SF_API_URL')
  .action(async () => {
    const g = program.opts();
    const sfApiUrl = typeof g.sfApiUrl === 'string' ? g.sfApiUrl : process.env.SF_API_URL;
    const sfApiToken = typeof g.sfApiToken === 'string' ? g.sfApiToken : process.env.SF_API_TOKEN;
    if (!sfApiUrl) die('SF_API_URL not set (env or --sf-api-url). Format: https://host:port');
    out(sfApiToken
      ? await queryServerState(sfApiUrl, sfApiToken)
      : await healthCheck(sfApiUrl));
  });

// ---- Session ----

program.command('session-baseline')
  .description('Capture a login snapshot for every known player. Run once before frm serve')
  .action(async () => {
    const written = await baselineAllPlayers(cfg());
    out({ baselined: written });
  });

// ---- Coord subcommands ----

program.command('coord')
  .description('Coordinate math + landmark lookup. Reads stdin JSON for nearest/bbox/cluster')
  .argument('<op>', 'Sub-op: distance | nearest | bbox | nearest-landmark | cluster | inside | to-map | from-map | me | player')
  .argument('[args...]', 'Positional args (coordinates or player name)')
  .option('--from <player>', 'Reference player: "me" or player name')
  .option('--top <n>', 'Limit results')
  .option('--3d', 'Use 3D distance')
  .option('--radius <cm>', 'Cluster radius in cm')
  .option('--bbox <coords>', 'Bounding box: minX,minY,maxX,maxY[,minZ,maxZ]')
  .addHelpText('after', `
Examples:
  frm resources | frm coord nearest --from me --top 3
  frm coord distance 100 200 300 400
  frm coord cluster --radius 50000`)
  .action(async (op: string, args: string[], opts) => {
    const flags: Record<string, string | boolean | undefined> = {
      from: opts.from as string | undefined,
      top: opts.top as string | undefined,
      '3d': opts['3d'] === true,
      radius: opts.radius as string | undefined,
      bbox: opts.bbox as string | undefined,
    };
    out(await coordDispatch(cfg(), [op, ...args], flags));
  });

// ---- Hypertube subcommands ----

program.command('hypertube')
  .description('Hypertube cannon planner / calculator')
  .argument('<op>', 'Sub-op: distance | entrances | velocity | angle | plan')
  .argument('[args...]', 'Additional args (e.g. <from> <to> for plan sub-op)')
  .option('--entrances <n>', 'Number of entrances')
  .option('--distance <m>', 'Distance in meters')
  .option('--angle <deg>', 'Launch angle in degrees (default 45)')
  .option('--max-entrances <n>', 'Max entrances to try (default 17)')
  .option('--snap-angle <n>', 'Angle snap degrees (default 5)')
  .option('--snap-heading <n>', 'Heading snap degrees (default 10)')
  .option('--no-ping', 'Skip pinging launch/landing')
  .option('--g <n>', 'Effective gravity m/s² (default 5.88)')
  .option('--from <ref>', 'Origin ref: "me", player name, zone id/label, or x,y[,z]')
  .addHelpText('after', `
Examples:
  frm hypertube plan me "Steel Zone"
  frm hypertube entrances --distance 500
  frm hypertube distance --entrances 8 --angle 30`)
  .action(async (op: string, args: string[], opts) => {
    const flags: Record<string, string | boolean | undefined> = {
      entrances: opts.entrances as string | undefined,
      distance: opts.distance as string | undefined,
      angle: opts.angle as string | undefined,
      'max-entrances': opts.maxEntrances as string | undefined,
      'snap-angle': opts.snapAngle as string | undefined,
      'snap-heading': opts.snapHeading as string | undefined,
      'no-ping': opts.ping === false,
      g: opts.g as string | undefined,
      from: opts.from as string | undefined,
    };
    out(await hypertubeDispatch(cfg(), [op, ...args], flags));
  });

// ---- Entry point ----

program.parseAsync().catch((err) => {
  if (err instanceof FrmError) {
    die(`[${err.endpoint}] ${err.message}`);
  }
  die(err?.message ?? String(err));
});
