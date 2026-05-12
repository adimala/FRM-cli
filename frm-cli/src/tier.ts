// Belt and pipe tier lookup tables. Shared by commands/beltGraph.ts and commands/reads.ts
// to avoid duplicated arrays and the circular-import workaround that previously kept
// reads.ts's liftTier() local.

export interface Tier { tier: string; ipm: number }

// Belt tier capacities in items/min. Mk6+ exists in later game but typically unlocked later.
export const BELT_TIERS: Tier[] = [
  { tier: 'Mk1', ipm: 60 },
  { tier: 'Mk2', ipm: 120 },
  { tier: 'Mk3', ipm: 270 },
  { tier: 'Mk4', ipm: 480 },
  { tier: 'Mk5', ipm: 780 },
  { tier: 'Mk6', ipm: 1200 },
];

// Pipe tier capacities in m³/min. Only Mk1/Mk2 exist (more may be added in future updates).
export const PIPE_TIERS: Tier[] = [
  { tier: 'Mk1', ipm: 300 },
  { tier: 'Mk2', ipm: 600 },
];

// Exact match returns the tier name; under-cap returns "<nextTier>-"; over-cap returns
// "Mk<N>+" where N is the highest known tier. ipm <= 0 returns 'unknown'.
export function tierFor(ipm: number, mode: 'belt' | 'pipe' = 'belt'): string {
  if (ipm <= 0) return 'unknown';
  const tiers = mode === 'pipe' ? PIPE_TIERS : BELT_TIERS;
  const match = tiers.find((t) => t.ipm === ipm);
  if (match) return match.tier;
  const above = tiers.find((t) => t.ipm > ipm);
  return above ? `${above.tier}-` : `Mk${tiers.length}+`;
}
