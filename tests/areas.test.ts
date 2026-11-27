import { describe, it, expect } from 'vitest';
import { makeGrid, sample } from '../src/terrain/heightgrid';
import { applyAreas, roadProfile, ROAD_MAX_GRADE } from '../src/scenery/flatten';
import { Area, newArea, corridor, areaOutline, areaSize, projectOnPolyline, offsetPolyline } from '../src/scenery/areas';
import { areaIssues, polygonsOverlap, coverage } from '../src/scenery/checks';
import { fitTerrain, defaultFit, levelsFor } from '../src/terrain/fit';
import { getCatalog } from '../src/catalog/catalog';
import { placeAt, worldPieces } from '../src/track/layout';
import type { Vec2 } from '../src/core';

const N = getCatalog('N');

/** A ramp rising 0.1 mm per mm eastwards: easy to tell flattened ground from natural ground. */
const ramp = () => { const g = makeGrid(400, 300, 2); for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = 5 + i * g.cell * 0.1; return g; };
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];

describe('area flattening', () => {
  it('levels a building plot and leaves far ground alone', () => {
    const g = ramp();
    const a: Area = { ...newArea('b', 'building', rect(100, 100, 160, 140), 160, 1) };
    const out = applyAreas(g, [a], 20);
    const inside = [sample(out, 110, 110), sample(out, 150, 130), sample(out, 130, 120)];
    for (const v of inside) expect(v).toBeCloseTo(inside[0], 5);
    expect(inside[0]).toBeCloseTo(5 + 130 * 0.1, 0); // median of the ramp across the plot
    expect(sample(out, 300, 250)).toBeCloseTo(sample(g, 300, 250), 6);
    expect(sample(g, 110, 110)).not.toBeCloseTo(sample(out, 110, 110), 1); // input untouched by copy
  });
  it('uses a fixed level when given, and lowers water', () => {
    const g = ramp();
    const fixed = applyAreas(g, [{ ...newArea('b', 'building', rect(100, 100, 160, 140), 160, 1), level: 3 }], 10);
    expect(sample(fixed, 130, 120)).toBeCloseTo(3, 5);
    const w = applyAreas(g, [newArea('w', 'water', rect(100, 100, 160, 140), 160, 1)], 10);
    expect(sample(w, 130, 120)).toBeCloseTo(5 + 130 * 0.1 - 2, 0);
  });
  it('skips areas that do not flatten', () => {
    const g = ramp();
    expect(applyAreas(g, [newArea('f', 'foliage', rect(100, 100, 160, 140), 160, 1)], 20)).toBe(g);
  });
  it('grades a road within its limit', () => {
    const g = makeGrid(400, 300, 2);
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = i * g.cell < 200 ? 5 : 30; // a 25 mm step
    const road = newArea('r', 'road', [[20, 150], [380, 150]], 160, 1, 2);
    const prof = roadProfile(g, road, 2);
    for (let k = 1; k < prof.z.length; k++) expect(Math.abs(prof.z[k] - prof.z[k - 1]) / (prof.s[k] - prof.s[k - 1])).toBeLessThanOrEqual(ROAD_MAX_GRADE + 1e-9);
    const out = applyAreas(g, [road], 10);
    // across the carriageway the road is level
    expect(sample(out, 200, 150 + 20)).toBeCloseTo(sample(out, 200, 150 - 20), 5);
  });
  it('1-lane and 2-lane roads flatten 25 and 45 mm corridors; sidewalks widen the right side', () => {
    const g = ramp();
    const onCorridor = (a: Area) => {
      const out = applyAreas(g, [{ ...a, level: 0 }], 0.001);
      let lo = Infinity, hi = -Infinity;
      for (let y = 100; y <= 200; y += 0.5) if (sample(out, 200, y) < 0.01) { lo = Math.min(lo, y); hi = Math.max(hi, y); }
      return { lo: lo - 150, hi: hi - 150 };
    };
    const one = onCorridor(newArea('a', 'road', [[20, 150], [380, 150]], 160, 1, 1));
    expect(one.hi - one.lo).toBeGreaterThan(25 - 4); expect(one.hi - one.lo).toBeLessThan(25 + 4);
    const two = onCorridor(newArea('b', 'road', [[20, 150], [380, 150]], 160, 1, 2));
    expect(two.hi - two.lo).toBeGreaterThan(45 - 4); expect(two.hi - two.lo).toBeLessThan(45 + 4);
    // drawn eastwards, "right" is south (−y)
    const sw = onCorridor({ ...newArea('c', 'road', [[20, 150], [380, 150]], 160, 1, 2), sidewalks: 'right', sidewalkWidth: 10 });
    expect(sw.lo).toBeLessThan(-22.5 - 8); expect(sw.hi).toBeLessThan(22.5 + 3);
    expect(corridor({ ...newArea('c', 'road', [[0, 0], [1, 0]], 160, 1, 2), sidewalks: 'both' })).toMatchObject({ left: 32.5, right: 32.5 });
  });
  it('lets the track bed win over an area', () => {
    const g = makeGrid(600, 300, 2, 0, 0, 30);
    const fit = defaultFit(N);
    const lv = levelsFor(N, fit);
    const track = worldPieces(N, { pieces: [placeAt(N, 'S248', { x: 176, y: 150, h: 0 })] });
    const area = { ...newArea('b', 'building', rect(250, 120, 330, 260), 160, 1), level: 40 };
    const r = fitTerrain(N, g, track, fit, [], [area]);
    expect(sample(r.grid, 300, 150)).toBeCloseTo(lv.formation, 0);
    expect(sample(r.grid, 300, 250)).toBeCloseTo(40, 0); // the plot away from the track keeps its level
  });
});

