import { describe, it, expect } from 'vitest';
import { makeGrid, sample, slopeAt } from '../src/terrain/heightgrid';
import { applyAreas, roadProfile, roadEarthworks, ROAD_MAX_GRADE } from '../src/scenery/flatten';
import { Area, newArea, corridor, areaOutline, areaSize, projectOnPolyline, offsetPolyline, roadLine, roundCorners, signedArea } from '../src/scenery/areas';
import { areaIssues, polygonsOverlap, coverage } from '../src/scenery/checks';
import { fitTerrain, levelsFor } from '../src/terrain/fit';
import { flatFit } from './helpers';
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
    const w = applyAreas(g, [{ ...newArea('w', 'water', rect(100, 100, 160, 140), 160, 1), inset: 0 }], 10); // (inset 0: a flat bed at the water surface)
    expect(sample(w, 130, 120)).toBeCloseTo(5 + 130 * 0.1 - 1.5, 0); // (the water 1.5 mm below the ground)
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
    const fit = flatFit(N);
    const lv = levelsFor(N, fit);
    const track = worldPieces(N, { pieces: [placeAt(N, 'S248', { x: 176, y: 150, h: 0 })] });
    const area = { ...newArea('b', 'building', rect(250, 120, 330, 260), 160, 1), level: 40 };
    const r = fitTerrain(N, g, track, fit, [], [area]);
    expect(sample(r.grid, 300, 150)).toBeCloseTo(lv.formation, 0);
    expect(sample(r.grid, 300, 250)).toBeCloseTo(40, 0); // the plot away from the track keeps its level
  });
});

describe('roads over big height changes', () => {
  /** A 60 mm ridge running north-south across an east-west road. */
  const ridge = () => { const g = makeGrid(600, 300, 1); for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = 10 + 60 * Math.exp(-(((i * g.cell - 300) / 90) ** 2)); return g; };
  const steepest = (g: ReturnType<typeof makeGrid>, pts: [number, number][]) => Math.max(...pts.map(([x, y]) => slopeAt(g, x, y)));
  it('keeps the banks beside a road no steeper than the bank angle', () => {
    const g = ridge();
    const out = applyAreas(g, [newArea('r', 'road', [[20, 150], [580, 150]], 160, 1, 2)], 30, 160, 40);
    const across: [number, number][] = [];
    for (const x of [200, 250, 300, 350, 400]) for (let y = 60; y <= 240; y += 0.5) across.push([x, y]);
    expect(steepest(out, across)).toBeLessThan(40 + 2);
  });
  it('balances cut and fill instead of trailing the ground', () => {
    const g = ridge();
    const road = newArea('r', 'road', [[20, 150], [580, 150]], 160, 1, 2);
    const w = roadEarthworks(g, road);
    expect(w.cut).toBeGreaterThan(5); expect(w.fill).toBeGreaterThan(5);
    expect(Math.abs(w.cut - w.fill)).toBeLessThan(0.35 * Math.max(w.cut, w.fill));
    expect(Math.max(w.cut, w.fill)).toBeLessThan(35);
  });
  it('follows the ground more closely with a steeper grade', () => {
    const g = ridge();
    const road = newArea('r', 'road', [[20, 150], [580, 150]], 160, 1, 2);
    const gentle = roadEarthworks(g, road), steep = roadEarthworks(g, { ...road, grade: 25 });
    expect(steep.cut).toBeLessThan(gentle.cut * 0.6);
    // the ridge's own sides are at most ~57%: a road allowed that steep hugs the ground
    expect(roadEarthworks(g, { ...road, grade: 60 }).cut).toBeLessThan(3);
    const prof = roadProfile(g, { ...road, grade: 25 }, 1);
    for (let k = 1; k < prof.z.length; k++) expect(Math.abs(prof.z[k] - prof.z[k - 1]) / (prof.s[k] - prof.s[k - 1])).toBeLessThanOrEqual(0.25 + 1e-9);
  });
  it('slopes the end of a road that stops inside a hill instead of leaving a wall', () => {
    const g = ridge();
    const out = applyAreas(g, [newArea('s', 'road', [[20, 150], [300, 150]], 160, 1, 2)], 30, 160, 40);
    const along: [number, number][] = [];
    for (let x = 300; x <= 380; x += 0.5) along.push([x, 150]);
    expect(steepest(out, along)).toBeLessThan(40 + 2);
  });
  it('banks a building plot on a hillside at the bank angle', () => {
    const g = ridge();
    const out = applyAreas(g, [newArea('b', 'building', rect(240, 120, 300, 180), 160, 1)], 30, 160, 40);
    const pts: [number, number][] = [];
    for (let x = 150; x <= 400; x += 1) pts.push([x, 150]);
    expect(steepest(out, pts)).toBeLessThan(40 + 2);
  });
});

