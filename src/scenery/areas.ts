import type { Vec2 } from '../core';
import { Handle, bezierPath, resample, radius3, limitCurvature } from './curves';

import type { BridgeStyle } from '../terrain/fit';

/** Scenery area kinds that can be marked out on the map. */
export type AreaKind = 'building' | 'road' | 'trail' | 'river' | 'foliage' | 'water' | 'field' | 'plateau' | 'mesa' | 'butte' | 'other';
export type Sidewalks = 'none' | 'left' | 'right' | 'both';
export type FlattenMode = 'level' | 'inset';

/**
 * A shape drawn to size: a rectangle (with optionally rounded corners) or an ellipse (a circle when
 * w = l), centred at (cx, cy) and turned `rot` degrees. w is across (x before turning), l along y.
 */
export interface Primitive { type: 'rect' | 'ellipse'; cx: number; cy: number; w: number; l: number; rot: number; /** rectangles: corner radius */ radius?: number }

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
  /**
   * How the ground under the area is flattened: to a level (automatic, or `level` if set), or sunk an
   * `inset` below its surroundings with straight sides. Unset: inset for roads, rivers and water, level
   * for the rest (and level for any area that already has a fixed `level`).
   */
  flattenMode?: FlattenMode;
  /** Where the flattened area meets the ground: banks easing out at the bank angle (default), or a sharp step. */
  edge?: 'smooth' | 'hard';
  /** Drawn as a rectangle or an ellipse: its size, kept when it's moved or turned (dragging a corner drops it). */
  prim?: Primitive;
  /**
   * Roads and hiking paths: wind up slopes too steep for them in switchbacks, automatically. The line
   * drawn (pts) stays as drawn and editable; the road follows `route`, worked out from it and the
   * terrain whenever either changes.
   */
  switchbacks?: boolean;
  /** The wound centre line (set by the app when switchbacks are on). */
  route?: Vec2[];
  /**
   * Roads and hiking paths: where the road crosses water it runs straight, so its bridge is straight
   * (set by the app, see updateStraights). Each pair is the start and end of a straight stretch, on
   * the road's line as it would otherwise run; a pair that no longer lies on that line is ignored.
   */
  straight?: [Vec2, Vec2][];
  /** Hiking paths: most the path digs into or builds up the ground (mm), so it never reshapes the hills it crosses. */
  dig?: number;
  /** Plateaus, mesas and buttes: how far the flat top stands above the ground around it (mm). */
  height?: number;
  /** Plateaus, mesas and buttes: the top at this height above the board instead (mm). */
  top?: number;
  /** Plateaus, mesas and buttes: share of the height that is sheer cliff (the rest is a talus slope), 0–1. */
  cliff?: number;
  /** Plateaus, mesas and buttes: rock strata as ledges on the cliff (default on). */
  strata?: boolean;
  /** Plateaus, mesas and buttes: how ragged the rim is, in mm (how far it wanders from the drawn outline). */
  rough?: number;
  /** Hiking paths: how much the width wanders, as a share of the width (0–0.8; default TRAIL_WIDTH_VARY). */
  widthVary?: number;
  /** Hiking paths: how much of the ground's bumps the path keeps (0 = smooth, 1 = all; default TRAIL_BUMPY). */
  bumpy?: number;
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
  trail: { label: 'Hiking path', shape: 'path', flatten: true, curve: true, token: '--area-trail', color: '#a8865a' },
  river: { label: 'River', shape: 'path', flatten: true, curve: true, token: '--area-water', color: '#3b7fc4' },
  foliage: { label: 'Foliage', shape: 'polygon', flatten: false, curve: true, token: '--area-foliage', color: '#3f8a3a' },
  water: { label: 'Water', shape: 'polygon', flatten: true, curve: true, token: '--area-water', color: '#3b7fc4' },
  field: { label: 'Field', shape: 'polygon', flatten: false, curve: false, token: '--area-field', color: '#c9a640' },
  plateau: { label: 'Plateau', shape: 'polygon', flatten: false, curve: true, token: '--area-plateau', color: '#b08a5c' },
  mesa: { label: 'Mesa', shape: 'polygon', flatten: false, curve: true, token: '--area-mesa', color: '#b8693f' },
  butte: { label: 'Butte', shape: 'polygon', flatten: false, curve: true, token: '--area-butte', color: '#9c4f2e' },
  other: { label: 'Other', shape: 'polygon', flatten: false, curve: false, token: '--area-other', color: '#8a6fb3' },
};

