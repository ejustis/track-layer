import type { ManifoldToplevel, Manifold, CrossSection } from 'manifold-3d';
import type { HeightGrid } from '../terrain/heightgrid';
import type { Vec2 } from '../core';

/** Plain triangle mesh that can be posted between workers. */
export interface TriMesh { positions: Float32Array; indices: Uint32Array }

/**
 * Watertight solid under a height-grid block: top follows the heights, bottom is flat at zBottom.
 * Columns i0..i1 and rows j0..j1 inclusive (needs at least 3 columns and 2 rows).
 */
export function heightfieldSolid(
  wasm: ManifoldToplevel, g: HeightGrid, i0: number, i1: number, j0: number, j1: number,
  zBottom = 0, heights: Float32Array = g.h,
): Manifold {
  i0 = Math.max(0, i0); j0 = Math.max(0, j0); i1 = Math.min(g.nx - 1, i1); j1 = Math.min(g.ny - 1, j1);
  if (i1 - i0 < 2) { if (i1 < g.nx - 1) i1++; else i0--; }
  if (j1 - j0 < 1) { if (j1 < g.ny - 1) j1++; else j0--; }
  const nc = i1 - i0 + 1, nr = j1 - j0 + 1;
  const nTop = nc * nr;
  const minTop = zBottom + 0.2;
  // bottom boundary vertices
  const bIndex = new Map<number, number>();
  const boundary: [number, number][] = [];
  for (let i = i0; i <= i1; i++) boundary.push([i, j0]);
  for (let j = j0 + 1; j <= j1; j++) boundary.push([i1, j]);
  for (let i = i1 - 1; i >= i0; i--) boundary.push([i, j1]);
  for (let j = j1 - 1; j > j0; j--) boundary.push([i0, j]);
  const pos = new Float32Array((nTop + boundary.length) * 3);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const k = (j - j0) * nc + (i - i0);
    pos[k * 3] = g.x0 + i * g.cell; pos[k * 3 + 1] = g.y0 + j * g.cell;
    pos[k * 3 + 2] = Math.max(minTop, heights[j * g.nx + i]);
  }
  boundary.forEach(([i, j], n) => {
    const k = nTop + n;
    bIndex.set(j * g.nx + i, k);
    pos[k * 3] = g.x0 + i * g.cell; pos[k * 3 + 1] = g.y0 + j * g.cell; pos[k * 3 + 2] = zBottom;
  });
  const T = (i: number, j: number) => (j - j0) * nc + (i - i0);
  const B = (i: number, j: number) => bIndex.get(j * g.nx + i)!;
  const tris: number[] = [];
  // top
  for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) {
    const a = T(i, j), b = T(i + 1, j), c = T(i + 1, j + 1), d = T(i, j + 1);
    tris.push(a, b, c, a, c, d);
  }
  // walls, walking the boundary CCW
  for (let n = 0; n < boundary.length; n++) {
    const [pi, pj] = boundary[n], [qi, qj] = boundary[(n + 1) % boundary.length];
    const p = T(pi, pj), q = T(qi, qj), pb = B(pi, pj), qb = B(qi, qj);
    tris.push(pb, qb, q, pb, q, p);
  }
  // bottom (fan + strip + fan, all reversed so the normal points down)
  const bot: number[] = [];
  const b1 = B(i0 + 1, j0);
  for (let j = j0; j < j1; j++) bot.push(b1, B(i0, j + 1), B(i0, j));
  bot.push(b1, B(i0 + 1, j1), B(i0, j1));
  for (let i = i0 + 1; i <= i1 - 2; i++) bot.push(B(i, j0), B(i + 1, j0), B(i + 1, j1), B(i, j0), B(i + 1, j1), B(i, j1));
  const tn = B(i1 - 1, j1);
  bot.push(B(i1 - 1, j0), B(i1, j0), tn);
  for (let j = j0; j < j1; j++) bot.push(tn, B(i1, j), B(i1, j + 1));
  for (let k = 0; k < bot.length; k += 3) tris.push(bot[k], bot[k + 2], bot[k + 1]);
  const mesh = new wasm.Mesh({ numProp: 3, vertProperties: pos, triVerts: new Uint32Array(tris) });
  const m = new wasm.Manifold(mesh);
  return m;
}

/** 2D strip of half-width hw along polylines (union of rectangles and joint discs). */
export function corridor(wasm: ManifoldToplevel, lines: Vec2[][], hw: number, jointSegs = 12): CrossSection {
  const polys: Vec2[][] = [];
  for (const line of lines) {
    for (let k = 0; k + 1 < line.length; k++) {
      const [ax, ay] = line[k], [bx, by] = line[k + 1];
      const L = Math.hypot(bx - ax, by - ay);
      if (L < 1e-6) continue;
      const ux = (bx - ax) / L, uy = (by - ay) / L, nx = -uy * hw, ny = ux * hw;
      const e = 0.02;
      const sx = ax - ux * e, sy = ay - uy * e, ex = bx + ux * e, ey = by + uy * e;
      polys.push([[sx - nx, sy - ny], [ex - nx, ey - ny], [ex + nx, ey + ny], [sx + nx, sy + ny]]);
    }
    for (let k = 1; k + 1 < line.length; k++) polys.push(disc(line[k], hw, jointSegs));
  }
  if (!polys.length) return new wasm.CrossSection([[]], 'Positive'); // (an empty list of polygons isn't accepted; an empty polygon is)
  return new wasm.CrossSection(polys, 'Positive');
}

