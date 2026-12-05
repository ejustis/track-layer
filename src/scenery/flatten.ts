import { type Vec2, insideRow } from '../core';
import type { BridgeStyle, BridgeObject } from '../terrain/fit';
import { HeightGrid, cloneGrid, sample, groundDetail, linePass, DETAIL_RADIUS } from '../terrain/heightgrid';
import { distanceField } from '../terrain/distance';
import { Area, WATER_DROP, turnRadius, corridor, offsetPolyline, polylineLength, projectOnPolyline, polylineProjector, pointAlong, roadLine, areaPath, isRoad, isRiver, isTrail, riverDepth, riverFallMin, riverFallGrade, insetOf, fixedLevel, hardEdge, trailDig, dishShape, bedProfile, trailHalfWidths, trailMaxHalf, TRAIL_MAX_GRADE, TRAIL_BUMPY, scaleFactor, isLandform } from './areas';
import { makeNoise2 } from '../terrain/noise';
import { roadJunctions } from './junctions';

/**
 * Where the track is, so roads can meet it at a level crossing: road stations within `halfWidth` of a
 * track centre line are pinned to `level` (the track formation) and the grade leads up to them.
 */
export interface TrackPins {
  points: Vec2[]; halfWidth: number; level: number;
  /** Per-point levels (the track on a grade); `level` where unset. */
  levels?: number[];
}
const pinAt = (c: TrackPins, k: number) => c.levels?.[k] ?? c.level;
/**
 * Tunnel track and the cover its bore needs: each point's level is the height the roof needs over the
 * bore, held across `halfWidth` (the portal wing) and falling away beyond it at `slope` (rise per run,
 * the bank angle), as the fit holds the ground round a tunnel. Scenery stays on or above it.
 */
export interface Roofs extends TrackPins { slope: number }
/** Several groups of pins (track crossings, road junctions), each with its own level. */
export type Pins = TrackPins | TrackPins[];
const pinList = (p?: Pins): TrackPins[] => (!p ? [] : Array.isArray(p) ? p : [p]);

/** A road that had to be steeper than its grade (to meet a road or the track it connects to). */
export interface RoadGrade { id: string; name: string; steepest: number; limit: number }

/**
 * Steepest rise per run along a profile, leaving out stretches that are pinned at both ends (where
 * a road lies over the road it meets, its surface is that road's, whatever its own grade).
 */
export function steepestGrade(prof: { s: number[]; z: number[]; pinned?: boolean[] }): number {
  let m = 0;
  for (let k = 1; k < prof.s.length; k++) {
    if (prof.pinned?.[k] && prof.pinned[k - 1]) continue;
    const ds = prof.s[k] - prof.s[k - 1]; if (ds > 1e-9) m = Math.max(m, Math.abs(prof.z[k] - prof.z[k - 1]) / ds);
  }
  return m;
}

/** Default steepest grade for a road (rise per run); each road can set its own. */
export const ROAD_MAX_GRADE = 0.08;
export const roadGrade = (a: Area) => (a.grade ?? (isTrail(a) ? TRAIL_MAX_GRADE : ROAD_MAX_GRADE * 100)) / 100;
/** How much of the ground's bumps a hiking path keeps (0–1). */
export const trailBumpy = (a: Area) => Math.max(0, Math.min(1, a.bumpy ?? TRAIL_BUMPY));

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
export function bankHeight(ground: number, level: number, out: number, tanB: number, fillet: number, kScale = 1): number {
  if (out <= 0) return level;
  const allowed = bankAllowed(out, tanB, fillet);
  const diff = ground - level, ad = Math.abs(diff);
  if (ad < 1e-9) return ground;
  const k = 0.5 * fillet * tanB * smoothstep(out / fillet) * kScale;
  return level + Math.sign(diff) * smin(ad, allowed, k);
}

/** How far a bank may rise (or fall) `out` mm beyond a levelled edge. */
const bankAllowed = (out: number, tanB: number, fillet: number) => tanB * (out < fillet ? (out * out) / (2 * fillet) : out - fillet / 2);

/**
 * A bank that keeps the ground's fine texture: the bank is laid over the blurred ground and the
 * detail the blur took out is added back, fading in over the first stretch beyond the bed so the bed
 * edge stays clean. `det` is the ground's detail at that cell (see groundDetail).
 */
export function texturedBank(ground: number, det: number, level: number, out: number, tanB: number, fillet: number, kScale = 1): number {
  const plain = bankHeight(ground, level, out, tanB, fillet, kScale);
  const t = smoothstep((out - 1) / Math.max(10, fillet));
  return t <= 0 ? plain : plain + (bankHeight(ground - det, level, out, tanB, fillet, kScale) + det - plain) * t;
}

/**
 * Lay the banks over a window of the grid. `outA` is each cell's distance beyond the levelled edge
 * (NaN where nothing applies) and `levelA` the level it leads back to. The rounding at the top of a
 * bank is scaled by how sharply the bank meets the ground: a smooth minimum dips below both surfaces
 * where they're close, and where the hillside runs nearly parallel to the bank they stay close over a
 * wide band, which showed as a trench along the bank; a hard minimum there leaves no visible crease.
 */
function layBanks(g: HeightGrid, w: { i0: number; i1: number; j0: number; j1: number }, outA: Float32Array, levelA: Float32Array, bed: Uint8Array, det: Float32Array, tanB: number, fillet: number, bounds?: { upper: Float32Array; lower: Float32Array }) {
  const W = w.i1 - w.i0 + 1, H = w.j1 - w.j0 + 1, c = g.cell;
  const snap = new Float32Array(W * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const k = (w.j0 + j) * g.nx + w.i0 + i; snap[j * W + i] = g.h[k] - det[k]; }
  const grad = (f: (n: number) => number, i: number, j: number): [number, number] => {
    const n = j * W + i, v = f(n);
    const d = (a: number, b: number, span: number) => (Number.isFinite(a) && Number.isFinite(b) ? (b - a) / span : NaN);
    let gx = i > 0 && i < W - 1 ? d(f(n - 1), f(n + 1), 2 * c) : NaN;
    if (!Number.isFinite(gx)) gx = i < W - 1 ? d(v, f(n + 1), c) : d(f(n - 1), v, c);
    let gy = j > 0 && j < H - 1 ? d(f(n - W), f(n + W), 2 * c) : NaN;
    if (!Number.isFinite(gy)) gy = j < H - 1 ? d(v, f(n + W), c) : d(f(n - W), v, c);
    return [Number.isFinite(gx) ? gx : 0, Number.isFinite(gy) ? gy : 0];
  };
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const n = j * W + i, out = outA[n];
    if (!(out >= 0)) continue; // NaN: nothing applies (0, exactly on the edge, takes the level)
    const k = (w.j0 + j) * g.nx + w.i0 + i;
    if (bed[k]) continue; // banks never cut another road or plot
    const sgn = Math.sign(snap[n] - levelA[n]) || 1;
    const gs = grad((m) => snap[m], i, j);
    // one-sided slopes of the bank, the side that differs most from the ground (a ridge in the bank,
    // where a central difference reads as flat, mustn't change the rounding on one row of cells)
    const bank = (m: number) => (outA[m] >= 0 ? levelA[m] + sgn * bankAllowed(outA[m], tanB, fillet) : NaN);
    const v0 = bank(n), side = (m: number, sgn2: number) => { const v = bank(m); return Number.isFinite(v) && Number.isFinite(v0) ? (sgn2 * (v - v0)) / c : NaN; };
    const pick = (opts: number[], gv: number) => { let best = 0; for (const o of opts) if (Number.isFinite(o)) best = Math.max(best, Math.abs(gv - o)); return best; };
    const ex = pick([i > 0 ? side(n - 1, -1) : NaN, i < W - 1 ? side(n + 1, 1) : NaN], gs[0]);
    const ey = pick([j > 0 ? side(n - W, -1) : NaN, j < H - 1 ? side(n + W, 1) : NaN], gs[1]);
    const kScale = Math.min(1, Math.hypot(ex, ey) / Math.max(tanB, 0.1));
    const U = bounds?.upper[n];
    if (bounds && U !== undefined && Number.isFinite(U)) {
      // bounded by several stretches' banks (see roadLegs): held between the upper and lower bound,
      // rounded into each over the same band as a single bank's top; two stretches too close for
      // banks (the bounds meet) fix the ground outright
      const L = bounds.lower[n];
      if (U <= L) { g.h[k] = U; continue; }
      const K = 0.5 * fillet * tanB * smoothstep(out / fillet);
      const kOf = (f: (m: number) => number) => {
        const v0 = f(n), side = (m: number, sgn2: number) => { const v = f(m); return Number.isFinite(v) && Number.isFinite(v0) ? (sgn2 * (v - v0)) / c : NaN; };
        const bx = pick([i > 0 ? side(n - 1, -1) : NaN, i < W - 1 ? side(n + 1, 1) : NaN], gs[0]);
        const by = pick([j > 0 ? side(n - W, -1) : NaN, j < H - 1 ? side(n + W, 1) : NaN], gs[1]);
        return K * Math.min(1, Math.hypot(bx, by) / Math.max(tanB, 0.1));
      };
      // (a neighbour without bounds of its own is bounded by its nearest stretch's bank)
      const upper = (m: number) => (Number.isFinite(bounds.upper[m]) ? bounds.upper[m] : outA[m] >= 0 ? levelA[m] + bankAllowed(outA[m], tanB, fillet) : NaN);
      const lower = (m: number) => (Number.isFinite(bounds.upper[m]) ? bounds.lower[m] : outA[m] >= 0 ? levelA[m] - bankAllowed(outA[m], tanB, fillet) : NaN);
      const kU = kOf(upper), kL = kOf(lower);
      const held = (h: number) => -smin(-smin(h, U, kU), -L, kL);
      const plain = held(g.h[k]), t = smoothstep((out - 1) / Math.max(10, fillet));
      g.h[k] = t <= 0 ? plain : plain + (held(g.h[k] - det[k]) + det[k] - plain) * t;
      continue;
    }
    g.h[k] = texturedBank(g.h[k], det[k], levelA[n], out, tanB, fillet, kScale);
  }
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
/** Bounding box [x0, y0, x1, y1] of a polygon, a hair larger, for a quick reject before `inside`. */
function bounds(poly: Vec2[]): [number, number, number, number] {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return [x0 - 1e-6, y0 - 1e-6, x1 + 1e-6, y1 + 1e-6];
}

/** `bed` marks a cell another area has laid: 1 for roads, rivers and water, PLOT_BED for a dry plot (which a hiking path may cross). */
const PLOT_BED = 2;

function window(g: HeightGrid, pts: Vec2[], pad: number) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const i0 = Math.max(0, Math.floor((x0 - pad - g.x0) / g.cell)), i1 = Math.min(g.nx - 1, Math.ceil((x1 + pad - g.x0) / g.cell));
  const j0 = Math.max(0, Math.floor((y0 - pad - g.y0) / g.cell)), j1 = Math.min(g.ny - 1, Math.ceil((y1 + pad - g.y0) / g.cell));
  return { i0, i1, j0, j1 };
}

function distToPoly(poly: Vec2[], p: Vec2): number {
  let d = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
    d = Math.min(d, Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t));
  }
  return d;
}

