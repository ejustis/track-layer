import type { Vec2 } from '../core';
import { HeightGrid, cloneGrid, sample } from '../terrain/heightgrid';
import { distanceField } from '../terrain/distance';
import { Area, WATER_DROP, corridor, offsetPolyline, polylineLength, projectOnPolyline, roadLine, areaPath } from './areas';

/**
 * Where the track is, so roads can meet it at a level crossing: road stations within `halfWidth` of a
 * track centre line are pinned to `level` (the track formation) and the grade leads up to them.
 */
export interface TrackPins { points: Vec2[]; halfWidth: number; level: number }

/** Default steepest grade for a road (rise per run); each road can set its own. */
export const ROAD_MAX_GRADE = 0.08;
export const roadGrade = (a: Area) => (a.grade ?? ROAD_MAX_GRADE * 100) / 100;

const smoothstep = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Polynomial smooth minimum: like min(a, b) but rounded over a band of width k (never above min). */
function smin(a: number, b: number, k: number): number {
  if (k <= 0) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - (h * h * k) / 4;
}

/**
 * Ground `out` mm beyond the edge of a levelled area: a bank no steeper than tanB (it eases in over
 * the first `fillet` mm), whose top rounds into the natural ground. Far enough out it is the ground.
 */
export function bankHeight(ground: number, level: number, out: number, tanB: number, fillet: number): number {
  if (out <= 0) return level;
  const allowed = tanB * (out < fillet ? (out * out) / (2 * fillet) : out - fillet / 2);
  const diff = ground - level, ad = Math.abs(diff);
  if (ad < 1e-9) return ground;
  const k = 0.5 * fillet * tanB * smoothstep(out / fillet);
  return level + Math.sign(diff) * smin(ad, allowed, k);
}

/** How far a bank can reach for a given height difference (window padding). */
const bankReach = (dh: number, tanB: number, fillet: number) => fillet + (dh + fillet * tanB) / Math.max(tanB, 0.05);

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

/** Level the ground inside a polygon; outside it, banks at the bank angle lead back to the natural ground. */
function flattenPolygon(g: HeightGrid, ref: HeightGrid, a: Area, blend: number, tanB: number, span: number) {
  const poly = areaPath(a);
  if (poly.length < 3) return;
  const pad = bankReach(span, tanB, blend) + g.cell;
  const w = window(g, poly, pad);
  if (w.i0 > w.i1 || w.j0 > w.j1) return;
  const nx = w.i1 - w.i0 + 1, ny = w.j1 - w.j0 + 1;
  const isIn = new Uint8Array(nx * ny), within: number[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x = g.x0 + (w.i0 + i) * g.cell, y = g.y0 + (w.j0 + j) * g.cell;
    if (inside(poly, x, y)) { isIn[j * nx + i] = 1; within.push(sample(ref, x, y)); }
  }
  // small plots may fall between grid nodes: sample the ground at the corners and centre instead
  if (!within.length) for (const [x, y] of poly) within.push(sample(ref, x, y));
  const level = a.level ?? median(within) - (a.kind === 'water' ? WATER_DROP : 0);
  const dist = distanceField({ nx, ny, cell: g.cell, x0: g.x0 + w.i0 * g.cell, y0: g.y0 + w.j0 * g.cell }, [[...poly, poly[0]]], [], pad);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = (w.j0 + j) * g.nx + w.i0 + i;
    if (isIn[j * nx + i]) { g.h[k] = level; continue; }
    const d = dist[j * nx + i];
    if (Number.isFinite(d)) g.h[k] = bankHeight(g.h[k], level, d, tanB, blend);
  }
}

/**
 * Height along a road's centre line. The ground is sampled every cell; then the road takes the middle
 * of the two grade-limited envelopes of that ground (the lowest line at the road's grade that stays
 * above it, and the highest that stays below), so rises are cut and dips filled by about the same
 * amount instead of the road lagging behind the ground. A short moving average smooths the result
 * (averaging keeps it within the grade).
 */
export function roadProfile(g: HeightGrid, a: Area, step: number, pins?: TrackPins): { s: number[]; z: number[] } {
  const pts = roadLine(a), L = polylineLength(pts);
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
  const gr = roadGrade(a);
  const up = [...raw], lo = [...raw];
  for (let k = 1; k < n; k++) { const d = gr * (s[k] - s[k - 1]); up[k] = Math.max(up[k], up[k - 1] - d); lo[k] = Math.min(lo[k], lo[k - 1] + d); }
  for (let k = n - 2; k >= 0; k--) { const d = gr * (s[k + 1] - s[k]); up[k] = Math.max(up[k], up[k + 1] - d); lo[k] = Math.min(lo[k], lo[k + 1] + d); }
  const mid = up.map((u, k) => (u + lo[k]) / 2);
  // a light smoothing (about one road width) just takes out grid noise; the grade limit does the rest
  const r = Math.max(1, Math.round((0.5 * corridor(a).road) / (L / (n - 1) || 1)));
  const z = mid.map((_, k) => { let sum = 0, c = 0; for (let m = Math.max(0, k - r); m <= Math.min(n - 1, k + r); m++) { sum += mid[m]; c++; } return sum / c; });
  if (pins?.points.length) pinToTrack(a, s, z, gr, pins);
  return { s, z };
}

