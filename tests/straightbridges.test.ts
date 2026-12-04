import { describe, it, expect } from 'vitest';
import { getCatalog } from '../src/catalog/catalog';
import { makeGrid, sample } from '../src/terrain/heightgrid';
import { defaultFit, straightSettings, fitTerrain, BridgeObject } from '../src/terrain/fit';
import { buildChain } from '../src/track/solver';
import { worldPieces } from '../src/track/layout';
import { flatFit } from './helpers';
import { applyAreas, updateStraights, RoadBridge } from '../src/scenery/flatten';
import { newArea, Area, roadLine } from '../src/scenery/areas';
import { DEMOS } from '../src/project/demos';
import { projectBoard, projectTerrain } from '../src/project/derive';
import type { Vec2 } from '../src/core';

const N = getCatalog('N');

/** Furthest a polyline strays from the straight line between its ends (mm). */
function bow(line: Vec2[]): number {
  const p0 = line[0], p1 = line[line.length - 1], dx = p1[0] - p0[0], dy = p1[1] - p0[1], L = Math.hypot(dx, dy) || 1;
  return Math.max(...line.map((q) => Math.abs(((q[0] - p0[0]) * dy - (q[1] - p0[1]) * dx) / L)));
}

const river = (): Area => newArea('r', 'river', [[400, 480], [420, 250], [400, 20]], 160, 1);

describe('bridges are straight', () => {
  for (const kind of ['road', 'trail'] as const) {
    it(`a ${kind} curving over a river crosses it straight`, () => {
      // an S-bend right over the river
      const rd = newArea('rd', kind, [[100, 100], [300, 120], [420, 250], [540, 380], [750, 400]], 160, 1, 1);
      rd.curve = true;
      const areas = [rd, river()];
      const g = makeGrid(900, 500, 2, 0, 0, 20);
      const fit = defaultFit(N);
      expect(updateStraights(areas, 160, straightSettings(N, fit))).toBe(true);
      expect(rd.straight?.length).toBe(1);
      // the road still starts and ends where it was drawn
      const line = roadLine(rd, 160);
      expect(Math.hypot(line[0][0] - 100, line[0][1] - 100)).toBeLessThan(0.01);
      expect(Math.hypot(line[line.length - 1][0] - 750, line[line.length - 1][1] - 400)).toBeLessThan(0.01);
      const out: RoadBridge[] = [];
      applyAreas(g, areas, 30, 160, 40, undefined, undefined, undefined, undefined, undefined, { bridgesOut: out });
      expect(out.length).toBe(1);
      expect(bow(out[0].line)).toBeLessThan(0.05);
      // nothing to do the second time
      expect(updateStraights(areas, 160, straightSettings(N, fit))).toBe(false);
    });
  }

  it('drops the straight stretch when the road no longer crosses water', () => {
    const rd = newArea('rd', 'road', [[100, 100], [300, 120], [420, 250], [540, 380], [750, 400]], 160, 1, 1);
    rd.curve = true;
    const areas = [rd, river()];
    const o = straightSettings(N, defaultFit(N));
    updateStraights(areas, 160, o);
    expect(rd.straight).toBeDefined();
    areas.pop();
    expect(updateStraights(areas, 160, o)).toBe(true);
    expect(rd.straight).toBeUndefined();
  });

  it('every demo road and path bridge is straight', () => {
    for (const d of DEMOS) {
      const p = d.make(), cat = getCatalog(p.scale);
      const g = projectTerrain(p, new Map(), projectBoard(p), 4);
      const out: RoadBridge[] = [];
      applyAreas(g, p.areas, p.fit.bankBlend ?? 30, cat.ratio, p.fit.bankAngle, undefined, undefined, undefined, undefined, undefined, { bridge: straightSettings(cat, p.fit).bridge, bridgesOut: out });
      for (const rb of out) expect(bow(rb.line), `${d.name}: ${rb.name}`).toBeLessThan(0.05);
    }
  }, 60000);
});

/** Flat ground at 20 mm with a valley 12 mm deep running north–south at x = 450 (60 mm wide at the bottom). */
function valley() {
  const g = makeGrid(900, 500, 2, 0, 0, 20);
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const d = Math.abs(i * g.cell - 450);
    g.h[j * g.nx + i] = 20 - 12 * Math.max(0, Math.min(1, (70 - d) / 40));
  }
  return g;
}

