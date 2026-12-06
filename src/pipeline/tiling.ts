import { Polygon, Vec2, bbox, pointInRings } from '../core';
import type { ManifoldToplevel } from 'manifold-3d';

export interface Printer { bedX: number; bedY: number; maxZ: number; margin: number; /** nozzle diameter (mm) */ nozzle?: number }

export interface AvoidPoint { p: Vec2; r: number; w: number; why: string }

export interface Tile {
  id: string;            // A1 = west-most column, south-most row
  cells: [number, number][];
  rings: Polygon[];      // footprint clipped to the board
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

export interface Seam {
  a: string; b: string;           // tile ids; a is west/south of b
  axis: 'x' | 'y';                // 'x' = seam line at constant x (vertical in plan)
  at: number;                     // the constant coordinate
  from: number; to: number;       // extent along the other axis (inside the board)
}

export interface Tiling { xs: number[]; ys: number[]; tiles: Tile[]; seams: Seam[]; warnings: string[] }

export const colName = (c: number) => (c < 26 ? String.fromCharCode(65 + c) : String.fromCharCode(64 + Math.floor(c / 26)) + String.fromCharCode(65 + (c % 26)));

/** Place cut lines along one axis: each span <= usable, positions chosen to minimise feature cost. */
export function placeCuts(min: number, max: number, usable: number, cost: (v: number) => number): number[] {
  const W = max - min;
  const n = Math.max(1, Math.ceil(W / usable - 1e-9));
  const cuts = [min];
  for (let k = 1; k < n; k++) {
    const prev = cuts[k - 1];
    const lo = Math.max(prev + Math.min(usable, W / n) * 0.5, max - (n - k) * usable);
    const hi = Math.min(prev + usable, max - (n - k) * 30);
    const ideal = min + (W * k) / n;
    let best = ideal, bc = Infinity;
    for (let v = lo; v <= hi + 1e-9; v += 1) {
      const c = cost(v) + Math.abs(v - ideal) * 0.002; // slight preference for even tiles
      if (c < bc) { bc = c; best = v; }
    }
    cuts.push(Math.round(best * 10) / 10);
  }
  cuts.push(max);
  return cuts;
}

export function axisCost(avoid: AvoidPoint[], axis: 0 | 1) {
  return (v: number) => {
    let c = 0;
    for (const a of avoid) {
      const d = Math.abs(a.p[axis] - v);
      if (d < a.r) c += a.w * (1 - d / a.r);
    }
    return c;
  };
}

export function computeTiling(
  wasm: ManifoldToplevel, board: Polygon[], printer: Printer, jointExtra: number, avoid: AvoidPoint[],
  opts: { sliverFraction?: number; minSliver?: number } = {},
): Tiling {
  const warnings: string[] = [];
  const bb = bbox(board[0]);
  const ux = printer.bedX - 2 * printer.margin - 2 * jointExtra;
  const uy = printer.bedY - 2 * printer.margin - 2 * jointExtra;
  if (ux < 50 || uy < 50) throw new Error('Printer bed is too small after margins and joints');
  const xs = placeCuts(bb.minX, bb.maxX, ux, axisCost(avoid, 0));
  const ys = placeCuts(bb.minY, bb.maxY, uy, axisCost(avoid, 1));
  const nc = xs.length - 1, nr = ys.length - 1;
  const boardCS = new wasm.CrossSection(board, 'EvenOdd');
  const cellCS: (InstanceType<ManifoldToplevel['CrossSection']> | null)[][] = [];
  const cellArea: number[][] = [];
  for (let c = 0; c < nc; c++) {
    cellCS.push([]); cellArea.push([]);
    for (let r = 0; r < nr; r++) {
      const rect = wasm.CrossSection.square([xs[c + 1] - xs[c], ys[r + 1] - ys[r]]).translate([xs[c], ys[r]]);
      const clip = rect.intersect(boardCS);
      rect.delete();
      const a = clip.area();
      if (a < 1) { clip.delete(); cellCS[c].push(null); cellArea[c].push(0); }
      else { cellCS[c].push(clip); cellArea[c].push(a); }
    }
  }
  // owners: each cell starts as its own tile; slivers merge into a neighbour if the result still fits the bed
  const owner: number[][] = xs.slice(0, -1).map((_, c) => ys.slice(0, -1).map((__, r) => (cellCS[c][r] ? c * nr + r : -1)));
  const sliverFraction = opts.sliverFraction ?? 0.2, minSliver = opts.minSliver ?? 30;
  const groupCells = (o: number) => {
    const cells: [number, number][] = [];
    for (let c = 0; c < nc; c++) for (let r = 0; r < nr; r++) if (owner[c][r] === o) cells.push([c, r]);
    return cells;
  };
  const groupBounds = (cells: [number, number][]) => {
    const pts: Vec2[] = [];
    for (const [c, r] of cells) for (const ring of cellCS[c][r]!.toPolygons()) for (const p of ring) pts.push([p[0], p[1]]);
    return bbox(pts);
  };
  for (let c = 0; c < nc; c++) for (let r = 0; r < nr; r++) {
    const cs = cellCS[c][r];
    if (!cs) continue;
    const full = (xs[c + 1] - xs[c]) * (ys[r + 1] - ys[r]);
    const b = cs.bounds();
    const thin = Math.min(b.max[0] - b.min[0], b.max[1] - b.min[1]) < minSliver;
    if (cellArea[c][r] >= sliverFraction * full && !thin) continue;
    const nbrs: [number, number][] = [[c - 1, r], [c + 1, r], [c, r - 1], [c, r + 1]];
    let merged = false;
    for (const [nc2, nr2] of nbrs.sort((p, q) => sharedLen(p) - sharedLen(q)).reverse()) {
      if (nc2 < 0 || nr2 < 0 || nc2 >= nc || nr2 >= nr || owner[nc2][nr2] < 0 || owner[nc2][nr2] === owner[c][r]) continue;
      const target = owner[nc2][nr2];
      const cells = [...groupCells(target), ...groupCells(owner[c][r])];
      const gb = groupBounds(cells);
      if (gb.maxX - gb.minX <= ux + 1e-6 && gb.maxY - gb.minY <= uy + 1e-6) {
        const old = owner[c][r];
        for (let a = 0; a < nc; a++) for (let q = 0; q < nr; q++) if (owner[a][q] === old) owner[a][q] = target;
        merged = true; break;
      }
    }
    if (!merged && thin) warnings.push(`Tile ${colName(c)}${r + 1} is a thin sliver (${Math.round(Math.min(b.max[0] - b.min[0], b.max[1] - b.min[1]))} mm) and could not be merged`);
    function sharedLen([a, q]: [number, number]): number { return a !== c ? ys[r + 1] - ys[r] : (q >= 0 ? xs[c + 1] - xs[c] : 0); }
  }
  // build tiles
  const groups = new Map<number, [number, number][]>();
  for (let c = 0; c < nc; c++) for (let r = 0; r < nr; r++) if (owner[c][r] >= 0) {
    const g = groups.get(owner[c][r]) ?? []; g.push([c, r]); groups.set(owner[c][r], g);
  }
  const tiles: Tile[] = [];
  const idOf = new Map<number, string>();
  for (const [o, cells] of groups) {
    cells.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const [c0, r0] = cells[0];
    const id = `${colName(c0)}${r0 + 1}`;
    idOf.set(o, id);
    const cs = wasm.CrossSection.union(cells.map(([c, r]) => cellCS[c][r]!));
    const rings = cs.toPolygons().map((ring) => ring.map((p) => [p[0], p[1]] as Vec2));
    cs.delete();
    tiles.push({ id, cells, rings, bounds: bbox(rings.flat()) });
  }
  for (const col of cellCS) for (const cs of col) cs?.delete();
  boardCS.delete();
  // seams
  const seams: Seam[] = [];
  const inside = (p: Vec2) => pointInRings(p, board);
  const intervals = (fixed: number, axis: 'x' | 'y', from: number, to: number) => {
    const out: [number, number][] = [];
    let start: number | null = null;
    const step = 1;
    for (let v = from; v <= to + 1e-9; v += step) {
      const p: Vec2 = axis === 'x' ? [fixed, v] : [v, fixed];
      const ins = inside(p);
      if (ins && start === null) start = v;
      if ((!ins || v + step > to + 1e-9) && start !== null) { out.push([start, ins ? to : v - step]); start = null; }
    }
    return out.filter(([a, b]) => b - a > 2);
  };
  for (let c = 0; c < nc; c++) for (let r = 0; r < nr; r++) {
    const o = owner[c][r];
    if (o < 0) continue;
    if (c + 1 < nc && owner[c + 1][r] >= 0 && owner[c + 1][r] !== o) {
      for (const [f, t] of intervals(xs[c + 1], 'x', ys[r], ys[r + 1])) seams.push({ a: idOf.get(o)!, b: idOf.get(owner[c + 1][r])!, axis: 'x', at: xs[c + 1], from: f, to: t });
    }
    if (r + 1 < nr && owner[c][r + 1] >= 0 && owner[c][r + 1] !== o) {
      for (const [f, t] of intervals(ys[r + 1], 'y', xs[c], xs[c + 1])) seams.push({ a: idOf.get(o)!, b: idOf.get(owner[c][r + 1])!, axis: 'y', at: ys[r + 1], from: f, to: t });
    }
  }
  return { xs, ys, tiles: tiles.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true })), seams, warnings };
}
