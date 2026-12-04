import type { Vec2 } from '../core';

/** Grid geometry shared by HeightGrid and anything else laid out on the same lattice. */
export interface Lattice { nx: number; ny: number; cell: number; x0: number; y0: number }

const INF = 1e20;

/**
 * 1D squared-distance transform (Felzenszwalb & Huttenlocher, "Distance Transforms of Sampled
 * Functions"): d[q] = min_p (q - p)² + f[p], via the lower envelope of parabolas. O(n).
 */
function dt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  // build the envelope from finite samples only
  let k = -1;
  for (let q = 0; q < n; q++) {
    if (f[q] >= INF) continue;
    if (k < 0) { k = 0; v[0] = q; z[0] = -INF; z[1] = INF; continue; }
    let s: number;
    for (;;) {
      const p = v[k];
      s = (f[q] + q * q - (f[p] + p * p)) / (2 * q - 2 * p);
      if (s <= z[k]) k--; else break; // z[0] = -INF, so k never drops below 0
    }
    k++; v[k] = q; z[k] = s; z[k + 1] = INF;
  }
  if (k < 0) { for (let q = 0; q < n; q++) d[q] = INF; return; }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const p = v[k];
    d[q] = (q - p) * (q - p) + f[p];
  }
}

/** Exact Euclidean distance (in cells) from every cell to the nearest seed cell. O(cells). */
export function edt(nx: number, ny: number, seeds: Uint8Array): Float32Array {
  const n = Math.max(nx, ny);
  const f = new Float64Array(n), d = new Float64Array(n), z = new Float64Array(n + 1);
  const v = new Int32Array(n);
  const tmp = new Float64Array(nx * ny);
  // columns
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) f[j] = seeds[j * nx + i] ? 0 : INF;
    dt1d(f, ny, d, v, z);
    for (let j = 0; j < ny; j++) tmp[j * nx + i] = d[j];
  }
  // rows
  const out = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) f[i] = tmp[j * nx + i];
    dt1d(f, nx, d, v, z);
    for (let i = 0; i < nx; i++) out[j * nx + i] = d[i] >= INF / 2 ? Infinity : Math.sqrt(d[i]);
  }
  return out;
}

/** Mark the cells under polylines (sampled every half cell) and points. */
export function rasterSeeds(g: Lattice, lines: Vec2[][], points: Vec2[] = []): Uint8Array {
  const seeds = new Uint8Array(g.nx * g.ny);
  const mark = (x: number, y: number) => {
    const i = Math.round((x - g.x0) / g.cell), j = Math.round((y - g.y0) / g.cell);
    if (i >= 0 && j >= 0 && i < g.nx && j < g.ny) seeds[j * g.nx + i] = 1;
  };
  for (const line of lines) {
    if (line.length === 1) mark(line[0][0], line[0][1]);
    for (let k = 0; k + 1 < line.length; k++) {
      const [a, b] = [line[k], line[k + 1]];
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (g.cell / 2)));
      for (let s = 0; s <= n; s++) mark(a[0] + ((b[0] - a[0]) * s) / n, a[1] + ((b[1] - a[1]) * s) / n);
    }
  }
  for (const p of points) mark(p[0], p[1]);
  return seeds;
}

/**
 * Distance in mm from every grid node to the nearest polyline or point. Exact to within the
 * rasterisation (about 0.7 of a cell). Beyond `maxDist` the value is Infinity.
 */
export function distanceField(g: Lattice, lines: Vec2[][], points: Vec2[] = [], maxDist = Infinity): Float32Array {
  const d = edt(g.nx, g.ny, rasterSeeds(g, lines, points));
  for (let k = 0; k < d.length; k++) { const v = d[k] * g.cell; d[k] = v > maxDist ? Infinity : v; }
  return d;
}

/** Like dt1d, but also records which sample each output came from (arg[q] = p). */
function dt1dArg(f: Float64Array, n: number, d: Float64Array, arg: Int32Array, v: Int32Array, z: Float64Array): void {
  let k = -1;
  for (let q = 0; q < n; q++) {
    if (f[q] >= INF) continue;
    if (k < 0) { k = 0; v[0] = q; z[0] = -INF; z[1] = INF; continue; }
    let s: number;
    for (;;) {
      const p = v[k];
      s = (f[q] + q * q - (f[p] + p * p)) / (2 * q - 2 * p);
      if (s <= z[k]) k--; else break;
    }
    k++; v[k] = q; z[k] = s; z[k + 1] = INF;
  }
  if (k < 0) { for (let q = 0; q < n; q++) { d[q] = INF; arg[q] = -1; } return; }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const p = v[k];
    d[q] = (q - p) * (q - p) + f[p];
    arg[q] = p;
  }
}

/**
 * Nearest seed for every cell: `seed[k]` is a value index (or -1 for no seed). Returns the distance in
 * cells and the value index of the nearest seed (-1 where there are none). Exact, O(cells).
 */
export function nearestSeed(nx: number, ny: number, seed: Int32Array): { dist: Float32Array; idx: Int32Array } {
  const n = Math.max(nx, ny);
  const f = new Float64Array(n), d = new Float64Array(n), z = new Float64Array(n + 1);
  const v = new Int32Array(n), arg = new Int32Array(n);
  const tmp = new Float64Array(nx * ny), rowOf = new Int32Array(nx * ny);
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) f[j] = seed[j * nx + i] >= 0 ? 0 : INF;
    dt1dArg(f, ny, d, arg, v, z);
    for (let j = 0; j < ny; j++) { tmp[j * nx + i] = d[j]; rowOf[j * nx + i] = arg[j]; }
  }
  const dist = new Float32Array(nx * ny), idx = new Int32Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) f[i] = tmp[j * nx + i];
    dt1dArg(f, nx, d, arg, v, z);
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (d[i] >= INF / 2 || arg[i] < 0) { dist[k] = Infinity; idx[k] = -1; continue; }
      const col = arg[i], row = rowOf[j * nx + col];
      dist[k] = Math.sqrt(d[i]);
      idx[k] = row >= 0 ? seed[row * nx + col] : -1;
    }
  }
  return { dist, idx };
}
