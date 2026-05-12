# belt-graph resolver triage

Findings from tracing the aluminum-scrap refinery cluster around
`Build_OilRefinery_C_2146535109` at (120559, -27358, 16644) on 2026-05-12. Three
distinct resolver bugs surfaced; this note records what they look like, where in
`commands/beltGraph.ts` the root causes live, and the fix direction.

## Bug 1 — phantom self-loops on chain endpoints

**Symptom.** `junctionNodes[i].connectedChainEnds` contains the same `chainId`
with `end: 'start'` and `end: 'end'` for a single short belt chain.

**Concrete example.** Chain 1857 (single 4m belt segment near the aluminum-scrap
refinery cluster):
- `location0` at (120756, -29899) — 100 cm from smart-splitter `7343671`
- `location1` at (120956, -30246) — 499 cm from the same smart-splitter
- 374 cm from `Build_FoundryMk1_C_7345403` running the Aluminum Ingot recipe

Reported as a self-loop on smart-splitter `7343671`. Physically it is
`smart-splitter → 4m belt → foundry`.

**Root cause.** Two interacting issues:
1. `resolveJunctions` (`beltGraph.ts:533,543`) picks `near[0]` — first match
   from the spatial-index iteration order. With `junctionSnap = 500` and dense
   builds, the chain's far endpoint is often inside its own start-junction's
   snap sphere.
2. `resolveBuildings` is gated by `!chain.startJunction` /
   `!chain.endJunction` (`beltGraph.ts:639-642`). Once the phantom junction
   match lands, the closer building is never considered.

## Bug 2 — first-match-wins instead of closest-match

**Symptom.** When multiple junctions sit within `junctionSnap` of a chain
endpoint, the resolver picks one by spatial-index iteration order rather than
by Euclidean distance.

**Why this matters here.** The refinery cluster has five junctions within
~1000 cm of the priority-merger at (120566, -28970): priority-merger at 0 cm,
plain splitter at 401 cm, smart-splitter at 500 cm, smart-splitter at 806 cm,
smart-splitter at 854 cm. Whichever sits first in the grid bucket wins,
regardless of which port the chain actually attaches to.

**Root cause.** `SpatialIndex.findNear` returns all candidates within radius
unsorted; both call sites at `beltGraph.ts:533-548` index `near[0]` directly.

**Audit of other resolvers in the codebase:**
- already closest-wins: `trainsHealth.ts:57-60`, `reads.ts:361-365`,
  `zoneGraph.ts:71-76`, `factoryMap.ts:631-632`,
  `beltGraph.ts:618-630` (`resolveBuildings.snapPoint`).
- first-match: `resolveJunctions` (both ends) and `orderChain`
  (`beltGraph.ts:354`, segment-to-segment chaining).

## Bug 3 — junction-on-building (or junction-on-junction) zero-length attachments lose their producer link

**Symptom.** A producer's output port has no outbound chain. Refinery
`6535109` shows zero OUT pipe chains despite producing 120 m³/min of water.

**Root cause.** Players regularly bolt a junction directly onto a building's
port. There is usually a very short pipe (or belt) stub between, but:
- The stub's far end falls within the next junction's snap sphere, so it gets
  matched to *that* junction, not to the producer building's port.
- Equivalently, the producer building's port falls within the junction's snap
  sphere, and `resolveBuildings` skips because `startJunction` is set.

Net: the producer → junction edge is never recorded in the graph. The
producer becomes a dead-end in flow propagation.

**Mirror in belts.** Priority-merger `7456480` (refinery aluminum-scrap output)
has `connectedChainEnds = [{ chainId: 1879, end: 'end' }]` — only the inbound
chain from the refinery, no outbound. The merger's output goes somewhere but
the next chain's `start` resolved to a different nearby junction.

## Fix direction

1. **Closest-wins everywhere.** Change `resolveJunctions` (and `orderChain` for
   consistency) to compute Euclidean distance per candidate and pick the
   minimum, not the first.
2. **Cross-entity arbitration.** Either unify junction+building snap into one
   pass, or have `resolveBuildings` always run and promote itself over a
   junction match when its match is closer. The latter is a smaller change;
   the former is more semantically clean.
