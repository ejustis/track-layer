/**
 * Lightweight timing. Add ?perf to the page URL to log how long the expensive steps take.
 * Works in workers and tests too (set globalThis.__perf = true).
 */
const g = globalThis as any;
const enabled = (): boolean => {
  if (g.__perf !== undefined) return !!g.__perf;
  try { g.__perf = typeof location !== 'undefined' && /[?&]perf\b/.test(location.search); } catch { g.__perf = false; }
  return g.__perf;
};

export function time<T>(label: string, fn: () => T): T {
  if (!enabled()) return fn();
  const t0 = performance.now();
  const r = fn();
  console.log(`[perf] ${label}: ${(performance.now() - t0).toFixed(1)} ms`);
  return r;
}

export async function timeAsync<T>(label: string, fn: () => Promise<T>): Promise<T> {
  if (!enabled()) return fn();
  const t0 = performance.now();
  const r = await fn();
  console.log(`[perf] ${label}: ${(performance.now() - t0).toFixed(1)} ms`);
  return r;
}

export function perfEnabled(): boolean { return enabled(); }
