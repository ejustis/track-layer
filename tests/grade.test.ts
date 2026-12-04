import { describe, it, expect } from 'vitest';
import { getCatalog } from '../src/catalog/catalog';
import { buildChain } from '../src/track/solver';
import { worldPieces } from '../src/track/layout';
import { makeGrid, sample } from '../src/terrain/heightgrid';
import { fitTerrain, defaultFit, levelsFor, bridgeCaps } from '../src/terrain/fit';
import { trackRise, riseOnPath, steepestTrackGrade, MAX_JOINT_BREAK, riseGrid, riseAt } from '../src/terrain/grade';
import { segLength } from '../src/track/geometry';
import { nearestSeed } from '../src/terrain/distance';
import { migrate } from '../src/project/store';

const N = getCatalog('N');

/** A long straight run along y = 250 from x = 40: 8 × S124 pieces. */
function straight(n = 7, piece = 'S124') {
  return { pieces: buildChain(N, { x: 40, y: 250, h: 0 }, Array.from({ length: n }, () => ({ piece, mirror: false }))).pieces };
}

/** Ground rising from 12 mm at x = 0 to 12 + rise at x = 2000 (rolling hills on top). */
function hill(rise = 40, wobble = 0) {
  const g = makeGrid(2000, 500, 2, 0, 0, 12);
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const x = i * g.cell;
    g.h[j * g.nx + i] = 12 + (rise * x) / 2000 + wobble * Math.sin(x / 60);
  }
  return g;
}

