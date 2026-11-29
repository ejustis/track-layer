import { describe, it, expect } from 'vitest';
import { getCatalog, validateCatalog, parseInventory } from '../src/catalog/catalog';
import { checkLayout, placeAt, worldPiece, worldPieces, centreSamples } from '../src/track/layout';
import { buildChain, ovalCandidates, ovalSidingCandidates, figure8Candidates, fillGap, hybridFill } from '../src/track/solver';
import { parametricBoard } from '../src/board/board';

const N = getCatalog('N');
const HO = getCatalog('HO');

describe('catalog', () => {
  it('is internally consistent', () => {
    expect(validateCatalog(N)).toEqual([]);
    expect(validateCatalog(HO)).toEqual([]);
  });
  it('parses inventory text', () => {
    const r = parseInventory(N, '20-000 x2\n20-100 x2, 99-999 1');
    expect(r.inventory).toEqual({ '20-000': 2, '20-100': 2 });
    expect(r.unknown).toEqual(['99-999']);
  });
});

describe('track geometry', () => {
  it('8 x R249-45 closes a circle', () => {
    const moves = Array.from({ length: 8 }, () => ({ piece: 'R249-45', mirror: false }));
    const { pieces, end } = buildChain(N, { x: 0, y: 0, h: 0 }, moves);
    expect(Math.hypot(end.x, end.y)).toBeLessThan(1e-6);
    const chk = checkLayout(N, { pieces }, { '20-100': 2 }, null, 0);
    expect(chk.closed).toBe(true);
    expect(chk.overlaps).toEqual([]);
  });
  it('placeAt joins ends', () => {
    const a = placeAt(N, 'S248', { x: 0, y: 0, h: 30 });
    const wa = worldPiece(N, a);
    expect(wa.ends[0].h).toBeCloseTo(-150);
    expect(wa.ends[1].x).toBeCloseTo(248 * Math.cos(Math.PI / 6));
  });
  it('detects overlaps', () => {
    const a = placeAt(N, 'S248', { x: 0, y: 0, h: 0 });
    const b = placeAt(N, 'S248', { x: 0, y: 5, h: 0 });
    const chk = checkLayout(N, { pieces: [a, b] }, {}, null, 0);
    expect(chk.overlaps.length).toBe(1);
    expect(chk.inventory.exceeded).toBe(true);
  });
  it('#4 crossover gives ~33mm spacing', () => {
    const t = worldPiece(N, placeAt(N, 'EP481-15L', { x: 0, y: 0, h: 0 }));
    expect(2 * t.ends[2].y).toBeCloseTo(32.8, 0);
  });
});

describe('solver', () => {
  const board = parametricBoard({ width: 1200, length: 600, corners: [] }).rings;
  it('finds an oval in a 1200x600 board', () => {
    const inv = { '20-000': 1, '20-100': 2, '20-020': 1 };
    const c = ovalCandidates(N, inv, board, 10);
    expect(c.length).toBeGreaterThan(0);
    expect(c[0].closureError).toBe(0);
  });
  it('finds an oval with a passing siding', () => {
    const inv = { '20-000': 2, '20-020': 2, '20-030': 2, '20-040': 2, '20-100': 2, '20-170': 2, '20-220': 1, '20-221': 1 };
    const c = ovalSidingCandidates(N, inv, parametricBoard({ width: 1500, length: 700, corners: [] }).rings, 10);
    expect(c.length).toBeGreaterThan(0);
  });
  it('fills a gap of two straights', () => {
    const sol = fillGap(N, { x: 0, y: 0, h: 0 }, { x: 372, y: 0, h: 180 }, { S248: 2, S124: 2 }, 4);
    expect(sol.length).toBeGreaterThan(0);
    expect(sol[0].length).toBe(2);
  });
  it('hybrid fill closes a half circle', () => {
    const moves = Array.from({ length: 4 }, () => ({ piece: 'R249-45', mirror: false }));
    const { pieces } = buildChain(N, { x: 0, y: 0, h: 0 }, moves);
    pieces.forEach((p) => (p.pinned = true));
    const r = hybridFill(N, { pieces }, { '20-100': 2 });
    expect(r.filled).toBe(1);
    expect(checkLayout(N, r.layout, { '20-100': 2 }, null, 0).closed).toBe(true);
  });
  it('figure-8 template runs', () => {
    const inv = { '20-100': 3, '20-020': 2, '20-040': 2, '20-320': 1 };
    const c = figure8Candidates(N, inv, parametricBoard({ width: 1400, length: 800, corners: [] }).rings, 5);
    // may or may not close within tolerance depending on catalog values; must not throw
    expect(Array.isArray(c)).toBe(true);
  });
});

describe('real-world sizes', () => {
  // An 814 mm coffee-table board measured with Kato 20-100 (R249) curves: about 21.5 mm from roadbed to edge.
  it('R249 oval on an 814 board leaves ~21.5 mm to each edge', () => {
    const C = { piece: 'R249-45', mirror: false }, s = (piece: string) => ({ piece, mirror: false });
    const side = [s('S248'), C, C, s('S62'), s('S124'), s('S62'), C, C];
    const { pieces, end } = buildChain(N, { x: 0, y: 0, h: 0 }, [...side, ...side]);
    expect(Math.hypot(end.x, end.y)).toBeLessThan(1e-6);
    const pts = () => centreSamples(worldPieces(N, { pieces })).flat();
    const x0 = Math.min(...pts().map((p) => p.x)), y0 = Math.min(...pts().map((p) => p.y));
    for (const p of pieces) { p.x += 34 - x0; p.y += 34 - y0; }
    const all = pts(), hw = N.constants.roadbedWidth / 2;
    const gaps = [Math.min(...all.map((p) => p.x)) - hw, 814 - Math.max(...all.map((p) => p.x)) - hw,
      Math.min(...all.map((p) => p.y)) - hw, 814 - Math.max(...all.map((p) => p.y)) - hw];
    for (const g of gaps) { expect(g).toBeGreaterThanOrEqual(20); expect(g).toBeLessThanOrEqual(25); }
    const board = parametricBoard({ width: 814, length: 814, corners: Array(4).fill({ style: 'chamfer', size: 50 }) }).rings;
    const chk = checkLayout(N, { pieces }, { '20-000': 2, '20-020': 1, '20-040': 1, '20-100': 2 }, board, 10);
    expect(chk.ok).toBe(true);
  });
});
