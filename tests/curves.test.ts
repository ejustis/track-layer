import { describe, it, expect } from 'vitest';
import { bezierPath, autoHandle, simplify, simplifyClosed, segmentControls, bezierPoint, radius3 } from '../src/scenery/curves';
import { newArea, areaPath, roadLine, areaSize, corridor, offsetPolyline } from '../src/scenery/areas';
import { applyAreas } from '../src/scenery/flatten';
import { makeGrid, sample } from '../src/terrain/heightgrid';
import type { Vec2 } from '../src/core';

const near = (pts: Vec2[], p: Vec2) => Math.min(...pts.map((q) => Math.hypot(q[0] - p[0], q[1] - p[1])));

describe('Bézier curves', () => {
  it('passes through every control point', () => {
    const pts: Vec2[] = [[0, 0], [100, 60], [200, 0], [300, 80]];
    const path = bezierPath(pts, undefined, false, 1);
    for (const p of pts) expect(near(path, p)).toBeLessThan(1e-9);
    expect(path[path.length - 1]).toEqual([300, 80]);
  });
  it('is smooth through a point with automatic handles', () => {
    const pts: Vec2[] = [[0, 0], [100, 60], [200, 0]];
    const [hin, hout] = autoHandle(pts, 1, false);
    expect(hin[0] * hout[1] - hin[1] * hout[0]).toBeCloseTo(0, 9); // opposite directions
    expect(hout[1]).toBeCloseTo(0, 9); // tangent parallel to the line between the neighbours
  });
  it('uses explicit handles, and zero handles make a corner', () => {
    const pts: Vec2[] = [[0, 0], [100, 0], [100, 100]];
    const c = segmentControls(pts, [null, [[0, 0], [0, 0]], null], 0, false);
    expect(c[2]).toEqual([100, 0]);
    const pulled = segmentControls(pts, [[[0, 0], [0, 50]], null, null], 0, false);
    expect(bezierPoint(pulled, 0.5)[1]).toBeGreaterThan(bezierPoint(segmentControls(pts, undefined, 0, false), 0.5)[1] + 5); // pulled up by the handle
  });
  it('closes a loop for polygons', () => {
    const pts: Vec2[] = [[0, 0], [100, 0], [100, 100], [0, 100]];
    const loop = bezierPath(pts, undefined, true, 2);
    for (const p of pts) expect(near(loop, p)).toBeLessThan(1e-9);
    expect(near(loop, [50, 0])).toBeLessThan(25); // passes through the corners, bulging out between them
  });
  it('simplifies a freehand stroke', () => {
    const stroke: Vec2[] = Array.from({ length: 201 }, (_, i) => [i, Math.sin(i / 200 * Math.PI) * 50 + (i % 2 ? 0.2 : -0.2)]);
    const s = simplify(stroke, 1);
    expect(s.length).toBeLessThan(25);
    expect(s[0]).toEqual(stroke[0]); expect(s[s.length - 1]).toEqual(stroke[200]);
  });
});

describe('freehand loops', () => {
  it('simplifies a closed sketch into a handful of points around it', () => {
    const loop: Vec2[] = Array.from({ length: 120 }, (_, i) => { const a = (i / 120) * Math.PI * 2, r = 60 + 15 * Math.sin(3 * a); return [r * Math.cos(a), r * Math.sin(a)]; });
    const s = simplifyClosed(loop, 1.5);
    expect(s.length).toBeGreaterThan(6); expect(s.length).toBeLessThan(40);
    // every original point stays within tolerance of the curve drawn through the simplified ones
    const curve = bezierPath(s, undefined, true, 1);
    for (const p of loop) expect(near(curve, p)).toBeLessThan(4);
  });
});

describe('curved areas', () => {
  it('makes roads, water and woods curved by default, buildings straight', () => {
    expect(newArea('r', 'road', [[0, 0], [1, 1]], 160, 1).curve).toBe(true);
    expect(newArea('w', 'water', [[0, 0], [1, 0], [0, 1]], 160, 1).curve).toBe(true);
    expect(newArea('f', 'foliage', [[0, 0], [1, 0], [0, 1]], 160, 1).curve).toBe(true);
    expect(newArea('b', 'building', [[0, 0], [1, 0], [0, 1]], 160, 1).curve).toBeUndefined();
  });
  it('flattens the curved outline of a pond, which passes through its points and bulges between them', () => {
    const g = makeGrid(400, 400, 1, 0, 0, 30);
    const pond = { ...newArea('w', 'water', [[100, 100], [300, 100], [300, 300], [100, 300]], 160, 1), level: 10, inset: 0 };
    const out = applyAreas(g, [pond], 10);
    expect(sample(out, 200, 200)).toBeCloseTo(10, 5);
    // just outside the middle of an edge of the control square, but inside the bulge
    expect(sample(out, 200, 92)).toBeCloseTo(10, 5);
    expect(areaSize(pond)).toBeGreaterThan(200 * 200);
  });
  it('builds a winding road that stays unfolded', () => {
    const road = { ...newArea('r', 'road', [[0, 0], [150, 80], [300, -40], [450, 60]], 160, 1, 2), sidewalks: 'both' as const };
    const line = roadLine(road);
    for (const p of road.pts) expect(near(line, p)).toBeLessThan(2);
    const c = corridor(road);
    for (const d of [c.left, -c.right]) {
      const e = offsetPolyline(line, d);
      for (let i = 1; i < line.length; i++) {
        const tx = line[i][0] - line[i - 1][0], ty = line[i][1] - line[i - 1][1];
        expect((e[i][0] - e[i - 1][0]) * tx + (e[i][1] - e[i - 1][1]) * ty).toBeGreaterThanOrEqual(-1e-9);
      }
    }
    expect(areaPath({ ...road, curve: undefined })).toEqual(road.pts);
  });
  it('throws no spikes off a curve bent tighter than the road is wide', () => {
    // a handle dragged back on itself: a near-cusp about 8 mm in radius
    const road = { ...newArea('r', 'road', [[0, 0], [120, 0], [100, 100]], 160, 1, 2), handles: [null, [[-40, -30], [40, 30]], null] as ([Vec2, Vec2] | null)[] };
    const line = roadLine(road), c = corridor(road);
    for (const d of [c.left, -c.right]) {
      const e = offsetPolyline(line, d);
      for (let i = 1; i < e.length; i++) expect(Math.hypot(e[i][0] - e[i - 1][0], e[i][1] - e[i - 1][1])).toBeLessThan(12);
      // and every edge point stays about the offset distance from the centre line
      for (const p of e) expect(near(line, p)).toBeGreaterThan(Math.abs(d) * 0.6);
    }
    // the centre line itself is eased so no bend is tighter than the road allows
    let minR = Infinity;
    for (let i = 1; i + 1 < line.length; i++) minR = Math.min(minR, radius3(line[i - 1], line[i], line[i + 1]));
    expect(minR).toBeGreaterThan(Math.max(c.left, c.right));
    expect(line[0]).toEqual([0, 0]); expect(line[line.length - 1]).toEqual([100, 100]);
  });
});
