import { describe, it, expect } from 'vitest';
import { generateTerrain, defaultNoise, desertNoise } from '../src/terrain/noise';
import { DEMOS } from '../src/project/demos';
import { getCatalog } from '../src/catalog/catalog';
import { projectBoard, projectTerrain } from '../src/project/derive';
import { waterLevels } from '../src/scenery/flatten';
import { desertColour } from '../src/ui/theme';

const gen = (extra = {}) => generateTerrain(600, 400, 2, { ...defaultNoise, seed: 5, ...extra });

describe('desert terrain', () => {
  it('leaves ordinary terrain exactly as it was', () => {
    const a = gen(), b = gen({ basin: 0, terrace: 0, washes: 0 });
    expect(Array.from(b.h)).toEqual(Array.from(a.h));
  });
  it('basin floors flatten the low ground', () => {
    const plain = gen(), basin = gen({ basin: 0.8 });
    const lowShare = (h: Float32Array) => Array.from(h).filter((v) => v < defaultNoise.baseHeight + 0.1 * defaultNoise.maxHeight).length / h.length;
    expect(lowShare(basin.h)).toBeGreaterThan(lowShare(plain.h) * 1.5);
  });
  it('terraces make flat treads at the strata heights', () => {
    const t = gen({ terrace: 5, terraceSharp: 1 });
    // most slope ground sits near a band level: count heights within 0.5 mm of base + n × 5
    const near = Array.from(t.h).filter((v) => { const q = (v - defaultNoise.baseHeight) / 5; return Math.abs(q - Math.round(q)) * 5 < 0.5; }).length;
    expect(near / t.h.length).toBeGreaterThan(0.45);
  });
  it('dry washes cut channels into the low ground', () => {
    const p = { basin: 0.7 }, dry = gen(p), wet = gen({ ...p, washes: 1 });
    let cut = 0;
    for (let k = 0; k < dry.h.length; k++) if (dry.h[k] - wet.h[k] > 1) cut++;
    expect(cut).toBeGreaterThan(100);
    expect(cut / dry.h.length).toBeLessThan(0.25);
  });
  it('the desert preset and colours', () => {
    const d = desertNoise(3);
    expect(d.basin).toBeGreaterThan(0); expect(d.terrace).toBeGreaterThan(0); expect(d.washes).toBeGreaterThan(0);
    const [r, g, b] = desertColour(0, 0), [r2, , b2] = desertColour(1, 1);
    expect(r).toBeGreaterThan(b); expect(r2).toBeGreaterThan(b2);
    expect(r + g + b).toBeGreaterThan(desertColour(1, 1).reduce((x, y) => x + y, 0)); // sand paler than cliff rock
  });
  it('the Arizona demo has a waterfall off the rim', () => {
    const p = DEMOS.find((d) => d.id === 'painted-desert')!.make();
    const cat = getCatalog(p.scale), board = projectBoard(p), t = projectTerrain(p, new Map(), board, 4);
    const w = waterLevels(t, p.areas, cat.ratio, 4);
    const falls = [...w.rivers.values()].flatMap((r) => r.falls);
    expect(falls.length).toBeGreaterThan(0);
    expect(p.terrain.palette).toBe('desert');
    expect(p.areas.some((a) => a.kind === 'plateau') && p.areas.some((a) => a.kind === 'mesa') && p.areas.some((a) => a.kind === 'butte')).toBe(true);
  });
});

describe('desert terrain is always finite', () => {
  it('no NaN anywhere, whatever the seed', () => {
    for (const seed of [1, 23, 99, 1234]) {
      const g = generateTerrain(1500, 900, 3, desertNoise(seed));
      expect(Array.from(g.h).every((v) => Number.isFinite(v))).toBe(true);
    }
  });
});
