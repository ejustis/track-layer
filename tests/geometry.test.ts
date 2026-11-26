import { describe, it, expect } from 'vitest';
import { getManifold } from '../src/geometry/manifold';
import { heightfieldSolid, corridor, toTriMesh, manifoldFromTriMesh } from '../src/geometry/mesh';
import { writeSTL, readSTL, write3MF, read3MF } from '../src/geometry/io';
import { makeGrid } from '../src/terrain/heightgrid';
import { parametricBoard, insetBoard } from '../src/board/board';
import { polygonArea } from '../src/core';

describe('geometry', () => {
  it('heightfield solid is watertight with the right volume', async () => {
    const wasm = await getManifold();
    const g = makeGrid(20, 10, 1, 0, 0, 5);
    const m = heightfieldSolid(wasm, g, 0, g.nx - 1, 0, g.ny - 1);
    expect(m.status()).toBe('NoError');
    expect(m.volume()).toBeCloseTo(20 * 10 * 5, 3);
  });
  it('corridor unions rectangles', async () => {
    const wasm = await getManifold();
    const cs = corridor(wasm, [[[0, 0], [100, 0], [100, 100]]], 5);
    expect(cs.area()).toBeGreaterThan(1900);
    expect(cs.area()).toBeLessThan(2200);
  });
  it('STL and 3MF round trip', async () => {
    const wasm = await getManifold();
    const cube = wasm.Manifold.cube([10, 10, 10]);
    const tm = toTriMesh(cube);
    const back = readSTL(writeSTL(tm).buffer as ArrayBuffer);
    expect(manifoldFromTriMesh(wasm, back).manifold.volume()).toBeCloseTo(1000, 2);
    const z = write3MF([{ name: 'c', mesh: tm }]);
    expect(manifoldFromTriMesh(wasm, read3MF(z.buffer as ArrayBuffer)).manifold.volume()).toBeCloseTo(1000, 2);
  });
  it('parametric board corners', async () => {
    const wasm = await getManifold();
    const b = parametricBoard({ width: 1000, length: 500, corners: [{ style: 'round', radius: 100 }, { style: 'chamfer', size: 50 }, { style: 'square' }, { style: 'square' }] });
    const area = polygonArea(b.rings[0]);
    expect(area).toBeGreaterThan(0);
    expect(area).toBeCloseTo(500000 - (10000 - Math.PI * 2500) - 1250, -2);
    const inset = insetBoard(wasm, b, 10);
    expect(polygonArea(inset.rings[0])).toBeLessThan(area);
  });
});