describe('roads and the track fit', () => {
  const fit = flatFit(N), lv = levelsFor(N, fit);
  /** High plateau (60 mm) with an east-west track along y = 100. */
  const plateau = () => makeGrid(700, 400, 2, 0, 0, 60);
  const track = () => worldPieces(N, { pieces: [placeAt(N, 'S248', { x: 100, y: 100, h: 0 }), placeAt(N, 'S248', { x: 348, y: 100, h: 0 })] });
  it("keeps a road level where the track's cut bank would reach it", () => {
    // the cut is ~48 mm deep, so its bank reaches well past 100 mm; the road runs 110 mm away
    const road = newArea('r', 'road', [[120, 210], [560, 210]], 160, 1, 2);
    const r = fitTerrain(N, plateau(), track(), fit, [], [road]);
    const across = [-20, -10, 0, 10, 20].map((d) => sample(r.grid, 340, 210 + d));
    for (const v of across) expect(v).toBeCloseTo(across[2], 1);
    expect(sample(r.grid, 340, 100)).toBeCloseTo(lv.formation, 1); // the track bed is untouched
  });
  it('brings a crossing road down to the track as a level crossing', () => {
    const road = newArea('x', 'road', [[340, 380], [340, 20]], 160, 1, 2);
    const r = fitTerrain(N, plateau(), track(), fit, [], [road]);
    expect(sample(r.grid, 340, 100)).toBeCloseTo(lv.formation, 1);
    // the road climbs away from the rails no steeper than its grade (allow a cell of rounding)
    for (let y = 130; y < 360; y += 10) expect(Math.abs(sample(r.grid, 340, y + 10) - sample(r.grid, 340, y)) / 10).toBeLessThan(0.08 + 0.02);
  });
  it('does not pull a road over a tunnel down to the rails', () => {
    const road = newArea('o', 'road', [[340, 380], [340, 20]], 160, 1, 2);
    const tunnels = [{ id: 't', x: 340, y: 100, rot: 0, length: 300, width: 120 }];
    const r = fitTerrain(N, plateau(), track(), fit, tunnels, [road]);
    expect(sample(r.grid, 340, 100)).toBeGreaterThanOrEqual(lv.boreTop + fit.roofMin - 0.5);
  });
});

describe('road bends', () => {
  /** True when an offset edge never runs backwards along the centre line (split into 4 mm steps, as the 3D view does). */
  const noFold = (raw: [number, number][], d: number) => {
    const line: [number, number][] = [raw[0]];
    for (let i = 1; i < raw.length; i++) { const a = raw[i - 1], b = raw[i], k = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4)); for (let j = 1; j <= k; j++) line.push([a[0] + ((b[0] - a[0]) * j) / k, a[1] + ((b[1] - a[1]) * j) / k]); }
    const e = offsetPolyline(line, d);
    for (let i = 1; i < line.length; i++) {
      const tx = line[i][0] - line[i - 1][0], ty = line[i][1] - line[i - 1][1];
      if ((e[i][0] - e[i - 1][0]) * tx + (e[i][1] - e[i - 1][1]) * ty < -1e-9) return false;
    }
    return true;
  };
  const cases: [string, [number, number][]][] = [
    ['a right angle', [[0, 0], [200, 0], [200, 200]]],
    ['a hairpin', [[0, 0], [200, 0], [20, 120]]],
    ['a hairpin tighter than the road is wide', [[0, 0], [200, 0], [20, 40]]],
    ['a zig-zag', [[0, 0], [150, 0], [60, 90], [220, 120]]],
  ];
  for (const [name, pts] of cases) it(`keeps both edges and sidewalks unfolded on ${name}`, () => {
    const road: Area = { ...newArea('r', 'road', pts, 160, 1, 2), sidewalks: 'both', sidewalkWidth: 10 };
    const c = corridor(road), line = roadLine(road) as [number, number][];
    expect(line[0]).toEqual(pts[0]); expect(line[line.length - 1]).toEqual(pts[pts.length - 1]);
    for (const d of [c.left, -c.right, c.road / 2, -c.road / 2]) expect(noFold(line, d)).toBe(true);
  });
  it('gives a well-rounded bend an outline with the road’s full area', () => {
    const road: Area = { ...newArea('r', 'road', [[0, 0], [200, 0], [200, 200]], 160, 1, 2), sidewalks: 'both', sidewalkWidth: 10 };
    expect(Math.abs(signedArea(areaOutline(road))) / areaSize(road)).toBeCloseTo(1, 1);
  });
  it('rounding keeps the bend radius wider than the road', () => {
    const road = newArea('r', 'road', [[0, 0], [200, 0], [200, 200]], 160, 1, 2);
    const line = roadLine(road);
    // three consecutive arc points give the radius
    const [a, b, c] = [line[2], line[3], line[4]];
    const ab = Math.hypot(b[0] - a[0], b[1] - a[1]), bc = Math.hypot(c[0] - b[0], c[1] - b[1]), ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
    const R = (ab * bc * ca) / (4 * Math.abs(signedArea([a, b, c])));
    expect(R).toBeGreaterThan(corridor(road).left);
  });
  it('rounds a corner with the asked radius and keeps straight runs straight', () => {
    const r = roundCorners([[0, 0], [100, 0], [100, 100]], 30);
    // every arc point is 30 mm from the arc centre (70, 30)
    for (const [x, y] of r.slice(1, -1)) expect(Math.hypot(x - 70, y - 30)).toBeCloseTo(30, 6);
    expect(roundCorners([[0, 0], [50, 0], [100, 0]], 30)).toEqual([[0, 0], [50, 0], [100, 0]]);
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
