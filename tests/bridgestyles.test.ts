import { describe, it, expect } from 'vitest';
import { getCatalog } from '../src/catalog/catalog';
import { buildChain } from '../src/track/solver';
import { worldPieces } from '../src/track/layout';
import { makeGrid } from '../src/terrain/heightgrid';
import { fitTerrain, defaultFit, levelsFor, bridgeSettings, underDeckFor, BridgeStyle } from '../src/terrain/fit';
import { DeckPath, deckHulls, supportHulls, supportStations, trackBridges, deckPieces, pocketHulls } from '../src/pipeline/bridgestyles';
import { newArea } from '../src/scenery/areas';
import { getManifold } from '../src/geometry/manifold';

const N = getCatalog('N');
const STYLES: BridgeStyle[] = ['girder', 'truss', 'trestle', 'viaduct'];

function straight() {
  return { pieces: buildChain(N, { x: 50, y: 250, h: 0 }, Array.from({ length: 3 }, () => ({ piece: 'S248', mirror: false }))).pieces };
}
function slope() {
  const g = makeGrid(900, 500, 2, 0, 0, 0);
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) g.h[j * g.nx + i] = 14 + (16 * j * g.cell) / 500;
  return g;
}
const river = () => newArea('r', 'river', [[400, 480], [420, 250], [400, 20]], 160, 1);

/** A deck path: straight or curved, flat or climbing. */
function path(style: BridgeStyle, curved: boolean, climb: number): DeckPath {
  const line: [number, number][] = [], top: number[] = [];
  for (let k = 0; k <= 40; k++) {
    const t = k / 40;
    line.push(curved ? [300 * Math.sin(t * 0.6), 300 - 300 * Math.cos(t * 0.6)] : [t * 180, 0]);
    top.push(30 + climb * t);
  }
  const lv = levelsFor(N, defaultFit(N)), bs = bridgeSettings(N, defaultFit(N));
  return { line, top, left: lv.deckHalfWidth, right: lv.deckHalfWidth, deck: bs.deck, parapet: bs.parapet, parapetHeight: bs.parapetHeight, style };
}

