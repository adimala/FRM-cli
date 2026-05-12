# factory-map --format map: Implementation Plan

## Status: Ready to implement (locked in, not yet started)

---

## User decisions (locked in)

| Decision | Choice |
|---|---|
| Aspect ratio | Compensate — `rows ≈ cols / 2` so the map looks geometrically correct |
| Label style | Numbered markers (`1`–`9`, then `A`–`Z`) + legend below the map |
| Map content | Cluster markers + player positions (`@`); filter small clusters (default `--min-buildings 5`) |
| HTML target | Static self-contained `.html` file (`frm factory-map --format html > map.html`) |

---

## Architecture: two layers

### Layer 1 — `src/render/mapLayout.ts` (view model)

Pure serializable data + one pure projection function. Shared by ASCII and HTML renderers.

```typescript
interface MapBounds { minX: number; maxX: number; minY: number; maxY: number; }

interface ClusterPin { kind: 'cluster'; index: number; x: number; y: number; cluster: FactoryMapCluster; }
interface PlayerPin  { kind: 'player';  x: number; y: number; name: string; online: boolean; }
type MapPin = ClusterPin | PlayerPin;

interface MapLayout {
  bounds: MapBounds;
  pins: MapPin[];          // UE cm coords — not pre-projected
  generatedAt: string;
  totalClusters: number;   // before minBuildings filter
  filteredClusters: number;
}

function buildMapLayout(
  map: FactoryMap,
  players: FrmPlayer[],
  opts?: { minBuildings?: number },   // default 5
): MapLayout

// Shared projection — called by both ASCII and HTML renderers with their own cols/rows
function projectPin(
  pin: MapPin,
  bounds: MapBounds,
  cols: number,
  rows: number,
): { col: number; row: number }
```

**Projection rules:**
- `col = Math.round((x - minX) / (maxX - minX) * (cols - 3)) + 1`
- `row = Math.round((1 - (y - minY) / (maxY - minY)) * (rows - 3)) + 1`
- Y is inverted: +Y = South in UE → higher Y maps to higher row (further down the screen)
- `rows = Math.round(cols / 2)` for aspect compensation

**Filtering:**
- Clusters: skip if `cluster.memberIds.length < minBuildings`
- Players: skip if `!p.location` (offline players have no coords)

### Layer 2a — `src/render/factoryMapAscii.ts` (ASCII serializer)

```typescript
function renderFactoryMapAscii(layout: MapLayout, opts?: { cols?: number }): string
```

Grid steps:
1. Allocate `rows × cols` char grid, fill with ` `
2. Fill interior (inside border) with `.`
3. Draw `+---+` / `|   |` border
4. Compass labels: `N` top-center, `S` bottom-center, `W` left-center, `E` right-center
5. Project + place cluster markers (`1`–`9` then `A`–`Z`)
6. Project + place player markers: `@` (online only)
7. Collision nudge: if two markers land on same cell, shift later one right by 1
8. Render grid rows to strings
9. Append legend:

```
--- clusters (19 shown, 10 filtered < 5 bldgs) ---
 1  Heavy Modular Frame   NW  115 bldgs  21.5 GW
 2  Solid Biofuel Power   NW   92 bldgs   0.3 GW
 ...
--- players ---
 @  PlayerName
```

### Layer 2b — `src/render/factoryMapHtml.ts` (future HTML serializer)

- Same `MapLayout` input, same `projectPin` at SVG resolution (e.g. 1200×800)
- Self-contained HTML with embedded JS: `<canvas>` or `<svg>`
- Cluster bubbles sized by building count, colored by power utilization
- Hover tooltips with full cluster data from `pin.cluster`
- Wired as `--format html`

---

## No useful ASCII grid libraries exist on npm

- `ascii-art` — no 2D spatial grid, no label collision
- `terminal-kit`, `drawille` — require live TTY, can't emit plain strings

Rolling our own: ~50 lines of TypeScript, zero new dependencies.

---

## CLI wiring (`src/cli.ts`)

Add `--format <fmt>` and `--min-buildings <n>` to **both**:

### `factory-map --format map`
- Builds cluster map from live API (existing behavior)
- Writes cache (existing)
- Fetches players live via `reads.players(cfg())` — if it fails, warn on stderr, continue without players
- Renders via `buildMapLayout` → `renderFactoryMapAscii`

### `factory-zones --format map`
- Reads from cache (existing behavior: fails if no cache)
- Fetches players live (same as above)
- Renders via same renderer — no rebuild needed

JSON output is unchanged on both commands (`--format json` default).

---

## Files to create
| File | Purpose |
|---|---|
| `src/render/mapLayout.ts` | `MapLayout`, `buildMapLayout()`, `projectPin()` |
| `src/render/factoryMapAscii.ts` | `renderFactoryMapAscii()` |

## Files to modify
| File | Change |
|---|---|
| `src/cli.ts` | `--format` + `--min-buildings` on `factory-map` and `factory-zones` |

---

## Not in scope (this iteration)
- `--format html` (future)
- Bbox outlines (too dense at terminal resolution)
- Quadrant dividers
- Offline player markers (no location available)
