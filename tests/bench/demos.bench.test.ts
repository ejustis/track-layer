import { it } from 'vitest';
import { DEMOS } from '../../src/project/demos';
import { getCatalog } from '../../src/catalog/catalog';
import { worldPieces } from '../../src/track/layout';
import { projectBoard, projectTerrain, previewCell } from '../../src/project/derive';
import { fitTerrain } from '../../src/terrain/fit';
import { migrate } from '../../src/project/store';

// Run with `npm run bench`: the editing-resolution fit on each demo layout (rivers, roads, landforms).
it('bench: demo layouts, terrain + fit at preview resolution', () => {
  for (const d of DEMOS) {
    const p = migrate(JSON.parse(JSON.stringify(d.make())));
    const cat = getCatalog(p.scale);
    const board = projectBoard(p);
    const cell = previewCell(p, board);
    for (let r = 0; r < 3; r++) {
      let t = performance.now();
      const g = projectTerrain(p, new Map(), board, cell);
      const tg = performance.now() - t; t = performance.now();
      fitTerrain(cat, g, worldPieces(cat, p.layout), p.fit, p.tunnels, p.areas, p.bridges, p.print.minFloor);
      console.log(`${d.name} cell ${cell} run ${r}: terrain ${tg.toFixed(0)} ms, fit ${(performance.now() - t).toFixed(0)} ms`);
    }
  }
}, 120000);
