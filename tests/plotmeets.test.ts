import { describe, it, expect } from 'vitest';
import { makeGrid } from '../src/terrain/heightgrid';
import { applyAreas, plotLevel, RoadGrade } from '../src/scenery/flatten';
import { newArea, primitiveOutline, Area } from '../src/scenery/areas';

/** Ground rising northwards at `grade`. */
function slope(grade: number) {
  const g = makeGrid(500, 400, 1, 0, 0, 10);
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = 10 + grade * j;
  return g;
}
const building = (): Area => ({ ...newArea('b', 'building', primitiveOutline({ type: 'rect', cx: 250, cy: 250, w: 80, l: 60, rot: 0 } as any), 160, 1), curve: undefined, flatten: true } as Area);
const road = (): Area => ({ ...newArea('r', 'road', [[250, 40], [250, 220]], 160, 1, 1), curve: undefined, flatten: true } as Area);
const at = (g: { h: Float32Array; nx: number }, x: number, y: number) => g.h[Math.round(y) * g.nx + Math.round(x)];

describe('roads and paths meet buildings and plots', () => {
  it('a road up to a building arrives at its level: no step at the door, no trench, the rest of the road left alone', () => {
    const g = slope(0.25), b = building(), level = plotLevel(g, b);
    const grades: RoadGrade[] = [];
    const out = applyAreas(g, [road(), b], 30, 160, 40, g, undefined, grades);
    const alone = applyAreas(g, [road()], 30, 160, 40);
    // flush where it meets the building (its south side is at y = 220)
    for (const y of [214, 218, 222, 230]) expect(Math.abs(at(out, 250, y) - level)).toBeLessThan(0.6);
    // no trench: the ground either side of the road by the building is at the road's level
    for (const x of [230, 270]) expect(Math.abs(at(out, x, 216) - at(out, 250, 216))).toBeLessThan(1.5);
    // the far end of the road is as it was without the building (the ramp is limited)
    for (const y of [40, 50, 60]) expect(Math.abs(at(out, 250, y) - at(alone, 250, y))).toBeLessThan(0.5);
    // on ground this steep the short ramp is steeper than the road's grade: flagged
    expect(grades.map((x) => x.id)).toContain('r');
  });
  it('on gentle ground a road ramps to a building within its grade', () => {
    const g = slope(0.06), b = building(), level = plotLevel(g, b);
    const grades: RoadGrade[] = [];
    const out = applyAreas(g, [road(), b], 30, 160, 40, g, undefined, grades);
    expect(Math.abs(at(out, 250, 220) - level)).toBeLessThan(0.6);
    expect(grades).toEqual([]);
  });
  it('a path up to a building from below reaches its level without leaving a wall', () => {
    const g = slope(0.25), b = building(), level = plotLevel(g, b);
    const path: Area = { ...newArea('p', 'trail', [[250, 60], [250, 225]], 160, 1), curve: undefined, flatten: true } as Area;
    const out = applyAreas(g, [b, path], 30, 160, 40);
    expect(Math.abs(at(out, 250, 221) - level)).toBeLessThan(1.5);
    // across the path just below the building nothing stands up as a wall
    for (const y of [200, 205, 210, 215]) {
      const c = at(out, 250, y), sides = Math.max(at(out, 240, y), at(out, 260, y));
      expect(c - sides).toBeLessThan(3);
    }
  });
});
