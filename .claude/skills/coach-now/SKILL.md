---
name: coach-now
description: Pulse check on the running Satisfactory factory using live FRM telemetry. Use when the user asks "how's the factory doing", "what's going on", "any problems right now", or "/coach-now". Returns a tight narrated state report and surfaces the top 1-3 issues with recommended next actions.
model: inherit
effort: medium
---

# coach-now

Live narration of factory state. Cheap (one aggregate FRM call) and the right starting point whenever the user wants a state-of-the-world.

## Workflow

1. **Pull the snapshot.**
   ```
   frm status
   ```
   This runs `getPower + getProdStats + getFactory + getGenerators + getTrains + getPlayer` in parallel and returns a single JSON with derived fields (idle counts, headroom, alerts).

2. **Read these fields first** (in order):
   - `alerts[]` — anything here is high-priority. Brownout, fuse trips, derailed trains, nuclear warnings.
   - `power.headroomMW` and `power.totalConsumedMW / totalCapacityMW` ratio. Above 90% utilization is brownout-imminent.
   - `production.starvedTop10` — items with `consPercent < 90`. The first 1-3 are usually the real story.
   - `machines.idleByRecipe` — recipes with high idle counts hint at upstream starvation OR a player who built then left them unwired.
   - `players.online` — relevant for whether to send chat broadcasts.

3. **Drill in only if needed.** If an item shows up starved with `consPercent: 0`, run:
   ```
   frm factory --idle --recipe "<recipe substring>"
   ```
   to find which buildings are involved before you narrate.

## How to narrate

Keep it under ~150 words. Structure:

1. **Headline** — one sentence: healthy / warning / critical, plus the dominant signal.
2. **Power** — generation, consumption, headroom. Flag if utilization > 90% or any fuse risk.
3. **Production** — top 1-3 starved items with their consPercent. Skip items with maxConsumed = 0 (unused).
4. **Idle** — total idle machines, top recipe by idle count.
5. **Trains/players** if non-trivial (derailed, online players).
6. **Recommended next action** — one sentence, ideally pointing at a follow-up skill (`triage-starvation` for a starved item, `power-audit` for power problems, `find-and-ping` to physically go find a thing).

## Don'ts

- Don't dump the raw JSON. The user invoked this for the narration, not the data.
- Don't recommend rebuilding sections of the factory. Suggest the diagnostic next step, not the fix.
- Don't ping or broadcast based on what you found. Both are player-visible and need an explicit ask.
- Don't claim a problem when `maxConsumed` for an item is 0 — that just means nothing consumes it yet, not that it's starved.

## Example output

> **Status: warning** — 91% power utilization, 2 items starved.
>
> **Power**: 23.9 GW gen / 19.5 GW load (4.4 GW headroom). Circuit 0 is flagged for fuse risk: peak draw exceeded capacity earlier this session.
>
> **Production**: Reinforced Iron Plate at 47% (likely starved on screws — assembler running alt recipe). Empty Canister at 27%.
>
> **Idle**: 228 of 601 machines idle, mostly Assemblers on Copper Rotor — input belt likely never wired.
>
> **Trains/players**: 3 trains all self-driving fine. 0 players online.
>
> **Next**: run `triage-starvation` on Reinforced Iron Plate, or `power-audit` for the fuse risk on circuit 0.
