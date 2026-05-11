---
name: endgame-progress
description: Summarize Phase 5+ readiness in Satisfactory — claimed/unclaimed Mercer Spheres and Somersloops, MAM research progress, power slug coverage, schematic completion. Use when the user asks "how close to endgame", "what's left to research", "what alien tech can I unlock", "where should I scan next", "am I ready for project assembly", or "what should I be working on for progression".
model: inherit
effort: high
---

> **Model note:** This skill synthesizes progression across multiple research and artifact systems. For full planning depth, recommend the user switch to Opus: `/model claude-opus-4-7`.

# endgame-progress

Pulse-check on the player's progression toward and through the late game (MAM trees, alien tech, project assembly). Read-only skill — produces a structured summary and recommends a next action. No chat / ping unless the user asks.

## When to use

- "How close am I to the endgame?"
- "What MAM stuff can I unlock right now?"
- "Where should I be scanning for spheres / sloops?"
- "Am I ready for Phase 5?"
- "What's left to research?"
- After find-and-ping for a sphere / sloop, when the user asks "what would I use this for?"

## Workflow

Three parallel reads, then synthesize.

1. **Pull artifact and slug coverage.**
   ```
   frm artifacts
   frm slugs
   ```
   Note: `getArtifacts` reports actor positions in the world. There is **no Collected/Looted flag** — interpret the count as "currently visible to FRM," which approximates "remaining to collect" (collected pickups despawn). Don't claim "you've collected N/M" unless schematic donation totals confirm it.

2. **Pull MAM research state.**
   ```
   frm research-trees --state Available
   ```
   Default filter hides `Hidden` and `Purchased` — what's left is the actionable backlog. Each node has `cost[].donated` vs `cost[].required` so you can see partial progress.

   **Rank by closeness to completion (deterministic, no eyeballing the cost array):**
   ```
   frm research-trees --state Available | jq '
     [.[].nodes[]]
     | map({
         name,
         closeRatio: (([.cost[] | (.donated // 0) / (.required // 1)] | min) // 0),
         blockers: [.cost[] | select((.donated // 0) < .required)
                            | {item: .name, missing: (.required - (.donated // 0))}]
       })
     | sort_by(-.closeRatio)
     | .[0:5]
   '
   ```
   The response is `[{name: <tree>, nodes: [...]}]` — flatten with `[.[].nodes[]]` first. `closeRatio` is the *minimum* per-ingredient donation ratio, so the lowest blocker drives the score — a node showing 0.95 means *every* ingredient is at least 95% donated. Sort descending, take top 5.

3. **Pull schematic completion (for project assembly progress).**
   ```
   frm schematics
   ```
   Filter for milestone / project-assembly schematics (`bIsCompleted`). Schematic donations to alien-tech nodes are reflected here too.

4. **Synthesize.** Build a 4-section report:

   - **Available research** — count + 1-3 standout nodes that are close to fully donated (`donated / required >= 0.7`) or have low cost.
   - **Artifact reserves** — total spheres + sloops in world. If a research node needs N more spheres and there are < N in the world, flag that.
   - **Power slug stock** — total by color (1/2/5 shards each). Rough "potential power shards available."
   - **Project assembly progress** — completed phases (from schematics) + what's missing.

5. **Recommend one next action** based on the lowest-friction win:
   - A research node where the only blocker is a single ingredient you have plenty of → "go donate".
   - A close-to-complete project assembly tier → "ship the next batch."
   - An untouched zone of the map with high artifact density → "scan there next" (use `frm coord cluster` on artifact locations to find density pockets).

## Output format

Section headings + one-line bullets. Then one bold "Next action" line.

> **Available MAM research:** 7 nodes
> - `Upload Upgrade: 240/min` — Mercer Spheres 23/50, SAM Fluctuators 199/100 ✅. **Need 27 more spheres.**
> - `Depot Expansion 500%` — same costs (shared cost pool with above).
>
> **Artifact reserves (in-world):** 31 Mercer Spheres, 18 Somersloops.
>
> **Power slugs:** 12 blue, 8 yellow, 3 purple = 12 + 16 + 15 = **43 power shards available** if all collected.
>
> **Project assembly:** Phase 4 complete, Phase 5 not started (no `Desc_SpaceElevatorPart_C_8+` schematics donated).
>
> **Next action:** Collect 27 Mercer Spheres to unlock Upload Upgrade 240/min. Closest cluster is around (213000, -193000) — `frm artifacts --type sphere | frm coord nearest --from me --top 5` to plan a run.

## Don'ts

- Don't claim spheres/sloops are "collected." FRM has no field for that — only "currently in world."
- Don't recommend research the player has already purchased. The default `--state Available` filter handles this; if you switch flags, re-filter.
- Don't propose Phase 5 setup if Phase 4 schematics aren't done. Read schematic completion first.
- Don't ping unless asked. The skill is summary-only.
- Don't conflate research-tree donation costs with project-assembly schematic donation. Both consume similar items but they're independent systems.
