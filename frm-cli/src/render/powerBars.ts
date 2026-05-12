// Render FrmPowerCircuit[] as a horizontal bar chart (--format bars).
// One bar per circuit: consumed fill, peak marker, fuse-risk indicator, battery row.

import type { FrmPowerCircuit } from '../frm-types.js';
import { terminalWidth } from './index.js';

function fmtMW(n: number): string {
  if (Math.abs(n) >= 1000) return `${(n / 1000).toFixed(1)} GW`;
  return `${Math.round(n)} MW`;
}

function fmtMWh(n: number): string {
  if (Math.abs(n) >= 1000) return `${(n / 1000).toFixed(1)} GWh`;
  return `${Math.round(n)} MWh`;
}

function renderBar(consumed: number, capacity: number, peak: number, width: number): string {
  if (capacity <= 0) return '[' + '-'.repeat(width) + ']';

  const consumedPos = Math.min(Math.round((consumed / capacity) * width), width);
  const peakPos = Math.round((peak / capacity) * width);
  const cells: string[] = Array(width).fill(' ');

  for (let i = 0; i < consumedPos; i++) cells[i] = '=';

  if (peakPos >= width) {
    // Peak exceeds capacity — overflow indicator
    cells[width - 1] = '!';
  } else if (peakPos > consumedPos) {
    cells[peakPos] = '^';
  }

  // Consumed end marker (only if not at a boundary or already marked)
  if (consumedPos > 0 && consumedPos < width && cells[consumedPos] === ' ') {
    cells[consumedPos] = '>';
  }

  return '[' + cells.join('') + ']';
}

export function renderPowerBars(circuits: FrmPowerCircuit[]): string {
  const lines: string[] = [];
  const w = terminalWidth(80);
  const barWidth = Math.max(20, w - 52);

  const hasGen = (c: FrmPowerCircuit) => c.PowerCapacity > 0;
  const isEmpty = (c: FrmPowerCircuit) =>
    c.PowerCapacity <= 0 && c.PowerMaxConsumed <= 0 && c.PowerConsumed <= 0;

  const active = circuits.filter((c) => !isEmpty(c));
  const emptyCircuits = circuits.filter(isEmpty);

  // Aggregate totals across circuits that have generators
  const totalCap = active.reduce((s, c) => s + c.PowerCapacity, 0);
  const totalCons = active.reduce((s, c) => s + c.PowerConsumed, 0);
  const totalProd = active.reduce((s, c) => s + c.PowerProduction, 0);
  const headroom = totalCap - totalCons;
  const fuseRiskCount = active.filter(
    (c) => hasGen(c) && c.PowerMaxConsumed > c.PowerCapacity,
  ).length;
  const fusedCount = active.filter((c) => c.FuseTriggered).length;

  // Header summary
  const utilPct = totalCap > 0 ? Math.round((totalCons / totalCap) * 100) : 0;
  lines.push(
    `Power  ${circuits.length} circuit${circuits.length !== 1 ? 's' : ''}` +
    `   consumed ${fmtMW(totalCons)} / cap ${fmtMW(totalCap)}  (${utilPct}%)` +
    `   headroom ${fmtMW(headroom)}   production ${fmtMW(totalProd)}`,
  );
  if (fusedCount > 0) lines.push(`  !! FUSE TRIPPED on ${fusedCount} circuit(s)`);
  if (fuseRiskCount > 0) lines.push(`  !! FUSE RISK on ${fuseRiskCount} circuit(s) — peak demand exceeds capacity`);
  lines.push('');

  for (const c of active) {
    if (!hasGen(c)) {
      // No generators on this circuit — show max demand only
      lines.push(`Circuit ${c.CircuitGroupID}  (no generators)  max demand: ${fmtMW(c.PowerMaxConsumed)}`);
      lines.push('');
      continue;
    }

    const pct = Math.round((c.PowerConsumed / c.PowerCapacity) * 100);
    const fuseRisk = c.PowerMaxConsumed > c.PowerCapacity;
    const riskTag = c.FuseTriggered
      ? '  !! FUSE TRIPPED'
      : fuseRisk
      ? '  !! FUSE RISK'
      : '';

    const bar = renderBar(c.PowerConsumed, c.PowerCapacity, c.PowerMaxConsumed, barWidth);
    lines.push(
      `Circuit ${c.CircuitGroupID}  ${bar}  ${fmtMW(c.PowerConsumed)} / ${fmtMW(c.PowerCapacity)}  ${pct}%${riskTag}`,
    );

    if (c.PowerMaxConsumed > c.PowerConsumed) {
      lines.push(`  peak demand: ${fmtMW(c.PowerMaxConsumed)}  (${Math.round((c.PowerMaxConsumed / c.PowerCapacity) * 100)}% of cap)`);
    }

    if ((c.BatteryCapacity ?? 0) > 0) {
      const batPct = Math.round(c.BatteryPercent ?? 0);
      const batFill = Math.round((batPct / 100) * 20);
      const batBar = '[' + '#'.repeat(batFill) + ' '.repeat(20 - batFill) + ']';
      lines.push(`  battery: ${batBar} ${batPct}%  ${fmtMWh(c.BatteryCapacity!)}`);
    }

    lines.push('');
  }

  if (emptyCircuits.length > 0) {
    lines.push(
      `${emptyCircuits.length} empty circuit(s): ${emptyCircuits.map((c) => `#${c.CircuitGroupID}`).join(', ')}`,
    );
  }

  return lines.join('\n') + '\n';
}