/** N-scale road sizes (shoulders included); other scales are scaled by 160 / ratio. */
export const ROAD_LANE_WIDTH_N: Record<1 | 2, number> = { 1: 25, 2: 45 };
export const SIDEWALK_WIDTH_N = 10;
/** Water surfaces sit this far below the surrounding ground by default. */
export const WATER_DROP = 1.5;
/** N-scale river width and how far its water sits below the banks (other scales are scaled). */
export const RIVER_WIDTH_N = 30;
export const RIVER_DROP_N = 1.5;
/** N-scale hiking path width (about 1.3 m), how much it wanders (share of the width) and how bumpy it is. */
export const TRAIL_WIDTH_N = 8;
export const TRAIL_WIDTH_VARY = 0.35;
export const TRAIL_BUMPY = 0.6;
/** Steepest grade of a hiking path, percent (paths follow the ground closely). */
export const TRAIL_MAX_GRADE = 30;
/** N-scale: most a hiking path digs into or builds up the ground (scaled for other scales). */
export const TRAIL_DIG_N = 2;
export const trailDig = (a: Area, ratio = 160) => Math.max(0, a.dig ?? TRAIL_DIG_N * scaleFactor(ratio));

export const scaleFactor = (ratio: number) => 160 / ratio;
export const laneWidth = (lanes: 1 | 2, ratio: number) => Math.round(ROAD_LANE_WIDTH_N[lanes] * scaleFactor(ratio));
export const sidewalkDefault = (ratio: number) => Math.round(SIDEWALK_WIDTH_N * scaleFactor(ratio));
export const riverWidthDefault = (ratio: number) => Math.round(RIVER_WIDTH_N * scaleFactor(ratio));
export const trailWidthDefault = (ratio: number) => Math.round(TRAIL_WIDTH_N * scaleFactor(ratio));
export const riverDepth = (a: Area, ratio = 160) => a.depth ?? Math.round(RIVER_DROP_N * scaleFactor(ratio) * 10) / 10;
/** N-scale smallest drop shown as a waterfall (other scales are scaled); smaller ones stay rapids. */
export const RIVER_FALL_MIN_N = 4;
export const riverFallMin = (ratio = 160) => Math.round(RIVER_FALL_MIN_N * scaleFactor(ratio) * 10) / 10;
export const riverFallGrade = (a: Area) => (a.fallGrade ?? 25) / 100;

/** Kinds that are sunk into the ground by an inset (rather than set to a level). */
export const hasInset = (a: Area) => a.kind === 'road' || a.kind === 'river' || a.kind === 'water';
/**
 * Water is inset by default this share of its width (a 26 mm river: 5.2 mm), up to WATER_INSET_MAX_N
 * (scaled). Kept shallow for an epoxy pour: with the water 1.5 mm below the banks the deepest resin is
 * about 4.5 mm in N (one or two pours); the shelf-and-drop-off bed keeps it thin near the banks.
 */
export const WATER_INSET_SHARE = 0.2;
export const WATER_INSET_MAX_N = 6;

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
/** Level or inset: the area's own choice, else inset for roads, rivers and water (unless they carry an older fixed level). */
export const flattenMode = (a: Area): FlattenMode => a.flattenMode ?? (a.level !== undefined ? 'level' : hasInset(a) ? 'inset' : 'level');
/** The fixed level the area is flattened to, if it's levelled to one (undefined: automatic). */
export const fixedLevel = (a: Area): number | undefined => (flattenMode(a) === 'level' ? a.level : undefined);
/**
 * How far the area is sunk into the ground (inset mode only). Negative raises it instead: a platform
 * standing that far above its level with straight sides. Water can only be sunk.
 */
