import { describe, it, expect } from 'vitest';
import { newArea, Area } from '../src/scenery/areas';
import { roadJunctions, nearestOnRoads } from '../src/scenery/junctions';
import { applyAreas, RoadGrade } from '../src/scenery/flatten';
import { makeGrid, sample } from '../src/terrain/heightgrid';
import type { Vec2 } from '../src/core';

const road = (id: string, pts: Vec2[], lanes: 1 | 2 = 2): Area => ({ ...newArea(id, 'road', pts, 160, 1, lanes), name: id });

describe('road junctions', () => {
  it('finds a T where one road ends on another', () => {
    const main = road('main', [[0, 100], [400, 100]]), side = road('side', [[200, 300], [200, 100]]);
    const js = roadJunctions([main, side]);
    expect(js).toHaveLength(1);
    expect(js[0]).toMatchObject({ kind: 'tee', main: 'main', at: [200, 100] });
  });
  it('finds a join where two road ends meet, and a crossroads where roads cross', () => {
    const a = road('a', [[0, 0], [200, 0]]), b = road('b', [[200, 0], [300, 150]]), c = road('c', [[100, -100], [100, 100]]);
    const js = roadJunctions([a, b, c]);
    const join = js.find((j) => j.kind === 'join')!, cross = js.find((j) => j.kind === 'cross')!;
    expect(join.roads.sort()).toEqual(['a', 'b']);
    expect(cross.roads.sort()).toEqual(['a', 'c']);
    expect(cross.at[0]).toBeCloseTo(100, 6); expect(cross.at[1]).toBeCloseTo(0, 6);
    expect(js).toHaveLength(2);
  });
  it('finds nothing between roads that miss each other', () => {
    expect(roadJunctions([road('a', [[0, 0], [100, 0]]), road('b', [[0, 50], [100, 50]])])).toEqual([]);
  });
  it('snaps a point onto the nearest road centre line', () => {
    const main = road('main', [[0, 100], [400, 100]]);
    expect(nearestOnRoads([main], [150, 104], 10)).toEqual([150, 100]);
    expect(nearestOnRoads([main], [150, 130], 10)).toBeNull();
  });
});

describe('levels at junctions', () => {
  /** Ground rising 0.1 mm per mm northwards. */
  const slope = () => { const g = makeGrid(500, 400, 2); for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = 10 + j * g.cell * 0.1; return g; };
  it('brings a side road to the main road’s level at a T, with no bank cut into the main road', () => {
    const g = slope();
    const main = road('main', [[20, 150], [480, 150]]), side = road('side', [[250, 380], [250, 150]]);
    const out = applyAreas(g, [main, side], 30, 160, 40);
    const mainLevel = sample(out, 100, 150);
    // the junction and the main road around it are one level (the main road is level east-west here)
    for (const [x, y] of [[250, 150], [230, 160], [270, 140], [250, 170]] as Vec2[]) expect(sample(out, x, y)).toBeCloseTo(mainLevel, 1);
    // the side road climbs away from the junction
    expect(sample(out, 250, 330)).toBeGreaterThan(mainLevel + 5);
    // the main road's bed is untouched by the side road's banks
    for (let x = 100; x <= 400; x += 25) for (const dy of [-20, 0, 20]) expect(sample(out, x, 150 + dy)).toBeCloseTo(mainLevel, 1);
  });
  it('keeps a road smooth when a joined road starts far lower, and the older road keeps its level', () => {
    const g = slope();
    // main runs north (rising 0.1/mm); a branch tees in partway; a later road joins its north end and heads south-east, downhill
    const main = road('main', [[200, 20], [200, 380]]), branch = road('branch', [[60, 200], [200, 200]]), tail = road('tail', [[200, 380], [480, 380]]);
    const alone = applyAreas(g, [main], 30, 160, 40), all = applyAreas(g, [main, branch, tail], 30, 160, 40);
    for (let y = 40; y <= 360; y += 20) {
      // the main road's own height doesn't change when others meet it
      expect(Math.abs(sample(all, 200, y) - sample(alone, 200, y))).toBeLessThan(0.1);
      // and its bed stays level across
      expect(Math.abs(sample(all, 190, y) - sample(all, 210, y))).toBeLessThan(0.3);
    }
  });
  it('puts two crossing roads at one level where they cross', () => {
    const g = slope();
    const ew = road('ew', [[20, 200], [480, 200]]), ns = road('ns', [[250, 20], [250, 380]]);
    const out = applyAreas(g, [ew, ns], 30, 160, 40);
    const c = sample(out, 250, 200);
    for (const [x, y] of [[235, 200], [265, 200], [250, 185], [250, 215]] as Vec2[]) expect(sample(out, x, y)).toBeCloseTo(c, 1);
  });
});

describe('roads that cannot meet their grade', () => {
  it('reports a short road joining two roads far apart in height', () => {
    // ground rising 0.5 mm per mm northwards: the two east-west roads sit 50 mm apart in height
    const g = makeGrid(500, 300, 2); for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = 10 + j * g.cell * 0.5;
    const low = road('low', [[20, 100], [480, 100]]), high = road('high', [[20, 200], [480, 200]]), link = road('link', [[250, 100], [250, 200]]);
    const grades: RoadGrade[] = [];
    const out = applyAreas(g, [low, high, link], 30, 160, 40, g, undefined, grades);
    expect(grades.map((r) => r.id)).toEqual(['link']);
    expect(grades[0].steepest).toBeGreaterThan(0.3);
    expect(grades[0].limit).toBeCloseTo(0.08);
    // and it still meets both roads rather than breaking
    expect(sample(out, 250, 130)).toBeGreaterThan(sample(out, 250, 100));
  });
  it('reports nothing when every road keeps to its grade', () => {
    const g = makeGrid(500, 300, 2); for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = 10 + j * g.cell * 0.05;
    const grades: RoadGrade[] = [];
    applyAreas(g, [road('a', [[20, 100], [480, 100]]), road('b', [[250, 100], [250, 280]])], 30, 160, 40, g, undefined, grades);
    expect(grades).toEqual([]);
  });
});
