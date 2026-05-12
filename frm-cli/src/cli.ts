#!/usr/bin/env node
import { Command, CommanderError } from 'commander';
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
import { zoneGraph } from './commands/zoneGraph.js';
import { navigateTo } from './commands/navigateTo.js';
import { buildRecipeDb, formatRecipeDb } from './commands/recipeDb.js';
import { solvePlan, type PlanResult } from './commands/plan.js';
import { renderTo } from './render/index.js';
import { renderPlanTree } from './render/planTree.js';
import { renderPowerBars } from './render/powerBars.js';
import { buildMapLayout } from './render/mapLayout.js';
import { renderFactoryMapAscii } from './render/factoryMapAscii.js';
import type { FrmPlayer } from './frm-types.js';
import { fetchFactory } from './commands/reads.js';
import { get, post, FrmError } from './client.js';
import { healthCheck, queryServerState, passwordlessLogin, passwordLogin } from './serverState.js';
import { appendErrorLog, classifyError, type ErrorClass } from './errorLog.js';
import { beltSaturation } from './commands/beltSaturation.js';
import { factoryHealth } from './commands/factoryHealth.js';
import type { HealthState } from './commands/factoryHealth.js';
import { factoryDepth } from './commands/factoryDepth.js';
import { beltItems } from './commands/beltItems.js';
import { pipeLoops } from './commands/pipeLoops.js';
import { zoneCoherence } from './commands/zoneCoherence.js';
import { readErrors } from './commands/errors.js';

// Per-invocation context for error logging; written by preAction hook, read by die/catch.
const _ctx = {
  command: undefined as string | undefined,
  startedAt: undefined as number | undefined,
};
// Guard against double-logging when .catch() logs then calls die().
let _logged = false;

function out(data: unknown): void {
  process.stdout.write(JSON.stringify(data, null, 2) + '\n');
}