export const insetOf = (a: Area, ratio = 160) => {
  if (flattenMode(a) !== 'inset') return 0;
  const v = a.inset ?? defaultInset(a, ratio);
  return isWater(a) ? Math.max(0, v) : v;
};
/** Most an inset may sink (or, negative, raise) an area, in mm. */
export const INSET_LIMIT = 60;
/** Banks (smooth) or a sharp step (hard) where the flattened area meets the ground. */
export const hardEdge = (a: Area) => a.edge === 'hard';

/** Outline of a primitive: a rectangle (corners rounded by `radius`) or an ellipse, counter-clockwise. */
export function primitiveOutline(p: Primitive): Vec2[] {
  const c = Math.cos((p.rot * Math.PI) / 180), s = Math.sin((p.rot * Math.PI) / 180), hw = Math.abs(p.w) / 2, hl = Math.abs(p.l) / 2;
  const local: Vec2[] = [];
  if (p.type === 'ellipse') {
    const n = Math.max(24, Math.min(96, Math.round((Math.PI * (hw + hl)) / 4)));
    for (let k = 0; k < n; k++) { const t = (2 * Math.PI * k) / n; local.push([hw * Math.cos(t), hl * Math.sin(t)]); }
  } else {
    const r = Math.max(0, Math.min(p.radius ?? 0, hw, hl));
    if (r < 0.05) local.push([-hw, -hl], [hw, -hl], [hw, hl], [-hw, hl]);
    else {
      const m = Math.max(4, Math.ceil(r));
      for (const [cx, cy, a0] of [[hw - r, -hl + r, -90], [hw - r, hl - r, 0], [-hw + r, hl - r, 90], [-hw + r, -hl + r, 180]] as [number, number, number][]) {
        for (let k = 0; k <= m; k++) { const t = ((a0 + (90 * k) / m) * Math.PI) / 180; local.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]); }
      }
    }
  }
  return local.map(([u, v]) => [p.cx + u * c - v * s, p.cy + u * s + v * c]);
}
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

/** A road (a path area that's a road or a hiking path, not a river): graded, joins other roads, crosses water on a bridge. */
export const isRoad = (a: Area) => a.shape === 'path' && a.kind !== 'river';
/** A raised, flat-topped landform: a plateau, a mesa or a butte. */
export const isLandform = (a: Area) => a.shape === 'polygon' && (a.kind === 'plateau' || a.kind === 'mesa' || a.kind === 'butte');
/** A hiking path: a narrow, bumpy road of varying width. */
export const isTrail = (a: Area) => a.shape === 'path' && a.kind === 'trail';
/** A river (a path area of water). */
export const isRiver = (a: Area) => a.shape === 'path' && a.kind === 'river';
/** Any water: a river, or a lake / pond outline. */
export const isWater = (a: Area) => a.kind === 'water' || a.kind === 'river';

/** Carriageway width of a path area. */
export function roadWidth(a: Area, ratio = 160): number {
  return a.width ?? (a.kind === 'river' ? riverWidthDefault(ratio) : a.kind === 'trail' ? trailWidthDefault(ratio) : laneWidth(a.lanes ?? 2, ratio));
}

