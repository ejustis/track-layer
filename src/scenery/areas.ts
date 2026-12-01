import type { Vec2 } from '../core';
import { Handle, bezierPath, resample, radius3, limitCurvature } from './curves';

/** Scenery area kinds that can be marked out on the map. */import type { BridgeStyle } from '../terrain/fit';

export type AreaKind = 'building' | 'road' | 'river' | 'foliage' | 'water' | 'field' | 'other';
export type Sidewalks = 'none' | 'left' | 'right' | 'both';

/**
 * A planned area of the map. Polygons cover a region (a building plot, a wood, a pond); paths are
 * roads following a centre line. All lengths in mm on the board, x east and y north.
 */
export interface Area {
  id: string;
  name: string;
  kind: AreaKind;
  shape: 'polygon' | 'path';
  /** Control points (corners, or points the curve passes through). */
  pts: Vec2[];
  /** Draw a smooth Bézier curve through the points instead of straight lines. */
  curve?: boolean;
  /** Bézier handles per point when curved (null or missing = automatic, smooth). */
  handles?: Handle[];
  /** Roads: number of lanes, which sets the default carriageway width. */
  lanes?: 1 | 2;
  /** Paths: carriageway width (sidewalks not included). */
  width?: number;
  /** Roads: sidewalks beside the carriageway, left/right relative to the direction the road was drawn. */
  sidewalks?: Sidewalks;
  sidewalkWidth?: number;
  /** Roads: steepest grade in percent (default 8). */
  grade?: number;
  /** Roads: how a bridge over water is built (unset: the Fit tab's default bridge style). */
  bridgeStyle?: BridgeStyle;
  /** Rivers: how far the water surface sits below the banks (mm; default RIVER_DROP scaled). */
  depth?: number;
  /** Rivers: turn steep stretches into waterfalls (default on). */
  falls?: boolean;
  /** Rivers: a stretch steeper than this (percent) becomes a waterfall (default 25). */
  fallGrade?: number;
  /** Rivers: how it meets the lake or river it flows into: easing down to its level (default), or a waterfall at the shore. */
  mouth?: 'ease' | 'falls';
  /** Level the terrain under the area so models sit flat (roads follow a smoothed grade). */
  flatten: boolean;
  /** Fixed height for the flattened ground (mm above the board); undefined = automatic. Roads, rivers
   *  and lakes use `inset` instead (older projects may still have a level on them). */
  level?: number;
  /**
   * Roads, rivers and lakes: how far the feature is sunk into the ground (mm), so a printed road
   * plate, resin water or models can go in. A road's whole surface drops this far, with straight
   * sides. A river's or lake's bed is dished, deepest (this far below its banks) in the middle and
   * rising to the water's edge; the water surface stays where it was, as the line to pour resin to.
   */
  inset?: number;
  /** Rivers and lakes: the bed's shape across: a shallow shelf by the banks with a drop-off into the deep middle (default), or an even bowl. */
  bedShape?: 'shelf' | 'bowl';
  /** Rivers and lakes: texture the bed like natural erosion (scour streaks along a river's flow, ripples on a lake bed); on unless false. */
  erosion?: boolean;
  notes?: string;
}

export interface KindInfo {
  label: string;
  shape: 'polygon' | 'path';
  flatten: boolean;
  /** New areas of this kind are smooth curves (roads, water, woods) rather than straight-sided. */
  curve: boolean;
  /** CSS token and fallback colour used in both views. */
  token: string;
  color: string;
}

export const AREA_KINDS: Record<AreaKind, KindInfo> = {
  building: { label: 'Building', shape: 'polygon', flatten: true, curve: false, token: '--area-building', color: '#b5654a' },
  road: { label: 'Road', shape: 'path', flatten: true, curve: true, token: '--area-road', color: '#5b5f66' },
  river: { label: 'River', shape: 'path', flatten: true, curve: true, token: '--area-water', color: '#3b7fc4' },
  foliage: { label: 'Foliage', shape: 'polygon', flatten: false, curve: true, token: '--area-foliage', color: '#3f8a3a' },
  water: { label: 'Water', shape: 'polygon', flatten: true, curve: true, token: '--area-water', color: '#3b7fc4' },
  field: { label: 'Field', shape: 'polygon', flatten: false, curve: false, token: '--area-field', color: '#c9a640' },
  other: { label: 'Other', shape: 'polygon', flatten: false, curve: false, token: '--area-other', color: '#8a6fb3' },
};

