# FRM CLI Capability Roadmap

This is the menu of capabilities we plan to add (or have added) to `frm-cli` and the `.claude/skills/` workflow library, organized by leverage. It is the **source of truth** for "what's next" — update the implemented-status table at the top as each phase ships, and skim the tier sections when planning new work.

**Last reviewed:** 2026-05-09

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
| E | Tier 2 single wraps (opportunistic) | as needed | ⏳ ongoing |
| F | `hypertube` (calc + planner + per-entrance ping layout) | `hypertube-plan` (new) | ✅ shipped |

Update this table after every phase. Tier 4 (proactive polling alerts) is **deferred** — see below.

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
- **`frm plan <item> <rate>`** — pure recipe-math calculator using `getRecipes`. Computes building counts, raw material demand, power draw, alternate-recipe variants. Optional `--match-current` uses `getFactory` for delta needed.
- **`frm expand <item>`** — recommends build site from free `getResourceNode` purity + existing logistics in cached `factory-map`.
- **`frm belt-trace <building-id>`** — walks belt graph via `getBelts` + `getSplitterMerger` to map full input/output chains.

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
