import { it } from 'vitest';
import { generateTerrain, defaultNoise } from '../../src/terrain/noise';
import { newArea, Area, roadLine } from '../../src/scenery/areas';
import { windTrail, updateRoutes } from '../../src/scenery/switchbacks';
import { applyAreas } from '../../src/scenery/flatten';

// Run with `npm run bench`: long roads and paths with switchbacks on hilly ground, at preview resolution.
it('bench: switchbacks on long roads and paths', () => {
  const g = generateTerrain(1600, 1000, 2, { ...defaultNoise, maxHeight: 160, baseHeight: 12, seed: 3 });
  const pts: [number, number][] = [[60, 80], [500, 900], [900, 120], [1300, 880], [1540, 100]];
  const mk = (kind: 'trail' | 'road'): Area => ({ ...newArea(kind, kind, pts, 160, 1), curve: undefined, switchbacks: true });
  for (const kind of ['trail', 'road'] as const) {
    const a = mk(kind);
    for (let r = 0; r < 2; r++) {
      let t = performance.now();
      const w = windTrail(g, a, 160);
      const tw = performance.now() - t;
      a.route = undefined; updateRoutes([a], g, 160, 'b' + r);
      t = performance.now();
      applyAreas(g, [a], 30, 160);
      const ta = performance.now() - t;
      console.log(`${kind} run ${r}: wind ${tw.toFixed(0)} ms (${w.pts.length} pts, ${w.hairpins} hairpins), route ${roadLine(a).length} pts, flatten ${ta.toFixed(0)} ms`);
    }
    const plain = { ...mk(kind), switchbacks: undefined };
    const t = performance.now(); applyAreas(g, [plain], 30, 160);
    console.log(`${kind} without switchbacks: flatten ${(performance.now() - t).toFixed(0)} ms`);
  }
}, 600000);
