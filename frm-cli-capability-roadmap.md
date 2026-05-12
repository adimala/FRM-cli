# FRM CLI Capability Roadmap

This is the menu of capabilities we plan to add (or have added) to `frm-cli` and the `.claude/skills/` workflow library, organized by leverage. It is the **source of truth** for "what's next" — update the implemented-status table at the top as each phase ships, and skim the tier sections when planning new work.

**Last reviewed:** 2026-05-12 (Phase J)

**Scope philosophy:** the AI is a co-engineer that **observes, advises, and points** (via `frm chat` and `frm ping`). Write actions beyond those two stay out of scope — the player builds.

---

## What's been implemented

| Phase | Capability | Skill | Status |
|---|---|---|---|
| Baseline | reads (`power`, `prod`, `factory`, `generators`, `trains`, `storage`, `players`, `resources`, `recipes`, `schematics`, `mods`, `power-usage`, `endpoints`, raw `get`/`post`) | — | ✅ shipped |
| Baseline | writes (`ping`, `chat`) | `broadcast`, `find-and-ping` | ✅ shipped |
| Baseline | analysis (`status`, `factory-map`, `factory-zone`, `factory-zones`, `coord *`) | `coach-now`, `triage-starvation`, `power-audit` | ✅ shipped |
| Baseline | webhook receiver + session diff (`serve`, `session-baseline`) | — | ✅ shipped |
| Baseline | dedicated-server HTTPS API probe (`server-state`, slow-call diagnostic) | — | ✅ shipped |
| A | `throughput`, `splitters` | `belt-trace` (new), `triage-starvation` (updated) | ✅ shipped |
| B | `bottlenecks` | `triage-starvation` (use bottlenecks) | ✅ shipped |
| C | `signals`, `trains-health` | `train-debug` (new) | ✅ shipped (untested live — train endpoints can crash FRM server) |
| D | `artifacts`, `slugs`, `research-trees` | `endgame-progress` (new) | ✅ shipped |
| E | Tier 2 single wraps (opportunistic) | as needed | ⏳ ongoing — `lifts`, `markers`, `sink` shipped |
| F | `hypertube` (calc + planner + per-entrance ping layout) | `hypertube-plan` (new) | ✅ shipped |
| G | `belt-graph` (segment stitching, AABB building snap, floor-hole lift matching, storage passthrough, monitors), `zone-graph` | — | ✅ shipped |
| H | Analysis algorithms — `belt-saturation`, `factory-health`, `factory-depth`, `belt-items` | — | ✅ shipped |
| I | Pipe/zone analysis — `pipe-loops`, `zone-coherence` | — | ✅ shipped |
| J | Operator UX — `errors` (jsonl log + filter), `navigate-to` (polling pinger w/ arrival detection), biome enrichment in `coord` | — | ✅ shipped (uncommitted as of 2026-05-12) |

Update this table after every phase. Tier 4 (proactive polling alerts) is **deferred** — see below.

### Phase J — Operator UX (shipped 2026-05-12, uncommitted)

- **`frm errors`** — reads `~/.frm/errors.jsonl`; flags `--last`, `--command`, `--class` (network/frm-api/config/user-input/runtime), `--since <iso>`. Backed by `src/errorLog.ts`.
- **`frm navigate-to <x> <y> [z]`** — pings a target every `--interval` seconds until the player is within `--arrival-radius` meters or `--timeout` minutes; optional `--chat` arrival message with `--label`. Tracks `--from <player>` or `DEFAULT_PLAYER`.
- **Biome enrichment in `coord`** — `src/biomes.ts` maps UE coords to biome names via the SCIM grid formula (51,200 cm cells, 14×12 sparse grid). Used by `coord` to enrich nearest / position output.

---

## Tier 1 — Transformative (read-only diagnostics)

These unlock new question categories the AI currently can't answer.

| # | Capability | Endpoint(s) | Why |
|---|---|---|---|
| 1.1 | `frm throughput` | `getThroughputCounter`, `getBelts` | Real measured belt rates vs. theoretical starvation from `getProdStats` |
| 1.2 | `frm signals` + `frm trains health` | `getTrainSignals` + existing | Train deadlock / blocked-aspect diagnosis |
| 1.3 | `frm splitters` | `getSplitterMerger` | Smart-splitter rule audit — answers "where does this item go?" |
| 1.4 | `frm artifacts` | `getArtifacts` | Somersloop / Mercer Sphere progression for endgame scaling |

## Tier 2 — Quality-of-life single wraps

Each is ~20 lines following the `reads.ts` pattern. Add opportunistically when a skill or analysis needs one.

