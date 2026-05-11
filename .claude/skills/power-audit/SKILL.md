---
name: power-audit
description: Diagnose Satisfactory power network state and brownout risk using live FRM telemetry. Use when the user asks "is power OK", "why are lights flickering", "what's tripping the fuse", "any brownout risk", or coach-now flags a power alert. Identifies fuel-stall cascades, water-loop deadlocks, fuse trips, biomass burnouts, and overclock risks per circuit.
model: claude-opus-4-7
effort: high
---

# power-audit

Diagnose power network health. Faster than triage-starvation but follows a similar "cheapest check first" pattern.

## Brownout signal triple

The reliable brownout-imminent signature: **all three at once on one circuit**:
- `PowerConsumed / PowerCapacity > 0.95` (high utilization)
- `BatteryPercent` falling
- `MaxPowerConsumed >= PowerCapacity` (peak this session already exceeded steady capacity)

If you see all three on a circuit, brownout will trip when the next overclocked machine spins up or a fuel buffer empties. State this clearly to the user.

## Workflow

1. **Per-circuit overview.**
   ```
   frm power
   ```
   For each circuit, record: `CircuitGroupID`, `PowerProduction`, `PowerConsumed`, `PowerCapacity`, `PowerMaxConsumed`, `BatteryPercent`, `BatteryCapacity`, `BatteryDifferential`. Skip circuits with `PowerCapacity == 0` (empty/disconnected).

   **Brownout-triple filter (one-liner, same logic as `power-watch.sh`):**
   ```
   frm power | jq '[
     .[] | select((.PowerCapacity // 0) > 0)
         | . + {util: (.PowerConsumed / .PowerCapacity),
                maxOver: (.PowerMaxConsumed > .PowerCapacity)}
         | select(.util > 0.95 and .BatteryDifferential < 0 and .maxOver)
   ]'
   ```
   Empty array = no circuit currently sits on the brownout-imminent triple. Non-empty = surface those circuit IDs immediately in the diagnosis.

2. **Flag risks per circuit.**
   - **Brownout-imminent**: signal triple above.
   - **Fuse risk**: `PowerMaxConsumed > PowerCapacity` (peak already overshot capacity — a fuse trip happened or will).
   - **High utilization**: `PowerConsumed > PowerCapacity * 0.9`.
   - **Battery draining**: `BatteryDifferential < 0` and `BatteryPercent < 50` — generation is sub-load and batteries are masking it.
   - **No headroom for one more big machine**: `PowerCapacity - PowerConsumed < 50 MW`.

3. **Generator side — find which generators are at fault.**
   ```
   frm generators
   ```
   For each generator, check:
   - `LoadPercentage == 0` and `CanStart: false` → idle and can't restart. Likely fuel/water out.
   - `LoadPercentage < 100` while `IsFullSpeed: false` → demand-throttled, not a problem unless utilization is high elsewhere.
   - `FuelInventory[0].Amount == 0` on Biomass Burner → empty hopper, generator just died. Common silent cause of brownouts.
   - `Supplement.PercentFull < 50` on Coal/Nuclear → water/coolant supply issue.
   - `WasteInventory[i].Amount` filling up on Nuclear → no waste handling, will halt.
   - `NuclearWarning != ""` → nuclear-specific alert; surface verbatim.

4. **Fuse trips on the consumer side.**
   ```
   frm factory
   ```
   Filter for `powerInfo.fuseTriggered: true`. Each tripped machine pulls its circuit down — list which circuits and how many.

5. **Cascade pattern recognition** (apply only if data fits):
   - **Coal water-stall**: many `Build_GeneratorCoal_C` on the same circuit, head-end at 100% load and tail-end at 0%, and `Supplement.PercentFull` low on the tail → pipe Mk1 (300 m³) is saturated at the source. Recommend Mk2 pipe upgrade or split water headers.
   - **Aluminum water-loop deadlock**: any `Build_OilRefinery_C` on `Recipe_AluminaSolution_C` (or similar) with output water pipe at rated pressure and downstream alumina refineries at low `consPercent` → byproduct water has nowhere to go. Recommend a packager/sink for the water.
   - **Fuel/Turbofuel manifold burnout**: many `Build_GeneratorFuel_C` with descending `LoadPercentage` from head to tail → manifold prefill OR upstream refinery row stalled (check heavy oil residue / polymer resin backups). This is `triage-starvation` territory upstream.
   - **Biomass cliff**: `Build_GeneratorBiomass_Automated_C` with `FuelInventory[0].Amount == 0` and no upstream feeder → generator just stopped. If multiple at once → manual feeding stopped; user needs to swap to coal+ asap.

6. **Headroom math.** Sum `PowerProduction` across all circuits. Sum `PowerConsumed`. Sum `PowerCapacity` (potential, not current). Report the three numbers and the headroom (capacity - consumed). If headroom < 10% of capacity, call it a problem.

7. **Advisor checkpoint — before delivering the diagnosis.** Call `advisor()` if you've identified a cascade pattern (fuel-stall, water-loop deadlock, biomass cliff) or if more than one circuit shows risk. Multi-system cascades are easy to mis-attribute; the advisor sees your full telemetry read and can catch a misidentified cause.

## Output format

Two sections, both tight:

**State** (one line per circuit with risk):
> Circuit 0: 19.5 / 23.9 GW (cap 26.6 GW), batt 100%, **fuse risk** — PowerMaxConsumed 27.8 GW exceeded capacity earlier.

**Diagnosis + action** (one paragraph):
> Circuit 0 is sitting at 73% utilization steady but peaked over capacity at some point this session. Likely cause: 12 idle Biomass Burners (`FuelInventory.Amount: 0`) — when manual feeding stopped, the load shifted to coal which is OK steady but spikes during machine startup. **Action**: either refuel the biomass burners or build out coal capacity (current coal output 18 GW, you'd need ~22 GW to absorb the peak). I can find one of the empty burners with `find-and-ping` if you want to walk over.

## Don'ts

- Don't recommend battery additions as a fix without checking `BatteryDifferential`. Batteries hide chronic underproduction; they don't solve it.
- Don't conflate "max consumed exceeded capacity" with "fuse currently tripped." MaxConsumed is a session-peak; the fuse may have tripped and reset already.
- Don't recommend specific generator counts without checking the producer's fuel supply chain. Adding 8 fuel gens to a chain that's already starved at refineries doesn't help.
- Don't broadcast the diagnosis automatically. If the user wants to warn other players, use the broadcast skill explicitly.
