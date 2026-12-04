// Shared math helpers. Units: millimetres. Angles in degrees, CCW from +x.
// World frame: x east, y north, z up; z = 0 is the top of the mounting board.

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
export type Polygon = Vec2[];

export const DEG = Math.PI / 180;

export interface Pose { x: number; y: number; h: number } // position + heading (deg)

export function normAngle(a: number): number {
  a = a % 360;
  if (a <= -180) a += 360;
  if (a > 180) a -= 360;
  return a;
}

export function angleDiff(a: number, b: number): number {
  return Math.abs(normAngle(a - b));
}

export function rot(p: Vec2, deg: number): Vec2 {
  const c = Math.cos(deg * DEG), s = Math.sin(deg * DEG);
  return [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
}

export function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/** Signed area; positive when counter-clockwise. */
export function polygonArea(poly: Polygon): number {
  let a = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const p = poly[i], q = poly[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

export function pointInPolygon(p: Vec2, poly: Polygon): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/**
 * `pointInPolygon` for a row of points at height `y`, x = `xAt(0..n-1)` (non-decreasing): writes 1/0
 * into `mask[off + i]`. The edge crossings of the row are worked out once with the same arithmetic,
 * so each answer is exactly what `pointInPolygon` gives, at a fraction of the cost.
 */
export function insideRow(poly: Polygon, y: number, n: number, xAt: (i: number) => number, mask: Uint8Array, off = 0): void {
  const xs: number[] = [];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > y) !== (b[1] > y)) xs.push(((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]);
  }
  xs.sort((p, q) => p - q);
  // inside when an odd number of crossings lie strictly right of x
  for (let i = 0, p = 0; i < n; i++) {
    const x = xAt(i);
    while (p < xs.length && xs[p] <= x) p++;
    mask[off + i] = (xs.length - p) & 1;
  }
}

/** Point-in-region for an outline with holes (even-odd over all rings). */
export function pointInRings(p: Vec2, rings: Polygon[]): boolean {
  let c = 0;
  for (const r of rings) if (pointInPolygon(p, r)) c++;
  return c % 2 === 1;
}

export function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

export function distToRings(p: Vec2, rings: Polygon[]): number {
  let d = Infinity;
  for (const r of rings) for (let i = 0; i < r.length; i++) d = Math.min(d, distToSegment(p, r[i], r[(i + 1) % r.length]));
  return d;
}

export function bbox(points: Vec2[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x; if (y < minY) minY = y;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Small deterministic PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let idCounter = 0;
export function uid(prefix = 'id'): string {
  idCounter++;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
}
