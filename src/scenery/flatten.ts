import type { Vec2 } from '../core';
import { HeightGrid, cloneGrid, sample } from '../terrain/heightgrid';
import { distanceField } from '../terrain/distance';
import { Area, WATER_DROP, corridor, offsetPolyline, polylineLength, projectOnPolyline } from './areas';

/** Steepest grade a flattened road is allowed (rise per run). */
export const ROAD_MAX_GRADE = 0.06;

const smoothstep = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

function inside(poly: Vec2[], x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}

/** Grid index window covering a bounding box grown by `pad` (clamped to the grid). */
function window(g: HeightGrid, pts: Vec2[], pad: number) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const i0 = Math.max(0, Math.floor((x0 - pad - g.x0) / g.cell)), i1 = Math.min(g.nx - 1, Math.ceil((x1 + pad - g.x0) / g.cell));
  const j0 = Math.max(0, Math.floor((y0 - pad - g.y0) / g.cell)), j1 = Math.min(g.ny - 1, Math.ceil((y1 + pad - g.y0) / g.cell));
  return { i0, i1, j0, j1 };
}

function median(v: number[]): number {
  if (!v.length) return 0;
  const s = [...v].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Level the ground inside a polygon, easing back to the natural ground over `blend` mm outside it. */
function flattenPolygon(g: HeightGrid, a: Area, blend: number) {
  const poly = a.pts;
  if (poly.length < 3) return;
  const w = window(g, poly, blend + g.cell);
  if (w.i0 > w.i1 || w.j0 > w.j1) return;
  const nx = w.i1 - w.i0 + 1, ny = w.j1 - w.j0 + 1;
  const isIn = new Uint8Array(nx * ny), within: number[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = g.x0 + (w.i0 + i) * g.cell, y = g.y0 + (w.j0 + j) * g.cell;
    if (inside(poly, x, y)) { isIn[j * nx + i] = 1; within.push(g.h[(w.j0 + j) * g.nx + w.i0 + i]); }
  }
  // small plots may fall between grid nodes: sample the ground at the corners and centre instead
  if (!within.length) for (const [x, y] of poly) within.push(sample(g, x, y));
  const level = a.level ?? median(within) - (a.kind === 'water' ? WATER_DROP : 0);
  const dist = blend > 0 ? distanceField({ nx, ny, cell: g.cell, x0: g.x0 + w.i0 * g.cell, y0: g.y0 + w.j0 * g.cell }, [[...poly, poly[0]]], [], blend + g.cell) : null;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = (w.j0 + j) * g.nx + w.i0 + i;
    if (isIn[j * nx + i]) { g.h[k] = level; continue; }
    const d = dist ? dist[j * nx + i] : Infinity;
    if (d < blend) { const t = smoothstep(d / blend); g.h[k] = level * (1 - t) + g.h[k] * t; }
  }
}

/**
 * Height along a road's centre line: the ground sampled every cell, smoothed with a moving average
 * and then limited to ROAD_MAX_GRADE in both directions.
 */
export function roadProfile(g: HeightGrid, a: Area, step: number): { s: number[]; z: number[] } {
  const pts = a.pts, L = polylineLength(pts);
  const n = Math.max(2, Math.ceil(L / step) + 1);
  const s: number[] = [], raw: number[] = [];
  let seg = 1, acc = 0;
  for (let k = 0; k < n; k++) {
    const target = (L * k) / (n - 1);
    while (seg < pts.length - 1 && acc + Math.hypot(pts[seg][0] - pts[seg - 1][0], pts[seg][1] - pts[seg - 1][1]) < target) {
      acc += Math.hypot(pts[seg][0] - pts[seg - 1][0], pts[seg][1] - pts[seg - 1][1]); seg++;
    }
    const p = pts[seg - 1], q = pts[seg], sl = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, t = Math.min(1, (target - acc) / sl);
    s.push(target);
    raw.push(a.level ?? sample(g, p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t));
  }
  if (a.level !== undefined) return { s, z: raw };
  // moving average over about 3 road widths
  const r = Math.max(1, Math.round((3 * corridor(a).road) / (L / (n - 1) || 1)));
  const z = raw.map((_, k) => { let sum = 0, c = 0; for (let m = Math.max(0, k - r); m <= Math.min(n - 1, k + r); m++) { sum += raw[m]; c++; } return sum / c; });
  // grade limit: forward then backward pass
  for (let k = 1; k < n; k++) { const ds = s[k] - s[k - 1]; z[k] = Math.min(z[k - 1] + ROAD_MAX_GRADE * ds, Math.max(z[k - 1] - ROAD_MAX_GRADE * ds, z[k])); }
  for (let k = n - 2; k >= 0; k--) { const ds = s[k + 1] - s[k]; z[k] = Math.min(z[k + 1] + ROAD_MAX_GRADE * ds, Math.max(z[k + 1] - ROAD_MAX_GRADE * ds, z[k])); }
  return { s, z };
}

function interp(prof: { s: number[]; z: number[] }, at: number): number {
  const { s, z } = prof;
  if (at <= s[0]) return z[0];
  if (at >= s[s.length - 1]) return z[z.length - 1];
  let lo = 0, hi = s.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m] <= at) lo = m; else hi = m; }
  const t = (at - s[lo]) / (s[hi] - s[lo] || 1);
  return z[lo] + (z[hi] - z[lo]) * t;
}

/** Grade a road (and its sidewalks) to its smoothed profile, easing into the ground over `blend` mm. */
function flattenRoad(g: HeightGrid, a: Area, blend: number, ratio: number) {
  if (a.pts.length < 2) return;
  const c = corridor(a, ratio);
  const prof = roadProfile(g, a, Math.max(1, g.cell));
  const reach = Math.max(c.left, c.right) + blend + g.cell;
  const w = window(g, [...offsetPolyline(a.pts, c.left), ...offsetPolyline(a.pts, -c.right)], blend + g.cell);
  for (let j = w.j0; j <= w.j1; j++) for (let i = w.i0; i <= w.i1; i++) {
    const x = g.x0 + i * g.cell, y = g.y0 + j * g.cell;
    const pr = projectOnPolyline(a.pts, x, y);
    if (pr.d2 > reach * reach) continue;
    const half = pr.lateral >= 0 ? c.left : c.right;
    const out = Math.hypot(Math.max(0, Math.abs(pr.lateral) - half), pr.beyond);
    const k = j * g.nx + i, level = interp(prof, pr.s);
    if (out <= 0) g.h[k] = level;
    else if (out < blend) { const t = smoothstep(out / blend); g.h[k] = level * (1 - t) + g.h[k] * t; }
  }
}

/**
 * Apply the flattening of every area that asks for it, in drawing order, on a copy of the grid.
 * This runs before the track fit, so the track bed always wins where they meet.
 */
export function applyAreas(src: HeightGrid, areas: Area[], blend: number, ratio = 160): HeightGrid {
  const todo = areas.filter((a) => a.flatten && a.pts.length >= (a.shape === 'path' ? 2 : 3));
  if (!todo.length) return src;
  const g = cloneGrid(src);
  const b = Math.max(blend, 2 * g.cell);
  for (const a of todo) { if (a.shape === 'path') flattenRoad(g, a, b, ratio); else flattenPolygon(g, a, b); }
  return g;
}