function median(v: number[]): number {
  if (!v.length) return 0;
  const s = [...v].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Level the ground inside a polygon; outside it, banks at the bank angle lead back to the natural ground. */
/**
 * The level a levelled plot takes: the median of the natural ground inside it (water a little below
 * that), or its own fixed level. Water the track crosses stays below the bridge deck.
 */
export function plotLevel(ref: HeightGrid, a: Area, caps?: Pins, roofs?: Roofs): number {
  const poly = areaPath(a);
  const fixed = fixedLevel(a);
  if (fixed !== undefined) return fixed;
  const w = window(ref, poly, 0), within: number[] = [];
  const row = new Uint8Array(Math.max(0, w.i1 - w.i0 + 1));
  for (let j = w.j0; j <= w.j1; j++) {
    insideRow(poly, ref.y0 + j * ref.cell, row.length, (i) => ref.x0 + (w.i0 + i) * ref.cell, row);
    for (let i = w.i0; i <= w.i1; i++) if (row[i - w.i0]) within.push(ref.h[j * ref.nx + i]);
  }
  // small plots may fall between grid nodes: sample the ground at the corners instead
  if (!within.length) for (const [x, y] of poly) within.push(sample(ref, x, y));
  let level = median(within) - (a.kind === 'water' ? WATER_DROP : 0);
  if (a.kind === 'water') for (const c of pinList(caps)) c.points.forEach((p, k) => { if (inside(poly, p[0], p[1]) || distToPoly(poly, p) < c.halfWidth) level = Math.min(level, pinAt(c, k)); });
  // a plot over a tunnel sits no lower than the tunnel's roof needs (levelled lower, it cut into the
  // roof, and the ground held up over the bore stood as a hump across the plot)
  else if (roofs) {
    const bx = bounds(poly), r = roofs.halfWidth;
    roofs.points.forEach((p, k) => {
      if (p[0] < bx[0] - r || p[0] > bx[2] + r || p[1] < bx[1] - r || p[1] > bx[3] + r) return;
      if (inside(poly, p[0], p[1]) || distToPoly(poly, p) < r) level = Math.max(level, pinAt(roofs, k));
    });
  }
  return level;
}

/** `dish`: how far below `level` the middle of the bed is (0 = a flat bed at the level). */
function flattenPolygon(g: HeightGrid, a: Area, level: number, blend: number, tanB: number, span: number, bed: Uint8Array, det: Float32Array, dish = 0, sink = 0, floor = -Infinity) {
  const poly = areaPath(a);
  if (poly.length < 3) return;
  const pad = bankReach(span, tanB, blend) + g.cell;
  const w = window(g, poly, pad);
  if (w.i0 > w.i1 || w.j0 > w.j1) return;
  const nx = w.i1 - w.i0 + 1, ny = w.j1 - w.j0 + 1;
  const isIn = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) insideRow(poly, g.y0 + (w.j0 + j) * g.cell, nx, (i) => g.x0 + (w.i0 + i) * g.cell, isIn, j * nx);
  // (far enough to reach the middle of the plot too, for a dished bed)
  const reachIn = dish > 0 ? Math.max(pad, (w.i1 - w.i0 + w.j1 - w.j0) * g.cell) : pad;
  const dist = distanceField({ nx, ny, cell: g.cell, x0: g.x0 + w.i0 * g.cell, y0: g.y0 + w.j0 * g.cell }, [[...poly, poly[0]]], [], reachIn);
  // How deep each cell of a dished bed is (0 at the edge, 1 at the deepest point): its distance from
  // the edge, blurred (the plain distance has creases along the plot's middle lines, which would show
  // as a starburst on the bed), rounded off to nothing at the water's edge.
  let depthU: Float32Array | null = null;
  if (dish > 0) {
    let maxIn = 0;
    for (let n = 0; n < isIn.length; n++) if (isIn[n] && Number.isFinite(dist[n])) maxIn = Math.max(maxIn, dist[n]);
    if (maxIn > 0) {
      const a0 = new Float32Array(nx * ny), b0 = new Float32Array(nx * ny);
      for (let n = 0; n < isIn.length; n++) a0[n] = isIn[n] ? (Number.isFinite(dist[n]) ? dist[n] : maxIn) : 0;
      const r = Math.max(1, Math.round((0.35 * maxIn) / g.cell));
      for (let t = 0; t < 2; t++) { linePass(a0, b0, nx, ny, true, r, 'mean'); linePass(b0, a0, nx, ny, false, r, 'mean'); }
      let top = 0;
      for (let n = 0; n < isIn.length; n++) if (isIn[n]) top = Math.max(top, a0[n]);
      // (blurring lifts the edge off zero: taper it back to the water surface at the edge)
      depthU = a0.map((v, n) => (isIn[n] && top > 0 ? Math.min(1, v / top) * Math.min(1, (Number.isFinite(dist[n]) ? dist[n] : maxIn) / (0.15 * maxIn)) : 0));
    }
  }
  const erode = depthU && a.erosion !== false ? bedErosion(a, dish, 'lake') : null;
  // a raised platform (negative sink): its banks lead down from its top; a recess's from its level
  const outA = new Float32Array(nx * ny).fill(NaN), levelA = new Float32Array(nx * ny).fill(level - Math.min(0, sink));
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = (w.j0 + j) * g.nx + w.i0 + i, n = j * nx + i;
    if (isIn[n]) {
      if (!bed[k]) {
        if (depthU) {
          g.h[k] = level - dish * bedProfile(depthU[n], a.bedShape);
          // erosion: ripples and scour, fading out towards the edge, never above the water
          if (erode) g.h[k] = Math.min(level - 0.2, g.h[k] - erode(g.x0 + (w.i0 + i) * g.cell, g.y0 + (w.j0 + j) * g.cell) * dishShape(depthU[n]));
        } else g.h[k] = level - sink;
        // never below the printed floor (unless the level itself is): the dish or inset gives way
        g.h[k] = Math.max(g.h[k], Math.min(level, floor));
        bed[k] = a.kind === 'water' ? 1 : PLOT_BED;
      }
      continue;
    }
    if (dist[n] > pad) continue;
    if (Number.isFinite(dist[n])) outA[n] = dist[n];
  }
  // a hard edge: the bed meets the ground in a sharp step, with no banks
  if (!hardEdge(a)) layBanks(g, w, outA, levelA, bed, det, tanB, blend);
}

/**
 * Height along a road's centre line. The ground is sampled every cell; then the road takes the middle
 * of the two grade-limited envelopes of that ground (the lowest line at the road's grade that stays
 * above it, and the highest that stays below), so rises are cut and dips filled by about the same
 * amount instead of the road lagging behind the ground. A short moving average smooths the result
 * (averaging keeps it within the grade).
 */
/** Steepest a hiking path climbs: steeper ground (a cliff band) is cut into a narrow stepped cleft. */
export const TRAIL_STAIR = 0.8;

export function roadProfile(g: HeightGrid, a: Area, step: number, pins?: Pins, meets: TrackPins[] = [], roofs?: Roofs): { s: number[]; z: number[]; pinned?: boolean[]; notch?: number[] } {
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
    raw.push(fixedLevel(a) ?? sample(g, p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t));
  }
  if (fixedLevel(a) !== undefined) return { s, z: raw };
  const gr = roadGrade(a);
  const up = [...raw], lo = [...raw];
  for (let k = 1; k < n; k++) { const d = gr * (s[k] - s[k - 1]); up[k] = Math.max(up[k], up[k - 1] - d); lo[k] = Math.min(lo[k], lo[k - 1] + d); }
  for (let k = n - 2; k >= 0; k--) { const d = gr * (s[k + 1] - s[k]); up[k] = Math.max(up[k], up[k + 1] - d); lo[k] = Math.min(lo[k], lo[k + 1] + d); }
  const mid = up.map((u, k) => (u + lo[k]) / 2);
  // a light smoothing (about one road width) just takes out grid noise; the grade limit does the rest.
  // A hiking path is smoothed over twice the ground-detail radius: that leaves its broad rises and
  // dips (its steeper grade lets it follow them), and its bumps are added back from the ground's fine
  // texture when it's laid (see flattenRoad), as much as its bumpiness says.
  const smoothOver = isTrail(a) ? 2 * DETAIL_RADIUS : 0.5 * corridor(a).road;
  const r = Math.max(1, Math.round(smoothOver / (L / (n - 1) || 1)));
  const z = mid.map((_, k) => { let sum = 0, c = 0; for (let m = Math.max(0, k - r); m <= Math.min(n - 1, k + r); m++) { sum += mid[m]; c++; } return sum / c; });
  // meeting a building or plot: at its level where it's in it, easing back to its own profile beside it
  const ramp = meets.length ? meetPlots(a, s, z, gr, meets) : undefined;
  let pinned = pins ? pinToTrack(a, s, z, gr, Array.isArray(pins) ? pins : [pins]) : undefined;
  if (ramp) pinned = s.map((_, k) => !!pinned?.[k] || ramp.at[k]);
  // over a tunnel: never below the height its roof needs, rising to it and falling away at the grade
  const lifted = roofs?.points.length ? overTunnels(a, s, z, gr, roofs, pinned) : undefined;
  // a hiking path never digs into or builds up the ground by more than its dig depth: up a slope too
  // steep for its grade it climbs with the ground (in steps) rather than cutting the hill away
  let notch: number[] | undefined;
  if (isTrail(a)) {
    const dig = trailDig(a);
    for (let k = 0; k < n; k++) if (!pinned?.[k] && !ramp?.easing[k] && !lifted?.[k]) z[k] = Math.max(raw[k] - dig, Math.min(raw[k] + dig, z[k]));
    // Up a cliff band, where even steps wouldn't climb within the dig depth, the path cuts a narrow
    // stepped cleft (and builds steps at its foot): its profile is held to the stair grade there, the
    // middle of the two envelopes so cut and fill balance, and `notch` says how much deeper than the dig
    // depth the bed may go at each station. Elsewhere nothing changes.
    const upE = z.slice(), loE = z.slice();
    for (let k = 1; k < n; k++) { const d = TRAIL_STAIR * (s[k] - s[k - 1]); upE[k] = Math.max(upE[k], upE[k - 1] - d); loE[k] = Math.min(loE[k], loE[k - 1] + d); }
    for (let k = n - 2; k >= 0; k--) { const d = TRAIL_STAIR * (s[k + 1] - s[k]); upE[k] = Math.max(upE[k], upE[k + 1] - d); loE[k] = Math.min(loE[k], loE[k + 1] + d); }
    notch = z.map(() => 0);
    let any = false;
    for (let k = 0; k < n; k++) {
      if (pinned?.[k] || ramp?.easing[k] || lifted?.[k]) continue;
      const m = (upE[k] + loE[k]) / 2;
      if (Math.abs(m - z[k]) > 1e-6) { z[k] = m; any = true; }
      notch[k] = Math.max(0, Math.abs(z[k] - raw[k]) - dig);
    }
    if (!any) notch = undefined;
  }
  return { s, z, pinned, notch };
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
 * Where a road or path passes over or beside a tunnel, its profile is held on or above the cover the
 * bore needs (see Roofs: the roof's height over the bore, falling away at the bank angle beside it,
 * measured from the road's edge), and either side it's held within its grade of that (a cone), so it
 * climbs over the tunnel, or runs on a bench in the mountain's flank, at its grade. (The ground round a
 * tunnel is held up to that cover after the fit: a road below it was buried under the flank, or stood
 * between walls where it crossed the bore.) Pinned stations (level crossings, junctions) keep their
 * pins. True at each station that was raised.
 */
function overTunnels(a: Area, s: number[], z: number[], gr: number, roofs: Roofs, pinned?: boolean[]): boolean[] {
  const n = s.length, along = pointAlong(roadLine(a)), c = corridor(a);
  const half = isTrail(a) ? trailMaxHalf(a, 160) : Math.max(c.left, c.right);
  // the cover can only matter where it's above the road: out to where it has fallen below its lowest
  let zLo = Infinity, top = -Infinity;
  for (const v of z) zLo = Math.min(zLo, v);
  roofs.points.forEach((_, m) => { top = Math.max(top, pinAt(roofs, m)); });
  const slope = Math.max(roofs.slope, 0.05);
  const reach = half + roofs.halfWidth + Math.max(0, top - zLo) / slope;
  // the roof points by grid bucket
  const B = Math.max(reach, 4), buckets = new Map<number, number[]>(), key = (bx: number, by: number) => bx * 92821 + by * 68917;
  roofs.points.forEach((p, k) => { const kk = key(Math.floor(p[0] / B), Math.floor(p[1] / B)); let b = buckets.get(kk); if (!b) buckets.set(kk, (b = [])); b.push(k); });
  const need = new Float64Array(n).fill(-Infinity), core = new Float64Array(n).fill(-Infinity);
  let any = false;
  for (let k = 0; k < n; k++) {
    const [x, y] = along(s[k]), bx = Math.floor(x / B), by = Math.floor(y / B);
    for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (const m of buckets.get(key(bx + ox, by + oy)) ?? []) {
      const p = roofs.points[m], d = Math.hypot(p[0] - x, p[1] - y);
      if (d > reach) continue;
      const v = pinAt(roofs, m) - Math.max(0, d - half - roofs.halfWidth) * slope;
      if (v > z[k] && v > need[k]) { need[k] = v; any = true; }
      // (the road itself over the cover band, not just the flank beside it)
      if (d <= half + roofs.halfWidth && v > z[k] && v > core[k]) core[k] = v;
    }
  }
  const lifted = new Array<boolean>(n).fill(false);
  if (!any) return lifted;
  // the cone: at least need[j] - grade × distance, from every station j over a tunnel
  const lb = Float64Array.from(need);
  for (let k = 1; k < n; k++) lb[k] = Math.max(lb[k], lb[k - 1] - gr * (s[k] - s[k - 1]));
  for (let k = n - 2; k >= 0; k--) lb[k] = Math.max(lb[k], lb[k + 1] - gr * (s[k + 1] - s[k]));
  for (let k = 0; k < n; k++) if (!pinned?.[k] && lb[k] > z[k]) { z[k] = lb[k]; lifted[k] = true; }
  // A pinned station (a level crossing, say) near the tunnel can't always be met within the grade as
  // well. Where the road runs over the bore's cover band it ramps from the pin as steeply as it must
  // to reach the roof (and is flagged as steeper than its grade), instead of stepping down to the pin
  // or cutting the roof. Beside the tunnel it keeps its grade from the pin and cuts into the flank
  // (the fit then leaves a steep face up to the cover band, not a wall across the road).
  if (pinned?.some(Boolean)) {
    const over: number[] = [];
    for (let k = 0; k < n; k++) if (core[k] > -Infinity) over.push(k);
    for (let p = 0; p < n; p++) {
      if (!pinned[p]) continue;
      let G = gr;
      for (const j of over) { const d = Math.abs(s[j] - s[p]); if (d > 1e-9) G = Math.max(G, (core[j] - z[p]) / d); }
      for (let k = 0; k < n; k++) {
        if (pinned[k]) continue;
        const d = Math.abs(s[k] - s[p]), c = Math.max(z[p] - G * d, Math.min(z[p] + G * d, z[k]));
        if (c !== z[k]) { z[k] = c; lifted[k] = true; }
      }
    }
  }
  return lifted;
}

