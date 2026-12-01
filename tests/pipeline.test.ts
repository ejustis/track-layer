import { describe, it, expect } from 'vitest';
import { getManifold } from '../src/geometry/manifold';
import { getCatalog } from '../src/catalog/catalog';
import { buildChain } from '../src/track/solver';
import { parametricBoard } from '../src/board/board';
import { makeGrid } from '../src/terrain/heightgrid';
import { buildParts } from '../src/pipeline/build';
import { defaultProject } from '../src/project/defaults';
import { manifoldFromTriMesh } from '../src/geometry/mesh';
import { computeTiling, placeCuts } from '../src/pipeline/tiling';

const N = getCatalog('N');

function circleLayout() {
  const moves = Array.from({ length: 8 }, () => ({ piece: 'R249-45', mirror: false }));
  const { pieces } = buildChain(N, { x: 350 - 0, y: 280 - 249, h: 0 }, moves);
  return { pieces };
}

/** Terrain with a ridge across the middle so part of the circle tunnels. */
function ridgeTerrain() {
  const g = makeGrid(700, 560, 2, 0, 0, 12);
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const x = i * g.cell;
    g.h[j * g.nx + i] = 12 + Math.max(0, 75 - Math.abs(x - 600) * 1.2);
  }
  return g;
}

describe('tiling', () => {
  it('places cuts within the usable span', () => {
    const cuts = placeCuts(0, 1000, 240, () => 0);
    expect(cuts.length).toBe(6);
    for (let k = 1; k < cuts.length; k++) expect(cuts[k] - cuts[k - 1]).toBeLessThanOrEqual(240 + 1e-6);
  });
  it('avoids features when moving cut lines', () => {
    const cost = (v: number) => (Math.abs(v - 500) < 40 ? 10 : 0);
    const cuts = placeCuts(0, 1000, 600, cost);
    expect(Math.abs(cuts[1] - 500)).toBeGreaterThanOrEqual(39);
  });
  it('clips to a rounded board and names tiles', async () => {
    const wasm = await getManifold();
    const b = parametricBoard({ width: 700, length: 560, corners: [{ style: 'round', radius: 100 }] });
    const t = computeTiling(wasm, b.rings, { bedX: 256, bedY: 256, maxZ: 250, margin: 5 }, 0, []);
    expect(t.tiles.map((x) => x.id)).toContain('A1');
    expect(t.seams.length).toBeGreaterThan(0);
  });
});

describe('pipeline', () => {
  it('builds watertight tiles with a tunnel and lids', async () => {
    const wasm = await getManifold();
    const p = defaultProject('N');
    p.fit.maxGrade = 0; // the ridge is low enough that a graded track would climb over it
    p.print.cell = 2;
    p.joints.style = 'magnets';
    p.fixing.style = 'screws';
    const out = await buildParts(wasm, {
      scale: 'N', layout: circleLayout(), board: parametricBoard({ width: 700, length: 560, corners: [] }).rings, boardHoles: [],
      terrain: ridgeTerrain(), fit: p.fit, printer: p.printer, print: p.print, joints: p.joints, fixing: p.fixing, lids: p.lids,
      models: [{ id: 'm', name: 'pad', shape: 'box', size: [40, 30, 10], pos: [120, 280, 5], rot: [0, 0, 0], scale: [1, 1, 1], mode: 'add', extendBase: true, sink: 0, separate: false, clearance: null, depthLimit: 2, protectTrack: true, hullFallback: false }],
      meshes: {},
    });
    expect(out.fit.runs.length).toBeGreaterThan(0);
    expect(out.lidTiles.length).toBeGreaterThan(0);
    const tiles = out.parts.filter((x) => x.kind === 'tile' || x.kind === 'layer');
    expect(tiles.length).toBeGreaterThanOrEqual(6);
    for (const part of out.parts) {
      const m = manifoldFromTriMesh(wasm, part.mesh).manifold;
      expect(m.status()).toBe('NoError');
      expect(m.volume()).toBeGreaterThan(0);
    }
    expect(out.joints.length).toBeGreaterThan(0);
    expect(out.hardware.some((h) => h.item.includes('magnet'))).toBe(true);
    console.log(out.warnings.join('\n'));
    console.log(out.parts.map((x) => `${x.name} ${x.size.map((v) => v.toFixed(0)).join('x')} ${x.fits}`).join('\n'));
  });
});