/** Corridor half-widths either side of a road's centre line (left = to the left of the drawing direction). */
export function corridor(a: Area, ratio = 160): { left: number; right: number; road: number; sidewalk: number } {
  const road = roadWidth(a, ratio), sw = a.kind === 'road' && a.sidewalks && a.sidewalks !== 'none' ? (a.sidewalkWidth ?? sidewalkDefault(ratio)) : 0;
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
  // with switchbacks on, the road follows its wound route (worked out from the line drawn, see switchbacks.ts)
  const routed = hasRoute(a);
  const line = routed ? a.route! : areaPath(a);
  if (a.shape !== 'path' || line.length < 3) return line;
  const c = corridor(a, ratio), rMin = 1.25 * Math.max(c.left, c.right) + 1;
  const straight = a.kind !== 'river' && a.straight?.length ? a.straight : undefined;
  const key = (routed ? `${rMin}:route:${JSON.stringify(a.route)}` : `${rMin}:${a.curve ? 1 : 0}:${JSON.stringify(a.pts)}:${JSON.stringify(a.handles ?? null)}`) + (straight ? `:straight:${JSON.stringify(straight)}` : '');
  const hit = roadLineCache.get(key);
  if (hit) return hit;
  // corners become arcs; then anything a curve bends tighter than the road allows (a handle dragged
  // back on itself, say) is eased out until it fits, sampled finely enough to tell
  const h = Math.min(3, rMin / 4);
  const ease = (pts: Vec2[]) => {
    const fine = resample(pts, h);
    return fine.some((q, i) => i > 0 && i + 1 < fine.length && radius3(fine[i - 1], q, fine[i + 1]) < rMin * 0.98) ? limitCurvature(fine, rMin) : pts;
  };
  let out = ease(roundCorners(line, rMin));
  // straight across water (bridges don't curve), easing into and out of each straight stretch
  if (straight) {
    const st = straightenStretches(out, straight);
    if (st !== out) out = ease(st);
  }
  if (roadLineCache.size > 64) roadLineCache.clear();
  roadLineCache.set(key, out);
  return out;
}
const roadLineCache = new Map<string, Vec2[]>();

/**
 * A line with each stretch between a pair of points on it replaced by the straight line between
 * them. Pairs not on the line (within 0.5 mm), or out of order, are skipped, and so is a pair whose
 * stretch winds far more than a straight crossing does (over three times the straight line's length):
 * on a route that folds back on itself (switchbacks) the far point lies near more than one leg, and
 * cutting to the wrong one swallowed whole hairpins. Returns `pts` itself when nothing changes.
 */
export function straightenStretches(pts: Vec2[], pairs: [Vec2, Vec2][]): Vec2[] {
  if (pts.length < 2) return pts;
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const at = pointAlong(pts);
  const cuts: [number, number][] = [];
  for (const [p, q] of pairs) {
    const a = projectOnPolyline(pts, p[0], p[1]);
    if (Math.sqrt(a.d2) > 0.5) continue;
    // the far end: the nearest point on the line beyond the near end (not an earlier leg)
    let i0 = 0;
    while (i0 + 1 < pts.length && cum[i0 + 1] <= a.s) i0++;
    const rest = [at(a.s), ...pts.slice(i0 + 1)], b = projectOnPolyline(rest, q[0], q[1]);
    const sB = a.s + b.s, chord = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (Math.sqrt(b.d2) > 0.5 || b.s < 1 || sB - a.s > 3 * chord + 2) continue;
    cuts.push([a.s, sB]);
  }
  if (!cuts.length) return pts;
  cuts.sort((u, v) => u[0] - v[0]);
  const merged: [number, number][] = [];
  for (const c of cuts) { const last = merged[merged.length - 1]; if (last && c[0] <= last[1]) last[1] = Math.max(last[1], c[1]); else merged.push([c[0], c[1]]); }
  const out: Vec2[] = [];
  let k = 0;
  for (const [s0, s1] of merged) {
    while (k < pts.length && cum[k] < s0) out.push(pts[k++]);
    out.push(at(s0), at(s1));
    while (k < pts.length && cum[k] <= s1) k++;
  }
  while (k < pts.length) out.push(pts[k++]);
  return out.filter((p, i) => i === 0 || Math.hypot(p[0] - out[i - 1][0], p[1] - out[i - 1][1]) > 1e-6);
}

/** A road or path that follows a wound route (switchbacks on, and one worked out). */
export const hasRoute = (a: Area) => a.shape === 'path' && a.kind !== 'river' && !!a.switchbacks && !!a.route && a.route.length >= 2;
/** The centre line as drawn (ignoring any switchback route): what the switchbacks are worked out from. */
export const drawnLine = (a: Area, ratio = 160) => roadLine({ ...a, switchbacks: false }, ratio);
/** Smallest radius a road or path can turn on (its hairpin bends). */
export const turnRadius = (a: Area, ratio = 160) => { const c = corridor(a, ratio); return 1.25 * Math.max(c.left, c.right) + 1; };