/**
 * A road or path meeting a building or other levelled plot: stations in it (or within its half-width of
 * its edge, see roadProfiles) take the plot's level, and either side the road is held within a cone
 * from that level at its grade, as far as the cone takes to reach its own profile, but at most six road
 * widths, so a plot never drags a whole road up or down onto long cuttings and embankments. Where its
 * own profile is still outside the cone that far out, the cone there is steepened just enough to meet
 * it (steeper than the grade, and flagged). A road already within the cone is left as it is. Changes
 * `z`; `at`: stations in a plot, `easing`: those the cone moved.
 */
function meetPlots(a: Area, s: number[], z: number[], gr: number, meets: TrackPins[]): { at: boolean[]; easing: boolean[] } {
  const n = s.length, line = roadLine(a), along = pointAlong(line);
  const lvl: (number | undefined)[] = new Array(n).fill(undefined);
  for (let k = 0; k < n; k++) {
    const [x, y] = along(s[k]);
    for (const m of meets) for (const p of m.points) if ((p[0] - x) ** 2 + (p[1] - y) ** 2 <= m.halfWidth * m.halfWidth) { lvl[k] = m.level; break; }
  }
  const at = lvl.map((v) => v !== undefined), easing = new Array<boolean>(n).fill(false);
  if (!at.some(Boolean)) return { at, easing };
  const maxRamp = 6 * (isTrail(a) ? 2 * trailMaxHalf(a, 160) : corridor(a).road);
  // one side of a run of stations in a plot: from station p at level lv, stepping by dir
  const side = (p: number, lv: number, dir: 1 | -1) => {
    const d = (k: number) => Math.abs(s[k] - s[p]);
    // how steep the cone must be for the road's own profile to be inside it a ramp's length out
    let cap = p + dir;
    while (cap >= 0 && cap < n && !at[cap] && d(cap) < maxRamp) cap += dir;
    const ge = cap >= 0 && cap < n && !at[cap] && d(cap) > 0 ? Math.max(gr, Math.abs(z[cap] - lv) / d(cap)) : gr;
    for (let k = p + dir; k !== cap && k >= 0 && k < n && !at[k]; k += dir) {
      const lo = lv - ge * d(k), hi = lv + ge * d(k), c = Math.min(hi, Math.max(lo, z[k]));
      if (c !== z[k]) { z[k] = c; easing[k] = true; }
    }
  };
  for (let k = 0; k < n; k++) {
    if (!at[k]) continue;
    z[k] = lvl[k]!;
    if (k === 0 || !at[k - 1]) side(k, lvl[k]!, -1);
    if (k === n - 1 || !at[k + 1]) side(k, lvl[k]!, 1);
  }
  return { at, easing };
}

/**
 * Pinned stations (level crossings with the track, junctions with other roads) are held at their
 * pin's level, and the rest of the profile is clamped to within the grade of them (the tightest cone
 * from any pin), so the road ramps to the rails or to the road it meets.
 */
function pinToTrack(a: Area, s: number[], z: number[], gr: number, groups: TrackPins[]): boolean[] {
  const n = s.length, line = roadLine(a);
  const along = pointAlong(line), at = s.map((d) => along(d));
  // each station takes the level of the nearest pin point within that pin's reach
  const lvl: (number | undefined)[] = s.map(() => undefined), best = s.map(() => Infinity);
  for (const g of groups) {
    if (!g.points.length) continue;
    const r2 = g.halfWidth * g.halfWidth;
    at.forEach(([x, y], k) => {
      g.points.forEach((p, m) => { const d2 = (p[0] - x) ** 2 + (p[1] - y) ** 2; if (d2 < r2 && d2 < best[k]) { best[k] = d2; lvl[k] = pinAt(g, m); } });
    });
  }
  const P = lvl.map((v, k) => (v === undefined ? -1 : k)).filter((k) => k >= 0);
  const pinned = lvl.map((v) => v !== undefined);
  if (!P.length) return pinned;
  // Pins are exact. Each stretch is held within the grade of the pins at its two ends (or the one
  // pin before the first / after the last); a stretch whose two pins are too far apart in height for
  // the grade runs straight from one to the other instead (steeper than its grade, but unbroken).
  const cone = (k: number, p: number) => [lvl[p]! - gr * Math.abs(s[k] - s[p]), lvl[p]! + gr * Math.abs(s[k] - s[p])];
  for (let k = 0; k < P[0]; k++) { const [lo, hi] = cone(k, P[0]); z[k] = Math.min(hi, Math.max(lo, z[k])); }
  for (let k = P[P.length - 1] + 1; k < n; k++) { const [lo, hi] = cone(k, P[P.length - 1]); z[k] = Math.min(hi, Math.max(lo, z[k])); }
  for (const p of P) z[p] = lvl[p]!;
  for (let i = 0; i + 1 < P.length; i++) {
    const a = P[i], b = P[i + 1];
    if (b - a < 2) continue;
    const feasible = Math.abs(lvl[b]! - lvl[a]!) <= gr * (s[b] - s[a]) + 1e-9;
    for (let k = a + 1; k < b; k++) {
      if (!feasible) { z[k] = lvl[a]! + ((lvl[b]! - lvl[a]!) * (s[k] - s[a])) / (s[b] - s[a]); continue; }
      const [lo1, hi1] = cone(k, a), [lo2, hi2] = cone(k, b);
      z[k] = Math.min(Math.min(hi1, hi2), Math.max(Math.max(lo1, lo2), z[k]));
    }
  }
  return pinned;
}

/** Lowest a river's water may sit (mm above the board), so its bed never prints paper-thin. */
export const RIVER_MIN_LEVEL = 1.5;

/**
 * Water surface along a river's centre line. Water only runs downhill: the river flows from whichever
 * end has the higher ground, and its surface is the lowest the banks have been so far (less the
 * river's depth), so it carves a gorge through a rise rather than climbing it. Where the track crosses
 * (`caps`), the water is held below the bridge deck, and everything downstream follows. A short moving
 * average takes out grid noise (taking the lower of that and the raw surface keeps it running downhill).
 */
/** A waterfall on a river: where the water drops, from what level to what, and the way it flows there. */
export interface Waterfall { s: number; at: Vec2; heading: number; top: number; bottom: number }

/**
 * The shape of a waterfall, so it reads as rock worn by water rather than a cut: the lip is eroded back
 * into a horseshoe (furthest back in the middle, where most water goes over) with a ragged edge; the
 * face is steep rock (about 77°) rather than a vertical wall, and a tall fall drops in two or three
 * tiers with narrow shelves; below it the water has scoured a plunge pool into the bed.
 * Distances are along the flow from the drawn lip (downstream positive); `u` is −1..1 across the river.
 */
export interface FallShape {
  /** How far the lip is set back upstream at u. */
  back: (u: number) => number;
  /** Horizontal run of the face. */
  run: number;
  /** Share of the drop below the lip after `t` (0..1) of the face's run. */
  face: (t: number) => number;
  /** Plunge pool: extra depth in the bed, and how far it reaches downstream of the face. */
  pool: number; poolLen: number;
  /** Most the lip is set back anywhere (for windows). */
  maxBack: number;
}

export function fallShape(f: Waterfall, half: number, ratio = 160): FallShape {
  const k = 160 / ratio, drop = Math.max(0, f.top - f.bottom);
  const seed = Math.floor(f.s * 7.31 + f.top * 13.7);
  const ph = [0, 1, 2].map((i) => (((seed * (i + 3) * 2654435761) >>> 0) % 6283) / 1000);
  const ragged = (u: number) => 0.5 * Math.sin(5.1 * u + ph[0]) + 0.3 * Math.sin(11.3 * u + ph[1]) + 0.2 * Math.sin(23.7 * u + ph[2]);
  const horse = Math.min(0.45 * half, 0.3 * drop + 1 * k), rag = Math.min(0.18 * half, 1.2 * k);
  const back = (u: number) => { const c = Math.max(-1, Math.min(1, u)); return Math.max(0, horse * (1 - c * c) + rag * (0.5 + 0.5 * ragged(c))); };
  const run = 0.23 * drop + 0.5 * k;
  const tiers = drop > 14 * k ? 3 : drop > 7 * k ? 2 : 1;
  const face = (t: number) => {
    const c = Math.max(0, Math.min(1, t)) * tiers, i = Math.min(tiers - 1, Math.floor(c)), tau = c - i;
    const r = tiers > 1 ? Math.min(1, tau / 0.78) : tau; // each tier: a riser, then a narrow shelf
    return (i + r * r * (3 - 2 * r) * 0.15 + r * 0.85) / tiers;
  };
  return { back, run, face, pool: Math.min(0.3 * drop, 4 * k), poolLen: Math.max(4 * k, 1.6 * half), maxBack: horse + rag };
}

/** A lake or pond a river can run into or out of, with its water level. */
export interface Lake { id: string; poly: Vec2[]; level: number; fixed: boolean }

/** A river's water surface along its centre line (see riverProfile). */
export interface RiverProfile { s: number[]; z: number[]; bank?: number[]; downstream: 1 | -1; falls: Waterfall[]; /** lowest water inside each lake it passes through */ lakeMin: Map<string, number> }

/** A river's grade as it eases down into a lake (kept well below its waterfall grade). */
const lakeEase = (a: Area) => Math.min(0.08, riverFallGrade(a) * 0.5);

/** Another river this one can flow into (already worked out): its centre line, half-width and surface. */
export interface JoinRiver { id: string; line: Vec2[]; half: number; prof: RiverProfile }

/** The level of the water body (lake or river) at a point, or NaN; and which lake, if it's a lake. */
function bodyAt(x: number, y: number, lakes: Lake[], joins: JoinRiver[]): { level: number; lake: number } {
  const li = lakes.findIndex((l) => inside(l.poly, x, y));
  if (li >= 0) return { level: lakes[li].level, lake: li };
  for (const j of joins) {
    const pr = projectOnPolyline(j.line, x, y);
    if (pr.beyond <= 0 && Math.abs(pr.lateral) <= j.half) return { level: interp(j.prof, pr.s), lake: -1 };
  }
  return { level: NaN, lake: -1 };
}

