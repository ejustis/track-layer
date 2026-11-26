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
  if (!polys.length) return new wasm.CrossSection([], 'Positive');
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
