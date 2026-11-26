import { it } from 'vitest';
import { getCatalog } from '../../src/catalog/catalog';
import { ovalCandidates } from '../../src/track/solver';
import { parametricBoard } from '../../src/board/board';
import { generateTerrain, defaultNoise } from '../../src/terrain/noise';
import { fitTerrain, defaultFit } from '../../src/terrain/fit';
import { worldPieces } from '../../src/track/layout';

// Run with `npm run bench` (not part of `npm test`).
it('bench: terrain + fit on the default N board', () => {
  const N = getCatalog('N');
  const board = parametricBoard({ width: 1000, length: 650, corners: [] }).rings;
  const layout = ovalCandidates(N, { '20-000': 2, '20-020': 1, '20-100': 2 }, board, 15)[0].layout;
  for (const cell of [1, 2]) {
    let t = performance.now();
    const g = generateTerrain(1000, 650, cell, { ...defaultNoise, maxHeight: 110, baseHeight: 12 });
    const tg = performance.now() - t; t = performance.now();
    const fp = defaultFit(N);
    const tunnels = [{ id: 't', x: 500, y: 590, rot: 0, length: 250, width: 100 }];
    const r = fitTerrain(N, g, worldPieces(N, layout), fp, tunnels);
    const tf = performance.now() - t;
    console.log(`cell ${cell}: generate ${tg.toFixed(0)} ms, fit ${tf.toFixed(0)} ms, runs ${r.runs.map((x) => Math.round(x.length))}`);
  }
});
