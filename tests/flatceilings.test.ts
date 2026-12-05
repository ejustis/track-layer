import { describe, it, expect } from 'vitest';
import { getManifold } from '../src/geometry/manifold';
import { getCatalog } from '../src/catalog/catalog';
import { buildChain } from '../src/track/solver';
import { parametricBoard } from '../src/board/board';
import { makeGrid } from '../src/terrain/heightgrid';
import { buildParts } from '../src/pipeline/build';
import { flatCeilingCavity } from '../src/pipeline/cavity';
import { defaultProject } from '../src/project/defaults';
import type { TriMesh } from '../src/geometry/mesh';

const N = getCatalog('N');

/** Area (mm²) of downward faces above the bed tilted between flat and 45°: the ones a slicer supports. */
function tiltedOverhang(tm: TriMesh): number {
  const v = tm.positions, ix = tm.indices;
  let area = 0;
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    if (Math.min(v[a + 2], v[b + 2], v[c + 2]) < 0.5) continue;
    const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2];
    const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const l = Math.hypot(nx, ny, nz);
    if (!l) continue;
    const cz = nz / l;
    // flat (a bridge) up to 2° off; steeper than 45° prints on its own
    if (cz < -Math.SQRT1_2 && cz > -Math.cos((2 * Math.PI) / 180)) area += l / 2;
  }
  return area;
}

describe('flat cavity ceilings', () => {
  it('gives each cell one flat ceiling no higher than the grid allows anywhere under it', async () => {
    const wasm = await getManifold();
    const g = makeGrid(100, 100, 2.5, 0, 0);
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = 4 + 0.3 * i * g.cell; // a slope along x
    for (let j = 8; j <= 12; j++) for (let i = 2; i <= 4; i++) g.h[j * g.nx + i] = -0.5; // a spot that stays solid
    const cav = flatCeilingCavity(wasm, g, [0, 0], [100, 100], 25, 0.1)!;
    expect(cav.status()).toBe('NoError');
    const mesh = cav.getMesh();
    const vp = mesh.vertProperties, np = mesh.numProp;
    // every vertex is at the bottom (-1) or on a flat ceiling, never above what the grid allows there
    // (the slope rises with x, and a ceiling sits at the lowest corner of the squares under it)
    const heights = new Set<number>();
    for (let k = 0; k < vp.length; k += np) {
      const z = vp[k + 2];
      if (Math.abs(z + 1) < 1e-4) continue;
      heights.add(+z.toFixed(4));
      expect(z).toBeLessThanOrEqual(4 + 0.3 * vp[k] - 0.1 + 1e-3);
    }
    // one ceiling height per 25 mm cell at most (a ceiling following the slope would have dozens)
    expect(heights.size).toBeGreaterThan(1);
    expect(heights.size).toBeLessThanOrEqual(16);
    // the solid spot is left out of the hollow
    expect(cav.slice(1).area()).toBeLessThan(100 * 100 - 3 * 2.5 * 5 * 2.5 + 1);
  });

  it('leaves hollow tiles on sloping ground with no tilted overhangs', async () => {
    const wasm = await getManifold();
    const p = defaultProject('N');
    p.fit.maxGrade = 0;
    p.print.cell = 2;
    p.print.hollow = true;
    const moves = Array.from({ length: 8 }, () => ({ piece: 'R249-45', mirror: false }));
    const { pieces } = buildChain(N, { x: 350, y: 280 - 249, h: 0 }, moves);
    // rolling ground: slopes in both directions
    const g = makeGrid(700, 560, 2, 0, 0, 12);
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
      const x = i * g.cell, y = j * g.cell;
      g.h[j * g.nx + i] = 30 + 14 * Math.sin(x / 70) * Math.cos(y / 55);
    }
    const out = await buildParts(wasm, {
      scale: 'N', layout: { pieces }, board: parametricBoard({ width: 700, length: 560, corners: [] }).rings, boardHoles: [],
      terrain: g, fit: p.fit, printer: p.printer, print: p.print, joints: p.joints, fixing: p.fixing, lids: p.lids, models: [], meshes: {},
      onlyTiles: ['A1', 'B2'],
    });
    const tiles = out.parts.filter((x) => x.kind === 'tile' || x.kind === 'layer');
    expect(tiles.length).toBe(2);
    for (const t of tiles) {
      expect(tiltedOverhang(t.mesh)).toBeLessThan(5);
      // still hollow: well under the solid tile's volume
      expect(t.volume).toBeLessThan(0.6 * t.size[0] * t.size[1] * 30);
    }
  });
});