describe('bridges placed on roads and paths', () => {
  for (const kind of ['road', 'trail'] as const) {
    it(`carry a curving ${kind} straight and level over a dry valley`, () => {
      const rd = newArea('rd', kind, [[100, 150], [300, 200], [450, 260], [600, 320], [800, 340]], 160, 1, 1);
      rd.curve = true;
      const b: BridgeObject = { id: 'b', x: 450, y: 260, rot: 22, length: 150, width: 40, road: 'rd', style: 'trestle' };
      const o = straightSettings(N, defaultFit(N));
      expect(updateStraights([rd], 160, o, [b])).toBe(true);
      expect(rd.straight?.length).toBe(1);
      const out: RoadBridge[] = [];
      const g = applyAreas(valley(), [rd], 30, 160, 40, undefined, undefined, undefined, undefined, undefined, { bridgesOut: out, placed: [b], bridge: o.bridge });
      expect(out.length).toBe(1);
      const rb = out[0];
      expect(rb.style).toBe('trestle');
      expect(bow(rb.line)).toBeLessThan(0.05);
      // the deck spans the valley (about the bridge's length) in a straight ramp between its ends, not dipping into it
      expect(rb.s1 - rb.s0).toBeGreaterThan(120);
      const cum = rb.line.map((_, i) => rb.line.slice(1, i + 1).reduce((acc, q, k) => acc + Math.hypot(q[0] - rb.line[k][0], q[1] - rb.line[k][1]), 0));
      const span = cum.map((c, i) => ({ t: c + rb.start, z: rb.top[i] })).filter((q) => q.t > rb.s0 + 1 && q.t < rb.s1 - 1);
      const z0 = span[0].z, z1 = span[span.length - 1].z, t0 = span[0].t, t1 = span[span.length - 1].t;
      for (const q of span) expect(Math.abs(q.z - (z0 + ((z1 - z0) * (q.t - t0)) / (t1 - t0)))).toBeLessThan(0.01);
      expect(Math.abs(z1 - z0)).toBeLessThan(2);
      // the valley floor under it stays well below the deck
      const deckBottom = Math.min(...rb.top) - o.bridge.deck;
      expect(sample(g, 450, 260)).toBeLessThan(deckBottom - o.bridge.clearance);
    });
  }

  it('leave the track alone, and a bridge on the track leaves roads alone', () => {
    const track = { pieces: buildChain(N, { x: 50, y: 250, h: 0 }, Array.from({ length: 3 }, () => ({ piece: 'S248', mirror: false }))).pieces };
    const wps = worldPieces(N, track);
    const rd = newArea('rd', 'road', [[300, 100], [300, 400]], 160, 1, 1);
    const g = makeGrid(900, 500, 2, 0, 0, 20);
    const onRoad: BridgeObject = { id: 'b', x: 300, y: 250, rot: 90, length: 120, width: 60, road: 'rd' };
    const a = fitTerrain(N, g, wps, flatFit(N), [], [rd], [onRoad]);
    expect(a.bridges.length).toBe(0);
    expect(a.roadBridges.length).toBe(1);
    const onTrack: BridgeObject = { ...onRoad, rot: 0, road: undefined };
    const t = fitTerrain(N, g, wps, flatFit(N), [], [rd], [onTrack]);
    expect(t.bridges.length).toBe(1);
    expect(t.roadBridges.length).toBe(0);
  }, 60000);
});

describe('footbridges on hiking paths', () => {
  it("Mountain viaduct's Gorge walk: the deck doesn't sag into the gorge, and the path meets both its ends", () => {
    const p = DEMOS.find((d) => d.id === 'mountain-viaduct')!.make(), cat = getCatalog(p.scale);
    const g = projectTerrain(p, new Map(), projectBoard(p), 2);
    const f = fitTerrain(cat, g, worldPieces(cat, p.layout), p.fit, p.tunnels, p.areas, p.bridges, p.print.minFloor);
    const rb = f.roadBridges.find((r) => r.name === 'Gorge walk')!;
    expect(rb).toBeDefined();
    // a straight ramp from end to end (the path draped over the ground used to pull it 12 mm down into the gorge)
    const n = rb.top.length - 1;
    for (let k = 0; k <= n; k++) expect(rb.top[k]).toBeGreaterThan(Math.min(rb.top[0], rb.top[n]) - 2.5);
    // the path's bed meets the deck at each end (it used to stop 5-14 mm short of it)
    for (const k of [0, n]) expect(Math.abs(sample(f.grid, rb.line[k][0], rb.line[k][1]) - rb.top[k])).toBeLessThan(0.8);
  }, 60000);
});