| Command | Endpoint | Use |
|---|---|---|
| `frm crates [--near me]` | `getCrateInv` | Find death/dismantle crates to recover loot |
| `frm pickups [--near me]` | `getItemPickups` | Loose items lying on the ground |
| `frm markers` | `getMapMarkers` | Player-placed map notes |
| `frm blueprints` | `getBlueprints` | Saved blueprint catalog (name, dims, cost) |
| `frm slugs [--unclaimed]` | `getPowerSlug` | Power shard sources |
| `frm research-trees` | `getResearchTrees` | MAM unlock state |
| `frm sink` | `getResourceSink` + `getExplorationSink` | Coupon / exploration progress |
| `frm session` | `getSessionInfo` | Save name, age, basic metadata |
| `frm doggos` | `getDoggo` | Tamed lizard doggos and their drops |
| `frm lifts` | `getLifts` | Conveyor lifts (paired with belts/throughput) |

## Tier 3 — Multi-endpoint composites

- **`frm bottlenecks`** — cross-references `getProdStats` (theoretical) with `getThroughputCounter` (measured) to classify each starved item as: *under-supplied*, *belt-bound*, or *splitter-misrouted*. Single most valuable diagnostic.
- **`frm plan <item> <rate>`** — LP production planner. Flags: `--input "Item:rate,..."` budget mode (pre-available supply, weight 0, capped); `--recipe "Name"` pin (forces specific recipe, removes competing alternatives from LP pool, exact-then-fuzzy match, errors on ambiguity); `--match-capacity` (subtracts installed `MaxProd` for target from `--rate`, solves only the delta); power draw in output (`powerMW` per step, `totalPowerMW` summary, variable-power machines listed separately). `--weights` for manual resource bias.
- **`frm expand <item>`** — recommends build site from free `getResourceNode` purity + existing logistics in cached `factory-map`.
- **`frm belt-trace <building-id>`** — walks belt graph via `getBelts` + `getSplitterMerger` to map full input/output chains.

## Phase H — Analysis algorithms (shipped 2026-05-11)

Four commands derived purely from existing endpoints — no new FRM calls needed.

### `frm belt-saturation`
Finds belt chains running at or near capacity using Conveyor Throughput Monitor data.
- `peakMeasuredIPM / bottleneckCapacityPerMin >= threshold` (default 0.95)
- Must use `bottleneckCapacityPerMin` (not `capacityPerMin`) — mixed-tier chains have a lower physical ceiling than the nominal first-segment tier suggests
- Sorted by saturation ratio descending; chains without monitors are excluded
- `--threshold <0–1>` to adjust sensitivity

### `frm factory-health`
Classifies each configured, non-paused building into four diagnostic states using `manuSpeed` (clock speed %) and ingredient `ConsPercent`:
- **healthy** — productivity within ±5% of expected
- **output-clogged** — ingredients consumed fine but output buffer full (productivity well below clock speed)
- **input-limited** — productivity explained by input starvation (lowest ingredient ConsPercent < clock speed)
- **input-limited-and-worse** — input-limited AND productivity below even what starvation explains (secondary fault)
- `expected = min(manuSpeed, lowestConsPercent)`; `residual = productivity - expected`
- `--state <state>` to filter; `--unhealthy` to exclude healthy buildings

### `frm factory-depth`
Annotates each configured building with `recipeDepth`: minimum number of manufacturing steps to produce its output item(s) from raw resources.

Algorithm: iterative min-depth relaxation on the recipe DAG (two rounds):
1. Raw resources (`rawResourceClassNames`) seeded at depth 0; all others at ∞.
2. Relax (up to 60 iterations): for each recipe, `candidateDepth = 1 + max(ingredient depths)`. Update a product only if `candidateDepth < currentDepth`.
3. Items still at ∞ after round 1 are environmentally extractable resources absent from `rawResourceClassNames` (e.g. Water, which is also an Aluminum Scrap byproduct). Set these to 0.
4. Second relax pass propagates corrected depths through chains that depend on those resources.