function die(msg: string, code = 1, errClass?: ErrorClass): never {
  process.stderr.write(`Error: ${msg}\n`);
  if (!_logged) {
    _logged = true;
    appendErrorLog({
      command: _ctx.command,
      class: errClass ?? 'user-input',
      message: msg,
      durationMs: _ctx.startedAt !== undefined ? Date.now() - _ctx.startedAt : undefined,
      exitCode: code,
    });
  }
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

// Convert commander's internal process.exit() calls (parse errors, unknown commands)
// to thrown CommanderError so they reach .catch() and can be logged.
program.exitOverride();

program.hook('preAction', (_thisCmd, actionCmd) => {
  _ctx.command = actionCmd.name();
  _ctx.startedAt = Date.now();
});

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
  .option('--format <fmt>', 'Output format: json (default) | bars', 'json')
  .action(async (opts) => {
    const data = await reads.power(cfg());
    renderTo(opts.format as string, data, {
      json: (d) => out(d),
      bars: (d) => renderPowerBars(d as import('./frm-types.js').FrmPowerCircuit[]),
    });
  });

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

program.command('lifts')
  .description('Conveyor lifts (vertical belts). --disconnected surfaces lifts with an unconnected end')
  .option('--disconnected', 'Show only lifts with at least one unconnected end')
  .option('--top <n>', 'Limit results')
  .action(async (opts) => {
    out(await reads.lifts(cfg(), {
      disconnected: opts.disconnected === true,
      top: num(opts.top),
    }));
  });

program.command('markers')
  .description('Player-placed map markers')
  .option('--name <name>', 'Filter by marker name (case-insensitive substring)')
  .option('--top <n>', 'Limit results')
  .action(async (opts) => {
    out(await reads.markers(cfg(), {
      name: opts.name as string | undefined,
      top: num(opts.top),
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
  .option('--target <item[:rate]>', 'Target item name or className with optional rate (repeatable for multi-target, e.g. --target "Iron Plate:300" --target "Steel Ingot:720")', (v: string, acc: string[]) => [...acc, v], [] as string[])
  .option('--rate <n>', 'Target rate items/min — used when single --target without embedded rate')
  .option('--no-unlocked-only', 'Include locked recipes (default: unlocked recipes only)')
  .option('--weights <pairs>', 'Override resource weights, e.g. Desc_OreIron_C:2,Desc_OreCopper_C:1')
  .option('--input <pairs>', 'Pre-available inputs, e.g. "Iron Ingot:495,Coal:480" — solver draws from these before mining raw resources')
  .option('--force-input <pairs>', 'Forced inputs — solver must consume exactly these rates (equality constraint). Same format as --input')
  .option('--recipe <name>', 'Pin a specific recipe (repeatable). Removes competing recipes for that item from the LP pool.', (v: string, acc: string[]) => [...acc, v], [] as string[])
  .option('--multiplier <n>', 'Target N machines worth of output. Requires exactly one --recipe pin; computes rate = N × recipe output/min. Single-target only.')
  .option('--match-capacity', 'Subtract installed factory capacity for --target from --rate before solving (uses MaxProd). Single-target only.')
  .option('--format <fmt>', 'Output format: json (default) | tree', 'json')
  .option('--flat', '(--format tree only) Render flat collapsed-by-item view instead of DAG')
  .action(async (opts) => {
    const targetStrings = opts.target as string[];
    if (targetStrings.length === 0) die('--target is required');

    const db = await buildRecipeDb(cfg());

    // Parse --target strings: each may be "item" or "item:rate"
    const parsedTargets: Array<{ className: string; rate: number }> = [];
    for (const tStr of targetStrings) {
      const colonIdx = tStr.lastIndexOf(':');
      let itemStr: string;
      let rateStr: string | undefined;
      if (colonIdx !== -1) {
        const candidate = parseFloat(tStr.slice(colonIdx + 1));
        if (Number.isFinite(candidate) && candidate > 0) {
          itemStr = tStr.slice(0, colonIdx).trim();
          rateStr = tStr.slice(colonIdx + 1);
        } else {
          itemStr = tStr;
        }
      } else {
        itemStr = tStr;
      }

      // Rate resolution
      let resolvedRate: number;
      if (rateStr !== undefined) {
        resolvedRate = parseFloat(rateStr);
        if (!Number.isFinite(resolvedRate) || resolvedRate <= 0) die(`--target "${tStr}": invalid rate`);
        if (targetStrings.length === 1 && opts.rate !== undefined) die('specify rate either in --target item:rate or via --rate, not both');
        if (opts.multiplier !== undefined) die('specify rate either in --target item:rate or via --multiplier, not both');
      } else {
        if (targetStrings.length > 1) die(`--target "${tStr}": multi-target requires embedded rate, e.g. --target "${itemStr}:300"`);
        const hasRate = opts.rate !== undefined;
        const hasMultiplier = opts.multiplier !== undefined;
        if (hasRate && hasMultiplier) die('--rate and --multiplier are mutually exclusive');
        if (!hasRate && !hasMultiplier) die('--target without embedded rate requires --rate or --multiplier');
        if (hasRate) {
          resolvedRate = parseFloat(opts.rate as string);
          if (!Number.isFinite(resolvedRate) || resolvedRate <= 0) die('--rate must be a positive number');
        } else {
          resolvedRate = 0; // sentinel — replaced after recipe pin resolution below
        }
      }

      // Resolve item name → className
      let className = itemStr;
      if (!className.startsWith('Desc_')) {
        const q = className.toLowerCase();
        for (const [cn, name] of db.itemNames) {
          if (name.toLowerCase().includes(q)) { className = cn; break; }
        }
      }
      parsedTargets.push({ className, rate: resolvedRate });
    }

    const weightsRaw = opts.weights as string | undefined;
    const resourceWeights: Record<string, number> = {};
    if (weightsRaw) {
      for (const pair of weightsRaw.split(',')) {
        const [k, v] = pair.split(':');
        const w = parseFloat(v ?? '');
        if (k && Number.isFinite(w)) resourceWeights[k.trim()] = w;
      }
    }

    function parseInputPairs(raw: string): Record<string, number> {
      const result: Record<string, number> = {};
      for (const pair of raw.split(',')) {
        const colonIdx = pair.lastIndexOf(':');
        if (colonIdx === -1) continue;
        const itemStr = pair.slice(0, colonIdx).trim();
        const rate = parseFloat(pair.slice(colonIdx + 1));
        if (!itemStr || !Number.isFinite(rate) || rate <= 0) continue;
        let cn = itemStr;
        if (!cn.startsWith('Desc_')) {
          const q = cn.toLowerCase();
          for (const [itemCn, name] of db.itemNames) {
            if (name.toLowerCase().includes(q)) { cn = itemCn; break; }
          }
        }
        result[cn] = rate;
      }
      return result;
    }

    const inputBudgets = opts.input ? parseInputPairs(opts.input as string) : {};
    const forcedInputs = opts.forceInput ? parseInputPairs(opts.forceInput as string) : {};

    // Resolve --recipe pins: exact match first, then substring; error on ambiguity
    const pinnedRecipeClassNames: string[] = [];
    for (const pinRaw of (opts.recipe as string[])) {
      if (pinRaw.startsWith('Recipe_')) {
        pinnedRecipeClassNames.push(pinRaw);
        continue;
      }
      const q = pinRaw.toLowerCase();
      const exact = db.recipes.filter((r) => r.name.toLowerCase() === q);
      const matches = exact.length > 0 ? exact : db.recipes.filter((r) => r.name.toLowerCase().includes(q));
      if (matches.length === 0) die(`--recipe "${pinRaw}": no matching recipe found`);
      if (matches.length > 1 && exact.length === 0) {
        die(`--recipe "${pinRaw}": ambiguous — matches: ${matches.map((r) => r.name).join(', ')}. Use a more specific name or Recipe_ className.`);
      }
      pinnedRecipeClassNames.push(matches[0].className);
    }

    // --multiplier: compute rate = N × pinned recipe's output rate for the target item
    if (opts.multiplier !== undefined) {
      const mult = parseFloat(opts.multiplier as string);
      if (!Number.isFinite(mult) || mult <= 0) die('--multiplier must be a positive number');
      if (parsedTargets.length > 1) die('--multiplier only supports single-target plans');
      if (pinnedRecipeClassNames.length !== 1) die('--multiplier requires exactly one --recipe pin');
      const pinnedRecipe = db.recipes.find((r) => r.className === pinnedRecipeClassNames[0]);
      if (!pinnedRecipe) die('--multiplier: pinned recipe not found in DB');
      const { className: targetCn } = parsedTargets[0];
      const targetProduct = pinnedRecipe.products.find((p) => p.className === targetCn);
      if (!targetProduct) {
        die(`--multiplier: "${pinnedRecipe.name}" does not produce ${db.itemNames.get(targetCn) ?? targetCn}`);
      }
      parsedTargets[0] = { className: targetCn, rate: Math.round(mult * targetProduct.ratePerMin * 1000) / 1000 };
    }

    // --match-capacity: only valid for single-target
    let currentCapacity: number | undefined;
    let planTargets = parsedTargets;
    if (opts.matchCapacity) {
      if (parsedTargets.length > 1) die('--match-capacity only supports single-target plans');
      const { className: targetCn, rate: targetRate } = parsedTargets[0];
      const machines = await fetchFactory(cfg());
      currentCapacity = 0;
      const recipeFilterActive = pinnedRecipeClassNames.length > 0;
      let recipeMatchCount = 0;
      for (const m of machines) {
        if (!m.isConfigured || m.isPaused) continue;
        if (recipeFilterActive && !pinnedRecipeClassNames.includes(m.recipeClassName)) continue;
        for (const prod of m.production ?? []) {
          if (prod.ClassName === targetCn) {
            currentCapacity += prod.MaxProd ?? 0;
            recipeMatchCount++;
          }
        }
      }
      if (recipeFilterActive && recipeMatchCount === 0) {
        process.stderr.write(`Warning: no installed machines running pinned recipes produce ${db.itemNames.get(targetCn) ?? targetCn} — currentCapacity will be 0\n`);
      }
      const deltaRate = Math.max(0, targetRate - currentCapacity);
      if (deltaRate === 0) {
        const result: PlanResult = {
          feasible: true,
          targets: [{ item: db.itemNames.get(targetCn) ?? targetCn, className: targetCn, ratePerMin: targetRate }],
          objective: { type: 'weighted-resources', totalCost: 0 },
          production: [],
          totalPowerMW: 0,
          variablePowerMachineTypes: [],
          rawResources: [],
          sinkItems: [],
          currentCapacity: Math.round(currentCapacity * 1000) / 1000,
          deltaRate: 0,
          overshoot: Math.round((currentCapacity - targetRate) * 1000) / 1000,
        };
        renderTo(opts.format as string, result, {
          json: (r) => out(r),
          tree: (r) => renderPlanTree(r, { flat: opts.flat === true }),
        });
        return;
      }
      planTargets = [{ className: targetCn, rate: deltaRate }];
    }

    const result = await solvePlan(cfg(), {
      targets: planTargets,
      unlockedOnly: opts.unlockedOnly as boolean,
      resourceWeights,
      inputBudgets,
      forcedInputs,
      pinnedRecipeClassNames,
    });
    if (currentCapacity !== undefined) {
      const deltaRate = planTargets[0].rate;
      result.currentCapacity = Math.round(currentCapacity * 1000) / 1000;
      result.deltaRate = Math.round(deltaRate * 1000) / 1000;
    }
    renderTo(opts.format as string, result, {
      json: (r) => out(r),
      tree: (r) => renderPlanTree(r, { flat: opts.flat === true }),
    });
  });

program.command('schematics')
  .description('Schematics / tier progression')
  .action(async () => out(await reads.schematics(cfg())));

program.command('mods')
  .description('Installed mod list')
  .action(async () => out(await reads.mods(cfg())));

program.command('sink')
  .description('AWESOME Sink stats: coupons, points, progress to next coupon')
  .action(async () => out(await reads.sink(cfg())));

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
  .option('--format <fmt>', 'Output format: json (default) | map', 'json')
  .option('--min-buildings <n>', 'Min buildings per cluster shown on map (default 5)', '5')
  .option('--labels', 'Show inline cluster labels on map instead of numbered markers')
  .action(async (opts) => {
    const radius = num(opts.radius as string | undefined);
    const auto = opts.auto === true || radius === undefined;
    const map = await buildFactoryMap(cfg(), {
      radius,
      auto,
      minSize: num(opts.min as string | undefined, 2),
      portPaddingCm: num(opts.portPad as string | undefined),
    });
    if (opts.format === 'map') {
      const cache = opts.cache ? writeCache(map) : null;
      if (cache) process.stderr.write(`Cached to ${cache}\n`);
      let players: FrmPlayer[] = [];
      try {
        players = (await reads.players(cfg())) as FrmPlayer[];
      } catch (e) {
        process.stderr.write(`Warning: could not fetch players: ${(e as Error).message}\n`);
      }
      const layout = buildMapLayout(map, players, { minBuildings: num(opts.minBuildings, 5) });
      process.stdout.write(renderFactoryMapAscii(layout, { labels: opts.labels === true }));
    } else {
      const cache = opts.cache ? writeCache(map) : null;
      out({ ...map, cachedTo: cache });
    }
  });

program.command('factory-zones')
  .description('List clusters from the factory-map cache (id + label + size + power + landmark)')
  .option('--format <fmt>', 'Output format: json (default) | map', 'json')
  .option('--min-buildings <n>', 'Min buildings per cluster shown on map (default 5)', '5')
  .option('--labels', 'Show inline cluster labels on map instead of numbered markers')
  .action(async (opts) => {
    const map = readCache();
    if (!map) die(`no cache at ${cachePath()}. Run \`frm factory-map\` first.`);
    if (opts.format === 'map') {
      let players: FrmPlayer[] = [];
      try {
        players = (await reads.players(cfg())) as FrmPlayer[];
      } catch (e) {
        process.stderr.write(`Warning: could not fetch players: ${(e as Error).message}\n`);
      }
      const layout = buildMapLayout(map, players, { minBuildings: num(opts.minBuildings, 5) });
      process.stdout.write(renderFactoryMapAscii(layout, { labels: opts.labels === true }));
    } else {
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
    }
  });

program.command('factory-zone')
  .description('On-demand live throughput / power / starved-recipe report for a cached zone')
  .argument('<id-or-label>', 'Zone id or label from frm factory-map')
  .action(async (target: string) => {
    out(await factoryZone(cfg(), target));
  });

program.command('zone-graph')
  .description('Inter-zone connectivity graph: drone soft edges + belt hard edges')
  .option('--no-belt-chains', 'Skip belt-graph fetch; return drone edges only')
  .action(async (opts) => {
    out(await zoneGraph(cfg(), { beltChains: opts.beltChains !== false }));
  });

program.command('belt-graph')
  .description('Stitch belt (or pipe) segments into connected chains')
  .option('--pipes', 'Use getPipes instead of getBelts')
  .option('--snap <cm>', 'Belt-to-belt snap radius in cm (default 10)')
  .option('--junction-snap <cm>', 'Belt-to-splitter/merger AABB margin in cm (default 100)')
  .option('--building-snap <cm>', 'Belt-to-building AABB margin in cm (default 100)')
  .option('--dangling', 'Show only chains with unconnected ends')
  .option('--stats', 'Return summary rows instead of full segment lists')
  .action(async (opts) => {
    out(await beltGraph(cfg(), {
      pipes: opts.pipes === true,
      snapRadiusCm: num(opts.snap as string | undefined, 10),
      junctionSnapCm: num(opts.junctionSnap as string | undefined, 100),
      buildingSnapCm: num(opts.buildingSnap as string | undefined, 100),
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

program.command('belt-saturation')
  .description('Find belt chains running at or near capacity (requires Throughput Monitors)')
  .option('--threshold <n>', 'Saturation ratio threshold 0–1 (default 0.95)')
  .option('--snap <cm>', 'Belt-to-belt snap radius in cm (default 10)')
  .option('--junction-snap <cm>', 'Belt-to-splitter/merger AABB margin in cm (default 100)')
  .option('--building-snap <cm>', 'Belt-to-building AABB margin in cm (default 100)')
  .action(async (opts) => {
    out(await beltSaturation(cfg(), {
      threshold: num(opts.threshold as string | undefined, 0.95),
      snapRadiusCm: num(opts.snap as string | undefined),
      junctionSnapCm: num(opts.junctionSnap as string | undefined),
      buildingSnapCm: num(opts.buildingSnap as string | undefined),
    }));
  });

program.command('factory-health')
  .description('Classify each configured building as healthy, output-clogged, input-limited, or input-limited-and-worse')
  .option('--state <state>', 'Filter to one health state (healthy|output-clogged|input-limited|input-limited-and-worse)')
  .option('--unhealthy', 'Exclude healthy buildings from output')
  .action(async (opts) => {
    out(await factoryHealth(cfg(), {
      state: opts.state as HealthState | undefined,
      unhealthyOnly: opts.unhealthy === true,
    }));
  });

program.command('factory-depth')
  .description('Annotate each building with its recipe depth (longest production chain from raw resources)')
  .option('--top <n>', 'Return only the N deepest buildings')
  .option('--min <n>', 'Return only buildings with recipeDepth >= n')
  .action(async (opts) => {
    out(await factoryDepth(cfg(), {
      top: num(opts.top as string | undefined),
      min: num(opts.min as string | undefined),
    }));
  });

program.command('belt-items')
  .description('Infer item attribution for each belt chain by intersecting source/destination recipes')
  .option('--chain <id>', 'Return attribution for a single chain ID')
  .option('--unresolved', 'Show only chains with no attribution (no building on either end)')
  .option('--snap <cm>', 'Belt-to-belt snap radius in cm (default 10)')
  .option('--junction-snap <cm>', 'Belt-to-splitter/merger AABB margin in cm (default 100)')
  .option('--building-snap <cm>', 'Belt-to-building AABB margin in cm (default 100)')
  .action(async (opts) => {
    out(await beltItems(cfg(), {
      chainId: num(opts.chain as string | undefined),
      unresolved: opts.unresolved === true,
      snapRadiusCm: num(opts.snap as string | undefined),
      junctionSnapCm: num(opts.junctionSnap as string | undefined),
      buildingSnapCm: num(opts.buildingSnap as string | undefined),
    }));
  });

program.command('pipe-loops')
  .description('Detect closed pipe loops vs open-ended pipe runs using undirected cycle detection')
  .option('--snap <cm>', 'Pipe segment snap radius in cm (default 10)')
  .option('--junction-snap <cm>', 'Pipe-to-junction snap radius in cm (default 500)')
  .option('--building-snap <cm>', 'Pipe-to-building AABB margin in cm (default 200)')
  .action(async (opts) => {
    out(await pipeLoops(cfg(), {
      snapRadiusCm: num(opts.snap as string | undefined),
      junctionSnapCm: num(opts.junctionSnap as string | undefined),
      buildingSnapCm: num(opts.buildingSnap as string | undefined),
    }));
  });

program.command('zone-coherence')
  .description('Cross-reference input-limited buildings in a zone against inbound belt saturation')
  .argument('<zone>', 'Zone ID or label substring (from factory-map)')
  .action(async (zone: string) => {
    out(await zoneCoherence(cfg(), zone));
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

program.command('navigate-to')
  .description('Ping a target coordinate every N seconds until the player arrives. Prints JSON on exit. NOTE: do not pass the global --timeout flag here — it sets the HTTP request timeout (ms) and will abort every iteration. Use --max-minutes for the loop deadline.')
  .argument('<x>', 'Target X (UE cm)')
  .argument('<y>', 'Target Y (UE cm)')
  .argument('[z]', 'Target Z (UE cm, default 0)')
  .option('--from <player>', 'Player name to track (default: DEFAULT_PLAYER from .env)')
  .option('--interval <s>', 'Ping interval in seconds (default 10)')
  .option('--arrival-radius <m>', 'Stop when within this many meters of target (default 10)')
  .option('--max-minutes <minutes>', 'Hard stop after N minutes regardless of arrival (max 5, default 5)')
  .option('--chat', 'Send a chat message on arrival')
  .option('--label <name>', 'Label used in the arrival chat message')
  .action(async (xArg: string, yArg: string, zArg: string | undefined, opts) => {
    const x = num(xArg);
    const y = num(yArg);
    if (x === undefined || y === undefined) die('navigate-to requires numeric <x> <y> coordinates');
    const maxMin = num(opts.maxMinutes as string | undefined) ?? 5;
    if (maxMin > 5) die('--max-minutes must be <= 5');
    if (maxMin <= 0) die('--max-minutes must be > 0');
    out(await navigateTo(cfg(), {
      x,
      y,
      z: num(zArg),
      from: opts.from as string | undefined,
      intervalS: num(opts.interval as string | undefined),
      arrivalRadiusM: num(opts.arrivalRadius as string | undefined),
      timeoutMinutes: maxMin,
      chat: opts.chat === true,
      label: opts.label as string | undefined,
    }));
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
    if (!sfApiUrl) die('SF_API_URL not set (env or --sf-api-url). Format: https://host:port', 1, 'config');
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
    if (!sfApiUrl) die('SF_API_URL not set (env or --sf-api-url). Format: https://host:port', 1, 'config');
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
  .argument('<op>', 'Sub-op: distance | nearest | bbox | nearest-landmark | cluster | inside | to-map | from-map | me | player | biome')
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
  .option('--g <n>', 'Effective gravity m/s² (default 11.76, per wiki empirical data)')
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
    };
    out(await hypertubeDispatch(cfg(), [op, ...args], flags));
  });

// ---- Diagnostics ----

program.command('errors')
  .description('Show recent CLI error log entries from ~/.frm/errors.jsonl')
  .option('--last <n>', 'Return last N entries (default 50)', '50')
  .option('--command <name>', 'Filter by command name')
  .option('--class <class>', 'Filter by error class: network | frm-api | config | user-input | runtime')
  .option('--since <iso>', 'Filter entries since ISO date (e.g. 2026-05-01)')
  .action((opts) => {
    out(readErrors({
      last: num(opts.last, 50),
      command: opts.command as string | undefined,
      class: opts.class as ErrorClass | undefined,
      since: opts.since as string | undefined,
    }));
  });

// ---- Entry point ----

program.parseAsync().catch((err) => {
  // exitOverride() causes commander to throw CommanderError for --help/--version (exit 0)
  // and parse errors (exit 1+). Don't log help/version display as an error.
  if (err instanceof CommanderError) {
    if (err.exitCode === 0) process.exit(0);
  }

  // Attempt to get config for host/token scrubbing; may fail if config itself is bad.
  let cfgForScrub: { url?: string; token?: string; sfApiToken?: string } | undefined;
  try { const c = cfg(); cfgForScrub = { url: c.url, token: c.token, sfApiToken: c.sfApiToken }; } catch {}

  const durationMs = _ctx.startedAt !== undefined ? Date.now() - _ctx.startedAt : undefined;
  if (err instanceof FrmError) {
    const msg = `[${err.endpoint}] ${err.message}`;
    _logged = true;
    appendErrorLog({
      command: _ctx.command,
      class: classifyError(err),
      message: msg,
      stack: err.stack,
      httpStatus: err.status,
      endpoint: err.endpoint,
      durationMs,
      exitCode: 1,
    }, cfgForScrub);
    die(msg);
  }
  const msg = err?.message ?? String(err);
  _logged = true;
  appendErrorLog({
    command: _ctx.command,
    class: classifyError(err),
    message: msg,
    stack: err?.stack,
    durationMs,
    exitCode: 1,
  }, cfgForScrub);
  die(msg);
});
