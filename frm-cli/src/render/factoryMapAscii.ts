import type { MapLayout, ClusterPin, PlayerPin } from './mapLayout.js';
import { projectPin } from './mapLayout.js';
import { terminalWidth } from './index.js';

const MARKERS = '123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function fmtPowerMW(mw: number): string {
  if (mw >= 1000) return `${(mw / 1000).toFixed(1)} GW`;
  return `${Math.round(mw)} MW`;
}

// First 10 chars of the cluster name stem: strip "zone" suffix and everything from "(" onward.
function shortLabel(label: string, maxLen = 10): string {
  const stem = label.replace(/\s*zone\b.*/i, '').replace(/\s*\(.*/, '').trim();
  return stem.length <= maxLen ? stem : stem.slice(0, maxLen);
}

export function renderFactoryMapAscii(layout: MapLayout, opts?: { cols?: number; labels?: boolean }): string {
  const cols = opts?.cols ?? terminalWidth(80);
  const rows = Math.round(cols / 2);
  const useLabels = opts?.labels ?? false;
  const { bounds, pins } = layout;

  // Allocate rows × cols char grid, fill with ' '
  const grid: string[][] = Array.from({ length: rows }, () => Array(cols).fill(' '));

  // Fill interior with '.'
  for (let r = 1; r < rows - 1; r++) {
    for (let c = 1; c < cols - 1; c++) {
      grid[r][c] = '.';
    }
  }

  // Border: +----+ top/bottom, | | sides
  for (let c = 1; c < cols - 1; c++) {
    grid[0][c] = '-';
    grid[rows - 1][c] = '-';
  }
  grid[0][0] = '+';
  grid[0][cols - 1] = '+';
  grid[rows - 1][0] = '+';
  grid[rows - 1][cols - 1] = '+';
  for (let r = 1; r < rows - 1; r++) {
    grid[r][0] = '|';
    grid[r][cols - 1] = '|';
  }

  // Compass labels
  const midCol = Math.floor(cols / 2);
  const midRow = Math.floor(rows / 2);
  grid[0][midCol] = 'N';
  grid[rows - 1][midCol] = 'S';
  grid[midRow][0] = 'W';
  grid[midRow][cols - 1] = 'E';

  // Single-char placement with right-nudge on collision (used for numbered markers and @)
  const occupied = new Map<string, true>();

  function nudgePlace(row: number, col: number, char: string): void {
    const r = Math.max(1, Math.min(rows - 2, row));
    for (let delta = 0; delta < cols - 2; delta++) {
      const c = Math.max(1, Math.min(cols - 2, col + delta));
      const key = `${r},${c}`;
      if (!occupied.has(key)) {
        grid[r][c] = char;
        occupied.set(key, true);
        return;
      }
    }
    grid[r][Math.max(1, Math.min(cols - 2, col))] = char;
  }

  // Multi-char label placement: write left-to-right from startCol, clip at border.
  // Overwrites existing chars (overlaps are acceptable when --labels is used).
  function placeLabel(row: number, startCol: number, text: string): void {
    const r = Math.max(1, Math.min(rows - 2, row));
    for (let i = 0; i < text.length; i++) {
      const c = startCol + i;
      if (c < 1 || c > cols - 2) break;
      grid[r][c] = text[i];
      occupied.set(`${r},${c}`, true);
    }
  }

  for (const pin of pins) {
    const { col, row } = projectPin(pin, bounds, cols, rows);
    if (pin.kind === 'cluster') {
      if (useLabels) {
        placeLabel(row, col, shortLabel(pin.cluster.label));
      } else {
        nudgePlace(row, col, pin.index < MARKERS.length ? MARKERS[pin.index] : '?');
      }
    } else {
      nudgePlace(row, col, '@');
    }
  }

  // Render grid rows to strings
  const lines: string[] = grid.map((r) => r.join(''));

  // Legend
  const clusterPins = pins.filter((p): p is ClusterPin => p.kind === 'cluster');
  const playerPins = pins.filter((p): p is PlayerPin => p.kind === 'player');

  lines.push('');
  const filteredNote = layout.filteredClusters > 0
    ? `, ${layout.filteredClusters} filtered < ${layout.minBuildings} bldgs`
    : '';
  lines.push(`--- clusters (${clusterPins.length} shown${filteredNote}) ---`);

  for (const pin of clusterPins) {
    const { cluster: c } = pin;
    const key = useLabels
      ? shortLabel(c.label).padEnd(10)
      : (pin.index < MARKERS.length ? MARKERS[pin.index] : '?').padEnd(1);
    const label = c.label.length > 40 ? c.label.slice(0, 37) + '...' : c.label;
    const bldgs = String(c.memberIds.length).padStart(4);
    const power = fmtPowerMW(c.power.consumedMW).padStart(8);
    lines.push(` ${key}  ${label.padEnd(40)}  ${c.quadrant.padEnd(2)}  ${bldgs} bldgs  ${power}`);
  }

  if (playerPins.length > 0) {
    lines.push('--- players ---');
    for (const pin of playerPins) {
      lines.push(` @  ${pin.name}`);
    }
  }

  return lines.join('\n') + '\n';
}
