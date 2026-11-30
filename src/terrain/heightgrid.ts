import { clamp } from '../core';

/** Regular height grid. Cell (i, j) is at x = x0 + i*cell, y = y0 + j*cell. Heights in mm above the board. */
export interface HeightGrid {
  nx: number; ny: number;
  cell: number;
  x0: number; y0: number;
  h: Float32Array; // row-major, index j*nx + i
}

export function makeGrid(width: number, length: number, cell: number, x0 = 0, y0 = 0, fill = 0): HeightGrid {
  const nx = Math.max(2, Math.ceil(width / cell) + 1), ny = Math.max(2, Math.ceil(length / cell) + 1);
  const h = new Float32Array(nx * ny);
  h.fill(fill);
  return { nx, ny, cell, x0, y0, h };
}

export function cloneGrid(g: HeightGrid): HeightGrid {
  return { ...g, h: new Float32Array(g.h) };
}

/** Bilinear sample at world (x, y), clamped to the grid. */
export function sample(g: HeightGrid, x: number, y: number): number {
  const fx = clamp((x - g.x0) / g.cell, 0, g.nx - 1), fy = clamp((y - g.y0) / g.cell, 0, g.ny - 1);
  const i = Math.min(Math.floor(fx), g.nx - 2), j = Math.min(Math.floor(fy), g.ny - 2);
  const tx = fx - i, ty = fy - j;
  const a = g.h[j * g.nx + i], b = g.h[j * g.nx + i + 1], c = g.h[(j + 1) * g.nx + i], d = g.h[(j + 1) * g.nx + i + 1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

export function gridRange(g: HeightGrid): { min: number; max: number } {
  let min = Infinity, max = -Infinity;
  for (const v of g.h) { if (v < min) min = v; if (v > max) max = v; }
  return { min, max };
}

/** Slope angle (deg) at (x, y) by central differences. */
export function slopeAt(g: HeightGrid, x: number, y: number): number {
  const e = g.cell;
  const dx = (sample(g, x + e, y) - sample(g, x - e, y)) / (2 * e);
  const dy = (sample(g, x, y + e) - sample(g, x, y - e)) / (2 * e);
  return (Math.atan(Math.hypot(dx, dy)) * 180) / Math.PI;
}

export type FitMode = 'stretch' | 'fit' | 'crop';

/**
 * Resample a source image of normalised heights (0..1) onto a grid of the board's size.
 * stretch: fill both axes; fit: keep aspect, whole image visible (pad with 0); crop: keep aspect, fill board.
 */
export function resampleImage(
  src: Float32Array, sw: number, sh: number, width: number, length: number, cell: number, mode: FitMode,
  vertical: number, base: number,
): HeightGrid {
  const g = makeGrid(width, length, cell);
  const ar = sw / sh, br = width / length;
  let sx = sw / width, sy = sh / length, ox = 0, oy = 0;
  if (mode === 'fit') {
    const s = ar > br ? sw / width : sh / length;
    sx = sy = s; ox = (sw - width * s) / 2; oy = (sh - length * s) / 2;
  } else if (mode === 'crop') {
    const s = ar > br ? sh / length : sw / width;
    sx = sy = s; ox = (sw - width * s) / 2; oy = (sh - length * s) / 2;
  }
  for (let j = 0; j < g.ny; j++) {
    for (let i = 0; i < g.nx; i++) {
      // image row 0 is the top (north) edge
      const u = i * cell * sx + ox, v = sh - 1 - (j * cell * sy + oy);
      let val = 0;
      if (u >= -0.5 && u <= sw - 0.5 && v >= -0.5 && v <= sh - 0.5) val = bilinear(src, sw, sh, u, v);
      g.h[j * g.nx + i] = base + val * vertical;
    }
  }
  return g;
}

function bilinear(src: Float32Array, w: number, h: number, u: number, v: number): number {
  u = clamp(u, 0, w - 1); v = clamp(v, 0, h - 1);
  const i = Math.min(Math.floor(u), w - 2 < 0 ? 0 : w - 2), j = Math.min(Math.floor(v), h - 2 < 0 ? 0 : h - 2);
  const tx = w > 1 ? u - i : 0, ty = h > 1 ? v - j : 0;
  const at = (a: number, b: number) => src[Math.min(b, h - 1) * w + Math.min(a, w - 1)];
  return (at(i, j) * (1 - tx) + at(i + 1, j) * tx) * (1 - ty) + (at(i, j + 1) * (1 - tx) + at(i + 1, j + 1) * tx) * ty;
}

/** Normalise raw elevations (e.g. metres from a GeoTIFF) to 0..1, treating nodata as the minimum. */
export function normalise(raw: ArrayLike<number>, nodata?: number): Float32Array {
  let min = Infinity, max = -Infinity;
  for (let k = 0; k < raw.length; k++) {
    const v = raw[k];
    if (v === nodata || !Number.isFinite(v)) continue;
    if (v < min) min = v; if (v > max) max = v;
  }
  const out = new Float32Array(raw.length);
  const span = max - min || 1;
  for (let k = 0; k < raw.length; k++) {
    const v = raw[k];
    out[k] = v === nodata || !Number.isFinite(v) ? 0 : (v - min) / span;
  }
  return out;
}

// ---------- brushes ----------
export type BrushKind = 'raise' | 'lower' | 'smooth' | 'flatten';

export function applyBrush(g: HeightGrid, kind: BrushKind, cx: number, cy: number, radius: number, strength: number, target?: number): void {
  const r = Math.ceil(radius / g.cell);
  const ci = Math.round((cx - g.x0) / g.cell), cj = Math.round((cy - g.y0) / g.cell);
  const i0 = Math.max(0, ci - r), i1 = Math.min(g.nx - 1, ci + r), j0 = Math.max(0, cj - r), j1 = Math.min(g.ny - 1, cj + r);
  // smoothing reads the heights from before this step: copy just the brush window (plus a 1-cell border)
  let win: Float32Array | null = null;
  const wi0 = Math.max(0, i0 - 1), wj0 = Math.max(0, j0 - 1), wi1 = Math.min(g.nx - 1, i1 + 1), wj1 = Math.min(g.ny - 1, j1 + 1);
  const ww = wi1 - wi0 + 1;
  if (kind === 'smooth') {
    win = new Float32Array(ww * (wj1 - wj0 + 1));
    for (let j = wj0; j <= wj1; j++) win.set(g.h.subarray(j * g.nx + wi0, j * g.nx + wi1 + 1), (j - wj0) * ww);
  }
  const flatTo = target ?? sample(g, cx, cy);
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const d = Math.hypot(i - ci, j - cj) * g.cell;
      if (d > radius) continue;
      const w = 0.5 * (1 + Math.cos((Math.PI * d) / radius)) * strength; // cosine falloff
      const k = j * g.nx + i;
      if (kind === 'raise') g.h[k] += w;
      else if (kind === 'lower') g.h[k] = Math.max(0, g.h[k] - w);
      else if (kind === 'flatten') g.h[k] += (flatTo - g.h[k]) * Math.min(1, w);
      else {
        let s = 0, n = 0;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const ii = i + di, jj = j + dj;
          if (ii < wi0 || jj < wj0 || ii > wi1 || jj > wj1) continue;
          s += win![(jj - wj0) * ww + (ii - wi0)]; n++;
        }
        g.h[k] += (s / n - g.h[k]) * Math.min(1, w);
      }
    }
  }
}

