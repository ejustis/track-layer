import { describe, it, expect } from 'vitest';
import { recommend, printedVolume, estimate, formatHours, formatGrams, defaultFilament, NOZZLES } from '../src/pipeline/filament';
import { migrate } from '../src/project/store';

describe('settings for a nozzle', () => {
  it('makes walls and ribs a whole number of lines, at least 1.2 mm and two lines', () => {
    for (const n of NOZZLES) {
      const r = recommend(n);
      const lines = r.print.wall / r.lineWidth;
      expect(Math.abs(lines - Math.round(lines))).toBeLessThan(0.02);
      expect(r.print.wall).toBeGreaterThanOrEqual(1.2 - 0.02);
      expect(r.wallLines).toBeGreaterThanOrEqual(2);
      expect(r.print.ribThickness).toBeCloseTo(2 * r.lineWidth, 2);
      expect(r.print.meshTolerance).toBeLessThanOrEqual(r.layer);
      expect(r.print.minFloor).toBeGreaterThanOrEqual(Math.max(2, 4 * r.layer) - 1e-9);
    }
  });
  it('gives the usual settings for 0.4 and 0.6 mm nozzles', () => {
    expect(recommend(0.4)).toMatchObject({ lineWidth: 0.45, layer: 0.2, wallLines: 3, print: { wall: 1.35, ribThickness: 0.9, ribSpacing: 30 } });
    expect(recommend(0.6)).toMatchObject({ lineWidth: 0.675, layer: 0.3, wallLines: 2, print: { wall: 1.35, ribThickness: 1.35, ribSpacing: 35 } });
  });
});

describe('filament estimate', () => {
  it('counts a thin wall as all skin and fills a thick block at the infill', () => {
    // a 100 × 50 × 1.35 mm wall: every bit of it is perimeters
    const wall = { volume: 100 * 50 * 1.35, area: 2 * (100 * 50 + 100 * 1.35 + 50 * 1.35) };
    expect(printedVolume(wall, 1.35, 15)).toBeCloseTo(wall.volume, 6);
    // a 40 mm cube: a 1.35 mm skin over its 9600 mm² surface, then 15 % of the rest
    const cube = { volume: 64000, area: 9600 };
    expect(printedVolume(cube, 1.35, 15)).toBeCloseTo(9600 * 1.35 + (64000 - 9600 * 1.35) * 0.15, 6);
    expect(printedVolume(cube, 1.35, 100)).toBeCloseTo(64000, 6);
  });
  it('adds up grams, metres and time over every copy of every part', () => {
    const f = { ...defaultFilament(), material: 'PLA' as const, flow: 5 };
    const e = estimate([{ name: 'a', qty: 2, volume: 1000, area: 100000 }, { name: 'pin', qty: 0, volume: 50, area: 5000 }], 0.4, f);
    expect(e.volume).toBeCloseTo(2000, 6);
    expect(e.grams).toBeCloseTo(2.48, 6);
    expect(e.metres).toBeCloseTo(2000 / (Math.PI * 0.875 ** 2) / 1000, 6);
    expect(e.hours).toBeCloseTo(2000 / 5 / 3600, 6);
    expect(e.parts[0].grams).toBeCloseTo(1.24, 6);
  });
  it('reads in words', () => {
    expect(formatGrams(850)).toBe('850 g');
    expect(formatGrams(12800)).toBe('12.8 kg');
    expect(formatHours(0.75)).toBe('45 min');
    expect(formatHours(3.5)).toBe('3 h 30 min');
    expect(formatHours(53)).toBe('2 d 5 h');
  });
  it('gives older projects a 0.4 mm nozzle and PLA+ filament', () => {
    const p = migrate({ version: 3, name: 'old', scale: 'N', printer: { bedX: 220, bedY: 220, maxZ: 250, margin: 5 } });
    expect(p.printer.nozzle).toBe(0.4);
    expect(p.printer.bedX).toBe(220);
    expect(p.filament).toMatchObject({ material: 'PLA+', diameter: 1.75, infill: 15 });
  });
});