describe('bridge styles', () => {
  it('make solid decks and supports for straight, curved and climbing bridges', async () => {
    const wasm = await getManifold();
    const bs = bridgeSettings(N, defaultFit(N));
    for (const style of STYLES) for (const curved of [false, true]) for (const climb of [0, 4]) {
      const p = path(style, curved, climb);
      const deck = wasm.Manifold.union(deckHulls(p, bs).map((h) => wasm.Manifold.hull(h)));
      expect(deck.status()).toBe('NoError');
      expect(deck.volume()).toBeGreaterThan(100);
      const st = supportStations(style, bs, 10, 170, [90]);
      const sup = supportHulls(p, bs, 10, 170, st.supports, 0.3);
      expect(sup.length).toBeGreaterThan(0);
      const s = wasm.Manifold.union(sup.map((h) => wasm.Manifold.hull(h)));
      expect(s.volume()).toBeGreaterThan(10);
      const bb = s.boundingBox();
      // supports stand on the board and stop under the deck
      expect(bb.min[2]).toBeGreaterThanOrEqual(-1e-6);
      expect(bb.max[2]).toBeLessThanOrEqual(Math.max(...p.top) - p.deck + 1e-6);
      expect(s.intersect(deck).volume()).toBeLessThan(1e-3);
    }
  });

  it('keeps truss members out of the train clearance', async () => {
    const wasm = await getManifold();
    const fp = defaultFit(N), lv = levelsFor(N, fp), bs = bridgeSettings(N, fp), c = N.constants;
    const p = { ...path('truss', false, 0), top: Array(41).fill(lv.roadbedBottom) };
    const deck = wasm.Manifold.union(deckHulls(p, bs).map((h) => wasm.Manifold.hull(h)));
    const env = wasm.Manifold.cube([180, c.clearance.width, lv.clearanceTop - lv.railTop], false).translate([0, -c.clearance.width / 2, lv.railTop]);
    expect(deck.intersect(env).volume()).toBeLessThan(1e-3);
    // and it has members over the top (the truss reaches above the clearance)
    expect(deck.boundingBox().max[2]).toBeGreaterThan(lv.clearanceTop);
  });

  it('girder bridges hold the water lower (their girders hang under the deck)', () => {
    const fp = defaultFit(N), lv = levelsFor(N, fp), bs = bridgeSettings(N, fp);
    expect(underDeckFor(N, fp, lv, 'girder')).toBeCloseTo(lv.underDeck - bs.girderDepth);
    expect(underDeckFor(N, fp, lv, 'truss')).toBeCloseTo(lv.underDeck);
  });

  it('trestles and viaducts space their own supports and split the deck at one of them', () => {
    const bs = bridgeSettings(N, defaultFit(N));
    const t = supportStations('trestle', bs, 0, 240, [120]);
    expect(t.supports.length).toBeGreaterThan(5);
    expect(t.splits.length).toBe(1);
    expect(t.supports).toContain(t.splits[0]);
    const v = supportStations('viaduct', bs, 0, 240, []);
    expect(v.supports.length).toBe(Math.round(240 / bs.archBay) - 1);
  });

  it('a bridge object styles the bridge over water it covers', () => {
    const fp = { ...defaultFit(N), bridgeStyle: 'girder' as BridgeStyle };
    const out = fitTerrain(N, slope(), worldPieces(N, straight()), fp, [], [river()], [{ id: 'b', x: 415, y: 250, rot: 0, length: 120, width: 60, style: 'viaduct' }]);
    expect(out.bridges.length).toBe(1);
    expect(out.bridges[0].style).toBe('viaduct');
    const plain = fitTerrain(N, slope(), worldPieces(N, straight()), fp, [], [river()]);
    expect(plain.bridges[0].style).toBe('girder');
    const sb = trackBridges(out.bridges, out.levels, bridgeSettings(N, fp));
    expect(sb.length).toBe(1);
    expect(deckPieces(sb[0], 0.3).length).toBeGreaterThan(0);
    expect(pocketHulls(sb[0], bridgeSettings(N, fp), 0.3, 3).length).toBeGreaterThan(0);
  });

  it('roads take their own bridge style', () => {
    const road = { ...newArea('rd', 'road', [[100, 100], [700, 100]], 160, 1), bridgeStyle: 'truss' as BridgeStyle };
    const out = fitTerrain(N, slope(), worldPieces(N, straight()), defaultFit(N), [], [river(), road]);
    expect(out.roadBridges.length).toBe(1);
    expect(out.roadBridges[0].style).toBe('truss');
    const road2 = { ...road, bridgeStyle: undefined };
    const out2 = fitTerrain(N, slope(), worldPieces(N, straight()), { ...defaultFit(N), bridgeStyle: 'trestle' }, [], [river(), road2]);
    expect(out2.roadBridges[0].style).toBe('trestle');
  });

  it('builds watertight tiles and decks in every style, on a grade', async () => {
    const { buildParts } = await import('../src/pipeline/build');
    const { parametricBoard } = await import('../src/board/board');
    const { defaultProject } = await import('../src/project/defaults');
    const { manifoldFromTriMesh } = await import('../src/geometry/mesh');
    const wasm = await getManifold();
    for (const style of STYLES) {
      const p = defaultProject('N');
      p.print.cell = 2;
      p.fit.bridgeStyle = style;
      p.fit.maxGrade = 2;
      const out = await buildParts(wasm, {
        scale: 'N', layout: straight(), board: parametricBoard({ width: 900, length: 500, corners: [] }).rings, boardHoles: [],
        terrain: slope(), fit: p.fit, printer: p.printer, print: p.print, joints: p.joints, fixing: p.fixing, lids: p.lids,
        areas: [river()], bridges: [{ id: 'b', x: 700, y: 250, rot: 0, length: 220, width: 60 }], models: [], meshes: {},
      });
      const decks = out.parts.filter((x) => x.kind === 'bridge');
      expect(decks.length).toBeGreaterThanOrEqual(2);
      for (const d of decks) expect(d.notes[0].toLowerCase()).toContain(style);
      for (const part of out.parts) {
        const m = manifoldFromTriMesh(wasm, part.mesh).manifold;
        expect(m.status()).toBe('NoError');
        expect(m.volume()).toBeGreaterThan(0);
      }
    }
  }, 240000);
});
