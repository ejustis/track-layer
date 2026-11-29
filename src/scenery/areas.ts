import type { Vec2 } from '../core';

/** Scenery area kinds that can be marked out on the map. */
export type AreaKind = 'building' | 'road' | 'foliage' | 'water' | 'field' | 'other';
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
  pts: Vec2[];
  /** Roads: number of lanes, which sets the default carriageway width. */
  lanes?: 1 | 2;
  /** Paths: carriageway width (sidewalks not included). */
  width?: number;
  /** Roads: sidewalks beside the carriageway, left/right relative to the direction the road was drawn. */
  sidewalks?: Sidewalks;
  sidewalkWidth?: number;
  /** Roads: steepest grade in percent (default 8). */
  grade?: number;
  /** Level the terrain under the area so models sit flat (roads follow a smoothed grade). */
  flatten: boolean;
  /** Fixed height for the flattened ground (mm above the board); undefined = automatic. */
  level?: number;
  notes?: string;
}

export interface KindInfo {
  label: string;
  shape: 'polygon' | 'path';
  flatten: boolean;
  /** CSS token and fallback colour used in both views. */
  token: string;
  color: string;
}

export const AREA_KINDS: Record<AreaKind, KindInfo> = {
  building: { label: 'Building', shape: 'polygon', flatten: true, token: '--area-building', color: '#b5654a' },
  road: { label: 'Road', shape: 'path', flatten: true, token: '--area-road', color: '#5b5f66' },
  foliage: { label: 'Foliage', shape: 'polygon', flatten: false, token: '--area-foliage', color: '#3f8a3a' },
  water: { label: 'Water', shape: 'polygon', flatten: true, token: '--area-water', color: '#3b7fc4' },
  field: { label: 'Field', shape: 'polygon', flatten: false, token: '--area-field', color: '#c9a640' },
  other: { label: 'Other', shape: 'polygon', flatten: false, token: '--area-other', color: '#8a6fb3' },
};

/** N-scale road sizes (shoulders included); other scales are scaled by 160 / ratio. */
export const ROAD_LANE_WIDTH_N: Record<1 | 2, number> = { 1: 25, 2: 45 };
export const SIDEWALK_WIDTH_N = 10;
/** Water surfaces sit this far below the surrounding ground by default. */
export const WATER_DROP = 2;

export const scaleFactor = (ratio: number) => 160 / ratio;
export const laneWidth = (lanes: 1 | 2, ratio: number) => Math.round(ROAD_LANE_WIDTH_N[lanes] * scaleFactor(ratio));
export const sidewalkDefault = (ratio: number) => Math.round(SIDEWALK_WIDTH_N * scaleFactor(ratio));

/** Carriageway width of a path area. */
export function roadWidth(a: Area, ratio = 160): number {
  return a.width ?? laneWidth(a.lanes ?? 2, ratio);
}

/** Corridor half-widths either side of a road's centre line (left = to the left of the drawing direction). */
export function corridor(a: Area, ratio = 160): { left: number; right: number; road: number; sidewalk: number } {
  const road = roadWidth(a, ratio), sw = a.sidewalks && a.sidewalks !== 'none' ? (a.sidewalkWidth ?? sidewalkDefault(ratio)) : 0;
  const s = a.sidewalks ?? 'none';
  return { road, sidewalk: sw, left: road / 2 + (s === 'left' || s === 'both' ? sw : 0), right: road / 2 + (s === 'right' || s === 'both' ? sw : 0) };
}

/** Polyline offset by `d` to the left (negative = right), with mitred joins (limited at sharp turns). */
export function offsetPolyline(pts: Vec2[], d: number): Vec2[] {
  const n = pts.length;
  if (n < 2) return pts.map((p) => [p[0], p[1]] as Vec2);
  const normal = (a: Vec2, b: Vec2): Vec2 => { const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [-(b[1] - a[1]) / L, (b[0] - a[0]) / L]; };
  return pts.map((p, i) => {
    const n0 = i > 0 ? normal(pts[i - 1], p) : null, n1 = i < n - 1 ? normal(p, pts[i + 1]) : null;
    let m: Vec2 = n0 && n1 ? [n0[0] + n1[0], n0[1] + n1[1]] : (n0 ?? n1)!;
    const L = Math.hypot(m[0], m[1]) || 1; m = [m[0] / L, m[1] / L];
    const ref = n1 ?? n0!;
    const cos = Math.max(0.35, m[0] * ref[0] + m[1] * ref[1]); // mitre limit ≈ 2.9 × d
    return [p[0] + (m[0] * d) / cos, p[1] + (m[1] * d) / cos] as Vec2;
  });
}

/** Outline of an area as a polygon (a road's outline includes its sidewalks). */
export function areaOutline(a: Area, ratio = 160): Vec2[] {
  if (a.shape === 'polygon') return a.pts;
  const c = corridor(a, ratio);
  return [...offsetPolyline(a.pts, c.left), ...offsetPolyline(a.pts, -c.right).reverse()];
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
  if (a.shape === 'polygon') return Math.abs(signedArea(a.pts));
  const c = corridor(a, ratio);
  return polylineLength(a.pts) * (c.left + c.right);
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
  if (a.shape === 'polygon') return centroid(a.pts);
  const half = polylineLength(a.pts) / 2;
  let s = 0;
  for (let i = 1; i < a.pts.length; i++) {
    const p = a.pts[i - 1], q = a.pts[i], L = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (s + L >= half) { const t = (half - s) / (L || 1); return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; }
    s += L;
  }
  return a.pts[0];
}

/** A new area with the kind's defaults. */
export function newArea(id: string, kind: AreaKind, pts: Vec2[], ratio: number, count: number, lanes: 1 | 2 = 2): Area {
  const k = AREA_KINDS[kind];
  const a: Area = { id, kind, name: `${k.label} ${count}`, shape: k.shape, pts, flatten: k.flatten };
  if (kind === 'road') { a.lanes = lanes; a.width = laneWidth(lanes, ratio); a.sidewalks = 'none'; a.sidewalkWidth = sidewalkDefault(ratio); }
  return a;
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
  let best = { s: 0, lateral: 0, d2: Infinity }, acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1][0], ay = pts[i - 1][1], dx = pts[i][0] - ax, dy = pts[i][1] - ay;
    const L2 = dx * dx + dy * dy, L = Math.sqrt(L2) || 1;
    const t = L2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2)) : 0;
    const px = ax + dx * t, py = ay + dy * t;
    const d2 = (x - px) ** 2 + (y - py) ** 2;
    if (d2 < best.d2) best = { s: acc + t * L, lateral: ((x - ax) * -dy + (y - ay) * dx) / L, d2 };
    acc += L;
  }
  return { ...best, beyond: Math.sqrt(Math.max(0, best.d2 - best.lateral * best.lateral)) };
}
