import { describe, it, expect } from 'vitest';
import { getManifold } from '../src/geometry/manifold';
import { buildParts } from '../src/pipeline/build';
import { DEMOS } from '../src/project/demos';
import { projectBoard, projectTerrain } from '../src/project/derive';
import { manifoldFromTriMesh } from '../src/geometry/mesh';
import { estimate } from '../src/pipeline/filament';

describe('removable tunnel lids on a grade', () => {
  it('prints every tile and lid in one piece, with the pin holes where the lid meets the base', async () => {
    const wasm = await getManifold();
    // the Mountain viaduct with its track climbing, so the lid's split rises with the track
    const p = DEMOS.find((d) => d.id === 'mountain-viaduct')!.make(), board = projectBoard(p);
    p.fit.maxGrade = 2; p.lids.mode = 'removable';
    const out = await buildParts(wasm, {
      scale: p.scale, layout: p.layout, tunnels: p.tunnels, bridges: p.bridges, areas: p.areas, board: board.rings, boardHoles: board.holes,
      terrain: projectTerrain(p, new Map(), board, 2), fit: p.fit, printer: p.printer, print: p.print, joints: p.joints, fixing: p.fixing, lids: p.lids,
      models: [], meshes: {}, skipGlobalParts: true,
    });
    expect(out.fit.riseGrid.max).toBeGreaterThan(5);
    expect(out.lidTiles.length).toBeGreaterThan(0);
    for (const part of out.parts) {
      const m = manifoldFromTriMesh(wasm, part.mesh).manifold;
      // (no paper-thin sheets on the seams or at the split, and no pin holes buried in the base under
      // the lid, which stood as separate shells inside it)
      expect(`${part.name}: ${m.decompose().length} piece(s)`).toBe(`${part.name}: 1 piece(s)`);
      // (its volume, and the sparse infill in it, for the filament estimate)
      expect(part.volume / m.volume()).toBeCloseTo(1, 4);
      expect(part.sparse[0]).toBeLessThan(part.volume);
      for (let k = 1; k < part.sparse.length; k++) expect(part.sparse[k]).toBeLessThanOrEqual(part.sparse[k - 1] + 1e-6);
    }
    // OrcaSlicer lays about half of these tiles' solid volume (two walls, 10 % infill); a bigger
    // nozzle's thicker walls never take less
    const solid = out.parts.reduce((s, x) => s + x.volume * x.qty, 0);
    const e4 = estimate(out.parts, 0.4, p.filament), e6 = estimate(out.parts, 0.6, p.filament);
    expect(e4.volume).toBeGreaterThan(0.4 * solid);
    expect(e4.volume).toBeLessThan(0.65 * solid);
    expect(e6.volume).toBeGreaterThanOrEqual(e4.volume - 1e-6);
    expect(e6.hours).toBeLessThan(e4.hours);
  }, 300000);
});