describe('pipeline options', () => {
  it('puzzle tabs, board pins, solid lids, subtractive and separate models stay watertight', async () => {
    const wasm = await getManifold();
    const p = defaultProject('N');
    p.print.cell = 2;
    p.joints.style = 'puzzle';
    p.fixing.style = 'pins';
    p.fixing.pins.useBoardHoles = true;
    p.lids.mode = 'solid';
    const board = parametricBoard({ width: 700, length: 560, corners: [{ style: 'chamfer', size: 60 }] });
    const holes = [{ x: 100, y: 100, diameter: 3 }, { x: 600, y: 460, diameter: 3 }, { x: 350, y: 280, diameter: 3 }];
    const base = { id: '', name: '', size: [30, 30, 12] as [number, number, number], rot: [0, 0, 20] as [number, number, number], scale: [1, 1, 1] as [number, number, number], extendBase: true, sink: 0, clearance: null, depthLimit: 3, protectTrack: true, hullFallback: false };
    const out = await buildParts(wasm, {
      scale: 'N', layout: circleLayout(), board: board.rings, boardHoles: holes,
      terrain: ridgeTerrain(), fit: p.fit, printer: p.printer, print: p.print, joints: p.joints, fixing: p.fixing, lids: p.lids,
      models: [
        { ...base, id: 'a', name: 'pond', shape: 'cylinder', pos: [350, 300, 6], mode: 'sub', separate: false },
        { ...base, id: 'b', name: 'hut', shape: 'box', pos: [200, 300, 12], mode: 'add', separate: true },
      ],
      meshes: {},
    });
    expect(out.lidTiles.length).toBe(0);
    expect(out.parts.some((x) => x.name === 'model-hut')).toBe(true);
    expect(out.fixings.every((f) => f.fromBoard)).toBe(true);
    expect(out.fixings.length).toBeGreaterThan(0);
    expect(out.joints.some((j) => j.style === 'puzzle')).toBe(true);
    for (const part of out.parts) {
      const m = manifoldFromTriMesh(wasm, part.mesh).manifold;
      expect(m.status()).toBe('NoError');
    }
  });
});

describe('test-fit build', () => {
  it('builds a capped strip of each of two neighbouring tiles along their seam', async () => {
    const wasm = await getManifold();
    const p = defaultProject('N');
    p.print.cell = 2;
    p.joints.style = 'magnets';
    const base = {
      scale: 'N' as const, layout: circleLayout(), board: parametricBoard({ width: 700, length: 560, corners: [] }).rings, boardHoles: [],
      terrain: ridgeTerrain(), fit: p.fit, printer: p.printer, print: p.print, joints: p.joints, fixing: p.fixing, lids: p.lids, models: [], meshes: {},
    };
    const out = await buildParts(wasm, { ...base, testFit: { a: 'A2', b: 'B2', depth: 30, capHeight: 25 } });
    expect(out.testFit?.seamLength).toBeGreaterThan(100);
    const tests = out.parts.filter((x) => x.kind === 'test');
    expect(tests.map((x) => x.name).sort()).toEqual(['test-A2', 'test-B2']);
    const seamX = out.tiling.xs[1];
    for (const part of tests) {
      const m = manifoldFromTriMesh(wasm, part.mesh).manifold;
      expect(m.status()).toBe('NoError');
      expect(part.world.max[2]).toBeLessThanOrEqual(25.001);
      expect(Math.min(Math.abs(part.world.min[0] - seamX), Math.abs(part.world.max[0] - seamX))).toBeLessThan(0.5); // touches the seam
      expect(part.size[0]).toBeLessThanOrEqual(30.5);
    }
    expect(out.joints.every((j) => [j.a, j.b].sort().join() === 'A2,B2')).toBe(true);
    await expect(buildParts(wasm, { ...base, testFit: { a: 'A1', b: 'C3', depth: 30, capHeight: null } })).rejects.toThrow(/don't share an edge/);
  });
});
