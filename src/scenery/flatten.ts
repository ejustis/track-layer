import { type Vec2, insideRow } from '../core';
import type { BridgeStyle } from '../terrain/fit';
import { HeightGrid, cloneGrid, sample, groundDetail, linePass, DETAIL_RADIUS } from '../terrain/heightgrid';
import { distanceField } from '../terrain/distance';
import { Area, WATER_DROP, corridor, offsetPolyline, polylineLength, projectOnPolyline, polylineProjector, pointAlong, roadLine, areaPath, isRoad, isRiver, isTrail, riverDepth, riverFallMin, riverFallGrade, insetOf, fixedLevel, hardEdge, trailDig, dishShape, bedProfile, trailHalfWidths, trailMaxHalf, TRAIL_MAX_GRADE, TRAIL_BUMPY, scaleFactor, isLandform } from './areas';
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
function layBanks(g: HeightGrid, w: { i0: number; i1: number; j0: number; j1: number }, outA: Float32Array, levelA: Float32Array, bed: Uint8Array, det: Float32Array, tanB: number, fillet: number) {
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
export function plotLevel(ref: HeightGrid, a: Area, caps?: Pins): number {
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

export function roadProfile(g: HeightGrid, a: Area, step: number, pins?: Pins, meets: TrackPins[] = []): { s: number[]; z: number[]; pinned?: boolean[]; notch?: number[] } {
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
  // a hiking path never digs into or builds up the ground by more than its dig depth: up a slope too
  // steep for its grade it climbs with the ground (in steps) rather than cutting the hill away
  let notch: number[] | undefined;
  if (isTrail(a)) {
    const dig = trailDig(a);
    for (let k = 0; k < n; k++) if (!pinned?.[k] && !ramp?.easing[k]) z[k] = Math.max(raw[k] - dig, Math.min(raw[k] + dig, z[k]));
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
      if (pinned?.[k] || ramp?.easing[k]) continue;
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
  }
  if (!trail && !hardEdge(a)) layBanks(g, w, outA, levelA, bed, det, tanB, blend);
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
  extra: { bridge?: RoadBridgeSettings; bridgesOut?: RoadBridge[]; /** lowest a bed may go (the print's minimum floor) */ floor?: number } = {}): HeightGrid {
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
  const profiles = roadProfiles(ref, todo, ratio, g.cell, pins, src);
  if (grades) for (const [id, prof] of profiles) {
    // (a hiking path climbs with the ground where it's steeper than its grade, by design: no warning)
    const a = todo.find((x) => x.id === id); if (!a || fixedLevel(a) !== undefined || isTrail(a)) continue;
    const limit = roadGrade(a), steepest = steepestGrade(prof);
    if (steepest > limit * 1.05 + 0.002) grades.push({ id, name: a.name, steepest, limit });
  }
  // Roads crossing rivers and lakes are carried on bridges: the road isn't laid across the span, the
  // water under it is held below the deck, and the ground under the deck is cut away (below).
  const bs = extra.bridge ?? roadBridgeDefaults(ratio);
  const roadBridges = findRoadBridges(ref, todo, profiles, ratio, g.cell, tanB, b, bs, extra.floor ?? -Infinity);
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
    flattenPolygon(g, a, water.lakes.find((l) => l.id === a.id)?.level ?? plotLevel(ref, a, allCaps), b, tanB, span, bed, det, dish, sink, extra.floor);
  }
  // Hiking paths last: a path drapes over the ground as everything else has shaped it, never more than
  // its dig depth from it. (Laid first, a path held its bed at the old ground while a road's cut bank
  // or a plot's bank, which never cut another bed, carved the ground away round it, leaving the path
  // standing on a wall.) Their profiles are worked out again from the ground as it now is, still
  // meeting the roads they join.
  if (trailIds.length) {
    const now = cloneGrid(g), trailProfiles = roadProfiles(ref, todo, ratio, g.cell, pins, now);
    for (const id of trailIds) layRoad(id, trailProfiles.get(id) ?? profiles.get(id)!);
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

/**
 * Where each road crosses a river or lake: the stretch over the water, plus a run-up at each end long
 * enough for the bank under the deck to reach down to the water, merged across short gaps.
 */
function findRoadBridges(ref: HeightGrid, areas: Area[], profiles: Map<string, { s: number[]; z: number[]; notch?: number[] }>, ratio: number, cell: number, tanB: number, blend: number, bs: RoadBridgeSettings, floor = -Infinity): RoadBridge[] {
  const rivers = areas.filter((a) => isRiver(a) && a.pts.length >= 2).map((a) => ({ line: roadLine(a, ratio), half: corridor(a, ratio).road / 2 }));
  const lakes = areas.filter((a) => a.kind === 'water' && a.shape === 'polygon' && a.pts.length >= 3).map((a) => areaPath(a));
  if (!rivers.length && !lakes.length) return [];
  const wetAt = (x: number, y: number) => lakes.some((pl) => inside(pl, x, y)) || rivers.some((r) => { const pr = projectOnPolyline(r.line, x, y); return pr.beyond <= 0 && Math.abs(pr.lateral) <= r.half; });
  const out: RoadBridge[] = [];
  for (const a of areas) {
    const prof = profiles.get(a.id);
    if (!prof || !isRoad(a)) continue;
    const line = roadLine(a, ratio), c = corridor(a, ratio), sink = insetOf(a, ratio), along = pointAlong(line);
    const half = Math.max(c.left, c.right);
    // a station is over water when any point across the road there is
    const wet = prof.s.map((t) => {
      const [x, y] = along(t), q = along(Math.min(prof.s[prof.s.length - 1], t + 1));
      const dx = q[0] - x, dy = q[1] - y, L = Math.hypot(dx, dy) || 1, nx = -dy / L, ny = dx / L;
      return [-c.right, 0, c.left].some((o) => wetAt(x + nx * o, y + ny * o));
    });
    if (!wet.some(Boolean)) continue;
    const style: BridgeStyle = a.bridgeStyle ?? bs.style ?? 'girder';
    const depth = style === 'girder' ? bs.girderDepth ?? 0 : 0;
    const abut = half * 0.5 + (bs.deck + depth + bs.clearance + sink) / Math.max(tanB, 0.1) + blend / 2 + cell;
    // spans: wet runs grown by the run-up, joined where they come close
    const runs: [number, number][] = [];
    for (let k = 0; k < wet.length; k++) {
      if (!wet[k]) continue;
      let e = k; while (e + 1 < wet.length && wet[e + 1]) e++;
      const s0 = Math.max(0, prof.s[k] - abut), s1 = Math.min(prof.s[prof.s.length - 1], prof.s[e] + abut);
      const last = runs[runs.length - 1];
      if (last && s0 - last[1] < 2 * abut) last[1] = s1; else runs.push([s0, s1]);
      k = e;
    }
    const L = prof.s[prof.s.length - 1];
    for (const [s0, s1] of runs) {
      const a0 = Math.max(0, s0 - bs.bearing), a1 = Math.min(L, s1 + bs.bearing);
      const n = Math.max(2, Math.ceil((a1 - a0) / Math.max(1, cell)) + 1);
      const ss = Array.from({ length: n }, (_, i) => a0 + ((a1 - a0) * i) / (n - 1));
      const top = ss.map((t) => interp(prof, t) - sink);
      const spanPts = ss.filter((t) => t >= s0 && t <= s1).map((t) => along(t));
      // piers: evenly spaced along a span longer than the longest span allowed
      const piers: RoadBridge['piers'] = [];
      const nPiers = Math.ceil((s1 - s0) / Math.max(20, bs.span));
      for (let k = 1; k < nPiers; k++) {
        const t = s0 + ((s1 - s0) * k) / nPiers, [x, y] = along(t), q = along(Math.min(L, t + 1)), p0 = along(Math.max(0, t - 1));
        piers.push({ at: t - a0, x, y, h: (Math.atan2(q[1] - p0[1], q[0] - p0[0]) * 180) / Math.PI, top: interp(prof, t) - sink });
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
export function roadProfiles(ref: HeightGrid, areas: Area[], ratio: number, cell: number, pins?: Pins, trailRef: HeightGrid = ref): Map<string, { s: number[]; z: number[]; notch?: number[] }> {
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
    .map((p) => { const poly = areaPath(p); return { poly, box: bounds(poly), level: plotLevel(ref, p) - Math.min(0, insetOf(p, ratio)) }; });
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
    const prof = roadProfile(isTrail(a) ? trailRef : ref, a, step, [...base, ...extra], plotPins(a));
    busy.delete(id);
    out.set(id, prof);
    return prof;
  };
  for (const a of roads) profileOf(a.id);
  return out;
}