/** N-scale road sizes (shoulders included); other scales are scaled by 160 / ratio. */
export const ROAD_LANE_WIDTH_N: Record<1 | 2, number> = { 1: 25, 2: 45 };
export const SIDEWALK_WIDTH_N = 10;
/** Water surfaces sit this far below the surrounding ground by default. */
export const WATER_DROP = 2;
/** N-scale river width and how far its water sits below the banks (other scales are scaled). */
export const RIVER_WIDTH_N = 30;
export const RIVER_DROP_N = 3;

export const scaleFactor = (ratio: number) => 160 / ratio;
export const laneWidth = (lanes: 1 | 2, ratio: number) => Math.round(ROAD_LANE_WIDTH_N[lanes] * scaleFactor(ratio));
export const sidewalkDefault = (ratio: number) => Math.round(SIDEWALK_WIDTH_N * scaleFactor(ratio));
export const riverWidthDefault = (ratio: number) => Math.round(RIVER_WIDTH_N * scaleFactor(ratio));
export const riverDepth = (a: Area, ratio = 160) => a.depth ?? Math.round(RIVER_DROP_N * scaleFactor(ratio) * 10) / 10;
/** N-scale smallest drop shown as a waterfall (other scales are scaled); smaller ones stay rapids. */
export const RIVER_FALL_MIN_N = 4;
export const riverFallMin = (ratio = 160) => Math.round(RIVER_FALL_MIN_N * scaleFactor(ratio) * 10) / 10;
export const riverFallGrade = (a: Area) => (a.fallGrade ?? 25) / 100;

/** Kinds that are sunk into the ground by an inset (rather than set to a level). */
export const hasInset = (a: Area) => a.kind === 'road' || a.kind === 'river' || a.kind === 'water';
/** Water is inset by default this share of its width (a 34 mm river: 12 mm), up to WATER_INSET_MAX_N (scaled). */
export const WATER_INSET_SHARE = 0.35;
export const WATER_INSET_MAX_N = 20;

/** Width of a water feature: a river's, or twice the largest circle that fits in a lake (its narrow width). */
export function waterWidth(a: Area, ratio = 160): number {
  if (a.shape === 'path') return corridor(a, ratio).road;
  const poly = areaPath(a);
  if (poly.length < 3) return 0;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of poly) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const n = 40;
  let best = 0;
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
    const x = x0 + ((x1 - x0) * i) / n, y = y0 + ((y1 - y0) * j) / n;
    let inside = false, d = Infinity;
    for (let p = 0, q = poly.length - 1; p < poly.length; q = p++) {
      const a0 = poly[p], b0 = poly[q];
      if ((a0[1] > y) !== (b0[1] > y) && x < ((b0[0] - a0[0]) * (y - a0[1])) / (b0[1] - a0[1]) + a0[0]) inside = !inside;
      const dx = b0[0] - a0[0], dy = b0[1] - a0[1], L2 = dx * dx + dy * dy;
      const t = L2 ? Math.max(0, Math.min(1, ((x - a0[0]) * dx + (y - a0[1]) * dy) / L2)) : 0;
      d = Math.min(d, Math.hypot(x - a0[0] - dx * t, y - a0[1] - dy * t));
    }
    if (inside) best = Math.max(best, d);
  }
  return 2 * best;
}

/** The inset a feature gets when none is set: water by its width, roads none. */
export function defaultInset(a: Area, ratio = 160): number {
  if (a.kind !== 'river' && a.kind !== 'water') return 0;
  return Math.round(Math.min(WATER_INSET_MAX_N * scaleFactor(ratio), WATER_INSET_SHARE * waterWidth(a, ratio)) * 10) / 10;
}
export const insetOf = (a: Area, ratio = 160) => (hasInset(a) ? Math.max(0, a.inset ?? defaultInset(a, ratio)) : 0);
/**
 * Shape of a dished bed across its width: 0 at the water's edge, 1 at the deepest point, for `u`
 * from 0 (at the edge) to 1 (in the middle). A rounded bottom (1 − (1 − u)²), not a V.
 */
export const dishShape = (u: number) => { const c = u <= 0 ? 0 : u >= 1 ? 1 : u; return c * (2 - c); };

/** Shelf by the banks: this share of the way in from the edge, this share of the full depth. */
export const BED_SHELF_WIDTH = 0.4, BED_SHELF_DEPTH = 0.22;
/**
 * Depth of a water feature's bed across it (0 at the edge, 1 at the deepest), for `u` from 0 at the
 * edge to 1 in the middle. 'shelf': a shallow margin that slopes gently out from the bank, then a
 * drop-off (steepest at its top) into a rounded deep channel, as real rivers and ponds have. 'bowl':
 * one even rounded bowl.
 */
