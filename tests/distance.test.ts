import { describe, it, expect } from 'vitest';
import { edt, distanceField } from '../src/terrain/distance';
import { rng } from '../src/core';

describe('distance transform', () => {
  it('matches brute force on random seeds', () => {
    const r = rng(5);
    for (const [nx, ny] of [[40, 30], [1, 17], [23, 1], [64, 64]]) {
      const seeds = new Uint8Array(nx * ny);
      const pts: [number, number][] = [];
      for (let k = 0; k < 8; k++) { const i = Math.floor(r() * nx), j = Math.floor(r() * ny); seeds[j * nx + i] = 1; pts.push([i, j]); }
      const d = edt(nx, ny, seeds);
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const b = Math.min(...pts.map(([a, c]) => Math.hypot(a - i, c - j)));
        expect(d[j * nx + i]).toBeCloseTo(b, 5);
      }
    }
  });
  it('is Infinity with no seeds', () => {
    expect(edt(5, 4, new Uint8Array(20))[7]).toBe(Infinity);
  });
  it('measures from polylines in mm', () => {
    const g = { nx: 101, ny: 51, cell: 2, x0: 0, y0: 0 };
    const d = distanceField(g, [[[0, 50], [200, 50]]]);
    expect(d[25 * g.nx + 50]).toBeCloseTo(0);
    expect(d[0 * g.nx + 50]).toBeCloseTo(50, 0);
    expect(distanceField(g, [[[0, 50], [200, 50]]], [], 30)[0]).toBe(Infinity);
  });
});
