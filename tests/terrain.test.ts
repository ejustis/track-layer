import { describe, it, expect } from 'vitest';
import { writeArrayBuffer } from 'geotiff';
import { decodeGeoTIFF } from '../src/terrain/imports';
import { resampleImage, makeGrid, applyBrush, sample } from '../src/terrain/heightgrid';
import { generateTerrain, defaultNoise } from '../src/terrain/noise';
import { fitTerrain, levelsFor } from '../src/terrain/fit';
import { flatFit } from './helpers';
import { getCatalog } from '../src/catalog/catalog';
import { buildChain } from '../src/track/solver';
import { worldPieces } from '../src/track/layout';

describe('terrain', () => {
  it('reads a GeoTIFF', async () => {
    const w = 4, h = 3;
    const values = [100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210]; // 8-bit samples (the writer default)
    const buf = await writeArrayBuffer(values, { width: w, height: h });
    const img = await decodeGeoTIFF(buf as ArrayBuffer);
    expect(img.width).toBe(4);
    expect(img.minElevation).toBe(100);
    expect(img.maxElevation).toBe(210);
    expect(img.data[11]).toBeCloseTo(1);
  });
  it('resamples with stretch / fit / crop', () => {
    const src = new Float32Array([0, 1, 0, 1]);
    for (const mode of ['stretch', 'fit', 'crop'] as const) {
      const g = resampleImage(src, 2, 2, 100, 50, 5, mode, 10, 2);
      expect(g.nx).toBe(21);
      expect(Math.max(...g.h)).toBeLessThanOrEqual(12.0001);
    }
  });
  it('noise is deterministic per seed', () => {
    const a = generateTerrain(100, 100, 5, defaultNoise), b = generateTerrain(100, 100, 5, defaultNoise);
    expect(Array.from(a.h)).toEqual(Array.from(b.h));
    const c = generateTerrain(100, 100, 5, { ...defaultNoise, seed: 2 });
    expect(Array.from(a.h)).not.toEqual(Array.from(c.h));
  });
  it('brushes raise and flatten', () => {
    const g = makeGrid(100, 100, 1, 0, 0, 10);
    applyBrush(g, 'raise', 50, 50, 10, 2);
    expect(sample(g, 50, 50)).toBeCloseTo(12);
    applyBrush(g, 'flatten', 50, 50, 20, 1, 10);
    expect(sample(g, 50, 50)).toBeCloseTo(10);
  });
  it('flattens the formation, raises embankments and finds a tunnel', () => {
    const N = getCatalog('N');
    const { pieces } = buildChain(N, { x: 100, y: 300, h: 0 }, Array.from({ length: 4 }, () => ({ piece: 'S248', mirror: false })));
    const g = makeGrid(1200, 600, 2, 0, 0, 5);
    // a hill over the middle of the line
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) { const x = i * 2; g.h[j * g.nx + i] = 5 + Math.max(0, 100 - Math.abs(x - 600) * 0.5); }
    const fp = flatFit(N);
    const r = fitTerrain(N, g, worldPieces(N, { pieces }), fp);
    expect(sample(r.grid, 150, 300)).toBeCloseTo(fp.formationHeight); // embankment raised to the formation
    expect(r.runs.length).toBe(1);
    expect(r.samples.some((s) => s.kind === 'tunnel')).toBe(true);
    // overriding the piece under the hill forces a cut
    const forced = pieces.map((p) => ({ ...p, section: 'cut' as const }));
    expect(fitTerrain(N, g, worldPieces(N, { pieces: forced }), fp).runs.length).toBe(0);
  });
});