/** Outline of an area as a polygon (a road's outline includes its sidewalks). */
export function areaOutline(a: Area, ratio = 160): Vec2[] {
  if (a.shape === 'polygon') return areaPath(a);
  if (isTrail(a)) { const e = trailEdges(a, ratio); return [...e.left, ...e.right.reverse()]; }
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
  if (kind === 'trail') a.width = trailWidthDefault(ratio);
  return a;
}

/** A smooth wobble in −1..1 along a path, seeded from a string (the same everywhere it's drawn or built). */
export function wobble(seed: string, s: number, scale = 1): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619); }
  const ph = (k: number) => (((h >>> (k * 5)) & 1023) / 1023) * Math.PI * 2;
  // three waves, about 35, 80 and 170 mm long in N scale
  return (0.5 * Math.sin(s / (5.6 * scale) + ph(0)) + 0.32 * Math.sin(s / (12.7 * scale) + ph(1)) + 0.18 * Math.sin(s / (27 * scale) + ph(2)));
}

/**
 * Half-widths of a hiking path either side of its centre line at distance s along it: the nominal
 * half-width, wandering by up to `widthVary` of it, each side on its own so the path meanders a little
 * inside its corridor. Never narrower than 35 % of the nominal.
 */
export function trailHalfWidths(a: Area, ratio: number, s: number): { left: number; right: number } {
  const half = roadWidth(a, ratio) / 2, v = Math.max(0, Math.min(0.8, a.widthVary ?? TRAIL_WIDTH_VARY)), sc = scaleFactor(ratio);
  const side = (tag: string) => half * Math.max(0.35, 1 + v * wobble(a.id + tag, s, sc));
  return { left: side('L'), right: side('R') };
}

/** Widest a hiking path gets either side of its centre line. */
export const trailMaxHalf = (a: Area, ratio: number) => (roadWidth(a, ratio) / 2) * (1 + Math.max(0, Math.min(0.8, a.widthVary ?? TRAIL_WIDTH_VARY)));

/** The two edges of a hiking path (left and right of the drawing direction), sampled every `step` mm. */
export function trailEdges(a: Area, ratio = 160, step = 2): { left: Vec2[]; right: Vec2[]; centre: Vec2[] } {
  const line = roadLine(a, ratio), left: Vec2[] = [], right: Vec2[] = [], centre: Vec2[] = [];
  let acc = 0;
  for (let i = 1; i < line.length; i++) {
    const p = line[i - 1], q = line[i], L = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (L < 1e-9) continue;
    const nx = -(q[1] - p[1]) / L, ny = (q[0] - p[0]) / L, n = Math.max(1, Math.ceil(L / step));
    for (let k = i === 1 ? 0 : 1; k <= n; k++) {
      const t = k / n, x = p[0] + (q[0] - p[0]) * t, y = p[1] + (q[1] - p[1]) * t, w = trailHalfWidths(a, ratio, acc + L * t);
      centre.push([x, y]); left.push([x + nx * w.left, y + ny * w.left]); right.push([x - nx * w.right, y - ny * w.right]);
    }
    acc += L;
  }
  return { left, right, centre };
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
export function projectOnPolyline(pts: Vec2[], x: number, y: number): Projection {
  let bd2 = Infinity, bs = 0, blat = 0, bbey = 0, acc = 0;
  const last = pts.length - 1;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1][0], ay = pts[i - 1][1], dx = pts[i][0] - ax, dy = pts[i][1] - ay;
    const L2 = dx * dx + dy * dy, L = Math.sqrt(L2) || 1;
    const raw = L2 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
    const t = Math.max(0, Math.min(1, raw));
    const px = ax + dx * t, py = ay + dy * t;
    const d2 = (x - px) ** 2 + (y - py) ** 2;
    if (d2 < bd2) {
      const cross = ((x - ax) * -dy + (y - ay) * dx) / L; // signed distance from the segment's line
      // Past either end of the whole line: lateral from the end segment's line, plus how far past.
      // Alongside a segment: exactly its signed distance (no rounding, so `beyond` is exactly 0).
      // Off an inside vertex (outside a bend): the true distance to the vertex, on the bend's side.
      let lateral = cross, beyond = 0;
      if (i === 1 && raw < 0) beyond = -raw * L;
      else if (i === last && raw > 1) beyond = (raw - 1) * L;
      else if (raw < 0 || raw > 1) lateral = (cross >= 0 ? 1 : -1) * Math.sqrt(d2);
      bd2 = d2; bs = acc + t * L; blat = lateral; bbey = beyond;
    }
    acc += L;
  }
  return { s: bs, lateral: blat, d2: bd2, beyond: bbey };
}

