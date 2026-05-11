---
name: train-debug
description: Diagnose stuck, idle, or derailed Satisfactory trains using FRM signal + train state telemetry. Use when the user asks "why is the train stuck", "why isn't the train moving", "train deadlock", "trains aren't running", "what's blocking the train to X", or after coach-now flags train issues. Read-only — reports the diagnosis and offers to ping the offending signal/junction; the player makes the fix.
model: claude-opus-4-7
effort: high
---

# train-debug

Walk a misbehaving train back to its likely cause using FRM's train + signal endpoints. Read-only skill: report the diagnosis, optionally ping a coordinate when asked. The player makes the actual fix.

## ⚠️ Endpoint caution

`/getTrains` and `/getTrainSignals` have been reported to crash the FRM server under load — see FRM GitHub issues. **Call each at most once per diagnosis.** Don't poll them in tight loops, don't fan out to multiple agents that each fetch them, and don't combine with `frm status` calls that include trains. Rely on cached output from a single `frm trains-health` invocation.

## When to use

- A train shows as stuck, derailed, idle, or stopped at an unexpected location
- "Trains haven't moved in a while"
- A specific route is slow or blocked
- coach-now flagged train issues

## Workflow

1. **One call: get the composite report.**
   ```
   frm trains-health
   ```
   This bundles `/getTrains` + `/getTrainSignals` and returns:
   - `summary` — counts of derailed, idle, path-error trains and non-Proceed/invalid signals
   - `problemTrains[]` — each with `issues[]` (e.g. `derailed`, `idle`, `path:PDE_NoPath`, `self-driving:SDLE_BlockedPath`) and up to 3 `nearestSignals` within 500 m
   - `invalidBlocks[]` — signals where `BlockValid != RBV_Valid`

   **Pre-join each problem train with its first non-Proceed nearby signal** (saves manually correlating arrays):
   ```
   frm trains-health | jq '.problemTrains | map(. + {
     blockingSignal: ([.nearestSignals[]? | select(.aspect != "RBV_Proceed")] | first)
   })'
   ```
   `blockingSignal: null` on a train usually means the issue isn't signal-blocked (e.g. derailed or no-path) — check the `issues[]` array directly for those.

2. **Diagnose by issue type.**
   For each `problemTrain`:

   - **`derailed` / `pending-derail`** — physical fix needed. Output the train name, location, and ask "Want me to ping the spot?" Don't speculate on cause beyond the data.
   - **`path:PDE_NoPath`** — the autopilot can't compute a route to the next station (`timetableNext`). Common causes: missing track segment, all-stop signal upstream, or a train parked on the only path. Cross-reference `nearestSignals` for a `RBV_Stop` aspect.
   - **`self-driving:SDLE_*` errors** — autopilot blocked or invalid. The error code suffix tells you which (`SDLE_BlockedPath`, `SDLE_NoTimetable`, etc.). Report verbatim.
   - **`idle` (status: Idle, speed: 0)** at a non-station location — almost always a stop signal ahead. Look at `nearestSignals` for one with non-Proceed `aspect`. That signal is the gate.
   - **`idle` at a station** — normal docking, not a problem. Skip unless `Docking` enum looks stuck (`TDS_Docking` for an extended period across calls — but DON'T re-poll to check; tell the user to confirm by waiting).

3. **Cross-reference invalid blocks.**
   If `summary.invalidBlocks > 0`, an entire signal block is malformed (missing exit signals, broken track). List those as systemic issues even if no specific train is currently stuck on them — they will cause future deadlocks.

4. **Advisor checkpoint — before delivering the diagnosis.** Call `advisor()` to verify your interpretation of the signal aspect enums and deadlock reasoning. A wrong diagnosis means another call to `/getTrains` or `/getTrainSignals` — endpoints that can crash the FRM server — so get it right the first time.

6. **Output: one diagnosis per problem train.**
   Format: `<train name> — <issue> — <likely cause from telemetry> — <suggested action>`. Then offer to ping the suspect signal/junction.

   Don't combine causes ("could be A or B"). If telemetry is ambiguous, name the one check the player has to do physically (e.g. "walk the track between station X and signal at (-12340, 4520) — telemetry says path is blocked but doesn't show why").

## Output format

Short. One line per problem train. Then a single offered action.

> **Train issues:**
> - `Iron Loop 1` — idle at (-49951, 270118) — nearest non-Proceed signal `Block Signal` at (-50100, 270050) shows `aspect: RBV_Stop, blockValid: RBV_Valid`. The signal ahead is holding it.
> - `Coal Express` — `path:PDE_NoPath` to next station `Coal Station 3` — no route can be computed; likely a missing rail segment or another train parked on the only path.
>
> **Systemic:** 2 invalid blocks detected — see `invalidBlocks` for locations.
>
> Want me to ping the holding signal at (-50100, 270050)? Run `frm ping -50100 270050 419`.

## Don'ts

- Don't call `frm trains` or `frm trains-health` more than once per diagnosis. Server-crash risk.
- Don't fabricate aspect meaning. FRM's enum values (`RBV_*`, `SDLE_*`, `PDE_*`, `TDS_*`) are passed through verbatim — report what the data says, suggest meaning where obvious, and don't invent codes that aren't in the response.
- Don't ping unprompted. The skill is diagnostic; ping only if the user asks.
- Don't propose track-rebuild fixes. The data tells you *where* the issue is, not *why* the player put it there. Recommend a physical check.
- Don't conflate idle-at-station with idle-on-track. The `station` field tells you which.
