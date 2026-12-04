import { describe, it, expect } from 'vitest';
import { makeGrid, sample } from '../src/terrain/heightgrid';
import { applyAreas, roadProfile, steepestGrade, trailBumpy } from '../src/scenery/flatten';
import { Area, newArea, corridor, trailHalfWidths, trailEdges, trailMaxHalf, areaOutline, roadLine, isRoad, isTrail, TRAIL_MAX_GRADE, trailWidthDefault } from '../src/scenery/areas';
import { areaIssues } from '../src/scenery/checks';
import { fitTerrain, defaultFit } from '../src/terrain/fit';
import { getCatalog } from '../src/catalog/catalog';
import { buildChain } from '../src/track/solver';
import { worldPieces } from '../src/track/layout';

const N = getCatalog('N');

/** Rolling ground: a gentle rise eastwards with bumps on it. */
function bumpy() {
  const g = makeGrid(500, 300, 1, 0, 0, 0);
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const x = i * g.cell, y = j * g.cell;
    g.h[j * g.nx + i] = 20 + 0.05 * x + 1.5 * Math.sin(x / 7) * Math.cos(y / 9) + 4 * Math.sin(x / 60);
  }
  return g;
}
const trail = (extra: Partial<Area> = {}): Area => ({ ...newArea('t1', 'trail', [[40, 150], [250, 140], [460, 160]], 160, 1), ...extra });
const road = (): Area => ({ ...newArea('r1', 'road', [[40, 150], [250, 140], [460, 160]], 160, 1, 1) });

