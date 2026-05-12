// Peak-memory wrapper. Samples process.memoryUsage() periodically while fn runs and
// reports peak heapUsed + RSS in MB. The sampler runs on setInterval with unref(), so
// it never holds the event loop open beyond the wrapped call.

export interface MemReport {
  durMs: number;
  peakHeapMB: number;
  peakRssMB: number;
  startHeapMB: number;
  endHeapMB: number;
}

function mb(b: number): number {
  return Math.round((b / 1024 / 1024) * 100) / 100;
}

export async function withMemSample<T>(
  fn: () => Promise<T> | T,
  intervalMs = 10,
): Promise<{ value: T; mem: MemReport }> {
  let peakHeap = 0;
  let peakRss = 0;
  const tick = () => {
    const m = process.memoryUsage();
    if (m.heapUsed > peakHeap) peakHeap = m.heapUsed;
    if (m.rss > peakRss) peakRss = m.rss;
  };
  const startHeap = process.memoryUsage().heapUsed;
  tick();
  const id = setInterval(tick, intervalMs);
  id.unref?.();
  const t0 = process.hrtime.bigint();
  try {
    const value = await fn();
    const durMs = Number(process.hrtime.bigint() - t0) / 1e6;
    tick();
    clearInterval(id);
    return {
      value,
      mem: {
        durMs: Math.round(durMs * 1000) / 1000,
        peakHeapMB: mb(peakHeap),
        peakRssMB: mb(peakRss),
        startHeapMB: mb(startHeap),
        endHeapMB: mb(process.memoryUsage().heapUsed),
      },
    };
  } finally {
    clearInterval(id);
  }
}
