import { describe, it, expect } from 'vitest';
import { makeGrid } from '../src/terrain/heightgrid';
import { applyAreas } from '../src/scenery/flatten';
import { newArea, Area } from '../src/scenery/areas';
import type { Vec2 } from '../src/core';

/**
 * The sharpest crease (second difference) and the tallest one-cell spike (a cell above or below both
 * neighbours) anywhere on the ground.
 */
function roughness(h: Float32Array, nx: number, ny: number) {
  let crease = 0, spike = 0;
  for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const k = j * nx + i;
    for (const d of [1, nx]) {
      const a = h[k] - h[k - d], b = h[k] - h[k + d];
      crease = Math.max(crease, Math.abs(a + b));
      if (a * b > 0) spike = Math.max(spike, Math.min(Math.abs(a), Math.abs(b)));
    }
  }
  return { crease, spike };
}

describe('banks inside a bend of a climbing road', () => {
  // A road climbing a hillside, bending back on itself: inside the bend the banks of both legs reach
  // the same ground. Choosing one leg's bank per cell (by whose rounded top dipped deepest) stood the
  // ground in stepped ridges there, and in jumps where cut gave way to fill.
  const bends: [string, Vec2[]][] = [
    ['a tight bend', [[60, 80], [240, 80], [280, 130], [240, 180], [60, 180]]],
    ['a hairpin', [[40, 100], [260, 100], [270, 125], [40, 150]]],
  ];
  for (const [name, pts] of bends) for (const slope of [0.05, 0.12, 0.25]) {
    it(`leaves no ridges or steps inside ${name} on a ${slope * 100}% hillside`, () => {
      const g = makeGrid(340, 280, 1);
      for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = 30 + i * slope + 4 * Math.sin(j / 23);
      const r: Area = { ...newArea('r', 'road', pts, 160, 1), curve: true, width: 25 };
      const { crease, spike } = roughness(applyAreas(g, [r], 30, 160, 40).h, g.nx, g.ny);
      // (the old banks: creases up to 4.6 mm and spikes up to 2.1 mm)
      expect(crease).toBeLessThan(2.5);
      expect(spike).toBeLessThan(1.2);
    });
  }
});
