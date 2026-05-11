---
name: triage-starvation
description: Walk back from a starved Satisfactory machine (productivity < 100%) to its root cause. Use when the user asks "why is X starved", "why isn't Y running at 100%", "what's bottlenecking Z", or after coach-now flags a low-throughput item. Leads with per-machine productivity (the in-game efficiency stat). Branches on 0% (likely connection issue) vs partial (upstream supply). Ignores intermediate cascades.
model: claude-opus-4-7
effort: high
---

# triage-starvation

Find the root cause of a machine running below 100% productivity. **Lead with per-machine `productivity`** — the in-game efficiency stat exposed by FRM. Branch on its value: 0% means the consumer isn't getting all its inputs (likely a connection issue); partial means walk upstream. Stop at the actual root — intermediate cascades are symptoms, not causes.

## Mental model

A factory chain has a START (raw extraction, base ingots) and an END (final products). When something at the start is broken, every downstream recipe shows up starved. You'll see dozens of items at low `consPercent` in `frm bottlenecks`. **Don't chase the middle — those are cascades.** Walk all the way back to the chain origin OR to a local connection failure at the consumer you started from.

The two failure modes worth distinguishing first:

- **Connection issue** (machine missing an input slot, smart-splitter misroute, dead belt). Symptom: `productivity == 0%` on a configured machine. Fix is local, not upstream.
- **Supply issue** (upstream is producing too little). Symptom: `productivity` between 0 and 100. Trace inputs to root.

## Phase A — Consumer-side checks

Start at the machine(s) the user is asking about.

1. **List the machines and their productivity.**
   ```
   frm factory --recipe "<recipe>"
   ```
   Record each `id`, `productivity`, `manuSpeed`, `powerInfo.circuitID`. **`productivity`** (0–100) is the in-game efficiency stat — this is the canonical starvation signal, not system-wide `consPercent`.

2. **Branch on productivity.**

   ### productivity == 0% → connection issue suspect

   A configured machine at 0% efficiency usually has at least one input not arriving at all.

   1. ```
      frm input-check --recipe "<recipe>"
      ```
      Output: per-machine `missing[]`, `empty[]`, `low[]`, `full[]` plus a one-line `diagnosis`.
      - **`missing[]` non-empty** → that ingredient has no input slot at all. The belt/pipe was never connected, or a smart splitter is routing it elsewhere. **Stop and report.** Use:
        ```
        frm splitters --near <id> --radius 1500
        ```
        If the output contains `suspect: true` rows (smart-splitter or priority-merger), check those rules in-game first. If all nearby splitters are `suspect: false` (plain splitters), the issue is most likely a missing belt the player can see in-game.
      - **`missing[]` empty but `empty[]` non-empty** → input slots exist but nothing is flowing through. Walk to Phase B against those ingredients.
      - **`full[]` covers everything and productivity is still 0%** → power or output. Run `frm power` (fuse trip on the circuit?). If power is fine, run `frm output-check --id <id>` — full output buffer (especially liquid) means the machine can't dump its output. Diagnose downstream.

   ### 0% < productivity < 100% → partial supply

   Some input is reaching the machine but not enough. Find the ingredient with the lowest `ConsPercent` — that's the one to trace:
   ```
   frm factory --recipe "<recipe>" | jq '[.[].ingredients[]] | min_by(.ConsPercent // 100) | {Name, ConsPercent}'
   ```
   Field names are PascalCase (`Name`, `ConsPercent`) on `ingredients[]` — distinct from the lowercase fields on the parent factory entry. Continue to Phase B against the returned `Name`.

   ### productivity == 100% but the user thinks it's slow

   Check `manuSpeed`. The machine may be underclocked (e.g., `manuSpeed: 50` means running at half speed by design). Or the user may be reading `currentProd` (rate) when they mean efficiency.

3. **Liquid sub-branch (apply if the machine's recipe outputs a liquid).**
   ```
   frm output-check --id <id> --liquid-only
   ```
   Refineries, blenders, foundries, and packagers can halt with full input supply if the liquid output pipe is clogged downstream. A `full[]` entry with `resourceForm: "liquid"` means walk *downstream* of the liquid pipe (find the consumer or sink), not upstream of the input. Common offenders: Heavy Oil Residue, Polymer Resin, Water (from Scrap), Nitrogen, Alumina Solution.

## Phase B — Trace upstream to the root

The starved ingredient identified in Phase A is now the new target.

4. **Find its producer recipe(s) and check producer productivity.**
   ```
   frm prod --item "<ingredient>"
   ```
   Identify which recipe produces it. Then:
   ```
   frm factory --recipe "<producer-recipe>"
   ```
   Record producer machines' `productivity`.

5. **Recurse on the lowest-productivity producer.** Treat that producer as the new starved machine and re-run Phase A on it (input-check first).

6. **Stop conditions.** Stop when one of these is true:
   - **A producer has `productivity == 0%` with a `missing[]` ingredient** → connection issue at this hop. Report it.
   - **A producer is at `productivity` 100% but `currentProd × buildingCount < total demand`** → capacity is undersized. Recommend N more buildings or an alt recipe with higher rate. Use `frm prod --item "<ingredient>"` to read `maxProd` vs `maxConsumed`.
   - **A miner is hard-capped** (`prodPercent: 100` and `currentProd` matches its tier × purity rate). Recommend a higher-Mk miner, an overclock, or exploiting another node. Use `frm resources` to find unexploited nodes of the same item.

7. **Don't chase intermediate cascades.** If a middle-tier producer is at 50%, that's typically a *symptom* of its upstream starvation, not the root cause. Walk further back. The actual root is at the start of the chain (raw extraction, base smelting) or a connection failure at one specific hop.

8. **Advisor checkpoint — before declaring the root cause.** Call `advisor()` to sanity-check your reasoning chain, especially when the chain is more than 2 hops deep or when the evidence for the stop condition is ambiguous. The advisor sees all your tool calls and telemetry reads; it will catch misread enums, skipped branches, or a cascade you mistook for a root.

## Output format

State the root cause in **one sentence** with a field reference. Recommend **one concrete next action**.

> **Root cause**: Coated Iron Canister assemblers (Build_AssemblerMk1_C_2147085998 and 2 others) have `productivity: 0%` and `input-check` flagged `missing: ["Iron Plate", "Copper Sheet"]` — neither input has a belt slot at all.
>
> **Action**: Run `frm splitters --near Build_AssemblerMk1_C_2147085998` to check for suspect smart splitters; otherwise look for missing belt connections in-game at the assembler row.

## Don'ts

- **Don't trust system-wide `consPercent` over per-machine `productivity`.** A system-wide surplus on item X does not mean every consumer of X is fed; one starved consumer can hide behind aggregate surplus.
- **Don't read `powerConsumed: 0.1 MW` as "unpowered."** Industrial buildings draw idle power even when halted; this almost always means *halted*, not *unpowered*. Check `frm power` for actual fuse trips.
- **Don't recurse upstream when the consumer is at 0% productivity.** Connection issues don't reveal themselves in upstream prod stats — Phase A catches them, Phase B will mislead.
- **Don't recommend fixes you didn't check telemetry for.** Every claim needs a field reference.
- **Don't combine causes ("could be A or B").** Walk further until you have one. If genuinely ambiguous, say which step you can't disambiguate from telemetry alone.
- **Don't get distracted by intermediate cascades.** A middle-tier recipe at 50% is usually a symptom of upstream starvation, not the root cause. Keep walking back.