export type Projection = { s: number; lateral: number; d2: number; beyond: number };

const LEAF = 8;

/**
 * Point at distance `s` along a polyline, as a function of `s` for many lookups: the first segment
 * whose end reaches `s` (the last one past the end), found by bisection over the running lengths.
 */
export function pointAlong(pts: Vec2[]): (s: number) => Vec2 {
  const ends = new Float64Array(pts.length);
  for (let i = 1, acc = 0; i < pts.length; i++) { acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); ends[i] = acc; }
  return (s) => {
    if (pts.length < 2) return pts[0];
    let lo = 1, hi = pts.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (ends[mid] >= s) hi = mid; else lo = mid + 1; }
    const p = pts[lo - 1], q = pts[lo], d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const t = Math.max(0, Math.min(1, (s - ends[lo - 1]) / (d || 1)));
    return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  };
}

/**
 * `projectOnPolyline` for many nearby points against one line (a grid scan), when only points within
 * `reach` of it matter. Exact branch and bound over a binary tree of bounding boxes of runs of
 * segments (in index order, so a line folding back on itself, like a switchback route, still prunes
 * well): the last answer's segment gives the first bound, the tree is searched left (lower index)
 * first, and a box is skipped only when it is further away than the best found so far. Segments are
 * tested in index order with the same arithmetic, so the result, ties included, is exactly what
 * `projectOnPolyline` gives. Returns null when the line is further than `reach`.
 */
