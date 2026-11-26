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
}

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
  return g;
}
