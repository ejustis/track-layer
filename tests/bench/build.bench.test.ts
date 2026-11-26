import { it } from 'vitest';
import { getManifold } from '../../src/geometry/manifold';
import { getCatalog } from '../../src/catalog/catalog';
import { ovalCandidates } from '../../src/track/solver';
import { parametricBoard } from '../../src/board/board';
import { generateTerrain, defaultNoise } from '../../src/terrain/noise';
import { buildParts } from '../../src/pipeline/build';
import { defaultProject } from '../../src/project/defaults';

it('bench: build 4 tiles', async () => {
  (globalThis as any).__perf = !!(globalThis as any).process?.env.PERF;
  const wasm = await getManifold();
  const N = getCatalog('N');
  const board = parametricBoard({ width: 1000, length: 650, corners: [] }).rings;
  const layout = ovalCandidates(N, { '20-000': 2, '20-020': 1, '20-100': 2 }, board, 15)[0].layout;
  const p = defaultProject('N');
  p.joints.style = 'magnets'; p.fixing.style = 'screws';
  const terrain = generateTerrain(1000, 650, 1, { ...defaultNoise, maxHeight: 110, seed: 7, baseHeight: 12 });
  const input: any = { scale: 'N', layout, tunnels: [{ id: 't', x: 500, y: 590, rot: 0, length: 250, width: 100 }], board, boardHoles: [], terrain, fit: p.fit, printer: p.printer, print: p.print, joints: p.joints, fixing: p.fixing, lids: p.lids, models: [], meshes: {}, onlyTiles: ['B3', 'C3', 'D3', 'C2'] };
  for (let r = 0; r < ((globalThis as any).process?.env.PERF ? 1 : 2); r++) {
    const t = performance.now();
    const out = await buildParts(wasm, input);
    console.log(`build run ${r}: ${((performance.now() - t) / 1000).toFixed(2)} s, ${out.parts.length} parts`);
  }
});
