import type { ManifoldToplevel, Manifold } from 'manifold-3d';
import type { Vec2 } from '../core';
import type { HeightGrid } from '../terrain/heightgrid';
import { extrudeBetween } from '../geometry/mesh';

/** Cavity cell size when the tiles have no ribs (mm): a span most printers bridge. */
export const DEFAULT_CAVITY_CELL = 25;

/**
 * The hollow under a tile, built so it prints without supports: one flat ceiling per rib cell.
 *
 * The cavity grid `g` gives, at each node, the highest the hollow may reach there (a roof of the wall
 * thickness stays above it); below about 1.5 mm it means "no hollow". A ceiling that follows those
 * heights tilts wherever the ground slopes, and a gently tilted ceiling is an overhang a slicer
 * supports. A flat ceiling is a bridge instead, anchored on the ribs round the cell and on any solid
 * inside it.
 *
 * Each cell (`cell` mm squares on a world-aligned grid, so their edges are the rib centrelines) gets
 * one height H, chosen to hollow out the most: the cavity is every grid square in the cell whose
 * corners all allow at least H, from below the bed up to H. The rest of the cell stays solid, as
 * columns with vertical sides that the ceiling also rests on. Heights are lowered by `lowerBy` (the
 * terrain mesh simplification tolerance) so the roof never comes out thinner than the wall.
 */
export function flatCeilingCavity(
  wasm: ManifoldToplevel, g: HeightGrid, min: Vec2, max: Vec2, cell: number, lowerBy = 0, minHeight = 1,
): Manifold | null {
  const c = g.cell;
  const parts: Manifold[] = [];
  const node = (i: number, j: number) => g.h[j * g.nx + i];
  for (let cx = Math.floor(min[0] / cell); cx * cell < max[0]; cx++) {
    for (let cy = Math.floor(min[1] / cell); cy * cell < max[1]; cy++) {
      const rx0 = Math.max(cx * cell, min[0]), rx1 = Math.min((cx + 1) * cell, max[0]);
      const ry0 = Math.max(cy * cell, min[1]), ry1 = Math.min((cy + 1) * cell, max[1]);
      if (rx1 - rx0 < 0.5 || ry1 - ry0 < 0.5) continue;
      // grid squares overlapping the cell, each with the lowest height its corners allow
      const si0 = Math.max(0, Math.floor((rx0 - g.x0) / c)), si1 = Math.min(g.nx - 2, Math.ceil((rx1 - g.x0) / c) - 1);
      const sj0 = Math.max(0, Math.floor((ry0 - g.y0) / c)), sj1 = Math.min(g.ny - 2, Math.ceil((ry1 - g.y0) / c) - 1);
      const sq: { x0: number; y0: number; x1: number; y1: number; m: number; a: number }[] = [];
      for (let j = sj0; j <= sj1; j++) for (let i = si0; i <= si1; i++) {
        const m = Math.min(node(i, j), node(i + 1, j), node(i, j + 1), node(i + 1, j + 1)) - lowerBy;
        if (m < minHeight) continue;
        const x0 = Math.max(rx0, g.x0 + i * c), x1 = Math.min(rx1, g.x0 + (i + 1) * c);
        const y0 = Math.max(ry0, g.y0 + j * c), y1 = Math.min(ry1, g.y0 + (j + 1) * c);
        if (x1 - x0 < 1e-6 || y1 - y0 < 1e-6) continue;
        sq.push({ x0, y0, x1, y1, m, a: (x1 - x0) * (y1 - y0) });
      }
      if (!sq.length) continue;
      // the height that hollows out the most: H × the area of squares allowing at least H
      sq.sort((p, q) => q.m - p.m);
      let area = 0, best = 0, H = 0;
      for (let k = 0; k < sq.length; k++) {
        area += sq[k].a;
        if (k + 1 < sq.length && sq[k + 1].m === sq[k].m) continue;
        const v = sq[k].m * area;
        if (v > best) { best = v; H = sq[k].m; }
      }
      const rects: Vec2[][] = sq.filter((s) => s.m >= H).map((s) => [[s.x0, s.y0], [s.x1, s.y0], [s.x1, s.y1], [s.x0, s.y1]]);
      const cs = new wasm.CrossSection(rects, 'Positive');
      parts.push(extrudeBetween(cs, -1, H));
      cs.delete();
    }
  }
  if (!parts.length) return null;
  const out = wasm.Manifold.union(parts);
  for (const p of parts) p.delete();
  return out;
}