describe('area geometry and checks', () => {
  it('measures sizes and outlines', () => {
    expect(areaSize(newArea('a', 'building', rect(0, 0, 50, 20), 160, 1))).toBeCloseTo(1000);
    const road = newArea('r', 'road', [[0, 0], [100, 0]], 160, 1, 1);
    expect(areaSize(road)).toBeCloseTo(100 * 25);
    expect(areaOutline(road)).toHaveLength(4);
    expect(projectOnPolyline([[0, 0], [100, 0]], 50, 10)).toMatchObject({ s: 50, lateral: 10, beyond: 0 });
    expect(projectOnPolyline([[0, 0], [100, 0]], 110, 0).beyond).toBeCloseTo(10);
    expect(offsetPolyline([[0, 0], [100, 0]], 5)[1]).toEqual([100, 5]);
  });
  it('flags buildings on the track, crossings, overlaps and the board edge', () => {
    const track = worldPieces(N, { pieces: [placeAt(N, 'S248', { x: 300, y: 150, h: 180 })] });
    const board = [rect(0, 0, 600, 300)];
    const onTrack = newArea('b1', 'building', rect(100, 140, 140, 170), 160, 1);
    const clear = newArea('b2', 'building', rect(100, 200, 140, 240), 160, 2);
    const overlapping = newArea('b3', 'building', rect(120, 220, 160, 250), 160, 3);
    const crossing = newArea('r1', 'road', [[200, 50], [200, 250]], 160, 1, 2);
    const past = newArea('f1', 'foliage', rect(550, 250, 650, 290), 160, 1);
    const issues = areaIssues([onTrack, clear, overlapping, crossing, past], track, board, N.constants.roadbedWidth, N.ratio);
    const by = (id: string) => issues.filter((x) => x.area === id).map((x) => `${x.level}:${x.text}`);
    expect(by('b1')).toEqual(['bad:Building 1 overlaps the track']);
    expect(by('b2')).toEqual([]);
    expect(by('b3')).toEqual(['bad:Building 2 and Building 3 overlap']);
    expect(by('r1')).toEqual(['info:Road 1 crosses the track (level crossing)']);
    expect(by('f1')).toEqual(['warn:Foliage 1 extends past the board edge']);
    expect(polygonsOverlap(rect(0, 0, 10, 10), rect(2, 2, 4, 4))).toBe(true);
  });
  it('reports coverage of the board', () => {
    const c = coverage([newArea('a', 'field', rect(0, 0, 300, 300), 160, 1)], [rect(0, 0, 600, 300)], 160);
    expect(c.byKind.field).toBeCloseTo(0.5);
    expect(c.total).toBeCloseTo(0.5);
  });
});