export function disc(c: Vec2, r: number, n = 24): Vec2[] {
  const out: Vec2[] = [];
  for (let k = 0; k < n; k++) { const a = (2 * Math.PI * k) / n; out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]); }
  return out;
}

export function extrudeBetween(cs: CrossSection, z0: number, z1: number): Manifold {
  return cs.extrude(Math.max(1e-3, z1 - z0)).translate([0, 0, z0]);
}

export function toTriMesh(m: Manifold): TriMesh {
  const mesh = m.getMesh();
  const np = mesh.numProp;
  const nv = mesh.vertProperties.length / np;
  const positions = new Float32Array(nv * 3);
  for (let v = 0; v < nv; v++) {
    positions[v * 3] = mesh.vertProperties[v * np];
    positions[v * 3 + 1] = mesh.vertProperties[v * np + 1];
    positions[v * 3 + 2] = mesh.vertProperties[v * np + 2];
  }
  return { positions, indices: new Uint32Array(mesh.triVerts) };
}

/** Weld vertices within tol and drop degenerate triangles. */
export function weld(tm: TriMesh, tol = 1e-4): TriMesh {
  const map = new Map<string, number>();
  const remap = new Uint32Array(tm.positions.length / 3);
  const pos: number[] = [];
  for (let v = 0; v < remap.length; v++) {
    const x = tm.positions[v * 3], y = tm.positions[v * 3 + 1], z = tm.positions[v * 3 + 2];
    const key = `${Math.round(x / tol)},${Math.round(y / tol)},${Math.round(z / tol)}`;
    let idx = map.get(key);
    if (idx === undefined) { idx = pos.length / 3; pos.push(x, y, z); map.set(key, idx); }
    remap[v] = idx;
  }
  const idx: number[] = [];
  for (let t = 0; t < tm.indices.length; t += 3) {
    const a = remap[tm.indices[t]], b = remap[tm.indices[t + 1]], c = remap[tm.indices[t + 2]];
    if (a !== b && b !== c && a !== c) idx.push(a, b, c);
  }
  return { positions: new Float32Array(pos), indices: new Uint32Array(idx) };
}

export interface ImportResult { manifold: Manifold; repaired: boolean; hull: boolean; message?: string }

/** Turn an imported mesh into a solid, repairing it if needed; falls back to the convex hull if allowed. */
export function manifoldFromTriMesh(wasm: ManifoldToplevel, tm: TriMesh, allowHull = false): ImportResult {
  const tryMake = (t: TriMesh) => {
    const mesh = new wasm.Mesh({ numProp: 3, vertProperties: t.positions, triVerts: t.indices });
    mesh.merge();
    const m = new wasm.Manifold(mesh);
    return m;
  };
  try { const m = tryMake(tm); if (m.status() === 'NoError' && !m.isEmpty()) return { manifold: m, repaired: false, hull: false }; } catch { /* fall through */ }
  for (const tol of [1e-4, 1e-3, 1e-2]) {
    try {
      const m = tryMake(weld(tm, tol));
      if (m.status() === 'NoError' && !m.isEmpty()) return { manifold: m, repaired: true, hull: false, message: `Welded vertices within ${tol} mm` };
    } catch { /* next */ }
  }
  if (allowHull) {
    const pts: [number, number, number][] = [];
    for (let v = 0; v < tm.positions.length; v += 3) pts.push([tm.positions[v], tm.positions[v + 1], tm.positions[v + 2]]);
    return { manifold: wasm.Manifold.hull(pts), repaired: true, hull: true, message: 'Mesh is not watertight; using its convex hull' };
  }
  throw new Error('This model is not watertight and could not be repaired. Repair it in your slicer or mesh tool, or allow the convex-hull fallback.');
}

export function boundsOf(tm: TriMesh) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < tm.positions.length; v += 3) for (let a = 0; a < 3; a++) {
    const x = tm.positions[v + a];
    if (x < min[a]) min[a] = x; if (x > max[a]) max[a] = x;
  }
  return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}

/**
 * Watertight solid under a height-grid block, with an adaptive top surface: a right-triangulated
 * irregular network (RTIN, as in Mapbox's Martini) keeps only the vertices needed to stay within
 * `tol` mm vertically of the grid. Flat track beds and planar banks collapse to a few triangles.
 * The block is padded to a (2^k + 1)-square by repeating edge values; the caller clips to the tile.
 * `lowerBy` drops every height first (used for cavities so simplification never thins the roof).
 */
