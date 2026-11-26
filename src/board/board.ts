import { Polygon, Vec2, polygonArea, bbox } from '../core';
import type { ManifoldToplevel } from 'manifold-3d';

export type CornerStyle = { style: 'square' } | { style: 'round'; radius: number } | { style: 'chamfer'; size: number };

export interface ParametricBoardSpec {
  width: number;   // x
  length: number;  // y
  /** SW, SE, NE, NW. Missing entries are square. */
  corners: CornerStyle[];
}

export interface BoardHole { x: number; y: number; diameter: number; kind?: 'hole' | 'pin' }

export interface Board {
  /** Outer ring CCW first, then hole rings (CW). Origin at the board's SW corner. */
  rings: Polygon[];
  holes: BoardHole[];
  source: 'parametric' | 'svg' | 'dxf' | 'mesh';
}

/** Build the outline from width, length and per-corner styles. */
export function parametricBoard(spec: ParametricBoardSpec): Board {
  const { width: W, length: L } = spec;
  const corners: [Vec2, number][] = [[[0, 0], 0], [[W, 0], 90], [[W, L], 180], [[0, L], 270]];
  const pts: Vec2[] = [];
  corners.forEach(([c, a0], i) => {
    const cs = spec.corners[i] ?? { style: 'square' };
    // Directions: incoming edge comes from the previous corner, outgoing goes to the next.
    const dirIn = dirOf(a0 - 90), dirOut = dirOf(a0);
    if (cs.style === 'round' && cs.radius > 0) {
      const r = Math.min(cs.radius, W / 2, L / 2);
      // centre is offset inward along both edges
      const cx = c[0] + r * (dirOut[0] - dirIn[0]);
      const cy = c[1] + r * (dirOut[1] - dirIn[1]);
      const n = Math.max(6, Math.ceil(r / 2));
      const start = a0 + 180; // angle from centre to the point on the incoming edge
      for (let k = 0; k <= n; k++) {
        const a = ((start + (90 * k) / n) * Math.PI) / 180;
        pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
      }
    } else if (cs.style === 'chamfer' && cs.size > 0) {
      const s = Math.min(cs.size, W / 2, L / 2);
      pts.push([c[0] - dirIn[0] * s, c[1] - dirIn[1] * s]);
      pts.push([c[0] + dirOut[0] * s, c[1] + dirOut[1] * s]);
    } else pts.push(c);
  });
  return { rings: [pts], holes: [], source: 'parametric' };
}

function dirOf(deg: number): Vec2 {
  const a = (deg * Math.PI) / 180;
  return [Math.round(Math.cos(a)), Math.round(Math.sin(a))];
}

/** Normalise ring winding: largest ring CCW and first, the rest CW. */
export function normaliseRings(rings: Polygon[]): Polygon[] {
  const sorted = [...rings].filter((r) => r.length >= 3).sort((a, b) => Math.abs(polygonArea(b)) - Math.abs(polygonArea(a)));
  return sorted.map((r, i) => {
    const ccw = polygonArea(r) > 0;
    return (i === 0) === ccw ? r : [...r].reverse();
  });
}

/** Move the outline so its bounding box starts at (0, 0). */
export function normaliseOrigin(b: Board): Board {
  const bb = bbox(b.rings.flat());
  const dx = -bb.minX, dy = -bb.minY;
  return {
    ...b,
    rings: b.rings.map((r) => r.map(([x, y]) => [x + dx, y + dy] as Vec2)),
    holes: b.holes.map((h) => ({ ...h, x: h.x + dx, y: h.y + dy })),
  };
}

/** Shrink (positive margin) the outline with manifold's polygon offset. */
export function insetBoard(wasm: ManifoldToplevel, b: Board, margin: number): Board {
  if (!margin) return b;
  const cs = new wasm.CrossSection(b.rings, 'EvenOdd');
  const off = cs.offset(-margin, 'Round', 2, 32);
  const rings = off.toPolygons().map((r) => r.map((p) => [p[0], p[1]] as Vec2));
  cs.delete(); off.delete();
  return { ...b, rings: normaliseRings(rings) };
}

/** Small closed rings that look like drilled holes become BoardHoles. */
export function extractHoles(rings: Polygon[], maxDiameter = 12): { rings: Polygon[]; holes: BoardHole[] } {
  const keep: Polygon[] = [];
  const holes: BoardHole[] = [];
  rings.forEach((r, i) => {
    const bb = bbox(r);
    const d = Math.max(bb.maxX - bb.minX, bb.maxY - bb.minY);
    const circleArea = (Math.PI * d * d) / 4;
    const round = Math.abs((bb.maxX - bb.minX) - (bb.maxY - bb.minY)) < 0.2 * d && Math.abs(Math.abs(polygonArea(r)) / circleArea - 1) < 0.15;
    if (i > 0 && d <= maxDiameter && round) holes.push({ x: (bb.minX + bb.maxX) / 2, y: (bb.minY + bb.maxY) / 2, diameter: d });
    else keep.push(r);
  });
  return { rings: keep, holes };
}

export function boardBounds(b: Board) {
  return bbox(b.rings[0] ?? []);
}
