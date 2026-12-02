import { describe, it, expect } from 'vitest';
import { makeGrid, sample } from '../src/terrain/heightgrid';
import { applyAreas, roadProfile } from '../src/scenery/flatten';
import { Area, newArea, primitiveOutline, flattenMode, fixedLevel, insetOf, signedArea, Primitive } from '../src/scenery/areas';

/** A ramp rising 0.1 mm per mm eastwards. */
const ramp = () => { const g = makeGrid(400, 300, 1); for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = 5 + i * g.cell * 0.1; return g; };
const plot = (extra: Partial<Area> = {}): Area => ({ ...newArea('p', 'building', primitiveOutline({ type: 'rect', cx: 200, cy: 150, w: 60, l: 40, rot: 0 }), 160, 1), ...extra });

describe('drawing primitives', () => {
  it('make rectangles and ellipses of the size asked for', () => {
    const r: Primitive = { type: 'rect', cx: 100, cy: 50, w: 60, l: 40, rot: 0 };
    const pts = primitiveOutline(r);
    expect(pts.length).toBe(4);
    expect(Math.abs(signedArea(pts))).toBeCloseTo(2400, 6);
    expect(signedArea(pts)).toBeGreaterThan(0);
    // turned 90°: still the same size, now 40 across and 60 along y
    const t = primitiveOutline({ ...r, rot: 90 });
    const xs = t.map((p) => p[0]), ys = t.map((p) => p[1]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(40, 6);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(60, 6);
    // rounded corners take a little area off each corner: (4 − π) r²
    const rr = primitiveOutline({ ...r, radius: 10 });
    expect(Math.abs(signedArea(rr))).toBeCloseTo(2400 - (4 - Math.PI) * 100, -0.5);
    // a circle of radius 25
    const c = primitiveOutline({ type: 'ellipse', cx: 0, cy: 0, w: 50, l: 50, rot: 0 });
    for (const p of c) expect(Math.hypot(p[0], p[1])).toBeCloseTo(25, 6);
    expect(Math.abs(Math.abs(signedArea(c)) / (Math.PI * 625) - 1)).toBeLessThan(0.01); // (a polygon: a hair under the true circle)
    // the corner radius can't be more than half the short side
    const big = primitiveOutline({ ...r, radius: 100 });
    expect(Math.max(...big.map((p) => p[1])) - Math.min(...big.map((p) => p[1]))).toBeCloseTo(40, 6);
  });
});

describe('flatten to a level or an inset', () => {
  it('defaults: inset for roads and water, level for plots, and level for an older fixed level', () => {
    expect(flattenMode(newArea('r', 'road', [[0, 0], [10, 0]], 160, 1))).toBe('inset');
    expect(flattenMode(newArea('w', 'water', [[0, 0], [10, 0], [10, 10]], 160, 1))).toBe('inset');
    expect(flattenMode(plot())).toBe('level');
    expect(flattenMode({ ...newArea('r', 'road', [[0, 0], [10, 0]], 160, 1), level: 12 })).toBe('level');
    // the mode decides which of level and inset counts
    expect(fixedLevel(plot({ level: 9, flattenMode: 'inset' }))).toBeUndefined();
    expect(insetOf(newArea('w', 'water', [[0, 0], [50, 0], [50, 50], [0, 50]], 160, 1))).toBeGreaterThan(0);
    expect(insetOf({ ...newArea('w', 'water', [[0, 0], [50, 0], [50, 50], [0, 50]], 160, 1), flattenMode: 'level' })).toBe(0);
  });

  it('a plot set to an inset sinks below its level with straight sides', () => {
    const g = ramp();
    const lev = applyAreas(g, [plot()], 20), ins = applyAreas(g, [plot({ flattenMode: 'inset', inset: 4 })], 20);
    expect(sample(ins, 200, 150)).toBeCloseTo(sample(lev, 200, 150) - 4, 4);
    expect(sample(ins, 180, 140)).toBeCloseTo(sample(ins, 220, 160), 4); // level across
    // just outside, the bank leads from the level, not the sunk bed
    expect(sample(ins, 236, 150)).toBeCloseTo(sample(lev, 236, 150), 4);
  });

  it('a road set to a level holds that level; to an inset it follows its grade', () => {
    const g = ramp();
    const r = { ...newArea('r', 'road', [[60, 150], [340, 150]], 160, 1, 1) };
    expect(new Set(roadProfile(g, { ...r, flattenMode: 'level', level: 18 }, 2).z)).toEqual(new Set([18]));
    const graded = roadProfile(g, { ...r, flattenMode: 'inset', level: 18 }, 2).z;
    expect(graded[graded.length - 1] - graded[0]).toBeGreaterThan(10);
  });
});

describe('edges', () => {
  it('smooth edges ease into the ground; hard edges leave it untouched right up to the area', () => {
    const g = ramp();
    const a = plot({ level: 10, flattenMode: 'level' });
    const smooth = applyAreas(g, [a], 20), hard = applyAreas(g, [{ ...a, edge: 'hard' }], 20);
    // inside: the same level both ways
    expect(sample(hard, 200, 150)).toBeCloseTo(10, 4);
    expect(sample(smooth, 200, 150)).toBeCloseTo(10, 4);
    // 3 mm outside the east edge (x = 230): natural ground with a hard edge, a bank with a smooth one
    expect(sample(hard, 233, 150)).toBeCloseTo(sample(g, 233, 150), 6);
    expect(sample(smooth, 233, 150)).toBeLessThan(sample(g, 233, 150) - 1);
    // a hard edge is a step: big change across one cell at the edge
    expect(sample(hard, 231, 150) - sample(hard, 229, 150)).toBeGreaterThan(5);
  });
  it('roads with a hard edge leave the ground beside them alone', () => {
    const g = ramp();
    const r = { ...newArea('r', 'road', [[60, 150], [340, 150]], 160, 1, 1), flattenMode: 'level' as const, level: 10, edge: 'hard' as const };
    const out = applyAreas(g, [r], 20);
    expect(sample(out, 200, 150)).toBeCloseTo(10, 4);
    expect(sample(out, 200, 150 + 25 / 2 + 3)).toBeCloseTo(sample(g, 200, 150 + 25 / 2 + 3), 6);
  });
});
