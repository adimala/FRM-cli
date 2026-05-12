# zone-graph implementation plan

## Command: `frm zone-graph`

New file: `frm-cli/src/commands/zoneGraph.ts`
Register in: `frm-cli/src/cli.ts`

### Flags
- `--no-belt-chains` — skip belt-graph fetch (drone edges only, fast)
- (belt edges are ON by default)

### Output type: `FrmZoneGraphOut` (add to `frm-types-out.ts`)

```ts
export interface FrmZoneDroneEdge {
  type: 'drone';
  zoneAId: string;   // sorted lexicographically so A < B
  zoneBId: string;
  stationA: { id: string; name: string; outboundItems: string[]; inboundItems: string[] };
  stationB: { id: string; name: string; outboundItems: string[]; inboundItems: string[] } | null;
}

export interface FrmZoneBeltEdgeChain {
  chainId: number;
  capacityPerMin: number;
  tier: string;
}

export interface FrmZoneBeltEdge {
  type: 'belt';
  fromZoneId: string;
  toZoneId: string;
  chainCount: number;
  totalCapacityPerMin: number;
  chains: FrmZoneBeltEdgeChain[];
}

export type FrmZoneEdge = FrmZoneDroneEdge | FrmZoneBeltEdge;

export interface FrmZoneGraphOut {
  factoryMapAge: string;             // human-readable cache age e.g. "5m ago"
  zoneCount: number;
  droneEdgeCount: number;
  beltEdgeCount: number;
  unresolvedDroneStations: Array<{
    id: string;
    name: string;
    pairedStation: string;
    zoneId: string | null;           // null = station outside all cluster bboxes
  }>;
  edges: FrmZoneEdge[];
}
```

---

## Algorithm

### Setup (always)
1. Load factory-map from `.frm-cache/factory-map.json` via `readCache()`. Die with hint if missing or stale schema.
2. Build `memberSet: Map<buildingId, zoneId>` from `clusters[].memberIds` — used for belt edge zone lookups.
3. Build `clusterList: Array<{ id, bbox }>` from clusters — used for spatial drone station assignment.

### Drone edges (always)
4. Fetch `/getDroneStation` live.
5. For each station, assign to a zone:
   - Check each cluster's **unpadded** bbox for containment.
   - If exactly one match → that zone.
   - If multiple matches (overlapping bboxes) → closest cluster center.
   - If no match → `zoneId: null`.
6. Build `Map<stationName, { zoneId, id, outboundItems, inboundItems }>`.
7. For each station where `pairedStation !== 'None'`:
   - Look up partner by name in the map.
   - If both zones non-null and **different** → emit `FrmZoneDroneEdge` (dedup by sorted zone-ID pair; one edge per pair).
   - If partner not found or partner zone null → add to `unresolvedDroneStations`.
   - Intra-zone pairs (same zone) → skip silently.

### Belt edges (default; skipped with `--no-belt-chains`)
8. Import and call `beltGraph(cfg, { stats: true })` — stats mode omits segment lists.
9. Build zone lookup from `memberSet` (already built in step 2).
10. **Direct cross-zone chains**: for each chain where `startBuilding?.id` and `endBuilding?.id` both resolve to different zones → record directed edge `(startZone → endZone)`.
11. **Storage-mediated edges**: for each storage container building ID that appears in `storagePassthroughEnds`:
    - Chains where `endBuilding.id === containerID` → entering chains (upstream). Upstream zone = chain's `startBuilding` zone.
    - Chains where `startBuilding.id === containerID` → exiting chains (downstream). Downstream zone = chain's `endBuilding` zone.
    - Cross product: for each (entering, exiting) pair where upstream zone ≠ downstream zone → directed edge.
12. **Floor-hole-mediated edges**: for each `floorHoleEnd` link:
    - Chain A whose `end = 'end'` links to chain B whose `end = 'start'` → flow A→B.
    - Upstream zone = chain A's `startBuilding` zone; downstream zone = chain B's `endBuilding` zone.
    - If zones differ → directed edge.
13. Group all directed edges by `(fromZoneId, toZoneId)`. For each group: sum capacities, collect chain refs, emit one `FrmZoneBeltEdge`.

---

## Key constraints
- `readCache()` already exists in `factoryMap.ts` — import and use it.
- `beltGraph()` already exported from `beltGraph.ts` — import directly.
- Belt edges only use chains from `beltGraph` stats output (no segment arrays needed).
- `STORAGE_PASSTHROUGH_CLASSES` set is already defined in `beltGraph.ts` — re-check className when iterating storage containers (or just match by the IDs that appear in `storagePassthroughEnds`).
- For step 11 (storage-mediated): iterate `beltGraph` chains, not the `storagePassthroughEnds` entries — use the entries to identify container IDs, then look at which chains' `startBuilding`/`endBuilding` match those container IDs.
- No modifications to `factoryMap.ts`, `beltGraph.ts`, or the factory-map cache schema.
- All output via `out()` in `cli.ts`; errors via `die()`.

---

## Files to create/modify
- **CREATE** `frm-cli/src/commands/zoneGraph.ts`
- **MODIFY** `frm-cli/src/frm-types-out.ts` — add `FrmZoneDroneEdge`, `FrmZoneBeltEdge`, `FrmZoneBeltEdgeChain`, `FrmZoneEdge`, `FrmZoneGraphOut`
- **MODIFY** `frm-cli/src/cli.ts` — register `zone-graph` command