export function bedProfile(u: number, shape: 'shelf' | 'bowl' = 'shelf'): number {
  if (shape === 'bowl') return dishShape(u);
  const shelf = BED_SHELF_DEPTH * dishShape(u / BED_SHELF_WIDTH);
  return shelf + (1 - BED_SHELF_DEPTH) * dishShape((u - BED_SHELF_WIDTH) / (1 - BED_SHELF_WIDTH));
}

/** A road (a path area that's a road, not a river). */
export const isRoad = (a: Area) => a.shape === 'path' && a.kind !== 'river';
/** A river (a path area of water). */
export const isRiver = (a: Area) => a.shape === 'path' && a.kind === 'river';
/** Any water: a river, or a lake / pond outline. */
export const isWater = (a: Area) => a.kind === 'water' || a.kind === 'river';

/** Carriageway width of a path area. */
export function roadWidth(a: Area, ratio = 160): number {
  return a.width ?? (a.kind === 'river' ? riverWidthDefault(ratio) : laneWidth(a.lanes ?? 2, ratio));
}

/** Corridor half-widths either side of a road's centre line (left = to the left of the drawing direction). */
export function corridor(a: Area, ratio = 160): { left: number; right: number; road: number; sidewalk: number } {
  const road = roadWidth(a, ratio), sw = a.kind !== 'river' && a.sidewalks && a.sidewalks !== 'none' ? (a.sidewalkWidth ?? sidewalkDefault(ratio)) : 0;
  const s = a.sidewalks ?? 'none';
  return { road, sidewalk: sw, left: road / 2 + (s === 'left' || s === 'both' ? sw : 0), right: road / 2 + (s === 'right' || s === 'both' ? sw : 0) };
}

/**
 * Polyline offset by `d` to the left (negative = right). The direction at each point is taken over a
 * stretch of |d| / 2 either side of it, not from its two neighbouring segments, so a bend sharper
 * than the offset (or a near-cusp in a curve) can't throw a spike out; a bend whose inner edge would
 * run backwards holds that edge still instead of folding it over itself.
 */
export function offsetPolyline(pts: Vec2[], d: number): Vec2[] {
  const n = pts.length;
  if (n < 2) return pts.map((p) => [p[0], p[1]] as Vec2);
  const cum = [0];
  for (let i = 1; i < n; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = cum[n - 1];
  /** Point at arc length s (clamped to the ends). */
  const at = (s: number): Vec2 => {
    if (s <= 0) return pts[0];
    if (s >= total) return pts[n - 1];
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
    const t = (s - cum[lo]) / (cum[hi] - cum[lo] || 1);
    return [pts[lo][0] + (pts[hi][0] - pts[lo][0]) * t, pts[lo][1] + (pts[hi][1] - pts[lo][1]) * t];
  };
  const w = Math.max(Math.abs(d) / 2, 1e-3);
  const out = pts.map((p, i) => {
    let a = at(cum[i] - w), b = at(cum[i] + w);
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-9) { a = pts[Math.max(0, i - 1)]; b = pts[Math.min(n - 1, i + 1)]; }
    const tx = b[0] - a[0], ty = b[1] - a[1], L = Math.hypot(tx, ty) || 1;
    return [p[0] - (ty / L) * d, p[1] + (tx / L) * d] as Vec2;
  });
  // where a bend is too tight for the offset, the edge would run backwards: hold it still instead
  for (let i = 1; i < n; i++) {
    const tx = pts[i][0] - pts[i - 1][0], ty = pts[i][1] - pts[i - 1][1];
    if ((out[i][0] - out[i - 1][0]) * tx + (out[i][1] - out[i - 1][1]) * ty < 0) out[i] = [out[i - 1][0], out[i - 1][1]];
  }
  return out;
}

/**
 * A polyline with each corner replaced by a circular arc of radius `radius` (smaller where the
 * neighbouring segments are too short to fit it: the arc may use up to half of each). Arcs are
 * sampled every `maxStep` degrees.
 */