describe('hiking paths', () => {
  it('are narrow paths that grade like roads', () => {
    const t = trail();
    expect(isTrail(t)).toBe(true);
    expect(isRoad(t)).toBe(true);
    expect(t.width).toBe(trailWidthDefault(160));
    expect(corridor(t, 160).sidewalk).toBe(0);
    expect(t.flatten).toBe(true);
  });

  it('wander in width along their length, within the set variation, and stay put', () => {
    const t = trail({ widthVary: 0.4 }), half = corridor(t, 160).road / 2;
    const ws: number[] = [];
    for (let s = 0; s < 400; s += 2) { const w = trailHalfWidths(t, 160, s); ws.push(w.left, w.right); }
    expect(Math.max(...ws) - Math.min(...ws)).toBeGreaterThan(half * 0.3);
    for (const w of ws) { expect(w).toBeLessThanOrEqual(half * 1.4 + 1e-9); expect(w).toBeGreaterThanOrEqual(half * 0.35 - 1e-9); }
    expect(trailHalfWidths(t, 160, 123).left).toBe(trailHalfWidths(trail({ widthVary: 0.4 }), 160, 123).left);
    // no variation: an even width
    const even = trail({ widthVary: 0 });
    expect(trailHalfWidths(even, 160, 50).left).toBeCloseTo(half, 9);
    expect(trailHalfWidths(even, 160, 300).right).toBeCloseTo(half, 9);
    expect(trailMaxHalf(t, 160)).toBeCloseTo(half * 1.4, 9);
    const e = trailEdges(t, 160);
    expect(e.left.length).toBe(e.right.length);
    expect(areaOutline(t, 160).length).toBe(2 * e.left.length);
  });

  it('flatten into a bumpy path that keeps some of the ground’s bumps', () => {
    const g = bumpy();
    const line = roadLine(trail(), 160);
    // roughness along the centre line: mean absolute second difference of the surface
    const rough = (grid: typeof g) => {
      // the surface along the centre line, every 1 mm
      const z: number[] = [];
      for (let k = 1; k < line.length; k++) {
        const p = line[k - 1], q = line[k], L = Math.hypot(q[0] - p[0], q[1] - p[1]);
        for (let d = 0; d < L; d += 1) z.push(sample(grid, p[0] + ((q[0] - p[0]) * d) / L, p[1] + ((q[1] - p[1]) * d) / L));
      }
      const zz = z.slice(30, -30);
      let r = 0; for (let k = 1; k + 1 < zz.length; k++) r += Math.abs(zz[k + 1] - 2 * zz[k] + zz[k - 1]);
      return r / (zz.length - 2);
    };
    const smooth = applyAreas(g, [trail({ bumpy: 0 })], 20);
    const lumpy = applyAreas(g, [trail({ bumpy: 1 })], 20);
    const asRoad = applyAreas(g, [road()], 20);
    expect(rough(lumpy)).toBeGreaterThan(rough(smooth) * 1.5);
    expect(rough(lumpy)).toBeGreaterThan(rough(asRoad));
    // but it is still levelled: much smoother than the ground it runs over
    expect(rough(lumpy)).toBeLessThan(rough(g));
    expect(trailBumpy(trail())).toBeCloseTo(0.6);
  });

  it('follow the ground more closely than a road (steeper default grade)', () => {
    const g = bumpy();
    const tp = roadProfile(g, trail(), 1), rp = roadProfile(g, road(), 1);
    expect(steepestGrade(tp)).toBeLessThanOrEqual(TRAIL_MAX_GRADE / 100 + 1e-6);
    expect(steepestGrade(tp)).toBeGreaterThan(steepestGrade(rp));
  });

  it('only level the ground within their wandering edges', () => {
    const g = makeGrid(500, 300, 1, 0, 0, 0);
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = 20 + 0.2 * j; // a cross slope
    const t = trail({ bumpy: 0, widthVary: 0.6, edge: 'hard' }), out = applyAreas(g, [t], 6); // (hard: no banks, so only the bed's own width shows)
    // somewhere the path is wider on its left than elsewhere: a point just past the narrow edge is a bank
    const line = roadLine(t, 160);
    let wideS = 0, narrowS = 0, wMax = -1, wMin = 1e9;
    for (let s = 40; s < 360; s += 2) { const w = trailHalfWidths(t, 160, s).left; if (w > wMax) { wMax = w; wideS = s; } if (w < wMin) { wMin = w; narrowS = s; } }
    expect(wMax - wMin).toBeGreaterThan(1);
    const at = (s: number, off: number) => {
      let acc = 0;
      for (let k = 1; k < line.length; k++) { const p = line[k - 1], q = line[k], L = Math.hypot(q[0] - p[0], q[1] - p[1]); if (acc + L >= s) { const tt = (s - acc) / L, nx = -(q[1] - p[1]) / L, ny = (q[0] - p[0]) / L; return [p[0] + (q[0] - p[0]) * tt + nx * off, p[1] + (q[1] - p[1]) * tt + ny * off]; } acc += L; }
      return line[0];
    };
    const centre = (s: number) => { const c = at(s, 0); return sample(out, c[0], c[1]); };
    const off = (wMax + wMin) / 2;
    const wideP = at(wideS, off), narrowP = at(narrowS, off);
    // inside the wide stretch the bed is level across; past the narrow edge the ground rises away
    expect(Math.abs(sample(out, wideP[0], wideP[1]) - centre(wideS))).toBeLessThan(0.15);
    expect(Math.abs(sample(out, narrowP[0], narrowP[1]) - centre(narrowS))).toBeGreaterThan(0.15);
  });

  it('cross water on a footbridge and the track at a foot crossing', () => {
    const g = makeGrid(900, 500, 2, 0, 0, 22);
    const river = newArea('r', 'river', [[400, 480], [420, 250], [400, 20]], 160, 1);
    const t = { ...newArea('t', 'trail', [[100, 100], [700, 120]], 160, 1), bridgeStyle: 'truss' as const };
    const out = fitTerrain(N, g, [], { ...defaultFit(N), maxGrade: 0 }, [], [river, t]);
    expect(out.roadBridges.length).toBe(1);
    expect(out.roadBridges[0].road).toBe('t');
    expect(out.roadBridges[0].style).toBe('truss');
    const track = buildChain(N, { x: 50, y: 250, h: 0 }, Array.from({ length: 3 }, () => ({ piece: 'S248', mirror: false }))).pieces;
    const crossing = newArea('c', 'trail', [[200, 100], [200, 400]], 160, 1);
    const issues = areaIssues([crossing, t, river], worldPieces(N, { pieces: track }), [], N.constants.roadbedWidth, 160);
    expect(issues.some((i) => i.area === 'c' && /foot crossing/.test(i.text))).toBe(true);
    expect(issues.some((i) => i.area === 't' && /footbridge/.test(i.text))).toBe(true);
  });
});

describe('hiking paths drape over the ground the other scenery leaves', () => {
  it("a path beside a road's deep cut is cut away with it, not left standing on a wall", async () => {
    const { makeGrid } = await import('../src/terrain/heightgrid');
    const { applyAreas } = await import('../src/scenery/flatten');
    const { newArea } = await import('../src/scenery/areas');
    // high ground; a road held 40 mm down runs in a deep cut, and a path sets off from its end
    // alongside it, within reach of the cut's banks
    const g = makeGrid(500, 300, 1, 0, 0, 90);
    const road = { ...newArea('r', 'road', [[40, 150], [300, 150]], 160, 1, 1), curve: undefined, flatten: true, flattenMode: 'level', level: 50 } as any;
    const path = { ...newArea('p', 'trail', [[300, 150], [300, 175], [120, 175]], 160, 1), curve: undefined, flatten: true } as any;
    for (const order of [[road, path], [path, road]]) {
      const out = applyAreas(g, order, 30, 160, 40);
      // along the path the ground never stands up as a wall above what's either side of it
      let wall = 0;
      for (let x = 140; x <= 280; x += 2) {
        const at = (y: number) => out.h[Math.round(y) * out.nx + x];
        wall = Math.max(wall, at(175) - Math.min(at(165), at(185)), at(175) - Math.max(at(165), at(185)));
      }
      expect(wall).toBeLessThan(6);
    }
  });
});
