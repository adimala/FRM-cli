import { describe, it, expect } from 'vitest';
import { tierFor, BELT_TIERS, PIPE_TIERS } from './tier.js';

describe('tierFor (belt mode, default)', () => {
  it('returns "unknown" for non-positive input', () => {
    expect(tierFor(0)).toBe('unknown');
    expect(tierFor(-5)).toBe('unknown');
  });

  it('matches exact tier capacities', () => {
    for (const t of BELT_TIERS) expect(tierFor(t.ipm)).toBe(t.tier);
  });

  it('returns "<nextTier>-" for under-cap values', () => {
    expect(tierFor(45)).toBe('Mk1-');   // below 60
    expect(tierFor(100)).toBe('Mk2-');  // between 60 and 120
    expect(tierFor(200)).toBe('Mk3-');  // between 120 and 270
  });

  it('returns "Mk6+" for over-cap values', () => {
    expect(tierFor(1500)).toBe('Mk6+');
    expect(tierFor(9999)).toBe('Mk6+');
  });
});

describe('tierFor (pipe mode)', () => {
  it('matches exact pipe capacities', () => {
    for (const t of PIPE_TIERS) expect(tierFor(t.ipm, 'pipe')).toBe(t.tier);
  });

  it('returns "Mk2+" for over-cap values in pipe mode', () => {
    expect(tierFor(900, 'pipe')).toBe('Mk2+');
  });

  it('returns "Mk1-" for under-cap pipe values', () => {
    expect(tierFor(100, 'pipe')).toBe('Mk1-');
  });
});