Min-depth (not max-depth) is intentional: it uses the shallowest recipe for each item, avoids byproduct inflation (Compacted Coal from Rocket Fuel does not inherit Rocket Fuel's depth), and correctly reflects the minimum factory complexity needed to produce an item.

Current factory max depth: **9** (Versatile Framework, Uranium Fuel Rod). `--top <n>` and `--min <n>` for filtering.

### `frm belt-items`
Infers which item each belt chain carries by intersecting the source building's recipe products with the destination building's recipe ingredients.

- `recipe-intersect`: both buildings known — intersection gives candidates
- `source-only`: only source known — all recipe products are candidates
- `dest-only`: only destination known — all recipe ingredients are candidates
- `none`: no building resolved at either end

`inferredItem` (convenience field) is set only when `inferredCandidates` has exactly one entry.

Floor-hole stitching: when a chain end has no building but has a `floorHoleEnd` link, follows `partnerChainId` transitively to find the real building at the opposite end of the partner chain. Storage destinations (`Build_StorageContainerMk1_C`, Mk2, CentralStorage) are marked `destinationUnconstrained: true` — shared inventory pools make item identity unknowable. `--unresolved` to surface chains with `attributionSource === 'none'`.

---

## Phase I — Analysis algorithms (shipped 2026-05-11)

Two of three planned commands shipped. `max-flow` is deferred pending attribution coverage probe.

### `frm pipe-loops` ✅ shipped
Undirected cycle detection on the pipe chain graph (not SCC — chain orientation is best-effort, not flow direction). Builds an adjacency graph where chains are connected via shared pipe junctions, then DFS per connected component to detect back edges. Reports: `loopCount`, `openRunCount`, and per-component `{ chainIds, junctionIds, totalLengthM, hasCycle }`. Loops sorted first, then by length descending.

### `frm zone-coherence <zone>` ✅ shipped
Cross-references a zone's input-limited buildings against inbound belt saturation. Uses a single `beltGraph()` call shared for both item attribution and saturation logic. For each input-limited building (classified inline using the same logic as `factory-health`), finds chains where `endBuilding.id` matches and reports:
- **supply-constrained** — at least one inbound chain is saturated (≥95% of bottleneck capacity) → upstream production is the constraint
- **missing-connection** — inbound chains exist but none are saturated → wiring/routing issue
- **unknown** — no inbound chain resolved at this building end (floor-hole gaps, unconnected)

Known limitation: floor-hole lift stitching is not applied in zone-coherence — chains traversing floor holes may show `unknown` even if the belt is correctly wired.

### `frm max-flow --item <name> --from <buildingId> --to <buildingId>` ⏳ deferred
Single-commodity max-flow on the belt subgraph attributed to a specific item. Requires ≥70% attribution coverage for the target item on the path from extractor to consumer. Live attribution probe (2026-05-11): Iron Ingot 97%, Copper Ingot 97%, Caterium Ingot 100% — coverage is sufficient for those items. However, 63% of chains have no building at either end (1659/2617 unresolved), which means max-flow paths will frequently be incomplete. Implement only after verifying a target item's attributed chains form a connected subgraph from source to sink.

---

## Tier 4 — Proactive polling alerts (DEFERRED)

A polling loop inside `serve` evaluating rules (battery <20%, stockpile thresholds, train idle too long, resource node depleted) and dispatching synthetic events into the existing `HANDLERS` map. Out of scope until the read surface is wider — revisit after Tier 1 + 3 ship.

## Tier 5 — Skills (workflow helpers, no new endpoints)

Each phase below adds its skill alongside its commands.

- **`belt-trace`** (Phase A) — given a starving building, walk upstream belts via throughput counters + splitter rules to find where the chain breaks
- **`train-debug`** (Phase C) — when a train is stuck or a route is slow, combine train state + signals + station occupancy to diagnose deadlocks
- **`endgame-progress`** (Phase D) — summarize Phase 5+ readiness: claimed/unclaimed Somersloops & Spheres, MAM unlock state, missing schematics

---

## Implementation phases

Build in this order. Each phase delivers user-visible value and seeds the next.

### Phase A — Sharpen starvation diagnosis
**Build:** `frm throughput` (1.1), `frm splitters` (1.3)
**Skill:** new `belt-trace`; update `triage-starvation` to consult throughput / splitter data before claiming "low input ratio."

### Phase B — Headline diagnostic command
**Build:** `frm bottlenecks` (Tier 3)
**Skill:** update `triage-starvation` to call `frm bottlenecks` as its first step.

### Phase C — Train debugging
**Build:** `frm signals`, `frm trains health` (1.2)
**Skill:** new `train-debug`. AI reports diagnosis, pings the offending signal/junction; player makes the fix.

### Phase D — Endgame progression
**Build:** `frm artifacts` (1.4), plus Tier 2 wraps (`research-trees`, `slugs`)
**Skill:** new `endgame-progress`.

### Phase E — Tier 2 wraps (as needed)
Pick up remaining single-endpoint wraps when an upcoming skill or analysis benefits.

---

## Pattern reference (when implementing)

- New simple read wrappers → `frm-cli/src/commands/reads.ts` (one-liner exports + filtered helpers)
- New composite/analysis commands → new file under `frm-cli/src/commands/<name>.ts`
- CLI dispatch + help text → `frm-cli/src/cli.ts`
- New skill → `.claude/skills/<skill-name>/SKILL.md`
- Endpoint shape questions → `frm-api-reference.md` (documented) and `frm-api-undocumented.md` (sourced from FRM GitHub)
- After each phase, update the "What's been implemented" table at the top of this doc.