export function roundCorners(pts: Vec2[], radius: number, maxStep = 6): Vec2[] {
  const n = pts.length;
  if (n < 3 || radius <= 0) return pts.map((p) => [p[0], p[1]] as Vec2);
  const len = pts.slice(1).map((q, i) => Math.hypot(q[0] - pts[i][0], q[1] - pts[i][1]));
  const dir = pts.slice(1).map((q, i) => [(q[0] - pts[i][0]) / (len[i] || 1), (q[1] - pts[i][1]) / (len[i] || 1)] as Vec2);
  // signed turn at each interior corner, and the tangent length its radius wants
  const turn = pts.map((_, i) => (i === 0 || i === n - 1 ? 0 : Math.atan2(dir[i - 1][0] * dir[i][1] - dir[i - 1][1] * dir[i][0], dir[i - 1][0] * dir[i][0] + dir[i - 1][1] * dir[i][1])));
  const want = turn.map((t) => (Math.abs(t) < 1e-3 ? 0 : radius * Math.tan(Math.abs(t) / 2)));
  // corners sharing a segment split it in proportion to what they want; end segments go to one corner
  const fit = len.map((L, j) => { const need = want[j] + want[j + 1]; return need > L ? L / need : 1; });
  const t = want.map((w, i) => (i === 0 || i === n - 1 ? 0 : w * Math.min(fit[i - 1], fit[i])));
  const out: Vec2[] = [[pts[0][0], pts[0][1]]];
  for (let i = 1; i < n - 1; i++) {
    const v = pts[i], d1 = dir[i - 1];
    if (!t[i]) { out.push([v[0], v[1]]); continue; }
    const r = t[i] / Math.tan(Math.abs(turn[i]) / 2);
    const a: Vec2 = [v[0] - d1[0] * t[i], v[1] - d1[1] * t[i]];
    const sgn = Math.sign(turn[i]), nrm: Vec2 = [-d1[1] * sgn, d1[0] * sgn]; // towards the inside of the turn
    const c: Vec2 = [a[0] + nrm[0] * r, a[1] + nrm[1] * r];
    const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
    const steps = Math.max(1, Math.ceil((Math.abs(turn[i]) * 180) / Math.PI / maxStep));
    for (let k = 0; k <= steps; k++) { const ang = a0 + (turn[i] * k) / steps; out.push([c[0] + r * Math.cos(ang), c[1] + r * Math.sin(ang)]); }
  }
  out.push([pts[n - 1][0], pts[n - 1][1]]);
  return out;
}

/**
 * The line an area follows: its control points joined by straight lines, or the Bézier curve
 * through them when it's curved. Closed for polygons (the first point isn't repeated).
 */
export function areaPath(a: Area): Vec2[] {
  const closed = a.shape === 'polygon';
  if (!a.curve || a.pts.length < (closed ? 3 : 2)) return a.pts;
  if (!closed && a.pts.length === 2 && !a.handles?.some(Boolean)) return a.pts; // a straight line either way
  return bezierPath(a.pts, a.handles, closed);
}

/**
 * A road's centre line with its corners rounded, so that neither edge (nor a sidewalk's) can fold
 * back on itself: each bend's radius exceeds the widest half of the corridor. Every part of the app
 * builds road geometry from this line; `pts` are only the control points the user drags.
 */
export function roadLine(a: Area, ratio = 160): Vec2[] {
  const line = areaPath(a);
  if (a.shape !== 'path' || line.length < 3) return line;
  const c = corridor(a, ratio), rMin = 1.25 * Math.max(c.left, c.right) + 1;
  const key = `${rMin}:${a.curve ? 1 : 0}:${JSON.stringify(a.pts)}:${JSON.stringify(a.handles ?? null)}`;
  const hit = roadLineCache.get(key);
  if (hit) return hit;
  // corners become arcs; then anything a curve bends tighter than the road allows (a handle dragged
  // back on itself, say) is eased out until it fits, sampled finely enough to tell
  let out = roundCorners(line, rMin);
  const h = Math.min(3, rMin / 4);
  const fine = resample(out, h);
  if (fine.some((q, i) => i > 0 && i + 1 < fine.length && radius3(fine[i - 1], q, fine[i + 1]) < rMin * 0.98)) out = limitCurvature(fine, rMin);
  if (roadLineCache.size > 64) roadLineCache.clear();
  roadLineCache.set(key, out);
  return out;
}
const roadLineCache = new Map<string, Vec2[]>();

/** Outline of an area as a polygon (a road's outline includes its sidewalks). */
export function areaOutline(a: Area, ratio = 160): Vec2[] {
  if (a.shape === 'polygon') return areaPath(a);
  const c = corridor(a, ratio), line = roadLine(a, ratio);
  return [...offsetPolyline(line, c.left), ...offsetPolyline(line, -c.right).reverse()];
}

export function polylineLength(pts: Vec2[]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return s;
}

/** Signed shoelace area (positive when counter-clockwise). */
export function signedArea(poly: Vec2[]): number {
  let s = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) s += (poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1]);
  return s / 2;
}

