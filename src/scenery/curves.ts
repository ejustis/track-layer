import type { Vec2 } from '../core';

/**
 * Bézier handles for one control point, as offsets from it: [incoming, outgoing]. `null` means
 * "automatic": a smooth curve through the neighbouring points. Zero-length handles make a corner.
 */
export type Handle = [Vec2, Vec2] | null;

const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const len = (a: Vec2) => Math.hypot(a[0], a[1]);

/**
 * Automatic handles: tangent along the line between the neighbours (like a Catmull-Rom spline),
 * each handle a third of the distance to the point on its side, so the curve doesn't overshoot
 * when points are unevenly spaced. Open ends point at their neighbour.
 */
export function autoHandle(pts: Vec2[], i: number, closed: boolean): [Vec2, Vec2] {
  const n = pts.length;
  const prev = i > 0 ? pts[i - 1] : closed ? pts[n - 1] : null;
  const next = i < n - 1 ? pts[i + 1] : closed ? pts[0] : null;
  const p = pts[i];
  if (!prev && !next) return [[0, 0], [0, 0]];
  const dIn = prev ? len(sub(p, prev)) : 0, dOut = next ? len(sub(next, p)) : 0;
  let t: Vec2 = prev && next ? sub(next, prev) : next ? sub(next, p) : sub(p, prev!);
  const L = len(t) || 1;
  t = [t[0] / L, t[1] / L];
  return [[-t[0] * dIn / 3, -t[1] * dIn / 3], [t[0] * dOut / 3, t[1] * dOut / 3]];
}

export function handleAt(pts: Vec2[], handles: Handle[] | undefined, i: number, closed: boolean): [Vec2, Vec2] {
  return handles?.[i] ?? autoHandle(pts, i, closed);
}

/** The cubic Bézier controls of segment i (from point i to the next). */
export function segmentControls(pts: Vec2[], handles: Handle[] | undefined, i: number, closed: boolean): [Vec2, Vec2, Vec2, Vec2] {
  const j = (i + 1) % pts.length;
  const a = pts[i], d = pts[j];
  const ho = handleAt(pts, handles, i, closed)[1], hi = handleAt(pts, handles, j, closed)[0];
  return [a, [a[0] + ho[0], a[1] + ho[1]], [d[0] + hi[0], d[1] + hi[1]], d];
}

export function bezierPoint(c: [Vec2, Vec2, Vec2, Vec2], t: number): Vec2 {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, cc = 3 * u * t * t, d = t * t * t;
  return [a * c[0][0] + b * c[1][0] + cc * c[2][0] + d * c[3][0], a * c[0][1] + b * c[1][1] + cc * c[2][1] + d * c[3][1]];
}

/**
 * Sample the curve through the control points every `step` mm (roughly). Each segment's samples are
 * returned separately (without repeating the shared end point), so callers can map back to segments.
 */
export function bezierSegments(pts: Vec2[], handles: Handle[] | undefined, closed: boolean, step = 3): Vec2[][] {
  const n = pts.length, segs: Vec2[][] = [];
  const count = closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const c = segmentControls(pts, handles, i, closed);
    const approx = (len(sub(c[1], c[0])) + len(sub(c[2], c[1])) + len(sub(c[3], c[2])) + len(sub(c[3], c[0]))) / 2;
    const k = Math.max(1, Math.ceil(approx / step));
    const s: Vec2[] = [];
    for (let m = 0; m < k; m++) s.push(bezierPoint(c, m / k));
    segs.push(s);
  }
  return segs;
}

/** The whole curve as a polyline (an open curve ends on its last point; a closed one doesn't repeat its first). */
export function bezierPath(pts: Vec2[], handles: Handle[] | undefined, closed: boolean, step = 3): Vec2[] {
  if (pts.length < 2) return pts.map((p) => [p[0], p[1]] as Vec2);
  const out = bezierSegments(pts, handles, closed, step).flat();
  if (!closed) out.push([pts[pts.length - 1][0], pts[pts.length - 1][1]]);
  return out;
}

/** Ramer–Douglas–Peucker simplification (keeps the end points). */
export function simplify(pts: Vec2[], tol: number): Vec2[] {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = pts[a], dx = pts[b][0] - ax, dy = pts[b][1] - ay, L = Math.hypot(dx, dy) || 1;
    let best = -1, bd = tol;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / L;
      if (d > bd) { bd = d; best = i; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/**
 * Simplify a closed loop (first point not repeated). Plain RDP can't, since its start and end
 * coincide: split the loop at the point farthest from the start and simplify each half.
 */
export function simplifyClosed(pts: Vec2[], tol: number): Vec2[] {
  if (pts.length < 4) return pts.slice();
  let far = 0, fd = -1;
  pts.forEach((p, i) => { const d = Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]); if (d > fd) { fd = d; far = i; } });
  const a = simplify(pts.slice(0, far + 1), tol), b = simplify([...pts.slice(far), pts[0]], tol);
  return [...a, ...b.slice(1, -1)];
}

/** Points every `h` mm along a polyline (keeping both ends). */
export function resample(pts: Vec2[], h: number): Vec2[] {
  if (pts.length < 2) return pts.slice();
  const out: Vec2[] = [pts[0]];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let s = h - carry;
    while (s < L) { out.push([a[0] + ((b[0] - a[0]) * s) / L, a[1] + ((b[1] - a[1]) * s) / L]); s += h; }
    carry = L - (s - h);
  }
  const last = pts[pts.length - 1], prev = out[out.length - 1];
  if (Math.hypot(last[0] - prev[0], last[1] - prev[1]) > h * 0.3) out.push(last); else out[out.length - 1] = last;
  return out;
}

/** Radius of the circle through three points (Infinity when they're in line). */
export function radius3(a: Vec2, b: Vec2, c: Vec2): number {
  const ab = Math.hypot(b[0] - a[0], b[1] - a[1]), bc = Math.hypot(c[0] - b[0], c[1] - b[1]), ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
  const area2 = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  return area2 < 1e-12 ? Infinity : (ab * bc * ca) / (2 * area2);
}

/**
 * Ease a polyline wherever it bends tighter than `rMin`: points there are moved a little towards the
 * middle of their neighbours, repeatedly, until every bend is at least `rMin` (or `maxIter` passes).
 * Straight runs and gentle curves aren't touched; the ends stay put.
 */
export function limitCurvature(pts: Vec2[], rMin: number, maxIter = 400): Vec2[] {
  const p = pts.map((q) => [q[0], q[1]] as Vec2);
  for (let it = 0; it < maxIter; it++) {
    let changed = false;
    for (let i = 1; i + 1 < p.length; i++) {
      if (radius3(p[i - 1], p[i], p[i + 1]) >= rMin) continue;
      const mx = (p[i - 1][0] + p[i + 1][0]) / 2, my = (p[i - 1][1] + p[i + 1][1]) / 2;
      p[i] = [p[i][0] + (mx - p[i][0]) * 0.5, p[i][1] + (my - p[i][1]) * 0.5];
      changed = true;
    }
    if (!changed) break;
  }
  return p;
}