export function heightfieldSolidAdaptive(
  wasm: ManifoldToplevel, g: HeightGrid, i0: number, i1: number, j0: number, j1: number,
  zBottom = 0, heights: Float32Array = g.h, tol = 0.1, lowerBy = 0,
): Manifold {
  const span = Math.max(i1 - i0, j1 - j0, 2);
  let tile = 2; while (tile < span) tile *= 2;
  const size = tile + 1;
  const minTop = zBottom + 0.2;
  const hgt = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const gj = Math.min(g.ny - 1, Math.max(0, j0 + y));
    for (let x = 0; x < size; x++) {
      const gi = Math.min(g.nx - 1, Math.max(0, i0 + x));
      hgt[y * size + x] = Math.max(minTop, heights[gj * g.nx + gi] - lowerBy);
    }
  }
  // errors, bottom-up over the implicit binary triangle tree
  const errors = new Float32Array(size * size);
  const numTriangles = tile * tile * 2 - 2;
  const numParents = numTriangles - tile * tile;
  for (let i = numTriangles - 1; i >= 0; i--) {
    let id = i + 2;
    let ax = 0, ay = 0, bx = 0, by = 0, cx = 0, cy = 0;
    if (id & 1) { bx = by = cx = tile; } else { ax = ay = cy = tile; }
    while ((id >>= 1) > 1) {
      const mx = (ax + bx) >> 1, my = (ay + by) >> 1;
      if (id & 1) { bx = ax; by = ay; ax = cx; ay = cy; } else { ax = bx; ay = by; bx = cx; by = cy; }
      cx = mx; cy = my;
    }
    const mid = ((ay + by) >> 1) * size + ((ax + bx) >> 1);
    const err = Math.abs((hgt[ay * size + ax] + hgt[by * size + bx]) / 2 - hgt[mid]);
    if (i >= numParents) errors[mid] = Math.max(errors[mid], err);
    else {
      const l = ((ay + cy) >> 1) * size + ((ax + cx) >> 1), r = ((by + cy) >> 1) * size + ((bx + cx) >> 1);
      errors[mid] = Math.max(errors[mid], err, errors[l], errors[r]);
    }
  }
  // extract
  const index = new Int32Array(size * size).fill(-1);
  const pos: number[] = [];
  const tris: number[] = [];
  const vert = (x: number, y: number) => {
    const k = y * size + x;
    if (index[k] < 0) { index[k] = pos.length / 3; pos.push(g.x0 + (i0 + x) * g.cell, g.y0 + (j0 + y) * g.cell, hgt[k]); }
    return index[k];
  };
  const emit = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => {
    const a = vert(ax, ay), b = vert(bx, by), c = vert(cx, cy);
    // keep the top surface facing up
    if ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax) > 0) tris.push(a, b, c); else tris.push(a, c, b);
  };
  const walk = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => {
    const mx = (ax + bx) >> 1, my = (ay + by) >> 1;
    if (Math.abs(ax - cx) + Math.abs(ay - cy) > 1 && errors[my * size + mx] > tol) {
      walk(cx, cy, ax, ay, mx, my);
      walk(bx, by, cx, cy, mx, my);
    } else emit(ax, ay, bx, by, cx, cy);
  };
  walk(0, 0, tile, tile, tile, 0);
  walk(tile, tile, 0, 0, 0, tile);
  const nTop = pos.length / 3;
  // walls under every border edge, and a bottom fanned from a centre vertex
  const bottomOf = new Map<number, number>();
  const bot = (v: number) => {
    let b = bottomOf.get(v);
    if (b === undefined) { b = pos.length / 3; pos.push(pos[v * 3], pos[v * 3 + 1], zBottom); bottomOf.set(v, b); }
    return b;
  };
  const centre = pos.length / 3;
  pos.push(g.x0 + (i0 + tile / 2) * g.cell, g.y0 + (j0 + tile / 2) * g.cell, zBottom);
  const onBorder = (v: number) => {
    const x = Math.round((pos[v * 3] - g.x0) / g.cell) - i0, y = Math.round((pos[v * 3 + 1] - g.y0) / g.cell) - j0;
    return { x, y };
  };
  const nTopTris = tris.length;
  for (let t = 0; t < nTopTris; t += 3) {
    for (let e = 0; e < 3; e++) {
      const p = tris[t + e], q = tris[t + ((e + 1) % 3)];
      if (p >= nTop || q >= nTop) continue;
      const P = onBorder(p), Q = onBorder(q);
      const border = (P.x === 0 && Q.x === 0) || (P.x === tile && Q.x === tile) || (P.y === 0 && Q.y === 0) || (P.y === tile && Q.y === tile);
      if (!border) continue;
      const pb = bot(p), qb = bot(q);
      tris.push(pb, qb, q, pb, q, p, centre, qb, pb);
    }
  }
  const mesh = new wasm.Mesh({ numProp: 3, vertProperties: new Float32Array(pos), triVerts: new Uint32Array(tris) });
  return new wasm.Manifold(mesh);
}