3. **Comparable distance metrics.** Junctions today use distance-to-center
   with a 500 cm snap; buildings use distance-to-AABB with a 200 cm margin.
   These are not directly comparable. The TODO at `beltGraph.ts:584-586`
   (extend AABB-snap to junctions) gets us comparable metrics and lets us
   shrink the junction snap radius dramatically (junctions are small;
   AABB + ~50 cm port margin should suffice).
4. **Junction-on-X linking.** Separate pass that records implicit zero-length
   edges between adjacent entities (junction-port-to-building-port,
   junction-to-junction) within ~100 cm. Needed for flow propagation through
   bolted-on junctions.

(1) and (2) are this change. (3) and (4) are follow-up work tracked in the
junction-flow pass plan.

## Validation target

After the fix, chain 1857 should resolve to:
- `startJunction.id` = smart-splitter `7343671`, distance 100 cm
- `endBuilding.id` = `Build_FoundryMk1_C_7345403`, distance 374 cm
- `connectedChainEnds` on smart-splitter `7343671` should contain only one
  entry: `{ chainId: 1857, end: 'start' }` (the self-loop second entry gone).

## What shipped

1. **AABB-distance for junctions.** `resolveJunctions` now uses `ptToAABB` with
   the junction's `BoundingBox` when present (all four junction types expose
   one). Falls back to centre-distance for entities without a BoundingBox.
2. **Closest-wins everywhere.** `resolveJunctions`, `orderChain`'s next-segment
   pick, and `resolveBuildings.snapPoint` all iterate candidates and keep the
   smallest AABB face-distance.
3. **Centre-distance tie-break.** When multiple AABBs envelop the same
   endpoint (face-distance = 0 for all of them), the closer AABB centre wins.
   Necessary because refineries (~1000×2200×3000 cm) routinely swallow
   stacked junctions in their footprint — without this, the large AABB wins
   on iteration order and the junction's edge is lost.
4. **Cross-entity arbitration.** `resolveBuildings` now always runs and
   compares its match against the junction match from `resolveJunctions`,
   promoting the building when its `(dist, centerDist)` pair beats the
   junction's. The old `!chain.startJunction` gate is gone.
5. **`junctionNodes` derived from final chain state.** New helper
   `buildJunctionNodes` walks the post-arbitration chains, so a junction
   demoted to a building no longer leaves an orphaned
   `{ chainId, end }` entry in the topology summary.
6. **Snap defaults unified.** Both `junctionSnap` and `buildingSnap` default
   to 100 cm AABB-margin (down from 500 / 200 in the centre-distance era).
   The metrics are now directly comparable. CLI flags `--junction-snap` and
   `--building-snap` retain manual overrides.

## Measured impact (one server, 2617-chain belt graph)

- chain 1857: phantom self-loop replaced with correct
  `smart-splitter → foundry` resolution. Smart-splitter's
  `connectedChainEnds` for this chain now contains only `{end:'start'}`.
- chain 1776: previously phantom self-loop on a plain splitter; the v2
  AABB-only pass mis-promoted it to a refinery self-loop; the centre-distance
  tie-break in v3 correctly routes it as `plain-splitter → refinery`.
- `junctionNodeCount`: 1174 → 1219 (+45). Stacked junctions now correctly
  out-rank their enclosing building's AABB.
- `unresolvedChainCount`: 206 → 379 (+173). These are chains whose previous
  match was almost certainly a false positive from first-match-within-radius;
  they correctly fall outside the 100 cm AABB-margin now. Resolving them
  requires the deferred junction-on-junction zero-length passthrough work
  (bug #3 above).
- `danglingChainCount`: unchanged (Connected=false detection is independent
  of resolver behaviour).

## Follow-up (not in this fix)

- **Junction-on-junction zero-length attachments.** A separate pass should
  link adjacent junctions whose AABB centres are within ~100 cm — this is
  what turns the 173 newly-unresolved chains into real graph edges. Same
  pattern handles junction-on-building stacks where there is no chain stub
  at all.
- **Building self-loops.** A 200 cm belt with both ends inside a single
  refinery's AABB is suspect. Flag chains whose `startBuilding.id ===
  endBuilding.id` for review unless the building has multiple ports of the
  same item type (storage containers, hub terminals).
- **Pipe direction is not loc0→loc1.** Pipes are pressure-driven; segment
  ordering doesn't tell us flow direction. The nominal-flow pass needs to
  propagate flow from producer ports rather than trust the segment order.
