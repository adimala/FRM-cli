// Synthesize belt segments shaped like /getBelts output, then tag them so they can
// be fed directly into buildChains(). Segments form chains end-to-end with a small
// gap (well within snapRadius) plus a configurable fraction of disconnected loners.

interface RawSegment {
  ID: string;
  Name: string;
  ClassName: string;
  location0: { x: number; y: number; z: number };
  Connected0: boolean;
  location1: { x: number; y: number; z: number };
  Connected1: boolean;
  Length: number;
  ItemsPerMinute: number;
}

export interface TaggedSegmentLike {
  raw: RawSegment;
  kind: 'belt' | 'pipe' | 'lift';
}

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Build N belt segments organized into ~N/avgChainLen chains. Each chain is a series
// of segments laid end-to-end along a random axis. Chains start at random world points.
export function synthSegments(n: number, opts: { seed?: number; avgChainLen?: number; segLenCm?: number; snapGapCm?: number } = {}): TaggedSegmentLike[] {
  const r = rng(opts.seed ?? 0xc0ffee);
  const avgChainLen = opts.avgChainLen ?? 8;
  const segLen = opts.segLenCm ?? 400;
  const gap = opts.snapGapCm ?? 5;
  const out: TaggedSegmentLike[] = [];
  let i = 0;
  while (i < n) {
    const chainLen = Math.max(1, Math.round(avgChainLen * (0.5 + r())));
    const startX = (r() - 0.5) * 5_000_000;
    const startY = (r() - 0.5) * 5_000_000;
    const startZ = (r() - 0.5) * 20_000;
    const angle = r() * Math.PI * 2;
    const dx = Math.cos(angle) * segLen;
    const dy = Math.sin(angle) * segLen;
    let prevEnd = { x: startX, y: startY, z: startZ };
    for (let k = 0; k < chainLen && i < n; k++, i++) {
      const loc0 = { x: prevEnd.x + (k === 0 ? 0 : gap), y: prevEnd.y, z: prevEnd.z };
      const loc1 = { x: loc0.x + dx, y: loc0.y + dy, z: loc0.z };
      out.push({
        raw: {
          ID: `seg-${i}`,
          Name: `Belt_${i}`,
          ClassName: 'Build_ConveyorBeltMk3_C',
          location0: loc0,
          Connected0: k > 0,
          location1: loc1,
          Connected1: k < chainLen - 1,
          Length: segLen,
          ItemsPerMinute: 270,
        },
        kind: 'belt',
      });
      prevEnd = loc1;
    }
  }
  return out.slice(0, n);
}