export function riverProfile(g: HeightGrid, a: Area, step: number, caps?: Pins, ratio = 160, lakes: Lake[] = [], joins: JoinRiver[] = []): RiverProfile {
  const pts = roadLine(a, ratio), L = polylineLength(pts);
  const n = Math.max(2, Math.ceil(L / step) + 1);
  const s: number[] = [], ground: number[] = [], at: Vec2[] = [];
  const along = pointAlong(pts);
  for (let k = 0; k < n; k++) { const d = (L * k) / (n - 1); s.push(d); const p = along(d); at.push(p); ground.push(sample(g, p[0], p[1])); }
  const fixedL = fixedLevel(a);
  if (fixedL !== undefined) return { s, z: s.map(() => fixedL), downstream: 1, falls: [], lakeMin: new Map() };
  const depth = riverDepth(a, ratio);
  // Inside a lake, or inside another river it flows into, the river is that water: its level is the
  // lake's, or the other river's surface at that point.
  const body = at.map(([x, y]) => bodyAt(x, y, lakes, joins));
  const wet = (k: number) => Number.isFinite(body[k].level);
  // Flow direction: between two bodies of water, from the higher to the lower; into another river
  // when it ends in one (a tributary); otherwise from the end with the higher ground (averaged over a
  // few stations so one bump doesn't decide it).
  const m = Math.max(1, Math.min(5, Math.floor(n / 4)));
  const avg = (from: number, to: number) => { let t = 0; for (let k = from; k < to; k++) t += ground[k]; return t / (to - from); };
  const inRiver = (k: number) => wet(k) && body[k].lake < 0;
  let dir: 1 | -1 = avg(0, m) >= avg(n - m, n) ? 1 : -1;
  if (wet(0) && wet(n - 1)) dir = body[0].level >= body[n - 1].level ? 1 : -1;
  else if (inRiver(n - 1)) dir = 1;
  else if (inRiver(0)) dir = -1;
  const raw = ground.map((v) => v - depth);
  for (const c of pinList(caps)) {
    if (!c.points.length) continue;
    const half = corridor(a, ratio).road / 2 + c.halfWidth, r2 = half * half;
    at.forEach(([x, y], k) => { c.points.forEach((p, m) => { if ((p[0] - x) ** 2 + (p[1] - y) ** 2 < r2) raw[k] = Math.min(raw[k], pinAt(c, m)); }); });
  }
  body.forEach((b, k) => { if (Number.isFinite(b.level)) raw[k] = b.level; });
  const order = dir === 1 ? [...raw.keys()] : [...raw.keys()].reverse();
  const z = new Array<number>(n);
  let lo = Infinity;
  for (const k of order) { lo = Math.min(lo, raw[k]); z[k] = Math.max(RIVER_MIN_LEVEL, lo); }
  // Upstream of where it flows into another river, the water can't be below that river's surface
  // there (a stream carved deeper than the river it feeds would have to flow uphill into it).
  for (let q = n - 1; q >= 1; q--) {
    if (!inRiver(order[q]) || inRiver(order[q - 1])) continue;
    const zIn = z[order[q]];
    for (let t = q - 1; t >= 0 && !wet(order[t]); t--) z[order[t]] = Math.max(z[order[t]], zIn);
  }
  // Where it runs into a lake or another river (its mouth), the river eases down to that level at a
  // gentle grade instead of dropping in at the shore. A river too high above it to ease down within a
  // short run-in eases only over the run-in, and the rest of the drop becomes a waterfall just above
  // it (when waterfalls are on) rather than the whole river being cut down into a long trench. With
  // its mouth set to a waterfall, the river keeps its level to the shore and falls in there.
  // (Water is only lowered, so it still runs downhill.)
  const zPre = z.slice(); // before easing: what the banks follow
  const ease = lakeEase(a), runIn = Math.max(3 * corridor(a, ratio).road, 60 * (160 / ratio));
  const mouthFalls: Waterfall[] = [];
  for (let q = 1; q < n; q++) {
    if (!wet(order[q]) || wet(order[q - 1])) continue;
    const zIn = z[order[q]], sIn = s[order[q]];
    if (a.mouth === 'falls') {
      // Straight from another lake or river, the stream holds that water's level to the shore, like a
      // mill race, and the whole difference falls in at once (where the ground dips on the way, the
      // channel and its banks are built up a little to carry it).
      for (let t = q - 1; t >= 0; t--) {
        if (!wet(order[t])) continue;
        const zS = z[order[t]];
        if (zS > zIn) for (let u = t + 1; u < q; u++) { z[order[u]] = zS; zPre[order[u]] = zS; }
        break;
      }
      const kp = order[q - 1], drop = z[kp] - zIn;
      if (drop > 0.5) mouthFalls.push({ s: s[kp], at: at[kp], heading: Math.atan2(at[order[q]][1] - at[kp][1], at[order[q]][0] - at[kp][0]), top: z[kp], bottom: zIn });
      continue;
    }
    // Coming straight from another lake or river (a stream between the two), grade evenly from that
    // water's level down to this one's, however steep that is: a gradual stream all the way.
    let src = -1;
    for (let t = q - 1; t >= 0; t--) if (wet(order[t])) { src = t; break; }
    if (src >= 0) {
      const kS = order[src], zS = z[kS], run = Math.abs(s[order[q]] - s[kS]) || 1;
      for (let t = src + 1; t < q; t++) { const k = order[t]; z[k] = zIn + ((zS - zIn) * Math.abs(s[k] - sIn)) / run; }
      continue;
    }
    // how much would be left to drop at the top of the run-in
    let left = 0;
    for (let t = q - 1; t >= 0; t--) { const k = order[t]; if (Math.abs(s[k] - sIn) >= runIn) { left = z[k] - (zIn + ease * Math.abs(s[k] - sIn)); break; } }
    const limit = a.falls !== false && left > riverFallMin(ratio) ? runIn : Infinity;
    for (let t = q - 1; t >= 0; t--) {
      const k = order[t], d = Math.abs(s[k] - sIn), cap = zIn + ease * d;
      if (d > limit || z[k] <= cap) break;
      z[k] = cap;
    }
  }
  const r = Math.max(1, Math.round((0.5 * corridor(a, ratio).road) / (L / (n - 1) || 1)));
  const smoothOf = (v: number[]) => v.map((_, k) => { let sum = 0, c = 0; for (let j = Math.max(0, k - r); j <= Math.min(n - 1, k + r); j++) { sum += v[j]; c++; } return Math.min(v[k], sum / c); });
  // a waterfall mouth keeps its step crisp: no smoothing across the shore
  const smooth = a.mouth === 'falls' ? z.slice() : smoothOf(z);
  // the lake's (or other river's) own stretch stays exactly at its level
  body.forEach((b, k) => { if (Number.isFinite(b.level)) smooth[k] = z[k]; });
  const lakeMin = new Map<string, number>();
  body.forEach((b, k) => { if (b.lake >= 0) lakeMin.set(lakes[b.lake].id, Math.min(lakeMin.get(lakes[b.lake].id) ?? Infinity, smooth[k])); });
  // The banks follow the surface before the easing and before the falls, so only the channel steps
  // or cuts down: below a lip, or along a run-in to a lake or river, the water sits in a gorge whose
  // walls rise from it, and the hillside either side stays unbroken. (Inside a lake or river that
  // water's own level takes over.)
  // (never below the water itself, or the channel's edges would sit under its own surface)
  const bank = smoothOf(zPre).map((v, k) => Math.max(v, smooth[k]));
  const eased = smooth.some((v, k) => v < bank[k] - 1e-6);
  let falls = a.falls === false ? [] : makeFalls(smooth, s, at, order, riverFallGrade(a), riverFallMin(ratio), Math.max(1, Math.round(corridor(a, ratio).road / (L / (n - 1) || 1))));
  if (mouthFalls.length) falls = [...falls.filter((f) => !mouthFalls.some((mf) => Math.abs(mf.s - f.s) < 2 * corridor(a, ratio).road)), ...mouthFalls];
  return { s, z: smooth, bank: falls.length || eased ? bank : undefined, downstream: dir, falls, lakeMin };
}

/**
 * Lake levels and river profiles worked out together. Rivers that flow into other rivers are worked
 * out after them, so a tributary meets the main river's surface where they join. A lake takes its
 * own level unless a river reaches it lower than that (a river carved down through a rise, say):
 * then the lake drops to the river's level, since it can't sit above the water flowing into it, and
 * the rivers are worked out again against the new levels (a few rounds settle it).
 */
export function waterLevels(ref: HeightGrid, areas: Area[], ratio: number, step: number, caps?: Pins): { lakes: Lake[]; rivers: Map<string, RiverProfile> } {
  const lakes: Lake[] = areas.filter((a) => a.kind === 'water' && a.shape === 'polygon' && a.flatten && a.pts.length >= 3)
    .map((a) => ({ id: a.id, poly: areaPath(a), level: plotLevel(ref, a, caps), fixed: fixedLevel(a) !== undefined }));
  const rivers = areas.filter((a) => isRiver(a) && a.pts.length >= 2);
  const geo = new Map(rivers.map((a) => [a.id, { line: roadLine(a, ratio), half: corridor(a, ratio).road / 2 }]));
  // which rivers each river's ends sit in: those are worked out first
  const deps = new Map(rivers.map((a) => {
    const line = geo.get(a.id)!.line, ends = [line[0], line[line.length - 1]];
    return [a.id, rivers.filter((o) => o.id !== a.id && ends.some(([x, y]) => { const gO = geo.get(o.id)!, pr = projectOnPolyline(gO.line, x, y); return pr.beyond <= 0 && Math.abs(pr.lateral) <= gO.half; })).map((o) => o.id)];
  }));
  const ordered: Area[] = [], state = new Map<string, 0 | 1 | 2>();
  const visit = (a: Area) => {
    if (state.get(a.id) === 2) return;
    if (state.get(a.id) === 1) return; // a loop of rivers flowing into each other: cut it here
    state.set(a.id, 1);
    for (const id of deps.get(a.id)!) { const o = rivers.find((r) => r.id === id); if (o) visit(o); }
    state.set(a.id, 2); ordered.push(a);
  };
  rivers.forEach(visit);
  let out = new Map<string, RiverProfile>();
  for (let round = 0; round < 4; round++) {
    out = new Map();
    for (const a of ordered) {
      const joins: JoinRiver[] = deps.get(a.id)!.filter((id) => out.has(id) && !deps.get(id)!.includes(a.id)).map((id) => ({ id, ...geo.get(id)!, prof: out.get(id)! }));
      out.set(a.id, riverProfile(ref, a, step, caps, ratio, lakes, joins));
    }
    let changed = false;
    for (const l of lakes) {
      if (l.fixed) continue;
      for (const [id, prof] of out) {
        const m = prof.lakeMin.get(l.id);
        if (m !== undefined && m < l.level - 1e-6 && rivers.find((r) => r.id === id)?.flatten) { l.level = m; changed = true; }
      }
    }
    if (!changed) break;
  }
  return { lakes, rivers: out };
}

const waterCache = new WeakMap<HeightGrid, { key: string; val: ReturnType<typeof waterLevels> }>();
/** waterLevels for the views, remembered for the same ground and the same water areas. */
export function waterLevelsCached(ref: HeightGrid, areas: Area[], ratio: number, step: number, caps?: Pins): ReturnType<typeof waterLevels> {
  const water = areas.filter((a) => a.kind === 'water' || a.kind === 'river');
  const capKey = pinList(caps).map((c) => `${c.level}:${c.halfWidth}:${c.points.length}:${c.points.reduce((t, p) => t + p[0] * 1.3 + p[1], 0).toFixed(2)}:${(c.levels ?? []).reduce((t, v, k) => t + v * ((k % 7) + 1), 0).toFixed(3)}`).join('|') || '-';
  const key = `${ratio}:${step}:${capKey}:${JSON.stringify(water)}`;
  const hit = waterCache.get(ref);
  if (hit && hit.key === key) return hit.val;
  const val = waterLevels(ref, water, ratio, step, caps);
  waterCache.set(ref, { key, val });
  return val;
}

/**
 * One river's profile as the views show it: worked out with the lakes and rivers it meets, and kept
 * under bridges where `caps` says (see bridgeCaps), like the fit does (cached).
 */
export function riverOf(ref: HeightGrid, areas: Area[], a: Area, ratio: number, caps?: Pins): RiverProfile {
  return waterLevelsCached(ref, areas, ratio, Math.max(2, ref.cell), caps).rivers.get(a.id) ?? riverProfile(ref, a, Math.max(2, ref.cell), caps, ratio);
}

/**
 * Turn steep stretches of a river into waterfalls. Along the flow, wherever the water surface falls
 * faster than `grade` over a river's width (`win` stations), the stretch is merged with its steep
 * neighbours; if it drops at least `minDrop`, the water holds the level at the stretch's foot all
 * the way up to its top, so it falls in one step there (the lip) and carves a gorge below it instead
 * of sliding down a slope. Water is only ever lowered, so the profile still runs downhill and stays
 * under any bridge.
 */
function makeFalls(z: number[], s: number[], at: Vec2[], order: number[], grade: number, minDrop: number, win: number): Waterfall[] {
  const n = order.length, falls: Waterfall[] = [];
  const steep = new Uint8Array(n);
  for (let q = 0; q + 1 < n; q++) {
    const a = order[q], b = order[Math.min(n - 1, q + win)];
    const run = Math.abs(s[b] - s[a]);
    if (run > 1e-9 && (z[a] - z[b]) / run > grade) for (let t = q; t <= Math.min(n - 1, q + win); t++) steep[t] = 1;
  }
  for (let q = 0; q < n; q++) {
    if (!steep[q]) continue;
    let e = q;
    while (e + 1 < n && steep[e + 1]) e++;
    const top = z[order[q]], bottom = z[order[e]];
    if (top - bottom >= minDrop) {
      for (let t = q + 1; t <= e; t++) z[order[t]] = bottom;
      const k = order[q], k2 = order[Math.min(n - 1, q + 1)];
      falls.push({ s: s[k], at: at[k], heading: Math.atan2(at[k2][1] - at[k][1], at[k2][0] - at[k][0]), top, bottom });
    }
    q = e;
  }
  return falls;
}