/** Ground covered, mm². */
export function areaSize(a: Area, ratio = 160): number {
  if (a.shape === 'polygon') return Math.abs(signedArea(areaPath(a)));
  const c = corridor(a, ratio);
  return polylineLength(roadLine(a, ratio)) * (c.left + c.right);
}

export function centroid(pts: Vec2[]): Vec2 {
  const A = signedArea(pts);
  if (Math.abs(A) < 1e-6) return [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
  let cx = 0, cy = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const f = pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
    cx += (pts[j][0] + pts[i][0]) * f; cy += (pts[j][1] + pts[i][1]) * f;
  }
  return [cx / (6 * A), cy / (6 * A)];
}

/** Where to put a label: the centroid for polygons, the middle of the centre line for roads. */
export function labelPoint(a: Area): Vec2 {
  if (a.shape === 'polygon') return centroid(areaPath(a));
  const line = roadLine(a);
  const half = polylineLength(line) / 2;
  let s = 0;
  for (let i = 1; i < line.length; i++) {
    const p = line[i - 1], q = line[i], L = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (s + L >= half) { const t = (half - s) / (L || 1); return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; }
    s += L;
  }
  return a.pts[0];
}

/** A new area with the kind's defaults. */
export function newArea(id: string, kind: AreaKind, pts: Vec2[], ratio: number, count: number, lanes: 1 | 2 = 2): Area {
  const k = AREA_KINDS[kind];
  const a: Area = { id, kind, name: `${k.label} ${count}`, shape: k.shape, pts, flatten: k.flatten };
  if (k.curve) a.curve = true;
  if (kind === 'road') { a.lanes = lanes; a.width = laneWidth(lanes, ratio); a.sidewalks = 'none'; a.sidewalkWidth = sidewalkDefault(ratio); }
  if (kind === 'river') a.width = riverWidthDefault(ratio);
  return a;
}

/** Indices of the points `dedupe` keeps (so per-point data like handles can follow). */
export function dedupeIndices(pts: Vec2[], tol = 1): number[] {
  const keep: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    const last = keep.length ? pts[keep[keep.length - 1]] : null;
    if (!last || Math.hypot(pts[i][0] - last[0], pts[i][1] - last[1]) >= tol) keep.push(i);
  }
  if (keep.length > 2 && Math.hypot(pts[keep[0]][0] - pts[keep[keep.length - 1]][0], pts[keep[0]][1] - pts[keep[keep.length - 1]][1]) < tol) keep.pop();
  return keep;
}

/** Drop consecutive points closer than `tol` (a double-click adds the same point twice). */
export function dedupe(pts: Vec2[], tol = 1): Vec2[] {
  const out: Vec2[] = [];
  for (const p of pts) if (!out.length || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) >= tol) out.push(p);
  if (out.length > 2 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) < tol) out.pop();
  return out;
}

/**
 * Nearest point on a polyline: distance along it, signed lateral offset (+ = left), squared distance,
 * and how far the point lies beyond the polyline's ends (0 alongside it).
 */
export function projectOnPolyline(pts: Vec2[], x: number, y: number): { s: number; lateral: number; d2: number; beyond: number } {
  let best = { s: 0, lateral: 0, d2: Infinity, beyond: 0 }, acc = 0;
  const last = pts.length - 1;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1][0], ay = pts[i - 1][1], dx = pts[i][0] - ax, dy = pts[i][1] - ay;
    const L2 = dx * dx + dy * dy, L = Math.sqrt(L2) || 1;
    const raw = L2 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
    const t = Math.max(0, Math.min(1, raw));
    const px = ax + dx * t, py = ay + dy * t;
    const d2 = (x - px) ** 2 + (y - py) ** 2;
    if (d2 < best.d2) {
      const cross = ((x - ax) * -dy + (y - ay) * dx) / L; // signed distance from the segment's line
      // Past either end of the whole line: lateral from the end segment's line, plus how far past.
      // Alongside a segment: exactly its signed distance (no rounding, so `beyond` is exactly 0).
      // Off an inside vertex (outside a bend): the true distance to the vertex, on the bend's side.
      let lateral = cross, beyond = 0;
      if (i === 1 && raw < 0) beyond = -raw * L;
      else if (i === last && raw > 1) beyond = (raw - 1) * L;
      else if (raw < 0 || raw > 1) lateral = (cross >= 0 ? 1 : -1) * Math.sqrt(d2);
      best = { s: acc + t * L, lateral, d2, beyond };
    }
    acc += L;
  }
  return best;
}
