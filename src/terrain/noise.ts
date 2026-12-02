import { rng, smoothstep } from '../core';
import { HeightGrid, makeGrid } from './heightgrid';

export interface NoiseParams {
  seed: number;
  maxHeight: number;    // mm
  baseHeight: number;   // mm, lowest ground
  scale: number;        // feature size in mm
  octaves: number;
  roughness: number;    // 0..1 persistence
  ridge: number;        // 0..1 blend of ridged noise
  mountainMask: number; // 0..1: 0 = everywhere, 1 = mountains only where the low-frequency mask is high
  /** Desert: 0..1, how much the low ground is flattened into broad basin floors. */
  basin?: number;
  /** Desert: height of the rock strata the slopes erode into as terraces (mm; 0 or unset = none). */
  terrace?: number;
  /** Desert: 0..1, how sharp the terraces are (0 = barely there, 1 = flat treads and steep risers). */
  terraceSharp?: number;
  /** Desert: 0..1, dry washes (arroyos) winding across the low ground: how many and how deep. */
  washes?: number;
}

/** A desert starting point: broad flat basins, stepped rock slopes and dry washes (like northern Arizona). */
export const desertNoise = (seed = 7): NoiseParams => ({
  seed, maxHeight: 28, baseHeight: 10, scale: 520, octaves: 5, roughness: 0.45, ridge: 0.2, mountainMask: 0.55,
  basin: 0.65, terrace: 4, terraceSharp: 0.7, washes: 0.6,
});

export const defaultNoise: NoiseParams = {
  seed: 1, maxHeight: 60, baseHeight: 8, scale: 350, octaves: 5, roughness: 0.5, ridge: 0.3, mountainMask: 0.5,
};

/**
 * 2D gradient noise (Perlin-style) with a seeded permutation table. Gradients come from lookup
 * tables (same values as the original branchy version, so a seed gives the same terrain).
 */
export function makeNoise2(seed: number): (x: number, y: number) => number {
  const r = rng(seed);
  const perm = new Uint8Array(512);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  // gradient for hash h: g = h & 7; g < 4 -> (±1, ±2), else (±2, ±1); bit 0 flips the 1, bit 1 flips the 2
  const GX = new Float64Array(8), GY = new Float64Array(8);
  for (let g = 0; g < 8; g++) {
    const a = g & 1 ? -1 : 1, b = g & 2 ? -2 : 2;
    if (g < 4) { GX[g] = a; GY[g] = b; } else { GX[g] = b; GY[g] = a; }
  }
  return (x: number, y: number) => {
    const fx = Math.floor(x), fy = Math.floor(y);
    const X = fx & 255, Y = fy & 255;
    x -= fx; y -= fy;
    const u = x * x * x * (x * (x * 6 - 15) + 10), v = y * y * y * (y * (y * 6 - 15) + 10);
    const a = perm[X] + Y, b = perm[X + 1] + Y;
    const g00 = perm[a] & 7, g10 = perm[b] & 7, g01 = perm[a + 1] & 7, g11 = perm[b + 1] & 7;
    const n00 = GX[g00] * x + GY[g00] * y;
    const n10 = GX[g10] * (x - 1) + GY[g10] * y;
    const n01 = GX[g01] * x + GY[g01] * (y - 1);
    const n11 = GX[g11] * (x - 1) + GY[g11] * (y - 1);
    const l1 = n00 + (n10 - n00) * u, l2 = n01 + (n11 - n01) * u;
    return (l1 + (l2 - l1) * v) * 0.35; // roughly -1..1
  };
}

export function generateTerrain(width: number, length: number, cell: number, p: NoiseParams): HeightGrid {
  const g = makeGrid(width, length, cell);
  const n = makeNoise2(p.seed), m = makeNoise2(p.seed + 7919);
  const vals = new Float32Array(g.h.length);
  let min = Infinity, max = -Infinity;
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const x = (i * cell) / p.scale, y = (j * cell) / p.scale;
    let amp = 1, freq = 1, s = 0, norm = 0;
    for (let o = 0; o < p.octaves; o++) {
      const v = n(x * freq + o * 17.3, y * freq - o * 9.1);
      const ridged = 1 - Math.abs(v) * 2;
      s += amp * ((1 - p.ridge) * (v * 0.5 + 0.5) + p.ridge * ridged);
      norm += amp; amp *= p.roughness; freq *= 2;
    }
    let h = s / norm;
    const mask = smoothstep(-0.2, 0.5, m(x * 0.35, y * 0.35));
    h *= 1 - p.mountainMask + p.mountainMask * mask;
    vals[j * g.nx + i] = h;
    if (h < min) min = h; if (h > max) max = h;
  }
  const span = max - min || 1;
  for (let k = 0; k < vals.length; k++) g.h[k] = p.baseHeight + ((vals[k] - min) / span) * p.maxHeight;
  if (p.basin || p.terrace || p.washes) desertShape(g, p, (k) => (vals[k] - min) / span);
  return g;
}

/**
 * Desert shaping, on the generated heights: broad flat basin floors (low ground pressed flat), dry
 * washes winding across the basins (narrow flat-bottomed channels, deepest on the lowest ground), and
 * slopes eroded into terraces along the rock strata (flat treads, steep risers). Each is off when its
 * setting is 0 or unset, so other terrain is unchanged.
 */
function desertShape(g: HeightGrid, p: NoiseParams, norm: (k: number) => number) {
  const basin = Math.max(0, Math.min(1, p.basin ?? 0)), band = Math.max(0, p.terrace ?? 0), sharp = Math.max(0, Math.min(1, p.terraceSharp ?? 0.6));
  const washes = Math.max(0, Math.min(1, p.washes ?? 0));
  const wn = makeNoise2(p.seed + 3301), wm = makeNoise2(p.seed + 977);
  const depth = washes * Math.min(4, 0.12 * p.maxHeight + 1), width = 0.025 + 0.035 * washes;
  // a terrace: the fractional part of each band becomes a flat tread then a steep riser
  const riser = 1 - 0.85 * sharp;
  const step = (h: number) => {
    const q = (h - p.baseHeight) / band, fl = Math.floor(q), fr = q - fl;
    const t = Math.max(0, Math.min(1, (fr - (1 - riser)) / riser));
    return p.baseHeight + (fl + t * t * (3 - 2 * t)) * band;
  };
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const k = j * g.nx + i, x = (i * g.cell) / p.scale, y = (j * g.cell) / p.scale;
    // (clamped: float32 rounding can leave the lowest point a hair below 0, and a fractional power of that is NaN)
    let hn = Math.max(0, Math.min(1, norm(k)));
    // basins: low ground pressed towards the floor, high ground kept
    if (basin > 0) hn = Math.pow(hn, 1 + 3 * basin);
    let h = p.baseHeight + hn * p.maxHeight;
    if (band > 0.2) {
      // terraces fade in above the basin floor, so the floor itself stays smooth
      const w = smoothstep(0.04, 0.2, hn);
      h = h + (step(h) - h) * w;
    }
    if (washes > 0) {
      // a wash where a winding noise line crosses zero, kept to the low ground, with a flat sandy bottom
      const v = wn(x * 2.2 + 0.6 * wm(x * 0.7, y * 0.7), y * 2.2);
      const c = 1 - Math.abs(v) / width;
      if (c > 0) {
        const low = 1 - smoothstep(0.05, 0.4, hn);
        h -= depth * low * Math.min(1, c * 2.2) ** 0.6;
      }
    }
    g.h[k] = Math.max(0, h);
  }
}