/** Deepest cut into and highest fill above the natural ground along a road's centre line (mm). */
export function roadEarthworks(g: HeightGrid, a: Area, pins?: Pins): { cut: number; fill: number } {
  if (!isRoad(a) || a.pts.length < 2 || !a.flatten) return { cut: 0, fill: 0 };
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
/**
 * `sink`: a road's inset, the whole corridor dropped this far below its graded level with straight
 * sides (its banks still lead from the graded level). `dish`: a river's bed below its water surface
 * in the middle, rising to the surface at the edges. `skip`: places left to something else (a lake
 * the river runs through lays its own bed there).
 */
function flattenRoad(g: HeightGrid, a: Area, prof: { s: number[]; z: number[]; bank?: number[]; notch?: number[] }, blend: number, ratio: number, tanB: number, span: number, bed: Uint8Array, det: Float32Array, o: { sink?: number; dish?: number; skip?: (x: number, y: number) => boolean; skipS?: (s: number) => boolean; recess?: { from: number; to: number; level: number }[]; falls?: Waterfall[]; down?: 1 | -1; floor?: number } = {}) {
  if (a.pts.length < 2) return;
  const c = corridor(a, ratio), trail = isTrail(a);
  const pad = bankReach(span, tanB, blend) + g.cell;
  const reach = (trail ? trailMaxHalf(a, ratio) : Math.max(c.left, c.right)) + pad;
  // A hiking path keeps some of the ground's bumps (its fine texture and a gentle seeded roughness),
  // and its width wanders along it.
  const bump = trail ? trailBumpy(a) : 0, k160 = scaleFactor(ratio);
  const dig = trail ? trailDig(a, ratio) : 0, trailBank = 3 * dig + 2 * g.cell;
  const rough = trail ? makeNoise2(Array.from(a.id).reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) | 0, 7)) : null;
  const line = roadLine(a, ratio);
  const wide = trail ? trailMaxHalf(a, ratio) : 0;
  const w = window(g, [...offsetPolyline(line, trail ? wide : c.left), ...offsetPolyline(line, -(trail ? wide : c.right))], pad);
  if (w.i0 > w.i1 || w.j0 > w.j1) return;
  const W = w.i1 - w.i0 + 1, H = w.j1 - w.j0 + 1;
  const outA = new Float32Array(W * H).fill(NaN), levelA = new Float32Array(W * H);
  const legs = !trail && isRoad(a) && !hardEdge(a) ? roadLegs(line, prof, Math.max(6, 3 * g.cell)) : null;
  const sA = legs ? new Float32Array(W * H).fill(NaN) : null, dA = legs ? new Float32Array(W * H) : null;
  const erode = o.dish && a.erosion !== false ? bedErosion(a, o.dish, 'river') : null;
  const fallShapes = (o.falls ?? []).map((f) => ({ f, g: fallShape(f, Math.max(c.left, c.right), ratio) }));
  const project = polylineProjector(line, reach);
  for (let j = w.j0; j <= w.j1; j++) for (let i = w.i0; i <= w.i1; i++) {
    const x = g.x0 + i * g.cell, y = g.y0 + j * g.cell;
    const pr = project(x, y);
    if (!pr) continue;
    if (o.skip?.(x, y)) continue;
    if (o.skipS?.(pr.s)) continue;
    const tw = trail ? trailHalfWidths(a, ratio, pr.s) : null;
    const half = tw ? (pr.lateral >= 0 ? tw.left : tw.right) : pr.lateral >= 0 ? c.left : c.right;
    const out = Math.hypot(Math.max(0, Math.abs(pr.lateral) - half), pr.beyond);
    const k = j * g.nx + i, n = (j - w.j0) * W + i - w.i0;
    let level = interp(prof, pr.s);
    // waterfalls: a horseshoe lip, a steep (tiered) rock face and a plunge pool, instead of a straight step
    let pool = 0;
    for (const sh of fallShapes) {
      const xs = (pr.s - sh.f.s) * (o.down ?? 1);
      if (xs < -sh.g.maxBack - g.cell || xs > sh.g.run + sh.g.poolLen) continue;
      const u = pr.lateral / (half || 1), x = xs + sh.g.back(u);
      if (x <= 0) level = Math.max(level, sh.f.top);
      else if (x < sh.g.run) level = sh.f.top - (sh.f.top - sh.f.bottom) * sh.g.face(x / sh.g.run);
      else {
        level = Math.min(level, sh.f.bottom);
        const t = (x - sh.g.run) / sh.g.poolLen;
        // deepest just below the face, shoaling out downstream, deepest in the middle of the river
        if (t < 1) pool = Math.max(pool, sh.g.pool * smoothstep(t / 0.12) * Math.pow(1 - t, 1.5) * dishShape(1 - Math.abs(u)));
      }
    }
    for (const r of o.recess ?? []) if (pr.s >= r.from && pr.s <= r.to) level = Math.min(level, r.level);
    const bankLevel = (prof.bank ? interp({ s: prof.s, z: prof.bank }, pr.s) : level) - Math.min(0, o.sink ?? 0);
    // (a hair of tolerance: points on the centre line can come out 1e-14 mm "beyond" it)
    if (out <= 1e-6) { // the road bed; where roads overlap, the leading road's (laid first) stays
      // (a hiking path, laid last, crosses a field or plot on its surface)
      if (!bed[k] || (trail && bed[k] === PLOT_BED)) {
        const u = 1 - Math.abs(pr.lateral) / (half || 1);
        let h = level - (o.sink ?? 0) - (o.dish ? o.dish * bedProfile(u, a.bedShape) : 0) - pool;
        // erosion: scour streaks along the flow and pits, fading out towards the banks, never above the water
        if (erode) h = Math.min(level - 0.2, h - erode(pr.s, pr.lateral) * dishShape(u));
        // a hiking path: the ground's own bumps and some roughness, easing to none at the edges so it
        // meets its banks cleanly
        // Across a steep slope the path is a narrow bench: never more than its dig depth from the ground.
        // In its cleft up a cliff band (see roadProfile) the bed is just the stepped profile, level
        // across, with none of the cliff's own texture: a clean notch through the rock.
        const inCleft = trail && !!prof.notch && interp({ s: prof.s, z: prof.notch }, pr.s) > 0.05;
        if (rough && !inCleft) h += bump * dishShape(Math.min(1, u * 3)) * (det[k] + 0.3 * k160 * rough(x / (25 * k160), y / (25 * k160)));
        if (trail && !inCleft) h = Math.max(g.h[k] - dig, Math.min(g.h[k] + dig, h));
        // never below the printed floor (unless the level itself is): the dish or inset gives way
        g.h[k] = Math.max(h, Math.min(level, o.floor ?? -Infinity)); bed[k] = 1;
      }
      continue;
    }
    if (trail) {
      // a path's banks: ease the ground towards its level over a short reach, never moving it more than the dig depth
      if (!bed[k] && !hardEdge(a) && out < trailBank) {
        const d = Math.max(-dig, Math.min(dig, bankLevel - g.h[k]));
        // (not below the floor, unless the ground already was)
        g.h[k] = Math.max(g.h[k] + d * (1 - smoothstep(out / trailBank)), Math.min(g.h[k], o.floor ?? -Infinity));
      }
      continue;
    }
    outA[n] = out; levelA[n] = bankLevel;
    if (sA && dA) { sA[n] = pr.s; dA[n] = Math.sqrt(pr.d2); }
  }
  // Beside more than one stretch of the road (between the legs of a switchback, inside a tight bend)
  // every stretch within reach bounds the ground, not just the nearest: it lies between the lowest of
  // their cut banks and the highest of their fills (see roadLegs). The nearest flips from one leg to
  // the other along a line between them, and with the legs at different heights the bank jumped there:
  // a sharp ridge or step fanning out from each hairpin. Only cells round such a flip need the others
  // (found from neighbouring cells whose nearest stretches are far apart along the road), out as far as
  // the level jump there could reach.
  let bounds: { upper: Float32Array; lower: Float32Array } | undefined;
  if (legs && sA && dA) {
    // flips: neighbouring cells whose nearest stretches are far apart along the road, with the level
    // jump there
    const flipDz = new Float32Array(W * H);
    const jump = Math.max(4 * g.cell, legs.piece);
    let any = false;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const n = j * W + i;
      if (!(outA[n] > 0)) continue;
      for (let e = 0; e < 2; e++) {
        const m = e === 0 ? (i + 1 < W ? n + 1 : -1) : (j + 1 < H ? n + W : -1);
        if (m < 0 || !(outA[m] > 0) || Math.abs(sA[n] - sA[m]) <= jump) continue;
        const dz = Math.abs(levelA[n] - levelA[m]);
        if (dz < 0.02) continue; // (legs at the same height: no step to smooth)
        any = true;
        for (const q of [n, m]) flipDz[q] = Math.max(flipDz[q], dz);
      }
    }
    if (any) {
      // spread each flip out as far as its jump could reach (the bank slope makes up the difference)
      const todoDz = new Float32Array(W * H).fill(-1);
      for (let n = 0; n < W * H; n++) {
        if (!(flipDz[n] > 0)) continue;
        // (a bank eases in over the fillet, so it reaches half the fillet further than its slope alone)
        const r = Math.ceil((flipDz[n] / Math.max(tanB, 0.1) + 0.5 * blend) / g.cell) + 2, ci = n % W, cj = (n / W) | 0;
        for (let jj = Math.max(0, cj - r); jj <= Math.min(H - 1, cj + r); jj++) for (let ii = Math.max(0, ci - r); ii <= Math.min(W - 1, ci + r); ii++) {
          const q = jj * W + ii;
          todoDz[q] = Math.max(todoDz[q], flipDz[n]);
        }
      }
      for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
        const n = j * W + i;
        if (todoDz[n] < 0 || !(outA[n] > 0)) continue;
        const b = legs.binding(g.x0 + (w.i0 + i) * g.cell, g.y0 + (w.j0 + j) * g.cell, dA[n], outA[n], levelA[n], c, tanB, blend, o.sink ?? 0);
        if (b) { bounds ??= { upper: new Float32Array(W * H).fill(NaN), lower: new Float32Array(W * H) }; bounds.upper[n] = b.upper; bounds.lower[n] = b.lower; }
      }
    }
  }
  if (!trail && !hardEdge(a)) layBanks(g, w, outA, levelA, bed, det, tanB, blend, bounds);
}

/**
 * A road's centre line in short pieces, for finding every stretch of it a bank cell is beside (see
 * flattenRoad). `binding` returns the bounds every stretch's bank puts on the ground at a cell (the
 * lowest of their cut banks, the highest of their fills), or null when the nearest stretch's own bank
 * binds both ways.
 */
function roadLegs(line: Vec2[], prof: { s: number[]; z: number[] }, piece: number) {
  type Leg = { pts: Vec2[]; s: number[]; box: [number, number, number, number]; zLo: number; zHi: number };
  const legs: Leg[] = [];
  let cur: Leg | null = null, acc = 0;
  for (let i = 0; i < line.length; i++) {
    if (i) acc += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
    if (!cur || acc - cur.s[0] >= piece) {
      if (cur) { cur.pts.push(line[i]); cur.s.push(acc); }
      if (i < line.length - 1) { cur = { pts: [line[i]], s: [acc], box: [0, 0, 0, 0], zLo: 0, zHi: 0 }; legs.push(cur); }
      continue;
    }
    cur.pts.push(line[i]); cur.s.push(acc);
  }
  const total = acc;
  for (const l of legs) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of l.pts) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }
    l.box = [x0, y0, x1, y1];
    const z0 = interp(prof, l.s[0]), z1 = interp(prof, l.s[l.s.length - 1]), zm = interp(prof, (l.s[0] + l.s[l.s.length - 1]) / 2);
    l.zLo = Math.min(z0, z1, zm); l.zHi = Math.max(z0, z1, zm);
  }
  return {
    piece,
    binding(x: number, y: number, dNear: number, outNear: number, levelNear: number, c: { left: number; right: number }, tanB: number, fillet: number, sink: number): { upper: number; lower: number } | null {
      // Every stretch within reach bounds the ground: no higher than its level plus the bank's rise at
      // that distance (U), no lower than its level less it (L). The ground is held between the lowest U
      // and the highest L, both of which change smoothly from cell to cell, and its top is rounded into
      // each (see layBanks). (Taking one stretch's bank instead, the choice went to whichever stretch's
      // rounding dipped deepest, which jumped from cell to cell and left the ground stepped in ridges
      // inside bends.)
      type At = { out: number; level: number };
      let minU = Infinity, maxL = -Infinity, uAt: At | null = null, lAt: At | null = null;
      const own: At = { out: outNear, level: levelNear };
      const consider = (at: At) => {
        const allowed = bankAllowed(at.out, tanB, fillet), u = at.level + allowed, l = at.level - allowed;
        if (u < minU) { minU = u; uAt = at; }
        if (l > maxL) { maxL = l; lAt = at; }
      };
      consider(own);
      const lift = -Math.min(0, sink);
      // how far past each end of the road the cell is (0 if not), measured from its square end
      const past = (a: Vec2, b: Vec2) => {
        const ex = a[0] - b[0], ey = a[1] - b[1], L = Math.hypot(ex, ey) || 1, along = ((x - a[0]) * ex + (y - a[1]) * ey) / L;
        if (along <= 0) return 0;
        const lat = (ex * (y - a[1]) - ey * (x - a[0])) / L;
        return Math.hypot(Math.max(0, Math.abs(lat) - Math.max(c.left, c.right)), along);
      };
      const pastStart = line.length > 1 ? past(line[0], line[1]) : 0, pastEnd = line.length > 1 ? past(line[line.length - 1], line[line.length - 2]) : 0;
      const endReach = 2 * (c.left + c.right);
      for (const l of legs) {
        const dx = Math.max(l.box[0] - x, 0, x - l.box[2]), dy = Math.max(l.box[1] - y, 0, y - l.box[3]);
        const lower = Math.hypot(dx, dy);
        // a stretch further out only binds if its level differs enough to make up the extra distance
        const dz = Math.max(Math.abs(l.zHi + lift - levelNear), Math.abs(l.zLo + lift - levelNear));
        if ((lower - dNear) * tanB > dz + fillet * tanB) continue;
        // nearest point on this piece
        let bd = Infinity, bs = 0, blat = 0;
        for (let m = 1; m < l.pts.length; m++) {
          const ax = l.pts[m - 1][0], ay = l.pts[m - 1][1], ex = l.pts[m][0] - ax, ey = l.pts[m][1] - ay, L2 = ex * ex + ey * ey;
          const t = L2 ? Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / L2)) : 0;
          const px = ax + ex * t - x, py = ay + ey * t - y, d2 = px * px + py * py;
          if (d2 < bd) { bd = d2; bs = l.s[m - 1] + (l.s[m] - l.s[m - 1]) * t; blat = ex * (y - ay) - ey * (x - ax); }
        }
        let out = Math.sqrt(bd) - (blat >= 0 ? c.left : c.right);
        // Past an end of the road the bank is measured from its square end, as the road measures its
        // own: measured round the last few points before the end instead, they came out nearer than
        // the end itself and stood a ridge along the line past it.
        if (pastStart > 0 && bs <= endReach) out = Math.max(out, pastStart);
        if (pastEnd > 0 && bs >= total - endReach) out = Math.max(out, pastEnd);
        consider({ out: Math.max(1e-6, out), level: interp(prof, bs) + lift });
      }
      const u = uAt as At | null, lo = lAt as At | null;
      if (!u || !lo || (u === own && lo === own)) return null;
      if (maxL > minU) {
        // Two stretches too close for their banks (one too high above the other for the distance
        // between them): the ground runs straight from one's edge to the other's, steeper than a
        // bank. Neither the ground nor which pass of the fit this is changes it, so it doesn't step
        // where one bank or the other would have won, nor flip between cut and fill between passes.
        const v = (minU * lo.out + maxL * u.out) / (lo.out + u.out);
        return { upper: v, lower: v };
      }
      return { upper: minU, lower: maxL };
    },
  };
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
/**
 * `detail` is the ground's fine texture (from groundDetail), kept on the banks; by default it's taken
 * from `src`. `caps` (optional) is where the track may bridge water: rivers and lakes within reach of those points
 * keep their water at or below `caps.level`, under the bridge deck.
 */
