# FRM-CLI Algorithms

Inventory of the algorithms that power `frm` subcommands, grouped by category. Each entry cites `file:line` in `frm-cli/src/`. Usage examples are real invocations from `satisfactory-engineer/` skills.

## Contents

1. [Spatial primitives](#1-spatial-primitives)
2. [Clustering — the two-pass DBSCAN](#2-clustering--the-two-pass-dbscan)
3. [Belt/pipe graph stitching](#3-beltpipe-graph-stitching)
4. [LP recipe planner](#4-lp-recipe-planner)
5. [Diagnostic / classification](#5-diagnostic--classification)
6. [Hypertube ballistics](#6-hypertube-ballistics)
7. [Tunables cheat sheet](#7-tunables-cheat-sheet)

Coordinate convention throughout: UE centimetres, `+X = East, +Y = South, +Z = Up`; 1 in-game metre = 100 cm.

## Why any of this exists (in-game framing)

A late-game Satisfactory save has thousands of buildings, dozens of recipes running in parallel, multi-station train networks, hypertube highways, and power grids that brown out from a single overclocked Smelter. The base game gives you almost no aggregate visibility — you watch a single machine's UI panel or stare at the map. FRM exposes raw telemetry; `frm-cli` turns that telemetry into the four questions a player actually asks:

- **"Where is my stuff?"** — clustering turns 3,000 building coordinates into ~30 named zones.
- **"Why is X starved / idle?"** — diagnostic classifiers walk inputs, outputs, throughput monitors, and power state to pin the root cause.
- **"What should I build to hit a target rate?"** — the LP solver picks recipes and machine counts under resource scarcity.
- **"How do I physically get there?"** — belt-graph stitching follows items through the network; hypertube ballistics tells you how many entrances launch you to a given cluster.

The rest of this doc is how each algorithm answers one of those four questions.

---

## 1. Spatial primitives

Foundational geometry in `src/coord.ts` and `src/coord-geom.ts`. CLAUDE.md forbids re-implementing these — call the helpers.

| Helper | Location | Purpose |
|---|---|---|
| `distance2D` / `distance3D` | `coord.ts:16–27` | Euclidean distance (XY or XYZ). |
| `bbox` | `coord.ts:29–49` | Min/max/center/size over a point cloud — describes a zone. |
| `inside` | `coord.ts:118–125` | Point-in-box test for zone membership. |
| `ptToAABB` | `coord-geom.ts:55–60` | Distance from a point to the nearest face of an AABB; 0 if inside. Used to snap belt endpoints to buildings. |
| `pointToSegmentDist3D` | `coord-geom.ts:63–69` | Clamped projection; used to match conveyor throughput monitors to belt segments. |
| `SpatialIndex<T>` (uniform 3D grid) | `coord-geom.ts:14–51` | O(1) insert; 3×3×3 cell scan for neighbour lookup. Choose `cellSize ≈ 2× query radius` so the 27-cell scan covers the radius. |
| `toMap` / `fromMap` | `coord.ts` | UE cm ↔ in-game-metre conversions. |

**In-game purpose:** the pioneer's compass. Every higher-level command (factory-map, hypertube planning, train-debug) needs distance, bounding boxes, and nearest-thing lookups against player position or building coordinates. The most visible player-facing op is `frm coord me` to resolve where you are, then `nearest` to find what's around you — useful when you fast-travel and don't recognise the area, or when you ping a partner with `"meet me near <landmark>"`.

```bash
frm coord me | jq '.location' | frm coord nearest --top 1
frm coord nearest-landmark <x> <y> --top 1
```

---

## 2. Clustering — the two-pass DBSCAN

**In-game purpose:** auto-naming the map. A 200-hour save has hundreds of Constructors, Assemblers, refineries, and generators with no native concept of "this is my Steel base, that is my Aluminium base." Clustering produces a stable list of named zones (`"Modular Frame zone (62 bldgs, 3 floors) — NE near Train Stop Foundry"`) so that every other command can talk about *places* — "what's broken in Aluminium-N?", "ping me to Heavy Modular Frame zone", "diff today's session against the last snapshot zone-by-zone." Zones also anchor port-matching: which train and drone stations *belong* to this factory.

The hardest design decision in the project. Production-line spacing (metres) and factory-zone spacing (tens of metres) live at different scales, so one DBSCAN pass either over-merges or shatters. `buildFactoryMap` in `commands/factoryMap.ts` runs **two passes with different epsilons**, plus a 1D pass for floors.

### Building blocks

- **`clusterDBSCAN`** — `coord.ts:143–213`. Standard density-based clustering: BFS seed-expansion with `epsilon` and `minPoints`; returns `{ clusters, noise }`. 2D or 3D selectable.
- **`autoRadius`** — `factoryMap.ts:127–144`. Dynamic ε estimator: **median nearest-neighbour distance × 4**, clamped to a `[min, max]` band. Called separately at each pass with different bands.

### Pass 1 — recipe-scoped production lines

Code: `groupByRecipe`, `factoryMap.ts:160–201`. Invoked at `:517`.

1. Bucket every building by its `recipe` string (`:167–173`). Buildings with no recipe fall into a `singletons` bag.
2. For each recipe bucket with ≥2 members: ε = `autoRadius(members, 400, 6000)` (`:180`). Tight band — calibrated for same-line spacing.
3. `clusterDBSCAN(members, ε, minPoints=2)` (`:181`) restricted to that recipe.
4. Each resulting cluster collapses to **one centroid** carrying its underlying member list (`ProductionLine`, `:184–195`). DBSCAN noise and lone-recipe buildings join `singletons`.

**Why recipe-scoped:** prevents two side-by-side Constructors (one making Iron Rod, one Iron Plate) from being merged into one "line." Tight ε prevents two distant Iron Rod banks from joining.

### Pass 2 — spatial zone agglomeration

Code: `factoryMap.ts:521–541`.

1. `pass2Input` = one centroid per production line + every singleton (`:521–524`). A 30-machine Modular Frame line is **one point** at this stage, not 30.
2. ε = `autoRadius(pass2Input, 2000, 20000)` (`:526`). Zone scale: ~20 m to ~200 m.
3. `clusterDBSCAN(pass2Input, ε, minPoints=1)` (`:531`). **`minPoints=1` is deliberate** — every centroid/singleton is its own core point, so no production line is lost to noise at the zone level; reachability rules still merge nearby points.
4. Expand each cluster's members back to underlying buildings (`:567–578`); filter zones by **real building count** ≥ `minSize` (default 2, `:535–541`).

**Why two passes:**

| Approach | Failure mode |
|---|---|
| One pass, small ε | Each refinery bank becomes its own zone; map fragments into hundreds. |
| One pass, large ε | Modular Frame line + nearby Concrete line + Coal Generators across the road all merge; pass-2 median-NN heuristic gets dragged down by dense interior spacing. |
| **Two passes** | Pass 1 collapses dense same-recipe banks into single points before pass 2 measures spatial density, so pass-2 ε reflects **inter-line** spacing, not intra-line. |

### Pass 3 (orthogonal) — floor detection

Code: `detectStories`, `factoryMap.ts:300–319`. Sort by Z, sweep with a 400 cm tolerance, drop bands with <2 buildings. 1D single-link clustering — not DBSCAN. Feeds the `"N floors"` part of each zone label.

### `groupByRecipe` vs `cluster` (deprecated)

`coord.ts:218–251` also exposes a single-link greedy `cluster()` for `frm coord cluster`. Order-dependent. Kept for the bare spatial CLI op; factory-map does **not** use it.

**Usage:**

```bash
frm factory-map --auto              # both passes, dynamic ε
frm factory-map --radius 8000       # overrides pass-2 ε only
frm factory-zone <id>               # zone report from cache
```

---

## 3. Belt/pipe graph stitching

**In-game purpose:** "where is *this specific item* coming from, and where does it go?" Satisfactory belts are placed as many short pieces, threaded through junctions, lifts, storage containers, and into the back of buildings — the FRM API returns those pieces unconnected. Belt-graph stitches them back into chains so you can trace, e.g., a Plastic shortage in the Computer factory upstream through three Splitters, a Storage Container, two lifts, and back to an under-clocked Refinery half the map away. Same logic resolves pipes, so fluid clogs can be traced. Throughput monitors that you've placed in-game get matched onto their host chain so the report shows measured items-per-minute right where the chain enters a building.

`commands/beltGraph.ts` (771 lines). Reconstructs the live belt/pipe graph from disconnected segments returned by the FRM API. Most algorithmically dense module in the project.

| Step | Algorithm | Location |
|---|---|---|
| Merge connected segments | **Union-Find** with path compression | `beltGraph.ts:223–234` |
| Order a chain start→end | Greedy closest-end-wins via `SpatialIndex` | `orderChain`, `:238–284` |
| Snap chain ends to junctions | Point-to-AABB distance, tie-break by AABB-centre distance | `resolveJunctions`, `:435–514` |
| Snap chain ends to buildings | Same metric, but **more-specific match wins** so a nested junction beats the parent refinery | `resolveBuildings` + `buildingBeats`, `:583–679` |
| Pair lift ends across floor holes | Greedy closest-first, ΔZ ≤ 100 cm, ΔXY ≤ 800 cm | `resolveLiftPassthrough`, `:687–772` |
| Storage container faces (in vs out) | Rotate container's local Y by yaw; project endpoint onto axis; sign picks face | `resolveStoragePassthrough`, `:786–865` |
| Throughput-monitor → segment | Point-to-segment distance, 400 cm threshold (curved-belt slack) | `resolveMonitors`, `:875–929` |

**Cross-entity arbitration** is the key idea from commit `702d63a`: when a belt endpoint falls inside a refinery's AABB that *also* contains a junction, both are candidates. The winner is whichever has the smaller AABB-centre distance — i.e. the most-specific match. This is what stops big building AABBs from swallowing nested junctions.

**Usage:**

```bash
frm belt-graph --dangling       # full chains + unresolved-end report
```

Open gap (memory `project_beltgraph_aabb.md`): ~206 unresolved ends remain; true floor estimated at ~28–32.

---

## 4. LP recipe planner

**In-game purpose:** the build sheet before you place a single foundation. You decide "I want 5 Modular Frames/min for the Space Elevator" and the planner returns: which recipes to use (including any alternates you've unlocked or want to pin), how many machines of each at 100% clock, what raw ores you'll burn, and what byproducts come out. The scarce-resource weighting means it won't quietly suggest a Plutonium-fuelled route when an Iron/Coal route exists. `--recipe` lets you pin specific alts (e.g. "Bolted Frame") to compare builds; `--budget` lets you say "I have 240 Iron Ore/min available — solve under that." When it returns infeasible, the message is itself a diagnosis: you don't have a path from your unlocked recipes to the target rate.

`commands/plan.ts`. Solves: "what recipes, run at what rate, satisfy these output targets while minimising scarce-resource consumption?"

- **Solver:** `glpk.js` v4, synchronous, simplex with presolver (`buildAndSolve`, `:220–443`).
- **Variables:** one per recipe — rate in machines at 100% clock.
- **Objective:** `min Σ weight[ingredient] · ingredient_rate · recipe_rate`. `NODE_RESOURCES` weights are 1–8 for ores by scarcity, ~1000 for fluids and player-harvested items so they're avoided when alternatives exist.
- **Constraints (per item):**
  - Targets: `net_production ≥ target_rate`
  - Byproduct fluids: `net ≥ 0` (allow venting)
  - Consumed fluids: `net ≥ −budget` (external supply)
  - Solids: `net ≥ −budget`
  - Forced inputs: `net = −forced_rate` (equality)
- **Recipe pool:** `reachableRecipes` BFS from targets (`plan.ts:125`) filters to recipes reachable as intermediates; respects unlocked-recipe filtering and user pins.
- **Status handling:** `GLP_OPT`/`GLP_FEAS` → solution; `GLP_INFEAS`/`GLP_NOFEAS`/`GLP_UNDEF` → infeasible (incompatible pool or constraints).
- **Post-solve:** extract active recipes (rate > 1e-6), compute net flows, identify raw inputs and AWESOME Sink overflow.

Open work (memory `project_fluid_byproduct_fix.md`): switch fluid byproducts to `GLP_LO` bounds to unblock complex chains (Turbo Motor).

**Usage:**

```bash
frm plan --target "Iron Plate:60"
frm plan --target "Modular Frame:5" --recipe "Alternate: Bolted Frame"
```

---

## 5. Diagnostic / classification

**In-game purpose:** triage. A complex factory has dozens of simultaneous failure modes — a power trip browns a circuit, a single full output bin backs up a whole line, a train sits at a signal nobody can see, a hard drive run completed but you forgot which schematics it unlocked. The classifiers here turn the firehose of raw telemetry into a short ranked list of "things actually wrong right now," each pointing at a specific cause (producer starved vs producer capped vs distribution issue; missing slot vs power-out vs output-clog; train derailed vs blocked-by-signal). `session-diff` flips it forward in time: at the start of a play session you snapshot; at the end you see exactly what changed — schematics completed, hard drives looted, elevator phases advanced, new zones built — without having to remember.

Rule-based — no ML, no learning. The "algorithm" is the choice of thresholds.

| Module | Logic | Location |
|---|---|---|
| `bottlenecks.ts` `classify` | `prodPercent < 99.5%` → producer starved; `maxProd < maxConsumed` → producer capped; else → distribution issue | `:30–51` |
| `bottlenecks.ts` saturation rank | Filter throughput monitors with `measured/max ≥ 0.95`; sort desc | `:86–100` |
| `inputCheck.ts` slot buckets | `missing` / `empty` / `low` (<10%) / `full` (≥99%) per machine, then rule-based root cause | `:54–100` |
| `outputCheck.ts` | Mirror on the output side; `--liquid-only` for pipe-clog detection | — |
| `sessionDiff.ts` | Snapshot state machine (schematics, hard drives, elevator phases, zones, stations); per-category set diff; `SNAPSHOT_SCHEMA=1` | `:1–157` |
| `trainsHealth.ts` | Filter trains by status (derailed / SDLE_* / PDE_* / speed<0.1); correlate with 3 nearest signals within 50,000 cm (500 m) | `:13–84` |

Per memory `feedback_idle_machine_diagnosis.md`: a near-zero `consPercent` on inputs is **not** evidence of starvation by itself — check output buffers first. `inputCheck` thresholds are calibrated for that.

**Usage:**

```bash
frm bottlenecks
frm input-check --recipe "Copper Rotor"
frm output-check --id <id> --liquid-only
frm trains-health | jq '.problemTrains'
frm session-diff --capture        # baseline
frm session-diff                  # diff vs baseline
```

---

## 6. Hypertube ballistics

**In-game purpose:** build a hypertube cannon that actually lands where you want. A cannon is N open hypertube entrances stacked in a line; exit velocity is exponential in N, and after the last entrance the player follows projectile physics under Satisfactory's effective gravity. Guessing N and aim by trial is painful — a wrong angle and you splatter into a cliff, a wrong N and you overshoot the map. The solver takes a destination (a zone, a player ping, raw coordinates) and returns: how many entrances to open, what heading to face, and the two launch angles (low arc / high arc) that land on target — accounting for the height difference between launcher and destination.

`commands/hypertube.ts`. Empirical projectile model fit to wiki data, plus a range/angle solver.

- **Empirical laws** (wiki-sourced):
  - `velocity(N) = 12.3951 · 1.203^N`
  - `distance_45°(N) = 16.6356 · 1.4108^N`
  - where N = open entrances (caps at `MAX_OPEN_ENTRANCES = 17`; overshoots the map past that).
- **Range with height offset:**

  `d = (v·cosα / g) · (v·sinα + √((v·sinα)² + 2·g·Δh))`

  `g = 11.76 m/s²` — effective, calibrated to UE physics quirks rather than 9.81.
- **`solveAngles`:** sweep α from 5° to 85° at 0.05° resolution; return the low- and high-arc launch angles that hit the requested distance.
- **Snaps:** rotation snap 5° default, heading snap 10° default — match in-game build snapping.

**Usage:**

```bash
frm hypertube distance --entrances 4 --angle 45
frm hypertube plan me cluster:acf8f80f
```

---

## 7. Tunables cheat sheet

The knobs you're most likely to touch, with their canonical locations.

| Knob | Default | Where | Effect |
|---|---|---|---|
| Pass-1 ε band (per-recipe lines) | `[400, 6000]` cm | `factoryMap.ts:180` | Widen if recipe banks span more space. |
| Pass-2 ε band (zones) | `[2000, 20000]` cm | `factoryMap.ts:526` | Widen for sparser builds. |
| `minSize` (zone post-filter) | 2 buildings | `factoryMap.ts:532` | Drop trivial zones. |
| `portPaddingCm` (station halo) | 15,000 cm | `factoryMap.ts:547` | Match nearby train/drone stations to a zone. |
| `detectStories` tolerance | 400 cm | `factoryMap.ts:300` | Z-band size for floor detection. |
| Belt snap radius (junctions / buildings) | 10 / 100 / 200 cm tiers | `beltGraph.ts` | Larger = more snaps, more false positives. |
| Lift floor-hole tolerances | ΔZ 100, ΔXY 800 cm | `beltGraph.ts:687–772` | Vertical/horizontal slack for lift pairing. |
| Monitor → segment threshold | 400 cm | `beltGraph.ts:875–929` | Curved-belt slack. |
| LP `NODE_RESOURCES` weights | 1–8 ores, ~1000 fluids | `plan.ts` | Tune to bias against scarce/fluid inputs. |
| Hypertube effective `g` | 11.76 m/s² | `hypertube.ts` | Recalibrate if wiki numbers drift. |
| Throughput saturation cutoff | 0.95 | `bottlenecks.ts:86–100` | Lower to surface near-saturated belts. |
| Train signal correlation radius | 50,000 cm (500 m) | `trainsHealth.ts` | Wider correlates more distant signals. |