describe('track grade', () => {
  it('is flat at 0 %, and the fit matches the flat track exactly', () => {
    const wps = worldPieces(N, straight());
    const fp = { ...defaultFit(N), maxGrade: 0 };
    const r = trackRise(N, wps, hill(), fp);
    expect(r.max).toBe(0);
    const out = fitTerrain(N, hill(), wps, fp);
    expect(out.riseGrid.max).toBe(0);
    for (const s of out.samples) expect(s.z).toBe(0);
    expect(sample(out.grid, 600, 250)).toBeCloseTo(fp.formationHeight, 3);
  });

  it('follows rising ground without ever being steeper than the setting', () => {
    const wps = worldPieces(N, straight(7, 'S248'));
    for (const grade of [1, 2, 3]) {
      const fp = { ...defaultFit(N), maxGrade: grade };
      const r = trackRise(N, wps, hill(60), fp);
      expect(r.max).toBeGreaterThan(5);
      expect(steepestTrackGrade(r, wps)).toBeLessThanOrEqual(grade / 100 + 1e-6);
      // never below the formation height
      for (const ends of r.endRise) for (const v of ends) expect(v).toBeGreaterThanOrEqual(0);
    }
  });

  it('climbs higher at a steeper setting', () => {
    const wps = worldPieces(N, straight(7, 'S248'));
    const lo = trackRise(N, wps, hill(80), { ...defaultFit(N), maxGrade: 1 });
    const hi = trackRise(N, wps, hill(80), { ...defaultFit(N), maxGrade: 3 });
    expect(hi.max).toBeGreaterThan(lo.max);
  });

  it('runs each piece as a straight ramp, matching at the joints', () => {
    const wps = worldPieces(N, straight(7, 'S248'));
    const r = trackRise(N, wps, hill(60, 6), { ...defaultFit(N), maxGrade: 2 });
    for (let k = 0; k + 1 < wps.length; k++) expect(riseOnPath(r, k, 0, 1)).toBeCloseTo(riseOnPath(r, k + 1, 0, 0), 9);
    const mid = riseOnPath(r, 2, 0, 0.5), a = riseOnPath(r, 2, 0, 0), b = riseOnPath(r, 2, 0, 1);
    expect(mid).toBeCloseTo((a + b) / 2, 9);
  });

  it('eases the change of grade at each joint', () => {
    const wps = worldPieces(N, straight(7, 'S248'));
    const r = trackRise(N, wps, hill(60, 10), { ...defaultFit(N), maxGrade: 3 });
    expect(r.worstBreak).toBeLessThanOrEqual(MAX_JOINT_BREAK + 1e-6);
    for (let k = 0; k + 1 < wps.length; k++) {
      const g0 = (riseOnPath(r, k, 0, 1) - riseOnPath(r, k, 0, 0)) / segLength(wps[k].paths[0]);
      const g1 = (riseOnPath(r, k + 1, 0, 1) - riseOnPath(r, k + 1, 0, 0)) / segLength(wps[k + 1].paths[0]);
      expect(Math.abs(g1 - g0)).toBeLessThanOrEqual(MAX_JOINT_BREAK + 1e-6);
    }
  });

  it('keeps turnouts level', () => {
    const lay = { pieces: buildChain(N, { x: 40, y: 250, h: 0 }, [{ piece: 'S248', mirror: false }, { piece: 'S248', mirror: false }, { piece: 'EP718-15L', mirror: false }, { piece: 'S248', mirror: false }]).pieces };
    const wps = worldPieces(N, lay);
    const r = trackRise(N, wps, hill(80), { ...defaultFit(N), maxGrade: 3 });
    const t = wps.findIndex((w) => w.paths.length > 1);
    const ends = r.endRise[t];
    for (const v of ends) expect(v).toBeCloseTo(ends[0], 9);
  });

  it('leaves the ground under tunnels and water out of the profile', () => {
    // a mountain in the middle: the track keeps low and tunnels instead of climbing
    const g = makeGrid(2000, 500, 2, 0, 0, 12);
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = 12 + Math.max(0, 120 - Math.abs(i * g.cell - 900) * 0.6);
    const wps = worldPieces(N, straight(7, 'S248'));
    const fp = { ...defaultFit(N), maxGrade: 1 };
    const out = fitTerrain(N, g, wps, fp);
    expect(out.runs.length).toBeGreaterThan(0);
  });

  it('lifts the fitted track bed and its pins to the rise', () => {
    const wps = worldPieces(N, straight(7, 'S248'));
    const fp = { ...defaultFit(N), maxGrade: 2 };
    const out = fitTerrain(N, hill(60), wps, fp);
    const lv = levelsFor(N, fp);
    const s = out.samples[Math.floor(out.samples.length * 0.8)];
    expect(s.z).toBeGreaterThan(1);
    expect(sample(out.grid, s.x, s.y)).toBeCloseTo(lv.formation + s.z, 0);
    expect(riseAt(out.riseGrid, s.x, s.y)).toBeCloseTo(s.z, 1);
    const caps = bridgeCaps(N, wps, fp, [], [], out.rise);
    expect(caps.levels!.length).toBe(caps.points.length);
    expect(Math.max(...caps.levels!)).toBeGreaterThan(caps.level + 1);
  });

  it('rise grid takes the nearest track and eases between tracks', () => {
    const wps = worldPieces(N, straight(7, 'S248'));
    const r = trackRise(N, wps, hill(60), { ...defaultFit(N), maxGrade: 2 });
    const rg = riseGrid(r, wps, makeGrid(2000, 500, 2), 10, 20);
    expect(riseAt(rg, 1600, 250)).toBeGreaterThan(0);
    expect(riseAt(rg, 900, 260)).toBeCloseTo(riseAt(rg, 900, 250), 1);
  });

  it('nearestSeed finds the closest seed', () => {
    const seed = new Int32Array(10 * 10).fill(-1);
    seed[2 * 10 + 2] = 7; seed[8 * 10 + 8] = 3;
    const { idx, dist } = nearestSeed(10, 10, seed);
    expect(idx[0]).toBe(7); expect(idx[99]).toBe(3); expect(dist[2 * 10 + 2]).toBe(0);
  });

  it('older projects keep their flat track', () => {
    expect(migrate({ version: 2, scale: 'N', fit: { formationHeight: 12 } }).fit.maxGrade).toBe(0);
    expect(migrate({ version: 3, scale: 'N', fit: {} }).fit.maxGrade).toBe(1);
  });
});
