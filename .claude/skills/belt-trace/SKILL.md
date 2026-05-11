---
name: belt-trace
description: Trace a conveyor route in Satisfactory using throughput monitors and smart-splitter rules to find the segment that breaks. Use when the user asks "where does this item go", "trace the belt to X", "follow the conveyor from Y", "why isn't <item> reaching Z", or after triage-starvation rules out local issues and points upstream.
model: inherit
effort: high
---

> **Model note:** This skill requires spatial and splitter-rule reasoning across multiple hops. If the route is complex or coverage is sparse, recommend the user switch to Opus: `/model claude-opus-4-7`.

# belt-trace

Walk a conveyor route between two endpoints (or one endpoint and an item) using FRM telemetry to identify the exact segment that's under-supplying or misrouting. Read-only skill — no `frm chat` or `frm ping` unless the user asks to mark a segment.

## When to use

- User asks to trace where an item is going / coming from
- triage-starvation reached step 3+ and pointed upstream
- A factory zone is starved but the producer recipe shows healthy `prodPercent`
- Suspected smart-splitter misconfiguration

## Inputs you need

Before starting, confirm one of:
- A consuming building ID (`frm factory --recipe X` → pick `id`), OR
- A specific item ClassName (e.g. `Desc_IronPlate_C`) and a target zone, OR
- Two endpoints (producer building + consumer building)

If the user only gave an item name, resolve the ClassName via `frm prod --item "<name>"` and use the `className` field.

## Workflow

1. **Pull throughput monitors on the route.**
   ```
   frm throughput --item "<item-or-belt-name>"
   ```
   Each result has `measuredPerMin`, `beltMaxPerMin`, `saturation`, `confidence`, `location`. Note: FRM only knows about belts that have a Conveyor Throughput Monitor placed on them. Sparse coverage is normal — gaps are expected.

2. **Sort by location proximity to the consumer** (if known) — pass the consumer coords positionally (`--from` only accepts player names):
   ```
   frm throughput --item "<item>" | frm coord nearest <consumer-x> <consumer-y> --top 10
   ```
   Output is `{reference, mode, count, results: [...]}` — the original throughput row is preserved under `.results[].raw`. `results[]` is sorted ascending by distance, so the closest monitor (downstream end) comes first; reverse to walk upstream → downstream.

3. **Pull smart-splitter rules for the item.**
   ```
   frm splitters --item "<item-className>"
   ```
   For each match:
   - `type: "smart-splitter"` → check which output (`left`/`center`/`right`) routes the item.
   - `type: "priority-merger"` → check priority numbers; lower wins, so a low-priority feed gets starved when a higher-priority one is saturating the merger.

4. **Find the break.** Walk the throughput list from upstream to downstream:
   - **Drop in `measuredPerMin` between two adjacent monitors** = something on that segment is bleeding off (a smart splitter routing elsewhere, a manifold tap saturating a sub-branch, or a belt-tier downgrade).
   - **First monitor at low `saturation` while downstream is starved** = upstream isn't producing enough; problem is further back.
   - **Monitor at `saturation >= 0.99` on a Mk-N belt where Mk-N+1 would relieve it** = belt-tier-bound. Recommend upgrade.
   - **Smart splitter on the route routing the item to a direction the consumer isn't on** = misroute. Match splitter location against route geometry.

   **Detect drops automatically** — chain into the step-2 pipe and unwrap `.results[].raw` for the throughput fields:
   ```
   frm throughput --item "<item>" | frm coord nearest <consumer-x> <consumer-y> --top 20 | jq '
     [.results[].raw] | reverse as $s
     | [range(1; $s|length)
        | {upstream: $s[.-1].location, downstream: $s[.].location,
           drop: ($s[.-1].measuredPerMin - $s[.].measuredPerMin)}]
     | map(select(.drop > 60))
   '
   ```
   Empty array = no >60/min drop between adjacent monitors. Each element = one suspect segment to investigate (smart splitter, manifold tap, belt downgrade).

5. **Cross-check with priority mergers.** If a priority merger sits between producer and consumer with the consumer's feed at `priority > 0` and another feed at `priority 0`, the other feed wins whenever it has supply — your consumer only gets the leftover. Common cause for "intermittent starvation."

6. **Output the trace.** State the *segment* and the *evidence field* — not just "the belt is slow."

## Output format

A short ordered trace (3–6 lines), each line: `<location or building name> — <measured>/<rated> (saturation, confidence)`. Then one-sentence root cause naming the exact monitor or splitter, and one concrete fix.

> **Trace** (Iron Plate, Steel Foundry zone → Reinforced Plate assemblers):
> 1. Foundry exit (-12340, 4520) — 480/780 Mk5 (0.62, 10000)
> 2. Smart splitter (-12100, 4500) — routing `Desc_IronPlate_C` left + center, right is `Desc_Wire_C`
> 3. Manifold head (-11800, 4500) — 240/780 Mk5 (0.31, 9800)
> 4. Assembler row (-11500, 4500) — 60/780 Mk5 (0.08, 8500)
>
> **Root cause**: smart splitter at (-12100, 4500) is sending half the iron plate down the `center` output to an unrelated branch — only 240/min reaches the manifold against a demand of 360/min.
>
> **Fix**: change the splitter's `center` filter from `Desc_IronPlate_C` to overflow / none, OR add a second iron plate stage upstream.
>
> Want me to ping the splitter? `frm ping -12100 4500 <z>`

## Don'ts

- Don't claim a belt is the bottleneck without a monitor reading. If no monitor sits on the segment, say so and recommend placing one.
- Don't infer splitter routing from item position alone — always read the rules from `frm splitters`.
- Don't re-walk the chain past a smart splitter without acknowledging the split — trace each branch separately if the user cares about both.
- Don't ping unprompted. The skill is diagnostic; ping/chat only if the user asks.
- Don't fabricate `confidence` interpretation — FRM returns large integers (often 10000) that don't match the docs' "0–1 scale". Treat it as ordinal: higher = more reliable. Sort, don't threshold.
