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

/** 2D gradient noise (Perlin-style) with a seeded permutation table. */
export function makeNoise2(seed: number): (x: number, y: number) => number {
  const r = rng(seed);
  const perm = new Uint8Array(512);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const grad = (h: number, x: number, y: number) => {
    const g = h & 7;
    const u = g < 4 ? x : y, v = g < 4 ? y : x;
    return ((g & 1) ? -u : u) + ((g & 2) ? -2 * v : 2 * v);
  };
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  return (x: number, y: number) => {
    const X = Math.floor(x) & 255, Y = Math.floor(y) & 255;
    x -= Math.floor(x); y -= Math.floor(y);
    const u = fade(x), v = fade(y);
    const a = perm[X] + Y, b = perm[X + 1] + Y;
    const l1 = grad(perm[a], x, y) * (1 - u) + grad(perm[b], x - 1, y) * u;
    const l2 = grad(perm[a + 1], x, y - 1) * (1 - u) + grad(perm[b + 1], x - 1, y - 1) * u;
    return (l1 * (1 - v) + l2 * v) * 0.35; // roughly -1..1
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