/** Grey-scale erosion (min filter) over a disc of radius r (mm). Used to keep roof thickness when hollowing. */
export function erode(g: HeightGrid, r: number): HeightGrid {
  const out = cloneGrid(g);
  const k = Math.ceil(r / g.cell);
  // separable square approximation (fast); conservative for thickness
  const tmp = new Float32Array(g.h.length);
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    let m = Infinity;
    for (let d = -k; d <= k; d++) { const ii = i + d; if (ii >= 0 && ii < g.nx) m = Math.min(m, g.h[j * g.nx + ii]); }
    tmp[j * g.nx + i] = m;
  }
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    let m = Infinity;
    for (let d = -k; d <= k; d++) { const jj = j + d; if (jj >= 0 && jj < g.ny) m = Math.min(m, tmp[jj * g.nx + i]); }
    out.h[j * g.nx + i] = m;
  }
  return out;
}

/**
 * One pass along every row (`horiz`) or column of a W × H array: a running mean or a sliding maximum
 * over a window of ±rad cells, clipped at the edges.
 */
export function linePass(src: Float32Array, dst: Float32Array, W: number, H: number, horiz: boolean, rad: number, op: 'max' | 'mean') {
  const len = horiz ? W : H, lines = horiz ? H : W;
  const at = (line: number, k: number) => (horiz ? line * W + k : k * W + line);
  const buf = new Float32Array(len), q = new Int32Array(len);
  for (let l = 0; l < lines; l++) {
    for (let k = 0; k < len; k++) buf[k] = src[at(l, k)];
    if (op === 'mean') {
      let sum = 0;
      for (let k = 0; k < Math.min(len, rad); k++) sum += buf[k];
      for (let k = 0; k < len; k++) {
        if (k + rad < len) sum += buf[k + rad];
        if (k - rad - 1 >= 0) sum -= buf[k - rad - 1];
        const n = Math.min(len - 1, k + rad) - Math.max(0, k - rad) + 1;
        dst[at(l, k)] = sum / n;
      }
    } else {
      // sliding-window maximum with a monotonic queue
      let h = 0, t = 0, next = 0;
      for (let k = 0; k < len; k++) {
        for (; next <= Math.min(len - 1, k + rad); next++) { while (t > h && buf[q[t - 1]] <= buf[next]) t--; q[t++] = next; }
        while (q[h] < k - rad) h++;
        dst[at(l, k)] = buf[q[h]];
      }
    }
  }
}

/** Ground detail finer than about `radius` mm: the heights less a blurred copy (two box blurs). */
export const DETAIL_RADIUS = 10;
export function groundDetail(g: HeightGrid, radius = DETAIL_RADIUS): Float32Array {
  const r = Math.max(1, Math.round(radius / g.cell));
  const a = new Float32Array(g.h), b = new Float32Array(g.h.length);
  for (let k = 0; k < 2; k++) { linePass(a, b, g.nx, g.ny, true, r, 'mean'); linePass(b, a, g.nx, g.ny, false, r, 'mean'); }
  for (let k = 0; k < a.length; k++) a[k] = g.h[k] - a[k];
  return a;
}