export function polylineProjector(pts: Vec2[], reach = Infinity): (x: number, y: number) => Projection | null {
  const n = pts.length - 1; // segments 1..n
  if (n < 1) return () => null;
  const P = new Float64Array(2 * pts.length);
  pts.forEach((p, i) => { P[2 * i] = p[0]; P[2 * i + 1] = p[1]; });
  const cum = new Float64Array(n + 1), box = new Float64Array(4 * (n + 1));
  let acc = 0;
  for (let i = 1; i <= n; i++) {
    cum[i] = acc;
    const ax = P[2 * i - 2], ay = P[2 * i - 1], bx = P[2 * i], by = P[2 * i + 1], dx = bx - ax, dy = by - ay;
    acc += Math.sqrt(dx * dx + dy * dy) || 1;
    box[4 * i] = Math.min(ax, bx); box[4 * i + 1] = Math.min(ay, by); box[4 * i + 2] = Math.max(ax, bx); box[4 * i + 3] = Math.max(ay, by);
  }
  // tree levels: level 0 boxes runs of LEAF segments, each level above pairs up the one below
  const levels: Float64Array[] = [];
  let cnt = Math.ceil(n / LEAF), lv = new Float64Array(4 * cnt);
  for (let c = 0; c < cnt; c++) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = c * LEAF + 1; i <= Math.min(n, (c + 1) * LEAF); i++) {
      x0 = Math.min(x0, box[4 * i]); y0 = Math.min(y0, box[4 * i + 1]); x1 = Math.max(x1, box[4 * i + 2]); y1 = Math.max(y1, box[4 * i + 3]);
    }
    lv[4 * c] = x0; lv[4 * c + 1] = y0; lv[4 * c + 2] = x1; lv[4 * c + 3] = y1;
  }
  levels.push(lv);
  while (cnt > 1) {
    const up = Math.ceil(cnt / 2), nl = new Float64Array(4 * up);
    for (let c = 0; c < up; c++) {
      const a = 8 * c, b = 8 * c + 4, two = 2 * c + 1 < cnt;
      nl[4 * c] = two ? Math.min(lv[a], lv[b]) : lv[a]; nl[4 * c + 1] = two ? Math.min(lv[a + 1], lv[b + 1]) : lv[a + 1];
      nl[4 * c + 2] = two ? Math.max(lv[a + 2], lv[b + 2]) : lv[a + 2]; nl[4 * c + 3] = two ? Math.max(lv[a + 3], lv[b + 3]) : lv[a + 3];
    }
    levels.push(nl); lv = nl; cnt = up;
  }
  // squared distance from a point to a box (a lower bound on the distance to anything in it; the cut
  // gets a hair of slack so rounding can never reject the true nearest)
  const boxD2 = (b: Float64Array, k: number, x: number, y: number) => {
    const ex = Math.max(b[k] - x, 0, x - b[k + 2]), ey = Math.max(b[k + 1] - y, 0, y - b[k + 3]);
    return ex * ex + ey * ey;
  };
  const slack = (v: number) => v + 1e-9 * (1 + v);
  const segD2 = (i: number, x: number, y: number) => {
    const ax = P[2 * i - 2], ay = P[2 * i - 1], dx = P[2 * i] - ax, dy = P[2 * i + 1] - ay;
    const L2 = dx * dx + dy * dy;
    const raw = L2 ? ((x - ax) * dx + (y - ay) * dy) / L2 : 0;
    const t = Math.max(0, Math.min(1, raw));
    const px = ax + dx * t, py = ay + dy * t;
    return (x - px) ** 2 + (y - py) ** 2;
  };
  const r2 = reach * reach;
  let hint = 1;
  // search state for one query (kept outside the closure's per-call allocations)
  let qx = 0, qy = 0, ub = 0, bd2 = Infinity, bi = 0, braw = 0;
  const leaf = (c: number) => {
    const end = Math.min(n, (c + 1) * LEAF);
    for (let i = c * LEAF + 1; i <= end; i++) {
      if (boxD2(box, 4 * i, qx, qy) > slack(Math.min(ub, bd2))) continue;
      const ax = P[2 * i - 2], ay = P[2 * i - 1], dx = P[2 * i] - ax, dy = P[2 * i + 1] - ay;
      const L2 = dx * dx + dy * dy;
      const raw = L2 ? ((qx - ax) * dx + (qy - ay) * dy) / L2 : 0;
      const t = Math.max(0, Math.min(1, raw));
      const px = ax + dx * t, py = ay + dy * t;
      const d2 = (qx - px) ** 2 + (qy - py) ** 2;
      if (d2 < bd2) { bd2 = d2; bi = i; braw = raw; }
    }
  };
  const visit = (l: number, c: number) => {
    if (boxD2(levels[l], 4 * c, qx, qy) > slack(Math.min(ub, bd2))) return;
    if (l === 0) { leaf(c); return; }
    visit(l - 1, 2 * c);
    if (2 * c + 1 < levels[l - 1].length / 4) visit(l - 1, 2 * c + 1);
  };
  return (x, y) => {
    qx = x; qy = y; ub = Math.min(r2, segD2(hint, x, y)); bd2 = Infinity; bi = 0; braw = 0;
    visit(levels.length - 1, 0);
    if (!bi) return null;
    hint = bi;
    if (bd2 > r2) return null;
    // the same finishing arithmetic as projectOnPolyline, for the winning segment
    const i = bi, raw = braw;
    const ax = P[2 * i - 2], ay = P[2 * i - 1], dx = P[2 * i] - ax, dy = P[2 * i + 1] - ay;
    const L = Math.sqrt(dx * dx + dy * dy) || 1, t = Math.max(0, Math.min(1, raw));
    const cross = ((x - ax) * -dy + (y - ay) * dx) / L;
    let lateral = cross, beyond = 0;
    if (i === 1 && raw < 0) beyond = -raw * L;
    else if (i === n && raw > 1) beyond = (raw - 1) * L;
    else if (raw < 0 || raw > 1) lateral = (cross >= 0 ? 1 : -1) * Math.sqrt(bd2);
    return { s: cum[i] + t * L, lateral, d2: bd2, beyond };
  };
}