/** Station positions along the centre line. */
function stationPoint(pts: Vec2[], at: number): Vec2 {
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1], q = pts[i], L = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (acc + L >= at || i === pts.length - 1) { const t = Math.max(0, Math.min(1, (at - acc) / (L || 1))); return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; }
    acc += L;
  }
  return pts[0];
}

/**
 * Level crossings: stations on the track are held at the formation, and the rest of the profile is
 * clamped to within the grade of them (the tightest cone from any pin), so the road ramps to the rails.
 */
function pinToTrack(a: Area, s: number[], z: number[], gr: number, pins: TrackPins) {
  const n = s.length, r2 = pins.halfWidth * pins.halfWidth;
  const pinned = s.map((at) => { const [x, y] = stationPoint(roadLine(a), at); return pins.points.some((p) => (p[0] - x) ** 2 + (p[1] - y) ** 2 < r2); });
  if (!pinned.some(Boolean)) return;
  const hi = s.map((_, k) => (pinned[k] ? pins.level : Infinity)), lo = s.map((_, k) => (pinned[k] ? pins.level : -Infinity));
  for (let k = 1; k < n; k++) { const d = gr * (s[k] - s[k - 1]); hi[k] = Math.min(hi[k], hi[k - 1] + d); lo[k] = Math.max(lo[k], lo[k - 1] - d); }
  for (let k = n - 2; k >= 0; k--) { const d = gr * (s[k + 1] - s[k]); hi[k] = Math.min(hi[k], hi[k + 1] + d); lo[k] = Math.max(lo[k], lo[k + 1] - d); }
  for (let k = 0; k < n; k++) z[k] = Math.min(hi[k], Math.max(lo[k], z[k]));
}

/** Deepest cut into and highest fill above the natural ground along a road's centre line (mm). */
export function roadEarthworks(g: HeightGrid, a: Area, pins?: TrackPins): { cut: number; fill: number } {
  if (a.shape !== 'path' || a.pts.length < 2 || !a.flatten) return { cut: 0, fill: 0 };
  const prof = roadProfile(g, a, Math.max(1, g.cell), pins);
  let cut = 0, fill = 0;
  prof.z.forEach((z, k) => { const d = z - rawAt(g, a, prof.s[k]); cut = Math.max(cut, -d); fill = Math.max(fill, d); });
  return { cut, fill };
}

function rawAt(g: HeightGrid, a: Area, at: number): number {
  let acc = 0;
  const pts = roadLine(a);
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1], q = pts[i], L = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (acc + L >= at || i === pts.length - 1) { const t = Math.max(0, Math.min(1, (at - acc) / (L || 1))); return sample(g, p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t); }
    acc += L;
  }
  return sample(g, a.pts[0][0], a.pts[0][1]);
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

/** Grade a road (and its sidewalks) to its profile; banks at the bank angle lead back to the ground. */
function flattenRoad(g: HeightGrid, ref: HeightGrid, a: Area, blend: number, ratio: number, tanB: number, span: number, pins?: TrackPins) {
  if (a.pts.length < 2) return;
  const c = corridor(a, ratio);
  const prof = roadProfile(ref, a, Math.max(1, g.cell), pins);
  const pad = bankReach(span, tanB, blend) + g.cell;
  const reach = Math.max(c.left, c.right) + pad;
  const line = roadLine(a, ratio);
  const w = window(g, [...offsetPolyline(line, c.left), ...offsetPolyline(line, -c.right)], pad);
  for (let j = w.j0; j <= w.j1; j++) for (let i = w.i0; i <= w.i1; i++) {
    const x = g.x0 + i * g.cell, y = g.y0 + j * g.cell;
    const pr = projectOnPolyline(line, x, y);
    if (pr.d2 > reach * reach) continue;
    const half = pr.lateral >= 0 ? c.left : c.right;
    const out = Math.hypot(Math.max(0, Math.abs(pr.lateral) - half), pr.beyond);
    const k = j * g.nx + i, level = interp(prof, pr.s);
    g.h[k] = bankHeight(g.h[k], level, out, tanB, blend);
  }
}

/**
 * Apply the flattening of every area that asks for it, in drawing order, on a copy of the grid.
 * This runs before the track fit, so the track bed always wins where they meet.
 */
/**
 * Levels come from `ref` (the natural ground; defaults to `src`), banks blend into `src`. The track
 * fit calls this twice with the same `ref`: before fitting, and again afterwards so the track's own
 * cut banks don't slice through a road or plot further out.
 */
export function applyAreas(src: HeightGrid, areas: Area[], blend: number, ratio = 160, bankAngle = 40, ref: HeightGrid = src, pins?: TrackPins): HeightGrid {
  const todo = areas.filter((a) => a.flatten && a.pts.length >= (a.shape === 'path' ? 2 : 3));
  if (!todo.length) return src;
  const g = cloneGrid(src);
  const b = Math.max(blend, 2 * g.cell);
  const tanB = Math.tan((Math.min(80, Math.max(10, bankAngle)) * Math.PI) / 180);
  let lo = Infinity, hi = -Infinity;
  for (const v of src.h) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const span = Math.min(hi - lo + 2 * WATER_DROP, 400); // largest height a bank might have to make up
  for (const a of todo) { if (a.shape === 'path') flattenRoad(g, ref, a, b, ratio, tanB, span, pins); else flattenPolygon(g, ref, a, b, tanB, span); }
  return g;
}
