// Biome lookup table derived from AnthorNet/SC-InteractiveMap (src/GameMap.js).
// Biomes are approximated as 51,200 UE cm × 51,200 UE cm grid cells.
// Source formula (SCIM): biomeX = round((x - WEST - OFFSET) / 100 / 512)
//                         biomeY = round((-y - NORTH - OFFSET) / 100 / 512)
// where WEST = -324698.832031, NORTH = -375000, OFFSET = 135600 (67800 * 2).

const MAPPING_BOUND_WEST = -324698.832031;
const MAPPING_BOUND_NORTH = -375000;
const EXTRA_OFFSET = 135600;
export const BIOME_CELL_SIZE_CM = 51200;

// Sparse grid: BIOME_GRID[biomeY][biomeX] = biome name.
// biomeY rows 1–12 (south → north), biomeX columns 0–13 (west → east).
const BIOME_GRID: Record<number, Record<number, string>> = {
  12: {                                                                                                                                9: 'Spire Coast',         10: 'Spire Coast',    11: 'Dune Desert',    12: 'Dune Desert',    13: 'Dune Desert'   },
  11: {                                              5: 'Desert Canyons',        6: 'Spire Coast',         7: 'Spire Coast',         8: 'Spire Coast',         9: 'Spire Coast',         10: 'Spire Coast',    11: 'Dune Desert',    12: 'Dune Desert',    13: 'Dune Desert'   },
  10: {  0: 'Rocky Desert',  1: 'Rocky Desert',     2: 'Rocky Desert',          3: 'Rocky Desert',        4: 'Rocky Desert',        5: 'Desert Canyons',      6: 'Spire Coast',         7: 'Spire Coast',     8: 'Spire Coast',     9: 'Spire Coast',    10: 'Spire Coast',    11: 'Dune Desert',    12: 'Dune Desert',    13: 'Dune Desert'   },
   9: {  0: 'Rocky Desert',  1: 'Rocky Desert',     2: 'Rocky Desert',          3: 'Rocky Desert',        4: 'Rocky Desert',        5: 'Northern Forest',     6: 'Northern Forest',     7: 'Northern Forest', 8: 'Desert Canyons',  9: 'Desert Canyons', 10: 'Dune Desert',    11: 'Dune Desert',    12: 'Dune Desert',    13: 'Dune Desert'   },
   8: {  0: 'Rocky Desert',  1: 'Rocky Desert',     2: 'Rocky Desert',          3: 'Rocky Desert',        4: 'Crater Lake',         5: 'Crater Lake',         6: 'Northern Forest',     7: 'Northern Forest', 8: 'Maze Canyon',     9: 'Desert Canyons', 10: 'Dune Desert',    11: 'Dune Desert',    12: 'Dune Desert',    13: 'Dune Desert'   },
   7: {  0: 'Rocky Desert',  1: 'Rocky Desert',     2: 'Rocky Desert',          3: 'Rocky Desert',        4: 'Crater Lake',         5: 'Crater Lake',         6: 'Lake Forest',         7: 'Lake Forest',     8: 'Maze Canyon',     9: 'Titan Forest',   10: 'Titan Forest',   11: 'Titan Forest',   12: 'Swamp',          13: 'Dune Desert'   },
   6: {                       1: 'Red Jungle',       2: 'Red Jungle',            3: 'Red Jungle',          4: 'Red Jungle',          5: 'Red Bamboo Fields',   6: 'Red Bamboo Fields',   7: 'Titan Forest',    8: 'Titan Forest',    9: 'Titan Forest',   10: 'Swamp',          11: 'Swamp'                                                     },
   5: {                       1: 'Islands',          2: 'Jungle Spires',         3: 'Western Dune Forest', 4: 'Red Jungle',          5: 'Red Bamboo Fields',   6: 'Red Bamboo Fields',   7: 'Eastern Dune Forest', 8: 'Titan Forest', 9: 'Eastern Dune Forest', 10: 'Swamp',    11: 'Swamp'                                                     },
   4: {                       1: 'Islands',          2: 'Jungle Spires',         3: 'Jungle Spires',       4: 'Western Dune Forest', 5: 'Western Dune Forest', 6: 'Eastern Dune Forest', 7: 'Eastern Dune Forest', 8: 'Eastern Dune Forest', 9: 'Eastern Dune Forest', 10: 'Abyss Cliffs'                                             },
   3: {                                              2: 'Jungle Spires',         3: 'Jungle Spires',       4: 'Snaketree Forest',    5: 'Snaketree Forest',    6: 'Grass Fields',        7: 'Southern Forest', 8: 'Blue Crater',     9: 'Blue Crater',    10: 'Abyss Cliffs'                                                             },
   2: {                                                                          3: 'Grass Fields',        4: 'Grass Fields',        5: 'Grass Fields',        6: 'Southern Forest',     7: 'Southern Forest', 8: 'Blue Crater',     9: 'Blue Crater',    10: 'Abyss Cliffs'                                                             },
   1: {                       1: 'Paradise Island',  2: 'Paradise Island',       3: 'Paradise Island',     4: 'Grass Fields',        5: 'Grass Fields',        6: 'Grass Fields',                              8: 'Blue Crater',     9: 'Blue Crater'                                                                                     },
};

export interface BiomeLookupResult {
  /** Biome name, or null if the coordinate is outside all named cells. */
  biome: string | null;
  cell: { biomeX: number; biomeY: number };
  /** Approximate cell bounding box in UE cm. Each cell is ~512 m × 512 m. */
  cellBounds: { minX: number; maxX: number; minY: number; maxY: number };
}

export function lookupBiome(x: number, y: number): BiomeLookupResult {
  const biomeX = Math.round((x - MAPPING_BOUND_WEST - EXTRA_OFFSET) / BIOME_CELL_SIZE_CM);
  const biomeY = Math.round((-y - MAPPING_BOUND_NORTH - EXTRA_OFFSET) / BIOME_CELL_SIZE_CM);
  const biome = BIOME_GRID[biomeY]?.[biomeX] ?? null;

  // Cell center in UE cm (inverse of the lookup formula)
  const cx = biomeX * BIOME_CELL_SIZE_CM + MAPPING_BOUND_WEST + EXTRA_OFFSET;
  const cy = -(biomeY * BIOME_CELL_SIZE_CM + MAPPING_BOUND_NORTH + EXTRA_OFFSET);
  const half = BIOME_CELL_SIZE_CM / 2;

  return {
    biome,
    cell: { biomeX, biomeY },
    cellBounds: {
      minX: Math.round(cx - half),
      maxX: Math.round(cx + half),
      minY: Math.round(cy - half),
      maxY: Math.round(cy + half),
    },
  };
}

/** Sorted list of all distinct biome names in the lookup table. */
export const ALL_BIOMES: string[] = [
  ...new Set(Object.values(BIOME_GRID).flatMap((row) => Object.values(row))),
].sort();