describe('bank smoothing', () => {
  it('rounds the bank foot and top without raising the cut bank', () => {
    const N = getCatalog('N');
    const { pieces } = buildChain(N, { x: 100, y: 100, h: 0 }, Array.from({ length: 4 }, () => ({ piece: 'S248', mirror: false })));
    // a hillside rising at about 20° right beside the line, flattening to a plateau at 70 mm: the
    // bank cuts into it, leaving a crease at its foot and top unless smoothed
    const g = makeGrid(1200, 400, 1, 0, 0, 12);
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = Math.min(70, 12 + Math.max(0, j - 100) * 0.36);
    const wps = worldPieces(N, { pieces });
    const sharp = fitTerrain(N, g, wps, { ...flatFit(N), bankBlend: 0 }).grid;
    const soft = fitTerrain(N, g, wps, flatFit(N)).grid;
    const col = (gr: typeof g) => Array.from({ length: 200 }, (_, j) => gr.h[(100 + j) * gr.nx + 600]);
    const a = col(sharp), b = col(soft);
    for (let j = 0; j < 200; j++) expect(b[j]).toBeLessThanOrEqual(a[j] + 1e-4); // never less clearance
    // largest change in slope between neighbouring cells: a sharp crease vs a gentle curve
    const crease = (v: number[]) => { let m = 0; for (let j = 1; j < v.length - 1; j++) m = Math.max(m, Math.abs(v[j + 1] - 2 * v[j] + v[j - 1])); return m; };
    expect(crease(b.slice(0, 120))).toBeLessThan(crease(a.slice(0, 120)) * 0.3); // bank region only (the hill has its own edge)
    expect(b[0]).toBeCloseTo(flatFit(N).formationHeight); // track bed still flat
  });
});

describe('bore', () => {
  it('contains the whole clearance box', () => {
    for (const scale of ['N', 'HO'] as const) {
      const cat = getCatalog(scale);
      const lv = levelsFor(cat, flatFit(cat));
      const half = cat.constants.clearance.width / 2;
      const roofAtCorner = lv.boreWallTop + (lv.boreHalfWidth - half);
      expect(roofAtCorner).toBeGreaterThanOrEqual(lv.clearanceTop);
      expect(lv.boreHalfWidth).toBeGreaterThan(half);
    }
  });
});

describe('tunnel objects', () => {
  const N = getCatalog('N');
  const line = () => buildChain(N, { x: 100, y: 300, h: 0 }, Array.from({ length: 4 }, () => ({ piece: 'S248', mirror: false }))).pieces;
  it('make a tunnel and raise a mountain on flat ground', () => {
    const g = makeGrid(1200, 600, 2, 0, 0, 12);
    const fp = flatFit(N);
    const lv = levelsFor(N, fp);
    const r = fitTerrain(N, g, worldPieces(N, { pieces: line() }), fp, [{ id: 't', x: 600, y: 300, rot: 0, length: 300, width: 100 }]);
    expect(r.runs.length).toBe(1);
    expect(r.runs[0].length).toBeGreaterThan(250);
    expect(r.runs[0].portals.length).toBe(2);
    // enough ground over the bore, and the flat ground away from it is untouched
    expect(sample(r.grid, 600, 300 + lv.boreHalfWidth)).toBeGreaterThanOrEqual(lv.boreTop + fp.roofMin);
    expect(sample(r.grid, 600, 30)).toBeCloseTo(12);
  });
  it('"Force tunnel" on low ground raises the terrain too', () => {
    const g = makeGrid(1200, 600, 2, 0, 0, 12);
    const fp = flatFit(N);
    const pieces = line();
    pieces[1].section = 'tunnel';
    const r = fitTerrain(N, g, worldPieces(N, { pieces }), fp);
    expect(r.runs.length).toBe(1);
    expect(sample(r.grid, 100 + 248 * 1.5, 300 + 20)).toBeGreaterThan(levelsFor(N, fp).boreTop);
  });
});

describe('preview resolution', () => {
  it('picks a coarser cell for editing and resamples brush edits between lattices', async () => {
    const { previewCell, addEdits, projectTerrain } = await import('../src/project/derive');
    const { defaultProject } = await import('../src/project/defaults');
    const { parametricBoard } = await import('../src/board/board');
    const { packFloats } = await import('../src/project/store');
    const p = defaultProject('N');
    p.board.spec = { width: 1000, length: 650, corners: [] };
    p.terrain.source = 'flat';
    p.terrain.flatHeight = 10;
    const board = parametricBoard(p.board.spec);
    expect(previewCell(p, board)).toBe(2);
    // edits painted on the 2 mm preview lattice: +5 mm everywhere
    const edits = makeGrid(1000, 650, 2, 0, 0, 5);
    const assets = new Map([['e', packFloats(edits.h)]]);
    p.terrain.editsAsset = 'e';
    p.terrain.editsLattice = { cell: 2, nx: edits.nx, ny: edits.ny };
    const full = projectTerrain(p, assets, board, 1);
    expect(full.cell).toBe(1);
    expect(sample(full, 333, 222)).toBeCloseTo(15);
    expect(sample(addEdits(makeGrid(100, 100, 2, 0, 0, 3), { ...edits }), 50, 50)).toBeCloseTo(8);
  });
});
