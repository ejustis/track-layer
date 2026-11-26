import { it } from 'vitest';
import { generateTerrain, defaultNoise } from '../../src/terrain/noise';
it('bench: generateTerrain repeat', () => {
  for (let r = 0; r < 4; r++) for (const cell of [2, 1]) {
    const t = performance.now();
    generateTerrain(1000, 650, cell, { ...defaultNoise, maxHeight: 110 });
    console.log(`gen cell ${cell} run ${r}: ${(performance.now() - t).toFixed(0)} ms`);
  }
});
