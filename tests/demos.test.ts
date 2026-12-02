import { describe, it, expect } from 'vitest';
import { DEMOS } from '../src/project/demos';
import { getCatalog } from '../src/catalog/catalog';
import { checkLayout, worldPieces } from '../src/track/layout';
import { projectBoard, projectTerrain } from '../src/project/derive';
import { fitTerrain } from '../src/terrain/fit';
import { areaIssues } from '../src/scenery/checks';
import { migrate } from '../src/project/store';

describe('demo layouts', () => {
  for (const d of DEMOS) it(`${d.name}: closed track, inside the board, bridges where the water is`, () => {
    const p = migrate(JSON.parse(JSON.stringify(d.make())));
    const cat = getCatalog(p.scale);
    const board = projectBoard(p);
    const chk = checkLayout(cat, p.layout, p.inventory, board.rings, p.board.trackMargin);
    expect(chk.closed).toBe(true);
    expect(chk.outside.length).toBe(0);
    expect(chk.overlaps.length).toBe(0);
    expect(chk.inventory.exceeded).toBe(false);
    const issues = areaIssues(p.areas, worldPieces(cat, p.layout), board.rings, cat.constants.roadbedWidth, cat.ratio).filter((x) => x.level !== 'info');
    expect(issues.map((x) => x.text)).toEqual([]);
    const fit = fitTerrain(cat, projectTerrain(p, new Map(), board, 4), worldPieces(cat, p.layout), p.fit, p.tunnels, p.areas, p.bridges);
    console.log(d.name, 'bridges', fit.bridges.map((b) => `${b.length.toFixed(0)}${b.water ? 'w' : ''}/${b.piers.length}`).join(' '), 'tunnels', fit.runs.map((r) => r.length.toFixed(0)).join(' '));
    expect(fit.bridges.length).toBeGreaterThanOrEqual(1);
    // nothing printed thinner than the minimum floor (river beds, insets, the ground under bridges)
    let lowest = Infinity;
    for (const v of fit.grid.h) lowest = Math.min(lowest, v);
    expect(lowest).toBeGreaterThanOrEqual(p.print.minFloor - 0.01);
  }, 60000);
});
