# CLAUDE.md

FRM CLI source — TypeScript wrapper around the FRM (Ficsit Remote Monitoring) mod's HTTP API for live Satisfactory dedicated-server telemetry. Ships the `frm` binary.

## What this repo is NOT

This is the source repo, not the gameplay workspace. Gameplay use, planning, triage flows, retros, and skills live in `C:\Users\antdi\satisfactory-engineer\`. Do not add skill directories, gameplay docs, or coach playbooks here.

## Build & dev

All commands run inside `frm-cli/` (the npm package root). `package.json` lives there, not at the repo root.

```
npm install          # install deps
npm run build        # tsc — emits dist/
npm run typecheck    # tsc --noEmit
npm run frm -- <cmd> # tsx src/cli.ts — dev loop, no rebuild needed
npm install -g .     # put `frm` on PATH (uses dist/cli.js via "bin")
```

There is no test script. `prepare` runs `tsc` on install. Dependencies: `commander` (CLI parser), `glpk.js` (LP solver for `frm plan`).

For a fast inner loop, prefer `npm run frm -- <cmd>` (tsx executes TS directly) over `build && frm`. For an install verification, do `npm run build && npm install -g .` and then run `frm` from elsewhere.

## Repo structure

```
frm-cli/
  package.json
  src/
    cli.ts            (747 lines) commander entry, all program.command(...) registrations
    client.ts         (77)        fetch wrapper, FrmError, GET/POST helpers
    env.ts            (70)        .env loading + Config resolution
    coord.ts          (276)       distance, bbox, DBSCAN, point-in-box, UE↔map conversions
    serverState.ts    (230)       Satisfactory dedicated-server HTTPS API (login / QueryServerState)
    frm-types.ts      (240)       INPUT types — raw FRM HTTP API shapes (PascalCase). See "Type-layer split" below.
    commands/
      reads.ts        (486)       per-endpoint wrappers (power, prod, factory, trains, …) + FactoryBuilding mapper
      status.ts                   aggregate snapshot
      writes.ts                   ping, chat, ping-heading (POST endpoints)
      inputCheck.ts / outputCheck.ts   per-machine input/output diagnostics
      bottlenecks.ts              classify starved items
      factoryMap.ts (727) / factoryZone.ts   DBSCAN-cluster buildings into named zones; live zone reports
      beltGraph.ts  (771)         stitch belt/pipe segments into chains
      plan.ts       (468)         LP-driven recipe planner (uses glpk.js)
      recipeDb.ts                 normalized recipe DB built from /getRecipes
      coord.ts      (198)         dispatch for `frm coord <op>`
      hypertube.ts  (357)         dispatch for `frm hypertube <op>`
      sessionDiff.ts              session-baseline snapshots
      trainsHealth.ts             trains correlated with nearby signals
      serve.ts                    HTTP server mode
    render/
      index.ts                    format dispatcher (json | tree | …)
      planTree.ts                 plan-result tree renderer
```

All commands print JSON to stdout via the `out()` helper in `cli.ts`. Errors go to stderr via `die()`.

## Type-layer split (read this before adding types)

There are two type layers, and `frm-types.ts` currently documents only one:

- **Input layer** (in `frm-types.ts`): raw FRM HTTP API responses, **PascalCase** (e.g. `FrmBuilding`, `FrmProdStat`, `FrmPowerCircuit`). These are also the JSON shape returned by `frm get <endpoint>` passthrough.
- **Output layer** (NOT yet typed): the reshaped objects each `frm <wrapper>` subcommand prints — lowercase + renamed + filtered. Today these are inferred locally (e.g. the `FactoryBuilding` interface inside `reads.ts`).

The plan to formalize this gap as `Frm<Name>Out` interfaces lives at `C:\Users\antdi\satisfactory-engineer\notes\shared\wrapper-schema-plan.md`. Read that before you add or refactor output types here — don't invent a parallel convention.

Do:
- Add new input shapes to `frm-types.ts` when you wrap a new FRM endpoint.
- Keep PascalCase in input types; the API returns it that way.

Don't:
- Mix output (post-transform) types into `frm-types.ts`. They belong in their own module per the plan above.
- camelCase fields in `frm-types.ts` — that masks API drift.

## Adding a new subcommand

1. Create `src/commands/<name>.ts`. Export an async function `(cfg: Config, opts) => Promise<Out>`.
2. Inside: fetch from `client.get(cfg, '/getX')` (use existing `FrmX` input types from `frm-types.ts`, add new ones if needed), transform, return a plain JSON-safe object.
3. Register in `cli.ts` under the appropriate section (`// ---- Read commands ----`, `// ---- Write commands ----`, etc.):
   ```ts
   program.command('my-cmd')
     .description('...')
     .option('--foo <n>', 'description')
     .action(async (opts) => out(await myCmd(cfg(), { foo: num(opts.foo) })));
   ```
4. Use `num()` for numeric flag parsing, `die()` for fatal errors, `out()` for stdout. Don't reinvent these.
5. If the command outputs a non-trivial shape, see the wrapper-schema-plan above before designing the return type.

## Coordinates & units

- UE centimeters throughout. `+X = East, +Y = South, +Z = Up`.
- Compass headings: `0° = N, 90° = E, 180° = S, 270° = W`.
- 1 in-game meter = 100 UE cm; same axes. `coord.ts` has `toMap`/`fromMap` helpers.
- Don't roll your own distance / bbox / nearest math — use the helpers in `src/coord.ts`. The dispatcher in `commands/coord.ts` exposes them as `frm coord <op>`.

## Roadmap

`frm-cli-capability-roadmap.md` at the repo root tracks shipped vs deferred capabilities. Check it before proposing a new subcommand — there may already be a planned shape worth matching.

## Don't

- Don't add gameplay docs, skill directories, or "common asks" tables here. That content lives in `satisfactory-engineer/`.
- Don't hand-roll arg parsing — commander owns it. If a subcommand needs subcommands of its own, follow the dispatcher pattern in `commands/coord.ts` / `commands/hypertube.ts`.
- Don't print non-JSON to stdout. Renderers (`render/`) may emit human-readable text for `--format tree`, but the default is always JSON for downstream piping (`| jq`, `| frm coord nearest`, etc.).
