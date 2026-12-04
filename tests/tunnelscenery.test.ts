import { describe, it, expect } from 'vitest';
import type { Vec2 } from '../src/core';
import { newArea, roadLine, straightenStretches, polylineLength, Area } from '../src/scenery/areas';
import { roadJunctions } from '../src/scenery/junctions';
import { DEMOS } from '../src/project/demos';
import { getCatalog } from '../src/catalog/catalog';
import { fitTerrain, straightSettings } from '../src/terrain/fit';
import { worldPieces } from '../src/track/layout';
import { projectBoard, projectTerrain } from '../src/project/derive';
import { sample } from '../src/terrain/heightgrid';
import { updateRoutes } from '../src/scenery/switchbacks';
import { updateStraights } from '../src/scenery/flatten';

const road = (id: string, pts: Vec2[]): Area => ({ ...newArea(id, 'road', pts, 160, 1, 2), name: id });

describe('roads that nearly meet', () => {
  it('counts a road grazing another as a crossing, so the two surfaces meet', () => {
    const a = road('a', [[0, 0], [200, 0]]), b = road('b', [[50, -100], [100, -1], [150, -100]]);
    const js = roadJunctions([a, b]);
    expect(js).toHaveLength(1);
    expect(js[0].kind).toBe('cross');
    expect(js[0].at[0]).toBeCloseTo(100, 0);
  });
  it('counts a road ending just short of another as a T', () => {
    const main = road('main', [[0, 100], [400, 100]]), side = road('side', [[200, 300], [200, 103]]);
    expect(roadJunctions([main, side])).toMatchObject([{ kind: 'tee', main: 'main' }]);
  });
});

describe('straight stretches on a wound route', () => {
  it('never straightens across a hairpin', () => {
    const pts: Vec2[] = [[0, 0], [100, 0], [100, 20], [0, 20]];
    // the far end lies on the return leg: the chord would cut the whole hairpin away
    const out = straightenStretches(pts, [[[10, 0], [10, 20]]]);
    expect(Math.max(...out.map((p) => p[0]))).toBeGreaterThan(99);
    expect(polylineLength(out)).toBeGreaterThan(200);
  });
});

describe('a winding road over a tunnel', () => {
  // the Mountain viaduct with a road that winds up over the tunnel, grazes Station road and bridges the beck
  const p = DEMOS.find((d) => d.id === 'mountain-viaduct')!.make(), cat = getCatalog(p.scale);
  const r: Area = { id: 'r2', kind: 'road', name: 'Road 2', shape: 'path', pts: [[930.9, 106.4], [745.0, 137.9], [657.7, 246.6], [767.9, 253.8], [797.9, 373.9], [717.8, 517.0], [912.3, 609.9]], flatten: true, curve: true, lanes: 1, width: 25, sidewalks: 'none', sidewalkWidth: 10, switchbacks: true };
  p.areas.push(r);
  const board = projectBoard(p);
  updateRoutes(p.areas, projectTerrain(p, new Map(), board, 2), 160, 'x', p.bridges);
  updateStraights(p.areas, 160, straightSettings(cat, p.fit), p.bridges);
  const f = fitTerrain(cat, projectTerrain(p, new Map(), board, 1), worldPieces(cat, p.layout), p.fit, p.tunnels, p.areas, p.bridges, p.print.minFloor);
  const line = roadLine(r, 160), G = f.grid;
  const dense: Vec2[] = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1])));
    for (let k = 1; k <= n; k++) dense.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
  }
  const decks = f.roadBridges.filter((b) => b.road === r.id).map((b) => [b.start - 3, b.start + polylineLength(b.line) + 3]);

  it('keeps the tunnel covered where the road passes it', () => {
    const need = f.levels.boreTop + p.fit.roofMin;
    const tun = f.samples.filter((t) => t.kind === 'tunnel');
    // (the road runs along the mountain within a few road widths of the bore)
    expect(Math.min(...tun.map((t) => Math.min(...dense.map((q) => Math.hypot(q[0] - t.x, q[1] - t.y)))))).toBeLessThan(60);
    expect(tun.filter((t) => sample(G, t.x, t.y) < t.z + need - 0.5)).toEqual([]);
  });
  it('keeps its grade beside the tunnel, cutting into the flank instead of climbing it', () => {
    expect(f.roadGrades.filter((g) => g.id === r.id)).toEqual([]);
  });
  it('warns that its bridge holds the beck below its water, costing it both waterfalls', () => {
    // (the beck rises right under the deck, ~40 mm above the road: it can only run on below the deck)
    expect(f.riversHeld).toHaveLength(1);
    expect(f.riversHeld[0]).toMatchObject({ riverName: 'Mountain beck', road: r.id, fallsLost: 2 });
    expect(f.riversHeld[0].drop).toBeGreaterThan(20);
  });
  it('ends its bridge before the level crossing instead of running its deck onto the track', () => {
    const rb = f.roadBridges.find((b) => b.road === r.id)!;
    const open = f.samples.filter((t) => t.kind !== 'tunnel');
    // (the deck's half-width plus the track bed's, which is at least the track deck's half-width)
    const keep = rb.left + f.levels.deckHalfWidth + 2 - 0.5;
    expect(Math.min(...rb.line.map((q) => Math.min(...open.map((t) => Math.hypot(q[0] - t.x, q[1] - t.y)))))).toBeGreaterThan(keep);
    expect(f.bridgeClashes).toEqual([]);
  });
  it('has no steps along the road off its bridges (tunnel, crossing and hairpins included)', () => {
    let s = 0, prev = NaN, worst = 0;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(L));
      for (let k = 0; k < n; k++, s += L / n) {
        if (decks.some(([s0, s1]) => s >= s0 && s <= s1)) { prev = NaN; continue; }
        const h = sample(G, a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n);
        if (Number.isFinite(prev)) worst = Math.max(worst, Math.abs(h - prev));
        prev = h;
      }
    }
    expect(worst).toBeLessThan(2);
  });
});

describe('a road bridge beside the track', () => {
  it('is reported when the water it crosses runs right by the track', () => {
    // a road alongside the viaduct, crossing the Gorge stream a few mm from the track's deck
    const p = DEMOS.find((d) => d.id === 'mountain-viaduct')!.make(), cat = getCatalog(p.scale), board = projectBoard(p);
    p.areas.push(road('rv', [[420, 598], [620, 598]]));
    const f = fitTerrain(cat, projectTerrain(p, new Map(), board, 2), worldPieces(cat, p.layout), p.fit, p.tunnels, p.areas, p.bridges, p.print.minFloor);
    expect(f.bridgeClashes).toMatchObject([{ road: 'rv', placed: false }]);
    // (the bridge is still made, over the water)
    expect(f.roadBridges.some((b) => b.road === 'rv')).toBe(true);
  }, 60000);
});

describe('rivers held down by roads', () => {
  it('reports none in the demos as made (and no bridge runs into the track)', () => {
    for (const d of DEMOS) {
      const p = d.make(), cat = getCatalog(p.scale), board = projectBoard(p);
      const f = fitTerrain(cat, projectTerrain(p, new Map(), board, 2), worldPieces(cat, p.layout), p.fit, p.tunnels, p.areas, p.bridges, p.print.minFloor);
      expect(f.riversHeld.map((r) => `${d.id}: ${r.roadName} over ${r.riverName}`)).toEqual([]);
      expect(f.bridgeClashes.map((c) => `${d.id}: ${c.roadName}`)).toEqual([]);
    }
  }, 120000);
});