export function applyAreas(src: HeightGrid, areas: Area[], blend: number, ratio = 160, bankAngle = 40, ref: HeightGrid = src, pins?: TrackPins, grades?: RoadGrade[], caps?: TrackPins, detail?: Float32Array,
  extra: { bridge?: RoadBridgeSettings; bridgesOut?: RoadBridge[]; /** rivers a road's bridge held below their own level */ heldOut?: RiverHeld[]; /** lowest a bed may go (the print's minimum floor) */ floor?: number; /** bridges placed on roads and paths */ placed?: BridgeObject[]; /** tunnel track and the cover its bore needs: scenery stays on or above it */ roofs?: Roofs; /** the track road bridges keep off */ track?: TrackClear; /** road bridges that couldn't */ clashOut?: BridgeClash[] } = {}): HeightGrid {
  const todo = areas.filter((a) => a.flatten && a.pts.length >= (a.shape === 'path' ? 2 : 3));
  if (!todo.length) return src;
  const g = cloneGrid(src);
  const b = Math.max(blend, 2 * g.cell);
  const tanB = Math.tan((Math.min(80, Math.max(10, bankAngle)) * Math.PI) / 180);
  let lo = Infinity, hi = -Infinity;
  for (const v of src.h) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const span = Math.min(hi - lo + 2 * WATER_DROP, 400); // largest height a bank might have to make up
  const bed = new Uint8Array(g.h.length);
  const det = detail && detail.length === g.h.length ? detail : groundDetail(src);
  // roads first, leading roads before the roads that meet them (the first bed laid in a place stays),
  // then rivers, then plots, which never pave over a road; hiking paths last, over the ground as the
  // rest left it (see below)
  const profiles = roadProfiles(ref, todo, ratio, g.cell, pins, src, extra.roofs);
  if (grades) for (const [id, prof] of profiles) {
    // (a hiking path climbs with the ground where it's steeper than its grade, by design: no warning)
    const a = todo.find((x) => x.id === id); if (!a || fixedLevel(a) !== undefined || isTrail(a)) continue;
    const limit = roadGrade(a), steepest = steepestGrade(prof);
    if (steepest > limit * 1.05 + 0.002) grades.push({ id, name: a.name, steepest, limit });
  }
  // Roads crossing rivers and lakes are carried on bridges: the road isn't laid across the span, the
  // water under it is held below the deck, and the ground under the deck is cut away (below).
  const bs = extra.bridge ?? roadBridgeDefaults(ratio);
  const roadBridges = findRoadBridges(ref, todo, profiles, ratio, g.cell, tanB, b, bs, extra.floor ?? -Infinity, extra.placed, extra.track, extra.clashOut);
  extra.bridgesOut?.push(...roadBridges);
  const spansOf = (id: string) => roadBridges.filter((r) => r.road === id);
  const layRoad = (id: string, prof: ReturnType<typeof profiles.get> & {}) => {
    const a = todo.find((x) => x.id === id); if (!a) return;
    const sp = spansOf(id);
    flattenRoad(g, a, prof, b, ratio, tanB, span, bed, det, { floor: extra.floor, sink: insetOf(a, ratio), skipS: sp.length ? (t) => sp.some((r) => t > r.s0 && t < r.s1) : undefined });
  };
  const trailIds = [...profiles.keys()].filter((id) => { const a = todo.find((x) => x.id === id); return !!a && isTrail(a); });
  for (const [id, prof] of profiles) if (!trailIds.includes(id)) layRoad(id, prof);
  // then rivers, then plots
  const allCaps: TrackPins[] = [...pinList(caps), ...roadBridges.map((r) => r.caps)];
  const water = waterLevels(ref, todo, ratio, g.cell, allCaps);
  if (extra.heldOut && roadBridges.length) extra.heldOut.push(...riversHeld(ref, todo, ratio, g.cell, pinList(caps), roadBridges, water.rivers));
  // (main rivers before the streams that flow into them, so where they meet the main river's bed stays)
  // A river's or lake's inset is how deep its bed goes below its banks in the middle; the water
  // surface already sits its depth below them, so the bed is dished that much less below the water.
  const lakeBoxes = water.lakes.map((l) => bounds(l.poly));
  const inLake = (x: number, y: number) => water.lakes.some((l, n) => { const b = lakeBoxes[n]; return x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3] && inside(l.poly, x, y); });
  for (const id of water.rivers.keys()) {
    const a = todo.find((x) => x.id === id);
    if (!a) continue;
    const prof = water.rivers.get(id)!;
    flattenRoad(g, a, prof, b, ratio, tanB, span, bed, det, { floor: extra.floor, dish: Math.max(0, insetOf(a, ratio) - riverDepth(a, ratio)), skip: inLake, recess: fallRecesses(prof, insetOf(a, ratio)), falls: prof.falls, down: prof.downstream });
  }
  for (const a of todo) if (a.shape === 'polygon') {
    const dish = a.kind === 'water' ? Math.max(0, insetOf(a, ratio) - WATER_DROP) : 0;
    // a plot's inset sinks its bed below its level with straight sides (a recess for a building's base, say)
    const sink = a.kind === 'water' ? 0 : insetOf(a, ratio);
    flattenPolygon(g, a, water.lakes.find((l) => l.id === a.id)?.level ?? plotLevel(ref, a, allCaps, extra.roofs), b, tanB, span, bed, det, dish, sink, extra.floor);
  }
  // Hiking paths last: a path drapes over the ground as everything else has shaped it, never more than
  // its dig depth from it. (Laid first, a path held its bed at the old ground while a road's cut bank
  // or a plot's bank, which never cut another bed, carved the ground away round it, leaving the path
  // standing on a wall.) Their profiles are worked out again from the ground as it now is, still
  // meeting the roads they join.
  if (trailIds.length) {
    const now = cloneGrid(g), trailProfiles = roadProfiles(ref, todo, ratio, g.cell, pins, now, extra.roofs);
    for (const id of trailIds) {
      const tp = trailProfiles.get(id) ?? profiles.get(id)!, a = todo.find((x) => x.id === id)!;
      layRoad(id, spansOf(id).length ? meetDecks(tp, spansOf(id), insetOf(a, ratio), roadGrade(a)) : tp);
    }
  }
  for (const rb of roadBridges) cutUnderDeck(g, rb, tanB, extra.floor);
  // Nothing the scenery does takes the ground below the print's floor (unless it already was): beds,
  // insets and the cut under bridges give way above, and this catches the hair the smooth rounding of
  // banks can dip below its target.
  if (extra.floor !== undefined) {
    const fl = extra.floor;
    for (let k = 0; k < g.h.length; k++) if (g.h[k] < fl && g.h[k] < src.h[k]) g.h[k] = Math.min(src.h[k], fl);
  }
  return g;
}

/**
 * Bed texture for natural erosion, as a depth to take off the bed (negative raises it). Rivers get
 * scour streaks stretched along the flow (sampled in distance along / across the river) with smaller
 * pits; lakes get ripples and hollows. About 0.6 mm plus a fifth of the bed's depth, scaled; seeded
 * from the area so it stays put while editing.
 */
function bedErosion(a: Area, dish: number, kind: 'river' | 'lake'): (u: number, v: number) => number {
  let seed = 7;
  for (const ch of a.id) seed = (seed * 31 + ch.charCodeAt(0)) % 100003;
  const n1 = makeNoise2(seed), n2 = makeNoise2(seed + 101), amp = 0.6 + 0.2 * dish;
  return kind === 'river'
    ? (s, lat) => 1.6 * amp * (0.6 * n1(s / 18, lat / 4) + 0.4 * n2(s / 6, lat / 5) + 0.2)
    : (x, y) => amp * (0.5 * n1(x / 22, y / 22) + 0.5 * n2(x / 7, y / 7) + 0.2);
}

/**
 * Where each waterfall's face is set back into the cliff: the pool's level carries on upstream past
 * the lip for `depth` mm (the river's inset), leaving a slot the width of the river behind the line of
 * the falling water, so a printed or resin waterfall of that thickness drops in with its face at the
 * lip. (Also a station past the lip, where the step between stations would otherwise leave a sliver.)
 */
export function fallRecesses(prof: RiverProfile, depth: number): { from: number; to: number; level: number }[] {
  if (depth <= 0 || !prof.falls.length) return [];
  const step = prof.s.length > 1 ? prof.s[1] - prof.s[0] : 1;
  return prof.falls.map((f) => (prof.downstream === 1
    ? { from: f.s - depth, to: f.s + step, level: f.bottom }
    : { from: f.s - step, to: f.s + depth, level: f.bottom }));
}

/** Sizes for road bridge decks (the Fit tab's bridge settings, or N-scale defaults scaled). */
export interface RoadBridgeSettings {
  deck: number; clearance: number; bearing: number; parapet: number; parapetHeight: number; /** longest span without a pier */ span: number; /** pier thickness along the road */ pier: number;
  /** Style for roads that don't set their own (default girder). */
  style?: BridgeStyle;
  /** Depth of the girders under a girder bridge's deck. */
  girderDepth?: number;
}
export function roadBridgeDefaults(ratio = 160): RoadBridgeSettings {
  const k = 160 / ratio;
  return { deck: 3.5 * k, clearance: 3 * k, bearing: 9 * k, parapet: 1.6 * k, parapetHeight: 3 * k, span: 130 * k, pier: 16 * k, style: 'girder', girderDepth: 5 * k };
}

/** A river a road's bridge holds below its own level: the road crosses lower than the water. */
export interface RiverHeld { river: string; riverName: string; road: string; roadName: string; /** most the water is lowered (mm) */ drop: number; /** waterfalls it no longer has */ fallsLost: number }

/**
 * Rivers that run lower than they would without the roads' bridges. Water under a deck is held below
 * it, and a river only runs downhill, so a road crossing below the water cuts the river down from
 * there on: its pools and waterfalls downstream are lost in a trench. Worked out against the water
 * with the track's bridges only. Reported where it costs the river a waterfall or lowers it 15 mm or
 * more (at 1:160; a footbridge low over a river dips it a little by design), against the first bridge
 * the river passes under going downstream.
 */
function riversHeld(ref: HeightGrid, todo: Area[], ratio: number, step: number, trackCaps: TrackPins[], bridges: RoadBridge[], held: Map<string, RiverProfile>): RiverHeld[] {
  const free = waterLevels(ref, todo, ratio, step, trackCaps).rivers, out: RiverHeld[] = [];
  for (const [id, prof] of held) {
    const was = free.get(id), a = todo.find((x) => x.id === id);
    if (!was || !a || was.s.length !== prof.s.length) continue;
    let drop = 0;
    for (let k = 0; k < prof.s.length; k++) drop = Math.max(drop, was.z[k] - prof.z[k]);
    const fallsLost = Math.max(0, was.falls.length - prof.falls.length);
    if (!fallsLost && drop < 15 * (160 / ratio)) continue;
    // the bridge it passes under first going downstream (the one that holds it down from there on)
    const line = roadLine(a, ratio);
    let best: RoadBridge | null = null, bestS = Infinity;
    for (const b of bridges) for (const q of b.caps.points) {
      const pr = projectOnPolyline(line, q[0], q[1]);
      if (Math.sqrt(pr.d2) > b.caps.halfWidth + corridor(a, ratio).road / 2) continue;
      const up = prof.downstream === 1 ? pr.s : polylineLength(line) - pr.s;
      if (up < bestS) { bestS = up; best = b; }
    }
    if (!best) continue;
    const roadA = todo.find((x) => x.id === best!.road);
    out.push({ river: id, riverName: a.name, road: best.road, roadName: roadA?.name ?? best.name, drop, fallsLost });
  }
  return out;
}

/** A road carried over water on a printed deck. */
export interface RoadBridge {
  road: string;
  name: string;
  /** Span along the road (mm along its centre line): the deck rests on the ground beyond these. */
  s0: number; s1: number;
  /** Where the deck line starts along the road (a bearing before s0). */
  start: number;
  /** Deck centre line, the span plus a bearing at each end, with the deck's top height at each point. */
  line: Vec2[]; top: number[];
  /** Deck half-widths either side of the centre line (the road's corridor, sidewalks included). */
  left: number; right: number;
  deck: number; parapet: number; parapetHeight: number; clearance: number;
  /** How it's built, and how deep its structure reaches under the deck (girders). */
  style: BridgeStyle; depth: number;
  /**
   * Piers under a span longer than the longest span: distance along the deck line, where, which way
   * the road runs there, and the deck's top height there. The deck splits over each one.
   */
  piers: { at: number; x: number; y: number; h: number; top: number }[];
  pierThickness: number;
  /** Water under it is held at or below this. */
  caps: TrackPins;
}

