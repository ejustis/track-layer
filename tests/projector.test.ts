import { describe, it, expect } from 'vitest';
import type { Vec2 } from '../src/core';
import { projectOnPolyline, polylineProjector } from '../src/scenery/areas';

// polylineProjector is a faster projectOnPolyline for grid scans: it must give exactly the same answer.
function rng(seed: number) { return () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32); }

describe('polylineProjector', () => {
  it('matches projectOnPolyline exactly, ties and degenerate segments included', () => {
    const r = rng(42);
    const lines: Vec2[][] = [
      [[0, 0], [100, 0]],
      [[0, 0], [0, 0], [50, 50], [50, 50], [100, 0]], // repeated points
      [[0, 0], [100, 0], [0, 0.0001], [100, 0.0002]], // folded back on itself (near ties)
      [[10, 10], [90, 10], [90, 90], [10, 90], [10, 10]], // closed square (exact ties at the centre)
      // a switchback route: long legs folding back on themselves, finely sampled
      Array.from({ length: 6 }, (_, leg) => Array.from({ length: 50 }, (_, k): Vec2 => [leg % 2 ? 100 - 2 * k : 2 * k, leg * 8 + k * 0.05])).flat(),
    ];
    for (let k = 0; k < 4; k++) { // wiggly lines like a resampled river
      const pts: Vec2[] = [];
      let x = r() * 50, y = r() * 50, a = r() * 6;
      for (let i = 0; i < 30 + k * 40; i++) { a += (r() - 0.5) * 0.6; x += Math.cos(a) * (1 + r() * 4); y += Math.sin(a) * (1 + r() * 4); pts.push([x, y]); }
      lines.push(pts);
    }
    let compared = 0;
    for (const line of lines) for (const reach of [Infinity, 15, 60]) {
      const project = polylineProjector(line, reach);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of line) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
      for (let y = y0 - 70; y <= y1 + 70; y += 3.1) for (let x = x0 - 70; x <= x1 + 70; x += 2.9) {
        const want = projectOnPolyline(line, x, y), got = project(x, y);
        if (want.d2 > reach * reach) { expect(got).toBeNull(); continue; }
        expect(got).not.toBeNull();
        for (const key of ['s', 'lateral', 'd2', 'beyond'] as const) if (!Object.is(got![key], want[key])) expect([x, y, key, got![key]]).toEqual([x, y, key, want[key]]);
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(10000);
  });
});

describe('pointAlong', () => {
  it('matches a linear walk along the line exactly', async () => {
    const { pointAlong } = await import('../src/scenery/areas');
    const r = rng(3);
    const line: Vec2[] = [[0, 0], [0, 0]];
    for (let i = 0; i < 200; i++) line.push([line[line.length - 1][0] + r() * 5, line[line.length - 1][1] + (r() - 0.5) * 5]);
    line.push(line[line.length - 1]);
    const walk = (s: number): Vec2 => {
      let acc = 0;
      for (let i = 1; i < line.length; i++) {
        const p = line[i - 1], q = line[i], L = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (acc + L >= s || i === line.length - 1) { const t = Math.max(0, Math.min(1, (s - acc) / (L || 1))); return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; }
        acc += L;
      }
      return line[0];
    };
    const at = pointAlong(line);
    for (let s = -5; s < 700; s += 0.37) expect(at(s)).toEqual(walk(s));
    expect(pointAlong([[1, 2]])(5)).toEqual([1, 2]);
  });
});

describe('insideRow', () => {
  it('matches pointInPolygon exactly on a grid', async () => {
    const { pointInPolygon, insideRow } = await import('../src/core');
    const r = rng(7);
    for (let k = 0; k < 20; k++) {
      const poly: Vec2[] = [];
      const m = 3 + Math.floor(r() * 30), cx = 50, cy = 50;
      for (let i = 0; i < m; i++) { const a = (i / m) * 2 * Math.PI, rad = 10 + r() * 40; poly.push([cx + Math.cos(a) * rad, cy + Math.sin(a) * rad]); }
      if (k % 4 === 0) poly.push([poly[0][0], poly[0][1] + 20]); // a self-crossing spike
      const cell = 0.5 + r() * 2, x0 = -3.3, n = Math.ceil(110 / cell), row = new Uint8Array(n);
      for (let j = 0; j < n; j++) {
        const y = -2.1 + j * cell;
        insideRow(poly, y, n, (i) => x0 + i * cell, row);
        for (let i = 0; i < n; i++) if ((row[i] === 1) !== pointInPolygon([x0 + i * cell, y], poly)) expect([k, i, j]).toBe(null);
      }
    }
  });
});
