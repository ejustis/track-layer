import { describe, it, expect } from 'vitest';
import { makeGrid, sample } from '../src/terrain/heightgrid';
import { applyAreas } from '../src/scenery/flatten';
import { Area, newArea, primitiveOutline, insetOf, isLandform } from '../src/scenery/areas';
import { applyLandforms, flankDrop, landformOf, LANDFORMS } from '../src/scenery/landforms';
import { fitTerrain, defaultFit } from '../src/terrain/fit';
import { getCatalog } from '../src/catalog/catalog';
import { buildChain } from '../src/track/solver';
import { worldPieces } from '../src/track/layout';
import { defaultProject } from '../src/project/defaults';
import { projectTerrain, projectBoard } from '../src/project/derive';

const N = getCatalog('N');
const flat = (h = 10) => makeGrid(600, 400, 1, 0, 0, h);
const circle = (kind: 'plateau' | 'mesa' | 'butte', r: number, extra: Partial<Area> = {}): Area =>
  ({ ...newArea(`${kind}-1`, kind, primitiveOutline({ type: 'ellipse', cx: 300, cy: 200, w: 2 * r, l: 2 * r, rot: 0 }), 160, 1), curve: undefined, ...extra });

describe('raised platforms (negative inset)', () => {
  it('a negative inset raises a plot into a platform', () => {
    const g = flat();
    const a: Area = { ...newArea('p', 'building', primitiveOutline({ type: 'rect', cx: 300, cy: 200, w: 60, l: 40, rot: 0 }), 160, 1), flattenMode: 'inset', inset: -8 };
    expect(insetOf(a)).toBe(-8);
    const hard = applyAreas(g, [{ ...a, edge: 'hard' }], 20), smooth = applyAreas(g, [a], 20);
    expect(sample(hard, 300, 200)).toBeCloseTo(18, 4);
    // hard: vertical walls, the ground beside untouched
    expect(sample(hard, 333, 200)).toBeCloseTo(10, 4);
    // smooth: an embankment down from the top
    expect(sample(smooth, 333, 200)).toBeGreaterThan(11);
    expect(sample(smooth, 333, 200)).toBeLessThan(18);
  });
  it('water can only be sunk', () => {
    const w: Area = { ...newArea('w', 'water', [[0, 0], [50, 0], [50, 50], [0, 50]], 160, 1), flattenMode: 'inset', inset: -5 };
    expect(insetOf(w)).toBe(0);
  });
  it('a road with a negative inset runs raised, as a causeway', () => {
    const g = flat();
    const r: Area = { ...newArea('r', 'road', [[100, 200], [500, 200]], 160, 1, 1), flattenMode: 'inset', inset: -5, edge: 'hard' };
    const out = applyAreas(g, [r], 20);
    expect(sample(out, 300, 200)).toBeCloseTo(15, 3);
    expect(sample(out, 300, 225)).toBeCloseTo(10, 4);
  });
});

describe('plateaus, mesas and buttes', () => {
  it('are landform kinds that do not flatten like plots', () => {
    for (const k of ['plateau', 'mesa', 'butte'] as const) {
      const a = circle(k, 50);
      expect(isLandform(a)).toBe(true);
      expect(a.flatten).toBe(false);
      expect(applyAreas(flat(), [a], 20)).toBeTruthy();
    }
  });

  it('raise a flat top the set height above the ground round it', () => {
    for (const k of ['plateau', 'mesa', 'butte'] as const) {
      const out = applyLandforms(flat(), [circle(k, 60, { rough: 0 })], 160);
      const h = LANDFORMS[k].height;
      expect(sample(out, 300, 200)).toBeCloseTo(10 + h, 0);
      expect(sample(out, 330, 210)).toBeCloseTo(10 + h, 0);
      // far away: untouched
      expect(sample(out, 20, 20)).toBeCloseTo(10, 6);
    }
    // a fixed top wins
    const fixed = applyLandforms(flat(), [circle('mesa', 60, { top: 70, rough: 0 })], 160);
    expect(sample(fixed, 300, 200)).toBeCloseTo(70, 0);
  });

  it('a butte is steeper than a mesa, and a mesa than a plateau', () => {
    // how far out from the rim the ground is back within 1 mm of the plain, per mm of height
    const footRun = (k: 'plateau' | 'mesa' | 'butte') => {
      const out = applyLandforms(flat(), [circle(k, 60, { rough: 0, height: 40 })], 160);
      let x = 360;
      while (x < 599 && sample(out, x, 200) > 11) x += 0.5;
      return x - 360;
    };
    expect(footRun('butte')).toBeLessThan(footRun('mesa'));
    expect(footRun('mesa')).toBeLessThan(footRun('plateau'));
  });

  it('flank profile: cliff with strata ledges, then talus', () => {
    const tanC = Math.tan((80 * Math.PI) / 180), tanT = Math.tan((35 * Math.PI) / 180);
    // no strata: straight cliff to hc, then the talus slope
    expect(flankDrop(0, 20, tanC, tanT, 0, 0)).toBe(0);
    expect(flankDrop(1, 20, tanC, tanT, 0, 0)).toBeCloseTo(tanC, 6);
    const uc = 20 / tanC;
    expect(flankDrop(uc + 10, 20, tanC, tanT, 0, 0)).toBeCloseTo(20 + 10 * tanT, 6);
    // strata: never decreasing, with flat ledges every band
    let prev = 0, flats = 0;
    for (let u = 0; u < 15; u += 0.05) {
      const d = flankDrop(u, 20, tanC, tanT, 4, 1.4);
      expect(d).toBeGreaterThanOrEqual(prev - 1e-9);
      if (d - prev < 1e-9 && d < 20) flats++;
      prev = d;
    }
    expect(flats).toBeGreaterThan(20);
  });

  it('give a ragged rim that wanders from the outline, the same every time', () => {
    const a = circle('mesa', 60, { rough: 6 });
    const out = applyLandforms(flat(), [a], 160), again = applyLandforms(flat(), [a], 160);
    expect(Array.from(out.h)).toEqual(Array.from(again.h));
    // round the rim, some points just inside the drawn outline are below the top, some just outside are on it
    const top = landformOf(a).height + 10;
    let lowIn = 0, highOut = 0;
    for (let t = 0; t < 2 * Math.PI; t += 0.05) {
      const xi = 300 + 57 * Math.cos(t), yi = 200 + 57 * Math.sin(t), xo = 300 + 63 * Math.cos(t), yo = 200 + 63 * Math.sin(t);
      if (sample(out, xi, yi) < top - 1) lowIn++;
      if (sample(out, xo, yo) > top - 0.5) highOut++;
    }
    expect(lowIn).toBeGreaterThan(0);
    expect(highOut).toBeGreaterThan(0);
  });

  it('are part of the project terrain, and the track tunnels through a butte', () => {
    const p = defaultProject('N');
    p.board.spec = { width: 900, length: 500, corners: [] };
    p.terrain = { ...p.terrain, source: 'flat', flatHeight: 10 };
    p.areas = [circle('butte', 70, { rough: 0 })];
    const board = projectBoard(p);
    const t = projectTerrain(p, new Map(), board, 2);
    expect(sample(t, 300, 200)).toBeGreaterThan(50);
    const track = buildChain(N, { x: 50, y: 200, h: 0 }, Array.from({ length: 3 }, () => ({ piece: 'S248', mirror: false }))).pieces;
    const fit = fitTerrain(N, t, worldPieces(N, { pieces: track }), { ...defaultFit(N), maxGrade: 0 }, [], p.areas);
    expect(fit.runs.length).toBe(1);
  });
});