/** The open track (and the track's bridges) a road's bridge must keep off, and the height trains need above the formation. */
export interface TrackClear { pins: TrackPins[]; gauge: number }

/** A road's bridge that can't keep off the track: its water runs right by the track bed. */
export interface BridgeClash { road: string; roadName: string; /** where along the road (the middle of the water it crosses) */ s: number; at: Vec2; /** a bridge the user placed */ placed: boolean }

/**
 * Stations (mm along the road, `a0`..`a1` every cell) where a deck `half` wide would sit on the track
 * bed: within the bed's half-width plus the deck's of a track point, with its underside (`under`)
 * lower than the trains need there.
 */
function clashesAlong(along: (t: number) => Vec2, a0: number, a1: number, under: (t: number) => number, half: number, track: TrackClear, cell: number): number[] {
  const out: number[] = [], step = Math.max(0.5, cell);
  const n = Math.max(1, Math.ceil((a1 - a0) / step));
  const pts = Array.from({ length: n + 1 }, (_, i) => a0 + ((a1 - a0) * i) / n);
  const xy = pts.map(along);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of xy) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  for (const P of track.pins) {
    const r = P.halfWidth + half;
    for (let k = 0; k < P.points.length; k++) {
      const [px, py] = P.points[k];
      if (px < x0 - r || px > x1 + r || py < y0 - r || py > y1 + r) continue;
      const need = pinAt(P, k) + track.gauge;
      for (let i = 0; i < pts.length; i++) {
        if (Math.hypot(xy[i][0] - px, xy[i][1] - py) < r && under(pts[i]) < need) out.push(pts[i]);
      }
    }
  }
  return [...new Set(out)].sort((u, v) => u - v);
}

/**
 * Where each road crosses a river or lake: the stretch over the water, plus a run-up at each end long
 * enough for the bank under the deck to reach down to the water, merged across short gaps.
 */
function findRoadBridges(ref: HeightGrid, areas: Area[], profiles: Map<string, { s: number[]; z: number[]; notch?: number[] }>, ratio: number, cell: number, tanB: number, blend: number, bs: RoadBridgeSettings, floor = -Infinity, placed: BridgeObject[] = [], track?: TrackClear, clashes?: BridgeClash[]): RoadBridge[] {
  const wetAt = waterTest(areas, ratio);
  if (!wetAt && !placed.length) return [];
  const out: RoadBridge[] = [];
  for (const a of areas) {
    const prof = profiles.get(a.id);
    if (!prof || !isRoad(a)) continue;
    const line = roadLine(a, ratio), c = corridor(a, ratio), sink = insetOf(a, ratio), along = pointAlong(line);
    const half = Math.max(c.left, c.right);
    const runs = bridgeSpans(a, line, prof.s, wetAt, ratio, bs, tanB, blend, cell, placed);
    if (!runs.length) continue;
    const L = prof.s[prof.s.length - 1];
    for (const run of runs) {
      const { own, w0, w1 } = run;
      let { s0, s1 } = run;
      const style: BridgeStyle = own?.style ?? a.bridgeStyle ?? bs.style ?? 'girder';
      const depth = style === 'girder' ? bs.girderDepth ?? 0 : 0;
      // The deck is a straight ramp between the road's heights at its two ends (bearings included),
      // instead of dipping with the road's profile (a path draped over the ground would sag its deck
      // into the gorge it crosses).
      // (e0..e1: how far the deck line may reach, its bearings shortened to keep it off the track)
      let e0 = -Infinity, e1 = Infinity;
      const deckOf = (u0: number, u1: number) => {
        const a0 = Math.max(0, u0 - bs.bearing, e0), a1 = Math.min(L, u1 + bs.bearing, e1), z0 = interp(prof, a0), z1 = interp(prof, a1);
        return { a0, a1, at: (t: number) => z0 + ((z1 - z0) * (t - a0)) / Math.max(1e-6, a1 - a0) - sink };
      };
      // Keep the deck off the track: where its run-up reaches the track bed (a road coming off the
      // bridge onto a level crossing, say) the run-up is cut short, so the deck rests on the ground
      // before the track instead of its girders sitting in the ballast; its bearing may shorten to half
      // its length. A deck high enough to clear the trains passes over. Where the water itself runs by
      // the track, with no room for that, the bridge is left over the water and reported.
      if (track) {
        const minBearing = bs.bearing / 2;
        for (let pass = 0; pass < 3; pass++) {
          const d = deckOf(s0, s1), hits = clashesAlong(along, d.a0, d.a1, (t) => d.at(t) - bs.deck - depth, half, track, cell);
          if (!hits.length) break;
          const after = hits.filter((t) => t > w1), before = hits.filter((t) => t < w0);
          if (after.length) { e1 = Math.min(e1, Math.min(...after) - cell); s1 = Math.max(w1, Math.min(s1, e1 - bs.bearing)); }
          if (before.length) { e0 = Math.max(e0, Math.max(...before) + cell); s0 = Math.min(w0, Math.max(s0, e0 + bs.bearing)); }
          const stuck = hits.some((t) => t >= w0 && t <= w1) || e1 < w1 + minBearing || e0 > w0 - minBearing;
          if (stuck || pass === 2) {
            e1 = Math.max(e1, w1 + minBearing); e0 = Math.min(e0, w0 - minBearing);
            if (clashes && !clashes.some((c) => c.road === a.id && Math.abs(c.s - (w0 + w1) / 2) < 1)) {
              const mid = (w0 + w1) / 2, t = hits.reduce((m, h) => Math.abs(h - mid) < Math.abs(m - mid) ? h : m);
              clashes.push({ road: a.id, roadName: a.name, s: mid, at: along(t), placed: !!own });
            }
            break;
          }
        }
      }
      const { a0, a1, at: deckAt } = deckOf(s0, s1);
      const n = Math.max(2, Math.ceil((a1 - a0) / Math.max(1, cell)) + 1);
      const ss = Array.from({ length: n }, (_, i) => a0 + ((a1 - a0) * i) / (n - 1));
      const top = ss.map(deckAt);
      const spanPts = ss.filter((t) => t >= s0 && t <= s1).map((t) => along(t));
      // piers: evenly spaced along a span longer than the longest span allowed
      const piers: RoadBridge['piers'] = [];
      const nPiers = Math.ceil((s1 - s0) / Math.max(20, bs.span));
      for (let k = 1; k < nPiers; k++) {
        const t = s0 + ((s1 - s0) * k) / nPiers, [x, y] = along(t), q = along(Math.min(L, t + 1)), p0 = along(Math.max(0, t - 1));
        piers.push({ at: t - a0, x, y, h: (Math.atan2(q[1] - p0[1], q[0] - p0[0]) * 180) / Math.PI, top: deckAt(t) });
      }
      out.push({
        road: a.id, name: a.name, s0, s1, start: a0, line: ss.map((t) => along(t)), top, left: c.left, right: c.right,
        deck: bs.deck, parapet: bs.parapet, parapetHeight: bs.parapetHeight, clearance: bs.clearance, piers, pierThickness: bs.pier, style, depth,
        caps: { points: spanPts, halfWidth: half + 2, level: Math.max(floor, Math.min(...top) - bs.deck - depth - bs.clearance) },
      });
    }
  }
  return out;
}

/**
 * A hiking path's profile meeting its bridges: the path is worked out again from the ground as the
 * rest of the scenery left it (lower beside a river's cut bed, say), while its decks were set from
 * the ground before. Over each deck (bearings included) the path takes the deck's height, and either
 * side it ramps back to its own profile at its grade (`grade`, as a fraction), at least over a bearing's
 * length. Those stations are marked in `notch`, so the path is laid at that height exactly instead of
 * within its dig depth of the ground: a built-up approach onto the bridge, not a step.
 */
function meetDecks(prof: { s: number[]; z: number[]; notch?: number[] }, rbs: RoadBridge[], sink: number, grade: number): { s: number[]; z: number[]; notch?: number[] } {
  const z = prof.z.slice(), notch = prof.notch ? prof.notch.slice() : prof.z.map(() => 0);
  const g = Math.max(0.02, grade);
  for (const rb of rbs) {
    const cum = [0];
    for (let k = 1; k < rb.line.length; k++) cum.push(cum[k - 1] + Math.hypot(rb.line[k][0] - rb.line[k - 1][0], rb.line[k][1] - rb.line[k - 1][1]));
    const a0 = rb.start, a1 = rb.start + cum[cum.length - 1];
    const deck = (t: number) => interp({ s: cum, z: rb.top }, Math.max(0, Math.min(cum[cum.length - 1], t - a0))) + sink;
    const e0 = deck(a0), e1 = deck(a1);
    // how far out each ramp runs: until the path's own profile is within its grade of the deck's end
    const reach = (end: number, zEnd: number, dir: 1 | -1) => {
      let r = 2 * (rb.s0 - rb.start) || 10;
      for (let k = 0; k < prof.s.length; k++) {
        const d = (prof.s[k] - end) * dir;
        if (d > 0 && Math.abs(prof.z[k] - zEnd) > g * d) r = Math.max(r, d + 1);
      }
      return Math.min(r, 400);
    };
    const r0 = reach(a0, e0, -1), r1 = reach(a1, e1, 1);
    prof.s.forEach((t, k) => {
      if (t >= a0 && t <= a1) { z[k] = deck(t); notch[k] = Math.max(notch[k], 1); return; }
      const before = t < a0, d = before ? a0 - t : t - a1, r = before ? r0 : r1, e = before ? e0 : e1;
      if (d >= r) return;
      // held within the grade of the deck's end, easing into the path's own profile
      const lim = g * d, w = smoothstep(d / r);
      z[k] = (1 - w) * (e + Math.max(-lim, Math.min(lim, prof.z[k] - e))) + w * prof.z[k];
      notch[k] = Math.max(notch[k], 1);
    });
  }
  return { s: prof.s, z, notch };
}

/** Whether a point is over a river or lake (null when there's no water at all). */
export function waterTest(areas: Area[], ratio: number): ((x: number, y: number) => boolean) | null {
  const rivers = areas.filter((a) => isRiver(a) && a.pts.length >= 2).map((a) => ({ line: roadLine(a, ratio), half: corridor(a, ratio).road / 2 }));
  const lakes = areas.filter((a) => a.kind === 'water' && a.shape === 'polygon' && a.pts.length >= 3).map((a) => areaPath(a));
  if (!rivers.length && !lakes.length) return null;
  return (x, y) => lakes.some((pl) => inside(pl, x, y)) || rivers.some((r) => { const pr = projectOnPolyline(r.line, x, y); return pr.beyond <= 0 && Math.abs(pr.lateral) <= r.half; });
}

/** <= 1 inside a placed bridge's rectangle (as insideBridge in fit.ts). */
function inPlaced(b: BridgeObject, x: number, y: number): number {
  const c = Math.cos((b.rot * Math.PI) / 180), s = Math.sin((b.rot * Math.PI) / 180), dx = x - b.x, dy = y - b.y;
  return Math.max(Math.abs(dx * c + dy * s) / (b.length / 2), Math.abs(-dx * s + dy * c) / (b.width / 2));
}

/**
 * The spans a road's bridges cover (distance along `line` at the stations `s`): each stretch over
 * water (a station is over water when any point across the road there is), grown by the run-up the
 * bank under the deck needs to reach down to the water, and each stretch of the road inside a bridge
 * placed on it (`placed`, those whose `road` is this one), joined where they come close. `own`: the
 * placed bridge a span includes, if any.
 */
function bridgeSpans(a: Area, line: Vec2[], s: number[], wetAt: ((x: number, y: number) => boolean) | null, ratio: number, bs: RoadBridgeSettings, tanB: number, blend: number, cell: number, placed: BridgeObject[] = []): { s0: number; s1: number; w0: number; w1: number; own?: BridgeObject }[] {
  const mine = placed.filter((b) => b.road === a.id);
  if (!wetAt && !mine.length) return [];
  const c = corridor(a, ratio), along = pointAlong(line), end = s[s.length - 1];
  const wet = wetAt ? s.map((t) => {
    const [x, y] = along(t), q = along(Math.min(end, t + 1));
    const dx = q[0] - x, dy = q[1] - y, L = Math.hypot(dx, dy) || 1, nx = -dy / L, ny = dx / L;
    return [-c.right, 0, c.left].some((o) => wetAt(x + nx * o, y + ny * o));
  }) : s.map(() => false);
  const ownAt = mine.length ? s.map((t) => { const [x, y] = along(t); return mine.find((b) => inPlaced(b, x, y) <= 1); }) : [];
  if (!wet.some(Boolean) && !ownAt.some(Boolean)) return [];
  const style: BridgeStyle = a.bridgeStyle ?? bs.style ?? 'girder';
  const depth = style === 'girder' ? bs.girderDepth ?? 0 : 0;
  const abut = Math.max(c.left, c.right) * 0.5 + (bs.deck + depth + bs.clearance + insetOf(a, ratio)) / Math.max(tanB, 0.1) + blend / 2 + cell;
  const runs: { s0: number; s1: number; w0: number; w1: number; own?: BridgeObject }[] = [];
  // (w0..w1: the stretch the deck must cover, the water or a placed bridge's own span; the run-ups beyond may give way)
  const add = (s0: number, s1: number, w0: number, w1: number, own?: BridgeObject) => {
    // (a placed bridge's own span isn't grown: it's as long as the user made it)
    runs.push({ s0, s1, w0, w1, own });
  };
  for (let k = 0; k < wet.length; k++) {
    if (!wet[k]) continue;
    let e = k; while (e + 1 < wet.length && wet[e + 1]) e++;
    add(Math.max(0, s[k] - abut), Math.min(end, s[e] + abut), s[k], s[e]);
    k = e;
  }
  for (let k = 0; k < ownAt.length; k++) {
    const b = ownAt[k];
    if (!b) continue;
    let e = k; while (e + 1 < ownAt.length && ownAt[e + 1] === b) e++;
    if (e > k) add(s[k], s[e], s[k], s[e], b);
    k = e;
  }
  // joined where they overlap or come close (wet stretches within two run-ups of each other)
  runs.sort((u, v) => u.s0 - v.s0);
  const out: typeof runs = [];
  for (const r of runs) {
    const last = out[out.length - 1];
    if (last && r.s0 - last.s1 < (last.own || r.own ? 0 : 2 * abut)) { last.s1 = Math.max(last.s1, r.s1); last.w0 = Math.min(last.w0, r.w0); last.w1 = Math.max(last.w1, r.w1); last.own = last.own ?? r.own; } else out.push({ ...r });
  }
  return out;
}

/** What the straight stretches over water are worked out from: the bridge sizes, bank angle and blend, and the finest fit cell. */
export interface StraightSettings { bridge: RoadBridgeSettings; bankAngle: number; blend: number; cell: number }

/**
 * Where a road or path must run straight so that its bridges don't curve: each bridge's deck (its
 * span over the water and run-up, plus the bearings) and a turning circle beyond it at each end to
 * ease into the straight. Pairs of points on the road's line as it would otherwise run (see
 * Area.straight). The straight line can meet more water than the curve did, so it's checked on the
 * straightened line and grown until every deck lies on a straight stretch.
 */
export function straightCrossings(a: Area, areas: Area[], ratio: number, o: StraightSettings, placed: BridgeObject[] = []): [Vec2, Vec2][] {
  if (!isRoad(a) || a.pts.length < 2) return [];
  const wetAt = waterTest(areas, ratio);
  placed = placed.filter((b) => b.road === a.id);
  if (!wetAt && !placed.length) return [];
  const base = roadLine({ ...a, straight: undefined }, ratio), Lb = polylineLength(base);
  if (base.length < 3) return []; // already straight
  const tanB = Math.tan((Math.min(80, Math.max(10, o.bankAngle)) * Math.PI) / 180);
  const blend = Math.max(o.blend, 2 * o.cell), bs = o.bridge;
  const stations = (L: number) => { const n = Math.max(2, Math.ceil(L) + 1); return Array.from({ length: n }, (_, i) => (L * i) / (n - 1)); };
  const reach = bs.bearing + 1.5 * turnRadius(a, ratio) + 2 * o.cell;
  // straight stretches, as distances along the base line
  let want: [number, number][] = bridgeSpans(a, base, stations(Lb), wetAt, ratio, bs, tanB, blend, o.cell, placed).map(({ s0, s1 }) => [Math.max(0, s0 - reach), Math.min(Lb, s1 + reach)]);
  if (!want.length) return [];
  const atBase = pointAlong(base);
  const merge = (iv: [number, number][]) => {
    iv.sort((u, v) => u[0] - v[0]);
    const m: [number, number][] = [];
    for (const c of iv) { const last = m[m.length - 1]; if (last && c[0] <= last[1]) last[1] = Math.max(last[1], c[1]); else m.push([c[0], c[1]]); }
    return m;
  };
  const pairsOf = (iv: [number, number][]) => iv.map(([s0, s1]) => [atBase(s0), atBase(s1)] as [Vec2, Vec2]);
  for (let it = 0; it < 6; it++) {
    want = merge(want);
    const pairs = pairsOf(want);
    const line = roadLine({ ...a, straight: pairs }, ratio), L = polylineLength(line), along = pointAlong(line);
    // every deck (span plus bearings) on the straightened line must be straight, with room to spare
    let grown = false;
    for (const { s0, s1 } of bridgeSpans(a, line, stations(L), wetAt, ratio, bs, tanB, blend, o.cell, placed)) {
      const a0 = Math.max(0, s0 - bs.bearing - o.cell), a1 = Math.min(L, s1 + bs.bearing + o.cell);
      const p0 = along(a0), p1 = along(a1), dx = p1[0] - p0[0], dy = p1[1] - p0[1], len = Math.hypot(dx, dy) || 1;
      let off = 0;
      for (let t = a0; t <= a1; t += 1) { const q = along(t); off = Math.max(off, Math.abs(((q[0] - p0[0]) * dy - (q[1] - p0[1]) * dx) / len)); }
      if (off < 0.05) continue;
      // grow the stretch (in the base line's terms) to cover this deck and the easing beyond it
      const e0 = along(Math.max(0, a0 - reach + bs.bearing)), e1 = along(Math.min(L, a1 + reach - bs.bearing));
      const b0 = projectOnPolyline(base, e0[0], e0[1]).s, b1 = projectOnPolyline(base, e1[0], e1[1]).s;
      want.push([Math.max(0, Math.min(b0, b1) - 2), Math.min(Lb, Math.max(b0, b1) + 2)]);
      grown = true;
    }
    if (!grown) return pairs;
  }
  return pairsOf(merge(want));
}

const straightKeys = new Map<string, string>();

/**
 * Work out the straight stretches over water of every road and path (Area.straight) whose line,
 * water or bridge settings changed, and clear them where a road no longer crosses water. Changes the
 * areas in place (run after the switchback routes, which they straighten); true if any changed.
 */
export function updateStraights(areas: Area[], ratio: number, o: StraightSettings, placed: BridgeObject[] = []): boolean {
  let changed = false;
  const water = JSON.stringify(areas.filter((a) => isRiver(a) || (a.kind === 'water' && a.shape === 'polygon')).map((a) => [a.pts, a.handles ?? null, !!a.curve, a.width]));
  for (const a of areas) {
    if (!isRoad(a)) continue;
    const key = JSON.stringify([a.kind, a.pts, a.handles ?? null, !!a.curve, a.switchbacks ? a.route ?? null : null, a.width, a.lanes, a.sidewalks, a.sidewalkWidth, a.bridgeStyle, a.inset, a.flattenMode, ratio, o, water, placed.filter((b) => b.road === a.id)]);
    if (straightKeys.get(a.id) === key) continue;
    straightKeys.set(a.id, key);
    const next = straightCrossings(a, areas, ratio, o, placed);
    const val = next.length ? next : undefined;
    if (JSON.stringify(val ?? null) !== JSON.stringify(a.straight ?? null)) { a.straight = val; changed = true; }
  }
  return changed;
}

/**
 * Under a road bridge's span the ground (and any bank) stays the clearance below the deck across the
 * road's width, rising beyond it at the bank angle; at the ends of the span it steps up to the road
 * (the abutments, where the deck rests on its bearings).
 */
function cutUnderDeck(g: HeightGrid, rb: RoadBridge, tanB: number, floor = -Infinity) {
  const half = Math.max(rb.left, rb.right) + 1;
  const reach = half + 200;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of rb.line) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const i0 = Math.max(0, Math.floor((x0 - reach - g.x0) / g.cell)), i1 = Math.min(g.nx - 1, Math.ceil((x1 + reach - g.x0) / g.cell));
  const j0 = Math.max(0, Math.floor((y0 - reach - g.y0) / g.cell)), j1 = Math.min(g.ny - 1, Math.ceil((y1 + reach - g.y0) / g.cell));
  // positions along the deck line (which starts a bearing before the span, at road position `start`)
  const cum = [0];
  for (let k = 1; k < rb.line.length; k++) cum.push(cum[k - 1] + Math.hypot(rb.line[k][0] - rb.line[k - 1][0], rb.line[k][1] - rb.line[k - 1][1]));
  const spanFrom = rb.s0 - rb.start, spanTo = rb.s1 - rb.start;
  // (never below the printed floor: with too little room under the deck the clearance gives way)
  const under = (t: number) => Math.max(floor, interp({ s: cum, z: rb.top }, t) - rb.deck - (rb.depth ?? 0) - rb.clearance);
  const project = polylineProjector(rb.line);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const x = g.x0 + i * g.cell, y = g.y0 + j * g.cell;
    const pr = project(x, y) ?? projectOnPolyline(rb.line, x, y);
    if (pr.beyond > 0 || pr.s < spanFrom || pr.s > spanTo) continue;
    const cap = under(pr.s) + Math.max(0, Math.abs(pr.lateral) - half) * tanB;
    const k = j * g.nx + i;
    if (g.h[k] > cap) g.h[k] = cap;
  }
}

/**
 * Every road's height profile, with roads meeting at junctions made to match. At a junction one road
 * leads: the one that carries on through a T, or the one drawn first where roads cross or join. The
 * leading road keeps its own profile; the other takes its heights from the leading road's surface
 * wherever the two overlap (the leading road's level at the nearest point of its centre line), so the
 * two surfaces meet exactly and drawing a road never reshapes the ones it meets. Roads are worked out
 * leaders first; if two roads lead each other (a loop of T-junctions) the loop is cut.
 */
export function roadProfiles(ref: HeightGrid, areas: Area[], ratio: number, cell: number, pins?: Pins, trailRef: HeightGrid = ref, roofs?: Roofs): Map<string, { s: number[]; z: number[]; notch?: number[] }> {
  const step = Math.max(1, cell);
  const roads = areas.filter((a) => isRoad(a) && a.pts.length >= 2);
  const base = pins ? (Array.isArray(pins) ? pins : [pins]) : [];
  const js = roadJunctions(roads.filter((a) => a.flatten), ratio);
  const byId = new Map(roads.map((a) => [a.id, a]));
  const order = new Map(roads.map((a, i) => [a.id, i]));
  // who each road follows, and where
  const follows = new Map<string, { lead: string; at: Vec2; radius: number }[]>();
  for (const j of js) {
    if (!j.roads.every((id) => byId.has(id))) continue;
    const lead = j.kind === 'tee' && j.main ? j.main : [...j.roads].sort((x, y) => order.get(x)! - order.get(y)!)[0];
    for (const id of j.roads) if (id !== lead) follows.set(id, [...(follows.get(id) ?? []), { lead, at: j.at, radius: j.radius }]);
  }
  // Buildings and other levelled plots lead the roads and paths that meet them: every station of a road
  // inside a plot, or within its half-width of the plot's edge, is pinned to the level the plot
  // presents (its top, for a raised platform), and the road ramps to it within its grade. A road that
  // can't make it within its grade is flagged like one meeting the track.
  const plots = areas.filter((p) => p.shape === 'polygon' && p.flatten && p.kind !== 'water' && !isLandform(p) && p.pts.length >= 3)
    .map((p) => { const poly = areaPath(p); return { poly, box: bounds(poly), level: plotLevel(ref, p, undefined, roofs) - Math.min(0, insetOf(p, ratio)) }; });
  const plotPins = (a: Area): TrackPins[] => {
    if (!plots.length) return [];
    const line = roadLine(a, ratio), c = corridor(a, ratio), half = isTrail(a) ? trailMaxHalf(a, ratio) : Math.max(c.left, c.right);
    const L = polylineLength(line), along = pointAlong(line), pinsOut: TrackPins[] = [];
    for (const pl of plots) {
      const pts: Vec2[] = [];
      for (let d = 0; d <= L + 1e-9; d += step) {
        const q = along(Math.min(d, L));
        if (q[0] < pl.box[0] - half || q[0] > pl.box[2] + half || q[1] < pl.box[1] - half || q[1] > pl.box[3] + half) continue;
        if (inside(pl.poly, q[0], q[1]) || distToPoly(pl.poly, q) <= half) pts.push(q);
      }
      if (pts.length) pinsOut.push({ points: pts, halfWidth: step, level: pl.level });
    }
    return pinsOut;
  };
  const out = new Map<string, { s: number[]; z: number[]; notch?: number[] }>();
  const busy = new Set<string>();
  const profileOf = (id: string): { s: number[]; z: number[] } => {
    const done = out.get(id); if (done) return done;
    const a = byId.get(id)!;
    busy.add(id);
    const extra: TrackPins[] = [];
    for (const f of follows.get(id) ?? []) {
      if (busy.has(f.lead)) continue; // a loop: leave this junction to the other road
      const lead = byId.get(f.lead)!, lp = profileOf(f.lead), line = roadLine(lead, ratio), c = corridor(lead, ratio);
      const half = Math.max(c.left, c.right);
      // the leading road's surface round the junction, as pins every couple of millimetres
      const at = projectOnPolyline(line, f.at[0], f.at[1]).s, reach = f.radius + half;
      for (let d = Math.max(0, at - reach); d <= Math.min(lp.s[lp.s.length - 1], at + reach); d += Math.max(1, step)) {
        extra.push({ points: [stationPoint(line, d)], halfWidth: half, level: interp(lp, d) });
      }
    }
    // (hiking paths follow the ground as it is now, mountains raised over tunnels included)
    const prof = roadProfile(isTrail(a) ? trailRef : ref, a, step, [...base, ...extra], plotPins(a), roofs);
    busy.delete(id);
    out.set(id, prof);
    return prof;
  };
  for (const a of roads) profileOf(a.id);
  return out;
}
